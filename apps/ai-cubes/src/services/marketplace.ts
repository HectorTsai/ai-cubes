import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { unzipSync, zipSync } from "fflate";
import { cubeDirFor, installCubeFromZip } from "@aicubes/cube-loader";
import {
  assistantIsLocallyModified,
  getAssistant,
  getAssistantBySlug,
  getCubeVersionByRef,
  getSkill,
  getSkillBySlug,
  hashAssistantContent,
  hashSkillContent,
  installAssistant,
  installSkill,
  installSlot,
  listAssistants,
  listSkills,
  skillIsLocallyModified,
} from "@aicubes/kernel";
import type {
  AssistantInput,
  AssistantRecord,
  InstallationView,
  PlatformStore,
  SkillInput,
  SkillRecord,
} from "@aicubes/kernel";
import {
  AppError,
  Errors,
  OFFICIAL_MARKETPLACE_CUBE_ID,
  assistantSchema,
  compareVersions,
  skillSchema,
  slotResourceSchema,
} from "@aicubes/shared";
import { addToShelf, readShelfIndex, shelfDir } from "./shelf";
import type { ShelfEntry, ShelfKind } from "./shelf";
import { loadSlotCube } from "./slot-cube";
import type { SlotCubeHandle } from "./slot-cube";
import { UPLINE_SLOT } from "./upline";
import type {
  MarketplaceCubeContract,
  MarketplaceCubeEntry,
  MarketplaceInventoryItem,
  MarketplaceResourceKind,
  MarketplaceVersion,
} from "@aicubes/shared";
import type { Deps } from "../config";
import { assertQuota } from "./storage";
import { isPng } from "./marketplace-icons";

/** 隨安裝附帶的官方市集 Cube（出向：把貨架上的貨端給下線）。 */
export const OFFICIAL_MARKETPLACE_ID = OFFICIAL_MARKETPLACE_CUBE_ID;

/**
 * 出向插槽的 key：**我拿什麼給下線**。
 *
 * 與 `UPLINE_SLOT`（入向：我向誰進貨）是一對。兩個都叫「市集」，方向相反，
 * 所以模組裡刻意分兩個 loader、兩個常數，不共用。
 */
export const MARKETPLACE_SLOT = "marketplace";

/**
 * 市集條目的版本清單（新→舊）。
 *
 * 舊市集沒有 `versions`，就只知道目前版本一個；有的話也補上 `entry.version`
 * （避免市集漏列自己最新的版本，讓「已安裝」判斷對不上）。版本字串壞掉的不排序、
 * 留在最後 —— 排序不該把整個市集頁弄掛。
 */
export function entryVersions(entry: MarketplaceCubeEntry): MarketplaceVersion[] {
  const list: MarketplaceVersion[] = Array.isArray(entry.versions)
    ? entry.versions.filter((item) => item && typeof item.version === "string")
    : [];
  if (!list.some((item) => item.version === entry.version)) {
    list.unshift({ version: entry.version, sizeBytes: entry.sizeBytes, checksum: entry.checksum });
  }
  // 去重：同一個版本只留第一筆（市集給的檔案資訊優先）。
  const seen = new Set<string>();
  const unique = list.filter((item) => {
    if (seen.has(item.version)) return false;
    seen.add(item.version);
    return true;
  });
  return unique.sort((a, b) => {
    const cmp = compareVersions(a.version, b.version);
    if (cmp === null) return 0;
    return -cmp;
  });
}

/**
 * 抓某個版本的檔案位元組。
 *
 * 非目前版本一定要市集實作 `fetchCubeVersion`；沒實作就是「這個市集不保留舊版」，
 * 不能偷偷退回目前版本（那會讓「降級」變成升級，管理員還以為成功了）。
 */
async function fetchEntryBytes(
  loaded: LoadedMarketplace,
  entry: MarketplaceCubeEntry,
  version: string,
): Promise<Uint8Array> {
  if (version === entry.version) {
    return new Uint8Array(await loaded.cube.fetchCube(entry.id));
  }
  if (typeof loaded.cube.fetchCubeVersion !== "function") {
    throw Errors.marketplaceVersionUnavailable(entry.id, version);
  }
  try {
    return new Uint8Array(await loaded.cube.fetchCubeVersion(entry.id, version));
  } catch (cause) {
    throw new AppError(
      "marketplace.version_unavailable",
      409,
      `市集讀不到 ${entry.id} 的 v${version}：${(cause as Error).message}`,
    );
  }
}

export interface LoadedMarketplace {
  /** 上線那顆 Cube 的安裝（貨架沒有 installation，是 `null`）。 */
  installation: InstallationView | null;
  cube: MarketplaceCubeContract;
  /**
   * `upline` = 上線的市集（入向：我向誰進貨）。
   * `shelf`  = 我的貨架包成市集契約（本機的貨；不是頁面，也不是端點）。
   * `outbound` = `marketplace` 插槽綁的那顆（出向：我拿什麼給下線）。
   */
  source: "upline" | "shelf" | "outbound";
  /**
   * 這個來源的快取識別（圖示快取用）。
   *
   * 上線換一顆 Cube、或同一顆換版本，都不該沿用上一個來源的圖示 —— 所以鍵不是
   * 只有 `source`，要帶「哪一顆、哪一版」。
   */
  key: string;
  /**
   * 放掉這個來源。上線是**插槽 Cube**：每次 `loadMarketplace()` 都是一個新實例，
   * 呼叫端用完一定要 `close()`（`try/finally`）。貨架是檔案讀取，沒有東西要放。
   */
  close?(): Promise<void>;
}

/**
 * 把「我的貨架」包成市集的樣子。
 *
 * 這個 adapter 存在，是因為**一群內部流程的形狀本來就是「清單＋抓檔」**：插槽定義
 * 更新、Skill／Assistant 比「有沒有新版」、還原分叉、舊資料補來源版本。它們以前都
 * 走「市集」那顆 Cube —— 而那顆 Cube 讀的就是貨架，等於繞一圈。
 *
 * v0.9 起把方向講清楚：**本機的貨源就是貨架**，市集只剩上線（入向）。所以這裡直接
 * 讀 `index.json` 與 zip，不載入任何 Cube。**它不是出貨口**：`redistributable` 的
 * 過濾在給下線的那顆 Cube 裡，不在這裡。
 */
