import type { PlatformStore } from "./platform-store";
import { hashToken, hmacApiKey, safeEqualHex } from "./crypto";
import { Errors, newId, randomToken } from "@aicubes/shared";
import type { Role, SessionUser } from "@aicubes/shared";

/**
 * 帳號與登入。
 *
 * 單節點之後只有一個庫，`users`、`sessions`、`api_keys` 都在裡面，沒有跨庫查詢、
 * 也不需要 resolver —— 一張 `SELECT` 就是「這張票是誰」的全部答案。
 */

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

// ── 擁有者 ──────────────────────────────────────────────────────────────────

export async function createUser(
  store: PlatformStore,
  input: { email: string; displayName: string; passwordHash: string; role: Role },
): Promise<UserRow> {
  const email = input.email.trim().toLowerCase();
  const existing = await store.get<UserRow>("SELECT * FROM users WHERE email = ?", email);
  if (existing) throw Errors.badRequest("此 Email 已註冊");
  const id = newId("usr");
  await store.run(
    `INSERT INTO users (id, email, display_name, password_hash, role, status, created_at)
     VALUES (?, ?, ?, ?, ?, 'active', ?)`,
    id,
    email,
    input.displayName.trim(),
    input.passwordHash,
    input.role,
    Date.now(),
  );
  return (await store.get<UserRow>("SELECT * FROM users WHERE id = ?", id))!;
}

export function findUserByEmail(store: PlatformStore, email: string): Promise<UserRow | null> {
  return store.get<UserRow>("SELECT * FROM users WHERE email = ?", email.trim().toLowerCase());
}

export async function markUserLogin(store: PlatformStore, userId: string): Promise<void> {
  await store.run("UPDATE users SET last_login_at = ? WHERE id = ?", Date.now(), userId);
}

// ── 登入狀態 ────────────────────────────────────────────────────────────────

