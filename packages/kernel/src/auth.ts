import { randomBytes } from "node:crypto";
import type { PlatformStore } from "./platform-store";
import { hashToken, hmacApiKey, safeEqualHex } from "./crypto";
import { Errors, newId, randomToken, slugify } from "@aicubes/shared";
import type { Role, SessionUser } from "@aicubes/shared";

/**
 * 帳號與登入（規格：`docs/規格草案-工作區資料庫.md` §2.3、§3.2）。
 *
 * 這裡刻意分成兩半，因為它們活在**兩個不同的資料庫**：
 *
 * - **工作區庫**：`users`、`api_keys`（`createUser()`／`createApiKey()` …）。
 *   傳進來的 `store` 就是那個工作區的庫。
 * - **系統庫**：`workspaces`、`sessions`（`createWorkspace()`／`createSession()` …）。
 *   傳進來的 `store` 是 `data/platform.db`。
 *
 * 兩邊**不能互相 JOIN**（不同連線、可能不同機器），所以「這個 session 是誰」
 * 要分兩段問：`getSessionUser()` 收一個 `StoreResolver` 幫它開工作區庫。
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

export interface WorkspaceRow {
  id: string;
  slug: string;
  name: string;
  owner_email: string;
  kind: "platform" | "developer";
  /** 完整連線 JSON（`DbConn` 的序列化，含加密憑據）；NULL＝還沒綁資料庫。 */
  db: string | null;
  schema_version: number;
  status: string;
  created_at: number;
}

// ── 工作區庫 ────────────────────────────────────────────────────────────────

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

// ── 系統庫：工作區目錄 ──────────────────────────────────────────────────────

/**
 * 建立一個工作區的**目錄**那一列（系統庫）。工作區庫本身由呼叫端另外建、
 * 建好之後用 `setWorkspaceDb()` 把連線寫回來 —— 兩件事跨兩個庫，沒有交易。
 */
export async function createWorkspace(
  store: PlatformStore,
  input: { ownerEmail: string; displayName: string; kind?: "platform" | "developer" },
): Promise<WorkspaceRow> {
  const base = slugify(input.displayName) || "workspace";
  let slug = base;
  let attempt = 0;
  while (await store.get<{ id: string }>("SELECT id FROM workspaces WHERE slug = ?", slug)) {
    attempt += 1;
    slug = `${base}-${randomBytes(2).toString("hex")}${attempt > 1 ? attempt : ""}`;
  }
  const id = newId("ws");
  await store.run(
    `INSERT INTO workspaces
       (id, slug, name, owner_email, kind, db, schema_version, status, created_at)
     VALUES (?, ?, ?, ?, ?, NULL, 0, 'active', ?)`,
    id,
    slug,
    `${input.displayName.trim()} 的空間`,
    input.ownerEmail.trim().toLowerCase(),
    input.kind ?? "developer",
    Date.now(),
  );
  return (await getWorkspace(store, id))!;
}

export function getWorkspace(store: PlatformStore, id: string): Promise<WorkspaceRow | null> {
  return store.get<WorkspaceRow>("SELECT * FROM workspaces WHERE id = ?", id);
}

export function getWorkspaceByOwner(
  store: PlatformStore,
  ownerEmail: string,
): Promise<WorkspaceRow | null> {
  return store.get<WorkspaceRow>(
    "SELECT * FROM workspaces WHERE owner_email = ? ORDER BY created_at LIMIT 1",
    ownerEmail.trim().toLowerCase(),
  );
}

export function listWorkspaces(store: PlatformStore): Promise<WorkspaceRow[]> {
  return store.all<WorkspaceRow>("SELECT * FROM workspaces ORDER BY created_at");
}

/**
 * 把工作區綁到一個資料庫。`db` 是**完整連線 JSON**（`DbConn` 序列化，含加密憑據），
 * 不是單純的指標字串 —— 舊版只存指標、密碼靠環境變數，v2 起一併存進來。
 */
export async function setWorkspaceDb(
  store: PlatformStore,
  id: string,
  input: { db: string; schemaVersion: number },
): Promise<void> {
  await store.run(
    "UPDATE workspaces SET db = ?, schema_version = ? WHERE id = ?",
    input.db,
    input.schemaVersion,
    id,
  );
}

