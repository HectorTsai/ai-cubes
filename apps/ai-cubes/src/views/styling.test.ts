/**
 * 「寫了卻沒有效果」的 class。
 *
 * UnoCSS 是**執行時**掃描 HTML 才產生 CSS（`services/uno.ts`）。沒有定義的 class
 * 不會報錯、也不會進 tsc：`.field`、`.text-danger`、`.btn-soft` 這些名字都曾出現在
 * 設定表單裡，畫面上就是「輸入框沒有框線、按鈕沒有按鈕的樣子」—— 看起來像瀏覽器
 * 壞了，其實是那幾個 class 什麼都沒做。
 *
 * 這裡用**真的產生器**逐個 class 驗：`unoCssFor()` 拿不到對應選擇器就算錯。所以
 * 之後不管是打錯字、改 shortcut 名字、還是新增欄位型態時手滑，測試都會擋下來。
 */

import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import type { ConfigField, ConfigSchemaDoc } from "@aicubes/cube-loader";
import { unoCssFor } from "../services/uno";
import { configFormFields } from "./cube-settings";

/**
 * 展開成空字串的 shortcut（`input-bordered` 這種「為了 DaisyUI 寫法相容」的別名）。
 *
 * 它們本來就不會產生 CSS —— 造型來自同一組裡的 `input` / `select` / `textarea`。
 */
const EMPTY_ALIASES = new Set([
  "input-bordered",
  "input-sm",
  "select-bordered",
  "select-sm",
  "textarea-bordered",
  "textarea-sm",
  "checkbox-sm",
  "file-input-bordered",
  "file-input-sm",
]);

/** 只留「像 class 名字」的字：`${...}`、三元運算、引號都不算。 */
function realTokens(raw: string): string[] {
  return raw
    .split(/\s+/)
    .map((token) => token.trim())
    .filter((token) => token.length > 0)
    .filter((token) => /^[a-z0-9:/.\[\]%_!-]+$/i.test(token))
    // 被切斷的樣板插值（`badge-${tone}` 去掉插值後剩 `badge-`）不是真的 class。
    .filter((token) => !token.endsWith("-"));
}

/** 抓 `class="..."`。`:class="..."` 是 Alpine 的運算式，不是 class 清單。 */
function classTokens(html: string): string[] {
  const tokens = new Set<string>();
  for (const match of html.matchAll(/(?<![:\w-])class="([^"]*)"/g)) {
    for (const token of realTokens(match[1])) tokens.add(token);
  }
  return [...tokens];
}

function escapeSelector(token: string): string {
  return "." + token.replace(/[^\w-]/g, (character) => `\\${character}`);
}

/** 這個 class 在產生器眼裡有沒有規則。 */
async function hasRule(token: string): Promise<boolean> {
  const css = await unoCssFor(`<div class="${token}"></div>`);
  return css.includes(escapeSelector(token));
}

function field(patch: Partial<ConfigField> & { key: string; label: string }): ConfigField {
  return {
    description: "說明文字",
    kind: "text",
    required: false,
    default: undefined,
    min: null,
    max: null,
    options: [],
    optionsFrom: null,
    widget: null,
    widgetValid: true,
    writeOnly: false,
    group: "",
    immutable: false,
    ...patch,
  };
}

