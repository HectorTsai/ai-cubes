/**
 * 這顆 cube 的設定收斂（`loadSetting()`／`saveSetting()`）。
 *
 * 跟 `official.embedding.openai-compatible` 是同一組貼法（端點多帶一段路徑、金鑰
 * 多帶 `Bearer `），差別在：這顆接的是 `/systemone`、`apiKey` 是**選填**、端點沒填時
 * 直接丟錯而不是打到預設端點。
 *
 * 驗四件事：
 *
 *   1. 貼進來的端點／金鑰收斂成「送出去一定對」的樣子
 *   2. `schema` 說不出來的錯在**存檔時**擋下來（不是等到執行時 404／401）
 *   3. 沒填金鑰時**不送空的** `Authorization` 標頭（很多端點看到 `Bearer ` 就 401）
 *   4. `options("models")`：設定頁的「抓取選項」打得通，形狀與錯誤訊息都要是人話
 */
import { describe, expect, test } from "bun:test";
import cube from "./index.ts";
import type { CubeContext, CubeSettingContext } from "@aicubes/cube-sdk";

/** `loadSetting()`／`saveSetting()` 的環境（平台只給這三個欄位）。 */
function settingCtx(logs: string[] = []): CubeSettingContext {
  return {
    id: "official.systemone.jev-compatible",
    version: "1.3.0",
    log: (...args: unknown[]) => logs.push(args.map((item) => String(item)).join(" ")),
  };
}

/** `create()` 的環境：`fetch` 由測試自己給。 */
function createCtx(config: Record<string, unknown>, secrets: Record<string, string> = {}, fetchImpl?: typeof fetch): CubeContext {
  return { id: "official.systemone.jev-compatible", config, secrets, fetch: fetchImpl, log: () => {} };
}