/**
 * 系統工作區：`kind = 'platform'` 的那一列，全庫唯一。
 *
 * 沒有 JOIN `users` —— 擁有者那一列在**他自己的工作區庫**裡，跨庫 JOIN 不了。
 * 「誰是系統管理員」因此改成「哪個工作區是 platform」，這也是
 * `docs/規劃書.md` §2 的說法：平台就是第一個工作區。
 */
export function getSystemWorkspace(store: PlatformStore): Promise<WorkspaceRow | null> {
  return store.get<WorkspaceRow>(
    "SELECT * FROM workspaces WHERE kind = 'platform' ORDER BY created_at LIMIT 1",
  );
}

export async function isSystemWorkspace(
  store: PlatformStore,
  workspaceId: string | null,
): Promise<boolean> {
  if (!workspaceId) return false;
  const row = await store.get<{ id: string }>(
    "SELECT id FROM workspaces WHERE id = ? AND kind = 'platform'",
    workspaceId,
  );
  return Boolean(row);
}

// ── 系統庫：登入狀態 ────────────────────────────────────────────────────────

export async function createSession(
  store: PlatformStore,
  input: { userId: string; workspaceId: string },
  meta: { ip?: string | null; userAgent?: string | null },
  ttlMs: number = SESSION_TTL_MS,
): Promise<{ token: string; expiresAt: number }> {
  const token = randomToken(32);
  const id = newId("ses");
  const expiresAt = Date.now() + ttlMs;
  await store.run(
    `INSERT INTO sessions (id, workspace_id, user_id, token_hash, expires_at, created_at, ip, user_agent)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    input.workspaceId,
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
  workspace_id: string;
  user_id: string;
  expires_at: number;
}

export function getSession(store: PlatformStore, token: string): Promise<SessionRow | null> {
  return store.get<SessionRow>(
    "SELECT workspace_id, user_id, expires_at FROM sessions WHERE token_hash = ? AND expires_at > ?",
    hashToken(token),
    Date.now(),
  );
}

/** 換一個工作區：同一個 session 改看另一個工作區（不換票）。 */
export async function setSessionWorkspace(
  store: PlatformStore,
  token: string,
  workspaceId: string,
): Promise<void> {
  await store.run(
    "UPDATE sessions SET workspace_id = ? WHERE token_hash = ?",
    workspaceId,
    hashToken(token),
  );
}

/**
 * 現在這張票是誰（§3.2）：系統庫讀 session → 去**那個工作區的庫**讀 user。
 *
 * `resolver` 由應用層給（它才知道 `db` 怎麼變成一個 store）。使用者
 * 一律是「登入者」，他的帳號永遠在**系統工作區**的 `users` 裡 —— 平台只有一個
 * 登入，開發者的會員是給他自己的 app 用的（§2.4）。
 */
export interface StoreResolver {
  /** 系統工作區的庫（`users` 的那一份）。 */
  auth(): Promise<PlatformStore | null>;
  /** 某一個工作區的庫（依 `db`）。 */
  workspace(workspaceId: string): Promise<PlatformStore | null>;
}

export async function getSessionUser(
  systemStore: PlatformStore,
  resolver: StoreResolver,
  token: string,
): Promise<SessionUser | null> {
  const session = await getSession(systemStore, token);
  if (!session) return null;
  const authStore = await resolver.auth();
  if (!authStore) return null;
  const user = await authStore.get<UserRow>("SELECT * FROM users WHERE id = ?", session.user_id);
  if (!user || user.status !== "active") return null;
  const workspace = await getWorkspace(systemStore, session.workspace_id);
  if (!workspace) return null;
  return {
    id: user.id,
    email: user.email,
    displayName: user.display_name,
    role: user.role,
    status: user.status,
    workspaceId: workspace.id,
    workspaceSlug: workspace.slug,
  };
}

// ── 工作區庫：API Key ──────────────────────────────────────────────────────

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
  input: { name: string; scopes: string[]; expiresAt?: number | null },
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
    `SELECT id, name, prefix, scopes, created_at, last_used_at, expires_at, revoked_at
       FROM api_keys ORDER BY created_at DESC`,
  );
}
