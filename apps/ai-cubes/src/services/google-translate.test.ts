/**
 * Google 翻譯 provider 的契約：
 *
 * - **失敗要丟錯**，不能把原文當譯文回傳（測試平台會把它當成模型答案）。
 * - **多段回應要接起來**（一次翻譯會被切成很多句）。
 * - **語言碼要對照**（`zh-Hant` → `zh-TW`）。
 * - **同一個請求第二次走快取**，不再打端點。
 * - **暫時性錯誤會重試**，`400` 這種不會。
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  TranslationError,
  clearTranslationCache,
  googleLanguageCode,
  translateText,
  translateToMany,
} from "./google-translate";

/** 假的 `translate_a/single` 回應：`[[[譯文段, 原文], …], null, "偵測語言"]`。 */
function body(segments: string[], detected = "zh-TW"): unknown {
  return [segments.map((segment) => [segment, segment, null, null]), null, detected];
}

interface Call {
  url: string;
}

const originalFetch = globalThis.fetch;

let calls: Call[] = [];

/** 把 fetch 換成一個照腳本回應的假函式；回傳每次被呼叫的 URL。 */
function stubFetch(respond: (url: URL, index: number) => Response | Promise<Response>): void {
  calls = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    calls.push({ url: url.toString() });
    return respond(url, calls.length - 1);
  }) as unknown as typeof fetch;
}

function json(value: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => value } as unknown as Response;
}

beforeEach(() => {
  clearTranslationCache();
  calls = [];
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("語言碼", () => {
  test("zh-Hant → zh-TW、zh-Hans → zh-CN，其餘原樣送", () => {
    expect(googleLanguageCode("zh-Hant")).toBe("zh-TW");
    expect(googleLanguageCode("zh-Hans")).toBe("zh-CN");
    expect(googleLanguageCode("en")).toBe("en");
    expect(googleLanguageCode("haw")).toBe("haw");
    expect(googleLanguageCode("  ja  ")).toBe("ja");
  });

  test("空字串擋下來，不送請求", () => {
    expect(() => googleLanguageCode("  ")).toThrow(TranslationError);
  });
});

describe("翻一段文字", () => {
  test("多段回應照順序接起來（只取第一段會把後面的句子丟掉）", async () => {
    stubFetch(() => json(body(["會議於明天", "上午 9:30 開始。"])));
    const result = await translateText({ text: "The meeting starts.", target: "zh-Hant" });
    expect(result.text).toBe("會議於明天上午 9:30 開始。");
    expect(result.detected).toBe("zh-TW");
    expect(result.cached).toBe(false);
  });

  test("送出去的參數：client=gtx、sl=auto、tl 對照過、不帶 tk", async () => {
    stubFetch(() => json(body(["popoki hiamoe"])));
    await translateText({ text: "貓在睡覺", target: "haw" });
    const url = new URL(calls[0].url);
    expect(url.searchParams.get("client")).toBe("gtx");
    expect(url.searchParams.get("sl")).toBe("auto");
    expect(url.searchParams.get("tl")).toBe("haw");
    expect(url.searchParams.get("q")).toBe("貓在睡覺");
    expect(url.searchParams.has("tk")).toBe(false);
  });

  test("來源等於目標：直接回原文，不打端點", async () => {
    stubFetch(() => json(body(["不該被呼叫"])));
    const result = await translateText({ text: "貓在睡覺", target: "zh-Hant", source: "zh-Hant" });
    expect(result.text).toBe("貓在睡覺");
    expect(calls).toHaveLength(0);
  });

  test("同樣的請求第二次走快取", async () => {
    stubFetch(() => json(body(["cat sleeping"])));
    const first = await translateText({ text: "貓在睡覺", target: "en" });
    const second = await translateText({ text: "貓在睡覺", target: "en" });
    expect(first.cached).toBe(false);
    expect(second.cached).toBe(true);
    expect(second.text).toBe("cat sleeping");
    expect(calls).toHaveLength(1);
  });
});

describe("失敗一律丟錯", () => {
  test("HTTP 500 重試兩次後丟錯，而且不會把原文回傳", async () => {
    stubFetch(() => json({}, 500));
    await expect(translateText({ text: "貓在睡覺", target: "en" })).rejects.toThrow(TranslationError);
    // 第一次 + 兩次重試。
    expect(calls).toHaveLength(3);
  });

  test("429 之後成功：重試救回來，結果是新的", async () => {
    stubFetch((_url, index) => (index === 0 ? json({}, 429) : json(body(["cat sleeping"]))));
    const result = await translateText({ text: "貓在睡覺", target: "en", timeoutMs: 1000 });
    expect(result.text).toBe("cat sleeping");
    expect(calls).toHaveLength(2);
  });

  test("400 不重試（重試一百次也一樣）", async () => {
    stubFetch(() => json({}, 400));
    await expect(translateText({ text: "貓在睡覺", target: "xx" })).rejects.toThrow(TranslationError);
    expect(calls).toHaveLength(1);
  });

  test("回應不是預期形狀：丟錯，不是默默地回空字串", async () => {
    stubFetch(() => json({ error: "unexpected" }));
    await expect(translateText({ text: "貓在睡覺", target: "en" })).rejects.toThrow(TranslationError);
  });

  test("空白譯文算失敗（不能拿空字串去比對）", async () => {
    stubFetch(() => json(body(["   "])));
    await expect(translateText({ text: "貓在睡覺", target: "en" })).rejects.toThrow(TranslationError);
  });

  test("沒有文字就擋下，不送請求", async () => {
    stubFetch(() => json(body(["x"])));
    await expect(translateText({ text: "   ", target: "en" })).rejects.toThrow(TranslationError);
    expect(calls).toHaveLength(0);
  });
});

describe("一次翻成多個語言", () => {
  test("一個語言失敗不影響其他語言", async () => {
    stubFetch((url) => (url.searchParams.get("tl") === "nso" ? json({}, 500) : json(body(["ok"]))));
    const results = await translateToMany("貓在睡覺", ["en", "nso"]);
    expect(results).toHaveLength(2);
    expect(results[0]).toMatchObject({ target: "en", text: "ok" });
    expect(results[1].target).toBe("nso");
    expect(results[1].text).toBeUndefined();
    expect(results[1].error).toContain("HTTP 500");
  });
});
