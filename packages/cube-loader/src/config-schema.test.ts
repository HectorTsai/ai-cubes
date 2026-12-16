/**
 * `parseConfigValues()` 的存放位置：`writeOnly` 決定值去 `secrets` 還是
 * `config_json`，**跟欄位型別無關**（平台規劃書 §4.4／§4.12）。
 *
 * 這裡守的是一個「畫面上看不出來」的錯：`writeOnly` 的判定以前排在
 * `boolean`／`number`／`select`／`widget` 之後，那四種型別的值會被型別分支先接走、
 * 寫進明文的 `config_json`，而表單照樣顯示「已設定（看起來加密了）」、也不報錯。
 * 使用者 2026-11-28 定案：「之後肯定會有不是 password 但是需要寫入 secrets」——
 * 所以界線是 `writeOnly`，不是 `format`，也不是型別。
 */

import { describe, expect, test } from "bun:test";
import type { CubeManifest } from "@aicubes/shared";
import { parseConfigSchema } from "./config-schema";
import type { ConfigSchemaDoc } from "./config-schema";
import { parseConfigValues } from "./config-schema";

/** `parseConfigSchema()` 只用到 `name`（標題的預設值），其餘欄位與這裡無關。 */
const manifest = { name: "測試 Cube", id: "official.test.writeonly" } as CubeManifest;

function docOf(properties: Record<string, unknown>, required: string[] = []): ConfigSchemaDoc {
  return parseConfigSchema({ type: "object", properties, required }, manifest);
}

function parse(
  doc: ConfigSchemaDoc,
  raw: Record<string, unknown>,
  existing: Record<string, unknown> = {},
  presentSecrets: string[] = [],
) {
  return parseConfigValues(doc, { raw, existing, presentSecrets });
}

describe("writeOnly：值一律進加密的 secrets，不看型別", () => {
  const schema = {
    plainToken: { type: "string", writeOnly: true },
    pemKey: { type: "string", format: "textarea", writeOnly: true },
    loopback: { type: "string", format: "uri", writeOnly: true },
    numericPin: { type: "number", writeOnly: true },
    intPin: { type: "integer", writeOnly: true },
    region: { type: "string", enum: ["us", "eu"], writeOnly: true },
    enabled: { type: "boolean", writeOnly: true },
    creds: { type: "object", "x-widget": "json-editor@1", writeOnly: true },
  };
  const raw = {
    plainToken: "tok_live_123",
    pemKey: "-----BEGIN KEY-----\nabc\n-----END KEY-----",
    loopback: "http://127.0.0.1:8080/v1",
    numericPin: "9999",
    intPin: "42",
    region: "eu",
    enabled: "1",
    creds: '{"user":"u","pass":"p"}',
  };

  test("八種型別全部進 secrets，config_json 一個都不留", () => {
    const parsed = parse(docOf(schema), raw);

    expect(parsed.errors).toEqual([]);
    expect(Object.keys(parsed.secrets).sort()).toEqual(Object.keys(schema).sort());
    expect(Object.keys(parsed.config)).toEqual([]);
  });

  test("值一律字串化（secrets 的型別是 Record<string, string>）", () => {
    const parsed = parse(docOf(schema), raw);

    expect(parsed.secrets.numericPin).toBe("9999");
    expect(parsed.secrets.intPin).toBe("42");
    expect(parsed.secrets.enabled).toBe("true");
    // 物件用 JSON，不是 `[object Object]`。
    expect(JSON.parse(parsed.secrets.creds)).toEqual({ user: "u", pass: "p" });
  });

  test("剛打的值會回填到 values（測試連線重畫整頁時不吃掉它）", () => {
    const parsed = parse(docOf(schema), raw);

    expect(parsed.values.plainToken).toBe("tok_live_123");
    expect(parsed.values.numericPin).toBe(9999);
    expect(parsed.values.enabled).toBe(true);
  });

  test("沒宣告 writeOnly 的欄位照舊進 config（不能因為這個修正把一般值搬走）", () => {
    const parsed = parse(
      docOf({
        baseUrl: { type: "string", format: "uri" },
        retries: { type: "number" },
        label: { type: "string", enum: ["a", "b"] },
        extra: { type: "object", "x-widget": "json-editor@1" },
      }),
      { baseUrl: "http://127.0.0.1:1/v1", retries: "3", label: "b", extra: '{"k":1}' },
    );

    expect(parsed.errors).toEqual([]);
    expect(Object.keys(parsed.secrets)).toEqual([]);
    expect(parsed.config).toEqual({
      baseUrl: "http://127.0.0.1:1/v1",
      retries: 3,
      label: "b",
      extra: { k: 1 },
    });
  });
});