export function loadShelfMarketplace(deps: Deps): LoadedMarketplace {
  const entries = readShelfIndex(deps);
  const zipOf = (entry: ShelfEntry, version: string): Uint8Array => {
    const file =
      entry.version === version
        ? entry.file
        : entry.versions?.find((candidate) => candidate.version === version)?.file;
    if (!file) throw Errors.marketplaceVersionUnavailable(entry.id, version);
    const path = join(shelfDir(deps), file);
    if (!existsSync(path)) {
      throw new AppError(
        "marketplace.version_unavailable",
        409,
        `貨架上的 ${entry.id} v${version} 檔案不見了（${file}）；重新匯入那個 zip 就會恢復`,
      );
    }
    return new Uint8Array(readFileSync(path));
  };
  const cube: MarketplaceCubeContract = {
    async listCubes() {
      // `index.json` 的條目**刻意**跟 `MarketplaceCubeEntry` 同一套欄位（市場 cube
      // 換 `shelfDir` 就能直接讀），只有 `type` 在貨架上是 `string`（zip 是外部
      // 輸入、驗證留給安裝時）—— 同一份資料，這裡把型別對齊而已。
      return entries as MarketplaceCubeEntry[];
    },
    async fetchCube(id: string) {
      const entry = entries.find((candidate) => candidate.id === id);
      if (!entry) throw Errors.notFound(`貨架上沒有 ${id}`);
      return zipOf(entry, entry.version);
    },
    async fetchCubeVersion(id: string, version: string) {
      const entry = entries.find((candidate) => candidate.id === id);
      if (!entry) throw Errors.notFound(`貨架上沒有 ${id}`);
      return zipOf(entry, version);
    },
  };
  return { installation: null, cube, source: "shelf", key: "shelf" };
}

/**
 * 上線的市集＝**`upline` 插槽綁的那顆 Cube**。
 *
 * 平台這一層只做三件事：把插槽解析成一顆 Cube、確認它真的提供
 * `marketplace.registry`（`listCubes()`＋`fetchCube()`）、把方法包成
 * `MarketplaceCubeContract`。**傳輸方式不在平台裡**：HTTP、FTP、目錄、雲端硬碟
 * 都是那顆 Cube 的實作（使用者 2026-11-28：「上線不一定要走 HTTP，那是 cube 的
 * 威力」）。
 *
 * 三種結果，故意不一樣：
 *
 * - **沒綁插槽**：回 `null`（這台沒有上線，`/marketplace` 就是空的）。
 * - **綁了但載不起來**（檔案不見、`create()` 丟錯、契約驗不過）：也回 `null`，
 *   原因 `loadSlotCube()` 已經寫進 log。上線暫時掛掉不該把整頁打成 500 —— 頁面
 *   要能畫出「上線現在抓不到」，同時還能換一顆。
 * - **綁的是一顆沒有市集契約的 Cube**（管理員綁錯）：丟 `upline.not_marketplace`。
 *   這是設定錯、不是暫時故障，訊息要直接指到「上線插槽」那一頁叫他自己改。
 *
 * ⚠️ 回傳的 `close()` 一定要呼叫：`loadSlotCube()` 每次都是新實例。
 */
export async function loadMarketplace(deps: Deps): Promise<LoadedMarketplace | null> {
  const handle = await loadSlotCube(deps, UPLINE_SLOT);
  if (!handle) return null;
  const cube = asMarketplaceContract(handle);
  if (!cube) {
    await handle.close();
    throw Errors.uplineNotMarketplace(`${handle.cubeId}@${handle.version}`);
  }
  return {
    installation: handle.installation,
    cube,
    source: "upline",
    key: `${handle.cubeId}@${handle.version}`,
    close: () => handle.close(),
  };
}

/**
 * **出向**的市集＝`marketplace` 插槽綁的那顆 Cube（我拿什麼給下線）。
 *
 * 與 `loadMarketplace()`（入向）是一對：同一個契約、方向相反。刻意寫成兩支而
 * 不是一支帶參數，因為兩邊的「沒有東西」意思完全不同 —— 入向沒有＝沒有進貨對象
 * （頁面空的），出向沒有＝沒有貨可以給下線（端點 403）。混成一個 `null` 只會讓
 * 呼叫端猜。
 *
 * 回 `null`：插槽沒綁、或綁的那顆載不起來（log 有原因）。
 * 丟 `marketplace.not_registry`：綁錯了（不是暫時故障，要管理員改）。
 *
 * ⚠️ 回傳的 `close()` 一定要呼叫：`loadSlotCube()` 每次都是新實例。
 */
export async function loadOutboundMarketplace(deps: Deps): Promise<LoadedMarketplace | null> {
  const handle = await loadSlotCube(deps, MARKETPLACE_SLOT);
  if (!handle) return null;
  const cube = asMarketplaceContract(handle, "outbound");
  if (!cube) {
    await handle.close();
    throw Errors.marketplaceNotRegistry(`${handle.cubeId}@${handle.version}`);
  }
  return {
    installation: handle.installation,
    cube,
    source: "outbound",
    key: `${handle.cubeId}@${handle.version}`,
    close: () => handle.close(),
  };
}

/**
 * 把插槽 Cube 的實例包成市集契約。
 *
 * 為什麼要包一層而不是直接把 `instance` 丟出去：
 * - 契約是**選填方法可缺席**的（`fetchCubeVersion`／`fetchIcon`），不會出現在
 *   實例上就不能出現在契約上 —— 否則 `typeof cube.fetchCubeVersion === "function"`
 *   永遠成立，平台會去呼叫一個不存在的東西。
 * - 回傳值可能是 Buffer／ArrayBuffer／`number[]`（第三方 Cube 誰知道），這裡統一
 *   轉成 `Uint8Array`，不要讓每一條呼叫端各寫一次轉換。
 *
 * 缺 `listCubes()` 或 `fetchCube()` 就回 `null`：那顆 Cube 不具備這個契約。
 *
 * `role` 只影響**錯誤碼**（同一份契約、兩個方向）：入向的錯指到「上線插槽」、
 * 出向的錯指到「市集插槽」。訊息指錯頁面比沒有訊息更糟。
 */
