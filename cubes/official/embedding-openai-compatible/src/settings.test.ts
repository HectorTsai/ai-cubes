/**
 * 這顆 cube 的設定收斂（`loadSetting()`／`saveSetting()`）。
 *
 * 跟 `official.ai.openai-compatible` 是同一組貼法（端點多帶一段路徑、金鑰多帶
 * `Bearer `），所以驗的也是同一組事 —— 差別在這顆只接 `/embeddings`、沒有
 * `extraBody`、沒有 `probe()`／`options()`。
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
    version: "2.2.0",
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
