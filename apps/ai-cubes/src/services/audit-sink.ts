/**
 * 稽核插槽（`audit`）的載入器。
 *
 * ## 這個插槽在做什麼
 *
 * 稽核日誌本身也是 Cube（「萬物皆 Cube」）。平台只認 `AuditSink` 介面，
 * 實際把紀錄放到哪裡由 `audit` 插槽的綁定決定：
 *
 * | 綁定 | 行為 |
 * | --- | --- |
 * | `official.audit.jsonl`（預設） | 一天一檔的 JSONL，保留期到就刪檔 |
 * | 未來的 `export` / `secure` / `email` 版 | 換綁定即可，平台程式不動 |
 * | 沒有可用綁定 | **稽核停用**：不寫任何紀錄，也不退回 `sys_audit_logs` |
 *
 * `audit` 是**選配插槽**，不在核心插槽裡，平台就緒檢查也不看它：沒裝
 * 就沒有稽核，平台照常跑。跟 `db` 的差別在這裡——沒有資料庫就沒有平台，
 * 沒有稽核只是少了紀錄。
 *
 * 開機時會補上預設綁定（跟 `db` 一樣），所以「全新安裝」就有稽核；補綁定
 * 只做一次，之後管理員換綁到別的 audit-cube 就照新的走。
 *
 * ## 為什麼載入失敗不讓平台起不來
 *
 * 稽核不是必要插槽：cube 壞掉時停用稽核、記一筆 console.error，平台其餘
 * 功能不受影響。
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  activeAuditSink,
  configureAuditSink,
  getInstallation,
  getPlatformBinding,
  getSetting,
  getSlot,
  listCubeVersions,
  setBinding,
  setSetting,
  verifySlotCapability,
  writeAudit,
} from "@aicubes/kernel";
import type { AuditResult, AuditRow, AuditSink, PlatformStore } from "@aicubes/kernel";
import type { CubeManifest, CubeVersionRecord } from "@aicubes/shared";
import type { Deps } from "../config";
import { ensurePlatformInstallation } from "./bootstrap";
import { reloadScheduleSource, SCHEDULE_SLOT } from "./schedule-source";

export const AUDIT_SLOT = "audit";
export const DEFAULT_AUDIT_CUBE = "official.audit.jsonl";
/** 舊資料搬完之後設為 true，避免每次重啟都再搬一次。 */
export const AUDIT_MIGRATED_KEY = "audit.migrated_to_sink";

/** cube 位在 `data/cubes/<id>/<version>`（已安裝）或 `cubes/official/<slug>`（隨程式附帶）。 */
function cubeDirCandidates(deps: Deps, cubeId: string, version: string): string[] {
  const slug = cubeId.replace(/^official\./, "").replace(/\./g, "-");
  return [
    join(deps.config.paths.cubesDir, cubeId, version),
    join(deps.config.paths.root, "cubes", "official", slug),
  ];
}

function readManifest(dir: string): CubeManifest {
  return JSON.parse(readFileSync(join(dir, "cube.json"), "utf8")) as CubeManifest;
}

/** 稽核只寫平台自己的資料，沒有祕密；保留參數是為了跟 db 的載入器形狀一致。 */
function secretsFor(): Record<string, string> {
  return {};
}

/**
 * 把 manifest 宣告的 `requiresSlots` 換成執行期的 handle（`ctx.slots`）。
 *
 * 這是「Cube 互相參照」的第一個實作點：audit-cube 若宣告需要 `db` 插槽，平台
 * 就把**已經開好的那個平台 store** 交給它，而不是讓 cube 自己存連線設定或
 * 另外開一條連線。綁定時 `verifyAgainstScope` 已經確認那個插槽有綁定，所以這裡
 * 理論上不會缺；缺了就是平台還沒實作該插槽的注入 —— 讓載入失敗、稽核停用，
 * 比讓 cube 拿到 `undefined` 之後才炸來得清楚。
 */
