/**
 * 平台資料庫的抽象層。
 *
 * 為什麼要有這一層：**工作區庫**（帳號、綁定、資源庫、Skill、Assistant…）不綁死
 * 在 `bun:sqlite`，而是由那個工作區 `db` 插槽綁的 db-cube 決定實際落在哪裡 ——
 * 例如 `official.db.mariadb` 連到使用者自己的 MariaDB。
 *
 * **系統庫不走這裡**：它是 `data/platform.db`，用 `bun:sqlite` 直接開
 * （`db.ts` 的 `openSystemStore()`），不是 cube、不能改綁
 * （`docs/規格草案-工作區資料庫.md` §2）。
 *
 * ## 為什麼全部都是 async
 *
 * 遠端資料庫的存取必然是非同步的。如果為了 sqlite 保留同步介面，就會出現兩套
 * 呼叫慣例，呼叫端得知道「我現在連的是哪一種」——那正是這一層要消掉的東西。
 * 所以一律 async，sqlite 的實作在內部同步跑完後直接回傳。
 *
 * ## 交易（transaction）
 *
 * `transaction(fn)` 的 `fn` 可以是 async，但**期間所有其他操作都會排隊**。
 * 理由：sqlite 是單一連線，若交易開著時讓別的請求插進來，那些語句會落進同一
 * 個交易裡，COMMIT／ROLLBACK 的範圍就錯了。排隊是這個設計的必然代價，在 v1
 * 的單程序規模下不會是瓶頸；遠端資料庫本來也是連線範圍的交易語意。
 */

export type SqlParam = string | number | bigint | boolean | null | Uint8Array;

/** 平台唯一依賴的資料庫介面。任何 driver 只要實作這五個方法就能當平台資料庫。 */
export interface PlatformStore {
  /** 給日誌與診斷頁看的 driver 名稱（`sqlite`、`mariadb`…）。 */
  readonly driver: string;

  get<T = Record<string, unknown>>(sql: string, ...params: SqlParam[]): Promise<T | null>;
  all<T = Record<string, unknown>>(sql: string, ...params: SqlParam[]): Promise<T[]>;
  run(sql: string, ...params: SqlParam[]): Promise<void>;
  /** 執行可能含多條語句的 SQL（DDL、PRAGMA）。遠端 driver 可以拒絕。 */
  exec(sql: string): Promise<void>;
  transaction<T>(fn: (tx: PlatformStore) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export class SqlError extends Error {
  constructor(message: string, readonly sql: string) {
    super(`SQL error: ${message}\n${sql}`);
    this.name = "SqlError";
  }
}

/**
 * 把非同步操作排成單一序列。
 *
 * 只有在交易進行中才有意義，但這裡一律排隊 —— 「有時候排、有時候不排」是
 * 競態條件的溫床，而 v1 的查詢量遠低於排隊的成本。
 */
export class SerialQueue {
  private tail: Promise<unknown> = Promise.resolve();

  enqueue<T>(task: () => Promise<T>): Promise<T> {
    const next = this.tail.then(task, task);
    this.tail = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }
}
