import { randomBytes } from "node:crypto";
import type { PlatformStore } from "./platform-store";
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

export async function createUser(
  store: PlatformStore,
  input: { email: string; displayName: string; passwordHash: string; role: Role },
): Promise<UserRow> {
  const email = input.email.trim().toLowerCase();
  const existing = await store.get<UserRow>("SELECT * FROM sys_users WHERE email = ?", email);
  if (existing) throw Errors.badRequest("此 Email 已註冊");
  const id = newId("usr");
  await store.run(
    `INSERT INTO sys_users (id, email, display_name, password_hash, role, status, created_at)
     VALUES (?, ?, ?, ?, ?, 'active', ?)`,
    id,
    email,
    input.displayName.trim(),
    input.passwordHash,
    input.role,
    Date.now(),
  );
  return (await store.get<UserRow>("SELECT * FROM sys_users WHERE id = ?", id))!;
}

export async function createWorkspace(
  store: PlatformStore,
  ownerId: string,
  displayName: string,
): Promise<WorkspaceRow> {
  const base = slugify(displayName);
  let slug = base;
  let attempt = 0;
  while (await store.get<{ id: string }>("SELECT id FROM sys_workspaces WHERE slug = ?", slug)) {
    attempt += 1;
    slug = `${base}-${randomBytes(2).toString("hex")}${attempt > 1 ? attempt : ""}`;
  }
  const id = newId("ws");
  await store.run(
    `INSERT INTO sys_workspaces (id, owner_id, name, slug, status, created_at)
     VALUES (?, ?, ?, ?, 'active', ?)`,
    id,
    ownerId,
    `${displayName.trim()} 的空間`,
    slug,
    Date.now(),
  );
  return (await store.get<WorkspaceRow>("SELECT * FROM sys_workspaces WHERE id = ?", id))!;
}

/**
 * v1 Setup：交易內完成「檢查空 DB → 建立 system_admin → 標記完成」，
 * 避免併發請求建立多個管理員。
 *
 * 交易內一律用傳進來的 `tx`，不要用外層的 `store` —— 外層的每個操作都要先
 * 取得序列鎖，而鎖已經被這個交易握著，用 `store` 會直接死鎖。
 */
export async function bootstrapSystemAdmin(
  store: PlatformStore,
  input: { email: string; displayName: string; passwordHash: string },
): Promise<{ user: UserRow; workspace: WorkspaceRow }> {
  return store.transaction(async (tx) => {
    if (await isBootstrapComplete(tx)) throw Errors.setupDisabled();
    const existingAdmin = await tx.get<{ id: string }>(
      "SELECT id FROM sys_users WHERE role = 'system_admin' LIMIT 1",
    );
    if (existingAdmin) throw Errors.setupDisabled();
    const user = await createUser(tx, { ...input, role: "system_admin" });
    const workspace = await createWorkspace(tx, user.id, input.displayName);
    await markBootstrapComplete(tx);
    return { user, workspace };
  });
}

/**
 * 系統工作區：擁有者是唯一 `system_admin` 的那一個工作區。
 *
 * 平台不是一層實體、也沒有自己的工作區 —— 平台就是**第一個工作區的機器人**
 * （平台規劃書 §2）。所以「系統綁定」＝「這個工作區的綁定」，不需要額外的
 * 旗標欄位：1:1 由 `sys_workspaces.owner_id` 保證（`bootstrapSystemAdmin()`
 * 在同一個交易裡建 user + workspace）。
 *
 * 尚未 setup（或 `sys_users` 裡沒有 `system_admin`）時回 `null`，呼叫端一律
 * 當成「沒有系統工作區」處理 —— 不要丟錯，開機的路徑會先跑到這裡。
 */
export function getSystemWorkspace(store: PlatformStore): Promise<WorkspaceRow | null> {
  return store.get<WorkspaceRow>(
    `SELECT w.* FROM sys_workspaces w
       JOIN sys_users u ON u.id = w.owner_id
      WHERE u.role = 'system_admin'
      ORDER BY w.created_at
      LIMIT 1`,
  );
}