export async function createSession(
  store: PlatformStore,
  input: { userId: string },
  meta: { ip?: string | null; userAgent?: string | null },
  ttlMs: number = SESSION_TTL_MS,
): Promise<{ token: string; expiresAt: number }> {
  const token = randomToken(32);
  const id = newId("ses");
  const expiresAt = Date.now() + ttlMs;
  await store.run(
    `INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at, ip, user_agent)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    id,
    input.userId,
    hashToken(token),
    expiresAt,
    Date.now(),
    meta.ip ?? null,
    meta.userAgent ?? null,
  );
  return { token, expiresAt };
}

export async function deleteSession(store: PlatformStore, token: string): Promise<void> {
  await store.run("DELETE FROM sessions WHERE token_hash = ?", hashToken(token));
}

export async function purgeExpiredSessions(store: PlatformStore): Promise<void> {
  await store.run("DELETE FROM sessions WHERE expires_at <= ?", Date.now());
}

export interface SessionRow {
  user_id: string;
  expires_at: number;
}

export function getSession(store: PlatformStore, token: string): Promise<SessionRow | null> {
  return store.get<SessionRow>(
    "SELECT user_id, expires_at FROM sessions WHERE token_hash = ? AND expires_at > ?",
    hashToken(token),
    Date.now(),
  );
}

/**
 * 現在這張票是誰（§3.2）：`sessions` → `users`，同一個庫、一次查完。
 *
 * 擁有者只有一列（`role = 'owner'`）；停用帳號一樣視為未登入。
 */
export async function getSessionUser(
  store: PlatformStore,
  token: string,
): Promise<SessionUser | null> {
  const session = await getSession(store, token);
  if (!session) return null;
  const user = await store.get<UserRow>("SELECT * FROM users WHERE id = ?", session.user_id);
  if (!user || user.status !== "active") return null;
  return {
    id: user.id,
    email: user.email,
    displayName: user.display_name,
    role: user.role,
    status: user.status,
  };
}

// ── API Key ──────────────────────────────────────────────────────

export interface ApiKeyRow {
  id: string;
  created_by_email: string;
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
  createdByEmail: string,
  input: {
    name: string;
    scopes: string[];
    expiresAt?: number | null;
  },
  pepper: Buffer,
): Promise<{ row: ApiKeyRow; plain: string }> {
  const key = generateApiKey();
  const keyHash = hmacApiKey(key.plain, pepper);
  await store.run(
    `INSERT INTO api_keys
      (id, created_by_email, name, prefix, key_hash, scopes, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    key.id,
    createdByEmail.trim().toLowerCase(),
    input.name,
    key.prefix,
    keyHash,
    input.scopes.join(","),
    Date.now(),
    input.expiresAt ?? null,
  );
  return {
    row: (await store.get<ApiKeyRow>("SELECT * FROM api_keys WHERE id = ?", key.id))!,
    plain: key.plain,
  };
}

/**
 * 驗一支 API Key。**`store` 是那個工作區的庫**，所以查到就是它的。
 *
 * 要把 key 對到工作區（gateway 收到一支裸 key）是呼叫端的事：它得逐一問
 * 每個工作區的庫（見應用層 `authenticateApiKeyAcrossWorkspaces()`）。
 */
export async function authenticateApiKey(
  store: PlatformStore,
  plain: string,
  pepper: Buffer,
): Promise<ApiKeyRow | null> {
  if (!plain.startsWith("sk_live_")) return null;
  const prefix = plain.slice(0, 22);
  const key = await store.get<ApiKeyRow>("SELECT * FROM api_keys WHERE prefix = ?", prefix);
  if (!key || key.revoked_at) return null;
  const expected = hmacApiKey(plain, pepper);
  if (!safeEqualHex(expected, key.key_hash)) return null;
  if (key.expires_at && key.expires_at <= Date.now()) return null;
  await store.run("UPDATE api_keys SET last_used_at = ? WHERE id = ?", Date.now(), key.id);
  return key;
}

export async function revokeApiKey(store: PlatformStore, id: string): Promise<boolean> {
  const existing = await store.get<{ id: string }>(
    "SELECT id FROM api_keys WHERE id = ? AND revoked_at IS NULL",
    id,
  );
  if (!existing) return false;
  await store.run("UPDATE api_keys SET revoked_at = ? WHERE id = ?", Date.now(), existing.id);
  return true;
}

/**
 * 這台機器人的金鑰要開哪些入口（v8.60：不再逐把挑 scopes）。
 *
 * 一把金鑰服務一個 App，而 App 能碰的就是這台機器人的全部公開入口 ——
 * 少勾一個 scope 只會變成「這台機器人有一半壞掉」，不會比較安全。
 */
export const ROBOT_API_KEY_SCOPES = [
  "runs:create",
  "runs:read",
  "models:list",
  "slots:invoke",
] as const;

/** 這台機器人現在那把金鑰（沒有＝`null`）。一台機器人一把，所以不做「列表」語意。 */
export async function getRobotApiKey(store: PlatformStore): Promise<ApiKeyRow | null> {
  return (
    (await store.get<ApiKeyRow>(
      "SELECT * FROM api_keys WHERE revoked_at IS NULL ORDER BY created_at DESC LIMIT 1",
    )) ?? null
  );
}

/**
 * 確保這台機器人有一把金鑰；**沒有才建**。
 *
 * 呼叫端是 Setup 完成（`routes/setup.ts`）與「重新產生」。回傳的 `plain` 只在
 * 這次建立的呼叫裡有值 —— 平台只存 hash，之後再也拿不回來。
 */
export async function ensureRobotApiKey(
  store: PlatformStore,
  createdByEmail: string,
  pepper: Buffer,
): Promise<{ row: ApiKeyRow; plain: string | null }> {
  const existing = await getRobotApiKey(store);
  if (existing) return { row: existing, plain: null };
  const created = await createApiKey(
    store,
    createdByEmail,
    { name: "機器人 API Key", scopes: [...ROBOT_API_KEY_SCOPES] },
    pepper,
  );
  return { row: created.row, plain: created.plain };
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

export function listApiKeys(store: PlatformStore): Promise<ApiKeyView[]> {
  return store.all<ApiKeyView>(
    `SELECT id, name, prefix, scopes, created_at, last_used_at,
            expires_at, revoked_at
       FROM api_keys ORDER BY created_at DESC`,
  );
}
