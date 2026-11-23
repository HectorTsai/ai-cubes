/**
 * 平台的資料庫來源。
 *
 * 平台自己的資料（帳號、API Key、綁定、稽核、Skill、Assistant…）存在 **db 插槽
 * 綁定的那個 db-cube** 裡，預設是 `official.db.sqlite` → `data/system.db`。
 * 管理員可以改綁別的 db-cube，資料會跟著搬過去。
 *
 * ## 為什麼還需要 `platform.json`
 *
 * 「資料在哪個資料庫」這個問題不能存在它自己描述的資料庫裡 —— 要先知道去哪
 * 讀，才讀得到「該去哪讀」。所以開機的第一手資訊是 `data/platform.json`：
 *
 * ```json
 * { "cubeId": "official.db.sqlite", "version": "1.1.0", "entry": "dist/index.js",
 *   "config": { "engine": "sqlite", "path": "/…/data/system.db" } }
 * ```
 *
 * 它不是第二個真相來源：只有 `writePointer()` 會寫它，而且寫入前一定先確認
 * 新資料庫已經可用（見 `migratePlatformData`）。
 *
 * ## 憑據為什麼只能放在外面
 *
 * db-cube 可能需要密碼（MariaDB 就是）。如果那個密碼存在平台的金鑰庫裡，就會
 * 變成「要開資料庫必須先讀到資料庫裡的密碼」的死結。所以平台資料庫的憑據只能
 * 從環境變數取：`AICUBES_PLATFORM_DB_<金鑰名>`（例如
 * `AICUBES_PLATFORM_DB_MARIADB_PASSWORD`）。
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseConfigSchema } from "@aicubes/cube-loader";
import {
  CubePlatformStore,
  PLATFORM_TABLES,
  getCubeVersionByRef,
  getPlatformBinding,
  platformDatabaseProblem,
  runMigrations,
  setBinding,
  stableStringify,
  verifyBoundInstallation,
} from "@aicubes/kernel";
import type { DbCubeContract, Paths, PlatformStore } from "@aicubes/kernel";
import type { CubeManifest, CubeVersionRecord } from "@aicubes/shared";
import type { Deps } from "../config";
import { ensurePlatformInstallation } from "./bootstrap";

export const DEFAULT_PLATFORM_CUBE = "official.db.sqlite";

export interface PlatformDbPointer {
  cubeId: string;
  version: string;
  entry: string;
  config: Record<string, unknown>;
}

export interface OpenedPlatformDb {
  store: PlatformStore;
  pointer: PlatformDbPointer;
  describe: Record<string, unknown>;
  /** 這次是沿用 platform.json，還是第一次啟動自動決定。 */
  source: "pointer" | "default";
}

interface DbCubeInstance {
  ping?(): Promise<unknown>;
  describe?(): Promise<Record<string, unknown>>;
  query?: unknown;
  exec?: unknown;
  begin?: unknown;
  commit?: unknown;
  rollback?: unknown;
  close?(): unknown;
}

export function platformPointerPath(paths: Paths): string {
  return join(paths.dataDir, "platform.json");
}

export function readPlatformPointer(paths: Paths): PlatformDbPointer | null {
  const file = platformPointerPath(paths);
  if (!existsSync(file)) return null;
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as Partial<PlatformDbPointer>;
    if (!parsed.cubeId || !parsed.version || !parsed.entry) return null;
    return {
      cubeId: parsed.cubeId,
      version: parsed.version,
      entry: parsed.entry,
      config: parsed.config ?? {},
    };
  } catch {
    return null;
  }
}

export function writePlatformPointer(paths: Paths, pointer: PlatformDbPointer): void {
  mkdirSync(paths.dataDir, { recursive: true });
  const file = platformPointerPath(paths);
  writeFileSync(file, `${JSON.stringify(pointer, null, 2)}\n`, { mode: 0o600 });
  chmodSync(file, 0o600);
}

/**
 * `official.db.sqlite` → `cubes/official/db-sqlite`（隨程式附帶的來源目錄）。
 *
 * 目錄名是 cubeId 去掉 `official.` 後把點換成連字號，跟 `cubes/official/` 下
 * 其他 Cube 的慣例一致（`official.agent.react` → `agent-react`）。
 */
function repoCubeDir(paths: Paths, cubeId: string): string {
  const slug = cubeId.replace(/^official\./, "").replace(/\./g, "-");
  return join(paths.root, "cubes", "official", slug);
}

