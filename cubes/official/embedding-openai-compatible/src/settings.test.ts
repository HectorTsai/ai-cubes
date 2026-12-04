/**
 * 這顆 cube 的設定收斂（`loadSetting()`／`saveSetting()`）。
 *
 * 跟 `official.ai.openai-compatible` 是同一組貼法（端點多帶一段路徑、金鑰多帶
 * `Bearer `），所以驗的也是同一組事 —— 差別在這顆只接 `/embeddings`、沒有
 * `extraBody`、沒有 `probe()`。
 *
 * 另外驗 `options()`：設定頁的「抓取選項」打端點 `/models`，形狀與金鑰問題都要
 * 在這一層講清楚（`fetch` 碰到非 ASCII 金鑰只會拋一句沒頭沒尾的英文）。
 *
 * v2.3.0 起多兩個入口，都繞著同一件事（「這顆模型幾維」不該用猜的）：
 * `options(ctx, "dimension")` 實測維度填進欄位、`probe()` 讓「測試連線」真的算一次
 * 向量並在維度不符時回失敗。
 *
 * 驗三件事：
 *
 *   1. 貼進來的端點／金鑰收斂成「送出去一定對」的樣子
 *   2. `schema` 說不出來的錯在**存檔時**擋下來（不是等到執行時 404／401）
 *   3. 存進去 → 讀出來 → `create()` 送出的 URL 與標頭是同一個值
 */
import { describe, expect, test } from "bun:test";
import cube from "./index.ts";
import type { CubeContext, CubeSettingContext } from "@aicubes/cube-sdk";

/** `loadSetting()`／`saveSetting()` 的環境（平台只給這三個欄位）。 */
function settingCtx(logs: string[] = []): CubeSettingContext {
  return {
    id: "official.embedding.openai-compatible",
    version: "2.3.0",
    log: (...args: unknown[]) => logs.push(args.map((item) => String(item)).join(" ")),
  };
}

/** `create()` 的環境：`fetch` 由測試自己給。 */
function createCtx(
  config: Record<string, unknown>,
  secrets: Record<string, string> = {},
  fetchImpl?: typeof fetch,
): CubeContext {
  return { id: "official.embedding.openai-compatible", config, secrets, fetch: fetchImpl, log: () => {} };
}

