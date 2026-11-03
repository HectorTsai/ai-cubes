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
  agentUnavailable: () => new AppError("agent.unavailable", 502, "Agent 暫時無法使用"),
  internal: (message = "系統錯誤") => new AppError("system.internal", 500, message),
};