function asMarketplaceContract(
  handle: SlotCubeHandle,
  role: "upline" | "outbound" = "upline",
): MarketplaceCubeContract | null {
  const instance = handle.instance as Record<string, unknown>;
  const listCubes = instance.listCubes;
  const fetchCube = instance.fetchCube;
  if (typeof listCubes !== "function" || typeof fetchCube !== "function") return null;

  const bad = (message: string) =>
    role === "upline" ? Errors.uplineBadResponse(message) : Errors.marketplaceBadResponse(message);
  const side = role === "upline" ? "上線" : "市集插槽";

  const bytes = (value: unknown): Uint8Array => {
    if (value instanceof Uint8Array) return value;
    if (value instanceof ArrayBuffer) return new Uint8Array(value);
    if (Array.isArray(value)) return new Uint8Array(value as number[]);
    throw bad(`${side}的 ${handle.cubeId} 回的檔案不是位元組（${typeof value}）`);
  };

  const contract: MarketplaceCubeContract = {
    async listCubes() {
      const entries = await (listCubes as () => Promise<unknown>).call(instance);
      if (!Array.isArray(entries)) {
        throw bad(`${side}的 ${handle.cubeId} 回的清單不是陣列`);
      }
      return entries as MarketplaceCubeEntry[];
    },
    async fetchCube(id: string) {
      return bytes(await (fetchCube as (id: string) => Promise<unknown>).call(instance, id));
    },
  };

  const fetchVersion = instance.fetchCubeVersion;
  if (typeof fetchVersion === "function") {
    contract.fetchCubeVersion = async (id: string, version: string) =>
      bytes(await (fetchVersion as (id: string, v: string) => Promise<unknown>).call(instance, id, version));
  }
  const inventory = instance.listInventory;
  if (typeof inventory === "function") {
    contract.listInventory = async () => {
      const items = await (inventory as () => Promise<unknown>).call(instance);
      if (!Array.isArray(items)) {
        throw bad(`${side}的 ${handle.cubeId} 回的庫存清單不是陣列`);
      }
      return items as MarketplaceInventoryItem[];
    };
  }
  const describe = instance.describeCube;
  if (typeof describe === "function") {
    contract.describeCube = async (id: string) => {
      const value = await (describe as (id: string) => Promise<unknown>).call(instance, id);
      // 沒有這一筆回 `null`（契約允許）；回了別的形狀就是那顆 Cube 壞了。
      if (value === null || value === undefined) return null;
      if (typeof value !== "object" || typeof (value as MarketplaceCubeEntry).id !== "string") {
        throw bad(`${side}的 ${handle.cubeId} 回的條目不是物件（${typeof value}）`);
      }
      return value as MarketplaceCubeEntry;
    };
  }
  const fetchIcon = instance.fetchIcon;
  if (typeof fetchIcon === "function") {
    contract.fetchIcon = async (id: string) => {
      const value = await (fetchIcon as (id: string) => Promise<unknown>).call(instance, id);
      // 沒有圖示的來源回 `null`（契約允許），不要轉成 `new Uint8Array(null)`。
      return value === null || value === undefined ? null : bytes(value);
    };
  }
  return contract;
}

/**
 * 插槽**定義**的版本狀態：市集來源條目的版本 vs 已安裝的 `slots.version`。
 *
 * 為什麼要有這個型別：骨架頁的晶片原本一律寫「點一下更新定義」，可是大部分插槽
 * 的定義早就是最新版 —— 那句話會讓人以為有東西可以更新，點下去才跳出「已經是最新」。
 * 晶片應該先講**事實**（有沒有新版），而不是一律叫人點。
 *
 * 四個狀態刻意跟 `routes/admin.ts` 的更新流程一一對應（`inspectDefinitionUpdate`），
 * 「晶片上寫什麼」才會跟「點下去會發生什麼」一致：
 * - `latest`：版本相同，按下去會跳「已經是最新」視窗。
 * - `available`：市集有更新的版本，按下去直接換定義（除非新定義跟已綁的 Cube 不合）。
 * - `downgrade`：市集版本比現在舊（回滾或綁到舊索引），按下去會被擋下。
 * - `unknown`：比不出來 —— 沒綁市集、市集裡沒有這個來源條目。按下去只會得到一句錯誤。
 *
 * 版本字串壞掉（不是合法 semver）時算 `available` 而不是 `unknown`：那跟更新流程的
 * 判斷一致（能不能裝留給檔案解析與契約驗證去擋），不因為排版錯誤就假裝沒新版。
 */
export type DefinitionUpdateState = "latest" | "available" | "downgrade" | "unknown";

export function definitionUpdateState(
  installedVersion: string,
  entryVersion: string | null,
): DefinitionUpdateState {
  // 沒有來源條目＝沒有東西可比：不是「有新版」，也不是「已最新」。
  if (entryVersion === null) return "unknown";
  const cmp = compareVersions(entryVersion, installedVersion);
  if (cmp === 0) return "latest";
  if (cmp !== null && cmp < 0) return "downgrade";
  return "available";
}

/** 已安裝的 Skill / Assistant 來源狀態（鍵＝市集條目 id）。 */
export interface InstalledOfficialResource {
  /** 資源自己的 id（`skills.id` / `assistants.id`），畫面連回它的頁面用。 */
  id: string;
  /** 來源版本；`null`＝版本未記錄（本次改版前的舊資料，或本機建立的同名資源）。 */
  version: string | null;
  /**
   * 內容跟安裝當下不同＝管理員在本機分叉了。
   *
   * 分叉之後市集**不再覆寫**（不再有「確認後覆蓋」）；要回到官方線只能到資源
   * 自己的頁面按「還原市集版」。
   */
  modified: boolean;
}

export interface OfficialResourceStates {
  installed: Record<string, InstalledOfficialResource>;
  /** 市集上每個 Skill / Assistant 條目的版本（鍵＝條目 id）。 */
  latest: Record<string, string>;
  /** 市集載入失敗的原因；不為 `null` 時 `latest` 是空的，畫面只能顯示已安裝狀態。 */
  error: string | null;
}