function installedCubeDir(paths: Paths, cubeId: string, version: string): string {
  return join(paths.cubesDir, cubeId, version);
}

function readManifest(dir: string): CubeManifest {
  return JSON.parse(readFileSync(join(dir, "cube.json"), "utf8")) as CubeManifest;
}

/**
 * 找出 db-cube 的實際檔案位置。
 *
 * 先看已安裝的 `data/cubes/…`，再退回隨程式附帶的 `cubes/official/…`。
 * 這個順序很重要：**開機時資料庫還不存在，所以不能用資料庫裡的 installation
 * 紀錄來找它自己**。退回原始碼目錄同時解決了全新安裝第一次啟動的死結。
 */
function resolveCubeDir(
  paths: Paths,
  pointer: PlatformDbPointer,
): { dir: string; manifest: CubeManifest } {
  const installed = installedCubeDir(paths, pointer.cubeId, pointer.version);
  if (existsSync(join(installed, "cube.json"))) {
    return { dir: installed, manifest: readManifest(installed) };
  }
  const repo = repoCubeDir(paths, pointer.cubeId);
  if (existsSync(join(repo, "cube.json"))) {
    return { dir: repo, manifest: readManifest(repo) };
  }
  throw new Error(
    `找不到 db-cube ${pointer.cubeId}@${pointer.version}：` +
      `已安裝目錄（${installed}）與內建目錄（${repo}）都沒有。`,
  );
}

/**
 * 這個 cube 的設定 schema 有沒有 `key` 這個欄位。
 *
 * 補設定前要先問：MariaDB 那種 `additionalProperties: false` 的 schema 多塞一個
 * `path` 就變成整份設定不合格，補了反而更糟。
 */
function declaresConfigKey(dir: string, manifest: CubeManifest, key: string): boolean {
  const file = manifest.configSchema;
  if (!file) return false;
  try {
    const raw = JSON.parse(readFileSync(join(dir, file), "utf8")) as unknown;
    return parseConfigSchema(raw, manifest).fields.some((field) => field.key === key);
  } catch {
    // schema 壞掉／還沒解壓：當作「不宣告」，維持原本的設定原樣送進去，
    // 讓 cube 自己回報真正的問題，不要在這一層把錯誤吞掉或改寫。
    return false;
  }
}

/**
 * 平台資料庫的檔案路徑：`paths.systemDb`（預設 `data/system.db`）。
 *
 * cube 的 schema 宣告了 `path` 而呼叫端沒給時由平台補上 —— 那個檔案是**平台
 * 自己的**，位置由平台決定（`AICUBES_DATA_DIR` 決定），不該丟給管理員猜，也不該
 * 讓「換回 sqlite」這種操作卡在「設定缺少 path」。已經有值就一個字都不改。
 */
function withPlatformDbPath(
  paths: Paths,
  dir: string,
  manifest: CubeManifest,
  config: Record<string, unknown>,
): Record<string, unknown> {
  if (String(config.path ?? "").trim()) return config;
  if (!declaresConfigKey(dir, manifest, "path")) return config;
  return { ...config, path: paths.systemDb };
}

/** 平台資料庫的憑據只從環境變數取（見檔頭說明）。 */
function secretsFor(manifest: CubeManifest): Record<string, string> {
  const out: Record<string, string> = {};
  for (const secret of manifest.secrets ?? []) {
    const value = process.env[`AICUBES_PLATFORM_DB_${secret.key}`];
    if (value) out[secret.key] = value;
    else if (secret.required) {
      throw new Error(
        `db-cube ${manifest.id} 需要憑據 ${secret.key}，但沒有設定環境變數 ` +
          `AICUBES_PLATFORM_DB_${secret.key}。平台資料庫的憑據不能存在平台自己的資料庫裡，` +
          `只能從環境變數提供。`,
      );
    }
  }
  return out;
}