function slotHandles(deps: Deps, manifest: CubeManifest): Record<string, unknown> {
  const handles: Record<string, unknown> = {};
  for (const slot of manifest.requiresSlots ?? []) {
    if (slot === "db") {
      handles.db = deps.store;
      continue;
    }
    throw new Error(
      `${manifest.id} 宣告需要 ${slot} 插槽，但平台還沒實作這個插槽的執行期注入`,
    );
  }
  return handles;
}

/** 找出 audit-cube 的實際目錄；找不到就回 null（不拋錯，見檔頭）。 */
function resolveCubeDir(
  deps: Deps,
  cubeId: string,
  version: string,
): { dir: string; manifest: CubeManifest } | null {
  for (const dir of cubeDirCandidates(deps, cubeId, version)) {
    if (existsSync(join(dir, "cube.json"))) {
      return { dir, manifest: readManifest(dir) };
    }
  }
  return null;
}

/**
 * 換綁定或改設定之後，重新載入「載入時就吃設定」的插槽。
 *
 * 有些插槽的 cube 是在載入時把設定讀進記憶體的：稽核（`retentionDays`、
 * `pageSize`）與排程（每日工作的時間表）。存檔後不重載的話，畫面會說
 * 「已儲存」但行為還是舊的。其他插槽的 cube 每次請求都重讀設定（或由各自的
 * 路由處理），不在這裡。
 *
 * 載入失敗時保留原本的實例（各 loader 自己會記 error），不讓一次存檔把正在
 * 運作的稽核或排程弄停。
 */
export async function reloadPlatformSlot(deps: Deps, slot: string): Promise<void> {
  if (slot === AUDIT_SLOT) await openAuditSink(deps);
  if (slot === SCHEDULE_SLOT) await reloadScheduleSource(deps);
}

/** 隨程式附帶的預設 audit-cube 版本（找不到檔案時回 `null`）。 */
function shippedAuditVersion(deps: Deps): string | null {
  const dir = join(deps.config.paths.root, "cubes", "official", "audit-jsonl");
  if (!existsSync(join(dir, "cube.json"))) return null;
  try {
    return readManifest(dir).version;
  } catch {
    return null;
  }
}

/**
 * 資源庫裡的預設 audit-cube：優先用「這次程式附帶的版本」，其次才拿已發佈的。
 *
 * 為什麼要有「附帶的版本」這一手：內建 cube 換版時（新設定欄位、新的 purge
 * 行為），舊版還留在 `sys_cube_versions` 裡，只挑第一筆就會永遠停在舊版。
 */
async function findAuditVersion(deps: Deps): Promise<CubeVersionRecord | null> {
  const versions = await listCubeVersions(deps.store, { status: "published" });
  const candidates = versions.filter((version) => version.cubeId === DEFAULT_AUDIT_CUBE);
  if (candidates.length === 0) return null;
  const shipped = shippedAuditVersion(deps);
  return candidates.find((version) => version.version === shipped) ?? candidates[0];
}

export interface AuditBindingResult {
  installationId: string;
  /** true = 這次開機才補上（或換版）的綁定。 */
  created: boolean;
  /** 這次換版前的版本；沒換版就是 `null`。 */
  upgradedFrom?: string | null;
}

/**
 * 讓 `audit` 插槽的**既有綁定**保持有效：載入它、必要時跟隨內建 cube 換版。
 *
 * **不代綁。** 這是擴充插槽（`place: "rack"`），預設就是空的：剛 setup 完的
 * 平台不該自己佔一個插槽位子，讓卡片看起來像「已就緒」。要稽核就由管理員到
 * `/admin/bindings/audit` 選一顆 —— 那條路徑由 admin 路由寫好綁定再
 * `reloadPlatformSlot()`，不需要這裡憑空建立。
 *
 * 跟 `db` 的自動綁定不同：`db` 沒有綁定平台就跑不起來；稽核沒有綁定只是
 * 「現在不記錄」，平台照常運作（寫入端見 `configureAuditSink(null)`）。
 *
 * ## 內建 cube 換版時會跟著升級
 *
 * 綁定的是**隨程式附帶的預設 cube** 時，程式換版（例如 1.0.0 → 1.1.0 多了
 * `config.schema.json`）就在開機時換綁到新版本，並沿用既有設定（`dir` 不變，
 * 舊紀錄照樣讀得到）。管理員手動換綁到**別顆** cube 時不會被動到。
 */
