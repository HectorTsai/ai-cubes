/**
 * 換外觀模板之後，**值語義不能跟著變**。
 *
 * 這是 ui-slot 最重要的一條界線：模板只能決定「怎麼畫」，不能決定「送什麼值」。
 * 一旦讓市集決定值語義，每加一條平台規則（`writeOnly` 不回填、`locked` 用
 * `readonly`、沒勾＝false）都要所有已上架的 ui-cube 跟著改版。
 *
 * 所以這一支測的不是「模板能不能換皮」（那個 `ui-template.test.ts` 已經驗了
 * 格式），而是**換皮之後那些規則還在不在**：
 *
 * 1. `writeOnly` 已存過 → 仍然說「已設定（留空不變更）」，而且不標 `required`
 * 2. `locked` → 仍然是 `readonly` 且帶著原值（不是 `disabled`，否則存檔會清空）
 * 3. 勾選框的「已設定過」說明仍然出現（它靠的是 `storedNote` part）
 * 4. 只有一個選項的 `select` 仍然畫成唯讀文字＋hidden
 * 5. `x-widget` 與 `x-options-source` 兩條特例不受模板影響
 *
 * 另外驗「內建模板＝預設」：沒給 `template` 與明確給 `BUILTIN_UI_TEMPLATE`
 * 必須產生一模一樣的 HTML —— 否則「沒裝 ui-cube」的畫面會跟「裝了內建那份」
 * 不同，而兩者本來就是同一件事。
 */

import { describe, expect, test } from "bun:test";
import type { ConfigField, ConfigSchemaDoc, UiTemplate } from "@aicubes/cube-loader";
import { parseUiTemplate } from "@aicubes/cube-loader";
import { configFormFields } from "./cube-settings";
import { BUILTIN_UI_TEMPLATE } from "./ui-template-builtin";

