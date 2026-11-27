/**
 * 上線推「申請結論」進來的收件端點（`POST /api/upline/decision`）。
 *
 * ## 這條路由跟隨 Cube，不是寫死的
 *
 * 只有「上線插槽綁了、而且那顆上線 Cube 宣告了 `marketplace.application`」時
 * 這條路才存在（否則 404）：沒有申請能力就沒有任何人會推結論過來，多開一個
 * 收件口只是多一個要守的表面。判斷讀的是 `currentUpline()`（綁定與 manifest 的
 * 快照），所以換綁之後行為立刻跟著變。
 *
 * ## 免認證，所以每個字都要驗
 *
 * 上線不一定進得來（NAT、防火牆），但「誰都能打」不等於「誰都能騙」：
 * 結論是一張 EdDSA 簽章的 JWT，`aud` 綁著**這一筆申請編號**，金鑰是申請時
 * 從 `/.well-known/aicubes` 取得並**釘住**的那一把。驗不過就是 400，然後
 * 交給定時查詢那條路（它回的是同一份真相）。
 */
import { Hono } from "hono";
import { Errors } from "@aicubes/shared";
import type { Deps } from "../config";
import type { AppEnv } from "../middleware/session";
import { currentUpline } from "../services/upline";
import { acceptUplineDecision, readUplineApplicationRow } from "../services/upline-application";

/** 收件路徑。上線推 `<我填的網址>/api/upline/decision`。 */
export const UPLINE_DECISION_ENDPOINT = "/api/upline/decision";

export function uplineApplicationRoutes(deps: Deps) {
  const router = new Hono<AppEnv>();

  router.post(UPLINE_DECISION_ENDPOINT, async (c) => {
    // 沒有上線（或那顆 Cube 不支援申請）＝這條路不存在。
    if (!currentUpline().canApply) {
      throw Errors.notFound("這台沒有在等上線的結論：上線插槽沒綁，或那顆上線 Cube 不支援申請");
    }
    let token = "";
    try {
      const body = (await c.req.json()) as { token?: unknown };
      token = typeof body?.token === "string" ? body.token : "";
    } catch {
      // 不是 JSON：往下走，token 是空的，回 400 講清楚要帶什麼。
    }
    const result = await acceptUplineDecision(deps, token);
    // 沒有在等結論（申請還沒送、或已經決定完）不是錯誤：上線會自己停。
    const row = await readUplineApplicationRow(deps.store);
    return c.json(
      {
        ok: true,
        waiting: Boolean(row),
        status: result.status,
        changed: result.changed,
      },
      200,
      { "cache-control": "no-store" },
    );
  });

  return router;
}
