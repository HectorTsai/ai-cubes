/**
 * 排程插槽的載入器。
 *
 * 跟稽核（`services/audit-sink.ts`）同一個模式：查 `schedule` 插槽的平台綁定，
 * 把綁到的那個 schedule-cube 載進來，交給 kernel 的 `configureScheduleSource()`。
 * 平台的其他部分只認 `ScheduleSource` 介面（`packages/kernel/src/schedule.ts`），
 * 不知道時間表長什麼樣子。
 *
 * ## 跟 audit 不一樣的地方：不自動綁定
 *
 * `audit` 是選配，開機時平台會自動補一個預設綁定（沒綁就沒稽核，補上比較有用）。
 * `schedule` 是**核心插槽**：有沒有綁定屬於「平台就緒」的一部分，管理員在 Setup
 * 之後於平台綁定頁自己綁 —— 平台不替他決定用哪一套時間表。
 *
 * ## 沒有綁定時
 *
 * 回 `null`，`configureScheduleSource(null)`。排程引擎照樣每分鐘 tick，但問不到
 * 工作就不做事。這不是「降級」：核心插槽沒綁定時 `isPlatformReady()` 已經是
 * false，整個平台本來就開不起來。
 */
import {
  activeScheduleSource,
  configureScheduleSource,
  getInstallation,
  getBinding,
  getSlot,
  listCubeVersions,
  verifySlotCapability,
} from "@aicubes/kernel";
import { normalizeSchedulePriority } from "@aicubes/kernel";
import type { PlatformStore, ScheduleJob, ScheduleSource } from "@aicubes/kernel";
import type { SchedulePriority } from "@aicubes/kernel";
import type { CubeManifest, CubeVersionRecord } from "@aicubes/shared";
import type { Deps } from "../config";
import { resolveCubeDir, shippedCubeVersion } from "./cube-files";
import { resolveCubeRuntime } from "./cube-runtime";

export const SCHEDULE_SLOT = "schedule";
export const DEFAULT_SCHEDULE_CUBE = "official.schedule.basic";

/** 隨程式附帶的預設 schedule-cube 版本（找不到檔案時回 `null`）。 */
function shippedScheduleVersion(deps: Deps): string | null {
  return shippedCubeVersion(deps, "schedule-basic");
}

/**
 * 資源庫裡的預設 schedule-cube：優先用「這次程式附帶的版本」，其次才拿已發佈的。
 *
 * 理由跟 audit 一樣：內建 cube 換版時，舊版還留在 `cube_versions` 裡，
 * 只挑第一筆就會永遠停在舊版。
 */
async function findScheduleVersion(deps: Deps): Promise<CubeVersionRecord | null> {
  const versions = await listCubeVersions(deps.store, { status: "published" });
  const candidates = versions.filter((version) => version.cubeId === DEFAULT_SCHEDULE_CUBE);
  if (candidates.length === 0) return null;
  const shipped = shippedScheduleVersion(deps);
  return candidates.find((version) => version.version === shipped) ?? candidates[0];
}

/** schedule-cube 的執行期介面（契約 `schedule.job@1.0`）。 */
interface ScheduleCubeInstance {
  driver?: string;
  describe?(): Promise<Record<string, unknown>>;
  due?: unknown;
  close?: unknown;
  create?: unknown;
}

/** 把 cube 回傳的物件包成 kernel 認得的 `ScheduleSource`，順便驗形狀。 */
function wrapCube(manifest: CubeManifest, cube: ScheduleCubeInstance): ScheduleSource {
  const driver = typeof cube.driver === "string" ? cube.driver : manifest.id;
  if (typeof cube.due !== "function") {
    throw new Error(`${manifest.id} 沒有匯出 due(input)`);
  }
  return {
    driver,
    async describe() {
      return typeof cube.describe === "function" ? cube.describe() : { driver };
    },
    async due(input) {
      const result = await (cube.due as (value: unknown) => Promise<unknown>)(input);
      return normalizeDueJobs(result);
    },
    async close() {
      if (typeof cube.close === "function") await (cube.close as () => Promise<void>)();
    },
  };
}

