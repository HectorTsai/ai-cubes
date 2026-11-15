import { randomBytes } from "node:crypto";
import type { Store } from "./db";
import { hashToken, hmacApiKey, safeEqualHex } from "./crypto";
import { isBootstrapComplete, markBootstrapComplete } from "./settings";
import { Errors, newId, randomToken, slugify } from "@aicubes/shared";
import type { Role, SessionUser } from "@aicubes/shared";

const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export interface UserRow {
  id: string;
  email: string;
  display_name: string;
  password_hash: string;
  role: Role;
  status: "active" | "suspended";
  created_at: number;
  last_login_at: number | null;
}

export interface WorkspaceRow {
  id: string;
  owner_id: string;
  name: string;
  slug: string;
  status: string;
  created_at: number;
}

export function createUser(
  store: Store,
  input: { email: string; displayName: string; passwordHash: string; role: Role },
): UserRow {
  const email = input.email.trim().toLowerCase();
  const existing = store.get<UserRow>("SELECT * FROM sys_users WHERE email = ?", email);
  if (existing) throw Errors.badRequest("此 Email 已註冊");
  const id = newId("usr");
  store.run(
    `INSERT INTO sys_users (id, email, display_name, password_hash, role, status, created_at)
     VALUES (?, ?, ?, ?, ?, 'active', ?)`,
    id,
    email,
    input.displayName.trim(),
    input.passwordHash,
    input.role,
    Date.now(),
  );
  return store.get<UserRow>("SELECT * FROM sys_users WHERE id = ?", id)!;
}

export function createWorkspace(store: Store, ownerId: string, displayName: string): WorkspaceRow {
  let base = slugify(displayName);
  let slug = base;
  let attempt = 0;
  while (store.get<{ id: string }>("SELECT id FROM sys_workspaces WHERE slug = ?", slug)) {
    attempt += 1;
    slug = `${base}-${randomBytes(2).toString("hex")}${attempt > 1 ? attempt : ""}`;
  }
  const id = newId("ws");
  store.run(
    `INSERT INTO sys_workspaces (id, owner_id, name, slug, status, created_at)
     VALUES (?, ?, ?, ?, 'active', ?)`,
    id,
    ownerId,
    `${displayName.trim()} 的空間`,
    slug,
    Date.now(),
  );
  return store.get<WorkspaceRow>("SELECT * FROM sys_workspaces WHERE id = ?", id)!;
}

/**
 * v1 Setup：交易內完成「檢查空 DB → 建立 system_admin → 標記完成」，
 * 避免併發請求建立多個管理員。
 */
export function bootstrapSystemAdmin(
  store: Store,
  input: { email: string; displayName: string; passwordHash: string },
): { user: UserRow; workspace: WorkspaceRow } {
  return store.transaction(() => {
    if (isBootstrapComplete(store)) throw Errors.setupDisabled();
    const existingAdmin = store.get<{ id: string }>(
      "SELECT id FROM sys_users WHERE role = 'system_admin' LIMIT 1",
    );
    if (existingAdmin) throw Errors.setupDisabled();
    const user = createUser(store, { ...input, role: "system_admin" });
    const workspace = createWorkspace(store, user.id, input.displayName);
    markBootstrapComplete(store);
    return { user, workspace };
  });
}

export function findUserByEmail(store: Store, email: string): UserRow | null {
  return store.get<UserRow>(
    "SELECT * FROM sys_users WHERE email = ?",
    email.trim().toLowerCase(),
  );
}

