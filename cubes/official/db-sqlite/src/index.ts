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
 * **插槽 API 是文件（JSON）**：`get`／`put`／`delete`／`find`／`collections`
 * （見 `packages/shared/src/slot-api.ts` 的 `DB_SLOT_API`）。App 用 API Key 打
 * `/v1/slots/db/<method>`，一份文件存成一列，`collection` ＋ `doc_id` 就是它的
 * 身分。
 *
 * **這個檔案就是一整台機器人的資料**：一台機器人＝一個 App、一把金鑰，所以文件
 * 不需要（也不該）再用「哪一把 key」分區 —— 換一把金鑰不該讓資料變成另一份。
 *
 * 除了文件 API，這個 Cube 還提供**平台內部**用的 SQL 方法：`ping`／`describe`／
 * `query`／`select`，以及平台資料庫需要的 `exec`（多語句 DDL）、`begin`／`commit`／
 * `rollback`（交易）。這些**不在**插槽 API 表裡，所以公開入口叫不到 —— 那是
 * 平台與 agent 工具的路，不是 App 的路。
 *
 * 有能力提供 `exec` 與交易，才算得上 `db.platform`（見 cube.json 的 provides）；
 * 沒有這兩個方法的 db-cube 不能當平台資料庫，綁定時會明確拒絕。
 *
 * @module
 */
import { Database } from "bun:sqlite";
import type { SQLQueryBindings } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { CubeContext, CubeModule } from "@aicubes/cube-sdk";

/** 識別字：英數字與底線。用於 `select` 的表名／欄位名。 */
const IDENT = /^[A-Za-z0-9_]{1,64}$/;
/** 一次查詢最多回幾列（只截斷回傳值，不是 SQL 的 LIMIT）。 */
const MAX_QUERY_ROWS = 500;
/** `select` 一次最多回幾列。 */
const MAX_SELECT_LIMIT = 200;

/** 文件 API 的名稱：collection 與 id 都只准這些字元。 */
const DOC_NAME = /^[A-Za-z0-9_-]{1,64}$/;
/** `find` 一次最多回幾份文件。 */
const MAX_FIND_LIMIT = 200;
/**
 * 文件表。
 *
 * **一份文件一列**：`(collection, doc_id)` 是主鍵，`body` 是 JSON。這張表跟
 * 平台自己的表在同一個檔案裡，但平台不讀它 —— 它只是 db 插槽的資料。
 *
 * 沒有「哪個 App」的欄位：一台機器人一個檔案，不同機器人就是不同檔案（或
 * MariaDB 的不同 `tablePrefix`），隔離在資料庫那一層，不在資料列。
 */
const DOC_TABLE = "cube_documents";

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

/** 文件 API 的 collection／id：英數字、底線、減號，1–64 字。 */
function docName(value: unknown, label: string): string {
  const name = String(value ?? "");
  if (!DOC_NAME.test(name)) {
    throw new CubeError(`${label} 只能是英數字、底線或減號（1–64 字）：${name}`);
  }
  return name;
}

/** 一份文件一定是一個 JSON 物件；陣列與 `null` 不是「一份文件」。 */
function readDoc(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new CubeError("doc 必須是一個 JSON 物件");
  }
  return value as Record<string, unknown>;
}

