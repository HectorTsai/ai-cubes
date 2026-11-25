import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";
import { cubeDirFor, installCubeFromZip } from "@aicubes/cube-loader";
import {
  assistantIsLocallyModified,
  getAssistant,
  getAssistantBySlug,
  getCubeVersionByRef,
  getInstallation,
  getBinding,
  getSkill,
  getSkillBySlug,
  hashAssistantContent,
  hashSkillContent,
  installAssistant,
  installSkill,
  installSlot,
  listAssistants,
  listCubeVersions,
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
import type {
  MarketplaceCubeContract,
  MarketplaceCubeEntry,
  MarketplaceResourceKind,
  MarketplaceVersion,
} from "@aicubes/shared";
import type { Deps } from "../config";
import { assertQuota } from "./storage";
import { isPng } from "./marketplace-icons";

interface MarketplaceCubeCtx {
  id: string;
  config: Record<string, unknown>;
  log: (...args: unknown[]) => void;
}

const cache = new Map<string, MarketplaceCubeContract>();

/** 隨安裝附帶的官方市集 Cube：setup 階段還沒綁定任何插槽時，用它作為來源。 */
export const OFFICIAL_MARKETPLACE_ID = OFFICIAL_MARKETPLACE_CUBE_ID;

function isMarketplaceCube(cube: unknown): cube is MarketplaceCubeContract {
  if (!cube || typeof cube !== "object") return false;
  const candidate = cube as Record<string, unknown>;
  return typeof candidate.listCubes === "function" && typeof candidate.fetchCube === "function";
}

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
  /** 綁定來源才有 installation；內建來源為 null。 */
  installation: InstallationView | null;
  cube: MarketplaceCubeContract;
  /** `binding` = 管理員綁定的市集插槽；`bundled` = 隨程式附帶的官方市集。 */
  source: "binding" | "bundled";
}

function buildCtx(installation: InstallationView): MarketplaceCubeCtx {
  return {
    id: installation.version.cubeId,
    config: { ...(installation.version.manifest.defaultConfig ?? {}), ...installation.config },
    log: (...args: unknown[]) => console.log("[marketplace]", ...args),
  };
}

async function createCube(
  cacheKey: string,
  entryPath: string,
  ctx: MarketplaceCubeCtx,
): Promise<MarketplaceCubeContract | null> {
  const cached = cache.get(cacheKey);
  if (cached) return cached;
  const mod = await import(pathToFileURL(entryPath).href);
  const factory = mod.default ?? mod;
  if (typeof factory.create !== "function") return null;
  const cube = await factory.create(ctx);
  if (!isMarketplaceCube(cube)) return null;
  cache.set(cacheKey, cube);
  return cube;
}

/** 載入平台 marketplace 插槽綁定的 Cube（契約：listCubes / fetchCube，fetchIcon 選填）。 */
async function loadBoundMarketplace(deps: Deps): Promise<LoadedMarketplace | null> {
  const binding = await getBinding(deps.store, "marketplace");
  if (!binding?.installation_id) return null;
  const installation = await getInstallation(deps.store, binding.installation_id);
  if (!installation || installation.status !== "active") return null;

  const entry = installation.version.manifest.entry;
  if (!entry) return null;
  const dir = cubeDirFor(deps.config.paths, installation.version.cubeId, installation.version.version);
  const entryPath = join(dir, entry);
  if (!existsSync(entryPath)) return null;

  const cube = await createCube(
    `${installation.id}@${installation.version.version}`,
    entryPath,
    buildCtx(installation),
  );
  return cube ? { installation, cube, source: "binding" } : null;
}

/**
 * 內建來源：直接載入「資源庫中已安裝」的官方市集 Cube。
 *
 * 這是 setup 階段能從市集取得官方 Assistant / Skill 的關鍵——
 * 市集 Cube 已隨安裝匯入，但依 §7.3 尚未綁定，所以不能走 binding 路徑。
 */
/**
 * 內建市集的 `registryDir` 是相對路徑（預設 `data/marketplace`），市集 cube 會把它
 * 對**行程的工作目錄**解析。平台不一定從專案根目錄啟動（測試、systemd、`--cwd`），
 * 那時相對路徑指到不存在的地方，市集就變成空的 —— 插槽定義也跟著裝不起來，
 * 開機時 `ensureOfficialSlots()` 會「成功但裝了 0 個」。
 *
 * 所以：相對路徑先對 `paths.root` 解析，而且只有解析出來真的有序索引時才換。
 * 工作目錄剛好正確的情況（平常從專案根目錄跑）行為完全不變。
 */
function resolveRegistryDir(
  deps: Deps,
  defaultConfig: Record<string, unknown>,
): Record<string, unknown> {
  const raw = String(defaultConfig.registryDir ?? "");
  if (!raw || isAbsolute(raw)) return { ...defaultConfig };
  const fromRoot = join(deps.config.paths.root, raw);
  if (!existsSync(join(fromRoot, "index.json"))) return { ...defaultConfig };
  return { ...defaultConfig, registryDir: fromRoot };
}

