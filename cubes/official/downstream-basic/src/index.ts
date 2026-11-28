/**
 * 下線閘門（`downstream.access` v1.0）—— 誰能來我這裡拿貨。
 *
 * ## 它不管名冊
 *
 * 「誰是我的下線」是**平台**的事（`downlines` 表，`/downline` 頁建立與撤銷），
 * 不是這顆 Cube 的設定。原因有兩個，都很實際：
 *
 * 1. **名冊換不掉**：換一顆下線 Cube 應該是換政策，不該把名冊一起換掉（那台
 *    下線會突然發現自己被撤銷，而管理員什麼都沒按）。
 * 2. **憑據不進 Cube**：憑據是 HMAC 過的密文，只有平台的主金鑰解得動；把名冊
 *    搬進設定就等於把「誰能拿貨」這件事的真相放在兩份地方。
 *
 * 所以平台驗完憑據，把「這台已經驗明正身」的 `peer` 交給這裡，這裡只回答
 * **政策**：放不放行、給哪些範圍。
 *
 * ## 政策就是這三個設定
 *
 * - `enabled`：總開關。關掉＝暫時不讓任何下線進來，不必解綁插槽（解綁會連
 *   「我收下線」這件事都看不見）。
 * - `allowedIds`：白名單。空白＝名冊上所有有效下線都放行；有值就只放那幾台
 *   （填 id 或名字都可以，管理員看的是名字）。
 * - `scopes`：核准哪些範圍。**跟憑據自己的範圍取交集**——只寫在這邊、而憑據
 *   沒有那個範圍的，不會被給出去（否則「把 range 開大一點」就變成提權）。
 *
 * ## 回傳值的語意
 *
 * - 回 `null`：**明確拒絕**（平台回 401，叫對方去申請或檢查憑據）。
 * - 丟錯：門壞了（平台回 502，叫管理員修插槽）。兩者不能混。
 */
import type { CubeContext, CubeModule } from "@aicubes/cube-sdk";

/** 平台驗明正身之後交給閘門的對象。 */
export interface DownstreamPeer {
  id?: unknown;
  label?: unknown;
  scopes?: unknown;
}

/** 放行時給平台的授權。 */
export interface DownstreamGrant {
  peerId: string;
  label: string;
  scopes: string[];
}

/**
 * 逗號分隔的字串 → 清單（去空白、去空字串）。
 *
 * 設定值刻意用**字串**而不是 JSON 陣列：平台的設定表單只畫純量欄位
 * （陣列／物件要 `x-widget`），宣告成陣列會讓這一欄在畫面上**安靜地消失** ——
 * 管理員找不到「只放行哪幾台」，還以為是這顆 Cube 沒那個功能。
 * 手寫 JSON 時給陣列也吃（`list()` 兩種都收）。
 */
function list(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((item) => String(item ?? "").trim()).filter(Boolean);
  return String(value ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

export default {
  async create(ctx: CubeContext) {
    const enabled = ctx.config.enabled !== false;
    const allowed = list(ctx.config.allow);
    const scopes = list(ctx.config.scopes);

    return {
      /**
       * `peer` 由平台填好（`{ id, label, scopes }`）。這裡**不重新驗憑據**：
       * 驗得動的東西（HMAC、主金鑰）不在 Cube 手上，假裝驗一次只會讓人以為
       * 換一顆 Cube 就換得掉憑據。
       */
      async authorize(peer: DownstreamPeer): Promise<DownstreamGrant | null> {
        if (!enabled) {
          ctx.log("門關著（enabled=false），拒絕所有下線");
          return null;
        }
        const id = String(peer?.id ?? "");
        const label = String(peer?.label ?? "");
        if (!id) {
          ctx.log("peer 沒有 id，拒絕");
          return null;
        }
        if (allowed.length > 0 && !allowed.includes(id) && !allowed.includes(label)) {
          ctx.log(`下線 ${label || id} 不在白名單裡，拒絕`);
          return null;
        }
        const own = Array.isArray(peer?.scopes) ? peer.scopes.map((item) => String(item)) : [];
        // 交集：門核准的、而且憑據本身也有的。空白就是「沒有一個範圍可用」——
        // 那等於什麼都不能做，不如明確拒絕（回一個空 scope 的 grant 只會讓
        // 呼叫端在別的地方失敗，錯誤訊息離真正的原因更遠）。
        const granted = scopes.filter((scope) => own.includes(scope));
        if (granted.length === 0) {
          ctx.log(`下線 ${label || id} 的憑據沒有門核准的任何範圍，拒絕`);
          return null;
        }
        return { peerId: id, label: label || id, scopes: granted };
      },

      async describe() {
        return { enabled, allow: allowed, scopes };
      },
    };
  },
} satisfies CubeModule;
