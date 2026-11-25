import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { cubeDirFor } from "@aicubes/cube-loader";
import {
  createSession,
  getWorkspaceByOwner,
  createUser,
  createWorkspace,
  findUserByEmail,
  getInstallation,
  getBinding,
  type InstallationView,
  type UserRow,
} from "@aicubes/kernel";
import { Errors } from "@aicubes/shared";
import type { Role } from "@aicubes/shared";
import type { WorkspaceRow } from "@aicubes/kernel";
import type { Deps } from "../config";

/** 帳號資料固定存 System SQLite；host 透過 ctx bridge 暴露給 auth cube。 */
export interface AuthAccountView {
  id: string;
  email: string;
  displayName: string;
  role: Role;
  status: "active" | "suspended";
  credential: string;
}

export interface AuthSessionResult {
  token: string;
  expiresAt: number;
}

export interface AuthUserResult {
  id: string;
  email: string;
  displayName: string;
  role: Role;
  status: "active" | "suspended";
}

/** auth.provider v1.0：platform-auth-cube 必須實作的介面。 */
export interface AuthProviderCube {
  describe?(): Promise<Record<string, unknown>>;
  verify(input: { email: string; password: string }): Promise<{
    ok: boolean;
    user?: AuthUserResult;
    reason?: string;
  }>;
  login(input: {
    email: string;
    password: string;
    ip?: string | null;
    userAgent?: string | null;
  }): Promise<{
    ok: boolean;
    user?: AuthUserResult;
    token?: string;
    expiresAt?: number;
    reason?: string;
  }>;
  register(input: {
    email: string;
    displayName: string;
    password: string;
    role: Role;
  }): Promise<{ ok: boolean; user?: AuthUserResult; reason?: string }>;
  issueToken(input: {
    userId: string;
    ip?: string | null;
    userAgent?: string | null;
  }): Promise<AuthSessionResult>;
}

interface AuthCubeCtx {
  id: string;
  config: Record<string, unknown>;
  log: (...args: unknown[]) => void;
  accounts: {
    findByEmail(email: string): Promise<AuthAccountView | null>;
    create(input: {
      email: string;
      displayName: string;
      credential: string;
      role: Role;
    }): Promise<AuthAccountView>;
  };
  sessions: {
    issue(
      userId: string,
      meta: { ip?: string | null; userAgent?: string | null; ttlMs?: number },
    ): Promise<AuthSessionResult>;
  };
}

const cache = new Map<string, AuthProviderCube>();

function toAccountView(row: UserRow): AuthAccountView {
  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    role: row.role,
    status: row.status,
    credential: row.password_hash,
  };
}

/**
 * 登入後 session 記的「當前工作區」。
 *
 * 平台只有一個登入，帳號都在**系統工作區**的 `users` 裡；開發者的授權單位是
 * 他自己那一個工作區（`workspaces.owner_email`），系統管理員就是系統工作區本身。
 * 找不到自己的（例如剛建帳號、工作區還沒建）先落到系統工作區，至少進得去總覽。
 */
async function loginWorkspaceId(deps: Deps, email: string): Promise<string> {
  const own = await getWorkspaceByOwner(deps.system, email);
  if (own) return own.id;
  const system = await deps.workspaces.systemWorkspace();
  if (!system) throw Errors.setupDisabled();
  return system.id;
}

function buildCtx(deps: Deps, installation: InstallationView): AuthCubeCtx {
  return {
    id: installation.version.cubeId,
    config: { ...(installation.version.manifest.defaultConfig ?? {}), ...installation.config },
    log: (...args: unknown[]) => console.log("[auth]", ...args),
    accounts: {
      async findByEmail(email: string) {
        const row = await findUserByEmail(deps.store, email);
        return row ? toAccountView(row) : null;
      },
      async create(input) {
        const row = await createUser(deps.store, {
          email: input.email,
          displayName: input.displayName,
          passwordHash: input.credential,
          role: input.role,
        });
        return toAccountView(row);
      },
    },
    sessions: {
      async issue(userId, meta) {
        // 帳號在系統工作區的庫、session 在系統庫；`workspace_id` 是「當前工作區」。
        const row = await deps.store.get<{ email: string }>(
          "SELECT email FROM users WHERE id = ?",
          userId,
        );
        const workspaceId = await loginWorkspaceId(deps, row?.email ?? "");
        return createSession(
          deps.system,
          { userId, workspaceId },
          { ip: meta.ip ?? null, userAgent: meta.userAgent ?? null },
          meta.ttlMs,
        );
      },
    },
  };
}

function isAuthProvider(cube: unknown): cube is AuthProviderCube {
  if (!cube || typeof cube !== "object") return false;
  const candidate = cube as Record<string, unknown>;
  return (
    typeof candidate.verify === "function" &&
    typeof candidate.login === "function" &&
    typeof candidate.register === "function" &&
    typeof candidate.issueToken === "function"
  );
}

/** 載入系統工作區的 `auth` 綁定；未綁定或非法時回傳 null。 */
export async function loadAuthCube(deps: Deps): Promise<AuthProviderCube | null> {
  const binding = await getBinding(deps.store, "auth");
  if (!binding?.installation_id) return null;
  const installation = await getInstallation(deps.store, binding.installation_id);
  if (!installation || installation.status !== "active") return null;

  const key = `${installation.id}@${installation.version.version}`;
  const cached = cache.get(key);
  if (cached) return cached;

  const entry = installation.version.manifest.entry;
  if (!entry) return null;
  const dir = cubeDirFor(deps.config.paths, installation.version.cubeId, installation.version.version);
  const entryPath = join(dir, entry);
  if (!existsSync(entryPath)) return null;

  const mod = await import(pathToFileURL(entryPath).href);
  const factory = mod.default ?? mod;
  if (typeof factory.create !== "function") return null;
  const cube = await factory.create(buildCtx(deps, installation));
  if (!isAuthProvider(cube)) return null;
  cache.set(key, cube);
  return cube;
}

