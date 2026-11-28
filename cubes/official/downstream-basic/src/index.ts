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
import type {
  CubeContext,
  CubeModule,
  CubeSaveResult,
  CubeSettingContext,
  CubeSettingValues,
  CubeStoredSettings,
} from "@aicubes/cube-sdk";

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
 * 分隔符：半形逗號以外，中文輸入法最常打出全形逗號（`，`），還有頓號（`、`）、
 * 分號與換行。這些都當成同一個分隔符。
 *
 * 為什麼要收這一層：`allow` 是「只放行這幾台」的白名單，全形逗號會讓整串變成
 * **一個** token，於是「白名單非空、但誰都不 match」——所有下線一律 401，而 log
 * 只說「不在白名單裡」。`scopes` 更慘：交集是空的，log 說「憑據沒有門核准的任何
 * 範圍」，畫面上一點提示都沒有。
 */
const SEPARATORS = /[,，、;；\n\r]+/;

/**
 * 逗號分隔的字串 → 清單（收斂分隔符、去空白、去空字串、去重）。
 *
 * 設定值刻意用**字串**而不是 JSON 陣列：平台的設定表單只畫純量欄位
 * （陣列／物件要 `x-widget`），宣告成陣列會讓這一欄在畫面上**安靜地消失** ——
 * 管理員找不到「只放行哪幾台」，還以為是這顆 Cube 沒那個功能。
 * 手寫 JSON 時給陣列也吃（`list()` 兩種都收）。
 */
function list(value: unknown): string[] {
  const parts = Array.isArray(value)
    ? value.map((item) => String(item ?? ""))
    : String(value ?? "").split(SEPARATORS);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of parts) {
    const item = part.trim();
    if (!item || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out;
}

/** 清單 → 設定裡的字串（存檔時用它落庫，畫面與資料庫就都只有一種寫法）。 */
function listText(items: string[]): string {
  return items.join(",");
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

  /**
   * 資料庫那兩包 → 設定頁與 `create()` 看到的形狀（`CubeModule.loadSetting`）。
   *
   * 只做「合併＋收斂」：兩份清單收斂成半形逗號分隔的字串（全形逗號／頓號／分號／
   * 換行都認、去空白、去重），舊版手寫 JSON 給的陣列也變成字串 —— 表單是文字框，
   * 給它一個陣列只會看到一串用逗號黏起來的東西。
   */
  loadSetting(stored: CubeStoredSettings, _ctx: CubeSettingContext): CubeSettingValues {
    const flat: Record<string, unknown> = { ...stored.data, ...stored.secrets };
    return {
      ...flat,
      enabled: flat.enabled !== false,
      allow: listText(list(flat.allow)),
      scopes: listText(list(flat.scopes)),
    };
  },

  /**
   * 「表單上剛填的值」→ 要落庫的兩包（`CubeModule.saveSetting`）。
   *
   * 平台驗得過的是型別（兩個都是字串），驗不到的是**內容的意思**：
   *
   * 1. `allow`／`scopes` 用**空白**分隔（沒有逗號）→ 整串變一個 token，誰都不 match。
   *    白名單非空卻沒人 match ＝ 全部 401，log 只說「不在白名單裡」。
   * 2. `scopes` 一項都不留（開關還開著）→ 交集永遠是空的，每個下線 401。要關門請用
   *    上面的開關（那是明示的），不要用「留空的範圍」表達同一件事 —— 後者查起來
   *    像壞掉，前者一看就懂。
   *
   * 看得出來是網址的 token 也擋：那幾乎一定是貼錯欄位（把某個服務的網址貼進來）。
   * 範圍名稱本身是平台的事，這顆 cube **不認識、也不列白名單**（換平台版本就可能多
   * 一種），所以只驗形狀，不驗名字。
   */
  saveSetting(values: CubeSettingValues, _ctx: CubeSettingContext): CubeSaveResult {
    const errors: { key?: string; message: string }[] = [];
    const enabled = values.enabled !== false;
    const allow = list(values.allow);
    const scopes = list(values.scopes);

    const spaced = (items: string[]): string | null => items.find((item) => /\s/.test(item)) ?? null;
    const allowSpaced = spaced(allow);
    if (allowSpaced) {
      errors.push({
        key: "allow",
        message: `「只放行這幾台」的「${allowSpaced}」中間有空白：用逗號分隔（例：台北機房, hq-02），不是空白`,
      });
    }
    const scopeSpaced = spaced(scopes);
    if (scopeSpaced) {
      errors.push({
        key: "scopes",
        message: `「核准的範圍」的「${scopeSpaced}」中間有空白：用逗號分隔（例：marketplace:read, marketplace:write）`,
      });
    }
    const ugl = [...allow, ...scopes].find((item) => /^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(item));
    if (ugl) errors.push({ key: "scopes", message: `「${ugl}」看起來是網址，不是範圍或名冊上的名字` });

    if (enabled && scopes.length === 0) {
      errors.push({
        key: "scopes",
        message: "開著門卻一個範圍都不核准：這樣每個下線都會被拒絕（log 只會說「憑證沒有門核准的任何範圍」）。要關門請把上面的開關關掉",
      });
    }

    // 一次列完所有問題（不是遇到第一個就回）：管理員改一輪就好。
    if (errors.length > 0) return { ok: false, errors };

    return {
      ok: true,
      data: {
        ...values,
        enabled,
        allow: listText(allow),
        scopes: listText(scopes),
      },
    };
  },
} satisfies CubeModule;
