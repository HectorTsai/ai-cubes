import type { Store } from "./db";
import { newId } from "@cubeforge/shared";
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

export function writeAudit(store: Store, input: AuditInput): string {
  const id = newId("au");
  const ts = Date.now();
  const prev = store.get<{ hash: string }>(
    "SELECT hash FROM sys_audit_logs ORDER BY ts DESC, rowid DESC LIMIT 1",
  );
  const detail = input.detail ?? {};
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

export function listAudit(store: Store, limit = 100): AuditRow[] {
  return store.all<AuditRow>(
    "SELECT * FROM sys_audit_logs ORDER BY ts DESC, rowid DESC LIMIT ?",
    limit,
  );
}