async function loadBundledMarketplace(deps: Deps): Promise<LoadedMarketplace | null> {
  // 已安裝的官方市集可能有好幾版（更新過）。用**版本最高**的那一版，不是
  // 「created_at 最新」的那一列 —— 兩者只在回滾時不同，但回滾時選錯就會拿到
  // 舊的 registry 契約（例如不認得 `versions`）。
  const candidates = (await listCubeVersions(deps.store, { status: "published" }))
    .filter((candidate) => candidate.cubeId === OFFICIAL_MARKETPLACE_ID)
    .sort((a, b) => {
      const cmp = compareVersions(a.version, b.version);
      return cmp === null ? 0 : -cmp;
    });
  // 逐版往下找：最高版本如果檔案不完整（手動清過、安裝中斷），退回下一個
  // 還能用的版本 —— 市集是救援來源，不該因為一版壞掉就整個消失。
  for (const version of candidates) {
    if (!version.manifest.entry) continue;
    const dir = cubeDirFor(deps.config.paths, version.cubeId, version.version);
    const entryPath = join(dir, version.manifest.entry);
    if (!existsSync(entryPath)) continue;
    const config = resolveRegistryDir(deps, version.manifest.defaultConfig ?? {});
    // 快取鍵要帶設定：同一個版本在**不同資料庫**裡可能有不同的 `registryDir`
    // （每個 root 一份 registry）。只按版本 id 快取，第二次就會拿到第一次那個
    // 行程設定的市集 cube ——測試裡兩個暫存 root 交替跑就會踩到。
    const cube = await createCube(`bundled:${version.id}:${String(config.registryDir ?? "")}`, entryPath, {
      id: version.cubeId,
      config,
      log: (...args: unknown[]) => console.log("[marketplace:bundled]", ...args),
    });
    if (cube) return { installation: null, cube, source: "bundled" };
  }
  return null;
}