describe("writeOnly 的驗證照舊（只有落點不同）", () => {
  test("number 不是數字：報錯，不會因為 writeOnly 就被靜靜收下", () => {
    const parsed = parse(docOf({ pin: { type: "number", writeOnly: true } }), { pin: "abc" });

    expect(parsed.errors).toEqual(["「pin」必須是數字"]);
    expect(parsed.secrets).toEqual({});
  });

  test("integer 不是整數、超出 min／max：各自的錯誤", () => {
    const doc = docOf({ pin: { type: "integer", writeOnly: true, minimum: 1, maximum: 10 } });

    expect(parse(doc, { pin: "1.5" }).errors).toEqual(["「pin」必須是整數"]);
    expect(parse(doc, { pin: "11" }).errors).toEqual(["「pin」不能大於 10"]);
    expect(parse(doc, { pin: "0" }).errors).toEqual(["「pin」不能小於 1"]);
  });

  test("select 不在 enum 裡：報錯", () => {
    const doc = docOf({ region: { type: "string", enum: ["us", "eu"], writeOnly: true } });

    expect(parse(doc, { region: "jp" }).errors).toEqual(["「region」必須是 us、eu 其中一個"]);
    expect(parse(doc, { region: "jp" }).secrets).toEqual({});
  });

  test("widget 不是合法 JSON、或不是物件／陣列：報錯", () => {
    const doc = docOf({ creds: { type: "object", "x-widget": "json-editor@1", writeOnly: true } });

    expect(parse(doc, { creds: "{oops" }).errors[0]).toContain("不是合法 JSON");
    expect(parse(doc, { creds: '"just a string"' }).errors).toEqual([
      "「creds」必須是 JSON 物件或陣列，現在是字串",
    ]);
  });

  test("url 不是 http(s)：報錯", () => {
    const doc = docOf({ hook: { type: "string", format: "uri", writeOnly: true } });

    expect(parse(doc, { hook: "ftp://example.com/x" }).errors).toEqual([
      "「hook」必須是 http(s) 網址",
    ]);
  });
});

describe("writeOnly 留空＝不變更（表單不回填，沒重打就是不換）", () => {
  test("已存過就不算缺，required 也不報錯", () => {
    const doc = docOf({ apiKey: { type: "string", format: "password", writeOnly: true } }, [
      "apiKey",
    ]);

    const parsed = parse(doc, { apiKey: "" }, {}, ["apiKey"]);

    expect(parsed.errors).toEqual([]);
    expect(parsed.secrets).toEqual({});
  });

  test("沒存過就是必填錯誤", () => {
    const doc = docOf({ apiKey: { type: "string", format: "password", writeOnly: true } }, [
      "apiKey",
    ]);

    expect(parse(doc, { apiKey: "" }).errors).toEqual(["「apiKey」必填"]);
  });

  test("數值型的必填金鑰也適用同一條規則", () => {
    const doc = docOf({ pin: { type: "number", writeOnly: true } }, ["pin"]);

    expect(parse(doc, { pin: "" }).errors).toEqual(["「pin」必填"]);
    expect(parse(doc, { pin: "" }, {}, ["pin"]).errors).toEqual([]);
  });

  test("留空會把 config_json 裡的同名舊明文清掉（不會兩邊都留著）", () => {
    const doc = docOf({ pin: { type: "number", writeOnly: true } });

    const parsed = parse(doc, { pin: "" }, { pin: 1234 });

    expect(parsed.secrets).toEqual({});
    expect(parsed.config).toEqual({});
  });
});

describe("非必填的數字欄位留空＝沒有這個值（不是 0）", () => {
  test("留空不報錯、也不會留下 0 或空字串", () => {
    const doc = docOf({ dimensions: { type: "integer", minimum: 64, maximum: 8192 } });

    const parsed = parse(doc, { dimensions: "" });

    expect(parsed.errors).toEqual([]);
    // 「沒有值」與「值是 0」在執行時完全是兩件事：前者＝自動，後者會送到端點。
    expect("dimensions" in parsed.config).toBe(false);
  });

  test("留空會把舊值清掉（要回到「自動」就是把這一格清空）", () => {
    const doc = docOf({ dimensions: { type: "integer", minimum: 64, maximum: 8192 } });

    expect(parse(doc, { dimensions: "  " }, { dimensions: 1024 }).config).toEqual({});
  });
});

/**
 * `maxItems`（v2.11.16）：陣列欄位最多幾項，畫面上用它決定「什麼時候停下來」。
 *
 * 平台不自己加限制，也不替 cube 猜：這個數字寫在 schema 裡，只有作者知道為什麼。
 * 沒宣告就是 `null`＝**不限**（v2.11.17 起設定頁寫「數量不限」，程式碼插槽的
 * `fallbackModels` 就是這一種）。寫錯（負數、小數、字串）時當作沒有上限 ——
 * 讓 cube 的 `saveSetting()` 去講，平台不要用一個看不懂的數字擋人。
 */
describe("maxItems：讀得到、寫錯就當沒有", () => {
  test("合法的 maxItems 進 ConfigField（畫面的「最多 4 個」來自這裡）", () => {
    const doc = docOf({
      models: { type: "array", "x-widget": "json-editor@1", maxItems: 4, items: { type: "string" } },
    });
    expect(doc.fields[0]?.maxItems).toBe(4);
  });

  test("沒有宣告＝null（不是 0：0 會被畫面讀成「一個都不能排」）", () => {
    const doc = docOf({ models: { type: "array", "x-widget": "json-editor@1" } });
    expect(doc.fields[0]?.maxItems).toBeNull();
  });

  test("負數／小數／字串都當作沒有上限", () => {
    const doc = docOf({
      a: { type: "array", "x-widget": "json-editor@1", maxItems: -1 },
      b: { type: "array", "x-widget": "json-editor@1", maxItems: 2.5 },
      c: { type: "array", "x-widget": "json-editor@1", maxItems: "4" },
    });
    expect(doc.fields.map((field) => field.maxItems)).toEqual([null, null, null]);
  });
});
