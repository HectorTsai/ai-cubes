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
  badRequest: (message = "請求格式錯誤", details?: unknown) =>
    new AppError("request.bad_request", 400, message, details),
  invalidKey: () => new AppError("auth.invalid_key", 401, "API Key 無效或已撤銷"),
  quota: (message = "已超過配額") => new AppError("quota.exceeded", 429, message),
  policy: (message = "請求未通過稽核", reasons?: string[]) =>
    new AppError("policy.denied", 403, message, reasons),
  agentUnavailable: (message = "Agent 暫時無法使用") =>
    new AppError("agent.unavailable", 502, message),
  platformNotReady: (message = "平台尚未完成初始化，請聯絡系統管理員綁定七個核心插槽") =>
    new AppError("platform.not_ready", 503, message),
  aiSecretMissing: () =>
    new AppError("ai.secret_missing", 503, "AI Cube 尚未設定 API Key，請聯絡平台管理員"),
  bindingInvalidConfig: (message = "Cube 設定必須是合法 JSON 物件") =>
    new AppError("binding.invalid_config", 400, message),
  cubeUnavailable: (detail = "Cube 不可用") =>
    new AppError("cube.unavailable", 503, detail),
  installationUnverified: (slot: string) =>
    new AppError("cube.unverified", 409, `插槽 ${slot} 的 Cube 尚未通過契約驗證`),
  cubeContractMismatch: (message = "Cube 契約與實作不匹配", details?: unknown) =>
    new AppError("cube.contract_mismatch", 400, message, details),
  skillUnavailable: (slug: string) =>
    new AppError("skill.unavailable", 404, `Skill 不可用：${slug}`),
  assistantRejected: (message: string, reason?: string) =>
    new AppError("assistant.rejected", 400, message, reason ? { reason } : undefined),
  assistantNotFound: (slug: string) =>
    new AppError("assistant.not_found", 404, `Assistant 不存在或已停用：${slug}`),
  storageQuotaExceeded: (message = "Cube 儲存空間已滿，請先清理未使用的版本") =>
    new AppError("storage.quota_exceeded", 413, message),
  storageVersionInUse: (ref: string) =>
    new AppError("storage.version_in_use", 409, `${ref} 正被綁定使用，請先解除綁定`),
  dbConnectionFailed: (message = "資料庫連線失敗") =>
    new AppError("db.connection_failed", 502, message),
  setupDisabled: () => new AppError("setup.disabled", 409, "系統已完成初始化"),
  internal: (message = "系統錯誤") => new AppError("system.internal", 500, message),
};
