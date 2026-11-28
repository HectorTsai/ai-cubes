/**
 * Official DB audit-cube — 把稽核寫進 **db 插槽那顆資料庫**。
 *
 * ## 這個 Cube 的角色
 *
 * `official.audit.jsonl` 把紀錄寫在檔案（一天一檔），這顆則寫進資料庫的一張
 * 表（`audit_db`）。兩顆都實作同一份稽核契約（`audit.entry@1.0`），平台
 * 不知道差別在哪；管理員在 `/admin/bindings/audit` 換綁定就是換儲存後端。
 *
 * 什麼時候會想換成這顆：希望稽核跟平台資料一起備份、或平台資料庫本來就是
 * MariaDB（DB 端的備份／權限／稽核政策已經有一套）。
 *
 * ## 它為什麼需要 db 插槽（`requiresSlots: ["db"]`）
 *
 * 這顆 Cube 沒有自己的連線設定：它用**平台已經開好的那個 db 連線**
 * （`ctx.slots.db`，由載入器從 `db` 插槽注入）。所以：
 *
 * - 綁定前平台會檢查 `db` 插槽有沒有綁定（`verifyAgainstScope`）；沒有就拒絕
 *   綁定，並說明要先去綁哪一個插槽 —— 不是等到執行期才炸。
 * - 沒有連線時 `create()` 直接丟錯（載入器會把稽核停用並記 console.error）。
 *
 * ## 契約（`audit.entry@1.0`）
 *
 * - `append(record)` —— `INSERT` 一列，回傳 `{ id, hash }`。`hash` =
 *   sha256(前一筆 hash + payload)，`seq` 遞增決定鏈的順序（不靠 `ts`：
 *   時鐘往回跳不會讓鏈接錯）。
 * - `query(filter)` —— 回 `{ rows, total }`；新的在前。`total` 是符合條件的
 *   **全部**筆數，平台用它算頁數。
 * - `actions(filter)` —— 出現過的動作名稱（篩選提示用）。
 * - `purge({ beforeTs })` —— `DELETE FROM audit_db WHERE ts < beforeTs`，
 *   回 `{ deleted, cutoff, retentionDays }`。沒給 `beforeTs` 就用這顆 Cube 的
 *   `retentionDays` 算：保留期是它的設定，不是平台的。
 * - `describe()` / `close()`。
 *
 * ## SQL 為什麼長這樣
 *
 * 平台可以改綁 MariaDB，所以這段 SQL **必須兩種資料庫都吃**：
 * - 不寫 `AUTOINCREMENT`（那是 SQLite 專屬）：`seq` 由這顆 Cube 自己算，
 *   再加一個 UNIQUE 索引當併發寫入的保險。
 * - 不用 `LIMIT` 的方言分支：`LIMIT ? OFFSET ?` 兩邊都支援。
 * - 動作前綴比對用 `substr(action, 1, ?) = ?`（`LEFT()` 在 SQLite 不存在，
 *   `LIKE` 會被動作名稱裡的 `_` 當成萬用字元 —— 動作名稱正好常有 `_`）。
 *
 * ## 刪紀錄不重算 hash 鏈
 *
 * 跟 JSONL 版同一個理由：鏈證明的是「存活範圍內沒有被改過」，不是「歷史從沒
 * 被刪過」。重算會讓「刪除」本身變成不可驗證的動作。
 *
 * @module
 */

import { createHash } from "node:crypto";
import type { CubeContext, CubeModule } from "@aicubes/cube-sdk";

/** `?` 佔位符的參數型別（與平台 store 的 `SqlParam` 一致）。 */
type SqlParam = string | number | bigint | boolean | null | Uint8Array;

/**
 * `ctx.slots.db`＝db 插槽注入的平台資料庫連線。
 *
 * 這顆 Cube 沒有自己的連線設定，只用到這四個方法；`create()` 的檢查照原檔
 * 只驗 `get`／`all`／`run`（少了 `exec` 會在下面建表時才炸，跟以前一樣）。
 */
interface DbSlot {
  get<T = Record<string, unknown>>(sql: string, ...params: SqlParam[]): Promise<T | null>;
  all<T = Record<string, unknown>>(sql: string, ...params: SqlParam[]): Promise<T[]>;
  run(sql: string, ...params: SqlParam[]): Promise<void>;
  exec(sql: string): Promise<void>;
}

