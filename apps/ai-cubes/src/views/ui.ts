/**
 * L2 區塊樣板（應用層規劃書 §4.6.1／§4.6.2）。
 *
 * 這裡只放「已經在兩個以上頁面重複」的區塊。判準不是「HyperUI 有這個元件」，
 * 而是「本站已經手寫過三次以上」—— 抽得太早只會留下一堆沒人呼叫的樣板。
 *
 * 三個規矩（§4.6.2）：
 * 1. **顏色只走 `--c-*` token**：`border-base-300`、`text-base-content/60`。不得出現
 *    `bg-gray-900` 這類色階或十六進位 —— 本站深色模式靠 `.dark` 祖先 ＋ 變數，
 *    貼死色階會出現「淺色對、深色某幾格還是淺色」。
 * 2. **不寫 `dark:` 變體**：同上，換成 token 之後就不需要。
 * 3. **文字參數一律 `esc()`**：`title`／`description`／`hint`／`error`／`label` 都是
 *    使用者或 cube 給的字；`body`／`actions`／`control`／`footer` 才是呼叫端組好的 HTML，
 *    刻意不轉義。這個分界不要搞反，搞反就是 XSS。
 *
 * 為什麼不裝 HyperUI：它是 MIT 的「複製貼上」範例庫、不是 npm 套件（§4.6.2），
 * 我們只取版型。每個樣板都註明對應的 HyperUI Application UI 元件，方便回頭對照原版。
 *
 * **UnoCSS 是執行時掃描**：沒人呼叫的樣板不會產生任何 CSS，所以這個檔案可以安全地長，
 * 不會變成整站 CSS 的負擔。
 *
 * 依賴方向：`ui.ts` → `layout.ts`（`esc`）。**不要反過來**，layout 是殼層，被 ui 依賴
 * 是單向的；反過來會循環。
 */

import { esc } from "./layout";

/** 外框語氣。只影響框線顏色，不改底色（底色一律 `base-100`）。 */
export type PanelTone = "default" | "info" | "warning" | "error";

/** 內容區間距：`md` ＝ `gap-3`（現有卡片最常見），`none` 用在自己排版的內容。 */
export type PanelGap = "none" | "sm" | "md" | "lg";

const TONE_BORDER: Readonly<Record<PanelTone, string>> = {
  default: "border-base-300",
  info: "border-info",
  warning: "border-warning",
  error: "border-error",
};

const GAP: Readonly<Record<PanelGap, string>> = {
  none: "",
  sm: "gap-2",
  md: "gap-3",
  lg: "gap-5",
};

export interface PanelInput {
  /** 卡片內容（呼叫端已渲染好的 HTML，不轉義）。 */
  body: string;
  /** 標題。有給才畫標題列。 */
  title?: string;
  /** 標題下一行的說明（小字、次要色）。 */
  description?: string;
  /** 標題列右側的動作（按鈕／連結／一小段統計文字，已渲染）。 */
  actions?: string;
  tone?: PanelTone;
  gap?: PanelGap;
  /** 外層額外的版面 class，例如 `max-w-2xl`、`mt-5`、`lg:col-span-2`。 */
  className?: string;
}

/**
 * 標題列。形狀取自 admin 既有卡片（`admin.ts:205-213`）：左邊標題＋說明，右邊動作，
 * 窄螢幕自動換行。
 */
function panelHeader(title?: string, description?: string, actions?: string): string {
  if (!title && !actions) return "";
  const left =
    title || description
      ? `<div>
      ${title ? `<h2 class="font-semibold">${esc(title)}</h2>` : ""}
      ${description ? `<p class="mt-1 max-w-2xl text-xs text-base-content/60">${esc(description)}</p>` : ""}
    </div>`
      : "";
  const right = actions ? `<div class="flex flex-wrap items-center justify-end gap-2">${actions}</div>` : "";
  return `<div class="flex flex-wrap items-start justify-between gap-3">${left}${right}</div>`;
}

/**
 * 一般卡片。對應 HyperUI Application UI 的 *Cards*（`hyperui.dev/components/application/cards`）。
 *
 * 取代手寫的：
 *
 *     `<div class="card border border-base-300 bg-base-100"><div class="card-body gap-3">…`
 *
 * 標題列、間距、框線一次決定，44 處手寫就是這樣漂走的（有人寫 `gap-4`、有人不寫）。
 */
export function panel(input: PanelInput): string {
  const { body, title, description, actions, tone = "default", gap = "md", className = "" } = input;
  const cls = ["card", "border", TONE_BORDER[tone], "bg-base-100", className].filter(Boolean).join(" ");
  const gapCls = GAP[gap];
  // 間距先組成一個字串再塞進 `class`，**不要在 `class="…${…}…"` 裡寫三元**：
  // `styling.test.ts` 用 `\$\{[^}]*\}` 拔掉樣板插值來找 class，嵌套的 template literal
  // 會讓那個正則在內層的 `}` 提早收尾，殘留的 `:` 就被當成一個 class token（踩過）。
  const bodyCls = gapCls ? `card-body ${gapCls}` : "card-body";
  return `<section class="${cls}">
    <div class="${bodyCls}">
      ${panelHeader(title, description, actions)}
      ${body}
    </div>
  </section>`;
}