async function loadDbCube(
  dir: string,
  manifest: CubeManifest,
  pointer: PlatformDbPointer,
): Promise<{ cube: DbCubeInstance; engine: string; describe: Record<string, unknown> }> {
  const entry = join(dir, pointer.entry);
  if (!existsSync(entry)) throw new Error(`db-cube 入口不存在：${entry}`);
  const mod = (await import(pathToFileURL(entry).href)) as {
    default?: { create?: (ctx: unknown) => Promise<unknown> };
    create?: (ctx: unknown) => Promise<unknown>;
  };
  const factory = mod.default ?? mod;
  if (typeof factory.create !== "function") {
    throw new Error(`db-cube ${manifest.id} 沒有匯出 create(ctx)`);
  }
  const cube = (await factory.create({
    id: manifest.id,
    version: manifest.version,
    config: { ...(manifest.defaultConfig ?? {}), ...pointer.config },
    secrets: secretsFor(manifest),
    log: (...args: unknown[]) => console.log(`[db:${manifest.id}]`, ...args),
  })) as DbCubeInstance;

  const problem = platformDatabaseProblem(cube);
  if (problem) {
    throw new Error(
      `${manifest.id}@${manifest.version} 不能當平台資料庫：${problem}。` +
        `平台資料庫需要 query() / exec() / begin() / commit() / rollback()。`,
    );
  }

  let describe: Record<string, unknown> = {};
  try {
    describe = (await cube.describe?.()) ?? {};
  } catch {
    describe = {};
  }
  return { cube, engine: String(describe.engine ?? "cube"), describe };
}

/** 第一次啟動時決定的預設：本機 sqlite，資料放在 `data/system.db`。 */
function defaultPointer(paths: Paths): PlatformDbPointer {
  const dir = repoCubeDir(paths, DEFAULT_PLATFORM_CUBE);
  if (!existsSync(join(dir, "cube.json"))) {
    throw new Error(`找不到內建的 ${DEFAULT_PLATFORM_CUBE}（預期在 ${dir}）`);
  }
  const manifest = readManifest(dir);
  return {
    cubeId: manifest.id,
    version: manifest.version,
    entry: manifest.entry ?? "dist/index.js",
    config: { engine: "sqlite", path: paths.systemDb },
  };
}

/**
 * 依 db 插槽的綁定開平台資料庫，並跑完 migration。
 *
 * 換庫時（`pointer` 與目前不同）由呼叫端先跑 `migratePlatformData`，成功後才
 * 寫指標 —— 這個函式只負責「照指標把東西開起來」。
 */
export async function openPlatformDatabase(
  paths: Paths,
  options: { pointer?: PlatformDbPointer } = {},
): Promise<OpenedPlatformDb> {
  const fromFile = readPlatformPointer(paths);
  const source: "pointer" | "default" = fromFile && !options.pointer ? "pointer" : "default";
  const pointer = options.pointer ?? fromFile ?? defaultPointer(paths);
  const { dir, manifest } = resolveCubeDir(paths, pointer);
  // 舊指標可能沒有 `path`（早期版本只寫了 `engine`）；缺了就補平台預設位置，
  // 不然連開機都會停在「設定缺少 path」，管理員連後台都進不去。
  const config = withPlatformDbPath(paths, dir, manifest, pointer.config);
  const { cube, engine, describe } = await loadDbCube(dir, manifest, { ...pointer, config });
  const store = new CubePlatformStore(cube as unknown as DbCubeContract, engine);
  await runMigrations(store);
  if (!fromFile) writePlatformPointer(paths, pointer);
  return {
    store,
    pointer: { ...pointer, cubeId: manifest.id, entry: pointer.entry, config },
    describe,
    source,
  };
}

export interface MigrationReport {
  tables: { table: string; rows: number }[];
  ok: boolean;
}

/**
 * 把平台資料從一個資料庫搬到另一個。
 *
 * 刻意「先全讀、後全寫、最後驗證」，而不是邊讀邊寫：兩個資料庫之間沒有共同
 * 交易，任何中途中斷都會留下半套資料。先讀進記憶體（平台資料量在 KB～MB
 * 等級），新庫寫成功且列數對得上，呼叫端才寫 `platform.json`。
 *
 * 外鍵順序：**刪除要子表優先（反向），寫入要父表優先（正向）**。`sys_workspaces`
 * 參照 `sys_users` 且沒有 CASCADE，先刪父表會直接被外鍵擋下來。
 */
