import type { PlatformStore } from "./platform-store";
import { newId } from "@aicubes/shared";
import { activeAuditSink } from "./audit-sink";

export interface AuditInput {
  /**
   * `downstream`＝**另一台機器人**拿著下線憑據來要求代執行（`/api/upline/run`）。
   *
   * 與 `api_key` 分開的理由跟 scope 分開一樣：`api_key` 是「人 → 我的 App」，
   * `downstream` 是「部署 → 部署」。稽核要一眼看得出哪一筆是別台跑掉的。
   */
  actorType: "system" | "user" | "api_key" | "agent" | "guest" | "downstream";
  actorId?: string | null;
  workspaceId?: string | null;
  action: string;
  resource?: string | null;
  result: "allow" | "deny" | "ok" | "error";
  detail?: Record<string, unknown>;
}

/**
 * detail_json 只允許這些結構化欄位。
 * prompt、訊息內容、模型輸出等自由文字一律不得寫入稽核。
 */
const ALLOWED_DETAIL_KEYS = new Set([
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
  "timeoutMinutes",
  // 代執行（`/api/upline/run`）：誰要求、上線是哪一顆、它提供了哪幾顆插槽。
  "proxied",
  "upline",
  "providedSlots",
  "label",
  "page",
  "stream",
  // 設定解鎖（`x-immutable`）：解的是哪一個欄位。
  "key",
  // 決策模型測試：測到哪一步（`warmup`／`noul`／`choice`／`score`）。
  "step",
  // 決策（`decision.decide`）：選了第幾個候選、信心多少。**不含題目與選項的文字**。
  "chosenIndex",
  "confidence",
  // 前處理（`run.preprocess`）：問了幾顆工具（`count`）、最後留了幾顆。
  "keptCount",
]);

function sanitizeDetail(detail: Record<string, unknown>): Record<string, string | number | boolean> {
  const safe: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(detail)) {
    if (!ALLOWED_DETAIL_KEYS.has(key)) continue;
    if (typeof value === "string") {
      safe[key] = value.slice(0, 200);
    } else if (typeof value === "number" || typeof value === "boolean") {
      safe[key] = value;
    }
  }
  return safe;
}

/**
 * 寫一筆稽核。
 *
 * ## 為什麼沒有 sink 就什麼都不寫
 *
 * `audit` 是**選配插槽**：沒綁 audit-cube 就是不做稽核，平台不會偷偷退回
 * `audit_logs`（那會讓管理員以為「有紀錄」，其實紀錄的是另一套東西）。
 * 唯一的例外是升級遷移：舊版留下的 `audit_logs` 會一次性搬進 sink，
 * 見 `apps/ai-cubes/src/services/audit-sink.ts`。
 *
 * ## 為什麼必須 await
 *
 * hash 是與前一筆串起來的鏈。沒等到寫入完成就回傳，下一筆會接到舊的尾巴上。
 */
export async function writeAudit(
  _store: PlatformStore | null,
  input: AuditInput,
): Promise<string> {
  const id = newId("au");
  const sink = activeAuditSink();
  if (!sink) return id;

  try {
    await sink.append({
      id,
      ts: Date.now(),
      actorType: input.actorType,
      actorId: input.actorId ?? null,
      workspaceId: input.workspaceId ?? null,
      action: input.action,
      resource: input.resource ?? null,
      result: input.result,
      detail: sanitizeDetail(input.detail ?? {}),
    });
  } catch (error) {
    // 稽核寫不進去（磁碟滿、目錄被改權限）不該讓登入或綁定跟著 500。
    // 吞下來記一筆 console，行為跟「audit 插槽沒綁」一樣：沒有紀錄，但平台能用。
    console.error("[audit] 寫入稽核失敗：", error);
  }
  return id;
}

export interface AuditRow {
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

export type AuditResult = "allow" | "deny" | "ok" | "error";

/**
 * 稽核的篩選條件。`listAudit` 與 `countAudit` 共用同一組條件，
 * 所以「顯示的筆數」與「共 N 筆」永遠一致。
 */
export interface AuditFilter {
  /** 只看平台級操作（workspace_id IS NULL）；管理員後台用（規劃書 §4.6）。 */
  platformOnly?: boolean;
  /** 只看指定 workspace；開發者看自己的紀錄用。 */
  workspaceId?: string;
  /**
   * 動作**前綴**比對：`run` 會中 `run.request`、`run.execute`，
   * 完整動作名（`run.execute`）也照樣只中自己。空字串視同未給。
   */
  action?: string;
  /** 只看某種結果。 */
  result?: AuditResult;
  /** 時間範圍，毫秒，端點皆含。 */
  since?: number;
  until?: number;
}

export interface AuditQuery extends AuditFilter {
  limit?: number;
  /** 分頁位移；配合 `limit` 使用（第 2 頁且 limit=50 → offset=50）。 */
  offset?: number;
}

export async function listAudit(
  _store: PlatformStore | null,
  options: AuditQuery = {},
): Promise<AuditRow[]> {
  const sink = activeAuditSink();
  if (!sink) return [];
  return (await sink.query(options)).rows;
}

/** 符合條件的總筆數（分頁用）。沒有 sink 時就是 0 —— 稽核本來就沒在記。 */
export async function countAudit(
  _store: PlatformStore | null,
  filter: AuditFilter = {},
): Promise<number> {
  const sink = activeAuditSink();
  if (!sink) return 0;
  return (await sink.query({ ...filter, limit: 1, offset: 0 })).total;
}

/**
 * 目前資料裡出現過的動作名稱（給篩選下拉／datalist 用）。
 * 依粗篩條件列出，不同版本安裝留下的舊動作名也看得到。
 */
export async function listAuditActions(
  _store: PlatformStore | null,
  filter: Pick<AuditFilter, "platformOnly" | "workspaceId"> = {},
): Promise<string[]> {
  const sink = activeAuditSink();
  if (!sink) return [];
  return sink.actions(filter);
}

export interface AuditPurgeResult {
  deleted: number;
  /** 真正執行刪除的後端（`jsonl`…）；設定頁拿來顯示。 */
  driver: string;
  /** 實際門檻（`ts < cutoff`）；後端沒回報就是 `null`。 */
  cutoff: number | null;
  /** 後端自己用的保留天數；呼叫端指定門檻時是 `null`。 */
  days: number | null;
}

/**
 * 請 sink 刪掉過期的稽核紀錄。
 *
 * **不傳 `beforeTs` 時，保留幾天由 sink 自己的設定決定**（稽核保留期是
 * audit-cube 的參數，平台不知道也不該知道）。要指定門檻時才傳 `beforeTs`。
 *
 * 這是保留期的實作。稽核**不匯出**再刪：匯出是另一個 audit-cube 的事
 * （`official.audit.jsonl` 的職責只有「寫進去、刪掉舊的」）。
 */
export async function purgeAudit(
  _store: PlatformStore | null,
  beforeTs?: number,
): Promise<AuditPurgeResult> {
  const sink = activeAuditSink();
  if (!sink) return { deleted: 0, driver: "none", cutoff: null, days: null };
  const result = await sink.purge(beforeTs);
  return {
    deleted: result.deleted,
    driver: sink.driver,
    cutoff: result.cutoff,
    days: result.days,
  };
}
