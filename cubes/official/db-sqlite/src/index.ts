/**
 * Official SQLite db-cube — 平台自用的本機資料庫。
 *
 * ## 這個 Cube 的角色
 *
 * 平台的 `db` 插槽預設綁定它，所以平台的系統資料（帳號、API Key、綁定、稽核、
 * Skill、Assistant…）就存在它的檔案裡。管理員可以把 `db` 插槽改綁到別的 db-cube，
 * 資料就會跟著搬到那個資料庫。
 *
 * 開發者的業務資料**不經過**這裡：那是 BYO DB，開發者自己準備資料庫並綁
 * 自己的 db-cube。「平台自己用」與「開發者用」是兩個不同的 installation，
 * 只是插槽名稱剛好都叫 `db`。
 *
 * ## 契約
 *
 * 除了 db@1.0 的 `ping` / `describe` / `query` / `select`，這個 Cube 額外提供
 * **平台資料庫**需要的三個方法：
 *
 * - `exec({ sql })` —— 一次多條語句（平台 migration 的 DDL 是成串的）
 * - `begin()` / `commit()` / `rollback()` —— 交易
 *
 * 有能力提供這三個方法，才算得上 `db.platform`（見 cube.json 的 provides）。
 * 只有 `db.provider` 的 db-cube（例如 `official.db.mariadb`）可以給開發者
 * 業務資料用，但**不能**當平台資料庫 —— 綁定時會明確拒絕，理由寫在設定頁。
 *
 * @module
 */
import { Database } from "bun:sqlite";
import type { SQLQueryBindings } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { CubeContext, CubeModule } from "@aicubes/cube-sdk";

/** 識別字：英數字與底線。用於 `select` 的表名／欄位名。 */
const IDENT = /^[A-Za-z0-9_]{1,64}$/;
/** 一次查詢最多回幾列（只截斷回傳值，不是 SQL 的 LIMIT）。 */
const MAX_QUERY_ROWS = 500;
/** `select` 一次最多回幾列。 */
const MAX_SELECT_LIMIT = 200;

class CubeError extends Error {}

/** 一列結果。 */
export type Row = Record<string, unknown>;