export async function ensureAuditBinding(deps: Deps): Promise<AuditBindingResult | null> {
  const existing = await getPlatformBinding(deps.store, AUDIT_SLOT);

  // 管理員在綁定頁明確選了「不使用任何 Cube」（`binding_mode = 'none'`）就尊重它：
  // 每次開機與 `reloadPlatformSlot()` 都不要再補回來，否則「解除綁定」等於沒發生。
  if (existing && existing.binding_mode !== "bound") return null;

  // 連綁定列都沒有＝管理員還沒選 Cube（第一次啟動、剛 setup 完都是這個狀態）。
  // 不代綁：擴充插槽預設留空，畫面才會誠實顯示「未綁定」。
  if (!existing) return null;

  const version = await findAuditVersion(deps);

  // 插槽定義會改版（新的一版 `audit` 可能多要一個 API）。補綁定不能只看「資源庫裡
  // 有沒有一顆 audit-cube」：綁一顆不滿足新定義的，等於平台自己造出一個「綁著卻
  // 不能用」的插槽，而且畫面上還會顯示「已就緒」。驗不過就當作沒有可用的 audit-cube
  // （稽核停用，跟完全沒安裝一樣），管理員換一顆合規的就會恢復。
  if (version) {
    const slot = await getSlot(deps.store, AUDIT_SLOT);
    const api = verifySlotCapability(version.manifest, slot);
    if (!api.ok) {
      console.warn(
        `[audit] ${version.cubeId}@${version.version} 不滿足 ${AUDIT_SLOT} 插槽定義，稽核停用：${api.reasons.join("；")}`,
      );
      return null;
    }
  }

  if (existing.installation_id) {
    const installation = await getInstallation(deps.store, existing.installation_id);
    const followsShipped =
      version !== null &&
      installation !== null &&
      installation.version.cubeId === version.cubeId &&
      installation.version.version !== version.version;

    if (!followsShipped) {
      return { installationId: existing.installation_id, created: false };
    }

    // 只搬既有的設定；沒存過的值留給新版 manifest 的預設值（不要在這一步把
    // 預設值寫死進 config，否則以後改預設值就不會生效）。
    const config = { ...installation.config };
    if (!String(config.dir ?? "").trim()) {
      config.dir = join(deps.config.paths.dataDir, "audit");
    }
    const installationId = await ensurePlatformInstallation(deps, version, config);
    await setBinding(deps.store, {
      scope: "platform",
      slot: AUDIT_SLOT,
      installationId,
      bindingMode: "bound",
      allowInherit: false,
    });
    console.log(
      `[audit] 預設 audit-cube 換版：${installation.version.version} → ${version.version}`,
    );
    return { installationId, created: true, upgradedFrom: installation.version.version };
  }

  if (!version) return null;

  const config = { dir: join(deps.config.paths.dataDir, "audit") };
  const installationId = await ensurePlatformInstallation(deps, version, config);
  await setBinding(deps.store, {
    scope: "platform",
    slot: AUDIT_SLOT,
    installationId,
    bindingMode: "bound",
    allowInherit: false,
  });
  return { installationId, created: true };
}

interface AuditCubeInstance {
  driver?: string;
  describe?(): Promise<Record<string, unknown>>;
  append?: unknown;
  query?: unknown;
  actions?: unknown;
  purge?: unknown;
  close?(): unknown;
}

