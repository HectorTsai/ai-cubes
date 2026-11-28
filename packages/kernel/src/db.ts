import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { ensureSystemSchema } from "./schema";
import type { PlatformStore, SqlParam } from "./platform-store";
import { SerialQueue, SqlError } from "./platform-store";

/**
 * `bun:sqlite` driver：這一個資料庫（`data/system.db`）用它，測試也用它。
 *
 * 單節點之後平台只有一個庫；`PlatformStore` 仍然是介面，因為測試與工具會用
 * `:memory:`／暫存檔開自己的那一份。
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

/** 開一個帶完整 schema 的庫（測試與工具用的方便入口；產品路徑走 `openSystemStore()`）。 */
export async function openStore(path: string): Promise<PlatformStore> {
  const store = openRawStore(path);
  await ensureSystemSchema(store);
  return store;
}

/**
 * 開資料庫：`data/system.db`，21 張表，用 `bun:sqlite` 直接開。
 *
 * 它不是 db-cube、不能改綁、不進插槽目錄（所以 AI 看不到它）—— 見
 * `docs/規格草案-系統資料庫.md` §2.1。路徑固定，「庫在哪」不再是狀態。
 */
export async function openSystemStore(path: string): Promise<PlatformStore> {
  return openStore(path);
}

/** 開一個不跑平台 migration 的 store（測試用的 `:memory:`、或工具自己帶的庫）。 */
export function openRawStore(path: string): PlatformStore {
  mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path, { create: true });
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec("PRAGMA busy_timeout = 5000;");
  return new SqliteStore(db);
}

const stores = new Map<string, PlatformStore>();

/** 同一個路徑只開一次（CLI 工具用）。 */
export async function getStore(path: string): Promise<PlatformStore> {
  const existing = stores.get(path);
  if (existing) return existing;
  const store = await openStore(path);
  stores.set(path, store);
  return store;
}
