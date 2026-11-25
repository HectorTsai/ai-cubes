import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { ensureSystemSchema, ensureWorkspaceSchema } from "./schema";
import type { PlatformStore, SqlParam } from "./platform-store";
import { SerialQueue, SqlError } from "./platform-store";

/**
 * `bun:sqlite` driver：**系統庫**（`data/platform.db`）用它，測試也用它。
 *
 * 工作區庫由 db-cube 提供 driver（可能是遠端 MariaDB），兩邊都只用
 * `PlatformStore` 這個介面，所以呼叫端不必知道自己在跟哪一種資料庫說話。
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

/**
 * 開一個「同一個檔裡有兩個角色的表」的 store —— **只給測試與示範**。
 *
 * 產品路徑沒有這種東西：系統庫走 `openSystemStore()`，工作區庫走 `storeFor()`，
 * 兩者永遠是兩個連線、兩個檔案（`docs/規格草案-工作區資料庫.md` §2）。
 * 但測試要驗的行為大半是「業務表怎麼寫」，一條 `:memory:` 兩套表最省事，
 * 所以這裡刻意留一個方便入口，並在名字上就寫清楚它不是產品路徑。
 */
export async function openStore(path: string): Promise<PlatformStore> {
  const store = openRawStore(path);
  await ensureSystemSchema(store);
  await ensureWorkspaceSchema(store);
  return store;
}

/** 開一個**工作區庫**（13 張表）。產品路徑由 `storeFor()` 呼叫，測試可以直接用。 */
export async function openWorkspaceStore(path: string): Promise<PlatformStore> {
  const store = openRawStore(path);
  await ensureWorkspaceSchema(store);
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

const stores = new Map<string, PlatformStore>();

export async function getStore(path: string): Promise<PlatformStore> {
  const existing = stores.get(path);
  if (existing) return existing;
  const store = await openWorkspaceStore(path);
  stores.set(path, store);
  return store;
}