/**
 * 一次撈齊「已安裝的官方 Skill / Assistant」與「市集上最新的版本」。
 *
 * 市集載入失敗不是致命錯誤：`/marketplace` 與列表頁都還是要畫得出來，
 * 只是少了「有新版本」這一欄。把失敗原因帶回畫面，比整個頁面 500 好。
 */
export function officialResourceStatesFrom(
  skills: SkillRecord[],
  assistants: AssistantRecord[],
  entries: MarketplaceCubeEntry[],
  error: string | null = null,
): OfficialResourceStates {
  const result: OfficialResourceStates = { installed: {}, latest: {}, error };
  for (const skill of skills) {
    if (!skill.source) continue;
    result.installed[skill.source] = {
      id: skill.id,
      version: skill.sourceVersion,
      modified: skillIsLocallyModified(skill),
    };
  }
  for (const assistant of assistants) {
    if (!assistant.source) continue;
    result.installed[assistant.source] = {
      id: assistant.id,
      version: assistant.sourceVersion,
      modified: assistantIsLocallyModified(assistant),
    };
  }
  for (const entry of entries) {
    const kind = entry.kind ?? "cube";
    if (kind !== "skill" && kind !== "assistant") continue;
    result.latest[entry.id] = entry.version;
  }
  return result;
}

/**
 * 「有沒有新版」比的是**我的貨架**，不是市集。
 *
 * 官方 Skill／Assistant 是從貨架裝進來的（`installShelfEntries()`），新版也是
 * 上架到貨架之後才進得來 —— 所以貨架就是它們的來源。市集（上線）只在真的去
 * 上線抓貨時才有意義，那時下載完成也會上架，這裡照樣看得到。
 */
export async function loadOfficialResourceStates(deps: Deps): Promise<OfficialResourceStates> {
  const [skills, assistants] = await Promise.all([
    listSkills(deps.store),
    listAssistants(deps.store),
  ]);
  try {
    const loaded = loadShelfMarketplace(deps);
    return officialResourceStatesFrom(skills, assistants, await loaded.cube.listCubes());
  } catch (error) {
    return officialResourceStatesFrom(
      skills,
      assistants,
      [],
      `讀取貨架清單失敗：${(error as Error).message}`,
    );
  }
}

/** 某個 Cube 目前在平台／工作區的安裝狀況（市集卡片用）。 */
export interface InstalledCubeState {
  /** 已安裝的版本（新→舊）。 */
  versions: string[];
  /** 平台綁定在哪個插槽、哪一版；沒綁在平台＝`null`。 */
  boundSlot: string | null;
  boundVersion: string | null;
  /** 有幾個工作區安裝使用這個 Cube（不分版本）。 */
  workspaceInstalls: number;
}

/**
 * 一次撈出所有 Cube 的安裝／綁定狀態。
 *
 * 市集卡片要回答「這顆 Cube 現在是不是平台綁定中、綁哪一版、還有幾個工作區在
 * 用它」——這些都不是 `listCubeVersions()` 回答得了的。用一次 join 查，避免每張
 * 卡片各查一次。
 *
 * **一個 store 就是一個工作區**，所以「平台安裝」與「工作區安裝」不再靠
 * `workspace_id` 區分：這個庫裡的安裝全部屬於這一個工作區。綁定表也只認得
 * 自己那一列（`bindings` 沒有 `workspace_id`）。
 */
export async function cubeInstallStates(
  store: PlatformStore,
): Promise<Record<string, InstalledCubeState>> {
  const rows = await store.all<{
    cube_id: string;
    version: string;
    installation_id: string;
    slot: string | null;
  }>(
    `SELECT v.cube_id, v.version, i.id AS installation_id, b.slot
       FROM cube_installations i
       JOIN cube_versions v ON v.id = i.cube_version_id
       LEFT JOIN bindings b ON b.installation_id = i.id AND b.binding_mode = 'bound'`,
  );
  const out: Record<string, InstalledCubeState & { unbound: number }> = {};
  for (const row of rows) {
    const state = (out[row.cube_id] ??= {
      versions: [],
      boundSlot: null,
      boundVersion: null,
      workspaceInstalls: 0,
      unbound: 0,
    });
    if (!state.versions.includes(row.version)) state.versions.push(row.version);
    if (row.slot) {
      state.boundSlot = row.slot;
      state.boundVersion = row.version;
    } else {
      state.unbound += 1;
    }
  }
  const result: Record<string, InstalledCubeState> = {};
  for (const [cubeId, state] of Object.entries(out)) {
    result[cubeId] = {
      versions: state.versions.sort((a, b) => {
        const cmp = compareVersions(a, b);
        return cmp === null ? 0 : -cmp;
      }),
      boundSlot: state.boundSlot,
      boundVersion: state.boundVersion,
      workspaceInstalls: state.unbound,
    };
  }
  return result;
}

/**
 * Skill / Assistant 的更新狀態，語意跟插槽定義完全一樣（`definitionUpdateState`）。
 *
 * 差別只在「已安裝版本」可能是 `null`（舊資料沒有來源版本）：那時回 `unknown`，
 * 畫面要寫「版本未記錄」而不是「已最新」——後者是在說一個查不到的事實。
 */
export function resourceUpdateState(
  installedVersion: string | null,
  entryVersion: string | null,
): DefinitionUpdateState {
  if (!installedVersion || !entryVersion) return "unknown";
  return definitionUpdateState(installedVersion, entryVersion);
}

interface CachedIcon {
  bytes: Uint8Array | null;
  expiresAt: number;
}

/** 圖示快取 5 分鐘：來源目錄的圖可以換（上線重上架、貨架換了 icon），不該永久黏住。 */
const ICON_CACHE_TTL_MS = 5 * 60 * 1000;
const iconCache = new Map<string, CachedIcon>();

/**
 * 一筆市集上的貨，對**本機**來說是什麼狀態。
 *
 * - `new`：我的貨架上沒有這個 id（新商品）。
 * - `update`：我有一份，但市集那一版比我的新。
 * - `same`：我已經有同樣（或更新）的版本，沒有事要做。
 */