/**
 * 把 cube 回來的東西整理成 `ScheduleJob[]`。
 *
 * Cube 是外部來源（市集的），回傳的形狀不能直接信：缺 `id`／`target` 的丟掉，
 * 寧可少跑一個工作，也不要讓一個壞值把 dispatcher 弄炸。
 */
export function normalizeDueJobs(result: unknown): ScheduleJob[] {
  if (!Array.isArray(result)) return [];
  const jobs: ScheduleJob[] = [];
  for (const item of result) {
    if (!item || typeof item !== "object") continue;
    const job = item as {
      id?: unknown;
      target?: unknown;
      scheduledFor?: unknown;
      priority?: unknown;
    };
    if (typeof job.id !== "string" || !job.id.trim()) continue;
    if (typeof job.target !== "string" || !job.target.trim()) continue;
    jobs.push({
      id: job.id,
      target: job.target,
      scheduledFor: Number.isFinite(Number(job.scheduledFor))
        ? Number(job.scheduledFor)
        : Date.now(),
      // 舊 schedule-cube 沒有 priority：預設 medium，不用跟著平台改版。
      priority: normalizeSchedulePriority(job.priority),
    });
  }
  return jobs;
}

/**
 * 依 `schedule` 插槽的綁定載入 schedule-cube，並註冊成目前的來源。
 *
 * 回 `null` 代表「這次沒有可用的 schedule-cube」（沒綁定、綁定指向的安裝不存在、
 * 或載入失敗）。呼叫端（開機、換綁定、換設定）不必處理錯誤：引擎每分鐘會再看
 * 一次 `activeScheduleSource()`。
 */
export async function openScheduleSource(deps: Deps): Promise<ScheduleSource | null> {
  const binding = await getBinding(deps.store, SCHEDULE_SLOT);
  if (!binding?.installation_id) {
    await closePrevious();
    return null;
  }

  const installation = await getInstallation(deps.store, binding.installation_id);
  if (!installation) {
    console.error("[schedule] 綁定指向的安裝不存在，排程停用");
    await closePrevious();
    return null;
  }

  const version = installation.version;
  const resolved = resolveCubeDir(deps, version.cubeId, version.version);
  if (!resolved) {
    console.error(`[schedule] 找不到 ${version.cubeId}@${version.version} 的檔案，排程停用`);
    await closePrevious();
    return null;
  }

  // 插槽定義會改版（新的能力需求）。綁一顆不滿足定義的 cube 等於自欺：載進來
  // 也驗不過，不如當作沒有排程，讓管理員在綁定頁看到「未生效」。
  const slot = await getSlot(deps.store, SCHEDULE_SLOT);
  const api = verifySlotCapability(resolved.manifest, slot);
  if (!api.ok) {
    console.warn(
      `[schedule] ${version.cubeId}@${version.version} 不滿足 schedule 插槽定義，排程停用：${api.reasons.join("；")}`,
    );
    await closePrevious();
    return null;
  }

  try {
    // 入口載入與設定解讀走共用的兩支（見 `cube-runtime.ts`）。
    const runtime = await resolveCubeRuntime(deps, installation);
    if (!runtime.module || typeof runtime.module.create !== "function") {
      throw new Error(`${version.cubeId} 沒有匯出 create(ctx)${runtime.error ? `（${runtime.error}）` : ""}`);
    }
    const cube = (await runtime.module.create({
      id: version.cubeId,
      version: version.version,
      config: runtime.config,
      secrets: runtime.secrets,
      slots: {},
      log: (...args: unknown[]) => console.log(`[schedule:${version.cubeId}]`, ...args),
    })) as ScheduleCubeInstance;

    const source = wrapCube(version.manifest, cube);
    // 先 describe 一次：設定寫錯（時間格式不對）要開機就知道，不要等到半夜。
    await source.describe();
    await closePrevious();
    configureScheduleSource(source);
    console.log(`[schedule] ${version.cubeId}@${version.version} (${source.driver})`);
    return source;
  } catch (error) {
    console.error("[schedule] schedule-cube 載入失敗，排程停用：", (error as Error).message);
    await closePrevious();
    return null;
  }
}

