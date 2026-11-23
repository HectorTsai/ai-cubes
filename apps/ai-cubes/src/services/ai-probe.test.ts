/**
 * 「抓取模型」與「測試設定」的單元測試。
 *
 * 這兩件事都是打真的 HTTP：所以測試裡起一個小小的 Bun.serve，而不是把
 * `fetch` 換掉 —— 要驗的正是「怎麼組 URL、帶什麼 header、錯誤訊息長什麼樣」。
 */

import { afterEach, describe, expect, test } from "bun:test";
import { listAiModels, parseAiModels, probeAiEndpoint } from "./ai-probe";

const servers: { stop: () => void }[] = [];

function serve(handler: (request: Request) => Response | Promise<Response>): string {
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: handler });
  servers.push({ stop: () => server.stop(true) });
  return `http://127.0.0.1:${server.port}`;
}

afterEach(() => {
  for (const server of servers.splice(0)) server.stop();
});

describe("parseAiModels", () => {
  test("OpenAI 的 data[].id（含 vLLM、LM Studio）", () => {
    expect(parseAiModels({ object: "list", data: [{ id: "gpt-4.1-mini" }, { id: "gpt-4o" }] })).toEqual([
      "gpt-4.1-mini",
      "gpt-4o",
    ]);
  });

  test("Ollama /api/tags 的 models[].name", () => {
    expect(parseAiModels({ models: [{ name: "qwen3:4b" }, { name: "llama3.2:3b" }] })).toEqual([
      "llama3.2:3b",
      "qwen3:4b",
    ]);
  });

  test("直接回陣列、字串元素也收", () => {
    expect(parseAiModels(["b-model", "a-model"])).toEqual(["a-model", "b-model"]);
  });

  test("去重、排序、丟掉空字串", () => {
    expect(parseAiModels([{ id: "b" }, { id: "a" }, { id: "a" }, { id: "   " }, {}])).toEqual(["a", "b"]);
  });

  test("認不得的形狀回空陣列（交給呼叫端說「沒有回報任何模型」）", () => {
    expect(parseAiModels({ error: "nope" })).toEqual([]);
    expect(parseAiModels(null)).toEqual([]);
    expect(parseAiModels("text")).toEqual([]);
  });
});

describe("listAiModels", () => {
  test("成功時回傳排序後的清單", async () => {
    const baseUrl = serve(() =>
      Response.json({ data: [{ id: "zeta" }, { id: "alpha" }] }),
    );
    const result = await listAiModels({ baseUrl, apiKey: "" });
    expect(result.ok).toBe(true);
    expect(result.models).toEqual(["alpha", "zeta"]);
    expect(result.message).toBeNull();
  });

  test("有金鑰就帶 Authorization，沒有就不帶", async () => {
    const seen: (string | null)[] = [];
    const baseUrl = serve((request) => {
      seen.push(request.headers.get("authorization"));
      return Response.json({ data: [{ id: "m" }] });
    });
    await listAiModels({ baseUrl, apiKey: "sk-test" });
    await listAiModels({ baseUrl, apiKey: "" });
    expect(seen).toEqual(["Bearer sk-test", null]);
  });

  test("端點尾端的斜線不影響（不會變成 //models）", async () => {
    const paths: string[] = [];
    const baseUrl = serve((request) => {
      paths.push(new URL(request.url).pathname);
      return Response.json({ data: [{ id: "m" }] });
    });
    await listAiModels({ baseUrl: `${baseUrl}/v1/`, apiKey: "" });
    expect(paths).toEqual(["/v1/models"]);
  });

  test("401 講成「金鑰被拒絕」而不是丟一個 JSON 給人看", async () => {
    const baseUrl = serve(() => Response.json({ error: "bad key" }, { status: 401 }));
    const result = await listAiModels({ baseUrl, apiKey: "sk-wrong" });
    expect(result.ok).toBe(false);
    expect(result.message).toContain("401");
    expect(result.message).toContain("金鑰被拒絕");
  });

  test("404 提醒端點要指到 /v1 這一層", async () => {
    const baseUrl = serve(() => new Response("not found", { status: 404 }));
    const result = await listAiModels({ baseUrl, apiKey: "" });
    expect(result.ok).toBe(false);
    expect(result.message).toContain("404");
    expect(result.message).toContain("/v1");
  });

  test("回的不是 JSON 時講清楚", async () => {
    const baseUrl = serve(() => new Response("<html>proxy</html>", { status: 200 }));
    const result = await listAiModels({ baseUrl, apiKey: "" });
    expect(result.ok).toBe(false);
    expect(result.message).toContain("不是 JSON");
  });

  test("清單是空的也算失敗（不是「成功但沒東西可選」）", async () => {
    const baseUrl = serve(() => Response.json({ data: [] }));
    const result = await listAiModels({ baseUrl, apiKey: "" });
    expect(result.ok).toBe(false);
    expect(result.message).toContain("沒有回報任何模型");
  });

  test("連不上時把原因帶回來", async () => {
    // 9876 這裡沒有人聽：要求一個「連線被拒」的錯誤，而不是等逾時。
    const result = await listAiModels({ baseUrl: "http://127.0.0.1:9876/v1", apiKey: "" });
    expect(result.ok).toBe(false);
    expect(result.message).toContain("連不到端點");
  });
});

describe("probeAiEndpoint", () => {
  test("成功時回報模型與耗時", async () => {
    const baseUrl = serve(() =>
      Response.json({ choices: [{ message: { content: "pong" } }] }),
    );
    const result = await probeAiEndpoint({ baseUrl, model: "mock-1", apiKey: "sk-test" });
    expect(result.ok).toBe(true);
    expect(result.message).toContain("mock-1");
    expect(result.message).toContain("pong");
  });

  test("401 直接把端點的訊息帶回來", async () => {
    const baseUrl = serve(() => Response.json({ error: "invalid key" }, { status: 401 }));
    const result = await probeAiEndpoint({ baseUrl, model: "mock-1", apiKey: "sk-wrong" });
    expect(result.ok).toBe(false);
    expect(result.message).toContain("401");
    expect(result.message).toContain("invalid key");
  });
});