/** 假的 `/embeddings` 回應。 */
function embeddings(dim = 3): Response {
  return new Response(
    JSON.stringify({ data: [{ index: 0, embedding: Array.from({ length: dim }, (_, i) => i / 10) }] }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

describe("loadSetting()：資料庫那兩包 → 這顆 cube 看的形狀", () => {
  test("沒設定時給得出預設端點與空金鑰", () => {
    const flat = cube.loadSetting({ data: {}, secrets: {} }, settingCtx());
    expect(flat.baseUrl).toBe("https://api.openai.com/v1");
    expect(flat.apiKey).toBe("");
  });

  test("端點收斂：結尾斜線、誤貼的 /embeddings、前後空白", () => {
    const cases: [string, string][] = [
      ["https://api.openai.com/v1/", "https://api.openai.com/v1"],
      ["https://api.openai.com/v1/embeddings", "https://api.openai.com/v1"],
      ["  https://api.openai.com/v1/embeddings/  ", "https://api.openai.com/v1"],
    ];
    for (const [input, expected] of cases) {
      expect(cube.loadSetting({ data: { baseUrl: input }, secrets: {} }, settingCtx()).baseUrl).toBe(expected);
    }
  });

  test("金鑰收斂：從標頭複製來的 Authorization／Bearer 前綴", () => {
    expect(cube.loadSetting({ data: {}, secrets: { apiKey: "Bearer sk-abc" } }, settingCtx()).apiKey).toBe("sk-abc");
    expect(
      cube.loadSetting({ data: {}, secrets: { apiKey: "Authorization: Bearer sk-abc\n" } }, settingCtx()).apiKey,
    ).toBe("sk-abc");
  });

  test("secrets 蓋過 data 的同名 key（金鑰只可能在 secrets 那一包）", () => {
    const flat = cube.loadSetting({ data: { apiKey: "舊的" }, secrets: { apiKey: "sk-new" } }, settingCtx());
    expect(flat.apiKey).toBe("sk-new");
  });
});

describe("saveSetting()：schema 說不出來的錯", () => {
  test("正常存檔：端點收斂、金鑰進 secrets、data 是完整狀態且沒有 apiKey", () => {
    const result = cube.saveSetting(
      { baseUrl: "https://api.openai.com/v1/", apiKey: "Bearer sk-abc", model: "text-embedding-3-small", dimensions: 1536 },
      settingCtx(),
    );
    expect(result.ok).toBe(true);
    expect(result.data).toEqual({
      baseUrl: "https://api.openai.com/v1",
      model: "text-embedding-3-small",
      dimensions: 1536,
    });
    expect(result.secrets).toEqual({ apiKey: "sk-abc" });
  });

  test("端點貼了完整路徑：收斂成可用的值（並記一行 log）", () => {
    const logs: string[] = [];
    const result = cube.saveSetting(
      { baseUrl: "https://api.openai.com/v1/embeddings", apiKey: "sk-abc" },
      settingCtx(logs),
    );
    expect((result.data as Record<string, unknown>).baseUrl).toBe("https://api.openai.com/v1");
    expect(logs.join()).toContain("已收斂");
  });

  test("端點帶查詢字串：擋下來（接上 /embeddings 之後查詢字串會吃掉路徑）", () => {
    const result = cube.saveSetting({ baseUrl: "https://x.test/v1?key=1", apiKey: "sk-abc" }, settingCtx());
    expect(result.ok).toBe(false);
    expect((result.errors ?? [])[0].message).toContain("查詢字串");
  });

  test("金鑰中間有空白／換行：擋下來", () => {
    expect(cube.saveSetting({ baseUrl: "https://x.test/v1", apiKey: "sk-abc def" }, settingCtx()).ok).toBe(false);
  });

  test("金鑰含非 ASCII 字元（注音符號）：擋下來並指出第幾個字", () => {
    const result = cube.saveSetting({ baseUrl: "https://x.test/v1", apiKey: "ㄉ22abc" }, settingCtx());
    expect(result.ok).toBe(false);
    expect((result.errors ?? [])[0].message).toContain("第 1 個字是「ㄉ」（U+3109）");
  });

  test("金鑰那一格貼成網址：擋下來並說出該填在哪一格", () => {
    const result = cube.saveSetting({ baseUrl: "https://x.test/v1", apiKey: "https://x.test/v1" }, settingCtx());
    expect(result.ok).toBe(false);
    expect((result.errors ?? [])[0].message).toContain("網址");
  });

  test("多個問題一次列完", () => {
    const result = cube.saveSetting({ baseUrl: "https://x.test/v1?a=1", apiKey: "sk abc" }, settingCtx());
    expect((result.errors ?? []).length).toBe(2);
  });

  test("x-immutable 的 model／dimensions 原樣留著（這顆 cube 不改它們）", () => {
    const result = cube.saveSetting(
      { baseUrl: "https://x.test/v1", apiKey: "sk", model: "m", dimensions: 768 },
      settingCtx(),
    );
    expect(result.data).toMatchObject({ model: "m", dimensions: 768 });
  });
});

describe("round trip：存檔 → 讀回 → 打出去的請求", () => {
  test("create() 用的是收斂後的值：URL 不重複 /embeddings、標頭不重複 Bearer", async () => {
    const saved = cube.saveSetting(
      { baseUrl: "https://x.test/v1/embeddings/", apiKey: "Bearer  sk-abc", model: "m", dimensions: 3 },
      settingCtx(),
    );
    const flat = cube.loadSetting({ data: saved.data as Record<string, unknown>, secrets: saved.secrets ?? {} }, settingCtx());

    let seenUrl = "";
    let seenAuth = "";
    const fake = (async (input: string | URL | Request, init?: RequestInit) => {
      seenUrl = String(input);
      seenAuth = new Headers(init?.headers).get("authorization") ?? "";
      return embeddings(3);
    }) as unknown as typeof fetch;

    const instance = await cube.create(createCtx(flat, { apiKey: String(flat.apiKey) }, fake));
    const result = await instance.embed({ texts: ["hi"] });
    expect(seenUrl).toBe("https://x.test/v1/embeddings");
    expect(seenAuth).toBe("Bearer sk-abc");
    expect(result.dim).toBe(3);
  });
});

describe("options()：設定頁「抓取選項」的模型清單", () => {
  /** 給 `options()` 用的端點：回一份 JSON，順便記下打出去的路徑與標頭。 */
  function modelsCtx(
    payload: unknown,
    init: { status?: number; body?: string } = {},
    secrets: Record<string, string> = { apiKey: "sk-abc" },
  ): { ctx: CubeContext; seen: { url: string; auth: string } } {
    const seen = { url: "", auth: "" };
    const fake = (async (input: string | URL | Request, requestInit?: RequestInit) => {
      seen.url = String(input);
      seen.auth = new Headers(requestInit?.headers).get("authorization") ?? "";
      return new Response(init.body ?? JSON.stringify(payload), {
        status: init.status ?? 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;
    return {
      ctx: { id: "official.embedding.openai-compatible", config: { baseUrl: "https://x.test/v1/" }, secrets, fetch: fake, log: () => {} },
      seen,
    };
  }

  test("OpenAI 形狀 {data:[{id}]}：去重、排序、每列都有 value 與 label", async () => {
    const { ctx, seen } = modelsCtx({
      data: [{ id: "bge-m3" }, { id: "text-embedding-3-small" }, { id: "bge-m3" }],
    });
    const options = await cube.options(ctx, "models");
    expect(seen.url).toBe("https://x.test/v1/models");
    expect(seen.auth).toBe("Bearer sk-abc");
    expect(options).toEqual([
      { value: "bge-m3", label: "bge-m3" },
      { value: "text-embedding-3-small", label: "text-embedding-3-small" },
    ]);
  });

  test("Ollama 形狀 {models:[{name}]} 與直接回字串陣列都認得", async () => {
    expect(await cube.options(modelsCtx({ models: [{ name: "nomic-embed-text" }] }).ctx, "models")).toEqual([
      { value: "nomic-embed-text", label: "nomic-embed-text" },
    ]);
    expect(await cube.options(modelsCtx(["a", "b"]).ctx, "models")).toEqual([
      { value: "a", label: "a" },
      { value: "b", label: "b" },
    ]);
  });

  test("金鑰含注音符號：講出第幾個字，不是丟一句 Header has invalid value", async () => {
    const { ctx } = modelsCtx({ data: [] }, {}, { apiKey: "ㄉ22abc" });
    await expect(cube.options(ctx, "models")).rejects.toThrow("第 1 個字是「ㄉ」（U+3109）");
  });

  test("401：說出金鑰被拒絕（不是只給 HTTP 狀態碼）", async () => {
    const { ctx } = modelsCtx({}, { status: 401, body: '{"error":"bad key"}' });
    await expect(cube.options(ctx, "models")).rejects.toThrow("金鑰被拒絕");
  });

  test("不是 JSON 或沒有模型：各自一句人話", async () => {
    await expect(cube.options(modelsCtx({}, { body: "<html>" }).ctx, "models")).rejects.toThrow("不是 JSON");
    await expect(cube.options(modelsCtx({ data: [] }).ctx, "models")).rejects.toThrow("沒有回報任何模型");
  });

  test("沒有宣告的來源：明確拒絕（不轉給任意路徑）", async () => {
    const { ctx } = modelsCtx({ data: [] });
    await expect(cube.options(ctx, "databases")).rejects.toThrow("沒有「databases」這種選項來源");
  });
});

/** 假端點：回一段指定維度的向量，順便把送出的請求記下來（驗「有沒有偷帶 dimensions」）。 */
function dimensionCtx(
  options: {
    dim?: number;
    status?: number;
    body?: string;
    config?: Record<string, unknown>;
    secrets?: Record<string, string>;
  } = {},
): { ctx: CubeContext; seen: { url: string; method: string; body: string } } {
  const seen = { url: "", method: "", body: "" };
  const fake = (async (input: string | URL | Request, init?: RequestInit) => {
    seen.url = String(input);
    seen.method = String(init?.method ?? "GET");
    seen.body = String(init?.body ?? "");
    const payload =
      options.body ??
      JSON.stringify({
        data: [{ index: 0, embedding: Array.from({ length: options.dim ?? 1024 }, () => 0.1) }],
      });
    return new Response(payload, { status: options.status ?? 200, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
  return {
    ctx: {
      id: "official.embedding.openai-compatible",
      config: { baseUrl: "https://x.test/v1/", model: "qwen3-embedding:0.6b", ...options.config },
      secrets: options.secrets ?? { apiKey: "sk-abc" },
      fetch: fake,
      log: () => {},
    },
    seen,
  };
}

describe('options("dimension")：維度用量的，不用猜', () => {
  test("實測一次 /embeddings：回量到的長度，而且不帶 dimensions 參數", async () => {
    const { ctx, seen } = dimensionCtx({ dim: 1024 });
    expect(await cube.options(ctx, "dimension")).toEqual([{ value: "1024", label: "1024 維（實測）" }]);
    expect(seen.url).toBe("https://x.test/v1/embeddings");
    expect(seen.method).toBe("POST");
    expect(seen.body).toContain("qwen3-embedding:0.6b");
    // 帶了 dimensions 就是在問「請截短成幾維」，量到的會是我們自己填的數字。
    expect(seen.body).not.toContain("dimensions");
  });

  test("設定值跟實測對不上：選項標籤就講出來（選下去就改對）", async () => {
    const { ctx } = dimensionCtx({ dim: 1024, config: { dimensions: 1536 } });
    const options = (await cube.options(ctx, "dimension")) as { label: string }[];
    expect(options[0].label).toContain("1024 維");
    expect(options[0].label).toContain("1536 對不上");
  });

  test("還沒填模型：明確說出順序（不是打一個空模型給端點）", async () => {
    const { ctx } = dimensionCtx({ config: { model: "" } });
    await expect(cube.options(ctx, "dimension")).rejects.toThrow("先選好模型");
  });

  test("端點說沒有這顆模型：把 404 翻成人話", async () => {
    const { ctx } = dimensionCtx({ status: 404, body: '{"error":"model not found"}' });
    await expect(cube.options(ctx, "dimension")).rejects.toThrow("沒有 /embeddings");
  });
});

describe("probe()：設定頁的「測試連線」真的算一次向量", () => {
  test("成功：說出模型與維度，details 帶端點與實測值", async () => {
    const { ctx } = dimensionCtx({ dim: 1024 });
    const result = (await cube.probe(ctx)) as {
      ok: boolean;
      message: string;
      details: { label: string; value: string }[];
    };
    expect(result.ok).toBe(true);
    expect(result.message).toContain("qwen3-embedding:0.6b");
    expect(result.message).toContain("1024 維");
    expect(result.message).toContain("維度留空");
    expect(result.details).toEqual(
      expect.arrayContaining([{ label: "實測維度", value: "1024 維" }]),
    );
  });

  test("設定 1536、端點回 1024：回失敗並指出兩個數字（這是最該在存檔前攔下來的錯）", async () => {
    const { ctx } = dimensionCtx({ dim: 1024, config: { dimensions: 1536 } });
    const result = (await cube.probe(ctx)) as { ok: boolean; reason: string; details: { label: string; value: string }[] };
    expect(result.ok).toBe(false);
    expect(result.reason).toContain("1024");
    expect(result.reason).toContain("1536");
    expect(result.details).toEqual(expect.arrayContaining([{ label: "設定的維度", value: "1536 維" }]));
  });

  test("沒填金鑰／沒填模型：不連出去，直接說缺什麼", async () => {
    const noKey = (await cube.probe(dimensionCtx({ secrets: {} }).ctx)) as { ok: boolean; reason: string };
    expect(noKey.ok).toBe(false);
    expect(noKey.reason).toContain("API Key");
    const noModel = (await cube.probe(dimensionCtx({ config: { model: "" } }).ctx)) as { ok: boolean; reason: string };
    expect(noModel.ok).toBe(false);
    expect(noModel.reason).toContain("模型");
  });

  test("金鑰打錯字：講出第幾個字（跟其他入口同一句）", async () => {
    const result = (await cube.probe(dimensionCtx({ secrets: { apiKey: "ㄉ22abc" } }).ctx)) as {
      ok: boolean;
      reason: string;
    };
    expect(result.ok).toBe(false);
    expect(result.reason).toContain("第 1 個字是「ㄉ」（U+3109）");
  });

  test("401：說出金鑰被拒絕", async () => {
    const result = (await cube.probe(dimensionCtx({ status: 401, body: '{"error":"bad key"}' }).ctx)) as {
      ok: boolean;
      reason: string;
    };
    expect(result.ok).toBe(false);
    expect(result.reason).toContain("金鑰被拒絕");
  });
});

describe("dimensions 留空＝自動", () => {
  test("沒有 dimensions：不送參數，回端點實際的長度", async () => {
    let sent = "";
    const fake = (async (_input: string | URL | Request, init?: RequestInit) => {
      sent = String(init?.body ?? "");
      return embeddings(7);
    }) as unknown as typeof fetch;
    const instance = await cube.create(createCtx({ baseUrl: "https://x.test/v1", model: "m" }, { apiKey: "sk" }, fake));
    const result = await instance.embed({ texts: ["hi"] });
    expect(sent).not.toContain("dimensions");
    expect(result.dim).toBe(7);
  });
});