/** 換綁定或改設定之後重新載入（`reloadPlatformSlot` 會叫這支）。 */
export async function reloadScheduleSource(deps: Deps): Promise<void> {
  await openScheduleSource(deps);
}

/** 時間表上的一個工作（由 schedule-cube 的 `describe().jobs` 整理而來）。 */
export interface ScheduleJobInfo {
  /** Cube 自己在設定裡取的名字（例：`storage.cleanup`）。 */
  id: string;
  /** 平台動作（例：`storage.cleanup`）；畫面用它判斷「哪個工作會被排到」。 */
  target: string;
  /** `HH:MM`（cube 自己的格式，平台不解析）。 */
  at: string;
  /** 重要度；沒寫的舊 schedule-cube 視為 medium。 */
  priority: SchedulePriority;
  enabled: boolean;
}

export interface ScheduleStatus {
  /** `schedule` 插槽有沒有載入成功的來源（沒綁定、載入失敗都是 `false`）。 */
  enabled: boolean;
  /** cube 自報的 driver（`daily`、`cron`…）；未啟用時 `null`。 */
  driver: string | null;
  /** 綁定的 cube（`cubeId@版本`）；未綁定時 `null`。 */
  cube: string | null;
  /** cube 自己的時間表；沒綁定或 `describe()` 壞掉時是空陣列。 */
  jobs: ScheduleJobInfo[];
}

/** 把 `describe().jobs` 收成畫面用的形狀；缺欄位的就丟掉，不猜。 */
function normalizeJobInfo(value: unknown): ScheduleJobInfo[] {
  if (!Array.isArray(value)) return [];
  const jobs: ScheduleJobInfo[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const job = item as {
      id?: unknown;
      target?: unknown;
      at?: unknown;
      enabled?: unknown;
      priority?: unknown;
    };
    if (typeof job.id !== "string" || !job.id.trim()) continue;
    jobs.push({
      id: job.id,
      target: typeof job.target === "string" && job.target.trim() ? job.target : job.id,
      at: typeof job.at === "string" && job.at.trim() ? job.at : "—",
      priority: normalizeSchedulePriority(job.priority),
      enabled: job.enabled !== false,
    });
  }
  return jobs;
}

/**
 * 設定頁與健康度看用：這台現在到底有沒有在跑排程。
 *
 * 沒綁定 `schedule` 插槽時 `enabled` 是 `false` —— 平台照常執行，只是
 * **沒有任何週期性工作**（自動清理、稽核清除都不會發生）。畫面必須說這件事，
 * 不然「每日凌晨刪除舊版」會被讀成「已經在跑」。
 */
export async function scheduleStatus(store: PlatformStore): Promise<ScheduleStatus> {
  const source = activeScheduleSource();
  if (!source) return { enabled: false, driver: null, cube: null, jobs: [] };
  const binding = await getBinding(store, SCHEDULE_SLOT);
  const installation = binding?.installation_id
    ? await getInstallation(store, binding.installation_id)
    : null;
  const version = installation?.version;
  let jobs: ScheduleJobInfo[] = [];
  try {
    const described = await source.describe();
    jobs = normalizeJobInfo(described?.jobs);
  } catch {
    // describe() 壞掉不影響「有沒有在跑」，只是畫不出時間表。
  }
  return {
    enabled: true,
    driver: source.driver,
    cube: version ? `${version.cubeId}@${version.version}` : null,
    jobs,
  };
}

/**
 * 關掉舊的來源再去設定新的來源。
 *
 * `configureScheduleSource(null)` 先做，是刻意的：載入新 cube 的過程如果 throw，
 * 舊 source 已經被關掉了，不會出現「新的載入失敗、舊的還在跑」的兩個來源。
 */
async function closePrevious(): Promise<void> {
  const previous = activeScheduleSource();
  configureScheduleSource(null);
  if (previous) {
    try {
      await previous.close();
    } catch (error) {
      console.warn("[schedule] 關閉舊的 schedule-cube 失敗", (error as Error).message);
    }
  }
}
