/**
 * Official local password platform auth cube (auth.provider v1.0).
 * Account data lives in the platform database (the `db` slot's platform
 * binding); the host exposes ctx.accounts / ctx.sessions bridges. This cube owns the credential
 * scheme (argon2id) and session token issuance policy.
 */
export default {
  async create(ctx) {
    const sessionTtlMs = Number(ctx.config.sessionTtlHours || 168) * 60 * 60 * 1000;

    async function hashCredential(password) {
      return Bun.password.hash(password, {
        algorithm: "argon2id",
        memoryCost: 65536,
        timeCost: 3,
      });
    }

    async function verifyCredential(password, credential) {
      try {
        return await Bun.password.verify(password, credential);
      } catch {
        return false;
      }
    }

    function publicUser(account) {
      return {
        id: account.id,
        email: account.email,
        displayName: account.displayName,
        role: account.role,
        status: account.status,
      };
    }

    async function verify({ email, password }) {
      const account = await ctx.accounts.findByEmail(email);
      if (!account || account.status !== "active") {
        return { ok: false, reason: "invalid_credentials" };
      }
      const valid = await verifyCredential(password, account.credential);
      if (!valid) return { ok: false, reason: "invalid_credentials" };
      return { ok: true, user: publicUser(account) };
    }

    async function issueToken({ userId, ip, userAgent }) {
      return ctx.sessions.issue(userId, { ip, userAgent, ttlMs: sessionTtlMs });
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

      async login({ email, password, ip, userAgent }) {
        const result = await verify({ email, password });
        if (!result.ok) return result;
        const session = await issueToken({ userId: result.user.id, ip, userAgent });
        return { ok: true, user: result.user, token: session.token, expiresAt: session.expiresAt };
      },

      async register({ email, displayName, password, role }) {
        const credential = await hashCredential(password);
        const account = await ctx.accounts.create({ email, displayName, credential, role });
        return { ok: true, user: publicUser(account) };
      },

      issueToken,
    };
  },
};
