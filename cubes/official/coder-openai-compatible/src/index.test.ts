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
async function instanceOf(fetchImpl: typeof fetch) {
  const ctx = createCtx({}, { apiKey: "sk-test" }, fetchImpl);
  const instance = (await cube.create?.(ctx)) as {
    run: (action: string, payload?: unknown) => Promise<{ text: string; usage: { completionTokens: number } }>;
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
});