function field(patch: Partial<ConfigField> & { key: string; label: string }): ConfigField {
  return {
    description: "",
    kind: "text",
    required: false,
    default: undefined,
    min: null,
    max: null,
    maxItems: null,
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

function doc(...fields: ConfigField[]): ConfigSchemaDoc {
  return { title: "測試", description: "", fields };
}

function html(input: {
  doc: ConfigSchemaDoc;
  values?: Record<string, unknown>;
  presentSecrets?: string[];
  locks?: Map<string, { value: unknown; lockedAt: number }>;
  template?: UiTemplate;
}): string {
  return configFormFields({
    doc: input.doc,
    values: input.values ?? {},
    presentSecrets: input.presentSecrets ?? [],
    optionsEndpoint: "/bindings/db/config/options",
    locks: input.locks,
    template: input.template,
  });
}

/**
 * 一份刻意「長得完全不一樣」的模板：方角、無邊框預設、標籤排在控件**後面**、
 * 外框是 `<section>` 而非 `<div>`。用來證明這些都只影響外觀。
 */
function skinRaw(): Record<string, unknown> {
  return {
    schemaVersion: "1",
    name: "方角測試皮",
    controls: {
      input: "input rounded-none border-2 border-base-content",
      monoInput: "input rounded-none border-2 border-base-content font-mono",
      select: "select rounded-none border-2 border-base-content",
      textarea: "textarea rounded-none border-2 border-base-content",
      checkbox: "checkbox checkbox-sm",
    },
    // label 在 control 之後：如果渲染器偷偷寫死順序，這裡就會露出來。
    field: { tag: "section", class: "flex flex-row items-baseline gap-2", children: ["control", "label", "hint", "storedNote"] },
    grid: { tag: "div", class: "flex flex-col gap-1", children: ["fields"] },
    group: { tag: "fieldset", class: "rounded-lg border p-3", children: ["legend", "fields"] },
  };
}

function skin(): UiTemplate {
  const parsed = parseUiTemplate(skinRaw());
  if (!parsed.ok) throw new Error(`測試模板不合法：${parsed.errors.join("；")}`);
  return parsed.template;
}

describe("內建模板：預設行為", () => {
  test("沒給 template 與明確給內建模板，產出的 HTML 一字不差", () => {
    const d = doc(field({ key: "a", label: "甲", description: "說明" }), field({ key: "b", label: "乙", kind: "boolean" }));
    expect(html({ doc: d })).toBe(html({ doc: d, template: BUILTIN_UI_TEMPLATE }));
  });

  test("外框、控件、說明的位置跟改寫前一致", () => {
    const markup = html({ doc: doc(field({ key: "a", label: "甲", description: "說明" })) });
    // 外框
    expect(markup).toContain('<div class="flex flex-col gap-1.5">');
    // 標籤在控件前面，說明在最後
    expect(markup.indexOf("<label")).toBeLessThan(markup.indexOf("<input"));
    expect(markup.indexOf("<input")).toBeLessThan(markup.indexOf("說明"));
    // 控件 class 來自內建模板
    expect(markup).toContain('class="input input-bordered"');
  });

  test("有 x-group 分段：fieldset ＋ legend 在欄位前面", () => {
    const markup = html({
      doc: doc(
        field({ key: "a", label: "甲", group: "第一段" }),
        field({ key: "b", label: "乙", group: "第一段" }),
      ),
    });
    expect(markup).toContain("<fieldset");
    expect(markup).toContain("<legend");
    expect(markup.indexOf("第一段")).toBeLessThan(markup.indexOf('name="a"'));
    // 兩個欄位在同一段裡，不該出現第二個 fieldset。
    expect(markup.split("<fieldset").length - 1).toBe(1);
  });

  test("沒有 x-group：只用 grid，不多包一層 fieldset（否則多一條分隔線）", () => {
    const markup = html({ doc: doc(field({ key: "a", label: "甲" })) });
    expect(markup).not.toContain("<fieldset");
    expect(markup).toContain('<div class="grid gap-4 sm:grid-cols-2">');
  });
});

describe("換模板：外觀變，值語義不變", () => {
  test("控件 class 真的換了（方角、粗框）", () => {
    const markup = html({ doc: doc(field({ key: "a", label: "甲" })), template: skin() });
    expect(markup).toContain('class="input rounded-none border-2 border-base-content"');
    expect(markup).not.toContain("input-bordered");
  });

  test("外框結構換了（section ＋ label 在 control 之後）", () => {
    const markup = html({ doc: doc(field({ key: "a", label: "甲" })), template: skin() });
    expect(markup).toContain("<section");
    expect(markup.indexOf("<input")).toBeLessThan(markup.indexOf("<label"));
  });

  test("writeOnly 已存過：仍然說「已設定（留空不變更）」，而且不標 required", () => {
    const markup = html({
      doc: doc(field({ key: "token", label: "金鑰", writeOnly: true, required: true })),
      presentSecrets: ["token"],
      template: skin(),
    });
    expect(markup).toContain("已設定（留空不變更）");
    // 提示說「留空不變更」，所以不能同時標 required（瀏覽器會擋下留空送出）。
    expect(markup).not.toMatch(/name="token"[^>]*\srequired/);
  });

  test("writeOnly 從沒存過：說「尚未設定」", () => {
    const markup = html({
      doc: doc(field({ key: "token", label: "金鑰", writeOnly: true })),
      template: skin(),
    });
    expect(markup).toContain("尚未設定");
  });

  test("locked：仍然 readonly、帶著原值、不是 disabled", () => {
    const markup = html({
      doc: doc(field({ key: "model", label: "模型", immutable: true })),
      locks: new Map([["model", { value: "gpt-4o", lockedAt: Date.UTC(2026, 0, 2) }]]),
      template: skin(),
    });
    expect(markup).toContain('value="gpt-4o"');
    expect(markup).toContain("readonly");
    // disabled 的欄位不進 FormData，存一次檔就會把值清掉。
    expect(markup).not.toContain("disabled");
    expect(markup).toContain("鎖定");
  });

  test("locked 又有候選清單：先講清楚解鎖後才會出現「抓取選項」", () => {
    const markup = html({
      doc: doc(field({ key: "model", label: "模型", immutable: true, optionsFrom: "models" })),
      locks: new Map([["model", { value: "text-embedding-3-small", lockedAt: Date.UTC(2026, 0, 2) }]]),
      template: skin(),
    });
    // 鎖住的欄位不會畫出按鈕，所以要靠這句話告訴管理員那顆按鈕存在。
    expect(markup).toContain("抓取選項");
    expect(markup).toContain("解除鎖定");
  });

  test("勾選框的「已設定過」說明仍然出現（靠 storedNote part）", () => {
    const markup = html({
      doc: doc(field({ key: "flag", label: "啟用", kind: "boolean", writeOnly: true })),
      presentSecrets: ["flag"],
      template: skin(),
    });
    expect(markup).toContain("已設定過");
    expect(markup).toContain("不勾＝關閉");
  });

  test("只有一個選項的 select：仍然畫成唯讀文字 ＋ hidden（模板不影響）", () => {
    const markup = html({
      doc: doc(
        field({
          key: "region",
          label: "區域",
          kind: "select",
          options: [{ value: "tw", label: "台灣" }],
        }),
      ),
      template: skin(),
    });
    expect(markup).toContain("台灣");
    expect(markup).toContain('type="hidden"');
    expect(markup).not.toContain("<select");
  });

  test("x-widget：仍然交給平台元件，模板不介入", () => {
    const markup = html({
      doc: doc(field({ key: "jobs", label: "工作", kind: "widget", widget: "json-editor@1" })),
      template: skin(),
    });
    // json-editor 有自己的外框（textarea ＋ Alpine 狀態行），不由模板組裝。
    expect(markup).toContain("jsonEditor()");
    expect(markup).not.toContain("<section");
  });
});

describe("模板的 class 必須真的產生 CSS", () => {
  test("內建模板用到的每個 class 在 UnoCSS 眼裡都有規則（空別名除外）", async () => {
    const { EMPTY_SHORTCUT_ALIASES, unoCssFor } = await import("../services/uno");
    const tokens = new Set<string>();
    const takeClasses = (value: string) => {
      for (const token of value.split(/\s+/)) {
        // `input-bordered` 這種展開成空字串的別名本來就不產生 CSS（見 uno.ts
        // 的 EMPTY_SHORTCUT_ALIASES），排除它們才不會一直誤報。
        if (token && !EMPTY_SHORTCUT_ALIASES.has(token)) tokens.add(token);
      }
    };
    for (const value of Object.values(BUILTIN_UI_TEMPLATE.controls)) takeClasses(value);
    const walk = (node: { class: string; children: unknown[] }) => {
      takeClasses(node.class);
      for (const child of node.children) {
        if (typeof child !== "string") walk(child as { class: string; children: unknown[] });
      }
    };
    walk(BUILTIN_UI_TEMPLATE.field);
    walk(BUILTIN_UI_TEMPLATE.grid);
    walk(BUILTIN_UI_TEMPLATE.group);

    const missing: string[] = [];
    for (const token of tokens) {
      const selector = "." + token.replace(/[^\w-]/g, (character) => `\\${character}`);
      const css = await unoCssFor(`<div class="${token}"></div>`);
      if (!css.includes(selector)) missing.push(token);
    }
    // 漏掉的 class 不會報錯，只會「安靜地什麼都不做」（輸入框沒有框線）。
    expect(missing).toEqual([]);
  });
});
