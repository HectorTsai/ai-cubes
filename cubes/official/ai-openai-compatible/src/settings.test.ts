/**
 * 這顆 cube 的設定收斂（`loadSetting()`／`saveSetting()`）。
 *
 * 為什麼是這顆 cube 的測試而不是平台的：這兩個方法的重點就是「**每顆 cube 自己決定**
 * 它的設定長什麼樣子」—— 平台只保管兩包、只認 schema 的 key。所以它們的行為只能
 * 在這裡驗，平台的測試（`apps/ai-cubes/src/services/cube-runtime*.test.ts`）用的是
 * 假 cube，驗的是「約定有沒有被遵守」。
 *
 * 這裡驗的三件事：
 *
 *   1. 貼進來的端點／金鑰被收斂成「送出去一定對」的樣子（多一個斜線、少一個前綴都算）
 *   2. schema 說不出來的錯在**存檔時**就擋下來（不是等到執行時 404／401）
 *   3. 存進去的 -> 讀出來的 -> 執行時用的，是同一個值（round trip）
 */
import { describe, expect, test } from "bun:test";
import cube from "./index.ts";
import type { CubeContext, CubeSettingContext } from "@aicubes/cube-sdk";

/** `loadSetting()`／`saveSetting()` 的環境（平台只給這三個欄位）。 */
function settingCtx(logs: string[] = []): CubeSettingContext {
  return {
    id: "official.ai.openai-compatible",
    version: "2.2.0",
    log: (...args: unknown[]) => logs.push(args.map((item) => String(item)).join(" ")),
  };
}

/** `create()` 的環境：`fetch` 由測試自己給（cube 用的是 `ctx.fetch ?? fetch`）。 */
function createCtx(
  config: Record<string, unknown>,
  secrets: Record<string, string> = {},
  fetchImpl?: typeof fetch,
): CubeContext {
  return { id: "official.ai.openai-compatible", config, secrets, fetch: fetchImpl, log: () => {} };
}