export function createSession(
  store: Store,
  userId: string,
  meta: { ip?: string | null; userAgent?: string | null },
  ttlMs: number = SESSION_TTL_MS,
): { token: string; expiresAt: number } {
  const token = randomToken(32);
  const id = newId("ses");
  const expiresAt = Date.now() + ttlMs;
  store.run(
    `INSERT INTO sys_sessions (id, user_id, token_hash, expires_at, created_at, ip, user_agent)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    id,
    userId,
    hashToken(token),
    expiresAt,
    Date.now(),
    meta.ip ?? null,
    meta.userAgent ?? null,
  );
  store.run("UPDATE sys_users SET last_login_at = ? WHERE id = ?", Date.now(), userId);
  return { token, expiresAt };
}

export function deleteSession(store: Store, token: string): void {
  store.run("DELETE FROM sys_sessions WHERE token_hash = ?", hashToken(token));
}

export function getSessionUser(store: Store, token: string): SessionUser | null {
  const row = store.get<
    UserRow & { expires_at: number; workspace_id: string | null; workspace_slug: string | null }
  >(
    `SELECT u.*, s.expires_at,
            w.id AS workspace_id, w.slug AS workspace_slug
       FROM sys_sessions s
       JOIN sys_users u ON u.id = s.user_id
       LEFT JOIN sys_workspaces w ON w.owner_id = u.id
      WHERE s.token_hash = ? AND s.expires_at > ?
      LIMIT 1`,
    hashToken(token),
    Date.now(),
  );
  if (!row || row.status !== "active") return null;
  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    role: row.role,
    status: row.status,
    workspaceId: row.workspace_id,
    workspaceSlug: row.workspace_slug,
  };
}

export function purgeExpiredSessions(store: Store): void {
  store.run("DELETE FROM sys_sessions WHERE expires_at <= ?", Date.now());
}

export interface ApiKeyRow {
  id: string;
  workspace_id: string;
  created_by: string;
  name: string;
  prefix: string;
  key_hash: string;
  scopes: string;
  created_at: number;
  last_used_at: number | null;
  expires_at: number | null;
  revoked_at: number | null;
}

export function generateApiKey(): { id: string; plain: string; prefix: string } {
  const id = newId("ak");
  const secret = randomToken(24);
  const plain = `sk_live_${id}_${secret}`;
  return { id, plain, prefix: plain.slice(0, 22) };
}

export function createApiKey(
  store: Store,
  workspaceId: string,
  createdBy: string,
  input: { name: string; scopes: string[]; expiresAt?: number | null },
  pepper: Buffer,
): { row: ApiKeyRow; plain: string } {
  const key = generateApiKey();
  const keyHash = hmacApiKey(key.plain, pepper);
  store.run(
    `INSERT INTO sys_api_keys
      (id, workspace_id, created_by, name, prefix, key_hash, scopes, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    key.id,
    workspaceId,
    createdBy,
    input.name,
    key.prefix,
    keyHash,
    input.scopes.join(","),
    Date.now(),
    input.expiresAt ?? null,
  );
  return {
    row: store.get<ApiKeyRow>("SELECT * FROM sys_api_keys WHERE id = ?", key.id)!,
    plain: key.plain,
  };
}

export function authenticateApiKey(
  store: Store,
  plain: string,
  pepper: Buffer,
): { key: ApiKeyRow; workspace: WorkspaceRow } | null {
  if (!plain.startsWith("sk_live_")) return null;
  const prefix = plain.slice(0, 22);
  const key = store.get<ApiKeyRow>("SELECT * FROM sys_api_keys WHERE prefix = ?", prefix);
  if (!key || key.revoked_at) return null;
  const expected = hmacApiKey(plain, pepper);
  if (!safeEqualHex(expected, key.key_hash)) return null;
  if (key.expires_at && key.expires_at <= Date.now()) return null;
  const workspace = store.get<WorkspaceRow>(
    "SELECT * FROM sys_workspaces WHERE id = ? AND status = 'active'",
    key.workspace_id,
  );
  if (!workspace) return null;
  store.run("UPDATE sys_api_keys SET last_used_at = ? WHERE id = ?", Date.now(), key.id);
  return { key, workspace };
}

export function revokeApiKey(store: Store, workspaceId: string, id: string): boolean {
  const existing = store.get<{ id: string }>(
    "SELECT id FROM sys_api_keys WHERE id = ? AND workspace_id = ? AND revoked_at IS NULL",
    id,
    workspaceId,
  );
  if (!existing) return false;
  store.run("UPDATE sys_api_keys SET revoked_at = ? WHERE id = ?", Date.now(), existing.id);
  return true;
}

export interface ApiKeyView {
  id: string;
  name: string;
  prefix: string;
  scopes: string;
  created_at: number;
  last_used_at: number | null;
  expires_at: number | null;
  revoked_at: number | null;
}

export function listApiKeys(store: Store, workspaceId: string): ApiKeyView[] {
  return store.all<ApiKeyView>(
    `SELECT id, name, prefix, scopes, created_at, last_used_at, expires_at, revoked_at
       FROM sys_api_keys WHERE workspace_id = ? ORDER BY created_at DESC`,
    workspaceId,
  );
}