/** 把 cube 回傳的物件包成平台認得的 `AuditSink`，順便把形狀錯誤講清楚。 */
function wrapCube(manifest: CubeManifest, cube: AuditCubeInstance): AuditSink {
  for (const method of ["append", "query", "actions", "purge"] as const) {
    if (typeof cube[method] !== "function") {
      throw new Error(`${manifest.id}@${manifest.version} 缺少 audit-cube 必要方法 ${method}()`);
    }
  }
  let driver = manifest.id;
  return {
    get driver() {
      return driver;
    },
    async describe() {
      const info = (await cube.describe?.()) ?? {};
      if (typeof info.driver === "string") driver = info.driver;
      return info;
    },
    append: (input) =>
      (cube.append as (value: unknown) => Promise<{ id: string; hash: string }>)(input),
    query: (filter) =>
      (cube.query as (value: unknown) => Promise<{ rows: AuditRow[]; total: number }>)(filter),
    actions: (filter) => (cube.actions as (value: unknown) => Promise<string[]>)(filter ?? {}),
    async purge(beforeTs) {
      // 沒給門檻就不傳：由 cube 用自己的設定（`retentionDays`）算，平台不猜。
      const raw = (await (cube.purge as (value: unknown) => Promise<unknown>)(
        beforeTs === undefined ? {} : { beforeTs },
      )) as unknown;
      // 舊版 audit-cube 只回一個數字，別讓它變成 NaN。
      if (typeof raw === "number") return { deleted: raw, cutoff: null, days: null };
      const value = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
      return {
        deleted: Number(value.deleted ?? 0) || 0,
        cutoff: numberOf(value.cutoff),
        days: numberOf(value.retentionDays),
      };
    },
    async close() {
      await Promise.resolve(cube.close?.()).catch(() => undefined);
    },
  };
}

export interface OpenedAuditSink {
  sink: AuditSink;
  installationId: string;
  cubeId: string;
  version: string;
}

export interface AuditSinkStatus {
  enabled: boolean;
  /** `jsonl`／`secure`…；未啟用時 `null`。 */
  driver: string | null;
  /** 綁定的 cube（`cubeId@版本`）；未綁定時 `null`。 */
  cube: string | null;
  /** 保留天數（cube 的 `describe().retentionDays`）；cube 沒說就是 `null`。 */
  retentionDays: number | null;
  /** 每頁筆數（cube 的 `describe().pageSize`）。 */
  pageSize: number | null;
  /** 目前累積的筆數（cube 的 `describe().records`）。 */
  records: number | null;
}

function numberOf(value: unknown): number | null {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : null;
}

/**
 * 目前 sink 自己回報的資訊（`describe()`）。
 *
 * **不碰資料庫**：保留天數、每頁筆數、累積筆數都是 cube 的設定與狀態，平台
 * 只是把它畫出來。沒有 sink（或 describe 壞掉）回 `null`。
 */
export async function auditSinkInfo(): Promise<Record<string, unknown> | null> {
  const sink = activeAuditSink();
  if (!sink) return null;
  try {
    return await sink.describe();
  } catch {
    return null;
  }
}

/** 設定頁與健康度看用：這台現在到底有沒有在記稽核。 */
export async function auditSinkStatus(store: PlatformStore): Promise<AuditSinkStatus> {
  const sink = activeAuditSink();
  if (!sink) {
    return {
      enabled: false,
      driver: null,
      cube: null,
      retentionDays: null,
      pageSize: null,
      records: null,
    };
  }
  const info = await auditSinkInfo();
  const binding = await getPlatformBinding(store, AUDIT_SLOT);
  const installation = binding?.installation_id
    ? await getInstallation(store, binding.installation_id)
    : null;
  const version = installation?.version;
  return {
    enabled: true,
    driver: sink.driver,
    cube: version ? `${version.cubeId}@${version.version}` : null,
    retentionDays: numberOf(info?.retentionDays),
    pageSize: numberOf(info?.pageSize),
    records: numberOf(info?.records),
  };
}

/**
 * 依 `audit` 插槽的綁定載入 audit-cube，並註冊成目前的 sink。
 *
 * 回 `null` 代表「這次沒有可用的 audit-cube」，呼叫端應讓平台退回
 * `sys_audit_logs`（`configureAuditSink(null)`）。
 */
