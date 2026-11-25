/**
 * 兩個資料庫角色的入口：**系統庫**（`data/platform.db`）與**工作區庫**（`storeFor`）。
 *
 * 規格：`docs/規格草案-工作區資料庫.md`。這裡只做三件事：
 *
 * 1. 開系統庫（5 張表，`bun:sqlite` 直開，不經 cube、不給 AI 看）。
 * 2. 依 `workspaces.db_pointer` 幫某個工作區開它的庫（db-cube，可能是遠端）。
 * 3. 記住「現在這一個請求在看哪個工作區」，讓 `deps.store` 自動指向對的庫。
 *
 * ## 為什麼要有 `current()` 這一層
 *
 * 400 多處程式碼寫的是 `deps.store.get(...)`。與其把每一個呼叫端改成
 * `(await storeFor(ws)).get(...)`，不如讓 `deps.store` 本身是**代理**：
 * 請求進來時由 middleware 設定當前工作區，之後所有 `deps.store` 都落到那一個庫。
 * 這不是魔法 —— 它遵守一條規則：**一個請求只看一個工作區**（session 記的
 * `workspace_id`），所以 `AsyncLocalStorage` 剛好夠用。
 *
 * 沒有請求在跑的時候（開機、排程、CLI）一律落到**系統工作區**的那個庫：平台
 * 就是第一個工作區，開機做的每一件事都是「替平台自己」做的。
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { AsyncLocalStorage } from "node:async_hooks";
import { parseConfigSchema } from "@aicubes/cube-loader";
import {
  CubePlatformStore,
  WORKSPACE_SCHEMA_VERSION,
  ensureWorkspaceSchema,
  getSystemWorkspace,
  getWorkspace,
  openSystemStore,
  platformDatabaseProblem,
  setWorkspaceDb,
} from "@aicubes/kernel";
import type { DbCubeContract, Paths, PlatformStore, SqlParam } from "@aicubes/kernel";
import type { InstallationView, SlotResolver, WorkspaceRow } from "@aicubes/kernel";
import type { CubeVersionRecord } from "@aicubes/shared";
import type { CubeManifest } from "@aicubes/shared";

/** `workspaces.db_pointer` 的內容。 */
export interface DbPointer {
  kind: "cube";
  cubeId: string;
  version: string;
  entry: string;
  config: Record<string, unknown>;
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

interface OpenedDb {
  store: PlatformStore;
  describe: Record<string, unknown>;
}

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
 * 找出 db-cube 的檔案位置：先看已安裝的 `data/cubes/…`，再退回隨程式附帶的
 * `cubes/official/…`。順序很重要 —— 開機時資料庫還不存在，不能用資料庫裡的
 * installation 紀錄來找它自己。
 */
function resolveCubeDir(
  paths: Paths,
  pointer: DbPointer,
): { dir: string; manifest: CubeManifest } {
  const installed = installedCubeDir(paths, pointer.cubeId, pointer.version);
  if (existsSync(join(installed, "cube.json"))) {
    return { dir: installed, manifest: readManifest(installed) };
  }
  const repo = repoCubeDir(paths, pointer.cubeId);
  if (existsSync(join(repo, "cube.json"))) return { dir: repo, manifest: readManifest(repo) };
  throw new Error(
    `找不到 db-cube ${pointer.cubeId}@${pointer.version}：` +
      `已安裝目錄（${installed}）與內建目錄（${repo}）都沒有。`,
  );
}

function declaresConfigKey(dir: string, manifest: CubeManifest, key: string): boolean {
  const file = manifest.configSchema;
  if (!file) return false;
  try {
    const raw = JSON.parse(readFileSync(join(dir, file), "utf8")) as unknown;
    return parseConfigSchema(raw, manifest).fields.some((field) => field.key === key);
  } catch {
    return false;
  }
}

/**
 * 工作區庫的憑據只從環境變數取：`AICUBES_WORKSPACE_DB_<金鑰名>`。
 *
 * 理由與平台資料庫相同（見舊 `platform-db.ts`）：如果連線密碼存在平台自己的
 * 資料庫裡，就變成「要開資料庫必須先讀到資料庫裡的密碼」的死結。之後工作區
 * 有自己的 `secrets` 表時，可以改成「別的工作區的庫存它的金鑰」，但那個庫
 * 也一樣不能是自己。
 */
function secretsFor(manifest: CubeManifest): Record<string, string> {
  const out: Record<string, string> = {};
  for (const secret of manifest.secrets ?? []) {
    const value = process.env[`AICUBES_WORKSPACE_DB_${secret.key}`];
    if (value) out[secret.key] = value;
    else if (secret.required) {
      throw new Error(
        `db-cube ${manifest.id} 需要憑據 ${secret.key}，但沒有設定環境變數 ` +
          `AICUBES_WORKSPACE_DB_${secret.key}。`,
      );
    }
  }
  return out;
}

async function loadDbCube(
  dir: string,
  manifest: CubeManifest,
  pointer: DbPointer,
): Promise<{ store: PlatformStore; describe: Record<string, unknown>; manifest: CubeManifest }> {
  const entry = join(dir, pointer.entry);
  if (!existsSync(entry)) throw new Error(`db-cube 入口不存在：${entry}`);
  const mod = (await import(pathToFileURL(entry).href)) as {
    default?: { create?: (ctx: unknown) => Promise<unknown> };
    create?: (ctx: unknown) => Promise<unknown>;
  };
  const factory = mod.default ?? mod;
  if (typeof factory.create !== "function") throw new Error(`db-cube ${manifest.id} 沒有匯出 create(ctx)`);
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
      `${manifest.id}@${manifest.version} 不能當工作區資料庫：${problem}。` +
        `需要 query() / exec() / begin() / commit() / rollback()。`,
    );
  }
  let describe: Record<string, unknown> = {};
  try {
    describe = (await cube.describe?.()) ?? {};
  } catch {
    describe = {};
  }
  return {
    store: new CubePlatformStore(cube as unknown as DbCubeContract, String(describe.engine ?? "cube")),
    describe,
    manifest,
  };
}