export async function migratePlatformData(
  from: PlatformStore,
  to: PlatformStore,
): Promise<MigrationReport> {
  const snapshot: { table: string; rows: Record<string, unknown>[] }[] = [];
  for (const table of PLATFORM_TABLES) {
    const rows = await from.all<Record<string, unknown>>(`SELECT * FROM ${table}`);
    snapshot.push({ table, rows });
  }

  const counts: { table: string; rows: number }[] = [];
  await to.transaction(async (tx) => {
    for (const table of [...PLATFORM_TABLES].reverse()) {
      await tx.run(`DELETE FROM ${table}`);
    }
    for (const { table, rows } of snapshot) {
      if (rows.length === 0) {
        counts.push({ table, rows: 0 });
        continue;
      }
      const columns = Object.keys(rows[0]);
      // 欄位名一律加反引號：`sys_settings` 的欄位就叫 `key`／`value`，兩個都是
      // MariaDB 的保留字。sqlite 也接受反引號，所以這一行兩種資料庫都吃得下。
      const statement = `INSERT INTO ${table} (${columns.map((column) => `\`${column}\``).join(", ")})
        VALUES (${columns.map(() => "?").join(", ")})`;
      for (const row of rows) {
        await tx.run(statement, ...(columns.map((column) => row[column]) as never[]));
      }
      counts.push({ table, rows: rows.length });
    }
  });

  // 驗證：每個表的列數要對得上，否則視為失敗，呼叫端不得寫指標。
  let ok = true;
  for (const { table, rows } of counts) {
    const row = await to.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`);
    if (Number(row?.n ?? 0) !== rows) ok = false;
  }
  return { tables: counts, ok };
}

/**
 * 確定 `db` 插槽在平台 scope 有一個綁定，而且指向開機實際用的那個 db-cube。
 *
 * 為什麼是自動而不是要管理員自己綁：**沒有平台資料庫就跑不起來**，它不像
 * `ai` 或 `auth` 可以之後再設定。所以開機時就把這條綁定補上，讓
 * `isPlatformReady()` 的八個插槽檢查與實際狀態一致。
 *
 * 資料（installation / binding）存在平台資料庫裡，所以這一步必須在 store
 * 開好之後才能做 —— 順序是「指標 → 開庫 → migration → seed → 補綁定」。
 */
export async function ensurePlatformDbBinding(
  deps: Deps,
  pointer: PlatformDbPointer,
): Promise<string | null> {
  const version = await getCubeVersionByRef(deps.store, pointer.cubeId, pointer.version);
  if (!version) return null;
  const installationId = await ensurePlatformInstallation(deps, version, pointer.config);
  // 綁定即驗證：開機補上的這條綁定同樣要過契約。不驗的話，`unverified` 會一直
  // 留在「被 db 綁定指著」的那一列上（舊版改綁流程留下的就是這樣，之後每次開機
  // 都只是把 config 寫回去，狀態永遠翻不過來）。
  // 驗證失敗**不擋開機** —— 沒有平台資料庫什麼都跑不起來，這裡只求狀態誠實，
  // 讓管理員在綁定頁看到「未生效」而不是一個假的 `active`。
  const check = await verifyBoundInstallation(deps.store, installationId);
  if (!check.ok) {
    console.warn(`[ai-cubes] db 插槽契約驗證未通過：${check.reasons.join("；")}`);
  }
  const existing = await getPlatformBinding(deps.store, "db");
  if (existing?.installation_id === installationId) return installationId;
  await setBinding(deps.store, {
    scope: "platform",
    slot: "db",
    installationId,
    bindingMode: "bound",
    allowInherit: false,
  });
  return installationId;
}

export type RebindResult =
  | {
      ok: true;
      report: MigrationReport | null;
      requiresRestart: boolean;
      engine: string;
      /** 有沒有真的搬資料。`false` 是「同一顆 cube 升版本」的就地升級。 */
      migrated: boolean;
    }
  | { ok: false; reason: string };

/**
 * 把平台資料庫改綁到另一個 db-cube。
 *
 * 順序刻意是「先確認新庫可用 → 搬資料 → 在新庫寫好綁定 → 才寫指標」：
 *
 * - 任何一步失敗都不寫 `platform.json`，舊資料庫完好、平台下次重啟照舊可用。
 * - 綁定列寫在**新**資料庫裡，因為重啟之後它就是平台資料庫；寫在舊庫等於白寫。
 * - **不熱切換**。這個 process 已經用舊 store 跑起來了，中途換掉會讓同一個
 *   請求前後讀到兩個資料庫。所以回傳 `requiresRestart`，由管理員重啟。
 */
