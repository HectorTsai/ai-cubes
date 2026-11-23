/**
 * 設定欄位的「自訂元件」：由 **AiCubes 平台自己寫**、cube 在 schema 用 `x-widget`
 * 指名的輸入控件。
 *
 * ## 為什麼不是「cube 帶一頁自己的設定畫面」
 *
 * 一開始的想法是給 cube 一個逃生門：宣告 `settings.html`，平台用 sandbox iframe
 * 載進來。但元件是官方自己寫的，跟表單渲染器同一個信任邊界、同一份 bundle、
 * 同一套樣式 —— iframe 隔離是為了擋不受信任的第三方程式碼，用在官元件上只會
 * 白付三筆成本：postMessage 契約、樣式不同步、載入逾時。
 *
 * 所以 cube 只「指名」（`x-widget: "json-editor@1"`），平台負責畫。cube package
 * 裡仍然沒有 HTML，schema 仍是唯一真實來源。
 *
 * ## 一個元件要實作三處
 *
 * | 位置 | 做什麼 |
 * | --- | --- |
 * | 這裡（`SERVER_WIDGETS`） | 存檔時驗證值（**權威**，API 與 UI 共用） |
 * | `apps/ai-cubes/src/views/widgets.ts` | 產生 HTML |
 * | `packages/ui/src/client.ts` | 瀏覽器端互動（Alpine，可選） |
 *
 * 少了任何一處都不會壞：沒有 HTML → 顯示「平台沒有這個元件」；沒有 Alpine →
 * 退化成純文字框，伺服器照樣驗證。**驗證只在這裡**，畫面那邊只做即時提示。
 *
 * ## 值不是字串
 *
 * 複雜欄位的值本來就是物件／陣列，而整條表單管線（`FormData`）只搬字串。約定：
 * 元件把值 `JSON.stringify` 進同名欄位，`parseConfigValues()` 對 `kind: "widget"`
 * 做 `JSON.parse` 後**原樣**寫進 `config_json`，不再猜型別。
 *
 * ## 版本
 *
 * `x-widget` 會寫成 `name@版本`。元件名一旦被已發佈的 cube 引用就是契約：改行為
 * 要發新版本名（`json-editor@2`），不能用同一個名字悄悄改語意，否則某支 cube
 * 會在平台升版後行為突變。
 *
 * @module
 */

export interface WidgetRef {
  /** 不含版本的名字，例如 `json-editor`。 */
  name: string;
  version: number;
  /** 正規化後的完整參考，例如 `json-editor@1`（registry 的鍵）。 */
  ref: string;
}

const NAME_PATTERN = /^[a-z][a-z0-9-]{0,39}$/;

/**
 * 解析 `name` 或 `name@版本`。
 *
 * 沒寫版本的視為第 1 版並**正規化成 `name@1`** —— 放任同一個名字代表「最新版」
 * 等於讓已發佈的 cube 跟著平台一起漂移，那是我們要避免的事。
 * 格式不合法回 `null`（呼叫端要讓它看得見，不能靜默丟掉欄位）。
 */
export function parseWidgetRef(raw: string): WidgetRef | null {
  const text = raw.trim();
  if (!text) return null;
  const at = text.lastIndexOf("@");
  const name = at >= 0 ? text.slice(0, at) : text;
  const versionText = at >= 0 ? text.slice(at + 1) : "1";
  if (!NAME_PATTERN.test(name)) return null;
  if (!/^\d{1,4}$/.test(versionText)) return null;
  const version = Number(versionText);
  if (!Number.isSafeInteger(version) || version < 1) return null;
  return { name, version, ref: `${name}@${version}` };
}

export interface ServerWidget {
  /** registry 的鍵，例如 `json-editor@1`。 */
  ref: string;
  /** 值應該長什麼樣，寫給人看的（錯誤訊息會用到）。 */
  valueLabel: string;
  /**
   * 驗證一個已經 `JSON.parse` 過的值。回 `null` = 通過，否則回**不含欄位名**的
   * 原因（呼叫端會加上「『模型名稱』」這種前綴）。
   */
  validate(value: unknown): string | null;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const jsonEditor: ServerWidget = {
  ref: "json-editor@1",
  valueLabel: "JSON 物件或陣列",

  // 只收物件與陣列。純量（字串／數字／布林）不給過，理由有二：
  // 1) 那些本來就有 text / number / boolean 欄位，沒有理由繞道 JSON；
  // 2) 字串值會讓「存進去的值」與「使用者打在框裡的原始文字」長得一樣，
  //    回填時分不出來是 JSON 文字還是字串值，存一次就會多一層引號。
  validate(value: unknown): string | null {
    if (isPlainObject(value) || Array.isArray(value)) return null;
    const kind =
      value === null
        ? "null"
        : typeof value === "string"
          ? "字串"
          : typeof value === "number"
            ? "數字"
            : typeof value === "boolean"
              ? "布林值"
              : "無法辨識的值";
    return `必須是 JSON 物件或陣列，現在是${kind}`;
  },
};

/** 平台內建、cube 可以指名的元件。鍵 = 正規化後的 `name@版本`。 */
export const SERVER_WIDGETS: Readonly<Record<string, ServerWidget>> = {
  [jsonEditor.ref]: jsonEditor,
};

/** 有這個元件就回它，沒有回 `null`（呼叫端要顯示「平台沒有」而不是靜默丟棄）。 */
export function serverWidget(ref: string | null): ServerWidget | null {
  if (!ref) return null;
  return SERVER_WIDGETS[ref] ?? null;
}

/** 已內建哪些元件（給文件與測試對齊用）。 */
export const KNOWN_WIDGET_REFS: readonly string[] = Object.keys(SERVER_WIDGETS);
