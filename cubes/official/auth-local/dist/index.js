/**
 * Official platform auth cube descriptor.
 * Platform accounts are mandated to live in System SQLite; the kernel performs
 * password/session operations and this cube only describes the auth policy.
 */
export default {
  async create(ctx) {
    return {
      async describe() {
        return {
          mode: ctx.config.mode || "password",
          accountStorage: "system-sqlite",
          sessionTtlHours: ctx.config.sessionTtlHours || 168,
        };
      },
    };
  },
};