export async function openAuditSink(deps: Deps): Promise<OpenedAuditSink | null> {
  let binding;
  try {
    binding = await ensureAuditBinding(deps);
  } catch (error) {
    console.error("[audit] 補綁定失敗，本次稽核停用：", (error as Error).message);
    configureAuditSink(null);
    return null;
  }
  if (!binding) {
    // 沒綁定（或管理員明確停用）就把執行中的 sink 關掉；否則解綁後它還會繼續寫。
    configureAuditSink(null);
    console.warn(`[audit] ${AUDIT_SLOT} 插槽未綁定，本次稽核停用`);
    return null;
  }

  const installation = await getInstallation(deps.store, binding.installationId);
  if (!installation) {
    console.error("[audit] 綁定指向的安裝不存在，本次稽核停用");
    configureAuditSink(null);
    return null;
  }

  const version = installation.version;
  const resolved = resolveCubeDir(deps, version.cubeId, version.version);
  if (!resolved) {
    console.error(
      `[audit] 找不到 ${version.cubeId}@${version.version} 的檔案，本次稽核停用`,
    );
    configureAuditSink(null);
    return null;
  }

  try {
    const entry = join(resolved.dir, version.manifest.entry ?? "dist/index.js");
    if (!existsSync(entry)) throw new Error(`入口不存在：${entry}`);
    const mod = (await import(pathToFileURL(entry).href)) as {
      default?: { create?: (ctx: unknown) => Promise<unknown> };
      create?: (ctx: unknown) => Promise<unknown>;
    };
    const factory = mod.default ?? mod;
    if (typeof factory.create !== "function") {
      throw new Error(`${version.cubeId} 沒有匯出 create(ctx)`);
    }
    const cube = (await factory.create({
      id: version.cubeId,
      version: version.version,
      config: { ...(version.manifest.defaultConfig ?? {}), ...installation.config },
      secrets: secretsFor(),
      // `requiresSlots` 的執行期 handle（目前只有 db → 平台 store）。
      slots: slotHandles(deps, version.manifest),
      log: (...args: unknown[]) => console.log(`[audit:${version.cubeId}]`, ...args),
    })) as AuditCubeInstance;

    const sink = wrapCube(version.manifest, cube);
    // 先 describe 一次：載入即驗證（目錄寫不進去這種事要開機就知道）。
    await sink.describe();
    configureAuditSink(sink);
    return {
      sink,
      installationId: binding.installationId,
      cubeId: version.cubeId,
      version: version.version,
    };
  } catch (error) {
    console.error("[audit] audit-cube 載入失敗，本次稽核停用：", (error as Error).message);
    configureAuditSink(null);
    return null;
  }
}

function parseDetail(raw: string | null): Record<string, string | number | boolean> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object"
      ? (parsed as Record<string, string | number | boolean>)
      : {};
  } catch {
    return {};
  }
}

export interface AuditMigrationResult {
  migrated: number;
  skipped: boolean;
}

/**
 * 把 `sys_audit_logs` 的舊紀錄搬進 sink（只搬一次）。
 *
 * **hash 會重算**：鏈是「每筆串前一筆」，換了儲存後端就是換了一條鏈。
 * 搬完寫一筆 `audit.migrate` 說明斷點在哪，這樣看得到「什麼時候換的」。
 */
export async function migrateAuditToSink(
  deps: Deps,
  sink: AuditSink,
): Promise<AuditMigrationResult> {
  if (await getSetting(deps.store, AUDIT_MIGRATED_KEY, false)) {
    return { migrated: 0, skipped: true };
  }

  const rows = await deps.store.all<AuditRow>(
    "SELECT * FROM sys_audit_logs ORDER BY ts ASC, id ASC",
  );
  for (const row of rows) {
    await sink.append({
      id: row.id,
      ts: row.ts,
      actorType: row.actor_type,
      actorId: row.actor_id,
      workspaceId: row.workspace_id,
      action: row.action,
      resource: row.resource,
      result: row.result as AuditResult,
      detail: parseDetail(row.detail_json),
    });
  }

  if (rows.length > 0) {
    await deps.store.run("DELETE FROM sys_audit_logs");
  }
  await setSetting(deps.store, AUDIT_MIGRATED_KEY, true);

  if (rows.length > 0) {
    // 搬完才寫這筆：它會是新鏈的第一筆「新事件」，斷點很清楚。
    await writeAudit(deps.store, {
      actorType: "system",
      action: "audit.migrate",
      resource: "audit",
      result: "ok",
      detail: { count: rows.length, source: "sys_audit_logs" },
    });
  }

  return { migrated: rows.length, skipped: false };
}
