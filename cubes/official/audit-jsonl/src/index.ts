/**
 * Official JSONL audit-cube — 稽核插槽的預設綁定。
 *
 * ## 這個 Cube 的角色
 *
 * 平台的稽核日誌（登入、API Key、綁定、Cube 與每次執行的決策）不再寫進
 * `sys_audit_logs`，而是走 `audit` 插槽。這個 Cube 是最基礎的實作：一筆一行
 * JSON，**依本地日期分檔**（`YYYY-MM-DD.jsonl`）。
 *
 * 為什麼按天分檔而不是一個大檔案：保留期到了要刪舊資料時，「刪掉整天」就是
 * `unlink()` 一個檔案，不需要掃全表、也不需要先匯出。真正的匯出留給別的
 * audit-cube（`export`、`secure`、`email` 版），平台只認契約。
 *
 * ## 契約（`audit.entry@1.0`）
 *
 * - `append(record)` —— 寫一筆。回傳 `{ id, hash }`。hash = sha256(前一筆 hash + payload)，
 *   所以 `hash` 只能由這個 Cube 算：換一個 audit-cube 時，鏈的定義也跟著換。
 * - `query(filter)` —— 回 `{ rows, total }`。`total` 是**符合條件的全部筆數**，
 *   不是本頁筆數；平台用它算頁數。
 * - `actions(filter)` —— 出現過的動作名稱（篩選提示用）。
 * - `purge({ beforeTs })` —— 刪掉 `ts < beforeTs` 的全部紀錄，回傳
 *   `{ deleted, cutoff, retentionDays }`。**沒給 `beforeTs` 時由這顆 Cube 自己用
 *   `retentionDays` 算門檻**：保留期是它的設定，不是平台的。
 * - `describe()` / `close()`。
 *
 * ## 設定（`config.schema.json`）
 *
 * `dir`（存哪裡）、`retentionDays`（保留幾天）、`pageSize`（查詢沒給 limit 時的
 * 每頁筆數）都是這顆 Cube 自己的事。平台只負責把 schema 畫成表單、把值傳進來，
 * 它不知道「保留」是什麼意思。
 *
 * ## 為什麼刪紀錄不重算 hash 鏈
 *
 * 鏈上每一筆都指向前一筆，砍掉早期紀錄後，存活紀錄的 `hash` 仍然指著
 * （已不存在的）前一筆。這是刻意的：這條鏈證明的是「存活範圍內沒有被改過」，
 * 不是「歷史從沒被刪過」。重算會讓「刪除」本身變成不可驗證的動作。
 *
 * @module
 */

