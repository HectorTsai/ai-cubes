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
  /**
   * 存取權杖（`POST /v1/token` 換到的那張）不對：簽章、`aud`、或已過期。
   *
   * 跟 `auth.invalid_key` 分開：呼叫端換票成功後通常只帶著票，看到
   * `invalid_token` 就該重新換一張，而不是以為自己的 API Key 壞了。
   */
  invalidToken: () =>
    new AppError("auth.invalid_token", 401, "存取權杖無效或已過期，請重新用 API Key 換一張"),
  /**
   * 短期權杖呼叫插槽（＝資料門）。
   *
   * 權杖是發給瀏覽器／手機的短期憑證；插槽是資料入口，只認留在後端的根金鑰。
   * 讓票也能碰資料，那張票就等於一份會外流的全資料授權 —— 所以插槽只認根金鑰。
   */
  tokenCannotInvokeSlots: () =>
    new AppError(
      "auth.token_scope",
      403,
      "短期權杖不能呼叫插槽（資料門只認機器人 API Key）；請在後端用根金鑰呼叫",
    ),
  /**
   * 拿短期權杖去換新的權杖。
   *
   * 擋下來是因為「換票」是根金鑰才有的權力：不擋的話一張 15 分鐘的票可以無限
   * 續命，短期就失去意義。
   */
  tokenExchangeForbidden: () =>
    new AppError(
      "auth.token_exchange_forbidden",
      403,
      "短期權杖不能用來換新權杖，請用機器人 API Key",
    ),
  quota: (message = "已超過配額") => new AppError("quota.exceeded", 429, message),
  /**
   * 裝置配對（v8.62）：窗口沒開就送申請。
   *
   * 窗口是擁有者在 `/admin/keys` 按「開始配對」才開的 10 分鐘 —— 公開註冊的
   * 唯一防護就是它。沒開＝不收件，而不是「收了但沒人理」。
   */
  pairingClosed: () =>
    new AppError(
      "pairing.closed",
      403,
      "配對窗口沒開：請先在平台的「API Key」頁按「開始配對」，再讓 App 送出申請",
    ),
  /**
   * 已經有核准的裝置了：要換一台，必須先在平台上解除配對。
   *
   * 訊息**不帶裝置名稱**：這個端點不需要登入，而「跟哪一台配對」是擁有者
   * 才該看到的資訊（頁面上有）。判斷順序也放在窗口之前 —— 已經配對時，
   * 「窗口沒開」不是 caller 要知道的事。
   */
  pairingAlreadyPaired: () =>
    new AppError(
      "pairing.already_paired",
      409,
      "這台機器人已經有配對的裝置；要換一台請先在「API Key」頁解除配對",
    ),
  /** 待核准清單滿了（公開註冊，總要有上限）。 */
  pairingTooMany: (limit: number) =>
    new AppError(
      "pairing.too_many",
      429,
      `待核准的裝置已經有 ${limit} 筆；請先到「API Key」頁處理（核准或拒絕）`,
    ),
  pairingNotFound: () => new AppError("pairing.not_found", 404, "找不到這筆配對申請"),
  /**
   * 簽章發過了（v8.63）。
   *
   * 配對成功的簽章**只發一次**：它是一張沒有期限的票，如果可以隨時用 api key
   * 再要一張，「洩漏的 api key 什麼都打不開」就不成立了。弄丟了就是解除配對、
   * 重新配對一次 —— 那是擁有者按一個按鈕的事，不是後門。
   */
  deviceTokenIssued: () =>
    new AppError(
      "pairing.token_issued",
      409,
      "這台裝置的簽章已經發過了（只發一次）：弄丟了請到「API Key」頁解除配對，再重新配對",
    ),
  policy: (message = "請求未通過稽核", reasons?: string[]) =>
    new AppError("policy.denied", 403, message, reasons),
  agentUnavailable: (message = "Agent 暫時無法使用") =>
    new AppError("agent.unavailable", 502, message),
  platformNotReady: (message = "平台尚未完成初始化，請聯絡系統管理員綁定核心插槽") =>
    new AppError("platform.not_ready", 503, message),
  bindingInvalidConfig: (message = "Cube 設定必須是合法 JSON 物件") =>
    new AppError("binding.invalid_config", 400, message),
  cubeUnavailable: (detail = "Cube 不可用") =>
    new AppError("cube.unavailable", 503, detail),
  /**
   * 語言插槽不可用：沒裝、沒綁，或綁了但載不起來。
   *
   * 503 是「這台沒有這個能力」，不是請求寫錯。沒綁定時呼叫會失敗 ——
   * 介面語言退回 `zh-Hant`。
   */
  localeUnavailable: (message = "這台沒有可用的語言設定") =>
    new AppError("locale.unavailable", 503, message),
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
  /**
   * 助手屬於另一邊：平台助手不能用在開發入口，開發助手不能用在平台對話。
   *
   * 這是**設計時的隔離**在執行時的最後一道。回 403 而不是 404：助手真的存在，
   * 只是用錯了入口 —— 講成「不存在」會讓人以為被刪掉了。
   */
  assistantPlaceMismatch: (place: "platform" | "dev") =>
    new AppError(
      "assistant.place_mismatch",
      403,
      place === "platform"
        ? "這是平台助手，不能用在 /v1/runs（開發入口）：請改用開發助手。"
        : "這是開發助手，不能用在平台對話：請改用平台助手。",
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
  /**
   * `upline` 插槽綁的 Cube 不提供 `marketplace.registry`（列清單＋給檔案）。
   *
   * 上線是插槽、Cube 決定傳輸方式（規格 §4）；綁錯一顆（例如綁到一顆 db-cube）
   * 平台就沒辦法向它進貨。錯誤要指到「上線插槽」那一頁，不是叫管理員去改程式。
   */
  uplineNotMarketplace: (ref: string) =>
    new AppError(
      "upline.not_marketplace",
      502,
      `上線插槽綁的 ${ref} 沒有提供「列清單＋給檔案」（listCubes／fetchCube），不能當上線；請到「上線插槽」改綁一顆市集 Cube`,
    ),
  /** 上線的 Cube 回應的形狀不符契約（不是陣列、不是位元組）。 */
  uplineBadResponse: (message = "上線回應的格式不對") =>
    new AppError("upline.bad_response", 502, message),
  /**
   * `marketplace` 插槽（**出向**：給下線的貨）綁的 Cube 不提供
   * `marketplace.registry`（列清單＋給檔案）。
   *
   * 與 `uplineNotMarketplace` 是同一個契約的兩端：那一個是「我向誰進貨」，
   * 這一個是「我拿什麼給下線」。訊息要指到各自那一頁。
   */
  marketplaceNotRegistry: (ref: string) =>
    new AppError(
      "marketplace.not_registry",
      502,
      `市集插槽綁的 ${ref} 沒有提供「列清單＋給檔案」（listCubes／fetchCube），不能拿來給下線；請到「市集插槽」改綁一顆市集 Cube`,
    ),
  /** 市集插槽（出向）的 Cube 回應的形狀不符契約。 */
  marketplaceBadResponse: (message = "市集插槽的回應格式不對") =>
    new AppError("marketplace.bad_response", 502, message),
  /**
   * 下載到的位元組與清單上宣稱的 `checksum` 不符：**拒絕安裝**。
   *
   * 出向端點會把每個版本的 sha256 寫進 `index.json`（`routes/marketplace-endpoint.ts`），
   * 進貨端就要拿它對一次。TLS 只保證「連到的那台是誰」，不保證「那台的檔案沒被
   * 換過」；而上線最常見的長相是**內網 nginx 掛的一份靜態目錄**（`http://`），
   * 那種目錄誰有寫入權就是誰說了算。
   */
  marketplaceChecksumMismatch: (ref: string, expected: string, actual: string) =>
    new AppError(
      "marketplace.checksum_mismatch",
      502,
      `市集給的 ${ref} 與清單上的 checksum 不符（清單 ${expected}、實際 ${actual}）：內容可能被換過或下載不完整，已拒絕安裝`,
    ),
  /**
   * 對下線的門沒開：`downstream` 插槽沒有綁定（規格 §4〈下線的門〉）。
   *
   * 「誰能進來」（`downstream`）與「進來看到什麼」（`marketplace`）是兩個插槽。
   * 沒綁門就是**不開放收下線** —— 不是沒貨，所以訊息要講清楚是哪一邊缺。
   */
  downstreamClosed: (message = "這台沒有開放收下線（`downstream` 插槽沒綁定）") =>
    new AppError("downstream.closed", 403, message),
  /** 下線帶來的憑據不被接受：沒有、格式不對、已撤銷、或門不放行。 */
  downstreamDenied: (message = "下線憑據無效，或這台上線不同意你連進來") =>
    new AppError("downstream.denied", 401, message),
  /** `downstream` 插槽綁的 Cube 沒有提供 `authorize(peer)`。 */
  downstreamNotAccess: (ref: string) =>
    new AppError(
      "downstream.not_access",
      502,
      `下線插槽綁的 ${ref} 沒有提供「檢查下線憑據」（authorize），不能當門；請到「下線插槽」改綁一顆下線 Cube`,
    ),
  /**
   * 上線不提供代執行（`upline.execution`）。
   *
   * 這台沒有 `ai`／`agent`，整場執行要交給上線跑；而上線綁的那顆 Cube 沒有
   * `relayRun()`，或那台上線根本沒有 `/api/upline/run`。訊息要講清楚「短缺的是
   * 哪一邊」——是本機沒綁，還是上線那一版太舊。
   */
  uplineNoExecution: (message = "這台上線沒有提供代執行（upline.execution）") =>
    new AppError("upline.no_execution", 502, message),
  /** 下線的 Cube 回應的形狀不符契約（不是授權結果）。 */
  downstreamBadResponse: (message = "下線插槽的回應格式不對") =>
    new AppError("downstream.bad_response", 502, message),
  /** 有門，但沒有貨可以給（`marketplace` 插槽沒綁）。 */
  downstreamNoMarketplace: (
    message = "這台有開放收下線，但沒有綁市集插槽：沒有貨可以分享",
  ) => new AppError("downstream.no_marketplace", 403, message),
  dbConnectionFailed: (message = "資料庫連線失敗") =>
    new AppError("db.connection_failed", 502, message),
  setupDisabled: () => new AppError("setup.disabled", 409, "系統已完成初始化"),
  internal: (message = "系統錯誤") => new AppError("system.internal", 500, message),
};