/**
 * 把 `db_pointer` 翻成 `db` 插槽的「安裝」。
 *
 * 它是一個**合成**的 `InstallationView`：沒有 `cube_installations` 那一列（那一列
 * 會存在它自己描述的資料庫裡，循環），也刻意沒有 id 可查 —— 身分由
 * `workspaceId + cubeId + version` 決定（`docs/規格草案-工作區資料庫.md` §3）。
 */
export function dbInstallationView(
  workspaceId: string,
  pointer: DbPointer,
  manifest: CubeManifest,
): InstallationView {
  const version: CubeVersionRecord = {
    id: `${pointer.cubeId}@${pointer.version}`,
    cubeId: pointer.cubeId,
    version: pointer.version,
    type: "db-cube",
    name: manifest.name ?? pointer.cubeId,
    manifest,
    zipPath: "",
    checksum: "",
    sizeBytes: 0,
    status: "published",
    publishedAt: null,
    createdAt: 0,
  };
  return {
    id: `db_${workspaceId}`,
    cubeVersionId: version.id,
    config: pointer.config,
    status: "active",
    isolationLevel: "worker",
    version,
  };
}

/** 讀 `workspaces.db_pointer`（JSON 字串）→ `DbPointer`；沒有或壞掉回 `null`。 */
export function parseDbPointer(row: Pick<WorkspaceRow, "db_pointer">): DbPointer | null {
  if (!row.db_pointer) return null;
  try {
    const parsed = JSON.parse(row.db_pointer) as Partial<DbPointer>;
    if (!parsed.cubeId || !parsed.version || !parsed.entry) return null;
    return {
      kind: "cube",
      cubeId: parsed.cubeId,
      version: parsed.version,
      entry: parsed.entry,
      config: parsed.config ?? {},
    };
  } catch {
    return null;
  }
}

/**
 * 用一個現成的 db-cube 開一個工作區庫（setup 用：庫還不存在、也還沒有
 * `workspaces` 那一列，所以不能走 `forWorkspace()`）。
 */
export async function openWorkspaceDatabase(
  paths: Paths,
  pointer: DbPointer,
): Promise<{ store: PlatformStore; describe: Record<string, unknown>; manifest: CubeManifest }> {
  const { dir, manifest } = resolveCubeDir(paths, pointer);
  return loadDbCube(dir, manifest, pointer);
}

export interface WorkspaceStoreRouter {
  /** 系統庫（5 張）。所有 `sessions`／`workspaces`／`settings` 都走它。 */
  system: PlatformStore;
  /** 某個工作區的庫；沒綁 DB 或指標壞掉回 `null`。 */
  forWorkspace(id: string): Promise<PlatformStore | null>;
  /** 系統工作區（＝平台）那一個。尚未 setup 時回 `null`。 */
  systemWorkspace(): Promise<WorkspaceRow | null>;
  /** 系統工作區的庫。尚未 setup／沒綁 DB 時回 `null`。 */
  systemWorkspaceStore(): Promise<PlatformStore | null>;
  /** 現在這一個請求的工作區；沒有請求在跑時＝系統工作區。 */
  current(): Promise<PlatformStore | null>;
  /** 現在這一個請求的工作區 id（沒有請求時＝系統工作區）。 */
  currentId(): Promise<string | null>;
  /**
   * 給 kernel 的插槽解析器：這是不是系統工作區、以及系統工作區的庫在哪。
   * 繼承要跨庫讀（`docs/規格草案-工作區資料庫.md` §4.1）。
   */
  resolver(): Promise<SlotResolver & { workspaceId: string }>;
  /** 進出一個請求（或一段「替某個工作區做事」的程式碼）。 */
  run<T>(workspaceId: string | null, fn: () => Promise<T>): Promise<T>;
  /** 把庫換掉／綁好之後丟掉快取。 */
  invalidate(workspaceId?: string): void;
  close(): Promise<void>;
}