async function requireAuthCube(deps: Deps): Promise<AuthProviderCube> {
  const cube = await loadAuthCube(deps);
  if (!cube) throw Errors.internal("platform auth cube 不可用");
  return cube;
}

function assertUser(user: unknown): AuthUserResult {
  const candidate = user as AuthUserResult | undefined;
  if (!candidate || typeof candidate.id !== "string" || typeof candidate.email !== "string") {
    throw Errors.internal("auth cube 回傳了無效的使用者資料");
  }
  return candidate;
}

function assertSession(session: { token?: unknown; expiresAt?: unknown }): AuthSessionResult {
  if (typeof session.token !== "string" || !session.token || typeof session.expiresAt !== "number") {
    throw Errors.internal("auth cube 回傳了無效的憑證");
  }
  return { token: session.token, expiresAt: session.expiresAt };
}

/** verify + issueToken：登入成功即簽發平台憑證。 */
export async function authLogin(
  deps: Deps,
  input: { email: string; password: string; ip?: string | null; userAgent?: string | null },
): Promise<{ user: AuthUserResult; session: AuthSessionResult }> {
  const cube = await requireAuthCube(deps);
  const result = await cube.login(input);
  if (!result.ok || !result.user) throw Errors.unauthorized("Email 或密碼不正確");
  const user = assertUser(result.user);
  const session = assertSession({ token: result.token, expiresAt: result.expiresAt });
  return { user, session };
}

export interface PlatformLoginResult {
  user: AuthUserResult;
  session: AuthSessionResult;
  /** `cube`：由 auth 插槽驗證；`local`：auth 尚未綁定，用 setup 建立的本機憑證。 */
  mode: "cube" | "local";
}

/**
 * 平台登入：優先交給 `auth` 插槽（＝系統工作區那個機器人的 auth-cube 會員）。
 *
 * `loadAuthCube()` 回 `null` 代表「auth 插槽還沒有可用的實作」——可能是尚未
 * 綁定，也可能綁了但版本檔案不存在。這時**只**接受 `system_admin` 的本機
 * 憑證（`users.password_hash`，setup 以 argon2id 寫入，格式與 official
 * auth-local cube 相同）：
 *
 * - 不鎖死：換瀏覽器、清 cookie、auth cube 壞掉都還能進去修。
 * - 不開洞：要正確的密碼；且只認 `system_admin`，開發者一律走 auth cube
 *   （他們在本機沒有任何可用憑證）。
 *
 * 這不是第二套會員系統：帳號還是 `users` 那幾列，只是「誰來驗密碼」在
 * auth 插槽就緒前後不同。
 */
export async function platformLogin(
  deps: Deps,
  input: { email: string; password: string; ip?: string | null; userAgent?: string | null },
): Promise<PlatformLoginResult> {
  const cube = await loadAuthCube(deps);
  if (cube) {
    const { user, session } = await authLogin(deps, input);
    return { user, session, mode: "cube" };
  }

  const row = await findUserByEmail(deps.store, input.email);
  if (!row || row.role !== "system_admin" || row.status !== "active") {
    throw Errors.unauthorized("Email 或密碼不正確");
  }
  if (!(await verifyLocalPassword(input.password, row.password_hash))) {
    throw Errors.unauthorized("Email 或密碼不正確");
  }
  const session = await createSession(
    deps.system,
    { userId: row.id, workspaceId: await loginWorkspaceId(deps, row.email) },
    { ip: input.ip ?? null, userAgent: input.userAgent ?? null },
  );
  return {
    user: {
      id: row.id,
      email: row.email,
      displayName: row.display_name,
      role: row.role,
      status: row.status,
    },
    session,
    mode: "local",
  };
}

/** 壞掉或空的雜湊一律當「不正確」，不要讓登入路徑 500。 */
async function verifyLocalPassword(password: string, hash: string): Promise<boolean> {
  if (!hash) return false;
  try {
    return await Bun.password.verify(password, hash);
  } catch {
    return false;
  }
}

/** 僅建立帳號（憑證雜湊由 cube 決定），不簽發憑證。 */
export async function authRegister(
  deps: Deps,
  input: { email: string; displayName: string; password: string; role: Role },
): Promise<AuthUserResult> {
  const cube = await requireAuthCube(deps);
  const result = await cube.register(input);
  if (!result.ok || !result.user) throw Errors.badRequest("註冊失敗");
  return assertUser(result.user);
}

/** 對既有帳號簽發平台憑證。 */
export async function authIssueToken(
  deps: Deps,
  input: { userId: string; ip?: string | null; userAgent?: string | null },
): Promise<AuthSessionResult> {
  const cube = await requireAuthCube(deps);
  return assertSession(await cube.issueToken(input));
}

/** 開發者註冊：只寫目錄那一列（系統庫）；他自己的資料庫等他綁。 */
export async function registerWorkspace(
  deps: Deps,
  input: { email: string; displayName: string },
): Promise<WorkspaceRow> {
  return createWorkspace(deps.system, { ownerEmail: input.email, displayName: input.displayName });
}
