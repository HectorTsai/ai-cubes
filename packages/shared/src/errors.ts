export class AppError extends Error {
  constructor(
    public readonly code: string,
    public readonly status: number,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = "AppError";
  }
}

export const Errors = {
  unauthorized: (message = "請先登入") => new AppError("auth.unauthorized", 401, message),
  forbidden: (message = "沒有權限") => new AppError("auth.forbidden", 403, message),
  notFound: (message = "資源不存在") => new AppError("resource.not_found", 404, message),
  conflict: (message = "資源衝突") => new AppError("resource.conflict", 409, message),
  badRequest: (message = "請求格式錯誤", details?: unknown) =>
    new AppError("request.bad_request", 400, message, details),
  invalidKey: () => new AppError("auth.invalid_key", 401, "API Key 無效或已撤銷"),
  quota: (message = "已超過配額") => new AppError("quota.exceeded", 429, message),
  policy: (message = "請求未通過稽核", reasons?: string[]) =>
    new AppError("policy.denied", 403, message, reasons),
  agentUnavailable: (message = "Agent 暫時無法使用") =>
    new AppError("agent.unavailable", 502, message),
  platformNotReady: (message = "平台尚未完成初始化，請聯絡系統管理員綁定核心插槽") =>
    new AppError("platform.not_ready", 503, message),
  aiSecretMissing: () =>
    new AppError("ai.secret_missing", 503, "人工智慧插槽尚未設定 API Key，請聯絡平台管理員"),
  bindingInvalidConfig: (message = "Cube 設定必須是合法 JSON 物件") =>
    new AppError("binding.invalid_config", 400, message),
  cubeUnavailable: (detail = "Cube 不可用") =>
    new AppError("cube.unavailable", 503, detail),
  installationUnverified: (slot: string) =>
    new AppError("cube.unverified", 409, `插槽 ${slot} 的 Cube 尚未通過契約驗證`),
  cubeContractMismatch: (message = "Cube 契約與實作不匹配", details?: unknown) =>
    new AppError("cube.contract_mismatch", 400, message, details),
  cubeInvalidIcon: (message = "Cube 圖示格式不正確", details?: unknown) =>
    new AppError("cube.invalid_icon", 400, message, details),
  skillUnavailable: (slug: string) =>
    new AppError("skill.unavailable", 404, `Skill 不可用：${slug}`),
  assistantRejected: (message: string, reason?: string) =>
    new AppError("assistant.rejected", 400, message, reason ? { reason } : undefined),
  assistantNotFound: (slug: string) =>
    new AppError("assistant.not_found", 404, `Assistant 不存在或已停用：${slug}`),
  /**
   * 這個頁面（含它的上層路徑與 `/`）都沒有對應的助手。
   *
   * 2026-11-22 之後平台不再「自己挑一個能用的」：預設助手就是頁面對應的 `/`，
   * 沒設就沒有 —— 所以這裡要講清楚是設定缺了什麼，不是模型壞了。
   */
  assistantUnresolved: (page: string) =>
    new AppError(
      "assistant.unresolved",
      409,
      `這個頁面沒有對應的助手，而且預設助手（頁面對應 /）也沒有設定：${page}`,
    ),
  storageQuotaExceeded: (message = "Cube 儲存空間已滿，請先清理未使用的版本") =>
    new AppError("storage.quota_exceeded", 413, message),
  /** 官方市集是最後一個可用的市集來源：不能刪掉／下架到一個 published 都不剩。 */
  marketplaceProtected: (message = "官方市集是最後一個市集來源，不能刪除或下架") =>
    new AppError("marketplace.protected", 409, message),
  /** 這個 Skill / Assistant 已在本機分叉：市集不再覆寫，只能從它自己的頁面還原。 */
  resourceForked: (name: string) =>
    new AppError(
      "resource.forked",
      409,
      `「${name}」已在本機分叉，市集不會覆蓋它；要回到官方版請到它自己的頁面按「還原市集版」`,
    ),
  /** 要求安裝的版本不在市集裡（舊市集只保留目前版本）。 */
  marketplaceVersionUnavailable: (id: string, version: string) =>
    new AppError(
      "marketplace.version_unavailable",
      409,
      `市集沒有 ${id} 的 v${version}（這個市集可能不保留舊版），只能安裝目前版本`,
    ),
  storageVersionInUse: (ref: string) =>
    new AppError("storage.version_in_use", 409, `${ref} 正被綁定使用，請先解除綁定`),
  dbConnectionFailed: (message = "資料庫連線失敗") =>
    new AppError("db.connection_failed", 502, message),
  setupDisabled: () => new AppError("setup.disabled", 409, "系統已完成初始化"),
  internal: (message = "系統錯誤") => new AppError("system.internal", 500, message),
};
