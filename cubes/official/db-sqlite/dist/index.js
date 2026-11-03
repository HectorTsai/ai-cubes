/**
 * Official SQLite db-cube (MVP shell).
 * The kernel provisions workspace and shared SQLite files; this cube exposes
 * a capability descriptor for future runtime data access.
 */
export default {
  async create(ctx) {
    return {
      async ping() {
        return { ok: true, engine: ctx.config.engine || "sqlite" };
      },
      async describe() {
        return {
          engine: "sqlite",
          isolation: "per-workspace-file",
          note: "資料存取由 Host 的 tenant-scoped adapter 提供。",
        };
      },
    };
  },
};