/** `where` 的等值比對：JSON 值逐字比，物件／陣列的順序也一致才算相等。 */
function sameJson(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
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

    /** 文件表建好了沒；同一個實例只建一次。 */
    let documentsReady = false;

    /**
     * 建文件表（第一次用到才建），順便把舊版留下的 `api_key` 欄位收掉。
     *
     * 建在**同一個檔案**裡：db 插槽的資料跟平台自己的表不共用欄位、平台也不讀它，
     * 但管理員只需要備份一個檔案。
     */
    function documents(): Database {
      const handle = open();
      if (!documentsReady) {
        migrateDocuments(handle);
        handle.exec(`CREATE TABLE IF NOT EXISTS ${DOC_TABLE} (
          collection TEXT NOT NULL,
          doc_id TEXT NOT NULL,
          body TEXT NOT NULL,
          updated_at INTEGER NOT NULL,
          PRIMARY KEY (collection, doc_id)
        )`);
        documentsReady = true;
      }
      return handle;
    }

    /**
     * 舊版（db-sqlite 1.6 以前）的 `cube_documents` 是「一份文件一列 ＋ `api_key`
     * 欄位」，同一個資料庫可以放很多 App 的文件。一台機器人＝一把金鑰之後，那個
     * 欄位沒有意義了：把表重建成 `(collection, doc_id)`，舊資料併進同一個命名
     * 空間（同一個 `collection`／`doc_id` 取 `updated_at` 最新的那一份）。
     *
     * SQLite 的 DDL 在交易裡是原子的：重建到一半失敗會整批回滾，不會留下半張表。
     * 沒有舊表、或表已經是新的形狀，這裡什麼都不做。
     */
    function migrateDocuments(handle: Database): void {
      const columns = handle
        .query(`PRAGMA table_info(${DOC_TABLE})`)
        .all() as { name: string }[];
      if (!columns.some((column) => column.name === "api_key")) return;
      handle.exec("BEGIN IMMEDIATE");
      try {
        handle.exec(`ALTER TABLE ${DOC_TABLE} RENAME TO ${DOC_TABLE}_old`);
        handle.exec(`CREATE TABLE ${DOC_TABLE} (
          collection TEXT NOT NULL,
          doc_id TEXT NOT NULL,
          body TEXT NOT NULL,
          updated_at INTEGER NOT NULL,
          PRIMARY KEY (collection, doc_id)
        )`);
        // `ORDER BY updated_at ASC` ＋ `INSERT OR REPLACE`：後寫的（較新的）留下來。
        handle.exec(`INSERT OR REPLACE INTO ${DOC_TABLE} (collection, doc_id, body, updated_at)
          SELECT collection, doc_id, body, updated_at FROM ${DOC_TABLE}_old
          ORDER BY updated_at ASC`);
        handle.exec(`DROP TABLE ${DOC_TABLE}_old`);
        handle.exec("COMMIT");
      } catch (error) {
        handle.exec("ROLLBACK");
        throw error;
      }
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

      /**
       * 文件 API —— 公開入口 `/v1/slots/db/*` 用的那一組。
       *
       * 這五個方法才是 App 看得到的 db 插槽。上面的 `query`／`select`／`exec` 是
       * 平台內部（agent 工具、稽核、migration）用的，**不在插槽 API 表裡**，所以
       * 公開入口叫不到 —— 那不是「多一條路」，是兩組不同的東西。
       *
       * **資料屬於這台機器人，不屬於某一把金鑰**：同一個 `collection`／`id` 不管
       * 用哪一把金鑰打，都是同一份文件。這裡沒有 DDL、沒有欄位、沒有遷移 ——
       * 文件是 JSON，引擎只負責存。
       */
      get(input: { collection?: unknown; id?: unknown } = {}) {
        const collection = docName(input.collection, "collection");
        const id = docName(input.id, "id");
        const row = documents()
          .query(
            `SELECT body FROM ${DOC_TABLE} WHERE collection = ? AND doc_id = ?`,
          )
          .get(collection, id) as { body?: string } | null;
        if (!row?.body) return { id, doc: null };
        return { id, doc: JSON.parse(row.body) as Record<string, unknown> };
      },

      put(input: { collection?: unknown; id?: unknown; doc?: unknown } = {}) {
        const collection = docName(input.collection, "collection");
        const doc = readDoc(input.doc);
        const id =
          input.id === undefined || input.id === null || input.id === ""
            ? randomUUID()
            : docName(input.id, "id");
        const body = JSON.stringify(doc);
        const handle = documents();
        const exists =
          handle
            .query(
              `SELECT 1 AS ok FROM ${DOC_TABLE} WHERE collection = ? AND doc_id = ?`,
            )
            .get(collection, id) !== null;
        handle
          .query(
            `INSERT INTO ${DOC_TABLE} (collection, doc_id, body, updated_at)
             VALUES (?, ?, ?, ?)
             ON CONFLICT(collection, doc_id)
             DO UPDATE SET body = excluded.body, updated_at = excluded.updated_at`,
          )
          .run(collection, id, body, Date.now());
        return { id, created: !exists };
      },

      delete(input: { collection?: unknown; id?: unknown } = {}) {
        const collection = docName(input.collection, "collection");
        const id = docName(input.id, "id");
        const info = documents()
          .query(`DELETE FROM ${DOC_TABLE} WHERE collection = ? AND doc_id = ?`)
          .run(collection, id);
        return { id, deleted: Number(info?.changes ?? 0) > 0 };
      },

      find(
        input: {
          collection?: unknown;
          where?: unknown;
          limit?: unknown;
          offset?: unknown;
        } = {},
      ) {
        const collection = docName(input.collection, "collection");
        const where =
          input.where === undefined || input.where === null ? {} : readDoc(input.where);
        const limit = Math.min(Math.max(Number(input.limit ?? 50) || 50, 1), MAX_FIND_LIMIT);
        const offset = Math.max(Number(input.offset ?? 0) || 0, 0);
        const rows = documents()
          .query(
            `SELECT doc_id, body FROM ${DOC_TABLE}
             WHERE collection = ?
             ORDER BY updated_at DESC, doc_id ASC`,
          )
          .all(collection) as { doc_id: string; body: string }[];
        const matched = rows
          .map((row) => ({
            id: row.doc_id,
            doc: JSON.parse(row.body) as Record<string, unknown>,
          }))
          .filter((entry) =>
            Object.entries(where).every(([key, value]) => sameJson(entry.doc[key], value)),
          );
        const docs = matched.slice(offset, offset + limit);
        return {
          docs,
          count: matched.length,
          truncated: offset + docs.length < matched.length,
        };
      },

      collections() {
        const rows = documents()
          .query(
            `SELECT DISTINCT collection FROM ${DOC_TABLE} ORDER BY collection ASC`,
          )
          .all() as { collection: string }[];
        return { collections: rows.map((row) => row.collection) };
      },
    };
  },
} satisfies CubeModule;
