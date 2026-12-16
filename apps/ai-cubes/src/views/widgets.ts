/**
 * 設定欄位的「自訂元件」：**HTML 產生在這裡**，行為在 `packages/ui/src/client.ts`，
 * 驗證在 `@aicubes/cube-loader` 的 `SERVER_WIDGETS`。
 *
 * cube 在 `config.schema.json` 只寫名字（`"x-widget": "json-editor@1"`），元件本體
 * 是平台自己的程式碼 —— 所以不需要 iframe、不需要 postMessage，樣式與驗證都跟
 * 其他欄位一致。
 *
 * 三處的鍵必須一致（都對應 `SERVER_WIDGETS` 的正規化參考）。漏在這一支的後果是
 * 「schema 指名了、表單卻畫不出來」，所以 `tests/widgets.test.ts` 會對齊兩邊的鍵。
 *
 * @module
 */

import type { ConfigField } from "@aicubes/cube-loader";
import { esc } from "./layout";
import { t } from "../i18n";

export interface WidgetRenderInput {
  field: ConfigField;
  /** 目前要顯示的值：可能是存好的 JSON，也可能是上一次送出失敗的原始文字。 */
  value: unknown;
  id: string;
}

/** 回傳「控件本身」的 HTML（label 與說明由外層統一加）。 */
export type WidgetRenderer = (input: WidgetRenderInput) => string;

function requiredAttr(field: ConfigField): string {
  return field.required ? "required" : "";
}

function hintId(id: string): string {
  return `${id}-hint`;
}

function describedBy(field: ConfigField, id: string): string {
  return field.description ? `aria-describedby="${hintId(id)}"` : "";
}

/**
 * 值 → 文字框內容。
 *
 * 存好的物件／陣列用縮排過的 JSON 顯示（管理員要看得懂）；字串則**原樣**輸出，
 * 因為那代表「上一次送出失敗、使用者自己打的字」，再 stringify 一次會多一層引號，
 * 他改都改不完。兩種情況靠型別就能分開 —— `json-editor@1` 只收物件與陣列，
 * 所以存好的值不可能是字串。
 */
function jsonText(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return "";
  }
}

const jsonEditor: WidgetRenderer = ({ field, value, id }) => {
  const rows = Math.min(14, Math.max(4, jsonText(value).split("\n").length + 1));
  return `<div class="flex flex-col gap-1.5" x-data="jsonEditor()">
    <textarea class="textarea textarea-bordered h-auto py-2 font-mono text-xs leading-relaxed" id="${esc(id)}"
      name="${esc(field.key)}" rows="${rows}" spellcheck="false" x-ref="text"
      @input="check()" x-init="check()" ${requiredAttr(field)} ${describedBy(field, id)}
      placeholder='{ "key": "value" }'>${esc(jsonText(value))}</textarea>
    <p class="text-xs" x-show="status" x-cloak :class="failed ? 'text-error' : 'text-base-content/50'" x-text="status"></p>
  </div>`;
};

/** 平台內建元件。鍵 = `name@版本`，與 `SERVER_WIDGETS` 一致。 */
export const WIDGET_RENDERERS: Readonly<Record<string, WidgetRenderer>> = {
  "json-editor@1": jsonEditor,
};

/**
 * 這個欄位有沒有問題（元件不存在／名字不合法）。沒有問題回 `null`。
 *
 * 這不是「罕見情況的保險」而是必要的：cube 可能比平台新，或作者把 `x-widget`
 * 打錯。兩種都必須**看得見**，否則管理員只會看到一個莫名其妙少掉的欄位。
 */
export function widgetProblem(field: ConfigField): string | null {
  if (field.kind !== "widget" || !field.widget) return null;
  if (!field.widgetValid) {
    return `${t("「")}${field.widget}${t("」不是合法的元件名稱，格式應為 name@版本（例如 json-editor@1）。")}`;
  }
  if (!WIDGET_RENDERERS[field.widget]) {
    return `${t("這個欄位需要平台元件「")}${field.widget}${t("」，這版平台沒有提供。")}`;
  }
  return null;
}

/**
 * 一個完整的設定欄位區塊（label ＋ 控件 ＋ 說明）。
 *
 * 元件不存在時畫成警告卡片、**不畫 input**：表單裡沒有這個名字，存檔時
 * `parseConfigValues()` 就會保留既有值（見那邊的註解）。
 */
export function renderWidgetField(
  field: ConfigField,
  value: unknown,
  options?: {
    /**
     * 這個欄位已經存過值。
     *
     * 只對 `writeOnly` 有意義：它的值不回填（`value` 是空的），編輯器看起來像
     * 從沒設定過。物件／陣列沒有「已設定」這種排版可以塞進編輯器，所以另加一行
     * 說明 —— 不然管理員會以為整組設定不見了。
     */
    stored?: boolean;
  },
): string {
  const id = `cfg-${field.key}`;
  const problem = widgetProblem(field);

  if (problem) {
    return `<div class="card flex flex-col gap-1.5 border-warning/30 bg-warning-soft p-3 sm:col-span-2">
      <span class="text-sm font-medium">${esc(field.label)}${field.required ? `<span class="ml-0.5 text-error" aria-hidden="true">*</span>` : ""}</span>
      <p class="text-xs text-warning">${esc(problem)}</p>
      <p class="text-xs text-base-content/50">${esc(t("既有設定會原樣保留，不會因為這裡存檔而被清掉。"))}</p>
    </div>`;
  }

  const storedNote =
    field.writeOnly && options?.stored
      ? `<p class="text-xs text-warning" id="${id}-stored">${esc(t("已設定過：值不會回填到這個編輯器，留空＝不變更。"))}</p>`
      : "";

  const render = WIDGET_RENDERERS[field.widget as string];
  // 已存過的 `writeOnly` 欄位留空＝不變更，不能標 `required`（瀏覽器會擋下送出）。
  const shown = field.writeOnly && options?.stored ? { ...field, required: false } : field;
  return `<div class="flex flex-col gap-1.5 sm:col-span-2">
    <label class="text-sm font-medium" for="${esc(id)}">${esc(field.label)}${field.required ? `<span class="ml-0.5 text-error" aria-hidden="true">*</span>` : ""}</label>
    ${render({ field: shown, value, id })}
    ${field.description ? `<p class="text-xs text-base-content/50" id="${hintId(id)}">${esc(field.description)}</p>` : ""}
    ${storedNote}
  </div>`;
}
