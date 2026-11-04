/**
 * Official SQLite db-cube (MVP shell) — 僅供平台自用。
 * 平台共用資料存於 shared.db；開發者業務資料採 BYO DB，
 * 平台不提供、不託管開發者資料庫。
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
          isolation: "platform-shared",
          note: "僅供平台共用資料；開發者須自備資料庫並選用對應的 db-cube。",
        };
      },
    };
  },
};