import { createHash } from "node:crypto";
import { appendFile, mkdir, readFile, readdir, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { CubeContext, CubeModule } from "@aicubes/cube-sdk";

/**
 * 落檔的一列（snake_case，跟舊的 `sys_audit_logs` 欄位一致）。
 *
 * `hash` 讀檔時還是可能缺（壞行會被跳過，但舊版留下的檔案不保證每列都有），
 * 所以 `lastHash()` 仍然用 `typeof` 檢查，不因為型別而省略。
 */
interface AuditRow {
  id: string;
  ts: number;
  actor_type: string;
  actor_id: string | null;
  workspace_id: string | null;
  action: string;
  resource: string | null;
  result: string;
  detail_json: string;
  hash?: string;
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

/** `query()` 的篩選條件；語義與 kernel 的 `AuditFilter` 一致，只是這裡在記憶體裡篩。 */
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

/** 一筆記錄的欄位白名單；不在名單裡的鍵直接丟掉（規劃書 §4.6）。 */
const DETAIL_KEYS = new Set<string>([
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
  // 決策（`decision.decide`）與前處理（`run.preprocess`）：題型、選了第幾個、信心、
  // 留了幾顆工具。**不含題目與選項的文字**（自由文字一律不進稽核）。
  "step",
  "chosenIndex",
  "confidence",
  "keptCount",
]);

const DAY_FILE = /^(\d{4})-(\d{2})-(\d{2})\.jsonl$/;

/** 一次 `query` 最多回幾筆，防止有人手改 query 把 limit 撐大。 */
const MAX_LIMIT = 500;
/** 沒設定保留天數時的預設（跟 schema 的 `default` 一致）。 */
const DEFAULT_RETENTION_DAYS = 180;
/** 沒設定每頁筆數時的預設。 */
const DEFAULT_PAGE_SIZE = 200;

/**
 * 把設定值夾成整數。
 *
 * schema 已經有 `minimum` / `maximum`，但設定不一定只從表單進來（舊安裝的
 * `config_json`、手改資料庫），所以這裡還是自己夾一次：拿到 `retentionDays: 0`
 * 的話 `purge()` 會把全部紀錄刪光。
 */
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

/** 本地時區的 `YYYY-MM-DD`。刻意不用 UTC：管理員看到的是自己的日曆日。 */
function dayKey(ts: number): string {
  const date = new Date(ts);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

function dayStart(key: string): number {
  const [year, month, day] = key.split("-").map(Number);
  return new Date(year, month - 1, day, 0, 0, 0, 0).getTime();
}

/** 該日最後一毫秒。用「隔天 00:00 減 1」算，跨日光節約那天才不會少一小時。 */
function dayEnd(key: string): number {
  const [year, month, day] = key.split("-").map(Number);
  return new Date(year, month - 1, day + 1, 0, 0, 0, 0).getTime() - 1;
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

/** 過濾條件與 `buildWhere`（kernel）語義一致，只是這裡在記憶體裡篩。 */
function matches(row: AuditRow, filter: AuditFilter): boolean {
  if (filter.platformOnly && row.workspace_id !== null) return false;
  if (filter.workspaceId && row.workspace_id !== filter.workspaceId) return false;
  const action = text(filter.action);
  if (action && !row.action.startsWith(action)) return false;
  if (filter.result && row.result !== filter.result) return false;
  if (typeof filter.since === "number" && row.ts < filter.since) return false;
  if (typeof filter.until === "number" && row.ts > filter.until) return false;
  return true;
}

export default {
  async create(ctx: CubeContext) {
    const config = ctx?.config ?? {};
    const dir =
      text(config.dir) ||
      join(process.env.AICUBES_ROOT || process.cwd(), "data", "audit");
    // 這兩個是這顆 Cube 自己的設定；平台不傳也沒關係，有預設值。
    const retentionDays = intIn(config.retentionDays, DEFAULT_RETENTION_DAYS, 1, 3650);
    const pageSize = intIn(config.pageSize, DEFAULT_PAGE_SIZE, 25, MAX_LIMIT);

    /** 寫入排隊：同一時間只能有一個 append，否則 hash 鏈與檔案 append 都會錯。 */
    let tail: Promise<void> = Promise.resolve();
    /** 最後一筆的 hash 快取；`null` = 還沒讀過磁碟。 */
    let lastHashCache: string | null = null;

    function serialize<T>(task: () => Promise<T>): Promise<T> {
      const next = tail.then(task, task);
      tail = next.then(
        () => undefined,
        () => undefined,
      );
      return next;
    }

    async function dayFiles(): Promise<{ key: string; path: string }[]> {
      let names: string[];
      try {
        names = await readdir(dir);
      } catch (error) {
        // `readdir` 的錯誤在型別上是 `unknown`；只有 `ENOENT` 有意義（目錄還沒建）。
        if ((error as { code?: unknown } | null)?.code === "ENOENT") return [];
        throw error;
      }
      return names
        .filter((name) => DAY_FILE.test(name))
        .map((name) => ({ key: name.slice(0, 10), path: join(dir, name) }))
        .sort((left, right) => left.key.localeCompare(right.key));
    }

    async function readRows(path: string): Promise<AuditRow[]> {
      const content = await readFile(path, "utf8");
      const rows: AuditRow[] = [];
      for (const line of content.split("\n")) {
        if (!line.trim()) continue;
        try {
          rows.push(JSON.parse(line) as AuditRow);
        } catch {
          // 壞行（例如上次寫到一半斷電）跳過，不要讓整個檔案讀不出來。
        }
      }
      return rows;
    }

    /** 最後一筆的 hash。優先讀快取，沒有就從最後一個檔案倒著找。 */
    async function lastHash(): Promise<string> {
      if (lastHashCache !== null) return lastHashCache;
      const files = await dayFiles();
      for (let index = files.length - 1; index >= 0; index -= 1) {
        const rows = await readRows(files[index].path);
        for (let rowIndex = rows.length - 1; rowIndex >= 0; rowIndex -= 1) {
          // 先取出來再判斷：`hash` 在型別上是選填，索引存取的窄化不會跨兩次讀取。
          const hash = rows[rowIndex].hash;
          if (typeof hash === "string") {
            lastHashCache = hash;
            return hash;
          }
        }
      }
      lastHashCache = "";
      return lastHashCache;
    }

    // 稽核含 IP／user agent，預設只給擁有者與群組讀寫。
    await mkdir(dir, { recursive: true, mode: 0o750 });

    return {
      async describe() {
        const files = await dayFiles();
        let records = 0;
        for (const file of files) records += (await readRows(file.path)).length;
        return {
          driver: "jsonl",
          dir,
          days: files.length,
          records,
          firstDay: files[0]?.key ?? null,
          lastDay: files.at(-1)?.key ?? null,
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
          // 落檔用 snake_case：跟舊的 `sys_audit_logs` 欄位一致，畫面與查詢不用分兩套。
          const row = {
            id,
            ts,
            actor_type: actorType,
            actor_id: actorId,
            workspace_id: workspaceId,
            action,
            resource,
            result,
            detail_json: JSON.stringify(detail),
            hash,
          };

          const file = join(dir, `${dayKey(ts)}.jsonl`);
          await mkdir(dir, { recursive: true, mode: 0o750 });
          await appendFile(file, `${JSON.stringify(row)}\n`, { encoding: "utf8", mode: 0o640 });
          lastHashCache = hash;
          return { id, hash };
        });
      },

      async query(filter: AuditFilter = {}) {
        const offset = Math.max(0, Math.trunc(Number(filter.offset) || 0));
        const limit = Math.min(MAX_LIMIT, Math.max(1, Math.trunc(Number(filter.limit) || pageSize)));
        const files = await dayFiles();
        const wanted = files.filter((file) => {
          if (typeof filter.since === "number" && dayEnd(file.key) < filter.since) return false;
          if (typeof filter.until === "number" && dayStart(file.key) > filter.until) return false;
          return true;
        });

        let total = 0;
        const rows: AuditRow[] = [];
        // 新 → 舊：分頁第一頁就是最近的紀錄，不用先把整個保留期讀完才拿得到資料。
        for (let fileIndex = wanted.length - 1; fileIndex >= 0; fileIndex -= 1) {
          const fileRows = await readRows(wanted[fileIndex].path);
          for (let rowIndex = fileRows.length - 1; rowIndex >= 0; rowIndex -= 1) {
            const row = fileRows[rowIndex];
            if (!matches(row, filter)) continue;
            total += 1;
            if (total > offset && rows.length < limit) rows.push(row);
          }
        }
        return { rows, total };
      },

      async actions(filter: AuditFilter = {}) {
        const files = await dayFiles();
        const seen = new Set<string>();
        for (const file of files) {
          for (const row of await readRows(file.path)) {
            if (!matches(row, filter)) continue;
            seen.add(row.action);
            if (seen.size >= 500) return [...seen].sort();
          }
        }
        return [...seen].sort();
      },

      purge(input: AuditPurgeInput = {}) {
        // 沒給門檻就用這顆 Cube 自己的保留期算：保留期是這裡的設定，不是平台的。
        const asked = Number(input.beforeTs);
        const beforeTs =
          Number.isFinite(asked) && asked > 0
            ? asked
            : Date.now() - retentionDays * 24 * 60 * 60 * 1000;
        return serialize(async () => {
          const files = await dayFiles();
          let deleted = 0;
          for (const file of files) {
            if (dayEnd(file.key) < beforeTs) {
              // 整天都在門檻之前：整個檔案刪掉，這是按天分檔的意義。
              deleted += (await readRows(file.path)).length;
              await unlink(file.path).catch(() => undefined);
              continue;
            }
            const rows = await readRows(file.path);
            const kept = rows.filter((row) => Number(row.ts) >= beforeTs);
            if (kept.length === rows.length) continue;
            deleted += rows.length - kept.length;
            // 先寫暫存檔再 rename：中途失敗時原檔仍然完整。
            const temp = `${file.path}.tmp`;
            await writeFile(
              temp,
              kept.map((row) => JSON.stringify(row)).join("\n") + (kept.length ? "\n" : ""),
              { encoding: "utf8", mode: 0o640 },
            );
            await rename(temp, file.path);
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
