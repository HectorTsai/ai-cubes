/**
 * 程式碼插槽的後端（`official.coder.openai-compatible`）的行為測試。
 *
 * 為什麼是這顆 cube 的測試而不是平台的：插槽動作 `run("generate")` 是**這顆 cube
 * 自己**的介面（`coder` 沒有路由層契約，走的是 `loadSlotCube()` → `run()` 那條路），
 * 它的重點是「提示詞怎麼組、回來的字怎麼收斂」。平台那邊（`tools/coder.test.ts`）
 * 驗的是「叫不動時講什麼、成功時回什麼」。
 *
 * 這裡驗的四件事：
 *   1. `generate` 把需求與限制組成提示詞，並**剝掉模型愛加的 ``` 圍籬**
 *   2. 呼叫端寫錯（缺 prompt、不支援的 action）時丟出看得懂的錯，不要回空字串
 *   3. 端點壞掉（401／500／空內容）時訊息帶得足夠診斷
 *   4. 設定貼進來的端點與金鑰被收斂（`/chat/completions`、結尾斜線、`Bearer `）
 */
import { describe, expect, test } from "bun:test";
import cube from "./index.ts";
import type { CubeContext } from "@aicubes/cube-sdk";

/** `create()` 的環境：`fetch` 由測試自己給（cube 用的是 `ctx.fetch ?? fetch`）。 */
function createCtx(
  config: Record<string, unknown> = {},
  secrets: Record<string, string> = { apiKey: "sk-test" },
  fetchImpl?: typeof fetch,
): CubeContext {
  return {
    id: "official.coder.openai-compatible",
    config: { baseUrl: "https://api.example.com/v1", model: "qwen3-coder", ...config },
    secrets,
    fetch: fetchImpl,
    log: () => {},
  };
}

