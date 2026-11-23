import type { PlatformStore, SqlParam } from "./platform-store";
import { SerialQueue, SqlError } from "./platform-store";

/**
 * 把一個 db-cube 當成平台資料庫用。
 *
 * 契約面只依賴四個方法（`query` / `exec` / `begin`+`commit`+`rollback`），
 * 不假設 SQL 方言 —— 這也是「改綁別的 db-cube」實際會發生的事情：平台把
 * 自己所有的語句都送進同一個 `query()`。
 *
 * ## 為什麼交易要另外要求 `begin/commit/rollback`
 *
 * `query()` 只送得進單一語句，交易是「一組語句」的概念，契約沒有它就只能
 * 假裝有。與其讓平台的 `bootstrapSystemAdmin` 在沒有交易的情況下跑，不如
 * 把「有沒有交易」變成綁定時就檢查的硬條件（見 `supportsPlatformDatabase`）。
 */
export interface DbCubeQueryResult {
  rows: Record<string, unknown>[];
  rowCount: number;
  truncated: boolean;
}

export interface DbCubeContract {
  ping(): Promise<{ ok: boolean; engine?: string; version?: string; database?: string }>;
  describe(): Promise<Record<string, unknown>>;
  query(input: {
    statement: string;
    params?: unknown[];
    maxRows?: number;
  }): Promise<DbCubeQueryResult>;
  exec?(input: { sql: string }): Promise<{ ok: boolean }>;
  begin?(): Promise<unknown>;
  commit?(): Promise<unknown>;
  rollback?(): Promise<unknown>;
  close?(): unknown;
}

/**
 * 這個 db-cube 能不能當平台資料庫。
 *
 * 回傳 `null` 代表可以；否則回傳給人看的原因（會直接顯示在綁定頁）。
 */
export function platformDatabaseProblem(cube: unknown): string | null {
  if (!cube || typeof cube !== "object") return "db-cube 沒有回傳實例";
  const candidate = cube as Partial<DbCubeContract>;
  if (typeof candidate.query !== "function") return "缺少 query()，無法存取資料";
  if (typeof candidate.exec !== "function") return "缺少 exec()，無法建立平台資料表";
  if (typeof candidate.begin !== "function") return "缺少 begin()，無法提供交易";
  if (typeof candidate.commit !== "function") return "缺少 commit()";
  if (typeof candidate.rollback !== "function") return "缺少 rollback()";
  return null;
}

export function supportsPlatformDatabase(cube: unknown): boolean {
  return platformDatabaseProblem(cube) === null;
}

function toParams(params: SqlParam[]): unknown[] {
  return params.map((value) => (typeof value === "boolean" ? (value ? 1 : 0) : value));
}

export class CubePlatformStore implements PlatformStore {
  readonly driver: string;
  private readonly queue = new SerialQueue();
  private readonly direct: PlatformStore;

  constructor(
    private readonly cube: DbCubeContract,
    driver = "cube",
  ) {
    this.driver = driver;
    this.direct = this.buildDirect();
  }

  private buildDirect(): PlatformStore {
    const cube = this.cube;
    const self = this;
    return {
      get driver() {
        return self.driver;
      },
      async get<T>(sql: string, ...params: SqlParam[]): Promise<T | null> {
        const result = await cube.query({
          statement: sql,
          params: toParams(params),
          maxRows: 1,
        });
        return ((result.rows[0] as T) ?? null) as T | null;
      },
      async all<T>(sql: string, ...params: SqlParam[]): Promise<T[]> {
        const result = await cube.query({ statement: sql, params: toParams(params) });
        return result.rows as T[];
      },
      async run(sql: string, ...params: SqlParam[]): Promise<void> {
        await cube.query({ statement: sql, params: toParams(params), maxRows: 1 });
      },
      async exec(sql: string): Promise<void> {
        if (!cube.exec) throw new SqlError("這個 db-cube 沒有 exec()", sql);
        await cube.exec({ sql });
      },
      async transaction<T>(): Promise<T> {
        throw new Error("不支援巢狀交易");
      },
      async close(): Promise<void> {
        await cube.close?.();
      },
    };
  }

  get<T = Record<string, unknown>>(sql: string, ...params: SqlParam[]): Promise<T | null> {
    return this.queue.enqueue(() => this.direct.get<T>(sql, ...params));
  }

  all<T = Record<string, unknown>>(sql: string, ...params: SqlParam[]): Promise<T[]> {
    return this.queue.enqueue(() => this.direct.all<T>(sql, ...params));
  }

  run(sql: string, ...params: SqlParam[]): Promise<void> {
    return this.queue.enqueue(() => this.direct.run(sql, ...params));
  }

  exec(sql: string): Promise<void> {
    return this.queue.enqueue(() => this.direct.exec(sql));
  }

  transaction<T>(fn: (tx: PlatformStore) => Promise<T>): Promise<T> {
    return this.queue.enqueue(async () => {
      const begin = this.cube.begin;
      const commit = this.cube.commit;
      const rollback = this.cube.rollback;
      if (!begin || !commit || !rollback) throw new Error("這個 db-cube 不支援交易");
      await begin.call(this.cube);
      try {
        const result = await fn(this.direct);
        await commit.call(this.cube);
        return result;
      } catch (error) {
        try {
          await rollback.call(this.cube);
        } catch {
          // 原始錯誤才是呼叫端要看的。
        }
        throw error;
      }
    });
  }

  close(): Promise<void> {
    return this.queue.enqueue(() => this.direct.close());
  }
}