/** 這個工作區是不是系統工作區（＝平台本身）。`null` 一律 false。 */
export async function isSystemWorkspace(
  store: PlatformStore,
  workspaceId: string | null,
): Promise<boolean> {
  if (!workspaceId) return false;
  const row = await store.get<{ id: string }>(
    `SELECT w.id FROM sys_workspaces w
       JOIN sys_users u ON u.id = w.owner_id
      WHERE w.id = ? AND u.role = 'system_admin'`,
    workspaceId,
  );
  return Boolean(row);
}

export function findUserByEmail(store: PlatformStore, email: string): Promise<UserRow | null> {
  return store.get<UserRow>("SELECT * FROM sys_users WHERE email = ?", email.trim().toLowerCase());
}

export async function createSession(
  store: PlatformStore,
  userId: string,
  meta: { ip?: string | null; userAgent?: string | null },
  ttlMs: number = SESSION_TTL_MS,
): Promise<{ token: string; expiresAt: number }> {
  const token = randomToken(32);
  const id = newId("ses");
  const expiresAt = Date.now() + ttlMs;
  await store.run(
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
  await store.run("UPDATE sys_users SET last_login_at = ? WHERE id = ?", Date.now(), userId);
  return { token, expiresAt };
}

export async function deleteSession(store: PlatformStore, token: string): Promise<void> {
  await store.run("DELETE FROM sys_sessions WHERE token_hash = ?", hashToken(token));
}

export async function getSessionUser(
  store: PlatformStore,
  token: string,
): Promise<SessionUser | null> {
  const row = await store.get<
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

export async function purgeExpiredSessions(store: PlatformStore): Promise<void> {
  await store.run("DELETE FROM sys_sessions WHERE expires_at <= ?", Date.now());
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

export async function createApiKey(
  store: PlatformStore,
  workspaceId: string,
  createdBy: string,
  input: { name: string; scopes: string[]; expiresAt?: number | null },
  pepper: Buffer,
): Promise<{ row: ApiKeyRow; plain: string }> {
  const key = generateApiKey();
  const keyHash = hmacApiKey(key.plain, pepper);
  await store.run(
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
    row: (await store.get<ApiKeyRow>("SELECT * FROM sys_api_keys WHERE id = ?", key.id))!,
    plain: key.plain,
  };
}

export async function authenticateApiKey(
  store: PlatformStore,
  plain: string,
  pepper: Buffer,
): Promise<{ key: ApiKeyRow; workspace: WorkspaceRow } | null> {
  if (!plain.startsWith("sk_live_")) return null;
  const prefix = plain.slice(0, 22);
  const key = await store.get<ApiKeyRow>("SELECT * FROM sys_api_keys WHERE prefix = ?", prefix);
  if (!key || key.revoked_at) return null;
  const expected = hmacApiKey(plain, pepper);
  if (!safeEqualHex(expected, key.key_hash)) return null;
  if (key.expires_at && key.expires_at <= Date.now()) return null;
  const workspace = await store.get<WorkspaceRow>(
    "SELECT * FROM sys_workspaces WHERE id = ? AND status = 'active'",
    key.workspace_id,
  );
  if (!workspace) return null;
  await store.run("UPDATE sys_api_keys SET last_used_at = ? WHERE id = ?", Date.now(), key.id);
  return { key, workspace };
}

export async function revokeApiKey(
  store: PlatformStore,
  workspaceId: string,
  id: string,
): Promise<boolean> {
  const existing = await store.get<{ id: string }>(
    "SELECT id FROM sys_api_keys WHERE id = ? AND workspace_id = ? AND revoked_at IS NULL",
    id,
    workspaceId,
  );
  if (!existing) return false;
  await store.run("UPDATE sys_api_keys SET revoked_at = ? WHERE id = ?", Date.now(), existing.id);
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

export function listApiKeys(store: PlatformStore, workspaceId: string): Promise<ApiKeyView[]> {
  return store.all<ApiKeyView>(
    `SELECT id, name, prefix, scopes, created_at, last_used_at, expires_at, revoked_at
       FROM sys_api_keys WHERE workspace_id = ? ORDER BY created_at DESC`,
    workspaceId,
  );
}