/** `audit_db` 的一列（欄位與 `packages/kernel/src/migrations.ts` 的 v4 一致）。 */
interface AuditDbRow {
  id: string;
  ts: number;
  actor_type: string;
  actor_id: string | null;
  workspace_id: string | null;
  action: string;
  resource: string | null;
  result: string;
  detail_json: string;
  hash: string;
}

/** `append()` 的輸入（平台照契約傳，但這裡還是逐欄位驗形狀）。 */
interface AuditRecordInput {
  id?: string | null;
  ts?: number;
  actorType?: string | null;
  actorId?: string | null;
  workspaceId?: string | null;
  action?: string | null;
  resource?: string | null;
  result?: string | null;
  detail?: Record<string, unknown> | null;
}

/** `query()` 的篩選條件；語義與 kernel 的 `AuditFilter` 一致。 */
interface AuditFilter {
  platformOnly?: boolean;
  workspaceId?: string;
  action?: string;
  result?: string;
  since?: number;
  until?: number;
  offset?: number;
  limit?: number;
}

/** `purge()` 的輸入；沒給 `beforeTs` 就由這顆 Cube 用 `retentionDays` 算。 */
interface AuditPurgeInput {
  beforeTs?: number;
}

/** 這顆 Cube 專用的表；平台換庫時會跟著搬（`packages/kernel/src/platform-tables.ts`）。 */
const TABLE = "audit_db";

/** 一筆記錄的欄位白名單；不在名單裡的鍵直接丟掉（規劃書 §4.6）。 */
const DETAIL_KEYS = new Set([
  "slot",
  "cubeId",
  "cubeVersion",
  "installationId",
  "bindingMode",
  "runId",
  "apiKeyId",
  "method",
  "path",
  "httpStatus",
  "errorCode",
  "ip",
  "userAgent",
  "status",
  "model",
  "promptTokens",
  "completionTokens",
  "latencyMs",
  "checksum",
  "sizeBytes",
  "enabled",
  "scopes",
  "agent",
  "ai",
  "assistant",
  "toolName",
  "decision",
  "policyDecision",
  "reasonCount",
  "secretUpdated",
  "source",
  "count",
  "auditId",
  "freedBytes",
  "deletedCount",
  "retentionDays",
]);

/** 一次 `query` 最多回幾筆，防止有人手改 query 把 limit 撐大。 */
const MAX_LIMIT = 500;
const DEFAULT_RETENTION_DAYS = 180;
const DEFAULT_PAGE_SIZE = 200;

/**
 * 建表語句。**要跟 `packages/kernel/src/migrations.ts` 的 v4 一模一樣**：
 * 平台 migration 會先建好（換庫搬資料才看得到這張表），這裡只是讓「綁到別人
 * 的資料庫」（沒有跑過平台 migration 的庫）也能自己長出表來。
 */
const CREATE_TABLE = `
CREATE TABLE IF NOT EXISTS audit_db (
  seq BIGINT NOT NULL,
  id VARCHAR(64) PRIMARY KEY,
  ts BIGINT NOT NULL,
  actor_type VARCHAR(32) NOT NULL,
  actor_id VARCHAR(64),
  workspace_id VARCHAR(64),
  action VARCHAR(128) NOT NULL,
  resource TEXT,
  result VARCHAR(32) NOT NULL,
  detail_json TEXT NOT NULL DEFAULT '{}',
  hash VARCHAR(64) NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_audit_db_seq ON audit_db(seq);
CREATE INDEX IF NOT EXISTS idx_audit_db_ts ON audit_db(ts);
`;

function intIn(value: unknown, fallback: number, min: number, max: number): number {
  const numeric =
    typeof value === "number" ? value : Number.parseInt(String(value ?? "").trim(), 10);
  if (!Number.isFinite(numeric)) return fallback;
  return Math.min(max, Math.max(min, Math.round(numeric)));
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function sanitizeDetail(detail: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!detail || typeof detail !== "object") return out;
  for (const [key, value] of Object.entries(detail)) {
    if (!DETAIL_KEYS.has(key)) continue;
    if (typeof value === "string") out[key] = value.slice(0, 200);
    else if (typeof value === "number" || typeof value === "boolean") out[key] = value;
  }
  return out;
}

