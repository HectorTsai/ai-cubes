/**
 * 由 Cube 自己執行的「設定頁動作」：測試連線（`probe`）與動態選項（`options`）。
 *
 * 平台不知道 MariaDB、OpenAI 或任何一顆 Cube 的設定長什麼樣子 —— 它只知道
 * 「這顆 Cube 若實作了 `probe(ctx)`／`options(ctx, source)`，就把候選的設定值交給它，
 * 由它自己去連、自己去查」。所以這裡沒有任何資料庫知識，只有：
 *
 *   1. 把 cube 入口載進來（跟 `services/platform-auth.ts`、`gateway/policy.ts` 同一招），
 *   2. 限時執行（cube 是外部程式碼，不能讓一個卡住的連線把整個請求拖著），
 *   3. 把回傳的結果**整理成畫面能畫的形狀**，錯誤一律變成一句人話。
 *
 * 這個檔案刻意不 throw：測試失敗是「預期中的結果」（帳密錯、主機連不上），
 * 呼叫端要能把它畫在設定頁上，而不是變成 500。
 *
 * @module
 */

import { existsSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { cubeDirFor } from "@aicubes/cube-loader";
import type { InstallationView } from "@aicubes/kernel";
import type { Deps } from "../config";

/** `probe()` 回傳的一列「測到什麼」。 */
export interface ProbeDetail {
  label: string;
  value: string;
}

/**
 * 「按一下就好」的下一步（例如「資料庫不存在，要建立嗎？」）。
 *
 * 平台**不懂**它的內容：`name` 與 `payload` 只會被原樣送回 cube 的 `ctx.confirm`，
 * 所以 cube 可以在不必讓平台認識資料庫的情況下提供這個按鈕。
 */
export interface ProbeFollowUp {
  label: string;
  name: string;
  /** 原樣送回 cube 的 `ctx.confirm.payload`（序列化成 JSON 放在表單裡）。 */
  payload: Record<string, unknown>;
  /** 為什麼要按這個（cube 給的問句）。 */
  question: string;
}

export interface ProbeView {
  ok: boolean;
  message: string;
  details: ProbeDetail[];
  followUp: ProbeFollowUp | null;
}

export interface OptionItem {
  value: string;
  label: string;
}

export type OptionsResult = { ok: true; options: OptionItem[] } | { ok: false; message: string };

export interface CubeSettingsInput {
  config: Record<string, unknown>;
  secrets: Record<string, string>;
  /** 使用者按了「確定」之後帶回來的 `followUp`（見上）。 */
  confirm?: { name: string; payload: Record<string, unknown> } | null;
}

/** cube 沒宣告 `limits.timeoutMs` 時的預設；比一般請求寬鬆，但還是要有上限。 */
const DEFAULT_TIMEOUT_MS = 20_000;
/** 就算 manifest 宣告更久，設定頁的按鈕也不等超過這個。 */
const MAX_TIMEOUT_MS = 60_000;

/** cube 入口的形狀（只取這裡用得到的部分）。 */
interface SettingsCube {
  probe?: (ctx: Record<string, unknown>) => unknown;
  options?: (ctx: Record<string, unknown>, source: string) => unknown;
}

function messageOf(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  const text = String(error ?? "").trim();
  return text || "Cube 沒有回報原因";
}

function timeoutMsOf(installation: InstallationView): number {
  const declared = Number(installation.version.manifest.limits?.timeoutMs ?? 0);
  if (!Number.isFinite(declared) || declared <= 0) return DEFAULT_TIMEOUT_MS;
  return Math.min(declared, MAX_TIMEOUT_MS);
}

/** 只給 `Promise.race` 用的計時器；`finally` 一定要清掉，否則 worker 事件迴圈會多等一次逾時。 */
async function withTimeout<T>(work: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label}逾時（${Math.round(ms / 1000)} 秒）：Cube 沒有在時限內回應`)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * 載入綁定版本的 cube 入口。
 *
 * 路徑一定要驗：entry 來自 manifest（外部輸入），拼出 `../../` 就能讀到資料目錄外面。
 * 這裡用「resolve 後必須在 cube 目錄底下」的寫法，而不是比對字串前綴。
 */
async function loadSettingsCube(deps: Deps, installation: InstallationView): Promise<SettingsCube> {
  const version = installation.version;
  const entry = version.manifest.entry;
  if (!entry) throw new Error("這顆 Cube 沒有宣告入口檔案（manifest.entry），無法測試");
  const dir = cubeDirFor(deps.config.paths, version.cubeId, version.version);
  const file = resolve(join(dir, entry));
  if (!file.startsWith(resolve(dir) + sep)) throw new Error("Cube 入口路徑不合法（跑到版本目錄外面）");
  if (!existsSync(file)) throw new Error(`找不到 Cube 的入口檔案（${entry}）：這個版本可能沒匯入完整`);
  const mod = (await import(pathToFileURL(file).href)) as { default?: unknown };
  return (mod.default ?? mod) as SettingsCube;
}

/**
 * 這顆 Cube 支援哪些設定頁動作（給畫面決定「測試連線」鈕要不要出現）。
 *
 * 以版本 id 快取：同一個版本不會變，重複 import 只是在燒 I/O。載入失敗一律回
 * 兩個 `false` —— 畫面上少一顆按鈕，比整頁 500 好。
 */
const capabilityCache = new Map<string, { probe: boolean; options: boolean }>();

export async function settingsCapabilities(
  deps: Deps,
  installation: InstallationView,
): Promise<{ probe: boolean; options: boolean }> {
  const key = installation.version.id;
  const cached = capabilityCache.get(key);
  if (cached) return cached;
  try {
    const cube = await loadSettingsCube(deps, installation);
    const value = { probe: typeof cube.probe === "function", options: typeof cube.options === "function" };
    capabilityCache.set(key, value);
    return value;
  } catch {
    const value = { probe: false, options: false };
    capabilityCache.set(key, value);
    return value;
  }
}

function normalizeDetails(raw: unknown): ProbeDetail[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item) => {
      const row = (typeof item === "object" && item !== null ? item : {}) as Record<string, unknown>;
      const label = String(row.label ?? "").trim();
      const value = String(row.value ?? "").trim();
      return label && value ? { label, value } : null;
    })
    .filter((item): item is ProbeDetail => item !== null);
}

function normalizeFollowUp(raw: unknown): ProbeFollowUp | null {
  if (typeof raw !== "object" || raw === null) return null;
  const row = raw as Record<string, unknown>;
  const name = String(row.name ?? "").trim();
  if (!name) return null;
  const payload =
    typeof row.payload === "object" && row.payload !== null
      ? (row.payload as Record<string, unknown>)
      : {};
  return {
    label: String(row.confirmLabel ?? "確定").trim() || "確定",
    name: name.slice(0, 64),
    payload,
    question: String(row.question ?? "").trim(),
  };
}

/**
 * 執行 cube 的 `probe(ctx)`。
 *
 * cube 的約定：失敗**不丟例外**，回 `{ ok: false, reason, followUp? }`；這裡兩種都接
 * （丟出來的例外也翻成同一句話），呼叫端只需要處理一個形狀。
 */
export async function runCubeProbe(
  deps: Deps,
  installation: InstallationView,
  input: CubeSettingsInput,
): Promise<ProbeView> {
  const timeoutMs = timeoutMsOf(installation);
  try {
    const cube = await loadSettingsCube(deps, installation);
    if (typeof cube.probe !== "function") {
      return { ok: false, message: "這顆 Cube 沒有提供設定測試（probe），不能從這裡測", details: [], followUp: null };
    }
    const ctx = {
      id: installation.version.cubeId,
      config: input.config,
      secrets: input.secrets,
      confirm: input.confirm ?? null,
      log: (...args: unknown[]) => console.log("[cube-settings]", ...args),
    };
    // 同步丟出的例外也要接住：`probe()` 可能是 `async`，也可能不是。
    const result = await withTimeout(Promise.resolve(cube.probe(ctx)), timeoutMs, "測試");
    const value = (typeof result === "object" && result !== null ? result : {}) as Record<string, unknown>;
    const ok = value.ok === true;
    const message = ok
      ? String(value.message ?? "連線成功")
      : String(value.reason ?? value.message ?? "測試失敗（Cube 沒有回報原因）");
    return {
      ok,
      message,
      details: normalizeDetails(value.details),
      followUp: ok ? null : normalizeFollowUp(value.followUp),
    };
  } catch (error) {
    return { ok: false, message: messageOf(error), details: [], followUp: null };
  }
}

/**
 * 執行 cube 的 `options(ctx, source)`，把回傳的 `{ value, label }` 清單整理成畫面用的。
 *
 * 值一律轉字串：選單的 value 要能被原樣塞回表單（數字型選項也是）。
 */
export async function runCubeOptions(
  deps: Deps,
  installation: InstallationView,
  input: CubeSettingsInput & { source: string },
): Promise<OptionsResult> {
  const timeoutMs = timeoutMsOf(installation);
  try {
    const cube = await loadSettingsCube(deps, installation);
    if (typeof cube.options !== "function") {
      return { ok: false, message: "這顆 Cube 沒有提供動態選項（options），請直接手動輸入" };
    }
    const ctx = {
      id: installation.version.cubeId,
      config: input.config,
      secrets: input.secrets,
      log: (...args: unknown[]) => console.log("[cube-settings]", ...args),
    };
    const raw = await withTimeout(
      Promise.resolve(cube.options(ctx, input.source)),
      timeoutMs,
      "讀取選項",
    );
    if (!Array.isArray(raw)) return { ok: false, message: "Cube 回傳的選項格式不對（不是陣列）" };
    const options = raw
      .map((item) => {
        const row = (typeof item === "object" && item !== null ? item : {}) as Record<string, unknown>;
        const value = String(row.value ?? "").trim();
        if (!value) return null;
        return { value, label: String(row.label ?? value).trim() || value };
      })
      .filter((item): item is OptionItem => item !== null);
    return { ok: true, options };
  } catch (error) {
    return { ok: false, message: messageOf(error) };
  }
}
