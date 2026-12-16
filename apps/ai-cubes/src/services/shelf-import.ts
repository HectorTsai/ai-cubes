/**
 * 四類 zip → 我的貨架 → 資源庫。
 *
 * 使用者 2026-11-28：「官網或第三方下載的 cube／slot／skill／assistant zip，
 * 裝上也應該在我的貨架裝上去」。所以匯入只有一個方向：
 *
 * ```
 *   zip ──identify──▶ 貨架（data/shelf）──install──▶ 資源庫（cube_versions／slots／skills／assistants）
 * ```
 *
 * 兩段都有理由：
 *
 * - **先上架**：貨架是「我有的貨」的清單，出貨（給下線）與綁定都看它。只裝進資源庫
 *   而不上架，等於「有這個東西、但綁定頁選不到它」（綁定只列貨架上的版本）。
 * - **再安裝**：綁定要的是資源庫裡的一筆版本，不是貨架上的 zip。安裝失敗就整筆
 *   回滾（貨架那一版也拿掉），不留「貨架有、裝不起來」的半成品。
 *
 * 反方向（貨架 → 資源庫）是自舉：`installShelfEntries()`。setup 與開機都只走它，
 * 不再繞經「內建市集」（那其實就是自己的貨架，見該函式說明）。
 *
 * 授權商品**照樣可以匯入**（`entitlement` 存進貨架條目），只是不出貨 ——
 * 見 `shelf.ts` 檔頭規則 1。
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { unzipSync } from "fflate";
import { installCubeFromZip } from "@aicubes/cube-loader";
import {
  assistantIsLocallyModified,
  getAssistantBySlug,
  getCubeVersionByRef,
  getSkillBySlug,
  hashAssistantContent,
  hashSkillContent,
  installAssistant,
  installSkill,
  installSlot,
  skillIsLocallyModified,
} from "@aicubes/kernel";
import { AppError, cubeManifestSchema, slotResourceSchema } from "@aicubes/shared";
import type { SlotDefinition } from "@aicubes/shared";
import type { Deps } from "../config";
import { isPng } from "./marketplace-icons";
import {
  addToShelf,
  assertShelfRef,
  readShelfIndex,
  shelfDir,
  type ShelfEntitlement,
  type ShelfEntry,
  type ShelfKind,
  type ShelfOrigin,
} from "./shelf";
import {
  assertResourceInstallAllowed,
  decodeResourceEnvelope,
  parseAssistantPayload,
  parseSkillPayload,
} from "./marketplace";
import { assertQuota } from "./storage";

/** 從 zip 裡認出這件貨是什麼（還沒寫檔、還沒碰資料庫）。 */
export interface ShelfZipInfo {
  kind: ShelfKind;
  id: string;
  name: string;
  nameEn?: string;
  version: string;
  /** cube 用 `<slot>-cube`；其餘資源用 `skill`／`assistant`／`slot`。 */
  type: string;
  description?: string;
  entitlement?: ShelfEntitlement;
  /** 商品圖示（PNG）；zip 裡沒帶就沒有。 */
  icon?: Uint8Array;
}

function readJson<T>(bytes: Uint8Array, what: string): T {
  try {
    return JSON.parse(new TextDecoder().decode(bytes)) as T;
  } catch {
    throw new AppError("shelf.invalid_json", 400, `${what} 不是合法 JSON`);
  }
}

function iconOf(files: Record<string, Uint8Array>, rel: string | undefined): Uint8Array | undefined {
  if (!rel) return undefined;
  const bytes = files[rel];
  return isPng(bytes) ? bytes : undefined;
}

/**
 * 認出 zip 是哪一類商品。
 *
 * 判準只有檔案結構：cube 是 `cube.json`＋entry；其餘三類是 `entry.json` 封套
 * （`{schemaVersion, kind, id, version, payload}`）。兩者都沒有就直接拒絕 ——
 * 不猜「看起來像什麼」，因為猜錯會把別人的檔案寫進貨架。
 */