/** 篩選條件 → `WHERE` 片段。參數順序與片段順序一致。 */
function buildWhere(filter: AuditFilter): { sql: string; params: SqlParam[] } {
  const clauses: string[] = [];
  const params: SqlParam[] = [];
  if (filter.platformOnly) clauses.push("workspace_id IS NULL");
  if (filter.workspaceId) {
    clauses.push("workspace_id = ?");
    params.push(filter.workspaceId);
  }
  const action = text(filter.action);
  if (action) {
    // 前綴比對，不用 LIKE：動作名稱裡有 `_`，LIKE 會把它當萬用字元。
    clauses.push("substr(action, 1, ?) = ?");
    params.push(action.length, action);
  }
  if (filter.result) {
    clauses.push("result = ?");
    params.push(filter.result);
  }
  if (typeof filter.since === "number" && Number.isFinite(filter.since)) {
    clauses.push("ts >= ?");
    params.push(filter.since);
  }
  if (typeof filter.until === "number" && Number.isFinite(filter.until)) {
    clauses.push("ts <= ?");
    params.push(filter.until);
  }
  return { sql: clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "", params };
}

/**
 * `ctx.slots.db` 是不是一條可用的連線。
 *
 * 照原檔只驗 `get`／`all`／`run` 三個方法（`exec` 留到建表時才炸，行為不變）。
 */
function isDbSlot(value: unknown): value is DbSlot {
  // 原檔的檢查接受任何「有 get／all／run 的值」，連函式物件也算；照抄這個寬度。
  if (!value || (typeof value !== "object" && typeof value !== "function")) return false;
  const candidate = value as { get?: unknown; all?: unknown; run?: unknown };
  return (
    typeof candidate.get === "function" &&
    typeof candidate.all === "function" &&
    typeof candidate.run === "function"
  );
}