export type MarketplaceListingState = "new" | "update" | "same";

export interface MarketplaceListingRow {
  /** 市集上的那一筆（`new`／`update` 一定有完整欄位）。 */
  entry: MarketplaceCubeEntry;
  state: MarketplaceListingState;
  /** 我的貨架上的版本；沒有這筆貨就是 `null`。 */
  localVersion: string | null;
}

export interface MarketplaceListing {
  rows: MarketplaceListingRow[];
  /** 有幾筆拿不到明細（上線的 `detail` 壞了）：畫面要講，不能假裝沒有這一筆。 */
  failedDetails: number;
}

/** 一次抓幾個明細。與 `official.upline.http` 宣告的 `maxConcurrency` 一致。 */
const DETAIL_CONCURRENCY = 4;

/**
 * 把市集的**庫存清單**（可能只有 id 與版本）補成畫得出來的卡片。
 *
 * ## 為什麼要這一層
 *
 * 對上線拿貨拆成三階段：清單（全商品，只有 id 與版本）→ 明細（一筆）→ 檔案。
 * 清單便宜到可以每次開頁面都拿一次，所以「有沒有新商品／有沒有更新的商品」
 * 用清單比就夠了 —— **不必把整份目錄的說明、歷史版本、checksum 都搬過來**。
 *
 * 只有真的要畫卡片的那幾筆才去問明細，而且：
 * - 我的貨架上**已經有同樣版本**的那幾筆（`same`）連問都不用問：名稱與類型
 *   本機就有，版本用市集那一版。
 * - `new`／`update` 才問 `detail`。這正是「分頁切到新商品／更新的商品」那個
 *   檢視省下來的地方。
 *
 * 明細拿不到時**不編名字**：留 id 當標題並計數（`failedDetails`），畫面說得出來
 * 「有幾筆沒載入」，而不是安靜地少一筆。
 */
export async function enrichMarketplaceListing(
  deps: Deps,
  loaded: LoadedMarketplace,
  items: Array<Partial<MarketplaceCubeEntry> & { id: string; version: string }>,
  /**
   * 只補這一種狀態的明細。
   *
   * 頁面切到「已最新」時，畫面上不會出現任何新商品／可更新——為它們付的 detail
   * 傳輸就是純浪費。所以呼叫端把目前的篩選帶進來，其餘的留在「只有 id 與版本」。
   * 沒帶＝每一筆差集都要（預設的「全部」檢視）。
   */
  options: { only?: MarketplaceListingState | null } = {},
): Promise<MarketplaceListing> {
  // 本機貨架：有貨就知道名稱／類型，也看得出「有沒有新版」。讀不到就當成空的
  // （貨架壞掉不該讓整頁掛掉，只是每筆都會變成「新商品」）。
  let shelfById = new Map<string, MarketplaceCubeEntry>();
  try {
    for (const entry of readShelfIndex(deps)) {
      shelfById.set(entry.id, entry as unknown as MarketplaceCubeEntry);
    }
  } catch {
    shelfById = new Map();
  }

  let failedDetails = 0;
  const rows: MarketplaceListingRow[] = new Array(items.length);
  let cursor = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      const index = cursor++;
      if (index >= items.length) return;
      const item = items[index]!;
      const local = shelfById.get(item.id) ?? null;
      const localVersion = local?.version ?? null;
      const cmp = localVersion ? compareVersions(item.version, localVersion) : null;
      const state: MarketplaceListingState = !localVersion
        ? "new"
        : cmp !== null && cmp > 0
          ? "update"
          : "same";

      // 已經完整（本機貨架、舊上線、拿自己的貨架當上線）就不必再問。
      if (typeof item.name === "string" && typeof item.type === "string") {
        rows[index] = { entry: item as MarketplaceCubeEntry, state, localVersion };
        continue;
      }
      // 已經有同樣版本：卡片要的名稱／類型本機就有，不必為它發一個請求。
      // 版本一律用**市集的**那一版 —— 卡片講的是「市集上有什麼」。
      if (state === "same" && local) {
        rows[index] = {
          entry: {
            ...local,
            version: item.version,
            versions: [{ version: item.version }],
            sizeBytes: undefined,
            checksum: undefined,
          },
          state,
          localVersion,
        };
        continue;
      }
      // 這一種狀態現在不會被畫出來：不必為它問明細。
      if (options.only && options.only !== state) {
        rows[index] = {
          entry: {
            ...(local ?? {}),
            id: item.id,
            name: local?.name ?? item.id,
            version: item.version,
            type: (local?.type ?? "cube") as MarketplaceCubeEntry["type"],
            ...(local?.kind ? { kind: local.kind } : {}),
            versions: [{ version: item.version }],
          },
          state,
          localVersion,
        };
        continue;
      }
      const detail = await findMarketplaceEntry(loaded, item.id).catch(() => null);
      if (detail) {
        rows[index] = { entry: detail, state, localVersion };
        continue;
      }
      failedDetails += 1;
      rows[index] = {
        entry: {
          id: item.id,
          name: item.id,
          version: item.version,
          type: (local?.type ?? "cube") as MarketplaceCubeEntry["type"],
          ...(local?.kind ? { kind: local.kind } : {}),
          versions: [{ version: item.version }],
        },
        state,
        localVersion,
      };
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(DETAIL_CONCURRENCY, Math.max(1, items.length)) }, worker),
  );
  return { rows, failedDetails };
}

/**
 * 找**一個**條目：來源有 `describeCube()` 就只問那一筆，否則退回整份清單自己找。
 *
 * 這不是提早最佳化。走 HTTP 的上線把目錄拆成「清單＋每一筆的 detail」兩階段
 * （`official.upline.http` 1.2.0），所以「只缺一筆」的呼叫端（圖示路由）若走
 * `listCubes()`，代價是**整份目錄 ＋ 每一筆各一次請求** —— 一個頁面九張卡，
 * 就是一張圖拉一次全目錄。契約的 `describeCube()` 就是為這件事存在的。
 */
