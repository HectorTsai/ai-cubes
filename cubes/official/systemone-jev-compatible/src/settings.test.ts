/**
 * 這顆 cube 的設定收斂（`loadSetting()`／`saveSetting()`）。
 *
 * 跟 `official.embedding.openai-compatible` 是同一組貼法（端點多帶一段路徑、金鑰
 * 多帶 `Bearer `），差別在：這顆接的是 `/decide`、`apiKey` 是**選填**、端點沒填時
 * 直接丟錯而不是打到預設端點。
 *
 * 驗三件事：
 *
 *   1. 貼進來的端點／金鑰收斂成「送出去一定對」的樣子
 *   2. `schema` 說不出來的錯在**存檔時**擋下來（不是等到執行時 404／401）
 *   3. 沒填金鑰時**不送空的** `Authorization` 標頭（很多端點看到 `Bearer ` 就 401）
 */
import { describe, expect, test } from "bun:test";
import cube from "./index.ts";
import type { CubeContext, CubeSettingContext } from "@aicubes/cube-sdk";

/** `loadSetting()`／`saveSetting()` 的環境（平台只給這三個欄位）。 */
function settingCtx(logs: string[] = []): CubeSettingContext {
  return {
    id: "official.systemone.jev-compatible",
    version: "1.2.0",
    log: (...args: unknown[]) => logs.push(args.map((item) => String(item)).join(" ")),
  };
}

/** `create()` 的環境：`fetch` 由測試自己給。 */
function createCtx(config: Record<string, unknown>, secrets: Record<string, string> = {}, fetchImpl?: typeof fetch): CubeContext {
  return { id: "official.systemone.jev-compatible", config, secrets, fetch: fetchImpl, log: () => {} };
}

/** 一題「是非」與假的 `decide` 回應。 */
const question = { id: "q1", type: "noul" };
function decision(): Response {
  return new Response(JSON.stringify({ answers: [{ id: "q1", probability: 0.8 }] }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

describe("loadSetting()：資料庫那兩包 → 這顆 cube 看的形狀", () => {
  test("端點收斂：結尾斜線、誤貼的 /decide、前後空白", () => {
    const cases: [string, string][] = [
      ["https://api.jev.ai/v1/", "https://api.jev.ai/v1"],
      ["https://api.jev.ai/v1/decide", "https://api.jev.ai/v1"],
      [" https://api.jev.ai/v1/decide/ ", "https://api.jev.ai/v1"],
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

  test("多個問題一次列完", () => {
    const result = cube.saveSetting({ baseUrl: "https://x.test/v1?a=1", apiKey: "sk abc" }, settingCtx());
    expect((result.errors ?? []).length).toBe(2);
  });

  test("端點貼了完整路徑：收斂並記一行 log", () => {
    const logs: string[] = [];
    cube.saveSetting({ baseUrl: "https://x.test/v1/decide" }, settingCtx(logs));
    expect(logs.join()).toContain("已收斂");
  });
});

describe("round trip：存檔 → 讀回 → 打出去的請求", () => {
  test("URL 不重複 /decide、標頭不重複 Bearer", async () => {
    const saved = cube.saveSetting(
      { baseUrl: "https://x.test/v1/decide/", apiKey: "Bearer  sk-abc", model: "jev-1" },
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
    expect(seen.url).toBe("https://x.test/v1/decide");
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