function completion(content: string, body: Record<string, unknown> = {}): Response {
  return new Response(
    JSON.stringify({
      model: "qwen3-coder",
      choices: [{ message: { content }, finish_reason: "stop" }],
      usage: { prompt_tokens: 12, completion_tokens: 34 },
      ...body,
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

/** 拿到 `run()`，順便記下這次送出去的請求內容。 */
async function instanceOf(fetchImpl: typeof fetch, config: Record<string, unknown> = {}) {
  const ctx = createCtx(config, { apiKey: "sk-test" }, fetchImpl);
  const instance = (await cube.create?.(ctx)) as {
    run: (
      action: string,
      payload?: unknown,
    ) => Promise<{
      text: string;
      model?: string;
      usage: { completionTokens: number };
      attempts?: { model: string; ok: boolean; reason?: string }[];
    }>;
  };
  return instance;
}

function bodyOf(init: RequestInit | undefined): Record<string, unknown> {
  return JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
}

describe("run('generate')：插槽動作", () => {
  test("需求＋限制組成提示詞，回來的程式碼直接可用", async () => {
    // 用物件而不是 `let seen = null`：TS 不會追蹤閉包裡的賦值，會把型別縮成 never。
    const seen: { url?: string; init?: RequestInit } = {};
    const http = (async (url: string, init?: RequestInit) => {
      seen.url = url;
      seen.init = init;
      return completion("<svg><polyline points='0,190 66.67,110 133.33,170 200,130'/></svg>");
    }) as unknown as typeof fetch;

    const instance = await instanceOf(http);
    const result = await instance.run("generate", {
      task: "折線圖",
      prompt: "4 個資料點 10、90、30、70，只輸出 <svg>",
      constraints: ["viewBox 固定 0 0 200 200"],
    });

    expect(result.text.startsWith("<svg>")).toBe(true);
    expect(seen.url).toBe("https://api.example.com/v1/chat/completions");
    const body = bodyOf(seen.init);
    expect(body.model).toBe("qwen3-coder");
    const messages = body.messages as { role: string; content: string }[];
    expect(messages[0]?.role).toBe("system");
    // 系統提示詞的重點：只回程式碼、不要圍籬（這兩句是踩過的坑）。
    expect(messages[0]?.content).toContain("只輸出");
    expect(messages[0]?.content).toContain("圍籬");
    expect(messages[1]?.content).toContain("任務：折線圖");
    expect(messages[1]?.content).toContain("4 個資料點");
    expect(messages[1]?.content).toContain("- viewBox 固定 0 0 200 200");
  });

  test("模型用 ``` 包起來時要剝掉（貼進檔案才不會是語法錯誤）", async () => {
    const http = (async () =>
      completion('```svg\n<svg viewBox="0 0 10 10"></svg>\n```')) as unknown as typeof fetch;
    const instance = await instanceOf(http);
    const result = await instance.run("generate", { prompt: "畫一個正方形" });
    expect(result.text).toBe('<svg viewBox="0 0 10 10"></svg>');
  });

  test("中間的圍籬不動（只剝整段被包住的那一層）", async () => {
    const code = "說明：\n```js\nconsole.log(1)\n```";
    const http = (async () => completion(code)) as unknown as typeof fetch;
    const instance = await instanceOf(http);
    const result = await instance.run("generate", { prompt: "寫一段說明" });
    expect(result.text).toBe(code);
  });

  test("不支援的 action 要丟錯，不要安靜地回空字串", async () => {
    const instance = await instanceOf((async () => completion("x")) as unknown as typeof fetch);
    await expect(instance.run("chat", { prompt: "hi" })).rejects.toThrow(/不支援的動作：chat/);
  });

  test("缺 prompt 時講清楚要什麼", async () => {
    const instance = await instanceOf((async () => completion("x")) as unknown as typeof fetch);
    await expect(instance.run("generate", { task: "折線圖" })).rejects.toThrow(/需要 prompt/);
  });

  test("沒有 API Key 時給得出「去哪裡填」", async () => {
    const ctx = createCtx({}, {});
    const instance = (await cube.create?.(ctx)) as { run: (a: string, p?: unknown) => Promise<unknown> };
    await expect(instance.run("generate", { prompt: "x" })).rejects.toThrow(/API Key/);
  });

  test("端點回非 200 時訊息帶狀態碼與端點內容", async () => {
    const http = (async () =>
      new Response("model not found", { status: 404 })) as unknown as typeof fetch;
    const instance = await instanceOf(http);
    await expect(instance.run("generate", { prompt: "x" })).rejects.toThrow(/404.*model not found/);
  });

  test("回空內容時不要假裝成功", async () => {
    const http = (async () => completion("")) as unknown as typeof fetch;
    const instance = await instanceOf(http);
    await expect(instance.run("generate", { prompt: "x" })).rejects.toThrow(/空內容/);
  });
});

describe("換模型重試（v1.1.0 的 fallbackModels）", () => {
  /** 依序回不同的結果，並記下每次請求的 model／body。 */
  function scriptedFetch(script: ((body: Record<string, unknown>) => Response)[]) {
    const bodies: Record<string, unknown>[] = [];
    const http = (async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      bodies.push(body);
      const step = script[Math.min(bodies.length - 1, script.length - 1)]!;
      return step(body);
    }) as unknown as typeof fetch;
    return { http, bodies, models: () => bodies.map((body) => String(body.model)) };
  }

  test("主模型 500 時換下一個模型，回傳的是成功的那一個", async () => {
    const { http, models } = scriptedFetch([
      () => new Response("upstream boom", { status: 500 }),
      () => completion("<svg/>", { model: "deepseek-v3" }),
    ]);
    const instance = await instanceOf(http, { fallbackModels: ["deepseek-v3"] });
    const result = await instance.run("generate", { prompt: "畫一張圖" });

    expect(models()).toEqual(["qwen3-coder", "deepseek-v3"]);
    expect(result.text).toBe("<svg/>");
    expect(result.model).toBe("deepseek-v3");
    // attempts 是「試過誰」：失敗的也要在，否則呼叫端不知道換過模型。
    expect(result.attempts?.map((attempt) => attempt.ok)).toEqual([false, true]);
    expect(result.attempts?.[0]?.reason).toContain("500");
  });

  test("金鑰被拒（401）不換模型：換了也一樣，直接說清楚", async () => {
    const { http, models } = scriptedFetch([() => new Response("invalid api key", { status: 401 })]);
    const instance = await instanceOf(http, { fallbackModels: ["deepseek-v3"] });
    await expect(instance.run("generate", { prompt: "x" })).rejects.toThrow(/401/);
    expect(models()).toEqual(["qwen3-coder"]);
  });

  test("輸出被長度上限截斷時換模型，並把 max_tokens 放大、帶上叮嚀", async () => {
    const { http, bodies } = scriptedFetch([
      // `finish_reason: "length"` 要放在 choices[0] 裡（`completion()` 的覆寫是頂層，
      // 放進去會變成一個端點看不懂的欄位）。
      () =>
        new Response(
          JSON.stringify({
            model: "qwen3-coder",
            choices: [{ message: { content: "<svg>被切一半" }, finish_reason: "length" }],
            usage: { prompt_tokens: 5, completion_tokens: 1000 },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      () => completion("<svg/>"),
    ]);
    const instance = await instanceOf(http, { fallbackModels: ["slow-thinker"], maxTokens: 1000 });
    const result = await instance.run("generate", { prompt: "一張很長的圖" });

    expect(result.text).toBe("<svg/>");
    // 截斷是「這一個模型的輸出空間不夠」：不放大就只是換個模型再截一次。
    expect(Number(bodies[0]?.max_tokens)).toBe(1000);
    expect(Number(bodies[1]?.max_tokens)).toBe(1500);
    // 上一輪的失敗要回饋給下一個模型，否則它不知道該更精簡。
    const messages = bodies[1]?.messages as { content: string }[];
    expect(messages[1]?.content).toContain("截斷");
  });

  test("端點壞掉（503）不是模型的錯：不把失敗原因塞進提示詞", async () => {
    const { http, bodies } = scriptedFetch([
      () => new Response("upstream down", { status: 503 }),
      () => completion("<svg/>"),
    ]);
    const instance = await instanceOf(http, { fallbackModels: ["deepseek-v3"] });
    await instance.run("generate", { prompt: "畫圖" });
    const messages = bodies[1]?.messages as { content: string }[];
    expect(messages[1]?.content).toBe("畫圖");
  });

  test("全部模型都失敗時，錯誤訊息列出每一個的原因", async () => {
    const { http } = scriptedFetch([() => new Response("upstream down", { status: 503 })]);
    const instance = await instanceOf(http, { fallbackModels: ["slow-thinker"] });
    const failure = instance.run("generate", { prompt: "x" });
    await expect(failure).rejects.toThrow(/2 個模型都失敗/);
    await expect(failure).rejects.toThrow(/- qwen3-coder：程式碼端點回應 503/);
    await expect(failure).rejects.toThrow(/- slow-thinker：程式碼端點回應 503/);
  });

  test("呼叫端指定 models 時以它為準，不混入設定的主模型與備援", async () => {
    const { http, models } = scriptedFetch([() => completion("<svg/>", { model: "cheap-model" })]);
    const instance = await instanceOf(http, { fallbackModels: ["deepseek-v3"] });
    const result = await instance.run("generate", { prompt: "x", models: ["cheap-model"] });
    expect(models()).toEqual(["cheap-model"]);
    expect(result.model).toBe("cheap-model");
  });

  test("設定把主模型也寫進備援時只打一次（去重）", async () => {
    const { http, models } = scriptedFetch([() => completion("<svg/>")]);
    const instance = await instanceOf(http, { fallbackModels: ["qwen3-coder", "deepseek-v3"] });
    await instance.run("generate", { prompt: "x" });
    expect(models()).toEqual(["qwen3-coder"]);
  });

  test("備援排 6 個也不截斷（v1.2.1）：依序全試，順序就是排的順序", async () => {
    const fallbacks = ["m1", "m2", "m3", "m4", "m5", "m6"];
    const { http, models } = scriptedFetch([() => new Response("boom", { status: 500 })]);
    const instance = await instanceOf(http, { fallbackModels: fallbacks });
    await expect(instance.run("generate", { prompt: "x" })).rejects.toThrow(/7 個模型都失敗/);
    expect(models()).toEqual(["qwen3-coder", ...fallbacks]);
  });
});

describe("備援鏈上每一項自己的思考等級（v1.2.2）", () => {
  /** 一份對照表（形狀照真的 profile：中＝high、高＝xhigh）。 */
  function profileOf(model: string, overrides: Record<string, unknown> = {}) {
    return {
      probedAt: 1796901309337,
      forConfig: { baseUrl: "https://api.example.com/v1", model, extraBody: {} },
      reasoning: true,
      defaultThinking: true,
      enable: true,
      disable: true,
      disableVia: ["reasoning_effort", "chat_template_kwargs"],
      mapping: { none: "none", low: "low", medium: "high", high: "xhigh" },
      efforts: ["low", "medium", "high"],
      ...overrides,
    };
  }

  function scriptedFetch() {
    const bodies: Record<string, unknown>[] = [];
    const http = (async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      bodies.push(body);
      // 一律 500：要的是「每一個都試過」的請求內容，不是成功的結果。
      return new Response("boom", { status: 500 });
    }) as unknown as typeof fetch;
    return { http, bodies, models: () => bodies.map((body) => String(body.model)) };
  }

  test("同一顆模型、不同等級＝兩次嘗試（去重只去「同顆同級」）", async () => {
    const { http, bodies, models } = scriptedFetch();
    const instance = await instanceOf(http, {
      model: "Qwen4-35B-A3B-Loom",
      defaultReasoning: "none",
      _capabilities: profileOf("Qwen4-35B-A3B-Loom"),
      fallbackModels: [{ model: "Qwen4-35B-A3B-Loom", reasoning: "medium" }, "gpt-oss"],
    });
    await expect(instance.run("generate", { prompt: "x" })).rejects.toThrow(/3 個模型都失敗/);
    expect(models()).toEqual(["Qwen4-35B-A3B-Loom", "Qwen4-35B-A3B-Loom", "gpt-oss"]);
    // 第一段關思考、第二段同一顆想一下：等級是這一項自己的，不是主模型那一格。
    expect(bodies.map((body) => body.reasoning_effort)).toEqual(["none", "high", "none"]);
  });

  test("備援那一顆有自己的對照表時用它自己的（_capabilitiesByModel）", async () => {
    const { http, bodies } = scriptedFetch();
    const instance = await instanceOf(http, {
      model: "Qwen4-35B-A3B-Loom",
      defaultReasoning: "none",
      _capabilities: profileOf("Qwen4-35B-A3B-Loom"),
      // 另一顆量到的表：它的「中」是 low，不是 Qwen4 的 high。
      _capabilitiesByModel: {
        "gpt-oss-120b-GGUF": profileOf("gpt-oss-120b-GGUF", {
          mapping: { none: "none", low: "low", medium: "low", high: "medium" },
        }),
      },
      fallbackModels: [{ model: "gpt-oss-120b-GGUF", reasoning: "medium" }],
    });
    await expect(instance.run("generate", { prompt: "x" })).rejects.toThrow(/2 個模型都失敗/);
    expect(bodies.map((body) => body.reasoning_effort)).toEqual(["none", "low"]);
  });

  test("沒量過表的備援：沒指定等級就沿用主模型那一組，指定了就不送（不拿 A 的表翻 B）", async () => {
    const { http, bodies } = scriptedFetch();
    const instance = await instanceOf(http, {
      model: "Qwen4-35B-A3B-Loom",
      defaultReasoning: "none",
      _capabilities: profileOf("Qwen4-35B-A3B-Loom"),
      fallbackModels: ["never-tested", { model: "never-tested-either", reasoning: "high" }],
    });
    await expect(instance.run("generate", { prompt: "x" })).rejects.toThrow(/3 個模型都失敗/);
    // 沒指定等級＝「跟主模型一樣關思考」，沿用主模型那一組（v1.2.1 的行為）。
    expect(bodies[1]?.reasoning_effort).toBe("none");
    // 指定了等級卻沒有那一顆的表：什麼都不送，總比拿 Qwen4 的表亂翻好。
    expect(bodies[2]?.reasoning_effort).toBeUndefined();
    expect(bodies[2]?.chat_template_kwargs).toBeUndefined();
  });

  test("saveSetting：收 {model, reasoning}、同顆同級去重、主模型的同級去掉", async () => {
    const result = (await cube.saveSetting?.({
      baseUrl: "https://api.example.com/v1",
      apiKey: "sk-test",
      model: "primary",
      defaultReasoning: "none",
      fallbackModels: [
        // 主模型、同一級（none）＝重複，去掉。
        { model: "primary", reasoning: "none" },
        // 主模型、另一級＝真的會多試一次，留著。
        { model: "primary", reasoning: "medium" },
        "a",
        { model: "a" },
        { model: "b", reasoning: "low" },
        { model: "b", reasoning: "low" },
      ],
    })) as { ok: boolean; data?: Record<string, unknown> };
    expect(result.ok).toBe(true);
    expect(result.data?.fallbackModels).toEqual([
      { model: "primary", reasoning: "medium" },
      "a",
      { model: "b", reasoning: "low" },
    ]);
  });

  test("思考等級拼錯要擋下來（不要靜默當成沿用主模型）", async () => {
    const result = (await cube.saveSetting?.({
      baseUrl: "https://api.example.com/v1",
      apiKey: "sk-test",
      model: "primary",
      defaultReasoning: "none",
      fallbackModels: [{ model: "x", reasoning: "middle" }],
    })) as { ok: boolean; errors?: { key?: string; message: string }[] };
    expect(result.ok).toBe(false);
    expect(result.errors?.[0]?.key).toBe("fallbackModels");
    expect(result.errors?.[0]?.message).toContain("none／low／medium／high");
  });

  test("loadSetting：沒帶等級的寫回純字串（舊設定看起來沒被改過）", async () => {
    const values = await cube.loadSetting?.({
      data: {
        baseUrl: "https://api.example.com/v1",
        model: "primary",
        fallbackModels: ["a", { model: "b", reasoning: "high" }],
      },
      secrets: { apiKey: "sk-test" },
    });
    expect(values?.fallbackModels).toEqual(["a", { model: "b", reasoning: "high" }]);
  });
});

describe("設定收斂（loadSetting／saveSetting）", () => {
  test("貼了 /chat/completions 或結尾斜線的端點會被收乾淨", async () => {
    const result = await cube.saveSetting?.({
      baseUrl: "https://api.example.com/v1/chat/completions",
      apiKey: "Bearer sk-test",
      model: "qwen3-coder",
      temperature: 0.2,
      maxTokens: 8192,
    });
    expect(result?.ok).toBe(true);
    expect(result?.data?.baseUrl).toBe("https://api.example.com/v1");
    expect(result?.secrets?.apiKey).toBe("sk-test");
    expect(result?.data?.apiKey).toBeUndefined();
  });

  test("金鑰中間有空白時擋下來（送出去一定被 fetch 丟掉）", async () => {
    const result = await cube.saveSetting?.({
      baseUrl: "https://api.example.com/v1",
      apiKey: "sk-te st",
      model: "qwen3-coder",
    });
    expect(result?.ok).toBe(false);
    expect(result?.errors?.[0]?.key).toBe("apiKey");
  });

  test("把網址貼進金鑰欄位時講清楚貼錯格了", async () => {
    const result = await cube.saveSetting?.({
      baseUrl: "https://api.example.com/v1",
      apiKey: "https://api.example.com/v1",
      model: "qwen3-coder",
    });
    expect(result?.ok).toBe(false);
    expect(result?.errors?.[0]?.message).toContain("API Key");
  });

  test("端點帶查詢字串時擋下來（接上 /chat/completions 會吃掉路徑）", async () => {
    const result = await cube.saveSetting?.({
      baseUrl: "https://api.example.com/v1?key=1",
      apiKey: "sk-test",
      model: "qwen3-coder",
    });
    expect(result?.ok).toBe(false);
    expect(result?.errors?.[0]?.key).toBe("baseUrl");
  });

  test("讀出來的端點與執行時用的是同一個（round trip）", async () => {
    const values = await cube.loadSetting?.({
      data: { baseUrl: "https://api.example.com/v1/", model: "qwen3-coder" },
      secrets: { apiKey: "  Bearer sk-test  " },
    });
    expect(values?.baseUrl).toBe("https://api.example.com/v1");
    expect(values?.apiKey).toBe("sk-test");
  });

  test("備援模型：去空白、去重、去掉主模型，三種寫法都收", async () => {
    const result = await cube.saveSetting?.({
      baseUrl: "https://api.example.com/v1",
      apiKey: "sk-test",
      model: "qwen3-coder",
      // ①字串 ②`{model}` 物件 ③空字串 —— 設定頁的 JSON 編輯器只驗「是陣列」。
      fallbackModels: [" fast-model ", { model: "slow-thinker" }, "", "fast-model", "qwen3-coder"],
    });
    expect(result?.ok).toBe(true);
    expect(result?.data?.fallbackModels).toEqual(["fast-model", "slow-thinker"]);
  });

  test("備援模型沒有條數上限（v1.2.1）：10 個都收，順序照排的", async () => {
    const many = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"];
    const result = await cube.saveSetting?.({
      baseUrl: "https://api.example.com/v1",
      apiKey: "sk-test",
      model: "qwen3-coder",
      fallbackModels: many,
    });
    expect(result?.ok).toBe(true);
    expect(result?.data?.fallbackModels).toEqual(many);
  });

  test("備援模型不是陣列時擋下來，不要靜默吞掉", async () => {
    const result = await cube.saveSetting?.({
      baseUrl: "https://api.example.com/v1",
      apiKey: "sk-test",
      model: "qwen3-coder",
      fallbackModels: "{ not json",
    });
    expect(result?.ok).toBe(false);
    expect(result?.errors?.[0]?.message).toContain("陣列");
  });

  test("舊設定沒有 fallbackModels：讀出來是空陣列，執行時只試主模型", async () => {
    const values = await cube.loadSetting?.({
      data: { baseUrl: "https://api.example.com/v1", model: "qwen3-coder" },
      secrets: { apiKey: "sk-test" },
    });
    expect(values?.fallbackModels).toEqual([]);
  });
});

describe("思考等級（v1.2.0 的 defaultReasoning × _capabilities）", () => {
  /**
   * 「基本測試」量到的那份對照表。
   *
   * 形狀直接抄真的 profile（2026-12-11 對 Qwen4-35B-A3B-Loom 量到的）：中＝`high`、
   * 高＝`xhigh` —— 這種對應是量出來的，平台與 Cube 都不可能自己猜。
   */
  function profile(overrides: Record<string, unknown> = {}) {
    return {
      probedAt: 1796901309337,
      forConfig: { baseUrl: "https://api.example.com/v1", model: "qwen3-coder", extraBody: {} },
      reasoning: true,
      defaultThinking: true,
      enable: true,
      disable: true,
      disableVia: ["reasoning_effort", "chat_template_kwargs"],
      mapping: { none: "none", low: "low", medium: "high", high: "xhigh" },
      efforts: ["low", "medium", "high"],
      ...overrides,
    };
  }

  /** 記下每一次請求的內容，一次就成功。 */
  function seenFetch() {
    const bodies: Record<string, unknown>[] = [];
    const http = (async (_url: string, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
      return completion("<svg/>");
    }) as unknown as typeof fetch;
    return { http, bodies };
  }

  test("對照表上「高＝xhigh」就真的送 xhigh（不是自己想一個字）", async () => {
    const { http, bodies } = seenFetch();
    const instance = await instanceOf(http, {
      defaultReasoning: "high",
      _capabilities: profile(),
    });
    await instance.run("generate", { prompt: "寫一個 parseDuration" });
    expect(bodies[0]?.reasoning_effort).toBe("xhigh");
  });

  test("「關」＋兩派開關都有效時兩個一起送（端點沒有統一開關）", async () => {
    const { http, bodies } = seenFetch();
    const instance = await instanceOf(http, {
      defaultReasoning: "none",
      _capabilities: profile(),
    });
    await instance.run("generate", { prompt: "x" });
    expect(bodies[0]?.reasoning_effort).toBe("none");
    // `mapping.none` 在這裡是 `"none"`，所以走的是「原樣送 reasoning_effort」那條；
    // 另一條（`"off"`＝靠 disableVia）由下面那個測試守。
    expect(bodies[0]?.chat_template_kwargs).toBeUndefined();
  });

  test("對照表寫 `off` 時照 `disableVia` 送（兩種都有效就兩個都送）", async () => {
    const { http, bodies } = seenFetch();
    const instance = await instanceOf(http, {
      defaultReasoning: "none",
      _capabilities: profile({
        mapping: { none: "off", low: "low", medium: "high", high: "xhigh" },
      }),
    });
    await instance.run("generate", { prompt: "x" });
    expect(bodies[0]?.reasoning_effort).toBe("none");
    expect(bodies[0]?.chat_template_kwargs).toEqual({ enable_thinking: false });
  });

  test("對照表只量到一種關法時只送那一種（不對嚴格端點亂送）", async () => {
    const { http, bodies } = seenFetch();
    const instance = await instanceOf(http, {
      defaultReasoning: "none",
      _capabilities: profile({
        mapping: { none: "off", low: "low", medium: "high", high: "xhigh" },
        disableVia: ["chat_template_kwargs"],
      }),
    });
    await instance.run("generate", { prompt: "x" });
    expect(bodies[0]?.reasoning_effort).toBeUndefined();
    expect(bodies[0]?.chat_template_kwargs).toEqual({ enable_thinking: false });
  });

  test("對照表是別顆模型量到的就不套用（換模型不會沿用上一個結論）", async () => {
    const { http, bodies } = seenFetch();
    const instance = await instanceOf(http, {
      defaultReasoning: "high",
      _capabilities: profile({
        forConfig: { baseUrl: "https://api.example.com/v1", model: "other-model", extraBody: {} },
      }),
    });
    await instance.run("generate", { prompt: "x" });
    expect(bodies[0]?.reasoning_effort).toBeUndefined();
    expect(bodies[0]?.chat_template_kwargs).toBeUndefined();
  });

  test("對照表是別台端點量到的也不套用", async () => {
    const { http, bodies } = seenFetch();
    const instance = await instanceOf(http, {
      defaultReasoning: "high",
      _capabilities: profile({
        forConfig: { baseUrl: "http://other-host:13305/v1", model: "qwen3-coder", extraBody: {} },
      }),
    });
    await instance.run("generate", { prompt: "x" });
    expect(bodies[0]?.reasoning_effort).toBeUndefined();
  });

  test("對照表帶著別組額外請求參數量到的就不算數（這顆 Cube 沒有那一格）", async () => {
    const { http, bodies } = seenFetch();
    const instance = await instanceOf(http, {
      defaultReasoning: "high",
      _capabilities: profile({
        forConfig: {
          baseUrl: "https://api.example.com/v1",
          model: "qwen3-coder",
          extraBody: { top_k: 20 },
        },
      }),
    });
    await instance.run("generate", { prompt: "x" });
    expect(bodies[0]?.reasoning_effort).toBeUndefined();
  });

  test("沒有對照表時行為與 v1.1.0 完全相同：不送任何推理參數", async () => {
    const { http, bodies } = seenFetch();
    const instance = await instanceOf(http, { defaultReasoning: "high" });
    await instance.run("generate", { prompt: "x" });
    expect(bodies[0]?.reasoning_effort).toBeUndefined();
    expect(bodies[0]?.chat_template_kwargs).toBeUndefined();
    expect(Object.keys(bodies[0] ?? {}).sort()).toEqual([
      "max_tokens",
      "messages",
      "model",
      "stream",
      "temperature",
    ]);
  });

  test("不會思考的模型（reasoning=false）就算選了高也不送", async () => {
    const { http, bodies } = seenFetch();
    const instance = await instanceOf(http, {
      defaultReasoning: "high",
      _capabilities: profile({ reasoning: false }),
    });
    await instance.run("generate", { prompt: "x" });
    expect(bodies[0]?.reasoning_effort).toBeUndefined();
  });

  test("換備援模型時同一組推理參數照樣送（那是端點層的開關）", async () => {
    const bodies: Record<string, unknown>[] = [];
    const http = (async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      bodies.push(body);
      if (bodies.length === 1) return new Response("boom", { status: 500 });
      return completion("<svg/>", { model: "deepseek-v3" });
    }) as unknown as typeof fetch;
    const instance = await instanceOf(http, {
      fallbackModels: ["deepseek-v3"],
      defaultReasoning: "high",
      _capabilities: profile(),
    });
    await instance.run("generate", { prompt: "x" });
    expect(bodies.map((body) => body.reasoning_effort)).toEqual(["xhigh", "xhigh"]);
  });

  test("loadSetting：舊設定沒有 defaultReasoning 時讀成 medium（升級不會悄悄關掉思考）", async () => {
    const values = await cube.loadSetting?.({
      data: { baseUrl: "https://api.example.com/v1", model: "qwen3-coder" },
      secrets: { apiKey: "sk-test" },
    });
    expect(values?.defaultReasoning).toBe("medium");
  });

  test("probe 也送同一組推理參數（嚴格端點要在這一顆按鈕上紅字）", async () => {
    const seen: Record<string, unknown>[] = [];
    const http = (async (_url: string, init?: RequestInit) => {
      seen.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
      return new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;

    const result = await cube.probe?.(
      createCtx({ defaultReasoning: "high", _capabilities: profile() }, { apiKey: "sk-test" }, http),
    );
    expect(result?.ok).toBe(true);
    expect(seen[0]?.reasoning_effort).toBe("xhigh");
  });
});

describe("測試設定（probe）", () => {
  test("每一個模型都真的打一次：備援模型打錯名字要點出來", async () => {
    const seen: string[] = [];
    const http = (async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { model?: string };
      seen.push(String(body.model));
      if (body.model === "typo-model") return new Response("model not found", { status: 404 });
      return new Response(
        JSON.stringify({ choices: [{ message: { content: "ok" } }] }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    const result = await cube.probe?.(createCtx({ fallbackModels: ["typo-model"] }, { apiKey: "sk-test" }, http));
    expect(seen).toEqual(["qwen3-coder", "typo-model"]);
    // 主模型沒問題，但「備援永遠不會成功」是管理員現在就該知道的事。
    expect(result?.ok).toBe(true);
    expect(result?.message).toContain("typo-model");
  });

  test("所有模型都連不上時回失敗（不是只報主模型）", async () => {
    const http = (async () => new Response("down", { status: 500 })) as unknown as typeof fetch;
    const result = await cube.probe?.(createCtx({ fallbackModels: ["deepseek-v3"] }, { apiKey: "sk-test" }, http));
    expect(result?.ok).toBe(false);
    expect(result?.reason).toContain("qwen3-coder");
    expect(result?.reason).toContain("deepseek-v3");
  });
});
