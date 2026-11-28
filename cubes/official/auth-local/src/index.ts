/**
 * Official local password platform auth cube (auth.provider v1.0).
 *
 * Account data lives in the platform database (the `db` slot's platform
 * binding); the host exposes ctx.accounts / ctx.sessions bridges. This cube owns
 * the credential scheme (argon2id) and session token issuance policy.
 *
 * 單節點之後平台自己的登入走本機 argon2id（`platformLogin()`），不再經過這顆
 * Cube，所以 `ctx.accounts`／`ctx.sessions` 目前**沒有任何呼叫端會給**；這顆
 * Cube 留著是因為插槽定義與契約還在（`auth` 是選配插槽）。拿不到 bridge 時
 * 使用它會丟出明確的錯誤，不會靜默回一個假的成功。
 */
import type { CubeContext, CubeModule } from "@aicubes/cube-sdk";

/** 平台帳號（住在 `users` 表，由平台注入）。 */
export interface AuthAccount {
  id: string;
  email: string;
  displayName: string;
  role: string;
  status: string;
  /** argon2id 雜湊字串。 */
  credential: string;
}

/** 平台交給這顆 Cube 的兩個 bridge（目前沒有任何呼叫端會提供）。 */
interface AuthBridges {
  accounts: {
    findByEmail(email: string): Promise<AuthAccount | null>;
    create(input: {
      email: string;
      displayName: string;
      credential: string;
      role?: string;
    }): Promise<AuthAccount>;
  };
  sessions: {
    issue(
      userId: string,
      input: { ip?: string | null; userAgent?: string | null; ttlMs: number },
    ): Promise<{ token: string; expiresAt: number }>;
  };
}

/** 給外面的登入結果（`auth.provider ^1.0`）。 */
export interface AuthLoginResult {
  ok: boolean;
  user?: { id: string; email: string; displayName: string; role: string; status: string };
  reason?: string;
  token?: string;
  expiresAt?: number;
}

export default {
  async create(ctx: CubeContext) {
    const sessionTtlMs = Number(ctx.config.sessionTtlHours || 168) * 60 * 60 * 1000;
    /**
     * 拿平台注入的 bridge。**不在 `create()` 就檢查**：`describe()` 不需要它，
     * 一顆只是被列出來的 auth cube 不該在建實例時就掛掉；真的要用時才丟錯。
     */
    function bridges(): AuthBridges {
      const value = ctx as unknown as Partial<AuthBridges>;
      if (!value.accounts || !value.sessions) {
        throw new Error(
          "auth-local 需要平台注入 ctx.accounts 與 ctx.sessions（單節點之後沒有呼叫端會提供）",
        );
      }
      return value as AuthBridges;
    }

    async function hashCredential(password: string): Promise<string> {
      return Bun.password.hash(password, {
        algorithm: "argon2id",
        memoryCost: 65536,
        timeCost: 3,
      });
    }

    async function verifyCredential(password: string, credential: string): Promise<boolean> {
      try {
        return await Bun.password.verify(password, credential);
      } catch {
        return false;
      }
    }

    function publicUser(account: AuthAccount) {
      return {
        id: account.id,
        email: account.email,
        displayName: account.displayName,
        role: account.role,
        status: account.status,
      };
    }

    async function verify(input: { email: string; password: string }): Promise<AuthLoginResult> {
      const account = await bridges().accounts.findByEmail(input.email);
      if (!account || account.status !== "active") {
        return { ok: false, reason: "invalid_credentials" };
      }
      const valid = await verifyCredential(input.password, account.credential);
      if (!valid) return { ok: false, reason: "invalid_credentials" };
      return { ok: true, user: publicUser(account) };
    }

    async function issueToken(input: {
      userId: string;
      ip?: string | null;
      userAgent?: string | null;
    }): Promise<{ token: string; expiresAt: number }> {
      return bridges().sessions.issue(input.userId, {
        ip: input.ip ?? null,
        userAgent: input.userAgent ?? null,
        ttlMs: sessionTtlMs,
      });
    }

    return {
      async describe() {
        return {
          mode: ctx.config.mode || "password",
          accountStorage: "platform-db",
          sessionTtlHours: Number(ctx.config.sessionTtlHours || 168),
        };
      },

      verify,

      async login(input: {
        email: string;
        password: string;
        ip?: string | null;
        userAgent?: string | null;
      }): Promise<AuthLoginResult> {
        const result = await verify({ email: input.email, password: input.password });
        if (!result.ok || !result.user) return result;
        const session = await issueToken({
          userId: result.user.id,
          ip: input.ip ?? null,
          userAgent: input.userAgent ?? null,
        });
        return { ok: true, user: result.user, token: session.token, expiresAt: session.expiresAt };
      },

      async register(input: {
        email: string;
        displayName: string;
        password: string;
        role?: string;
      }) {
        const credential = await hashCredential(input.password);
        const account = await bridges().accounts.create({
          email: input.email,
          displayName: input.displayName,
          credential,
          role: input.role,
        });
        return { ok: true, user: publicUser(account) };
      },

      issueToken,
    };
  },
} satisfies CubeModule;