export interface FormPanelInput extends Omit<PanelInput, "body"> {
  /** 表單內容。 */
  body: string;
  /** `action`。 */
  action: string;
  method?: "get" | "post";
  /** 檔案上傳才有。 */
  enctype?: string;
  /** 送出列（按鈕，已渲染）；畫在內容最後、靠左並排。 */
  footer?: string;
}

/**
 * 表單卡：`panel` 的表單版。對應 HyperUI Application UI 的 *Forms*。
 *
 * 本站的 POST 表單幾乎都是「一張卡片 ＝ 一個表單」，且有 8 處是 `card` ＋ `card-body gap-3`
 * ＋ 底部按鈕列 —— 形狀固定到可以直接函式化。
 */
export function formPanel(input: FormPanelInput): string {
  const {
    body,
    action,
    method = "post",
    enctype,
    footer,
    title,
    description,
    actions,
    tone = "default",
    gap = "md",
    className = "",
  } = input;
  const formAttrs = [
    `method="${method}"`,
    `action="${esc(action)}"`,
    enctype ? `enctype="${esc(enctype)}"` : "",
  ]
    .filter(Boolean)
    .join(" ");
  const cls = ["card", "border", TONE_BORDER[tone], "bg-base-100", className].filter(Boolean).join(" ");
  const gapCls = GAP[gap];
  const bodyCls = gapCls ? `card-body ${gapCls}` : "card-body";
  return `<form ${formAttrs} class="${cls}">
    <div class="${bodyCls}">
      ${panelHeader(title, description, actions)}
      ${body}
      ${footer ? `<div class="flex flex-wrap items-center gap-2">${footer}</div>` : ""}
    </div>
  </form>`;
}

export interface FieldInput {
  /** 標籤文字（會被轉義）。 */
  label: string;
  /**
   * 控制項（已渲染，不轉義）。用 shortcut：`input input-bordered`／`select select-bordered`／
   * `textarea textarea-bordered`；小尺寸加 `-sm`。**不要在控制項上寫顏色。**
   */
  control: string;
  /** 控制項下方的一行說明。 */
  hint?: string;
  /** 驗證錯誤。有給就取代 hint 的位置並掛 `role="alert"`。 */
  error?: string;
}

/**
 * 表單欄位：標籤＋控制項＋（說明｜錯誤）一組。對應 HyperUI Application UI 的 *Form Layouts*。
 *
 * 這是全站最高頻的重複（60 處手寫 `label-text`）。原本每一處都自己決定說明文字放哪、
 * 用什麼顏色，結果「同一種提示」出現在三個位置：`mt-1 text-xs text-base-content/50`、
 * `text-base-content/60`、`text-base-content/40`。
 *
 * 為什麼用 `<label>` 包住控制項而不是 `for=`：既有 60 處都是這樣，而且包住之後點標籤
 * 就等於點控制項，不必維護 id 配對。
 */
export function field(input: FieldInput): string {
  const { label, control, hint, error } = input;
  const note = error
    ? `<span class="mt-1 text-xs text-error-strong" role="alert">${esc(error)}</span>`
    : hint
      ? `<span class="mt-1 text-xs text-base-content/50">${esc(hint)}</span>`
      : "";
  return `<label class="form-control"><span class="label-text">${esc(label)}</span>
    ${control}
    ${note}
  </label>`;
}

export interface EmptyStateInput {
  title: string;
  description?: string;
  /** 一個或多個動作（已渲染）；置中並排。 */
  action?: string;
  className?: string;
}

/**
 * 空狀態。**外框跟 `layout.ts` 的 `table()` 沒有資料時同一個長相**（虛線框、置中、`p-8`），
 * 這樣「表格沒資料」與「卡片牆沒資料」在畫面上是同一件事。
 *
 * 對應 HyperUI Application UI 的 *Empty States*。
 */
export function emptyState(input: EmptyStateInput): string {
  const { title, description, action, className = "" } = input;
  const cls = ["rounded-xl", "border", "border-dashed", "border-base-300", "bg-base-100", "p-8", "text-center", className]
    .filter(Boolean)
    .join(" ");
  return `<div class="${cls}">
    <div class="text-sm font-medium">${esc(title)}</div>
    ${description ? `<p class="mt-1 text-xs text-base-content/50">${esc(description)}</p>` : ""}
    ${action ? `<div class="mt-3 flex flex-wrap items-center justify-center gap-2">${action}</div>` : ""}
  </div>`;
}

export interface ToolbarInput {
  /** 左側：篩選晶片、搜尋框、標題。 */
  left?: string;
  /** 右側：主要動作。 */
  right?: string;
  className?: string;
}

/**
 * 清單頁上方的工具列（篩選在左、動作在右）。對應 HyperUI Application UI 的 *Filters*。
 *
 * 既有實作是 `audit-bar.ts` 的 `auditFilterBar()`（稽核頁專用，帶一堆欄位狀態）；
 * 這個是它的通用殼，給「只有幾個晶片＋一顆按鈕」的頁面用。
 */
export function toolbar(input: ToolbarInput): string {
  const { left, right, className = "" } = input;
  const cls = ["mb-4", "flex", "flex-wrap", "items-end", "justify-between", "gap-3", className]
    .filter(Boolean)
    .join(" ");
  return `<div class="${cls}">
    <div class="flex min-w-0 flex-wrap items-center gap-2">${left ?? ""}</div>
    ${right ? `<div class="flex flex-wrap items-center gap-2">${right}</div>` : ""}
  </div>`;
}
