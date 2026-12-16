/**
 * 「這個欄位到底設過沒」—— 設定表單對 `writeOnly` 的提示。
 *
 * `writeOnly` 的值永遠不回填（它存在加密的 secrets 表，表單只拿得到欄位名字），
 * 所以**每一種控件都要自己想辦法講出「上次設過了」**。這件事以前只做在文字框的
 * `placeholder` 上，`select`／`boolean`／`x-widget` 一律顯示「未設定」—— 值其實
 * 好好躺在 secrets 裡，只是管理員看不出來，於是會重填一次、或以為整組設定掉了。
 *
 * 另一個地雷是 `required`：留空＝不變更（伺服器端就是這樣判定的），但 HTML 的
 * `required` 會讓瀏覽器擋下「留空按儲存」—— 提示說「留空不變更」、按鈕卻不給按，
 * 兩者互相矛盾。所以提示與 `required` 必須由同一個判斷決定。
 */

import { describe, expect, test } from "bun:test";
import type { ConfigField, ConfigSchemaDoc } from "@aicubes/cube-loader";
import { configFormFields } from "./cube-settings";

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
}): string {
  return configFormFields({
    doc: input.doc,
    values: input.values ?? {},
    presentSecrets: input.presentSecrets ?? [],
    optionsEndpoint: "/bindings/db/config/options",
  });
}

/** 那個欄位的控件標籤（`<input …>`／`<select …>`），屬性可能跨行。 */
function controlTag(markup: string, name: string): string {
  const match = markup.match(new RegExp(`<(?:input|select|textarea)[^>]*name="${name}"[^>]*>`));
  if (!match) throw new Error(`找不到 name="${name}" 的控件：\n${markup}`);
  return match[0];
}

function count(markup: string, needle: string): number {
  return markup.split(needle).length - 1;
}

/** 八種「有留空語意」的型別：留空＝不變更，所以都該說得出「已設定」。 */
const EVERY_KIND = doc(
  field({ key: "plain", label: "純文字", writeOnly: true }),
  field({ key: "url", label: "網址", kind: "url", writeOnly: true }),
  field({ key: "pw", label: "密碼", kind: "password", writeOnly: true }),
  field({ key: "notes", label: "備註", kind: "textarea", writeOnly: true }),
  field({ key: "ratio", label: "比例", kind: "number", writeOnly: true }),
  field({ key: "port", label: "連接埠", kind: "integer", writeOnly: true }),
  field({
    key: "pick",
    label: "選項",
    kind: "select",
    writeOnly: true,
    options: [
      { value: "a", label: "甲" },
      { value: "b", label: "乙" },
    ],
  }),
  field({ key: "blob", label: "額外設定", kind: "widget", widget: "json-editor@1", writeOnly: true }),
);

describe("writeOnly 欄位的「已設定」提示", () => {
  test("存過之後，每一種型別都說得出「已設定」", () => {
    const keys = EVERY_KIND.fields.map((item) => item.key);
    const markup = html({ doc: EVERY_KIND, presentSecrets: keys });
    // 文字類／數字類／textarea 走 placeholder，select 走空選項的標籤 —— 說法刻意
    // 一致，管理員不必逐格猜「這格的空值是什麼意思」。
    expect(count(markup, "已設定（留空不變更）")).toBe(7);
    // `<textarea>` 沒有預設文字可用，最容易漏掉。
    expect(controlTag(markup, "notes")).toContain("已設定（留空不變更）");
    expect(markup).toContain('<option value="">— 已設定（留空不變更）—</option>');
    // `x-widget` 的編輯器是空的（值不回填），多一行說明才知道不是設定掉了。
    expect(markup).toContain('id="cfg-blob-stored"');
    expect(markup).toContain("留空＝不變更");
    expect(markup).not.toContain("尚未設定");
    expect(markup).not.toContain("— 未設定 —");
  });

  test("沒存過就說「尚未設定」，而且不會多出提示句", () => {
    const markup = html({ doc: EVERY_KIND });
    expect(markup).toContain("尚未設定");
    expect(markup).toContain("— 未設定 —");
    expect(markup).not.toContain("已設定");
    // `-stored` 是提示句的 id：沒有值就不該有那一行。
    expect(markup).not.toContain("-stored");
  });

  test("只有 schema 預設值不算「已設定」（secrets 裡沒有就是沒有）", () => {
    const markup = html({
      doc: doc(field({ key: "pw", label: "密碼", kind: "password", writeOnly: true, default: "廠商預設" })),
    });
    // 值不回填（`default` 也不該被當成「存過」），否則管理員會以為金鑰已經在了。
    expect(count(markup, "已設定")).toBe(0);
    expect(markup).toContain("尚未設定");
  });

  test("boolean 不能跟著說「留空不變更」：沒勾就是明確的 false", () => {
    const markup = html({
      doc: doc(field({ key: "flag", label: "開關", kind: "boolean", writeOnly: true })),
      presentSecrets: ["flag"],
    });
    expect(markup).toContain('id="cfg-flag-stored"');
    expect(markup).toContain("不勾＝關閉");
    // 勾選框沒有「留空」這種狀態，講成「留空不變更」會讓管理員以為不勾就維持原值。
    expect(markup).not.toContain("留空不變更");
  });
});