export function identifyShelfZip(bytes: Uint8Array): ShelfZipInfo {
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes) as Record<string, Uint8Array>;
  } catch (error) {
    throw new AppError("shelf.invalid_zip", 400, `無法解壓縮：${(error as Error).message}`);
  }

  const manifestRaw = files["cube.json"];
  if (manifestRaw) {
    const parsed = cubeManifestSchema.safeParse(readJson<unknown>(manifestRaw, "cube.json"));
    if (!parsed.success) {
      throw new AppError(
        "shelf.invalid_manifest",
        400,
        `cube.json 驗證失敗：${parsed.error.issues[0]?.message ?? "格式不正確"}`,
      );
    }
    const manifest = parsed.data;
    return {
      kind: "cube",
      id: manifest.id,
      name: manifest.name,
      nameEn: manifest.nameEn,
      version: manifest.version,
      type: manifest.type,
      description: manifest.description,
      entitlement: manifest.entitlement,
      icon: iconOf(files, manifest.icon),
    };
  }

  const entryRaw = files["entry.json"];
  if (!entryRaw) {
    throw new AppError(
      "shelf.unknown_package",
      400,
      "zip 裡找不到 cube.json 或 entry.json：Cube 的 zip 要有 cube.json，slot／skill／assistant 要有 entry.json",
    );
  }
  const envelope = readJson<{
    kind?: string;
    id?: string;
    version?: string;
    payload?: { name?: string; nameEn?: string; description?: string; hint?: string };
    entitlement?: ShelfEntitlement;
  }>(entryRaw, "entry.json");

  const kind = envelope.kind;
  if (kind !== "slot" && kind !== "skill" && kind !== "assistant") {
    throw new AppError(
      "shelf.unknown_kind",
      400,
      `entry.json 的 kind 必須是 slot／skill／assistant（實際：${kind ?? "空"}）`,
    );
  }
  if (!envelope.id || !envelope.version) {
    throw new AppError("shelf.invalid_envelope", 400, "entry.json 缺少 id 或 version");
  }
  return {
    kind,
    id: envelope.id,
    name: envelope.payload?.name ?? envelope.id,
    nameEn: envelope.payload?.nameEn,
    version: envelope.version,
    type: kind,
    description: envelope.payload?.description ?? envelope.payload?.hint,
    entitlement: envelope.entitlement,
    icon: iconOf(files, "icon.png"),
  };
}

export interface ShelfInstallResult {
  kind: ShelfKind;
  ref: string;
  version: string;
  /** `false`＝資源庫已經有這一版，只更新貨架（不是失敗）。 */
  created: boolean;
}

/**
 * 把貨架上的一件貨裝進資源庫（冪等：同一版已存在就跳過）。
 *
 * 這是「綁定只列貨架上的版本」那個承諾的實際動作 —— 貨架上的東西一定要能變成
 * 資源庫裡的一筆版本，否則它永遠綁不上。
 */
export async function installShelfEntry(
  deps: Deps,
  ref: { kind: ShelfKind; id: string; version: string },
  bytes: Uint8Array,
): Promise<ShelfInstallResult> {
  const { kind, id, version } = ref;

  if (kind === "cube") {
    const existing = await getCubeVersionByRef(deps.store, id, version);
    if (existing) return { kind, ref: `${id}@${version}`, version, created: false };
    await assertQuota(deps.store, bytes.byteLength);
    const installed = await installCubeFromZip(deps.store, deps.config.paths, bytes, {
      status: "published",
    });
    return { kind, ref: `${id}@${installed.version}`, version: installed.version, created: true };
  }

  if (kind === "slot") {
    const parsed = slotResourceSchema.safeParse(decodeResourceEnvelope(bytes, "slot"));
    if (!parsed.success) {
      throw new AppError(
        "shelf.invalid_slot",
        400,
        `插槽定義格式不正確：${parsed.error.issues[0]?.message ?? "未知錯誤"}`,
      );
    }
    if (parsed.data.id !== id) {
      throw new AppError(
        "shelf.id_mismatch",
        400,
        `插槽資源 id 與貨架條目不一致：條目 ${id}，檔案 ${parsed.data.id}`,
      );
    }
    const definition = parsed.data.payload as unknown as SlotDefinition;
    const result = await installSlot(deps.store, {
      resourceId: id,
      version: parsed.data.version,
      definition,
    });
    return {
      kind,
      ref: `${id}@${parsed.data.version}`,
      version: parsed.data.version,
      created: result.created,
    };
  }

  if (kind === "skill") {
    const payload = parseSkillPayload(bytes);
    const existing = await getSkillBySlug(deps.store, payload.slug);
    assertResourceInstallAllowed(existing, existing ? skillIsLocallyModified(existing) : false);
    const installed = await installSkill(deps.store, payload, {
      id,
      version,
      hash: hashSkillContent(payload),
    });
    return { kind, ref: `skill.${payload.slug}`, version, created: installed.created };
  }

  const payload = parseAssistantPayload(bytes);
  const existing = await getAssistantBySlug(deps.store, payload.slug);
  assertResourceInstallAllowed(
    existing,
    existing ? assistantIsLocallyModified(existing) : false,
  );
  const installed = await installAssistant(deps.store, payload, {
    id,
    version,
    hash: hashAssistantContent(payload),
  });
  return { kind, ref: `assistant.${payload.slug}`, version, created: installed.created };
}

