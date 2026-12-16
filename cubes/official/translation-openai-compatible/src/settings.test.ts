/**
 * 這顆 cube 的行為（設定收斂 ＋ 翻譯插槽的兩條路）。
 *
 * 驗四件事：
 *
 *   1. 貼進來的端點／金鑰收斂成「送出去一定對」的樣子（跟 `official.ai.openai-compatible`
 *      是同一組貼法：多帶 `/chat/completions`、金鑰多帶 `Bearer `）。
 *   2. `schema` 說不出來的錯在**存檔時**擋下來（查詢字串、非 ASCII 金鑰、貼錯欄位）。
 *   3. `translate()` 的批次路：一次送多條、回 JSON 陣列、順序與長度對得上；模型
 *      不照約定（回散文、少一條）時**退回逐條**，不會整批失敗或錯位。
 *   4. 設定頁的 `options()`／`probe()` 真的能拿到模型清單、真的翻一句。
 */
import { describe, expect, test } from "bun:test";
import cube from "./index.ts";
import type { CubeContext, CubeSettingContext } from "@aicubes/cube-sdk";

function settingCtx(logs: string[] = []): CubeSettingContext {
  return {
    id: "official.translation.openai-compatible",
    version: "1.0.0",
    log: (...args: unknown[]) => logs.push(args.map((item) => String(item)).join(" ")),
  };
}

function createCtx(
  config: Record<string, unknown>,
  secrets: Record<string, string> = {},
  fetchImpl?: typeof fetch,
): CubeContext {
  return {
    id: "official.translation.openai-compatible",
    config,
    secrets,
    fetch: fetchImpl,
    log: () => {},
  };
}

