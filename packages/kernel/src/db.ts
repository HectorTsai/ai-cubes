import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { MIGRATIONS } from "./migrations";
import { ensureSystemSchema } from "./schema";
import type { PlatformStore, SqlParam } from "./platform-store";
import { SerialQueue, SqlError } from "./platform-store";

/**
 * SQLite driver（平台預設）。
 *
 * `official.db.sqlite` db-cube 就是包在這一層外面 —— 差別只在它多了設定檢視
 * 與 `describe()`；實際的 SQL 執行兩邊是同一份，所以這裡刻意不做兩套語意。
 */

function toParams(params: SqlParam[]): never[] {
  return params as never[];
}

function get<T>(db: Database, sql: string, params: SqlParam[]): T | null {
  try {
    return (db.query(sql).get(...toParams(params)) as T | null) ?? null;
  } catch (error) {
    throw new SqlError((error as Error).message, sql);
  }
}

function all<T>(db: Database, sql: string, params: SqlParam[]): T[] {
  try {
    return db.query(sql).all(...toParams(params)) as T[];
  } catch (error) {
    throw new SqlError((error as Error).message, sql);
  }
}

function run(db: Database, sql: string, params: SqlParam[]): void {
  try {
    db.query(sql).run(...toParams(params));
  } catch (error) {
    throw new SqlError((error as Error).message, sql);
  }
}

/** 不排隊的視圖：交易內部用它，否則內層查詢會排在自己後面造成死鎖。 */
function directView(db: Database): PlatformStore {
  return {
    driver: "sqlite",
    get: async <T>(sql: string, ...params: SqlParam[]) => get<T>(db, sql, params),
    all: async <T>(sql: string, ...params: SqlParam[]) => all<T>(db, sql, params),
    run: async (sql: string, ...params: SqlParam[]) => {
      run(db, sql, params);
    },
    exec: async (sql: string) => {
      db.exec(sql);
    },
    transaction: async () => {
      throw new Error("不支援巢狀交易");
    },
    close: async () => undefined,
  };
}

export class SqliteStore implements PlatformStore {
  readonly driver = "sqlite";
  private readonly queue = new SerialQueue();
  private readonly view: PlatformStore;

  constructor(private readonly db: Database) {
    this.view = directView(db);
  }

  get<T = Record<string, unknown>>(sql: string, ...params: SqlParam[]): Promise<T | null> {
    return this.queue.enqueue(() => this.view.get<T>(sql, ...params));
  }

  all<T = Record<string, unknown>>(sql: string, ...params: SqlParam[]): Promise<T[]> {
    return this.queue.enqueue(() => this.view.all<T>(sql, ...params));
  }

  run(sql: string, ...params: SqlParam[]): Promise<void> {
    return this.queue.enqueue(() => this.view.run(sql, ...params));
  }

  exec(sql: string): Promise<void> {
    return this.queue.enqueue(() => this.view.exec(sql));
  }

  transaction<T>(fn: (tx: PlatformStore) => Promise<T>): Promise<T> {
    return this.queue.enqueue(async () => {
      this.db.exec("BEGIN IMMEDIATE");
      try {
        const result = await fn(this.view);
        this.db.exec("COMMIT");
        return result;
      } catch (error) {
        try {
          this.db.exec("ROLLBACK");
        } catch {
          // 交易已經被 SQLite 自己結束掉時，ROLLBACK 會失敗 —— 吞掉，
          // 原始錯誤才是呼叫端要看的。
        }
        throw error;
      }
    });
  }

  close(): Promise<void> {
    return this.queue.enqueue(async () => {
      this.db.close();
    });
  }
}

export async function openStore(path: string): Promise<PlatformStore> {
  const store = openRawStore(path);
  await runMigrations(store);
  return store;
}

/**
 * 開**系統庫**：`data/platform.db`，5 張表，用 `bun:sqlite` 直接開。
 *
 * 它不是 db-cube、不能改綁、不進插槽目錄（所以 AI 看不到它）—— 見
 * `docs/規格草案-工作區資料庫.md` §2.6。工作區庫走的是 `storeFor(workspaceId)`，
 * 由 db-cube 提供 driver，跟這條路完全分開。
 */
export async function openSystemStore(path: string): Promise<PlatformStore> {
  const store = openRawStore(path);
  await ensureSystemSchema(store);
  return store;
}

/** 開一個不跑平台 migration 的 store（例如示範用的 shared.db）。 */
export function openRawStore(path: string): PlatformStore {
  mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path, { create: true });
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec("PRAGMA busy_timeout = 5000;");
  return new SqliteStore(db);
}

const SCHEMA_VERSION_KEY = "schema_version";

/**
 * 版本記在 `sys_meta` 而不是 `PRAGMA user_version`。
 *
 * `PRAGMA` 只有 SQLite 認得，平台一旦可以改綁遠端資料庫就必須換成一般資料表。
 * 既有的 sqlite 檔仍以 `user_version` 記錄，所以第一次升級時要把它搬進
 * `sys_meta`，否則會重跑 v1〜v3 的 `ALTER TABLE` 而炸掉。
 */
async function readVersion(store: PlatformStore): Promise<number> {
  const row = await store.get<{ value: string }>(
    "SELECT `value` FROM sys_meta WHERE `key` = ?",
    SCHEMA_VERSION_KEY,
  );
  if (row) return Number(row.value) || 0;
  if (store.driver !== "sqlite") return 0;
  const legacy = await store.get<{ user_version: number }>("PRAGMA user_version");
  return Number(legacy?.user_version ?? 0) || 0;
}

async function writeVersion(store: PlatformStore, version: number): Promise<void> {
  // 刻意用 DELETE + INSERT，不用 `ON CONFLICT`：那是 SQLite／PostgreSQL 語法，
  // MariaDB 要寫成 `ON DUPLICATE KEY UPDATE`。這一行不值得為它長出方言分支。
  await store.run("DELETE FROM sys_meta WHERE `key` = ?", SCHEMA_VERSION_KEY);
  await store.run("INSERT INTO sys_meta (`key`, `value`) VALUES (?, ?)", SCHEMA_VERSION_KEY, String(version));
}

export async function runMigrations(store: PlatformStore): Promise<void> {
  await store.exec(`
    CREATE TABLE IF NOT EXISTS sys_meta (
      \`key\` VARCHAR(128) PRIMARY KEY,
      \`value\` TEXT NOT NULL
    );
  `);
  const tracked = await store.get<{ value: string }>(
    "SELECT `value` FROM sys_meta WHERE `key` = ?",
    SCHEMA_VERSION_KEY,
  );
  const current = await readVersion(store);
  if (current >= MIGRATIONS.length) {
    // 舊的 sqlite 檔只有 `PRAGMA user_version`，`sys_meta` 是空的。一定要在這裡
    // 補寫一次，否則換庫時新資料庫會被當成 version 0 而重跑 v1〜v3 的
    // `ALTER TABLE` —— 那會直接炸掉。
    if (!tracked) await writeVersion(store, current);
    return;
  }
  for (let i = current; i < MIGRATIONS.length; i += 1) {
    const step = MIGRATIONS[i];
    // 字串＝一段 SQL；函式＝需要讀資料才能決定的回填（見 `MigrationStep`）。
    if (typeof step === "string") await store.exec(step);
    else await step(store);
    await writeVersion(store, i + 1);
  }
}

const stores = new Map<string, PlatformStore>();

export async function getStore(path: string): Promise<PlatformStore> {
  const existing = stores.get(path);
  if (existing) return existing;
  const store = await openStore(path);
  stores.set(path, store);
  return store;
}