export async function rebindPlatformDatabase(
  deps: Deps,
  version: CubeVersionRecord,
  config: Record<string, unknown>,
): Promise<RebindResult> {
  const requested: PlatformDbPointer = {
    cubeId: version.cubeId,
    version: version.version,
    entry: version.manifest.entry ?? "dist/index.js",
    config,
  };

  const capabilityVersions = version.manifest.provides
    .filter((provided) => provided.capability === "db.platform")
    .map((provided) => provided.version);
  if (capabilityVersions.length === 0) {
    return {
      ok: false,
      reason:
        `${version.cubeId}@${version.version} 沒有宣告 db.platform 能力，不能當平台資料庫。` +
        `它需要額外提供 exec() 與 begin/commit/rollback（交易）。`,
    };
  }

  let dir: string;
  let manifest: CubeManifest;
  try {
    const resolved = resolveCubeDir(deps.config.paths, requested);
    dir = resolved.dir;
    manifest = resolved.manifest;
  } catch (error) {
    return { ok: false, reason: (error as Error).message };
  }

  // 同一顆 db-cube 換版本＝**升級**，不是換庫：指標裡記的設定要沿用。少了這一步，
  // 新版本只拿到 manifest 的 `defaultConfig`（沒有 `path`），cube 會在 `create()`
  // 丟「設定缺少 path」—— 管理員看到的是「不給升級」，其實是這裡把設定丟了。
  // 反過來，換到**另一顆** cube（sqlite ↔ MariaDB）就不該沿用舊欄位。
  const currentPointer = readPlatformPointer(deps.config.paths);
  const inherited =
    currentPointer?.cubeId === requested.cubeId
      ? { ...currentPointer.config, ...config }
      : config;
  const pointer: PlatformDbPointer = {
    ...requested,
    config: withPlatformDbPath(deps.config.paths, dir, manifest, inherited),
  };

  let loaded: Awaited<ReturnType<typeof loadDbCube>>;
  try {
    loaded = await loadDbCube(dir, manifest, pointer);
  } catch (error) {
    return { ok: false, reason: (error as Error).message };
  }

  const next = new CubePlatformStore(
    loaded.cube as unknown as DbCubeContract,
    loaded.engine,
  );
  try {
    await runMigrations(next);
    // 「同一個目標」＝同一個**實體資料庫**，不是同一個版本。升版本時檔案沒換，
    // 搬資料等於把同一份資料 DELETE 再 INSERT 一次（而且在兩個連線之間），
    // 既沒意義又冒險；真的換庫（不同 cube 或不同 path）才搬。
    const sameTarget =
      currentPointer?.cubeId === pointer.cubeId &&
      stableStringify(currentPointer.config) === stableStringify(pointer.config);

    const report = sameTarget ? null : await migratePlatformData(deps.store, next);
    if (report && !report.ok) {
      return { ok: false, reason: "資料搬移後的列數驗證失敗，已保留原本的資料庫。" };
    }

    // 綁定列寫進新資料庫，重啟後它就是平台資料庫。
    const installationId = await ensurePlatformInstallation(
      { store: next, config: deps.config } as Deps,
      version,
      pointer.config,
    );

    // 綁定即驗證，db 也一樣（規劃書 §4.3）。上面那個 `db.platform` 檢查只回答
    // 「能不能當平台資料庫」，不等於契約通過：插槽要求的 API、`apiVersion`、
    // `requires`／`requiresSlots` 都還沒驗。少了這一步，
    // `ensurePlatformInstallation()` 建出來的那筆 installation 會永遠停在
    // `unverified` —— 而 `db` 綁定正指著它（1.4.0 那次就是這樣）。
    // 驗證通過時 `verifyBoundInstallation()` 會把它轉成 `active`。
    const check = await verifyBoundInstallation(next, installationId);
    if (!check.ok) {
      return {
        ok: false,
        reason: `契約驗證未通過，已保留原本的資料庫：${check.reasons.join("；")}`,
      };
    }

    await setBinding(next, {
      scope: "platform",
      slot: "db",
      installationId,
      bindingMode: "bound",
      allowInherit: false,
    });

    writePlatformPointer(deps.config.paths, pointer);
    return {
      ok: true,
      report,
      requiresRestart: true,
      engine: loaded.engine,
      migrated: report !== null,
    };
  } catch (error) {
    return { ok: false, reason: (error as Error).message };
  } finally {
    await next.close().catch(() => undefined);
  }
}