export async function openWorkspaceStores(paths: Paths): Promise<WorkspaceStoreRouter> {
  const system = await openSystemStore(paths.platformDb);
  interface Opened {
    store: PlatformStore;
    db: InstallationView | null;
  }
  const cache = new Map<string, Opened>();
  const context = new AsyncLocalStorage<{ workspaceId: string | null }>();
  let systemRow: WorkspaceRow | null | undefined;

  async function systemWorkspace(): Promise<WorkspaceRow | null> {
    if (systemRow === undefined) systemRow = await getSystemWorkspace(system);
    return systemRow;
  }

  async function open(id: string): Promise<Opened | null> {
    const cached = cache.get(id);
    if (cached) return cached;
    const row = await getWorkspace(system, id);
    if (!row) return null;
    const pointer = parseDbPointer(row);
    if (!pointer) return null;
    const { store, manifest } = await openWorkspaceDatabase(paths, pointer);
    // 每次拿到連線都確認一次 schema：版本落後就補表（表都是 IF NOT EXISTS，
    // 重跑不會壞），補完把版本寫回系統庫 —— 工作區庫自己不記版本（§3）。
    if (row.schema_version < WORKSPACE_SCHEMA_VERSION) {
      await ensureWorkspaceSchema(store);
      await setWorkspaceDb(system, id, {
        dbPointer: row.db_pointer!,
        schemaVersion: WORKSPACE_SCHEMA_VERSION,
      });
    }
    const opened: Opened = { store, db: dbInstallationView(id, pointer, manifest) };
    cache.set(id, opened);
    return opened;
  }

  const forWorkspace = async (id: string): Promise<PlatformStore | null> =>
    (await open(id))?.store ?? null;

  const currentId = async (): Promise<string | null> =>
    context.getStore()?.workspaceId ?? (await systemWorkspace())?.id ?? null;

  const router: WorkspaceStoreRouter = {
    system,
    forWorkspace,
    systemWorkspace,
    systemWorkspaceStore: async () => {
      const row = await systemWorkspace();
      return row ? forWorkspace(row.id) : null;
    },
    current: async () => {
      const workspaceId = await currentId();
      return workspaceId ? forWorkspace(workspaceId) : null;
    },
    currentId,
    resolver: async () => {
      const workspaceId = await currentId();
      const row = await systemWorkspace();
      const systemOpened = row ? await open(row.id) : null;
      const opened = workspaceId ? await open(workspaceId) : null;
      if (!systemOpened || !workspaceId) {
        throw new Error("平台還沒 setup：沒有系統工作區，插槽無從解析");
      }
      return {
        workspaceId,
        isSystem: workspaceId === row?.id,
        systemStore: systemOpened.store,
        db: opened?.db ?? null,
      };
    },
    run: (workspaceId, fn) => context.run({ workspaceId }, fn),
    invalidate: (workspaceId) => {
      if (workspaceId) cache.delete(workspaceId);
      else {
        cache.clear();
        systemRow = undefined;
      }
    },
    close: async () => {
      for (const opened of cache.values()) await opened.store.close();
      cache.clear();
      await system.close();
    },
  };
  return router;
}

/**
 * `deps.store`：**當前工作區**的庫。
 *
 * 它是代理，不是連線 —— 每次呼叫都問 router「現在是哪一個工作區」。這樣 400 多處
 * `deps.store.get(...)` 一行都不用改，而「看哪個工作區」由請求決定（§4 執行路徑）。
 */
export function createStoreProxy(router: WorkspaceStoreRouter): PlatformStore {
  const resolve = async (): Promise<PlatformStore> => {
    const store = await router.current();
    if (!store) throw new Error("這個工作區還沒有資料庫（先到總覽綁一個 db-cube）");
    return store;
  };
  return {
    driver: "proxy",
    get: async <T>(sql: string, ...params: SqlParam[]) => (await resolve()).get<T>(sql, ...params),
    all: async <T>(sql: string, ...params: SqlParam[]) => (await resolve()).all<T>(sql, ...params),
    run: async (sql: string, ...params: SqlParam[]) => (await resolve()).run(sql, ...params),
    exec: async (sql: string) => (await resolve()).exec(sql),
    transaction: async <T>(fn: (tx: PlatformStore) => Promise<T>) => (await resolve()).transaction(fn),
    close: async () => undefined,
  };
}