export async function findMarketplaceEntry(
  loaded: LoadedMarketplace,
  entryId: string,
): Promise<MarketplaceCubeEntry | null> {
  if (typeof loaded.cube.describeCube === "function") {
    return loaded.cube.describeCube(entryId);
  }
  const entries = await loaded.cube.listCubes();
  return entries.find((entry) => entry.id === entryId) ?? null;
}

/**
 * 條目自己的圖示（PNG 位元組），沒有就回 `null`。
 * 圖示是二進位，`listCubes()` 不該扛它：一個頁面九張卡，卻要為每張卡重讀一次
 * 清單太浪費，所以在這裡按 `條目 id` 快取。快取 key 帶來源與條目 id，換來源時
 * 不會拿到上一個市集的圖。
 *
 * 舊市集沒有 `fetchIcon`（契約是選填的）就一律回 `null`，由呼叫端退回類型圖。
 */
export async function loadMarketplaceIcon(
  loaded: LoadedMarketplace,
  entryId: string,
): Promise<Uint8Array | null> {
  const cacheKey = `${loaded.source}:${loaded.key}:${entryId}`;
  const cached = iconCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.bytes;

  let icon: Uint8Array | null = null;
  if (typeof loaded.cube.fetchIcon === "function") {
    try {
      const bytes = await loaded.cube.fetchIcon(entryId);
      if (isPng(bytes)) {
        icon = bytes;
      } else if (bytes) {
        console.warn(`[marketplace] 條目 ${entryId} 的圖示不是合法 PNG（超過 64KB 或檔頭不符），改用類型圖`);
      }
    } catch (error) {
      // 圖示壞掉不該讓整個市集頁掛掉：記一筆、退回類型圖就好。
      console.warn(`[marketplace] 讀取 ${entryId} 的圖示失敗：${(error as Error).message}`);
    }
  }
  iconCache.set(cacheKey, { bytes: icon, expiresAt: Date.now() + ICON_CACHE_TTL_MS });
  return icon;
}

/** 已安裝的 Cube 從**自己的套件**讀圖示（`cube.json` 的 `icon`）；沒有回 `null`。 */
export async function loadInstalledCubeIcon(
  deps: Deps,
  version: { cubeId: string; version: string; manifest: { icon?: string } },
): Promise<Uint8Array | null> {
  const iconPath = version.manifest.icon;
  if (!iconPath) return null;
  const path = join(cubeDirFor(deps.config.paths, version.cubeId, version.version), iconPath);
  if (!existsSync(path)) return null;
  const bytes = new Uint8Array(readFileSync(path));
  return isPng(bytes) ? bytes : null;
}

export interface DownloadResult {
  ref: string;
  kind: MarketplaceResourceKind;
  /** false 代表版本 / 資源已存在，只做更新或跳過。 */
  created: boolean;
  /**
   * 更新前的來源版本（只有 Skill / Assistant 有）；第一次安裝是 `null`。
   * 給稽核與提示訊息用，讓「更新」看得出從哪一版換到哪一版。
   */
  previousVersion?: string | null;
  /** 實際安裝的版本（插槽是定義自己的版本）。 */
  version: string;
  /** 這份位元組與清單上的 `checksum` 對照結果（見 `ChecksumState`）。 */
  checksum: ChecksumState;
}

/**
 * 下載內容與清單宣稱的 checksum 的對照結果。
 *
 * - `verified`：清單有給、內容相符。
 * - `missing`：清單沒給這一版的 checksum（舊市集、手寫的靜態目錄），沒得比。
 * - `not_fetched`：沒有下載（這個版本已經在庫裡），也就沒有東西要驗。
 */
export type ChecksumState = "verified" | "missing" | "not_fetched";

/** 市集下載的額外選項。 */
export interface DownloadOptions {
  /** 要安裝的版本；省略＝條目的目前版本。 */
  version?: string;
}

/** 下載內容的 sha256（hex）：與清單上的 `checksum` 對照用。 */
function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/**
 * 清單上「這一個版本」宣稱的 checksum；沒有就回 `null`。
 *
 * 指定舊版時**不能**拿 `entry.checksum` 去比 —— 那是目前版本的，比了必定不符
 * （那不是被篡改，是我們拿錯東西比）。所以只有 `versions[]` 裡那一筆能代表舊版。
 */
function expectedChecksum(entry: MarketplaceCubeEntry, version: string): string | null {
  const listed = entryVersions(entry)
    .find((item) => item.version === version)
    ?.checksum?.trim()
    .toLowerCase();
  if (listed) return listed;
  if (version !== entry.version) return null;
  const own = entry.checksum?.trim().toLowerCase();
  return own ? own : null;
}

/**
 * 驗一次 checksum：**不符就丟**，不是警告。
 *
 * 不符＝這份位元組不是清單說的那一份，裝進去就是把「別人給的東西」當成「市集
 * 說的那個東西」。清單沒給就放行（`missing`）—— 舊市集與手寫的靜態目錄沒有這個
 * 欄位，硬擋會把它們全打死，所以退回「沒得比」，並讓呼叫端把這件事講出來。
 */
function verifyChecksum(
  entry: MarketplaceCubeEntry,
  version: string,
  bytes: Uint8Array,
): ChecksumState {
  const expected = expectedChecksum(entry, version);
  if (!expected) return "missing";
  const actual = sha256Hex(bytes);
  if (actual !== expected) {
    throw Errors.marketplaceChecksumMismatch(
      `${entry.id}@${version}`,
      expected.slice(0, 16),
      actual.slice(0, 16),
    );
  }
  return "verified";
}

/**
 * 依條目的 `kind` 分流：
 * - `cube`：檢查配額後解壓、驗證 manifest、寫入 `cube_versions`；
 * - `skill` / `assistant`：市集封套的 `payload` 寫入 `skills` / `assistants`（不是 Cube）；
 * - `slot`：市集封套的 `payload`（插槽定義）寫入 `slots`。七大核心插槽只能
 *   由官方市集（`official.slot.*`）提供，換版本就是就地更新 —— 這是「插槽改版
 *   不用換平台版本」的落地點（規劃書 §4.1）。
 *
 * `options.version` 指定舊版時，市集必須實作 `fetchCubeVersion`（沒有就丟
 * `marketplace.version_unavailable`，不會偷偷裝最新版）。
 */