export default {
  async create(ctx: CubeContext) {
    const config = ctx?.config ?? {};
    const connected = ctx?.slots?.db;
    if (!isDbSlot(connected)) {
      // 這顆 Cube 沒有自己的連線設定；沒有 db 插槽就什麼都做不了。載入器看到
      // 這個錯誤會停用稽核並記 console.error，平台其餘功能不受影響。
      throw new Error(
        "資料庫稽核日誌需要資料庫插槽的連線（ctx.slots.db）：請先到「平台綁定 → 資料庫插槽」綁好再選用這顆 Cube",
      );
    }
    // 明確標型別：下面的函式宣告會在閉包裡用它，靠型別註解比靠控制流窄化穩。
    const db: DbSlot = connected;
    // 這兩個是這顆 Cube 自己的設定；平台不傳也沒關係，有預設值。
    const retentionDays = intIn(config.retentionDays, DEFAULT_RETENTION_DAYS, 1, 3650);
    const pageSize = intIn(config.pageSize, DEFAULT_PAGE_SIZE, 25, MAX_LIMIT);

    // 表可能不存在（沒跑過平台 migration、或換綁到別人的庫）——這裡自己長出來。
    await db.exec(CREATE_TABLE);

    /** 寫入排隊：seq 與 hash 鏈都要求「一次只有一個 append」。 */
    let tail: Promise<void> = Promise.resolve();
    /** 下一個 seq 的快取；`null` = 還沒問過資料庫。 */
    let nextSeqCache: number | null = null;

    function serialize<T>(task: () => Promise<T>): Promise<T> {
      const next = tail.then(task, task);
      tail = next.then(
        () => undefined,
        () => undefined,
      );
      return next;
    }

    async function lastHash(): Promise<string> {
      const row = await db.get<{ hash?: unknown }>(
        `SELECT hash FROM ${TABLE} ORDER BY seq DESC LIMIT 1`,
      );
      return typeof row?.hash === "string" ? row.hash : "";
    }

    async function nextSeq(): Promise<number> {
      if (nextSeqCache === null) {
        const row = await db.get<{ n?: unknown }>(`SELECT MAX(seq) AS n FROM ${TABLE}`);
        nextSeqCache = Number(row?.n ?? 0);
      }
      nextSeqCache += 1;
      return nextSeqCache;
    }

    return {
      async describe() {
        const row = await db.get<{ n?: unknown; firstTs?: unknown; lastTs?: unknown }>(
          `SELECT COUNT(*) AS n, MIN(ts) AS firstTs, MAX(ts) AS lastTs FROM ${TABLE}`,
        );
        return {
          driver: "db",
          table: TABLE,
          records: Number(row?.n ?? 0),
          firstTs: row?.firstTs == null ? null : Number(row.firstTs),
          lastTs: row?.lastTs == null ? null : Number(row.lastTs),
          // 平台拿這兩個值畫「保留 N 天」「每頁 M 筆」，但它們的來源是這裡。
          retentionDays,
          pageSize,
        };
      },

      append(record?: AuditRecordInput | null) {
        const input = record ?? {};
        const id = text(input.id);
        if (!id) throw new Error("稽核紀錄缺少 id");
        const ts = Number(input.ts);
        if (!Number.isFinite(ts)) throw new Error("稽核紀錄缺少合法的 ts");

        return serialize(async () => {
          const actorType = text(input.actorType) || "system";
          const actorId = input.actorId ?? null;
          const workspaceId = input.workspaceId ?? null;
          const action = text(input.action);
          const resource = input.resource ?? null;
          const result = text(input.result) || "ok";
          const detail = sanitizeDetail(input.detail);
          const detailJson = JSON.stringify(detail);
          // payload 的欄位順序就是 hash 的輸入；改順序＝改鏈，所以固定住。
          const payload = JSON.stringify({
            id,
            ts,
            actorType,
            actorId,
            workspaceId,
            action,
            resource,
            result,
            detail,
          });
          const hash = sha256Hex(`${await lastHash()}${payload}`);
          const seq = await nextSeq();
          await db.run(
            `INSERT INTO ${TABLE}
             (seq, id, ts, actor_type, actor_id, workspace_id, action, resource, result, detail_json, hash)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            seq,
            id,
            ts,
            actorType,
            actorId,
            workspaceId,
            action,
            resource,
            result,
            detailJson,
            hash,
          );
          return { id, hash };
        });
      },

      async query(filter: AuditFilter = {}) {
        const offset = Math.max(0, Math.trunc(Number(filter.offset) || 0));
        const limit = Math.min(MAX_LIMIT, Math.max(1, Math.trunc(Number(filter.limit) || pageSize)));
        const where = buildWhere(filter);
        const totalRow = await db.get<{ n?: unknown }>(
          `SELECT COUNT(*) AS n FROM ${TABLE} ${where.sql}`,
          ...where.params,
        );
        // 新 → 舊：第一頁就是最近的紀錄。seq 當第二鍵，同一毫秒的順序才穩定。
        const rows = await db.all<AuditDbRow>(
          `SELECT * FROM ${TABLE} ${where.sql} ORDER BY ts DESC, seq DESC LIMIT ? OFFSET ?`,
          ...where.params,
          limit,
          offset,
        );
        return { rows, total: Number(totalRow?.n ?? 0) };
      },

      async actions(filter: AuditFilter = {}) {
        const where = buildWhere(filter);
        const rows = await db.all<{ action?: unknown }>(
          `SELECT DISTINCT action FROM ${TABLE} ${where.sql} ORDER BY action LIMIT 500`,
          ...where.params,
        );
        return rows.map((row) => String(row.action));
      },

      purge(input: AuditPurgeInput = {}) {
        // 沒給門檻就用這顆 Cube 自己的保留期算：保留期是這裡的設定，不是平台的。
        const asked = Number(input.beforeTs);
        const beforeTs =
          Number.isFinite(asked) && asked > 0
            ? asked
            : Date.now() - retentionDays * 24 * 60 * 60 * 1000;
        return serialize(async () => {
          // 先數再刪：`run()` 不回受影響列數，而且數與刪放在同一條排隊裡，
          // 中間不會插進一筆 append，回報的數字就是真的刪掉的數字。
          const row = await db.get<{ n?: unknown }>(
            `SELECT COUNT(*) AS n FROM ${TABLE} WHERE ts < ?`,
            beforeTs,
          );
          const deleted = Number(row?.n ?? 0);
          if (deleted > 0) {
            await db.run(`DELETE FROM ${TABLE} WHERE ts < ?`, beforeTs);
            if (nextSeqCache !== null) nextSeqCache = null;
          }
          return { deleted, cutoff: beforeTs, retentionDays };
        });
      },

      async close() {
        // 沒有常駐資源；等待還沒寫完的 append，避免程序結束時掉資料。
        await tail.catch(() => undefined);
      },
    };
  },
} satisfies CubeModule;