/** 一個假的端點回應：`chat/completions` 的最小可用形狀。 */
function completion(body: Record<string, unknown> = {}): Response {
  return new Response(
    JSON.stringify({
      choices: [{ message: { content: "pong" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 1, completion_tokens: 1 },
      ...body,
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

describe("loadSetting()：資料庫那兩包 → 這顆 cube 看的形狀", () => {
  test("沒設定時給得出完整的預設形狀（端點、空金鑰、空 extraBody）", () => {
    const flat = cube.loadSetting({ data: {}, secrets: {} }, settingCtx());
    expect(flat.baseUrl).toBe("https://api.openai.com/v1");
    expect(flat.apiKey).toBe("");
    expect(flat.extraBody).toEqual({});
  });

  test("secrets 蓋過 data 的同名 key（金鑰只可能在 secrets 那一包）", () => {
    const flat = cube.loadSetting(
      { data: { model: "gpt-4.1-mini", apiKey: "舊的" }, secrets: { apiKey: "sk-new" } },
      settingCtx(),
    );
    expect(flat.model).toBe("gpt-4.1-mini");
    expect(flat.apiKey).toBe("sk-new");
  });

  test("端點收斂：結尾斜線、誤貼的 /chat/completions、前後空白", () => {
    const cases: [string, string][] = [
      ["https://api.openai.com/v1/", "https://api.openai.com/v1"],
      ["https://api.openai.com/v1///", "https://api.openai.com/v1"],
      ["  https://api.openai.com/v1/chat/completions  ", "https://api.openai.com/v1"],
      ["http://127.0.0.1:11434/v1/chat/completions/", "http://127.0.0.1:11434/v1"],
      ["https://proxy.example/openai/", "https://proxy.example/openai"],
      ["", "https://api.openai.com/v1"],
    ];
    for (const [stored, expected] of cases) {
      const flat = cube.loadSetting({ data: { baseUrl: stored }, secrets: {} }, settingCtx());
      expect(flat.baseUrl).toBe(expected);
    }
  });

  test("金鑰收斂：從標頭複製來的 Bearer／Authorization 前綴與換行", () => {
    const cases: [string, string][] = [
      ["  sk-abc  ", "sk-abc"],
      ["Bearer sk-abc", "sk-abc"],
      ["bearer   sk-abc", "sk-abc"],
      ["Authorization: Bearer sk-abc", "sk-abc"],
      ["Authorization:sk-abc", "sk-abc"],
      ["\n sk-abc \n", "sk-abc"],
    ];
    for (const [stored, expected] of cases) {
      const flat = cube.loadSetting({ data: {}, secrets: { apiKey: stored } }, settingCtx());
      expect(flat.apiKey).toBe(expected);
    }
  });

  test("extraBody 兩種來源都認：物件原樣、JSON 字串解析（舊版留下的）", () => {
    const asObject = cube.loadSetting(
      { data: { extraBody: { top_k: 20 } }, secrets: {} },
      settingCtx(),
    );
    expect(asObject.extraBody).toEqual({ top_k: 20 });

    const asString = cube.loadSetting(
      { data: { extraBody: '{"reasoning_effort":"low"}' }, secrets: {} },
      settingCtx(),
    );
    expect(asString.extraBody).toEqual({ reasoning_effort: "low" });
  });

  test("extraBody 壞掉：退回空物件並留一行 log，不是讓整顆 cube 掛掉", () => {
    const logs: string[] = [];
    const flat = cube.loadSetting(
      { data: { extraBody: "{壞掉的" }, secrets: {} },
      settingCtx(logs),
    );
    expect(flat.extraBody).toEqual({});
    expect(logs.join("\n")).toContain("額外請求參數");
  });

  test("schema 沒宣告的 key 原樣留著（cube 自己塞的衍生值不能被吃掉）", () => {
    const flat = cube.loadSetting(
      { data: { model: "m", lastProbeVersion: "2026-11-28" }, secrets: {} },
      settingCtx(),
    );
    expect(flat.lastProbeVersion).toBe("2026-11-28");
  });
});

describe("saveSetting()：存檔時就把 schema 說不出來的錯擋下來", () => {
  test("正常存檔：端點收斂、金鑰進 secrets、data 是完整狀態且沒有 apiKey", () => {
    const result = cube.saveSetting(
      {
        baseUrl: "  https://api.openai.com/v1/  ",
        apiKey: "Bearer sk-abc",
        model: "gpt-4.1-mini",
        temperature: 0.7,
        maxTokens: 4096,
        extraBody: { reasoning_effort: "low" },
        lastProbeVersion: "v1",
      },
      settingCtx(),
    );

    expect(result.ok).toBe(true);
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-4.1-mini",
      temperature: 0.7,
      maxTokens: 4096,
      extraBody: { reasoning_effort: "low" },
      lastProbeVersion: "v1",
    });
    // 金鑰只在加密那一包，`data` 裡連空字串都不留。
    expect(result.data?.apiKey).toBeUndefined();
    expect(result.secrets).toEqual({ apiKey: "sk-abc" });
  });

  test("端點貼了完整路徑：收斂成可用的值（並記一行 log）", () => {
    const logs: string[] = [];
    const result = cube.saveSetting(
      { baseUrl: "https://api.openai.com/v1/chat/completions", apiKey: "sk-a", model: "m" },
      settingCtx(logs),
    );
    expect(result.ok).toBe(true);
    expect(result.data?.baseUrl).toBe("https://api.openai.com/v1");
    expect(logs.join("\n")).toContain("/chat/completions");
  });

  test("端點帶查詢字串：擋下來（接上 /chat/completions 之後查詢字串會吃掉路徑）", () => {
    const result = cube.saveSetting(
      { baseUrl: "https://api.openai.com/v1?api-version=2024-02-01", apiKey: "sk-a", model: "m" },
      settingCtx(),
    );
    expect(result.ok).toBe(false);
    expect(result.errors?.[0]?.key).toBe("baseUrl");
    expect(result.errors?.[0]?.message).toContain("查詢字串");
  });

  test("金鑰中間有空白／換行：擋下來（這是貼到兩行，不是金鑰長這樣）", () => {
    const result = cube.saveSetting(
      { baseUrl: "https://api.openai.com/v1", apiKey: "sk-abc sk-def", model: "m" },
      settingCtx(),
    );
    expect(result.ok).toBe(false);
    expect(result.errors?.[0]?.key).toBe("apiKey");
  });

  test("金鑰那一格貼成網址：擋下來並說出該填在哪一格", () => {
    const result = cube.saveSetting(
      { baseUrl: "https://api.openai.com/v1", apiKey: "https://api.openai.com/v1", model: "m" },
      settingCtx(),
    );
    expect(result.ok).toBe(false);
    expect(result.errors?.[0]?.message).toContain("「API 端點」");
  });

  test("extraBody 寫了平台自己帶的欄位：一次列出全部，不讓它靜靜失效", () => {
    const result = cube.saveSetting(
      {
        baseUrl: "https://api.openai.com/v1",
        apiKey: "sk-a",
        model: "m",
        extraBody: { temperature: 0.1, messages: [], top_k: 20 },
      },
      settingCtx(),
    );
    expect(result.ok).toBe(false);
    const message = result.errors?.[0]?.message ?? "";
    expect(message).toContain("temperature");
    expect(message).toContain("messages");
    expect(message).not.toContain("top_k");
  });

  test("extraBody 不是 JSON：擋下來", () => {
    const result = cube.saveSetting(
      { baseUrl: "https://api.openai.com/v1", apiKey: "sk-a", model: "m", extraBody: "{壞掉" },
      settingCtx(),
    );
    expect(result.ok).toBe(false);
    expect(result.errors?.[0]?.message).toContain("不是合法 JSON");
  });

  test("多個問題一次列完（不是遇到第一個就回）", () => {
    const result = cube.saveSetting(
      {
        baseUrl: "https://api.openai.com/v1?x=1",
        apiKey: "Sk-Abc\n下一行",
        model: "m",
        extraBody: { stream: true },
      },
      settingCtx(),
    );
    expect(result.ok).toBe(false);
    expect(result.errors?.map((item) => item.key)).toEqual(["baseUrl", "apiKey", "extraBody"]);
  });

  test("沒有金鑰時不亂寫 secrets（空字串不是「一把空的金鑰」）", () => {
    const result = cube.saveSetting(
      { baseUrl: "https://api.openai.com/v1", model: "m" },
      settingCtx(),
    );
    expect(result.ok).toBe(true);
    expect(result.secrets).toEqual({});
  });
});

describe("round trip：存檔 → 讀回 → 執行", () => {
  test("存進去的值就是讀出來的值（設定頁顯示的端點＝實際會呼叫的端點）", () => {
    const saved = cube.saveSetting(
      { baseUrl: "https://api.openai.com/v1/chat/completions/", apiKey: "Bearer sk-abc", model: "gpt-4.1-mini" },
      settingCtx(),
    );
    expect(saved.ok).toBe(true);
    const flat = cube.loadSetting(
      { data: saved.data ?? {}, secrets: saved.secrets ?? {} },
      settingCtx(),
    );
    expect(flat.baseUrl).toBe("https://api.openai.com/v1");
    expect(flat.apiKey).toBe("sk-abc");
  });

  test("create() 用的是收斂後的值：URL 不重複、標頭不重複 Bearer", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fakeFetch = ((url: string, init: RequestInit) => {
      calls.push({ url, init });
      return Promise.resolve(completion());
    }) as unknown as typeof fetch;

    const instance = await cube.create(
      createCtx(
        // 故意餵「沒收斂」的形狀：模擬沒有經過 loadSetting() 的呼叫端
        { baseUrl: "https://api.openai.com/v1/", model: "gpt-4.1-mini", extraBody: { top_k: 5 } },
        { apiKey: "Bearer sk-abc" },
        fakeFetch,
      ),
    );
    await instance.chat({ messages: [{ role: "user", content: "ping" }] });

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://api.openai.com/v1/chat/completions");
    const headers = calls[0].init.headers as Record<string, string>;
    expect(headers.authorization).toBe("Bearer sk-abc");
    const body = JSON.parse(String(calls[0].init.body));
    expect(body.top_k).toBe(5);
    expect(body.model).toBe("gpt-4.1-mini");
  });

  test("probe() 的「端點」那一列顯示的是收斂後的值", async () => {
    const fakeFetch = (() => Promise.resolve(completion())) as unknown as typeof fetch;
    const result = (await cube.probe(
      createCtx(
        { baseUrl: "https://api.openai.com/v1/chat/completions", model: "gpt-4.1-mini" },
        { apiKey: "Bearer sk-abc" },
        fakeFetch,
      ),
    )) as { ok: boolean; details: { label: string; value: string }[] };
    expect(result.ok).toBe(true);
    expect(result.details.find((item) => item.label === "端點")?.value).toBe("https://api.openai.com/v1");
  });
});
