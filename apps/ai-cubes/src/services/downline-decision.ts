/**
 * 把「申請結論」推給對方（上線 → 下線，規格 §4〈申請制〉）。
 *
 * ## 為什麼要用推的，不是只靠對方來查
 *
 * 對方已經有一個每分鐘的查詢（`services/upline-application.ts` 那一側），
 * 推只是讓「管理員按下同意」到「對方出現市集」之間**不必等一分鐘**。
 * 所以這裡的失敗**不算錯誤**：推不到（對方在 NAT 後面、關機、網址是
 * `localhost`）就是對方自己來查，結果完全一樣。
 *
 * ## 為什麼可以 POST 到一個對方自報的網址
 *
 * 那個網址是對方申請時自己填的，而且在管理員按下同意**之前**不會有任何請求
 * 打出去。所以這一條不會變成「任何人都能讓這台去敲內網」的通道：要能觸發，
 * 得先有一筆管理員願意同意的申請。
 *
 * 送出去的東西只有一張**簽章過**的 JWT（內容是狀態＋用對方公鑰加密的憑據）：
 * 被中間人看到也改不了、也讀不出憑據。
 */
export interface PushResult {
  ok: boolean;
  /** 給畫面看的一句話（成功或失敗的原因）。 */
  detail: string;
}

/** 推一張結論 JWT 到對方的收件端點。**永不 throw**：推不到是常態，不是例外。 */
export async function pushDownlineDecision(source: string, token: string): Promise<PushResult> {
  const base = source.trim().replace(/\/+$/, "");
  if (!base) return { ok: false, detail: "對方沒有填網址，等它自己來查" };
  let url: URL;
  try {
    url = new URL(`${base}/api/upline/decision`);
  } catch {
    return { ok: false, detail: "對方填的網址不是合法 URL，等它自己來查" };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return { ok: false, detail: "對方的網址不是 http(s)，等它自己來查" };
  }
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token }),
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) return { ok: false, detail: `對方回 HTTP ${res.status}，它會自己來查` };
    return { ok: true, detail: "已通知對方" };
  } catch (error) {
    return { ok: false, detail: `連不上對方（${(error as Error).message}），它會自己來查` };
  }
}