/** 每一種欄位型態都放一個，連「元件不存在」與「鎖住」的分支也要畫到。 */
const DOC: ConfigSchemaDoc = {
  title: "所有欄位型態",
  description: "測試用",
  fields: [
    field({ key: "host", label: "主機", required: true, group: "連線" }),
    field({ key: "endpoint", label: "端點", kind: "url" }),
    field({ key: "secretText", label: "純文字金鑰", kind: "password", writeOnly: true }),
    field({ key: "port", label: "連接埠", kind: "integer", min: 1, max: 65535, default: 3306 }),
    field({ key: "ratio", label: "比例", kind: "number", min: 0, max: 1 }),
    field({ key: "ssl", label: "使用 TLS", kind: "boolean" }),
    field({
      key: "mode",
      label: "模式",
      kind: "select",
      options: [
        { value: "a", label: "甲" },
        { value: "b", label: "乙" },
      ],
    }),
    field({ key: "only", label: "只有一個選項", kind: "select", options: [{ value: "x", label: "唯一" }] }),
    field({ key: "notes", label: "備註", kind: "textarea" }),
    field({ key: "database", label: "資料庫", optionsFrom: "databases", group: "連線" }),
    field({ key: "extra", label: "額外設定", kind: "widget", widget: "json-editor@1" }),
    field({ key: "broken", label: "壞掉的元件", kind: "widget", widget: "nope@1" }),
    field({ key: "pinned", label: "鎖定的值", immutable: true }),
    // 寫得進去、讀不出來的欄位就是一般的 password 欄位：值存進加密的 secrets 表，不回填。
    field({ key: "password", label: "密碼", kind: "password", writeOnly: true, required: true }),
    field({ key: "extraToken", label: "額外金鑰", kind: "password", writeOnly: true }),
  ],
};

describe("設定表單的樣式 class", () => {
  const html = configFormFields({
    doc: DOC,
    values: { host: "db.local", port: 3306, pinned: "v1", extra: { a: 1 } },
    presentSecrets: ["password"],
    optionsEndpoint: "/bindings/db/config/options",
    locks: new Map([["pinned", { value: "v1", lockedAt: Date.UTC(2026, 0, 2) }]]),
  });

  test("每一種控件都用平台定義的 form-control（`input`／`select`／`textarea`）", () => {
    // 這三個 shortcut 才是「有框線」的來源；以前寫的是不存在 `field`。
    expect(html).toContain('class="input input-bordered');
    expect(html).toContain('class="select select-bordered');
    expect(html).toContain('class="textarea textarea-bordered');
    expect(html).not.toContain('class="field');
  });

  test("表單產出的每個 class 都真的有 CSS 規則", async () => {
    const missing: string[] = [];
    for (const token of classTokens(html)) {
      if (EMPTY_ALIASES.has(token)) continue;
      if (!(await hasRule(token))) missing.push(token);
    }
    expect(missing).toEqual([]);
  });
});

describe("視圖模組的樣式 class", () => {
  test("沒有任何「寫了卻沒有 CSS」的 class", async () => {
    const dir = new URL(".", import.meta.url).pathname;
    const sources = readdirSync(dir)
      .filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"))
      .map((file) => readFileSync(`${dir}/${file}`, "utf8"))
      // 先把 `${...}` 拔掉：裡面的變數名不是 class（`${tone}` 之類）。
      .map((source) => source.replace(/\$\{[^}]*\}/g, ""));

    const missing: string[] = [];
    for (const source of sources) {
      for (const token of classTokens(source)) {
        if (EMPTY_ALIASES.has(token)) continue;
        if (!(await hasRule(token)) && !missing.includes(token)) missing.push(token);
      }
    }
    expect(missing).toEqual([]);
  });
});

/**
 * 跳出視窗要**在畫面中間**。
 *
 * 這一條驗的不是「有沒有 CSS 規則」，而是那條規則有沒有把 `<dialog>` 置中：
 * `presetWind4()` 的 preflight 會給 `*` 補上 `margin:0`，瀏覽器原生的
 * `<dialog>{margin:auto}` 就被蓋掉，modal 會黏在左上角。所以置中必須寫在自己的
 * 規則裡（`position:fixed` ＋ `inset:0` ＋ `margin:auto`），不能靠預設樣式。
 */
describe("跳出視窗的位置", () => {
  test(".ui-dialog 自己置中，不靠瀏覽器預設樣式", async () => {
    const css = await unoCssFor('<dialog class="ui-dialog"><div class="ui-dialog-card"></div></dialog>');
    const rule = css.match(/\.ui-dialog\{([^}]*)\}/)?.[1] ?? "";
    expect(rule).not.toBe("");
    expect(rule).toContain("position:fixed");
    expect(rule).toContain("inset:0");
    expect(rule).toContain("margin:auto");
    expect(rule).toContain("height:fit-content");
  });
});