describe("writeOnly ＋ 必填：留空要真的能送出", () => {
  const REQUIRED = doc(
    field({ key: "pw", label: "密碼", kind: "password", writeOnly: true, required: true }),
  );

  test("還沒存過 → 標 required（讓瀏覽器先擋一次）", () => {
    expect(controlTag(html({ doc: REQUIRED }), "pw")).toContain("required");
  });

  test("已經存過 → 不標 required（否則「留空不變更」按不下去）", () => {
    const markup = html({ doc: REQUIRED, presentSecrets: ["pw"] });
    expect(controlTag(markup, "pw")).not.toContain("required");
    expect(markup).toContain("已設定（留空不變更）");
    // 必填的判定仍在伺服器端（`parseConfigValues()` 對沒存過的必填欄位照樣報錯）。
    expect(markup).toContain("*");
  });

  test("widget 欄位的必填也一起讓開", () => {
    const withWidget = doc(
      field({
        key: "blob",
        label: "額外設定",
        kind: "widget",
        widget: "json-editor@1",
        writeOnly: true,
        required: true,
      }),
    );
    expect(controlTag(html({ doc: withWidget }), "blob")).toContain("required");
    expect(controlTag(html({ doc: withWidget, presentSecrets: ["blob"] }), "blob")).not.toContain(
      "required",
    );
  });
});

describe("不是 writeOnly 的欄位不受影響", () => {
  test("一般欄位照樣顯示的值，不會多出「已設定」的說法", () => {
    const markup = html({
      doc: doc(
        field({ key: "host", label: "主機" }),
        field({
          key: "mode",
          label: "模式",
          kind: "select",
          options: [
            { value: "a", label: "甲" },
            { value: "b", label: "乙" },
          ],
        }),
        field({ key: "ssl", label: "使用 TLS", kind: "boolean" }),
      ),
      values: { host: "db.local", mode: "b", ssl: true },
    });
    expect(markup).toContain('value="db.local"');
    expect(markup).toContain("— 未設定 —");
    expect(markup).toContain('<option value="b" selected>乙</option>');
    expect(markup).toContain("checked");
    expect(markup).not.toContain("已設定");
    expect(markup).not.toContain("-stored");
  });

  test("一般必填欄位仍然標 required", () => {
    const markup = html({ doc: doc(field({ key: "host", label: "主機", required: true })) });
    expect(controlTag(markup, "host")).toContain("required");
  });
});

describe("x-options-source 用在「數字」欄位（v1.84 的維度）", () => {
  // 平台那一層只把 `x-options-source` 當「這格有候選值」，不看型別；畫面也一樣走
  // 動態選項那條路（文字框 ＋ 抓取鈕 ＋ 抓回來才出現的選單）。這裡釘住「可以」，
  // 免得哪天有人把判斷寫成「只有字串欄位才有抓取鈕」。
  test("未鎖定的 integer 欄位照樣畫出抓取鈕，而且帶的是自己的來源", () => {
    const markup = html({
      doc: doc(field({ key: "dimensions", label: "維度", kind: "integer", optionsFrom: "dimension" })),
      values: { dimensions: 1024 },
    });

    expect(markup).toContain("抓取選項");
    expect(markup).toContain("optionPicker(");
    expect(markup).toContain("dimension");
    // 值仍在表單裡（不是送不出去的 disabled 欄位），存檔才不會被當成清空。
    expect(controlTag(markup, "dimensions")).toContain('value="1024"');
  });
});