/** 一題「是非」與假的 `/systemone` 回應（端點的答案是「題號 → 答案」物件）。 */
const question = { id: "q1", type: "noul", statement: "今天會下雨" };
function decision(): Response {
  return new Response(JSON.stringify({ model: "d3-mini", answers: { q1: { type: "noul", noul: 0.8 } } }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

describe("loadSetting()：資料庫那兩包 → 這顆 cube 看的形狀", () => {
  test("端點收斂：結尾斜線、誤貼的 /decide、前後空白", () => {
    const cases: [string, string][] = [
      ["https://api.jev.ai/v1/", "https://api.jev.ai/v1"],
      ["https://api.jev.ai/v1/systemone", "https://api.jev.ai/v1"],
      ["https://api.jev.ai/v1/systemone/models", "https://api.jev.ai/v1"],
      ["https://api.jev.ai/v1/decisions", "https://api.jev.ai/v1"],
      ["https://api.jev.ai/v1/decide", "https://api.jev.ai/v1"],
      ["https://api.jev.ai/v1/models", "https://api.jev.ai/v1"],
      [" https://api.jev.ai/v1/systemone/ ", "https://api.jev.ai/v1"],
    ];
    for (const [input, expected] of cases) {
      expect(cube.loadSetting({ data: { baseUrl: input }, secrets: {} }, settingCtx()).baseUrl).toBe(expected);
    }
  });

  test("端點沒填就留空（不補預設：這顆的預設是 Jev 自己的 hosted 端點）", () => {
    expect(cube.loadSetting({ data: {}, secrets: {} }, settingCtx()).baseUrl).toBe("");
  });

  test("金鑰收斂：從標頭複製來的 Authorization／Bearer 前綴", () => {
    expect(cube.loadSetting({ data: {}, secrets: { apiKey: "Bearer sk-abc" } }, settingCtx()).apiKey).toBe("sk-abc");
  });

  test("沒有金鑰是合法狀態（選填）", () => {
    expect(cube.loadSetting({ data: {}, secrets: {} }, settingCtx()).apiKey).toBe("");
  });
});

describe("saveSetting()：schema 說不出來的錯", () => {
  test("正常存檔：端點收斂、金鑰進 secrets、data 沒有 apiKey", () => {
    const result = cube.saveSetting(
      { baseUrl: "https://api.jev.ai/v1/decide", apiKey: "Bearer sk-abc", model: "jev-1" },
      settingCtx(),
    );
    expect(result.ok).toBe(true);
    expect(result.data).toEqual({ baseUrl: "https://api.jev.ai/v1", model: "jev-1" });
    expect(result.secrets).toEqual({ apiKey: "sk-abc" });
  });

  test("沒有金鑰時不寫 secrets（空字串不是「一把空的金鑰」）", () => {
    expect(cube.saveSetting({ baseUrl: "https://api.jev.ai/v1", apiKey: "" }, settingCtx()).secrets).toEqual({});
  });

  test("端點帶查詢字串：擋下來（接上 /decide 之後查詢字串會吃掉路徑）", () => {
    const result = cube.saveSetting({ baseUrl: "https://x.test/v1?a=1" }, settingCtx());
    expect(result.ok).toBe(false);
    expect((result.errors ?? [])[0].message).toContain("查詢字串");
  });

  test("金鑰中間有空白／整格是網址：擋下來", () => {
    expect(cube.saveSetting({ baseUrl: "https://x.test/v1", apiKey: "sk abc" }, settingCtx()).ok).toBe(false);
    expect(cube.saveSetting({ baseUrl: "https://x.test/v1", apiKey: "https://x.test" }, settingCtx()).ok).toBe(false);
  });

  test("金鑰含非 ASCII 字元：存檔時就擋下來（fetch 只收 Latin-1 標頭值）", () => {
    const result = cube.saveSetting({ baseUrl: "https://x.test/v1", apiKey: "ㄉ22abc" }, settingCtx());
    expect(result.ok).toBe(false);
    expect((result.errors ?? [])[0].message).toContain("U+3109");
  });

  test("多個問題一次列完", () => {
    const result = cube.saveSetting({ baseUrl: "https://x.test/v1?a=1", apiKey: "sk abc" }, settingCtx());
    expect((result.errors ?? []).length).toBe(2);
  });

  test("端點貼了完整路徑：收斂並記一行 log", () => {
    const logs: string[] = [];
    cube.saveSetting({ baseUrl: "https://x.test/v1/systemone/models" }, settingCtx(logs));
    expect(logs.join()).toContain("已收斂");
  });
});

describe("round trip：存檔 → 讀回 → 打出去的請求", () => {
  test("URL 不重複 /systemone、標頭不重複 Bearer", async () => {
    const saved = cube.saveSetting(
      { baseUrl: "https://x.test/v1/decisions/", apiKey: "Bearer  sk-abc", model: "jev-1" },
      settingCtx(),
    );
    const flat = cube.loadSetting(
      { data: saved.data as Record<string, unknown>, secrets: saved.secrets ?? {} },
      settingCtx(),
    );

    const seen = { url: "", auth: null as string | null };
    const fake = (async (input: string | URL | Request, init?: RequestInit) => {
      seen.url = String(input);
      seen.auth = new Headers(init?.headers).get("authorization");
      return decision();
    }) as unknown as typeof fetch;

    const instance = await cube.create(createCtx(flat, { apiKey: String(flat.apiKey) }, fake));
    await (instance as { decide(req: unknown): Promise<unknown> }).decide({ questions: [question] });
    expect(seen.url).toBe("https://x.test/v1/systemone");
    expect(seen.auth).toBe("Bearer sk-abc");
  });

  test("沒有金鑰時不送 Authorization 標頭（很多端點看到空的 Bearer 就 401）", async () => {
    const seen = { auth: "unset" as string | null };
    const fake = (async (_input: string | URL | Request, init?: RequestInit) => {
      seen.auth = new Headers(init?.headers).get("authorization");
      return decision();
    }) as unknown as typeof fetch;

    const instance = await cube.create(createCtx({ baseUrl: "https://x.test/v1", model: "jev-1" }, {}, fake));
    await (instance as { decide(req: unknown): Promise<unknown> }).decide({ questions: [question] });
    expect(seen.auth).toBeNull();
  });
});

describe("create()：金鑰問題在送出請求之前就講清楚", () => {
  test("金鑰含非 ASCII：丟的是人話，而且根本沒有打出去", async () => {
    let called = false;
    const fake = (async () => {
      called = true;
      return decision();
    }) as unknown as typeof fetch;
    const instance = await cube.create(createCtx({ baseUrl: "https://x.test/v1", model: "jev-1" }, { apiKey: "ㄉ22abc" }, fake));
    await expect(
      (instance as { decide(req: unknown): Promise<unknown> }).decide({ questions: [question] }),
    ).rejects.toThrow("HTTP 標頭");
    expect(called).toBe(false);
  });
});

describe("decide()：送出去的題目與收回來的答案", () => {
  /** 接住請求的假 `fetch`：記下 URL 與 body，回一個答案物件。 */
  function stub(responseBody: unknown, seen: { url?: string; body?: unknown } = {}) {
    return (async (input: string | URL | Request, init?: RequestInit) => {
      seen.url = String(input);
      seen.body = init?.body ? JSON.parse(String(init.body)) : null;
      return new Response(JSON.stringify(responseBody), { status: 200, headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch;
  }

  /** 建一顆綁好端點的 cube。 */
  async function cubeWith(fetchImpl: typeof fetch) {
    const instance = await cube.create(createCtx({ baseUrl: "http://dui-ai:52626/v1", model: "d3:mini" }, {}, fetchImpl));
    return instance as unknown as { decide(req: unknown): Promise<Record<string, unknown>[]> };
  }

  test("題目轉成端點的物件：noul→instructions、choice→criteria、score→criteria 依 value 排序", async () => {
    const seen: { url?: string; body?: any } = {};
    const fake = stub(
      {
        answers: {
          q1: { type: "noul", noul: 0.3 },
          q2: { type: "choice", choice: "tokyo", probabilities: { tokyo: 0.9, osaka: 0.1 }, confidence: 0.8 },
          q3: { type: "score", score: 2.4 },
        },
      },
      seen,
    );
    const instance = await cubeWith(fake);
    await instance.decide({
      state: "使用者問了訂單",
      questions: [
        { id: "q1", type: "noul", statement: "這是訂單問題" },
        { id: "q2", type: "choice", question: "哪個城市", options: [{ name: "tokyo", description: "東京是首都" }, { name: "osaka", description: "大阪不是" }] },
        { id: "q3", type: "score", question: "有多滿意", levels: [{ value: 2, description: "很滿意" }, { value: 0, description: "很不滿" }] },
      ],
    });

    expect(seen.url).toBe("http://dui-ai:52626/v1/systemone");
    expect(seen.body).toEqual({
      model: "d3:mini",
      state: "使用者問了訂單",
      questions: {
        q1: { type: "noul", instructions: "這是訂單問題" },
        q2: { type: "choice", instructions: "哪個城市", criteria: { tokyo: "東京是首都", osaka: "大阪不是" } },
        q3: { type: "score", instructions: "有多滿意", criteria: ["很不滿", "很滿意"] },
      },
    });
  });

  test("三種答案都翻得回來：noul→probability、choice→probabilities＋confidence、score→score", async () => {
    const fake = stub({
      answers: {
        q1: { type: "noul", noul: 0.3 },
        q2: { type: "choice", choice: "tokyo", probabilities: { tokyo: 0.9, osaka: 0.1 }, confidence: 0.8 },
        q3: { type: "score", score: 2.4, probabilities: { "0": 0.1, "1": 0.9 }, confidence: 0.7, legend: { "0": "a", "1": "b" } },
      },
    });
    const instance = await cubeWith(fake);
    const answers = await instance.decide({
      questions: [
        { id: "q1", type: "noul", statement: "會下雨" },
        { id: "q2", type: "choice", question: "哪個城市", options: [{ name: "tokyo" }, { name: "osaka" }] },
        { id: "q3", type: "score", question: "多滿意", levels: [{ value: 0, description: "不滿" }, { value: 1, description: "滿意" }] },
      ],
    });
    expect(answers).toEqual([
      { id: "q1", probability: 0.3 },
      { id: "q2", choice: "tokyo", probabilities: { tokyo: 0.9, osaka: 0.1 }, confidence: 0.8 },
      { id: "q3", score: 2.4 },
    ]);
  });

  test("題號重複：直接丟錯（後一題會蓋掉前一題）", async () => {
    let called = false;
    const fake = (async () => {
      called = true;
      return decision();
    }) as unknown as typeof fetch;
    const instance = await cubeWith(fake);
    await expect(
      instance.decide({
        questions: [
          { id: "q1", type: "noul", statement: "a" },
          { id: "q1", type: "noul", statement: "b" },
        ],
      }),
    ).rejects.toThrow("題號重複");
    expect(called).toBe(false);
  });

  test("端點少回一題：說出是第幾題，不要回一個短了一截的陣列", async () => {
    const fake = stub({ answers: { q1: { type: "noul", noul: 0.3 } } });
    const instance = await cubeWith(fake);
    await expect(
      instance.decide({
        questions: [
          { id: "q1", type: "noul", statement: "a" },
          { id: "q2", type: "noul", statement: "b" },
        ],
      }),
    ).rejects.toThrow("沒有回第 q2 題");
  });

  test("422 單題不合法：翻成「端點不接受這批題目：q1：…」", async () => {
    const fake = (async () =>
      new Response(JSON.stringify({ detail: { invalid_questions: { q1: "choice criteria must map 1 to 255 option keys to descriptions" } } }), {
        status: 422,
      })) as unknown as typeof fetch;
    const instance = await cubeWith(fake);
    await expect(
      instance.decide({ questions: [{ id: "q1", type: "noul", statement: "a" }] }),
    ).rejects.toThrow("端點不接受這批題目：q1：choice criteria must map");
  });

  test("422 整體不合法：翻成「端點拒絕這批題目：…」", async () => {
    const fake = (async () =>
      new Response(JSON.stringify({ detail: "questions is required: an object of one or more question IDs" }), { status: 422 })) as unknown as typeof fetch;
    const instance = await cubeWith(fake);
    await expect(
      instance.decide({ questions: [{ id: "q1", type: "noul", statement: "a" }] }),
    ).rejects.toThrow("端點拒絕這批題目：questions is required");
  });

  test("404：說出端點要填到 /v1 為止（這是最常見的貼錯）", async () => {
    const fake = (async () => new Response(JSON.stringify({ error: "Not Found" }), { status: 404 })) as unknown as typeof fetch;
    const instance = await cubeWith(fake);
    await expect(
      instance.decide({ questions: [{ id: "q1", type: "noul", statement: "a" }] }),
    ).rejects.toThrow("填到 /v1 為止");
  });

  test("choice 沒有 options：在送出請求之前就講清楚", async () => {
    let called = false;
    const fake = (async () => {
      called = true;
      return decision();
    }) as unknown as typeof fetch;
    const instance = await cubeWith(fake);
    await expect(
      instance.decide({ questions: [{ id: "q1", type: "choice", question: "哪個" }] }),
    ).rejects.toThrow("沒有 options");
    expect(called).toBe(false);
  });

  test("score 只有一級：擋下來（端點要 2–10 級）", async () => {
    const instance = await cubeWith(decision as unknown as typeof fetch);
    await expect(
      instance.decide({ questions: [{ id: "q1", type: "score", question: "多滿意", levels: [{ value: 0, description: "只有一級" }] }] }),
    ).rejects.toThrow("少於 2 級");
  });
});

describe("options()：設定頁的「抓取選項」", () => {
  /** `options()` 的環境：`fetch` 由測試自己給。 */
  function optionsCtx(config: Record<string, unknown>, secrets: Record<string, string> = {}, fetchImpl?: typeof fetch): CubeContext {
    return { id: "official.systemone.jev-compatible", config, secrets, fetch: fetchImpl, log: () => {} };
  }

  test("三種形狀（OpenAI／Ollama／字串陣列）都解析得出來，去重＋排序", async () => {
    const shapes: unknown[] = [
      { data: [{ id: "kev-2" }, { id: "jev-1" }, { id: "kev-2" }] },
      { models: [{ name: "kev-2" }, { name: "jev-1" }] },
      ["kev-2", "jev-1"],
    ];
    for (const shape of shapes) {
      const fake = (async () =>
        new Response(JSON.stringify(shape), { status: 200, headers: { "content-type": "application/json" } })) as unknown as typeof fetch;
      const options = await cube.options(
        optionsCtx({ baseUrl: "https://x.test/v1", model: "jev-1" }, { apiKey: "sk-abc" }, fake),
        "models",
      );
      expect(options).toEqual([
        { value: "jev-1", label: "jev-1" },
        { value: "kev-2", label: "kev-2" },
      ]);
    }
  });

  test("先打 <baseUrl>/systemone/models：端點收斂過、有金鑰才帶 Authorization", async () => {
    const seen: { url: string; auth: string | null }[] = [];
    const fake = (async (input: string | URL | Request, init?: RequestInit) => {
      seen.push({ url: String(input), auth: new Headers(init?.headers).get("authorization") });
      return new Response(JSON.stringify(["jev-1"]), { status: 200 });
    }) as unknown as typeof fetch;

    await cube.options(optionsCtx({ baseUrl: "https://x.test/v1/", model: "jev-1" }, { apiKey: "Bearer sk-abc" }, fake), "models");
    await cube.options(optionsCtx({ baseUrl: "https://x.test/v1", model: "jev-1" }, {}, fake), "models");

    expect(seen).toEqual([
      { url: "https://x.test/v1/systemone/models", auth: "Bearer sk-abc" },
      { url: "https://x.test/v1/systemone/models", auth: null },
    ]);
  });

  test("端點還沒填：一句人話，不要去問空位址", async () => {
    let called = false;
    const fake = (async () => {
      called = true;
      return new Response("[]", { status: 200 });
    }) as unknown as typeof fetch;
    await expect(cube.options(optionsCtx({ baseUrl: "", model: "jev-1" }, {}, fake), "models")).rejects.toThrow("先填端點");
    expect(called).toBe(false);
  });

  test("金鑰含非 ASCII：在打出去之前就講清楚（不是 fetch 的英文）", async () => {
    let called = false;
    const fake = (async () => {
      called = true;
      return new Response("[]", { status: 200 });
    }) as unknown as typeof fetch;
    await expect(
      cube.options(optionsCtx({ baseUrl: "https://x.test/v1", model: "jev-1" }, { apiKey: "ㄉ22abc" }, fake), "models"),
    ).rejects.toThrow("HTTP 標頭");
    expect(called).toBe(false);
  });

  test("兩條路都 404：說出試過哪兩條，並叫人直接填名稱", async () => {
    const seen: string[] = [];
    const fake = (async (input: string | URL | Request) => {
      seen.push(String(input));
      return new Response("not found", { status: 404 });
    }) as unknown as typeof fetch;
    const failing = cube.options(optionsCtx({ baseUrl: "https://x.test/v1", model: "jev-1" }, {}, fake), "models");
    await expect(failing).rejects.toThrow("直接填名稱");
    expect(seen).toEqual(["https://x.test/v1/systemone/models", "https://x.test/v1/models"]);
  });

  test("只有通用 /models：404 之後退回它（雲端就是這條）", async () => {
    const seen: string[] = [];
    const fake = (async (input: string | URL | Request) => {
      seen.push(String(input));
      if (String(input).endsWith("/systemone/models")) return new Response("not found", { status: 404 });
      return new Response(JSON.stringify({ models: [{ name: "jev-latest" }] }), { status: 200 });
    }) as unknown as typeof fetch;
    const options = await cube.options(optionsCtx({ baseUrl: "https://api.typesafe.ai/v1", model: "jev-latest" }, {}, fake), "models");
    expect(options).toEqual([{ value: "jev-latest", label: "jev-latest" }]);
    // 退回 /models 之後會再問一次 /api/tags（能力資訊）；這台的 /api/tags 沒有 capabilities，不影響清單。
    expect(seen).toEqual([
      "https://api.typesafe.ai/v1/systemone/models",
      "https://api.typesafe.ai/v1/models",
      "https://api.typesafe.ai/api/tags",
    ]);
  });

  test("退回 /models 之後認得 ollama 的 capabilities：只列 decision 模型", async () => {
    const fake = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url === "http://127.0.0.1:11434/api/tags") {
        return new Response(
          JSON.stringify({
            models: [
              { name: "d3:4b", capabilities: ["decision", "vision"] },
              { name: "qwen3-embedding:0.6b", capabilities: ["tools", "embedding"] },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.endsWith("/systemone/models")) return new Response("not found", { status: 404 });
      return new Response(
        JSON.stringify({ object: "list", data: [{ id: "d3:4b" }, { id: "qwen3-embedding:0.6b" }] }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;
    const options = await cube.options(
      optionsCtx({ baseUrl: "http://127.0.0.1:11434/v1", model: "d3:4b" }, {}, fake),
      "models",
    );
    expect(options).toEqual([{ value: "d3:4b", label: "d3:4b" }]);
  });

  test("有 capabilities 但沒有任何 decision：丟錯，不要把嵌入／翻譯模型列成選項（v1.8.0）", async () => {
    const fake = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url === "http://127.0.0.1:11434/api/tags") {
        return new Response(JSON.stringify({ models: [{ name: "qwen3.5:2b", capabilities: ["completion", "vision"] }] }), {
          status: 200,
        });
      }
      if (url.endsWith("/systemone/models")) return new Response("not found", { status: 404 });
      return new Response(JSON.stringify({ object: "list", data: [{ id: "qwen3.5:2b" }] }), { status: 200 });
    }) as unknown as typeof fetch;
    const failing = cube.options(
      optionsCtx({ baseUrl: "http://127.0.0.1:11434/v1", model: "qwen3.5:2b" }, {}, fake),
      "models",
    );
    // 那些模型送 `/systemone` 只會回 400：列出來等於把「這台沒有決策模型」畫成一份能選的清單。
    await expect(failing).rejects.toThrow("沒有任何模型標成 decision");
    await expect(failing).rejects.toThrow("直接填名稱");
  });

  test("埠沒開：說出「連線被拒絕」與端點，不要丟 fetch 的英文", async () => {
    const fake = (async () => {
      throw new TypeError("ECONNREFUSED: Unable to connect. Is the computer able to access the url?");
    }) as unknown as typeof fetch;
    const failing = cube.options(
      optionsCtx({ baseUrl: "http://dui-ai:52625/v1", model: "jev-1" }, { apiKey: "sk-abc" }, fake),
      "models",
    );
    await expect(failing).rejects.toThrow("連線被拒絕");
    await expect(failing).rejects.toThrow("http://dui-ai:52625/v1");
  });

  test("逾時：說出「10 秒內沒有回應」", async () => {
    const fake = (async () => {
      throw Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" });
    }) as unknown as typeof fetch;
    await expect(
      cube.options(optionsCtx({ baseUrl: "https://x.test/v1", model: "jev-1" }, {}, fake), "models"),
    ).rejects.toThrow("10 秒內沒有回應");
  });

  test("端點回了空的清單：丟錯（不要把空選單畫成「沒有模型」）", async () => {
    const fake = (async () => new Response(JSON.stringify({ data: [] }), { status: 200 })) as unknown as typeof fetch;
    await expect(
      cube.options(optionsCtx({ baseUrl: "https://x.test/v1", model: "jev-1" }, {}, fake), "models"),
    ).rejects.toThrow("沒有回報任何模型");
  });

  test("不是 models 的來源：丟錯（平台只會轉宣告過的來源，這裡是第二道）", async () => {
    await expect(cube.options(optionsCtx({ baseUrl: "https://x.test/v1" }), "dimension")).rejects.toThrow("沒有「dimension」");
  });
});

describe("box 與影像（v1.6.0／v1.7.0）", () => {
  /** 一次請求的紀錄（body 與標頭）；`answers` 依序回，讓「重打一次」看得到差別。 */
  /**
   * 假的 `fetch`：`replies` 依序回**決策請求**的回應，`/api/tags` 另外回。
   *
   * `/api/tags` 預設 404（＝這個端點沒有能力資訊，FastFlowLM／官方雲端就是這樣）；
   * 要模擬 ollama 時傳 `tagsReply`。探測不佔 `calls` 的索引，既有斷言不用跟著位移。
   */
  function recorder(replies: ((call: number) => Response)[], tagsReply?: () => Response) {
    const calls: { url: string; body: any; headers: Record<string, string> }[] = [];
    const probes: string[] = [];
    const fake = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/tags")) {
        probes.push(url);
        return tagsReply ? tagsReply() : new Response("not found", { status: 404 });
      }
      const index = calls.length;
      calls.push({
        url,
        body: init?.body ? JSON.parse(String(init.body)) : null,
        headers: { ...((init?.headers as Record<string, string> | undefined) ?? {}) },
      });
      return replies[Math.min(index, replies.length - 1)](index);
    }) as unknown as typeof fetch;
    return { fake, calls, probes };
  }

  /** 200 的答案物件。 */
  function answers(body: unknown): () => Response {
    return () =>
      new Response(JSON.stringify({ model: "d3-mini", answers: body }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
  }

  async function cubeWith(fetchImpl: typeof fetch) {
    const instance = await cube.create(createCtx({ baseUrl: "http://dui-ai:52626/v1", model: "d3:mini" }, {}, fetchImpl));
    return instance as unknown as { decide(req: unknown): Promise<Record<string, unknown>[]> };
  }

  test("box 題送出去只有 instructions（沒有 criteria），答案翻成 { box, confidence }", async () => {
    const { fake, calls } = recorder([
      answers({
        q1: { type: "box", box: { top: 0.2, bottom: 0.66, left: 0.19, right: 0.68 }, confidence: 0.9 },
      }),
    ]);
    const instance = await cubeWith(fake);
    const result = await instance.decide({
      state: "一張圖",
      questions: [{ id: "q1", type: "box", instructions: "找到紅色矩形" }],
    });

    expect(calls[0].body.questions).toEqual({ q1: { type: "box", instructions: "找到紅色矩形" } });
    expect(result).toEqual([
      { id: "q1", box: { top: 0.2, bottom: 0.66, left: 0.19, right: 0.68 }, confidence: 0.9 },
    ]);
  });

  test("box 的 confidence 是 null：當成「沒有」，不要變成 0（看起來像最沒信心）", async () => {
    const { fake } = recorder([
      answers({ q1: { type: "box", box: { top: 0, bottom: 1, left: 0, right: 1 }, confidence: null } }),
    ]);
    const instance = await cubeWith(fake);
    const result = await instance.decide({ questions: [{ id: "q1", type: "box", instructions: "找目標" }] });
    expect(result[0].confidence).toBeUndefined();
  });

  test("box 座標缺一角：丟錯，不要補 0（補 0 會變成整張圖，看起來像答對了）", async () => {
    const { fake } = recorder([
      answers({ q1: { type: "box", box: { top: 0.2, bottom: 0.6, left: 0.1 }, confidence: 0.5 } }),
    ]);
    const instance = await cubeWith(fake);
    await expect(
      instance.decide({ questions: [{ id: "q1", type: "box", instructions: "找目標" }] }),
    ).rejects.toThrow("座標缺了 right");
  });

  test("有影像：照官方送 assets ＋ 佔位符 ＋ TypeSafe-Danger-Zone-Images", async () => {
    const { fake, calls } = recorder([answers({ q1: { type: "noul", noul: 0.99 } })]);
    const instance = await cubeWith(fake);
    await instance.decide({
      state: "看這張圖",
      images: ["data:image/png;base64,AAAA"],
      questions: [{ id: "q1", type: "noul", instructions: "圖裡有紅色方塊嗎" }],
    });

    expect(calls[0].body.assets).toEqual({ "{{image_1}}": { type: "image", format: "png", data_base64: "AAAA" } });
    expect(calls[0].body.state).toBe("看這張圖\n{{image_1}}");
    expect(calls[0].headers["typesafe-danger-zone-images"]).toBe("true");
    expect(calls[0].body.images).toBeUndefined();
  });

  test("端點不認 assets（422 not understood）：換成 images 清單重打一次，state 拿掉佔位符", async () => {
    const { fake, calls } = recorder([
      () =>
        new Response(
          JSON.stringify({ detail: "'assets' not understood; a request may carry state, questions, images, videos, model" }),
          { status: 422, headers: { "content-type": "application/json" } },
        ),
      answers({ q1: { type: "noul", noul: 0.99 } }),
    ]);
    const instance = await cubeWith(fake);
    const result = await instance.decide({
      state: "看這張圖",
      images: ["data:image/png;base64,AAAA"],
      questions: [{ id: "q1", type: "noul", instructions: "圖裡有紅色方塊嗎" }],
    });

    expect(calls).toHaveLength(2);
    expect(calls[1].body.assets).toBeUndefined();
    expect(calls[1].body.images).toEqual(["data:image/png;base64,AAAA"]);
    expect(calls[1].body.state).toBe("看這張圖");
    expect(calls[1].headers["typesafe-danger-zone-images"]).toBeUndefined();
    expect(result).toEqual([{ id: "q1", probability: 0.99 }]);
  });

  test("ollama 形狀（/api/tags 標了 decision）：直接送純 base64 的 images，不送 assets", async () => {
    const { fake, calls, probes } = recorder(
      [answers({ q1: { type: "choice", choice: "red", probabilities: { red: 1, blue: 0 } } })],
      () =>
        new Response(
          JSON.stringify({ models: [{ name: "d3:4b", capabilities: ["decision", "vision"] }] }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    );
    const instance = await cubeWith(fake);
    const result = await instance.decide({
      state: "看這張圖",
      images: ["data:image/png;base64,AAAA"],
      questions: [{ id: "q1", type: "choice", instructions: "左半邊是什麼顏色", options: [{ name: "red" }, { name: "blue" }] }],
    });

    // 一次就打中：探測先問 /api/tags，然後只打一輪。
    expect(probes).toEqual(["http://dui-ai:52626/api/tags"]);
    expect(calls).toHaveLength(1);
    expect(calls[0].body.assets).toBeUndefined();
    expect(calls[0].body.images).toEqual(["AAAA"]);
    expect(calls[0].body.state).toBe("看這張圖");
    expect(calls[0].headers["typesafe-danger-zone-images"]).toBeUndefined();
    expect(result[0].choice).toBe("red");
  });

  test("data URL 被 400（ollama 的 illegal base64）：換純 base64 再打一次", async () => {
    const { fake, calls } = recorder([
      () =>
        new Response(JSON.stringify({ detail: "'assets' not understood; a request may carry state, questions, images" }), {
          status: 422,
        }),
      () => new Response(JSON.stringify({ error: "illegal base64 data at input byte 4" }), { status: 400 }),
      answers({ q1: { type: "noul", noul: 0.98 } }),
    ]);
    const instance = await cubeWith(fake);
    const result = await instance.decide({
      state: "看這張圖",
      images: ["data:image/png;base64,AAAA"],
      questions: [{ id: "q1", type: "noul", instructions: "圖裡有紅色方塊嗎" }],
    });

    expect(calls).toHaveLength(3);
    expect(calls[1].body.images).toEqual(["data:image/png;base64,AAAA"]);
    expect(calls[2].body.images).toEqual(["AAAA"]);
    expect(result).toEqual([{ id: "q1", probability: 0.98 }]);
  });

  test("探測失敗（/api/tags 500）：照官方順序走，不讓探測把決策帶下去", async () => {
    const { fake, calls } = recorder([answers({ q1: { type: "noul", noul: 0.9 } })], () => new Response("boom", { status: 500 }));
    const instance = await cubeWith(fake);
    await instance.decide({
      state: "看這張圖",
      images: ["data:image/png;base64,AAAA"],
      questions: [{ id: "q1", type: "noul", instructions: "圖裡有紅色方塊嗎" }],
    });
    expect(calls[0].body.assets).toBeDefined();
  });

  test("有圖但端點沒有能力資訊（/api/tags 404）：一樣先送 assets", async () => {
    const { fake, calls, probes } = recorder([answers({ q1: { type: "noul", noul: 0.9 } })]);
    const instance = await cubeWith(fake);
    await instance.decide({
      images: ["data:image/png;base64,AAAA"],
      questions: [{ id: "q1", type: "noul", instructions: "圖裡有紅色方塊嗎" }],
    });
    expect(probes).toHaveLength(1);
    expect(calls[0].body.images).toBeUndefined();
  });

  test("box 被 ollama 擋下（type 只收 choice／score／noul）：一樣翻成「端點沒實作」", async () => {
    const { fake, calls } = recorder([
      () =>
        new Response(JSON.stringify({ detail: 'questions.q1: "type" must be one of: choice, score, noul' }), {
          status: 400,
          headers: { "content-type": "application/json" },
        }),
    ]);
    const instance = await cubeWith(fake);
    const failing = instance.decide({ questions: [{ id: "q1", type: "box", instructions: "找目標" }] });
    await expect(failing).rejects.toThrow("沒有實作 box");
    expect(calls).toHaveLength(1);
  });

  test("別的 422（單題不合法）不重打：原樣丟出，box 被擋時補一句「端點沒實作」", async () => {
    const { fake, calls } = recorder([
      () =>
        new Response(
          JSON.stringify({ detail: { invalid_questions: { q1: "unsupported question type 'box' (choice, noul or score)" } } }),
          { status: 422, headers: { "content-type": "application/json" } },
        ),
    ]);
    const instance = await cubeWith(fake);
    const failing = instance.decide({
      images: ["data:image/png;base64,AAAA"],
      questions: [{ id: "q1", type: "box", instructions: "找目標" }],
    });
    await expect(failing).rejects.toThrow("沒有實作 box");
    expect(calls).toHaveLength(1);
  });

  test("images 不是陣列、或元素認不出：在打出去之前就講清楚", async () => {
    const { fake, calls } = recorder([answers({ q1: { type: "noul", noul: 0.5 } })]);
    const instance = await cubeWith(fake);
    await expect(
      instance.decide({ images: "data:image/png;base64,AAAA", questions: [{ id: "q1", type: "noul", statement: "a" }] }),
    ).rejects.toThrow("images 要是陣列");
    await expect(
      instance.decide({ images: [{}], questions: [{ id: "q1", type: "noul", statement: "a" }] }),
    ).rejects.toThrow("沒有 data_base64");
    expect(calls).toHaveLength(0);
  });

  test("box 沒有 instructions、題型認不得：都在送出之前說清楚", async () => {
    const { fake, calls } = recorder([answers({ q1: { type: "noul", noul: 0.5 } })]);
    const instance = await cubeWith(fake);
    await expect(instance.decide({ questions: [{ id: "q1", type: "box" }] })).rejects.toThrow("沒有 instructions");
    await expect(instance.decide({ questions: [{ id: "q1", type: "ranking", statement: "a" }] })).rejects.toThrow(
      "noul／choice／score／box 四種",
    );
    expect(calls).toHaveLength(0);
  });
});