/** `query()`／`select()`／`exec()` 共用的回傳。 */
export interface StatementResult {
  rows: Row[];
  rowCount: number;
  truncated: boolean;
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function ident(value: unknown, label: string): string {
  const name = String(value ?? "");
  if (!IDENT.test(name)) throw new CubeError(`${label} 只能是英數字與底線：${name}`);
  return name;
}

/** 把 `?` 佔位符的參數統一成 bun:sqlite 接受的形態。 */
function normalizeParams(params: unknown): SQLQueryBindings[] {
  if (params === undefined || params === null) return [];
  if (!Array.isArray(params)) throw new CubeError("params 必須是陣列");
  return params.map((value) => {
    if (value === undefined) return null;
    if (typeof value === "boolean") return value ? 1 : 0;
    if (typeof value === "bigint") return Number(value);
    return value as SQLQueryBindings;
  });
}

export default {
  async create(ctx: CubeContext) {
    const config = ctx.config ?? {};
    const path = text(config.path);
    if (!path) throw new CubeError("db-cube 設定缺少 path（本機資料庫檔案路徑）");

    let db: Database | null = null;
    let depth = 0;

    function open(): Database {
      if (db) return db;
      mkdirSync(dirname(path), { recursive: true });
      db = new Database(path, { create: true });
      // WAL：讀寫並行；busy_timeout：多連線時不要立刻失敗。
      db.exec("PRAGMA journal_mode = WAL;");
      db.exec("PRAGMA foreign_keys = ON;");
      db.exec("PRAGMA busy_timeout = 5000;");
      return db;
    }

    /**
     * 執行單一語句。
     *
     * 用 `columnNames` 判斷它是讀還是寫，而不是用字串開頭猜 —— `WITH …`
     * 開頭的也可能是 SELECT，`INSERT … RETURNING` 也會回傳列。
     */
    function runStatement(
      statement: string,
      params: SQLQueryBindings[],
      maxRows: number,
    ): StatementResult {
      const handle = open();
      let prepared;
      try {
        prepared = handle.query(statement);
      } catch (error) {
        throw new CubeError((error instanceof Error ? error.message : String(error)) + `\n${statement}`);
      }
      try {
        if (prepared.columnNames.length === 0) {
          const info = prepared.run(...params);
          return { rows: [], rowCount: Number(info?.changes ?? 0), truncated: false };
        }
        const rows = prepared.all(...params);
        const list = Array.isArray(rows) ? (rows as Row[]) : [];
        return {
          rows: list.slice(0, maxRows),
          rowCount: Math.min(list.length, maxRows),
          truncated: list.length > maxRows,
        };
      } catch (error) {
        throw new CubeError((error instanceof Error ? error.message : String(error)) + `\n${statement}`);
      }
    }

    return {
      close() {
        if (!db) return;
        db.close();
        db = null;
      },

      ping() {
        const info = runStatement("SELECT sqlite_version() AS version", [], 1);
        return {
          ok: true,
          engine: "sqlite",
          version: String(info.rows[0]?.version ?? ""),
          database: path,
        };
      },

      describe() {
        const info = runStatement("SELECT sqlite_version() AS version", [], 1);
        return {
          engine: "sqlite",
          version: String(info.rows[0]?.version ?? ""),
          database: path,
          isolation: "local-file",
          platformDatabase: true,
          note: "本機檔案：平台自己的資料就在這個檔案裡。開發者的業務資料是 BYO DB，不會進到這裡。",
        };
      },

      /**
       * 跑一條語句。只准一條 —— 多條請用 `exec`。
       *
       * 回傳的是「這次執行看到的列」；寫入語句的 `rowCount` 是受影響的列數。
       */
      query(input: { statement?: unknown; params?: unknown; maxRows?: unknown } = {}): StatementResult {
        let body = String(input.statement ?? "").trim();
        if (!body) throw new CubeError("沒有 SQL 可執行");
        body = body.replace(/;\s*$/, "");
        if (body.includes(";")) {
          throw new CubeError("一次只能執行一條語句：多條請用 exec");
        }
        const maxRows = Math.min(
          Math.max(Number(input.maxRows ?? MAX_QUERY_ROWS) || MAX_QUERY_ROWS, 1),
          MAX_QUERY_ROWS,
        );
        return runStatement(body, normalizeParams(input.params), maxRows);
      },

      /**
       * 一次執行多條語句（DDL／migration 專用）。
       *
       * 刻意不回傳結果集：這個方法的存在理由是「平台的 schema 是一串語句」，
       * 不是拿來查資料的。要拿資料請用 `query`。
       */
      exec(input: { sql?: unknown } = {}) {
        const sql = String(input.sql ?? "").trim();
        if (!sql) throw new CubeError("沒有 SQL 可執行");
        if (depth > 0) throw new CubeError("交易中不能執行 exec（DDL 會隱式 COMMIT）");
        try {
          open().exec(sql);
        } catch (error) {
          throw new CubeError(
            (error instanceof Error ? error.message : String(error)) + `\n${sql.slice(0, 400)}`,
          );
        }
        return { ok: true };
      },

      /** 交易。平台端已序列化所有操作，所以這裡只要顧好旗標就好。 */
      begin() {
        if (depth > 0) throw new CubeError("不支援巢狀交易");
        open().exec("BEGIN IMMEDIATE");
        depth = 1;
        return { ok: true };
      },

      commit() {
        if (depth === 0) throw new CubeError("沒有進行中的交易");
        open().exec("COMMIT");
        depth = 0;
        return { ok: true };
      },

      rollback() {
        if (depth === 0) return { ok: true };
        try {
          open().exec("ROLLBACK");
        } finally {
          depth = 0;
        }
        return { ok: true };
      },

      /**
       * 唯讀查詢：給 agent 用的結構化 `SELECT`。
       *
       * `where` 只做等值（欄位 → 值），不支援運算子：需要複雜條件時那是
       * 「該建一張檢視表」的訊號，不是放寬這裡。
       */
      select(
        input: { table?: unknown; columns?: unknown; where?: unknown; limit?: unknown } = {},
      ): StatementResult {
        const table = ident(input.table, "table");
        const columns =
          Array.isArray(input.columns) && input.columns.length > 0
            ? input.columns.map((column) => ident(column, "column"))
            : ["*"];

        const clauses: string[] = [];
        const params: SQLQueryBindings[] = [];
        if (input.where !== undefined && input.where !== null) {
          if (typeof input.where !== "object" || Array.isArray(input.where)) {
            throw new CubeError("where 必須是物件（欄位 → 等值）");
          }
          for (const [column, value] of Object.entries(input.where as Record<string, unknown>)) {
            const name = ident(column, "column");
            if (value === null) {
              clauses.push(`"${name}" IS NULL`);
              continue;
            }
            clauses.push(`"${name}" = ?`);
            params.push(value as SQLQueryBindings);
          }
        }

        const limit = Math.min(
          Math.max(Number(input.limit ?? 50) || 50, 1),
          MAX_SELECT_LIMIT,
        );
        const sql = [
          `SELECT ${columns.map((column) => (column === "*" ? "*" : `"${column}"`)).join(", ")}`,
          `FROM "${table}"`,
          clauses.length ? `WHERE ${clauses.join(" AND ")}` : "",
          "LIMIT ?",
        ]
          .filter(Boolean)
          .join(" ");

        const result = runStatement(sql, [...params, limit], limit);
        return { rows: result.rows, rowCount: result.rowCount, truncated: result.truncated };
      },
    };
  },
} satisfies CubeModule;