export interface ImportShelfResult extends ShelfInstallResult {
  entry: ShelfEntry;
}

/**
 * 匯入一個 zip：驗證 → 進資源庫 → 上架。
 *
 * 順序是「先安裝、後上架」：安裝失敗時貨架還沒被動過，最壞情況也只是這一版
 * 本來就裝不起來。上架（`addToShelf`）自己會擋不安全的 id／版本號。
 */
export async function importShelfZip(
  deps: Deps,
  bytes: Uint8Array,
  options: { origin?: ShelfOrigin } = {},
): Promise<ImportShelfResult> {
  const info = identifyShelfZip(bytes);
  assertShelfRef(info.id, info.version);

  const installed = await installShelfEntry(deps, info, bytes);
  const shelved = addToShelf(deps, {
    ...info,
    origin: options.origin ?? "import",
    bytes,
  });
  return { ...installed, entry: shelved.entry };
}

/**
 * 貨架條目「裝到哪一版」：目前版本在資源庫裡就回版本，沒有就 `null`。
 *
 * 只看**貨架目前那一版**：舊版還在資源庫不算「已安裝」，畫面會寫「未安裝」——
 * 按下去就是把它裝起來（或告訴你已經在庫裡）。
 */
export async function shelfInstallState(
  deps: Deps,
  entry: ShelfEntry,
): Promise<{ installed: string | null }> {
  if (entry.kind === "cube") {
    const row = await deps.store.get<{ id: string }>(
      "SELECT id FROM cube_versions WHERE cube_id = ? AND version = ?",
      entry.id,
      entry.version,
    );
    return { installed: row ? entry.version : null };
  }
  if (entry.kind === "slot") {
    const row = await deps.store.get<{ version: string }>(
      "SELECT version FROM slots WHERE resource_id = ?",
      entry.id,
    );
    return { installed: row?.version === entry.version ? entry.version : null };
  }
  const table = entry.kind === "skill" ? "skills" : "assistants";
  const row = await deps.store.get<{ source_version: string | null }>(
    `SELECT source_version FROM ${table} WHERE source = ?`,
    entry.id,
  );
  return { installed: row?.source_version === entry.version ? entry.version : null };
}

/**
 * 資源庫裡這個 id 有沒有**任何一版**：有就回那一版的版號，沒有回 `null`。
 *
 * 這是開機 `missingOnly` 的判斷（「已經裝過就不動」），不是畫面用的「裝了沒」：
 * `shelfInstallState()` 回答的是「貨架**這一版**裝了沒」，舊版在庫它回 `null`
 * （那樣畫面才會寫「未安裝」，按下去把它換成貨架版）。拿它來當「有沒有裝過」的
 * 判斷，每次開機就會默默把插槽定義換成貨架版 —— 但換版可能讓既有綁定失效，
 * 規格 §4.9 把這件事留給管理員在 `/skeleton` 上按（`installShelfEntries` 的
 * `missingOnly` 就是為此）。
 */
async function installedVersionAny(deps: Deps, entry: ShelfEntry): Promise<string | null> {
  if (entry.kind === "cube") {
    const row = await deps.store.get<{ version: string }>(
      "SELECT version FROM cube_versions WHERE cube_id = ? LIMIT 1",
      entry.id,
    );
    return row?.version ?? null;
  }
  if (entry.kind === "slot") {
    const row = await deps.store.get<{ version: string }>(
      "SELECT version FROM slots WHERE resource_id = ?",
      entry.id,
    );
    return row?.version ?? null;
  }
  const table = entry.kind === "skill" ? "skills" : "assistants";
  const row = await deps.store.get<{ source_version: string | null }>(
    `SELECT source_version FROM ${table} WHERE source = ?`,
    entry.id,
  );
  return row?.source_version ?? null;
}

/** 貨架目錄裡那一版 zip 的位元組；檔案不見了回 `null`（清單與檔案不同步）。 */
export function readShelfZip(deps: Deps, entry: ShelfEntry): Uint8Array | null {
  const file = join(shelfDir(deps), entry.file);
  if (!existsSync(file)) return null;
  return new Uint8Array(readFileSync(file));
}