export async function loadMarketplace(deps: Deps): Promise<LoadedMarketplace | null> {
  return (await loadBoundMarketplace(deps)) ?? (await loadBundledMarketplace(deps));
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

export async function loadOfficialResourceStates(deps: Deps): Promise<OfficialResourceStates> {
  const [skills, assistants] = await Promise.all([
    listSkills(deps.store),
    listAssistants(deps.store),
  ]);
  let loaded: LoadedMarketplace | null = null;
  try {
    loaded = await loadMarketplace(deps);
  } catch (error) {
    return officialResourceStatesFrom(skills, assistants, [], (error as Error).message);
  }
  if (!loaded) {
    return officialResourceStatesFrom(skills, assistants, [], "沒有可用的市集來源");
  }
  try {
    return officialResourceStatesFrom(skills, assistants, await loaded.cube.listCubes());
  } catch (error) {
    return officialResourceStatesFrom(
      skills,
      assistants,
      [],
      `讀取市集清單失敗：${(error as Error).message}`,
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
 * 平台綁定取「installation 的 workspace_id 是 NULL 且有 bound 綁定」那一列；
 * 工作區安裝則是 installation 有 `workspace_id`（含未綁定的安裝）。
 */
export async function cubeInstallStates(
  store: PlatformStore,
): Promise<Record<string, InstalledCubeState>> {
  const rows = await store.all<{
    cube_id: string;
    version: string;
    workspace_id: string | null;
    slot: string | null;
  }>(
    `SELECT v.cube_id, v.version, i.workspace_id, b.slot
       FROM cube_installations i
       JOIN cube_versions v ON v.id = i.cube_version_id
       LEFT JOIN bindings b ON b.installation_id = i.id AND b.binding_mode = 'bound'`,
  );
  const out: Record<string, InstalledCubeState & { workspaces: Set<string> }> = {};
  for (const row of rows) {
    const state = (out[row.cube_id] ??= {
      versions: [],
      boundSlot: null,
      boundVersion: null,
      workspaceInstalls: 0,
      workspaces: new Set<string>(),
    });
    if (!state.versions.includes(row.version)) state.versions.push(row.version);
    if (row.workspace_id === null && row.slot) {
      state.boundSlot = row.slot;
      state.boundVersion = row.version;
    }
    if (row.workspace_id !== null) state.workspaces.add(row.workspace_id);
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
      workspaceInstalls: state.workspaces.size,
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

/** 圖示快取 5 分鐘：市集 registry 的圖可以換（重建 `data/marketplace`），不該永久黏住。 */
const ICON_CACHE_TTL_MS = 5 * 60 * 1000;
const iconCache = new Map<string, CachedIcon>();

/**
 * 條目自己的圖示（PNG 位元組），沒有就回 `null`。
 *
 * 圖示是二進位，`listCubes()` 不該扛它：一個頁面九張卡，卻要為每張卡重讀一次
 * 清單太浪費，所以在這裡按 `條目 id` 快取。快取 key 帶來源（綁定的安裝 id 或
 * `bundled`）與條目 id，換市集來源時不會拿到上一個市集的圖。
 *
 * 舊市集沒有 `fetchIcon`（契約是選填的）就一律回 `null`，由呼叫端退回類型圖。
 */
export async function loadMarketplaceIcon(
  loaded: LoadedMarketplace,
  entryId: string,
): Promise<Uint8Array | null> {
  const cacheKey = `${loaded.source}:${loaded.installation?.id ?? "bundled"}:${entryId}`;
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
}

/** 市集下載的額外選項。 */
export interface DownloadOptions {
  /** 要安裝的版本；省略＝條目的目前版本。 */
  version?: string;
}

/**
 * 依條目的 `kind` 分流：
 * - `cube`：檢查配額後解壓、驗證 manifest、寫入 `cube_versions`；
 * - `skill` / `assistant`：市集封套的 `payload` 寫入 `skills` / `assistants`（不是 Cube）；
 * - `slot`：市集封套的 `payload`（插槽定義）寫入 `slots`。八大核心插槽只能
 *   由官方市集（`official.slot.*`）提供，換版本就是就地更新 —— 這是「插槽改版
 *   不用換平台版本」的落地點（規劃書 §4.1）。
 *
 * `options.version` 指定舊版時，市集必須實作 `fetchCubeVersion`（沒有就丟
 * `marketplace.version_unavailable`，不會偷偷裝最新版）。
 */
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
  const bytes = prefetched ?? (await fetchEntryBytes(loaded, entry, version));

  if (kind === "cube") {
    const existing = await getCubeVersionByRef(deps.store, entry.id, version);
    if (existing) return { ref: `${entry.id}@${version}`, kind, created: false, version };
    await assertQuota(deps.store, bytes.byteLength);
    const installed = await installCubeFromZip(deps.store, deps.config.paths, bytes, {
      status: "published",
    });
    return { ref: `${installed.cubeId}@${installed.version}`, kind, created: true, version };
  }

  const envelope = decodeEnvelope(bytes, kind);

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
    return {
      ref: `${entry.id}@${parsed.data.version}`,
      kind,
      created: result.created,
      version: parsed.data.version,
    };
  }

  if (kind === "skill") {
    const payload = parseSkillPayload(bytes);
    const existing = await getSkillBySlug(deps.store, payload.slug);
    assertInstallAllowed(existing, existing ? skillIsLocallyModified(existing) : false);
    const installed = await installSkill(deps.store, payload, {
      id: entry.id,
      version,
      hash: hashSkillContent(payload),
    });
    return {
      ref: `skill.${payload.slug}`,
      kind,
      created: installed.created,
      previousVersion: installed.previousVersion,
      version,
    };
  }

  const payload = parseAssistantPayload(bytes);
  const existing = await getAssistantBySlug(deps.store, payload.slug);
  assertInstallAllowed(
    existing,
    existing ? assistantIsLocallyModified(existing) : false,
  );
  const installed = await installAssistant(deps.store, payload, {
    id: entry.id,
    version,
    hash: hashAssistantContent(payload),
  });
  return {
    ref: `assistant.${payload.slug}`,
    kind,
    created: installed.created,
    previousVersion: installed.previousVersion,
    version,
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
function assertInstallAllowed(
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
 * 把分叉的 Skill / Assistant 還原成市集版（資源自己的頁面才有這顆按鈕）。
 *
 * 目標是**分叉當時的來源版本**（`source_version`），還原完 `source_hash` 會重新
 * 對上，市集卡片就又能正常更新。市集若已經沒有那一版，退回目前版本並用
 * `exact: false` 告訴畫面「不是回到原本那一版」。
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
    throw Errors.badRequest("這個資源不是從市集來的，沒有官方版可以還原");
  }
  const loaded = loadedMarket ?? (await loadMarketplace(deps));
  if (!loaded) throw Errors.notFound("目前沒有可用的市集來源");
  const entry = (await loaded.cube.listCubes()).find(
    (candidate) => candidate.id === record.source && (candidate.kind ?? "cube") === kind,
  );
  if (!entry) throw Errors.notFound(`市集上找不到來源 ${record.source}`);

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

  if (kind === "skill") {
    const payload = parseSkillPayload(bytes);
    if (payload.slug !== record.slug) {
      throw Errors.conflict(
        `市集版的 slug 是 ${payload.slug}，跟本機的 ${record.slug} 不同；這不是同一份資源，請自行改名或刪除後重新安裝`,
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
function decodeEnvelope(
  bytes: Uint8Array,
  kind: MarketplaceResourceKind,
): { kind?: string; payload?: unknown } {
  let envelope: { kind?: string; payload?: unknown };
  try {
    envelope = JSON.parse(new TextDecoder().decode(bytes));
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
  const parsed = skillSchema.safeParse(decodeEnvelope(bytes, "skill").payload);
  if (!parsed.success) throw new Error("Skill 內容格式不正確");
  return parsed.data;
}

export function parseAssistantPayload(bytes: Uint8Array): AssistantInput {
  const parsed = assistantSchema.safeParse(decodeEnvelope(bytes, "assistant").payload);
  if (!parsed.success) throw new Error("Assistant 內容格式不正確");
  return parsed.data;
}

