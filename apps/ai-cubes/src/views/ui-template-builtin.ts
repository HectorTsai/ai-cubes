/**
 * 內建的外觀模板：沒有綁定 `ui` 插槽、或綁定的 ui-cube 壞掉時，表單就用這一份畫。
 *
 * ## 為什麼是 TS 常數，不是一顆官方 cube
 *
 * 它是**渲染器的預設值**，不是可移除的資源。做成 `official.ui.builtin` 會生出一個
 * 沒有答案的問題：「把內建 ui-cube 移除會怎樣？」——答案會是「表單畫不出來」，
 * 而外觀不該讓平台不可用（外觀插槽本來就不進機器人就緒判斷，理由見規劃書 §4.9）。
 *
 * ## 為什麼要過 `parseUiTemplate`
 *
 * 內建模板跟市集的 `ui.json` **同一套格式、同一個校驗器**。如果放任它是一份
 * 「剛好能用的物件」，它遲早會用上市集不允許的寫法（例如 Tailwind 色階），
 * 於是「本地能跑、市集裝不上」或反過來。這裡在**模組載入時**就驗一次，壞了直接拋
 * ——內建模板壞掉是開發期的錯，不該留到使用者看到空白表單。
 *
 * ## 它複製了什麼
 *
 * 這份內容就是改寫前 `views/cube-settings.ts` 手寫的 HTML：外框 `flex flex-col gap-1.5`、
 * 欄位網格 `grid gap-4 sm:grid-cols-2`、分段 `fieldset` ＋ `legend`。所以「沒有 ui-cube」
 * 的畫面與改寫前一模一樣 —— 這是刻意的，改寫不是重設計。
 *
 * ## 它做不到什麼（第一版限制）
 *
 * part 自帶的語義 class（標籤的 `text-sm font-medium`、說明的 `text-xs text-base-content/50`、
 * 分段標題的 `text-xs font-semibold uppercase`）由引擎決定，模板只能控制
 * **容器結構與 class、以及五種控件的 class**。要連 part 自己的 class 也能換，
 * 得把 part 變成可展開的節點，那是第二版的事（會讓模板從「改皮」變成「改骨」）。
 *
 * @module
 */

import { parseUiTemplate, type UiTemplate } from "@aicubes/cube-loader";

const RAW: unknown = {
  schemaVersion: "1",
  name: "內建",
  nameEn: "builtin",

  // 這五個就是 views/cube-settings.ts 原本寫死在各分支裡的 class。
  controls: {
    input: "input input-bordered",
    // url／password 用等寬字：一段 token 或 PEM 在比例字型裡很難對齊（原本就分兩種）。
    monoInput: "input input-bordered font-mono text-xs",
    select: "select select-bordered",
    textarea: "textarea textarea-bordered h-auto py-2",
    checkbox: "checkbox",
  },

  field: {
    tag: "div",
    class: "flex flex-col gap-1.5",
    // `storedNote` 只有勾選框＋`writeOnly`＋已存過時才有內容（說明為什麼它從未勾
    // 開始）。一般欄位這一段是空字串，不佔位。
    children: ["label", "control", "hint", "storedNote"],
  },

  grid: {
    tag: "div",
    class: "grid gap-4 sm:grid-cols-2",
    children: ["fields"],
  },

  // 分段用 fieldset／legend，不是 div＋標題：螢幕閱讀器與「按 Tab 跳欄位」
  // 都會把同一段當成一个群組（改寫前就是這個理由，模板化後保留）。
  group: {
    tag: "fieldset",
    class: "border-t border-base-300 pt-4",
    children: [
      "legend",
      {
        tag: "div",
        class: "grid gap-4 sm:grid-cols-2",
        children: ["fields"],
      },
    ],
  },
};

const parsed = parseUiTemplate(RAW);
if (!parsed.ok) {
  throw new Error(`內建 ui 模板不合法（這是程式錯誤，不是設定問題）：${parsed.errors.join("；")}`);
}

export const BUILTIN_UI_TEMPLATE: UiTemplate = parsed.template;