export interface ShelfBootstrapResult {
  /** 這次新裝進資源庫的（`<id>@<version>`）。 */
  installed: string[];
  /**
   * 之前裝的是別版，這次換成貨架那一版（`<id>@<version>`）。
   *
   * 跟 `installed` 分開只是為了看得懂：插槽定義換版＝平台行為會變，值得在日誌裡
   * 分辨「第一次裝」與「換版」。
   */
  updated: string[];
  /** 資源庫已經是貨架上那一版，沒動。 */
  skipped: string[];
  failed: { ref: string; message: string }[];
}

/**
 * 安裝順序：插槽定義最先（沒有它連綁定頁都畫不出來），Skill 次之，
 * Assistant 再其次（助手會引用 Skill 的 slug），Cube 最後。
 */
const BOOTSTRAP_ORDER: ShelfKind[] = ["slot", "skill", "assistant", "cube"];

/**
 * 把**貨架上的**貨裝進資源庫 —— 自舉（setup／開機）唯一的安裝入口。
 *
 * 使用者 2026-11-28：「部署後預設貨架就會有基本的官方 cube／slot／skill／assistant，
 * 所以也不用去官方下載了吧」——對。以前自舉要繞一圈：
 *
 * ```
 *   seedShelf（寫進貨架）→ 內建市集 cube 讀貨架 index.json → 當成「下載」再裝一次
 * ```
 *
 * 中間那圈不只多一次動態載入（市集 cube 一版壞掉就「裝 0 個」），還會把 `origin`
 * 從「官方基本貨」蓋成「市集下載」。現在直接讀貨架上的 zip 安裝，來源只有一個：
 * **貨架上有的就是能裝的**。
 *
 * 冪等：貨架那一版已經在資源庫就跳過（`shelfInstallState`）。所以開機每次都跑也
 * 只是幾句 `SELECT`，而且**不會**碰管理員在本機改過的 Skill／Assistant
 * （`assertResourceInstallAllowed()` 本來就會擋，這裡先跳過，連警告都不留）。
 *
 * 安裝失敗只記一筆，不中斷整批：貨架上多一件裝不起來的貨，不該讓其他九件也裝不了。
 */
export async function installShelfEntries(
  deps: Deps,
  options: { kinds?: ShelfKind[]; missingOnly?: boolean } = {},
): Promise<ShelfBootstrapResult> {
  const result: ShelfBootstrapResult = { installed: [], updated: [], skipped: [], failed: [] };
  const kinds = new Set<ShelfKind>(options.kinds ?? BOOTSTRAP_ORDER);
  const rank = (kind: ShelfKind): number => BOOTSTRAP_ORDER.indexOf(kind);
  const entries = readShelfIndex(deps)
    .filter((entry) => kinds.has(entry.kind))
    .sort((left, right) => rank(left.kind) - rank(right.kind));

  for (const entry of entries) {
    const ref = `${entry.id}@${entry.version}`;
    try {
      const state = await shelfInstallState(deps, entry);
      // 資源庫裡「有沒有這個 id」跟「是不是貨架這一版」是兩個問題：分類與
      // `missingOnly` 要看前一個（舊版也算有），畫面才看後一個。
      const previous = await installedVersionAny(deps, entry);
      if (state.installed === entry.version) {
        result.skipped.push(ref);
        continue;
      }
      // 只補沒有的：**已經裝過舊版的不動**。插槽定義換版會改變平台的要求，
      // 可能讓現有綁定失效，那是管理員要在 `/skeleton` 上按的事（規格 §4.9）——
      // 開機不能替他按。
      if (options.missingOnly && previous !== null) {
        result.skipped.push(ref);
        continue;
      }
      const bytes = readShelfZip(deps, entry);
      if (!bytes) {
        result.failed.push({ ref, message: `貨架檔案不見了：${entry.file}` });
        continue;
      }
      const installed = await installShelfEntry(
        deps,
        { kind: entry.kind, id: entry.id, version: entry.version },
        bytes,
      );
      // 之前有別版＝換版；沒有過＝新裝。
      (previous === null ? result.installed : result.updated).push(installed.ref);
    } catch (error) {
      result.failed.push({ ref, message: (error as Error).message });
    }
  }
  return result;
}

/** 貨架上的商品 id 集合（綁定頁只列這些）。 */
export function shelfIds(deps: Deps): Set<string> {
  return new Set(readShelfIndex(deps).map((entry) => entry.id));
}