/**
 * 把剛下載的貨放上「我的貨架」。
 *
 * 下載＝取得一件我有的貨，所以它跟我自己上傳的 zip 一樣要出現在貨架清單上
 * （綁定只列貨架上的東西）。貨架合約是「四類一律 zip」：舊市集可能回純 JSON，
 * 這裡補成 `entry.json` 的 zip。
 *
 * 上架失敗不讓下載失敗：貨已經裝進資源庫了，硬要回滾反而是丢東西。只記一筆
 * 警告 —— 真的遇到時，畫面上「我的貨架」沒有這一筆就是線索。
 */
function shelveDownloaded(
  deps: Deps,
  entry: MarketplaceCubeEntry,
  version: string,
  bytes: Uint8Array,
): void {
  // 已經在貨架上（同一版）就不要再寫一次：開機／setup 的官方基本貨會從市集
  // 「下載」回來（那個市集就是自己的貨架），重寫會把 `origin: "official"` 蓋成
  // 「市集下載」—— 全新的機器一開機，官方基本貨就全部變成市集下載來的。
  const existing = readShelfIndex(deps).find((candidate) => candidate.id === entry.id);
  if (existing?.versions.some((item) => item.version === version)) return;
  const isZip = bytes.byteLength >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b;
  try {
    addToShelf(deps, {
      kind: (entry.kind ?? "cube") as ShelfKind,
      id: entry.id,
      name: entry.name,
      nameEn: entry.nameEn,
      version,
      type: entry.type,
      description: entry.description,
      entitlement: entry.entitlement,
      origin: "marketplace",
      bytes: isZip ? bytes : new Uint8Array(zipSync({ "entry.json": bytes }, { level: 6 })),
    });
  } catch (error) {
    console.warn(`[shelf] 下載後上架失敗（${entry.id}@${version}）：${(error as Error).message}`);
  }
}

export async function downloadMarketplaceEntry(
  deps: Deps,
  loaded: LoadedMarketplace,
  entry: MarketplaceCubeEntry,
  /**
   * 已經抓下來的資源檔。
   *
   * 呼叫端想「先看清內容再決定要不要安裝」時（骨架頁的定義更新：新定義會不會讓
   * 現在的 Cube 失效），會先 `fetchCube()` 一次拿去比對；不傳進來的話這裡會再抓
   * 一次同一個條目，等於一次點擊跑兩趟市集。
   */
  prefetched?: Uint8Array,
  options: DownloadOptions = {},
): Promise<DownloadResult> {
  const kind = entry.kind ?? "cube";
  const version = options.version ?? entry.version;

  // Cube 的版本已經在庫裡＝不會安裝任何東西，所以也不必抓（抓了只是多一趟）。
  if (kind === "cube") {
    const existing = await getCubeVersionByRef(deps.store, entry.id, version);
    if (existing) {
      return {
        ref: `${entry.id}@${version}`,
        kind,
        created: false,
        version,
        checksum: "not_fetched",
      };
    }
  }

  const bytes = prefetched ?? (await fetchEntryBytes(loaded, entry, version));
  // 驗在「安裝之前」：不符就什麼都不寫，資源庫與貨架都不留半成品。
  const checksum = verifyChecksum(entry, version, bytes);

  if (kind === "cube") {
    await assertQuota(deps.store, bytes.byteLength);
    const installed = await installCubeFromZip(deps.store, deps.config.paths, bytes, {
      status: "published",
    });
    shelveDownloaded(deps, entry, installed.version, bytes);
    return {
      ref: `${installed.cubeId}@${installed.version}`,
      kind,
      created: true,
      version,
      checksum,
    };
  }

  const envelope = decodeResourceEnvelope(bytes, kind);

  if (kind === "slot") {
    const parsed = slotResourceSchema.safeParse(envelope);
    if (!parsed.success) {
      throw new Error(`插槽定義格式不正確：${parsed.error.issues[0]?.message ?? "未知錯誤"}`);
    }
    if (parsed.data.id !== entry.id) {
      throw new Error(`插槽資源 id 與市集條目不一致：條目 ${entry.id}，檔案 ${parsed.data.id}`);
    }
    const result = await installSlot(deps.store, {
      resourceId: entry.id,
      version: parsed.data.version,
      definition: parsed.data.payload,
    });
    shelveDownloaded(deps, entry, parsed.data.version, bytes);
    return {
      ref: `${entry.id}@${parsed.data.version}`,
      kind,
      created: result.created,
      version: parsed.data.version,
      checksum,
    };
  }

  if (kind === "skill") {
    const payload = parseSkillPayload(bytes);
    const existing = await getSkillBySlug(deps.store, payload.slug);
    assertResourceInstallAllowed(existing, existing ? skillIsLocallyModified(existing) : false);
    const installed = await installSkill(deps.store, payload, {
      id: entry.id,
      version,
      hash: hashSkillContent(payload),
    });
    shelveDownloaded(deps, entry, version, bytes);
    return {
      ref: `skill.${payload.slug}`,
      kind,
      created: installed.created,
      previousVersion: installed.previousVersion,
      version,
      checksum,
    };
  }

  const payload = parseAssistantPayload(bytes);
  const existing = await getAssistantBySlug(deps.store, payload.slug);
  assertResourceInstallAllowed(
    existing,
    existing ? assistantIsLocallyModified(existing) : false,
  );
  const installed = await installAssistant(deps.store, payload, {
    id: entry.id,
    version,
    hash: hashAssistantContent(payload),
  });
  shelveDownloaded(deps, entry, version, bytes);
  return {
    ref: `assistant.${payload.slug}`,
    kind,
    created: installed.created,
    previousVersion: installed.previousVersion,
    version,
    checksum,
  };
}

/**
 * 安裝前的守門：本機分叉不再被市集覆寫；本機建立的同名資源也不能被吃。
 *
 * 這道檢查放在服務層而不是只放在畫面：`/marketplace/:id/download` 是
 * 一般的 POST，任何人都能直接打；只在卡片上「藏起按鈕」擋不住它。
 *
 * 分叉（`source_hash` 與現況不同）＝管理員把這個資源改成自己的版本了，市集
 * **沒有**任何「確認後覆蓋」的路徑；要回官方線只能從資源自己的頁面按
 * 「還原市集版」（`restoreResourceFromMarketplace`）。
 */
