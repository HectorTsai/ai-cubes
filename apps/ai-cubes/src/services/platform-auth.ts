import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { cubeDirFor } from "@aicubes/cube-loader";
import {
  createSession,
  createUser,
  findUserByEmail,
  getInstallation,
  getPlatformBinding,
  type InstallationView,
  type UserRow,
} from "@aicubes/kernel";
import { Errors } from "@aicubes/shared";
import type { Role } from "@aicubes/shared";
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
      issue(userId, meta) {
        return createSession(
          deps.store,
          userId,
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

/** 載入平台槽位（platform scope）綁定的 auth cube；未綁定或非法時回傳 null。 */
export async function loadAuthCube(deps: Deps): Promise<AuthProviderCube | null> {
  const binding = await getPlatformBinding(deps.store, "auth");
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