/** 一次 `/chat/completions` 回應：把內容包成 OpenAI 的形狀。 */
function chatReply(content: string): Response {
  return new Response(JSON.stringify({ choices: [{ message: { content } }] }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

/** 記錄每一次請求的 URL 與 body，回傳依序的假回應。 */
function recorder(responses: (input: { url: string; body: any }) => Response) {
  const calls: { url: string; body: any }[] = [];
  const impl = (async (url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}"));
    const call = { url: String(url), body };
    calls.push(call);
    return responses(call);
  }) as unknown as typeof fetch;
  return { impl, calls };
}

const BASE_CONFIG = { baseUrl: "http://127.0.0.1:11434/v1", model: "translategemma:4b" };

describe("loadSetting()：資料庫那兩包 → 這顆 cube 看的形狀", () => {
  test("沒設定時給得出預設端點與空金鑰", () => {
    const flat = cube.loadSetting({ data: {}, secrets: {} }, settingCtx());
    expect(flat.baseUrl).toBe("https://api.openai.com/v1");
    expect(flat.apiKey).toBe("");
  });

  test("端點收斂：結尾斜線、誤貼的 /chat/completions 或 /completions、前後空白", () => {
    const cases: [string, string][] = [
      ["https://api.openai.com/v1/", "https://api.openai.com/v1"],
      ["https://api.openai.com/v1/chat/completions", "https://api.openai.com/v1"],
      ["https://api.openai.com/v1/completions/", "https://api.openai.com/v1"],
      ["  http://127.0.0.1:11434/v1/chat/completions  ", "http://127.0.0.1:11434/v1"],
    ];
    for (const [input, expected] of cases) {
      expect(cube.loadSetting({ data: { baseUrl: input }, secrets: {} }, settingCtx()).baseUrl).toBe(
        expected,
      );
    }
  });

  test("金鑰收斂：從標頭複製來的 Authorization／Bearer 前綴", () => {
    expect(
      cube.loadSetting({ data: {}, secrets: { apiKey: "Bearer sk-abc" } }, settingCtx()).apiKey,
    ).toBe("sk-abc");
    expect(
      cube.loadSetting({ data: {}, secrets: { apiKey: "Authorization: Bearer sk-abc\n" } }, settingCtx())
        .apiKey,
    ).toBe("sk-abc");
  });
});

describe("saveSetting()：schema 說不出來的錯在存檔時擋下來", () => {
  test("端點帶查詢字串／片段：擋下來並說明原因", () => {
    for (const baseUrl of ["https://api.openai.com/v1?x=1", "https://api.openai.com/v1#top"]) {
      const result = cube.saveSetting({ ...BASE_CONFIG, baseUrl }, settingCtx());
      expect(result.ok).toBe(false);
      expect(result.errors?.[0].key).toBe("baseUrl");
    }
  });

  test("金鑰含非 ASCII 字元（輸入法沒切回英文）：擋下來、指出第幾個字", () => {
    const result = cube.saveSetting({ ...BASE_CONFIG, apiKey: "sk-ㄉabc" }, settingCtx());
    expect(result.ok).toBe(false);
    expect(result.errors?.[0].key).toBe("apiKey");
    expect(result.errors?.[0].message).toContain("U+");
  });

  test("整格貼成網址（貼錯欄位）：擋下來", () => {
    const result = cube.saveSetting(
      { ...BASE_CONFIG, apiKey: "https://api.openai.com/v1" },
      settingCtx(),
    );
    expect(result.ok).toBe(false);
    expect(result.errors?.[0].message).toContain("網址");
  });

  test("完整路徑被收斂，並記一行 log；金鑰不進 data", () => {
    const logs: string[] = [];
    const result = cube.saveSetting(
      {
        ...BASE_CONFIG,
        baseUrl: "http://127.0.0.1:11434/v1/chat/completions",
        apiKey: "Bearer sk-abc",
      },
      settingCtx(logs),
    );
    expect(result.ok).toBe(true);
    expect(result.data?.baseUrl).toBe("http://127.0.0.1:11434/v1");
    expect(result.data).not.toHaveProperty("apiKey");
    expect(result.secrets).toEqual({ apiKey: "sk-abc" });
    expect(logs.join("\n")).toContain("收斂");
  });

  test("Ollama 這種不驗金鑰的端點：金鑰可以留空", () => {
    const result = cube.saveSetting({ ...BASE_CONFIG }, settingCtx());
    expect(result.ok).toBe(true);
    expect(result.secrets).toEqual({});
  });
});

describe("translate()：批次路", () => {
  test("一次送一批、回 JSON 陣列：順序與長度對得上，端點參數照設定", async () => {
    const { impl, calls } = recorder(() => chatReply('["Hello","World","Good morning"]'));
    const instance = await cube.create(
      createCtx({ ...BASE_CONFIG, apiKey: "sk-abc", temperature: 0, maxTokens: 512 }, { apiKey: "sk-abc" }, impl),
    );
    const result = await instance.translate({ texts: ["你好", "世界", "早安"], to: "en" });
    expect(result.translations).toEqual(["Hello", "World", "Good morning"]);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("http://127.0.0.1:11434/v1/chat/completions");
    expect(calls[0].body.model).toBe("translategemma:4b");
    expect(calls[0].body.temperature).toBe(0);
    expect(calls[0].body.stream).toBe(false);
    // 批次是把原文放在 JSON 陣列裡送出去，不是一條一條。
    expect(String(calls[0].body.messages[1].content)).toContain('["你好","世界","早安"]');
    expect(calls[0].body.max_tokens).toBeGreaterThanOrEqual(512);
    expect(calls[0].body.messages[0].content).toContain("JSON");
  });

  test("金鑰留空時不送 Authorization 標頭", async () => {
    let authorization: string | null | undefined = "not-called";
    const impl = (async (_url: string, init?: RequestInit) => {
      authorization = new Headers(init?.headers).get("authorization");
      return chatReply('["Hello"]');
    }) as unknown as typeof fetch;
    const instance = await cube.create(createCtx({ ...BASE_CONFIG }, {}, impl));
    await instance.translate({ texts: ["你好"], to: "en" });
    expect(authorization).toBeNull();
  });

  test("空白字串原樣回空白、且不送進請求", async () => {
    const { impl, calls } = recorder(() => chatReply('["Hello","Good morning"]'));
    const instance = await cube.create(createCtx({ ...BASE_CONFIG }, {}, impl));
    const result = await instance.translate({ texts: ["你好", "   ", "早安"], to: "en" });
    expect(result.translations).toEqual(["Hello", "   ", "Good morning"]);
    expect(calls).toHaveLength(1);
    expect(String(calls[0].body.messages[1].content)).toContain('["你好","早安"]');
  });

  test("超過 64 條：直接擋下來（平台本來就該分批）", async () => {
    const instance = await cube.create(createCtx({ ...BASE_CONFIG }, {}, (async () => chatReply("[]")) as unknown as typeof fetch));
    await expect(
      instance.translate({ texts: Array.from({ length: 65 }, (_, i) => `第 ${i} 句`), to: "en" }),
    ).rejects.toThrow("64");
  });

  test("沒有目標語言：擋下來，不是默默回原文", async () => {
    const instance = await cube.create(createCtx({ ...BASE_CONFIG }, {}, (async () => chatReply("[]")) as unknown as typeof fetch));
    await expect(instance.translate({ texts: ["你好"] })).rejects.toThrow("目標語言");
  });
});

describe("translate()：模型不照約定時退回逐條", () => {
  test("批次回了散文（不是 JSON）：逐條重翻，結果仍然一一對應", async () => {
    let call = 0;
    const { impl, calls } = recorder(() => {
      call += 1;
      // 第一次：不守約定的回答；之後：每次單條翻譯。
      return call === 1 ? chatReply("好的，以下是翻譯結果：Hello, World") : chatReply("Hello");
    });
    const instance = await cube.create(createCtx({ ...BASE_CONFIG }, {}, impl));
    const result = await instance.translate({ texts: ["你好", "世界"], to: "en" });
    expect(result.translations).toEqual(["Hello", "Hello"]);
    expect(calls).toHaveLength(3); // 1 次批次 + 2 次逐條
    expect(String(calls[1].body.messages[1].content)).toContain("你好");
  });

  test("批次少回一條：整批退回逐條，不會把譯文錯位塞進去", async () => {
    let call = 0;
    const { impl, calls } = recorder(() => {
      call += 1;
      return call === 1 ? chatReply('["Hello"]') : chatReply(`譯文${call}`);
    });
    const instance = await cube.create(createCtx({ ...BASE_CONFIG }, {}, impl));
    const result = await instance.translate({ texts: ["你好", "世界"], to: "en" });
    expect(result.translations).toEqual(["譯文2", "譯文3"]);
    expect(calls).toHaveLength(3);
  });

  test("逐條的答案會收掉 code fence 與整段外層引號", async () => {
    let call = 0;
    const { impl } = recorder(() => {
      call += 1;
      return call === 1
        ? chatReply("以下：")
        : chatReply('```text\n"你好"\n```');
    });
    const instance = await cube.create(createCtx({ ...BASE_CONFIG }, {}, impl));
    const result = await instance.translate({ texts: ["Hello"], to: "zh-Hant" });
    expect(result.translations).toEqual(["你好"]);
  });

  test("模型回了空字串：throw（不回原文假裝翻好）", async () => {
    const instance = await cube.create(
      createCtx({ ...BASE_CONFIG }, {}, (async () => chatReply('[""]')) as unknown as typeof fetch),
    );
    await expect(instance.translate({ texts: ["你好"], to: "en" })).rejects.toThrow(
      /沒有回覆譯文|沒有翻出東西/,
    );
  });

  test("端點回 500：throw 並帶狀態碼與提示", async () => {
    const impl = (async () => new Response("boom", { status: 500 })) as unknown as typeof fetch;
    const instance = await cube.create(createCtx({ ...BASE_CONFIG }, {}, impl));
    await expect(instance.translate({ texts: ["你好"], to: "en" })).rejects.toThrow("500");
  });
});

describe("languages()／options()／probe()", () => {
  test("languages() 回得出常見語言碼", async () => {
    const instance = await cube.create(createCtx({ ...BASE_CONFIG }, {}, (async () => chatReply("[]")) as unknown as typeof fetch));
    const { languages } = await instance.languages();
    for (const code of ["zh-Hant", "en", "ja", "ko", "fr", "de"]) {
      expect(languages).toContain(code);
    }
  });

  test("options('models')：OpenAI、Ollama、純陣列三種形狀都解析得出來", async () => {
    const shapes = [
      { data: [{ id: "b" }, { id: "a" }] },
      { models: [{ name: "m2" }, { name: "m1" }] },
      ["z", "y"],
    ];
    for (const shape of shapes) {
      const impl = (async () =>
        new Response(JSON.stringify(shape), {
          status: 200,
          headers: { "content-type": "application/json" },
        })) as unknown as typeof fetch;
      const options = await cube.options!(createCtx({ baseUrl: BASE_CONFIG.baseUrl }, {}, impl), "models");
      expect(Array.isArray(options)).toBe(true);
      expect((options as { value: string }[]).length).toBe(2);
    }
  });

  test("probe()：真的翻一句，譯文留著數字就算成功", async () => {
    const impl = (async () => chatReply("The server returned a 502 error.")) as unknown as typeof fetch;
    const result = (await cube.probe!(createCtx({ ...BASE_CONFIG }, {}, impl))) as {
      ok: boolean;
      details?: { label: string; value: string }[];
    };
    expect(result.ok).toBe(true);
    expect(result.details?.some((item) => item.label === "譯文")).toBe(true);
  });

  test("probe()：模型照抄原文或譯文還是中文 → 失敗（不是「連得上就算過」）", async () => {
    const echo = (async () => chatReply("伺服器回傳 502 錯誤。")) as unknown as typeof fetch;
    const result = (await cube.probe!(createCtx({ ...BASE_CONFIG }, {}, echo))) as {
      ok: boolean;
      reason?: string;
    };
    expect(result.ok).toBe(false);
  });

  test("probe()：端點回 401 → 失敗並提示金鑰被拒", async () => {
    const impl = (async () => new Response("nope", { status: 401 })) as unknown as typeof fetch;
    const result = (await cube.probe!(createCtx({ ...BASE_CONFIG }, { apiKey: "sk-bad" }, impl))) as {
      ok: boolean;
      reason?: string;
    };
    expect(result.ok).toBe(false);
    expect(result.reason).toContain("401");
  });
});