export function assertResourceInstallAllowed(
  existing: { name: string; source: string | null } | null,
  modified: boolean,
): void {
  if (!existing) return;
  // 沒有來源＝不是從市集裝的（或舊到來不及補標記）。同名不代表同一份資源。
  if (!existing.source) {
    throw new AppError(
      "resource.local_conflict",
      409,
      `「${existing.name}」是本機建立的資源，同名資源不會自動覆蓋；請先改名或自行調整`,
    );
  }
  if (modified) throw Errors.resourceForked(existing.name);
}

export interface RestoreResult {
  ref: string;
  /** 實際安裝回來的版本。 */
  version: string;
  /** false＝市集已經沒有分叉當時那一版，改裝目前版本（不是回到原點）。 */
  exact: boolean;
}

/**
 * 把分叉的 Skill / Assistant 還原成**貨架版**（資源自己的頁面才有這顆按鈕）。
 *
 * 目標是**分叉當時的來源版本**（`source_version`），還原完 `source_hash` 會重新
 * 對上，卡片就又能正常更新。貨架若已經沒有那一版（下架了、或只留著 zip 的最新
 * 一版），退回目前版本並用 `exact: false` 告訴畫面「不是回到原本那一版」。
 */
export async function restoreResourceFromMarketplace(
  deps: Deps,
  kind: "skill" | "assistant",
  resourceId: string,
  /** 已經載入好的市集（測試與「同一請求只載一次」的呼叫端用；不傳就自己載）。 */
  loadedMarket?: LoadedMarketplace,
): Promise<RestoreResult> {
  const record =
    kind === "skill"
      ? await getSkill(deps.store, resourceId)
      : await getAssistant(deps.store, resourceId);
  if (!record) {
    throw Errors.notFound(kind === "skill" ? "Skill 不存在" : "Assistant 不存在");
  }
  if (!record.source) {
    throw Errors.badRequest("這個資源沒有來源版本（不是從貨架／市集裝進來的），沒有官方版可以還原");
  }
  const loaded = loadedMarket ?? loadShelfMarketplace(deps);
  const entry = (await loaded.cube.listCubes()).find(
    (candidate) => candidate.id === record.source && (candidate.kind ?? "cube") === kind,
  );
  if (!entry) throw Errors.notFound(`貨架上找不到來源 ${record.source}`);

  const target = record.sourceVersion ?? entry.version;
  let version = target;
  let bytes: Uint8Array;
  try {
    bytes = await fetchEntryBytes(loaded, entry, target);
  } catch (cause) {
    if (target === entry.version) throw cause;
    version = entry.version;
    bytes = await fetchEntryBytes(loaded, entry, version);
  }
  // 還原走的是「我的貨架」：這裡不符＝自己的貨架檔案壞了或被人換了，
  // 比照下載把他擋下來比裝回去更重要。
  verifyChecksum(entry, version, bytes);

  if (kind === "skill") {
    const payload = parseSkillPayload(bytes);
    if (payload.slug !== record.slug) {
      throw Errors.conflict(
        `貨架版的 slug 是 ${payload.slug}，跟本機的 ${record.slug} 不同；這不是同一份資源，請自行改名或刪除後重新安裝`,
      );
    }
    await installSkill(deps.store, payload, {
      id: entry.id,
      version,
      hash: hashSkillContent(payload),
    });
    return { ref: `skill.${payload.slug}`, version, exact: version === target };
  }

  const payload = parseAssistantPayload(bytes);
  if (payload.slug !== record.slug) {
    throw Errors.conflict(
      `市集版的 slug 是 ${payload.slug}，跟本機的 ${record.slug} 不同；這不是同一份資源，請自行改名或刪除後重新安裝`,
    );
  }
  await installAssistant(deps.store, payload, {
    id: entry.id,
    version,
    hash: hashAssistantContent(payload),
  });
  return { ref: `assistant.${payload.slug}`, version, exact: version === target };
}

/** 解開市集封套並確認 `kind` 跟呼叫端預期的一樣。 */
export function decodeResourceEnvelope(
  bytes: Uint8Array,
  kind: MarketplaceResourceKind,
): { kind?: string; payload?: unknown } {
  // 貨架的四類商品一律 zip：slot／skill／assistant 的信封包在 `entry.json` 裡。
  // 舊市集仍可能回純 JSON，兩種都收（ZIP 檔頭 `PK`）。
  let raw = bytes;
  if (bytes.byteLength >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b) {
    try {
      const files = unzipSync(bytes);
      raw = files["entry.json"] ?? files["index.json"] ?? raw;
    } catch (error) {
      throw new Error(`資源檔不是合法 zip：${(error as Error).message}`);
    }
  }
  let envelope: { kind?: string; payload?: unknown };
  try {
    envelope = JSON.parse(new TextDecoder().decode(raw));
  } catch {
    throw new Error("資源檔不是合法 JSON");
  }
  if (envelope.kind && envelope.kind !== kind) {
    throw new Error(`資源種類不一致：市集條目 ${kind}，檔案 ${envelope.kind}`);
  }
  return envelope;
}

/**
 * 解析市集上的 Skill / Assistant payload。
 *
 * 抽出來給兩條路共用：下載安裝，以及開機時回收舊資料的來源版本
 * （`adoptLegacyOfficialResources`）—— 兩邊若各寫一份 zod 驗證，遲早會有一邊
 * 忘記改。
 */
export function parseSkillPayload(bytes: Uint8Array): SkillInput {
  const parsed = skillSchema.safeParse(decodeResourceEnvelope(bytes, "skill").payload);
  if (!parsed.success) throw new Error("Skill 內容格式不正確");
  return parsed.data;
}

export function parseAssistantPayload(bytes: Uint8Array): AssistantInput {
  const parsed = assistantSchema.safeParse(decodeResourceEnvelope(bytes, "assistant").payload);
  if (!parsed.success) throw new Error("Assistant 內容格式不正確");
  return parsed.data;
}

