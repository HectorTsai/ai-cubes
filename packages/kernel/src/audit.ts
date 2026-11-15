import type { Store } from "./db";
import { newId } from "@aicubes/shared";
import { sha256Hex } from "./crypto";

export interface AuditInput {
  actorType: "system" | "user" | "api_key" | "agent" | "guest";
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
  "decision",
  "policyDecision",
  "reasonCount",
  "secretUpdated",
  "auditId",
  "freedBytes",
  "deletedCount",
  "retentionDays",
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

export function writeAudit(store: Store, input: AuditInput): string {
  const id = newId("au");
  const ts = Date.now();
  const prev = store.get<{ hash: string }>(
    "SELECT hash FROM sys_audit_logs ORDER BY ts DESC, rowid DESC LIMIT 1",
  );
  const detail = sanitizeDetail(input.detail ?? {});
  const payload = JSON.stringify({
    id,
    ts,
    actorType: input.actorType,
    actorId: input.actorId ?? null,
    workspaceId: input.workspaceId ?? null,
    action: input.action,
    resource: input.resource ?? null,
    result: input.result,
    detail,
  });
  const hash = sha256Hex(`${prev?.hash ?? ""}${payload}`);
  store.run(
    `INSERT INTO sys_audit_logs
      (id, ts, actor_type, actor_id, workspace_id, action, resource, result, detail_json, hash)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    ts,
    input.actorType,
    input.actorId ?? null,
    input.workspaceId ?? null,
    input.action,
    input.resource ?? null,
    input.result,
    JSON.stringify(detail),
    hash,
  );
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

export interface AuditQuery {
  limit?: number;
  /** 只看平台級操作（workspace_id IS NULL）；管理員後台用（規劃書 §4.6）。 */
  platformOnly?: boolean;
  /** 只看指定 workspace；開發者看自己的紀錄用。 */
  workspaceId?: string;
}

export function listAudit(store: Store, options: AuditQuery = {}): AuditRow[] {
  const { limit = 100, platformOnly = false, workspaceId } = options;
  const clauses: string[] = [];
  const params: unknown[] = [];
  if (platformOnly) clauses.push("workspace_id IS NULL");
  if (workspaceId) {
    clauses.push("workspace_id = ?");
    params.push(workspaceId);
  }
  return store.all<AuditRow>(
    `SELECT * FROM sys_audit_logs ${clauses.length ? `WHERE ${clauses.join(" AND ")}` : ""}
     ORDER BY ts DESC, rowid DESC LIMIT ?`,
    ...params,
    limit,
  );
}
