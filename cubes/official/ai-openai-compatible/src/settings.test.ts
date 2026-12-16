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
    version: "2.2.1",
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
    expect(result.errors?.[0]?.message).toContain("空白或換行");
  });

  test("金鑰有非英文字元（注音、全形、emoji）：擋下來並指出第幾個字", () => {
    const cases: [string, string][] = [
      ["ㄉ22abc", "第 1 個字"],
      ["ｓｋ-abc", "第 1 個字"],
      ["sk-😀", "第 4 個字"],
    ];
    for (const [apiKey, position] of cases) {
      const result = cube.saveSetting(
        { baseUrl: "https://api.openai.com/v1", apiKey, model: "m" },
        settingCtx(),
      );
      expect(result.ok).toBe(false);
      expect(result.errors?.[0]?.key).toBe("apiKey");
      // 講清楚是哪一個字：使用者才不用逐字猜「金鑰哪裡不對」。
      expect(result.errors?.[0]?.message).toContain(position);
    }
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

/**
 * 金鑰打錯一個字時，四個入口（存檔、抓模型、測試、執行）都要說同一句人話。
 *
 * 以前金鑰裡有注音符號時，`fetch` 會拋 `Header 'Authorization' has invalid value`
 * —— 設定頁只把這句話原樣貼在紅字裡，看起來像平台的 bug，實際上是「金鑰打錯」。
 */
describe("金鑰放不進 HTTP 標頭：每個入口都先講清楚", () => {
  const brokenKey = "ㄉ22abc";

  test("options()（抓模型）：丟出「第幾個字」而不是 Bun 的原始錯誤", async () => {
    const ctx = createCtx({ baseUrl: "https://api.openai.com/v1" }, { apiKey: brokenKey });
    await expect(cube.options(ctx, "models")).rejects.toThrow(/第 1 個字/);
  });

  test("probe()（測試設定）：回 ok:false，理由同一句", async () => {
    const result = (await cube.probe(
      createCtx({ baseUrl: "https://api.openai.com/v1", model: "m" }, { apiKey: brokenKey }),
    )) as { ok: boolean; reason: string };
    expect(result.ok).toBe(false);
    expect(result.reason).toContain("第 1 個字");
  });

  test("create()（真的去執行）：建立時就丟，不是等使用者送出訊息才失敗", async () => {
    await expect(
      cube.create(createCtx({ baseUrl: "https://api.openai.com/v1", model: "m" }, { apiKey: brokenKey })),
    ).rejects.toThrow(/第 1 個字/);
  });

  test("正常金鑰：options() 把 data[].id 去重排序後回成選項", async () => {
    const urls: string[] = [];
    const fakeFetch = ((url: string) => {
      urls.push(String(url));
      return Promise.resolve(
        new Response(JSON.stringify({ data: [{ id: "b-model" }, { id: "a-model" }, { id: "a-model" }] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    }) as unknown as typeof fetch;
    const options = (await cube.options(
      createCtx({ baseUrl: "https://api.openai.com/v1/" }, { apiKey: "Bearer sk-abc" }, fakeFetch),
      "models",
    )) as { value: string; label: string }[];

    expect(urls).toEqual(["https://api.openai.com/v1/models"]);
    expect(options).toEqual([
      { value: "a-model", label: "a-model" },
      { value: "b-model", label: "b-model" },
    ]);
  });
});

/** 一份「能力偵測結果」；`forConfig` 預設對上 createCtx 的 baseUrl／model／extraBody。 */
function capabilityProfile(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    probedAt: 1,
    forConfig: { baseUrl: "https://api.example.com/v1", model: "m", extraBody: {} },
    reasoning: true,
    defaultThinking: true,
    enable: true,
    disable: true,
    efforts: [],
    ...overrides,
  };
}

/** 抓一次 `create()` 之後的 chat 請求 body（端點回什麼不重要）。 */
async function requestBodyFor(
  config: Record<string, unknown>,
  reasoning?: "none" | "low" | "medium" | "high",
): Promise<Record<string, unknown>> {
  let body: Record<string, unknown> = {};
  const fetchImpl = (async (_url: string, init: RequestInit) => {
    body = JSON.parse(String(init.body)) as Record<string, unknown>;
    return completion();
  }) as unknown as typeof fetch;
  const instance = await cube.create(createCtx(config, { apiKey: "ollama" }, fetchImpl));
  await instance.chat({
    messages: [{ role: "user", content: "hi" }],
    ...(reasoning ? { reasoning } : {}),
  });
  return body;
}

describe("插槽請求的推理強度（v1.96）", () => {
  async function bodyFor(
    config: Record<string, unknown>,
    reasoning?: "none" | "low" | "medium" | "high",
  ) {
    let body: Record<string, unknown> = {};
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      body = JSON.parse(String(init.body)) as Record<string, unknown>;
      return completion();
    }) as unknown as typeof fetch;
    const instance = await cube.create(createCtx(config, { apiKey: "sk-test" }, fetchImpl));
    await instance.chat({
      messages: [{ role: "user", content: "hi" }],
      ...(reasoning ? { reasoning } : {}),
    });
    return body;
  }

  test("有 profile、只認開關：none／low → 關，medium／high → 開", async () => {
    const config = {
      baseUrl: "https://api.example.com/v1",
      model: "m",
      extraBody: {},
      _capabilities: capabilityProfile(),
    };
    expect((await bodyFor(config, "none")).chat_template_kwargs).toEqual({ enable_thinking: false });
    expect((await bodyFor(config, "low")).chat_template_kwargs).toEqual({ enable_thinking: false });
    expect((await bodyFor(config, "medium")).chat_template_kwargs).toEqual({ enable_thinking: true });
    expect((await bodyFor(config, "high")).chat_template_kwargs).toEqual({ enable_thinking: true });
  });

  test("支援分級：直接送 reasoning_effort；none 退到最低等級", async () => {
    const config = {
      baseUrl: "https://api.example.com/v1",
      model: "m",
      extraBody: {},
      // 這個模型可以分級、但沒有「完全關閉」的開關：none 要退到最低等級。
      _capabilities: capabilityProfile({ efforts: ["low", "medium", "high"], disable: false }),
    };
    expect((await bodyFor(config, "low")).reasoning_effort).toBe("low");
    expect((await bodyFor(config, "medium")).reasoning_effort).toBe("medium");
    expect((await bodyFor(config, "high")).reasoning_effort).toBe("high");
    expect((await bodyFor(config, "none")).reasoning_effort).toBe("low");
  });

  test("非推理模型：任何等級都不送思考參數", async () => {
    const config = {
      baseUrl: "https://api.example.com/v1",
      model: "m",
      extraBody: {},
      _capabilities: capabilityProfile({
        reasoning: false,
        defaultThinking: false,
        enable: false,
        disable: false,
      }),
    };
    for (const level of ["none", "low", "medium", "high"] as const) {
      const body = await bodyFor(config, level);
      expect(body.chat_template_kwargs).toBeUndefined();
      expect(body.reasoning_effort).toBeUndefined();
    }
  });

  test("沒有 profile（或指紋不符）：不送任何推理參數", async () => {
    const base = { baseUrl: "https://api.example.com/v1", model: "m", extraBody: {} };
    expect((await bodyFor(base, "none")).chat_template_kwargs).toBeUndefined();
    const stale = { ...base, model: "other", _capabilities: capabilityProfile() };
    expect((await bodyFor(stale, "high")).chat_template_kwargs).toBeUndefined();
    expect((await bodyFor(stale, "high")).reasoning_effort).toBeUndefined();
  });

  test("沒帶 reasoning 時用 defaultReasoning", async () => {
    const config = {
      baseUrl: "https://api.example.com/v1",
      model: "m",
      extraBody: {},
      defaultReasoning: "none",
      _capabilities: capabilityProfile(),
    };
    const body = await bodyFor(config);
    expect(body.chat_template_kwargs).toEqual({ enable_thinking: false });
  });

  test("extraBody 已經有 chat_template_kwargs：關思考只多一個鍵，不把其他設定吃掉", async () => {
    const extraBody = { chat_template_kwargs: { custom: "keep" }, top_k: 20 };
    const config = {
      baseUrl: "https://api.example.com/v1",
      model: "m",
      extraBody,
      _capabilities: capabilityProfile({
        forConfig: { baseUrl: "https://api.example.com/v1", model: "m", extraBody },
      }),
    };
    const body = await bodyFor(config, "none");
    expect(body.chat_template_kwargs).toEqual({ custom: "keep", enable_thinking: false });
    expect(body.top_k).toBe(20);
  });

  test("Ollama 型 profile（只認 reasoning_effort）：none 送 reasoning_effort，不送 chat_template_kwargs", async () => {
    const config = {
      baseUrl: "https://api.example.com/v1",
      model: "m",
      extraBody: {},
      _capabilities: capabilityProfile({ disableVia: ["reasoning_effort"] }),
    };
    const body = await bodyFor(config, "none");
    expect(body.reasoning_effort).toBe("none");
    expect(body.chat_template_kwargs).toBeUndefined();
  });

  test("兩種關法都有效：兩個參數一起送（不認得的端點會忽略）", async () => {
    const config = {
      baseUrl: "https://api.example.com/v1",
      model: "m",
      extraBody: {},
      _capabilities: capabilityProfile({
        disableVia: ["reasoning_effort", "chat_template_kwargs"],
      }),
    };
    const body = await bodyFor(config, "none");
    expect(body.reasoning_effort).toBe("none");
    expect(body.chat_template_kwargs).toEqual({ enable_thinking: false });
  });

  test("有對照表就照它送：關 none、低 low、中 high、高 xhigh（Qwen4 的形狀）", async () => {
    const config = {
      baseUrl: "https://api.example.com/v1",
      model: "m",
      extraBody: {},
      _capabilities: capabilityProfile({
        mapping: { none: "none", low: "low", medium: "high", high: "xhigh" },
        // 舊欄位故意留著：對照表優先，不應該回頭用 efforts 的四級換算。
        efforts: ["low", "medium", "high"],
      }),
    };
    expect((await bodyFor(config, "none")).reasoning_effort).toBe("none");
    expect((await bodyFor(config, "low")).reasoning_effort).toBe("low");
    expect((await bodyFor(config, "medium")).reasoning_effort).toBe("high");
    expect((await bodyFor(config, "high")).reasoning_effort).toBe("xhigh");
    // 對照表上的值是「只有 reasoning_effort」：不要偷偷多送 chat_template_kwargs。
    expect((await bodyFor(config, "high")).chat_template_kwargs).toBeUndefined();
  });
});

describe("capabilities()：用行為偵測推理能力", () => {
  function probeFetch(options: { ignoreEffort?: boolean } = {}) {
    return (async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      const kwargs = (body.chat_template_kwargs ?? {}) as Record<string, unknown>;
      const effort = String(body.reasoning_effort ?? "");
      if (kwargs.enable_thinking === false) {
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: "594" }, finish_reason: "stop" }],
            usage: { prompt_tokens: 1, completion_tokens: 3 },
          }),
          { headers: { "content-type": "application/json" } },
        );
      }
      const words =
        options.ignoreEffort || !effort ? 400 : effort === "low" ? 80 : effort === "medium" ? 240 : 500;
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: { content: "594", reasoning_content: "想 ".repeat(words) },
              finish_reason: "stop",
            },
          ],
          usage: { prompt_tokens: 1, completion_tokens: words + 3 },
        }),
        { headers: { "content-type": "application/json" } },
      );
    }) as unknown as typeof fetch;
  }

  test("只認開關的模型：reasoning=true、disable=true、efforts=[]", async () => {
    const result = (await cube.capabilities!(
      createCtx(
        { baseUrl: "https://api.example.com/v1", model: "m", extraBody: {} },
        { apiKey: "sk-test" },
        probeFetch({ ignoreEffort: true }),
      ),
    )) as { ok: boolean; profile?: Record<string, unknown> };
    expect(result.ok).toBe(true);
    expect(result.profile?.reasoning).toBe(true);
    expect(result.profile?.disable).toBe(true);
    expect(result.profile?.efforts).toEqual([]);
  });

  /** Ollama 型端點：`chat_template_kwargs` 被忽略，只有 `reasoning_effort:"none"` 關得掉。 */
  function ollamaStyleFetch() {
    return (async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      const effort = String(body.reasoning_effort ?? "");
      if (effort === "none") {
        return completion({ choices: [{ message: { content: "594" }, finish_reason: "stop" }] });
      }
      const words = effort === "low" ? 80 : effort === "medium" ? 240 : effort === "high" ? 500 : 400;
      return new Response(
        JSON.stringify({
          choices: [
            { message: { content: "594", reasoning_content: "想 ".repeat(words) }, finish_reason: "stop" },
          ],
          usage: { prompt_tokens: 1, completion_tokens: words + 3 },
        }),
        { headers: { "content-type": "application/json" } },
      );
    }) as unknown as typeof fetch;
  }

  test("Ollama 型端點：記下 disableVia=reasoning_effort，執行時也只送它", async () => {
    const base = { baseUrl: "http://127.0.0.1:11434/v1", model: "qwen3.5:2b", extraBody: {} };
    const result = (await cube.capabilities!(
      createCtx(base, { apiKey: "ollama" }, ollamaStyleFetch()),
    )) as { ok: boolean; profile?: Record<string, unknown> };
    expect(result.ok).toBe(true);
    expect(result.profile?.disable).toBe(true);
    expect(result.profile?.disableVia).toEqual(["reasoning_effort"]);

    const body = await requestBodyFor({ ...base, _capabilities: result.profile }, "none");
    expect(body.reasoning_effort).toBe("none");
    expect(body.chat_template_kwargs).toBeUndefined();
  });

  test("兩種關法都有效：disableVia 兩個都記", async () => {
    const both = (async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      const kwargs = (body.chat_template_kwargs ?? {}) as Record<string, unknown>;
      const effort = String(body.reasoning_effort ?? "");
      if (kwargs.enable_thinking === false || effort === "none") {
        return completion({ choices: [{ message: { content: "594" }, finish_reason: "stop" }] });
      }
      const words = effort === "low" ? 80 : effort === "medium" ? 240 : effort === "high" ? 500 : 400;
      return new Response(
        JSON.stringify({
          choices: [
            { message: { content: "594", reasoning_content: "想 ".repeat(words) }, finish_reason: "stop" },
          ],
          usage: { prompt_tokens: 1, completion_tokens: words + 3 },
        }),
        { headers: { "content-type": "application/json" } },
      );
    }) as unknown as typeof fetch;
    const result = (await cube.capabilities!(
      createCtx(
        { baseUrl: "https://api.example.com/v1", model: "m", extraBody: {} },
        { apiKey: "sk-test" },
        both,
      ),
    )) as { ok: boolean; profile?: Record<string, unknown> };
    expect(result.ok).toBe(true);
    expect(result.profile?.disableVia).toEqual(["reasoning_effort", "chat_template_kwargs"]);
  });

  test("分級對照表：中→high、高→xhigh（Qwen4 實測的形狀；medium 被忽略不該當成 medium）", async () => {
    const qwen4Like = (async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      const kwargs = (body.chat_template_kwargs ?? {}) as Record<string, unknown>;
      const effort = String(body.reasoning_effort ?? "");
      if (kwargs.enable_thinking === false || effort === "none") {
        return completion({ choices: [{ message: { content: "53865251" }, finish_reason: "stop" }] });
      }
      // 實測：預設（不帶參數）127、low 57、minimal／medium／high 都是 127（被忽略）、
      // xhigh 162。medium 與預設同分 → 對照表不該寫一個沒有作用的 medium。
      const words = effort === "low" ? 57 : effort === "xhigh" ? 162 : 127;
      return new Response(
        JSON.stringify({
          choices: [
            { message: { content: "53865251", reasoning_content: "想 ".repeat(words) }, finish_reason: "stop" },
          ],
          usage: { prompt_tokens: 1, completion_tokens: words + 3 },
        }),
        { headers: { "content-type": "application/json" } },
      );
    }) as unknown as typeof fetch;
    const result = (await cube.capabilities!(
      createCtx(
        { baseUrl: "https://api.example.com/v1", model: "qwen4", extraBody: {} },
        { apiKey: "sk-test" },
        qwen4Like,
      ),
    )) as { ok: boolean; profile?: Record<string, unknown> };
    expect(result.ok).toBe(true);
    expect(result.profile?.mapping).toEqual({
      none: "none",
      low: "low",
      medium: "high",
      high: "xhigh",
    });
    const summary = (result.profile?.summary ?? []) as string[];
    expect(summary.join("／")).toContain("對照表：關 none／低 low／中 high／高 xhigh");
  });

  test("有分級的模型：efforts 會列出真的有差的三級", async () => {
    const result = (await cube.capabilities!(
      createCtx(
        { baseUrl: "https://api.example.com/v1", model: "m", extraBody: {} },
        { apiKey: "sk-test" },
        probeFetch(),
      ),
    )) as { ok: boolean; profile?: Record<string, unknown> };
    expect(result.ok).toBe(true);
    expect(result.profile?.efforts).toEqual(["low", "medium", "high"]);
  });

  test("正常會思考的模型：建議預設 medium", async () => {
    const result = (await cube.capabilities!(
      createCtx(
        { baseUrl: "https://api.example.com/v1", model: "m", extraBody: {} },
        { apiKey: "sk-test" },
        probeFetch({ ignoreEffort: true }),
      ),
    )) as { ok: boolean; profile?: Record<string, unknown> };
    expect(result.profile?.reasoning).toBe(true);
    expect(result.profile?.recommendedDefault).toBe("medium");
  });

  test("想太久（探測逾時）：建議預設 none，不是 medium", async () => {
    // 實際踩到的：Sage-A1.5-Loom 開著思考時，首字那一步 1024 個 token 全在想、
    // 一個答案字都沒吐。這時建議 medium 等於建議它繼續慢 —— 建議值要改成 none。
    const slow = (async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      if (body.reasoning_effort === "high") {
        const error = new Error("The operation was aborted due to timeout");
        error.name = "TimeoutError";
        throw error;
      }
      if ((body.chat_template_kwargs as Record<string, unknown> | undefined)?.enable_thinking === false) {
        return completion({ choices: [{ message: { content: "594" }, finish_reason: "stop" }] });
      }
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: "594", reasoning_content: "想 ".repeat(400) }, finish_reason: "stop" }],
          usage: { prompt_tokens: 1, completion_tokens: 403 },
        }),
        { headers: { "content-type": "application/json" } },
      );
    }) as unknown as typeof fetch;
    const result = (await cube.capabilities!(
      createCtx({ baseUrl: "https://api.example.com/v1", model: "m", extraBody: {} }, { apiKey: "sk-test" }, slow),
    )) as { ok: boolean; profile?: Record<string, unknown> };
    expect(result.ok).toBe(true);
    expect(result.profile?.recommendedDefault).toBe("none");
    const summary = (result.profile?.summary ?? []) as string[];
    expect(summary.join("／")).toContain("想太久");
    expect(summary.join("／")).toContain("建議預設 none");
  });

  test("基準探測逾時（想太久）：降成 128 token 有界重試，profile 還是建立得起來", async () => {
    // 實際踩到的（2026-12-06，n305 的 qwen3.5:2b）：不帶參數會一路想到 1024 個
    // token，20 秒內回不來 → 整個偵測失敗，連「關思考」都存不進去。改成逾時就
    // 降成 128 token 重試：吃滿 128、沒有答案，就等於「預設就在想」。
    const calls: Record<string, unknown>[] = [];
    const slowDefault = (async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      calls.push(body);
      if (String(body.reasoning_effort ?? "") === "none") {
        return completion({ choices: [{ message: { content: "561" }, finish_reason: "stop" }] });
      }
      if (Number(body.max_tokens) > 128) {
        const error = new Error("The operation was aborted due to timeout");
        error.name = "TimeoutError";
        throw error;
      }
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: "" }, finish_reason: "length" }],
          usage: { prompt_tokens: 31, completion_tokens: 128 },
        }),
        { headers: { "content-type": "application/json" } },
      );
    }) as unknown as typeof fetch;
    const result = (await cube.capabilities!(
      createCtx(
        { baseUrl: "http://127.0.0.1:11434/v1", model: "qwen3.5:2b", extraBody: {} },
        { apiKey: "ollama" },
        slowDefault,
      ),
    )) as { ok: boolean; profile?: Record<string, unknown> };
    expect(result.ok).toBe(true);
    expect(result.profile?.reasoning).toBe(true);
    expect(result.profile?.defaultThinking).toBe(true);
    expect(result.profile?.disable).toBe(true);
    expect(result.profile?.disableVia).toEqual(["reasoning_effort"]);
    // 太慢就不取樣分級；也只能建議 none。
    expect(result.profile?.efforts).toEqual([]);
    expect(result.profile?.recommendedDefault).toBe("none");
    const summary = (result.profile?.summary ?? []) as string[];
    expect(summary.join("／")).toContain("太慢");
    expect(summary.join("／")).toContain("建議預設 none");
    expect((result.profile?.evidence as Record<string, unknown>)?.boundedRetry).toBe(true);
    // 分級取樣整個跳過，`chat_template_kwargs` 也不必試（reasoning_effort 已關得掉）。
    expect(
      calls.some((body) => ["low", "medium", "high"].includes(String(body.reasoning_effort ?? ""))),
    ).toBe(false);
    expect(calls.some((body) => "chat_template_kwargs" in body)).toBe(false);
  });

  test("非推理模型：reasoning=false，建議預設 none", async () => {
    const fetchImpl = (async () => completion()) as unknown as typeof fetch;
    const result = (await cube.capabilities!(
      createCtx(
        { baseUrl: "https://api.example.com/v1", model: "m", extraBody: {} },
        { apiKey: "sk-test" },
        fetchImpl,
      ),
    )) as { ok: boolean; profile?: Record<string, unknown> };
    expect(result.ok).toBe(true);
    expect(result.profile?.reasoning).toBe(false);
    expect(result.profile?.recommendedDefault).toBe("none");
  });
});
