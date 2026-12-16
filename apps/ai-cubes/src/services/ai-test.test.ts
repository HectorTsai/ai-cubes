/**
 * `services/ai-test.ts` 的測試：把「AI 模型測試」當黑箱，只驗它對外承諾的事。
 *
 * 這裡用**真的檔案**（暫存目錄裡的一顆假 cube）而不是 mock import：風險就在
 * 「模組怎麼載、設定怎麼交、串流怎麼量、逾時怎麼收」，全部 mock 掉就什麼都沒驗到。
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { ensureDirs, openStore, resolvePaths } from "@aicubes/kernel";
import type { InstallationView, PlatformStore } from "@aicubes/kernel";
import type { AppConfig, Deps } from "../config";
import { testDeps } from "./test-support";
import {
  AI_TEST_SLOW_FIRST_TOKEN_MS,
  AI_TEST_SLOW_TOKENS_PER_SECOND,
  AI_TEST_STEP_LABELS,
  AI_TEST_STEPS,
  aiTestProgressOf,
  aiTestSupported,
  aiTestStepsFor,
  isTransportError,
  runAiTestStep,
} from "./ai-test";

const ENTRY = "dist/index.js";

/** 一顆假 AI cube：行為由 `ctx.config.mode` 決定（ok／fail／hang／empty／no-stream）。 */
function writeCube(cubesDir: string, body: string): void {
  const dir = join(cubesDir, "test.ai", "1.0.0", "dist");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "index.js"), body, "utf8");
}

const OK_CUBE = `export default {
  async create(ctx) {
    var mode = ctx.config.mode;
    return {
      async chat(req, signal) {
        if (mode === "fail") throw new Error("端點連不上：測試用");
        if (mode === "hang") return await new Promise(function () {});
        return { text: "", toolCalls: [], usage: { promptTokens: 1, completionTokens: 1 }, finishReason: "length" };
      },
      async *stream(req, signal) {
        if (mode === "fail") throw new Error("AI provider 500: 測試用");
        if (mode === "hang") return await new Promise(function () {});
        if (mode === "empty") {
          yield { type: "done", usage: { promptTokens: 1, completionTokens: 0 }, finishReason: "stop" };
          return;
        }
        if (mode === "thinking-only") {
          yield { type: "done", usage: { promptTokens: 10, completionTokens: 1024 }, finishReason: "length" };
          return;
        }
        if (mode === "thinking-mixed") {
          await new Promise(function (resolve) { setTimeout(resolve, 20); });
          yield { type: "delta", text: "水的沸點大約是100°C。" };
          yield { type: "done", usage: { promptTokens: 10, completionTokens: 300 }, finishReason: "stop" };
          return;
        }
        await new Promise(function (resolve) { setTimeout(resolve, 20); });
        yield { type: "delta", text: "水的沸點大約是" };
        yield { type: "delta", text: "100°C。" };
        yield { type: "done", usage: { promptTokens: 10, completionTokens: 12 }, finishReason: "stop" };
      },
    };
  },
};`;

function installation(input: { timeoutMs?: number; provides?: { capability: string; version: string }[] } = {}): InstallationView {
  const version = "1.0.0";
  return {
    id: "inst_ai",
    cubeVersionId: `cv_test.ai_${version}`,
    config: {},
    status: "active",
    isolationLevel: "worker",
    version: {
      id: `cv_test.ai_${version}`,
      cubeId: "test.ai",
      version,
      type: "ai-cube",
      name: "Stub",
      manifest: {
        schemaVersion: "1.0",
        id: "test.ai",
        name: "Stub",
        version,
        type: "ai-cube",
        apiVersion: "^1.0.0",
        runtime: "worker",
        entry: ENTRY,
        limits: { timeoutMs: input.timeoutMs ?? 5_000, maxConcurrency: 1, memoryMb: 32 },
        permissions: [],
        provides: input.provides ?? [{ capability: "ai.provider", version: "1.0" }],
        requires: [],
      },
    } as never,
  } as InstallationView;
}

describe("ai-test", () => {
  let root: string;
  let cubesDir: string;
  let store: PlatformStore;
  let deps: Deps;

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), "aicubes-ai-test-"));
    const paths = resolvePaths(root);
    ensureDirs(paths);
    cubesDir = paths.cubesDir;
    store = await openStore(paths.systemDb);
    deps = testDeps(store, { paths } as unknown as AppConfig);
    writeCube(cubesDir, OK_CUBE);
  });

  afterEach(async () => {
    await store.close();
    rmSync(root, { recursive: true, force: true });
  });

  test("步驟的名稱與順序是畫面與訊息的共同契約", () => {
    expect(AI_TEST_STEPS).toEqual([
      "warmup",
      "capabilities",
      "first-token",
      "throughput",
      "quality",
      "quality-deep",
    ]);
    for (const step of AI_TEST_STEPS) {
      expect(AI_TEST_STEP_LABELS[step].length).toBeGreaterThan(0);
    }
    // 門檻只有一份定義：首字 5 秒、生成速度 10 token/秒。畫面用 `data-*` 帶同一份。
    expect(AI_TEST_SLOW_FIRST_TOKEN_MS).toBe(5000);
    expect(AI_TEST_SLOW_TOKENS_PER_SECOND).toBe(10);
  });

  test("暖機：回 ok 與耗時，並說清楚不列入判定", async () => {
    const result = await runAiTestStep(deps, installation(), {
      config: { mode: "ok" },
      secrets: {},
      step: "warmup",
    });
    expect(result.ok).toBe(true);
    expect(result.label).toBe(AI_TEST_STEP_LABELS.warmup);
    expect(result.message).toContain("不列入判定");
    expect(result.ms).toBeGreaterThanOrEqual(0);
    // 暖機沒有量首字或速度：畫面不能拿它去判太慢。
    expect(result.firstTokenMs).toBeUndefined();
    expect(result.tokensPerSecond).toBeUndefined();
  });

  test("首字延遲：量到第一個字的時間，並帶回答案摘要", async () => {
    const result = await runAiTestStep(deps, installation(), {
      config: { mode: "ok" },
      secrets: {},
      step: "first-token",
    });
    expect(result.ok).toBe(true);
    // 假 cube 在吐第一個字之前先等 20ms。
    expect(result.firstTokenMs).toBeGreaterThanOrEqual(15);
    expect(result.ms).toBeGreaterThanOrEqual(result.firstTokenMs ?? 0);
    expect(result.answer).toContain("水的沸點");
    expect(result.message).toContain("第一個字");
    // 12 個 token、答案本身就用掉大半：不是思考型。
    expect(result.thinking).toBeUndefined();
  });

  test("生成速度：用 cube 回報的 completionTokens 算每秒幾個", async () => {
    const result = await runAiTestStep(deps, installation(), {
      config: { mode: "ok" },
      secrets: {},
      step: "throughput",
    });
    expect(result.ok).toBe(true);
    expect(result.completionTokens).toBe(12);
    expect(result.tokensPerSecond).toBeGreaterThan(0);
    expect(result.message).toContain("每秒");
  });

  test("端點失敗：把 cube 的那句話原樣帶回來（不變 500）", async () => {
    const result = await runAiTestStep(deps, installation(), {
      config: { mode: "fail" },
      secrets: {},
      step: "first-token",
    });
    expect(result.ok).toBe(false);
    expect(result.message).toContain("AI provider 500");
    expect(result.tokensPerSecond).toBeUndefined();
  });

  test("暖機卡住：manifest 的時限到了就回「沒有回應」", async () => {
    const result = await runAiTestStep(deps, installation({ timeoutMs: 40 }), {
      config: { mode: "hang" },
      secrets: {},
      step: "warmup",
    });
    expect(result.ok).toBe(false);
    expect(result.message).toContain("沒有回應");
  });

  test("串流卡住：逾時會中止請求，不是讓請求掛到天亮", async () => {
    const result = await runAiTestStep(deps, installation({ timeoutMs: 40 }), {
      config: { mode: "hang" },
      secrets: {},
      step: "first-token",
    });
    expect(result.ok).toBe(false);
    expect(result.message).toContain("沒有回應");
  });

  test("串流一個字都沒有：說「收不到文字」，不是當成 0 秒很快", async () => {
    const result = await runAiTestStep(deps, installation(), {
      config: { mode: "empty" },
      secrets: {},
      step: "first-token",
    });
    expect(result.ok).toBe(false);
    expect(result.message).toContain("沒有收到任何文字");
  });

  test("額度全被思考吃掉：回「思考型模型」（ok，不是測試失敗）", async () => {
    const result = await runAiTestStep(deps, installation(), {
      config: { mode: "thinking-only" },
      secrets: {},
      step: "first-token",
    });
    // 這不是「連不上」也不是「測試沒有完成」：畫面要能說「這是在思考」，
    // 把一顆想得比較久的模型說成壞掉的模型是錯的。
    expect(result.ok).toBe(true);
    expect(result.thinking).toBe(true);
    expect(result.thinkingTokens).toBe(1024);
    expect(result.firstTokenMs).toBeUndefined();
    // 首字那列講的是「多久看到第一個字」，不能順便塞一個速度進去：
    // 畫面會把它顯示成「每秒幾個 token」，讀起來像兩個數字。
    expect(result.tokensPerSecond).toBeUndefined();
    expect(result.message).toContain("都在思考");
  });

  test("思考型模型：答案有出來，但大部分 token 花在思考", async () => {
    const result = await runAiTestStep(deps, installation(), {
      config: { mode: "thinking-mixed" },
      secrets: {},
      step: "first-token",
    });
    expect(result.ok).toBe(true);
    expect(result.thinking).toBe(true);
    // 300 個 token 裡，答案大約 9 個：其餘都是想出來的。
    expect(result.thinkingTokens).toBeGreaterThan(200);
    expect(result.firstTokenMs).toBeGreaterThanOrEqual(0);
    expect(result.message).toContain("第一個字");
  });

  test("生成速度那步也全在思考：速度照算，不是「量不到」", async () => {
    const result = await runAiTestStep(deps, installation(), {
      config: { mode: "thinking-only" },
      secrets: {},
      step: "throughput",
    });
    expect(result.ok).toBe(true);
    expect(result.thinking).toBe(true);
    expect(result.thinkingTokens).toBe(1024);
    expect(result.firstTokenMs).toBeUndefined();
    // 同一列印「18 秒」、結論卻說「生成速度沒有量到」是使用者實際踩到的 bug：
    // 思考的 token 也是 token，吞吐量（token ÷ 整段時間）本來就算得出來。
    expect(result.tokensPerSecond).toBeGreaterThan(0);
    expect(result.message).toContain("1024 個 token");
    expect(result.message).toContain("每秒");
  });

  test("cube 沒有實作 stream()：說清楚缺哪個方法", async () => {
    writeCube(cubesDir, `export default { async create() { return {}; } };`);
    const result = await runAiTestStep(deps, installation(), {
      config: {},
      secrets: {},
      step: "throughput",
    });
    expect(result.ok).toBe(false);
    expect(result.message).toContain("stream");
  });

  test("能力判斷看 manifest 的 provides，不看插槽 key", () => {
    expect(aiTestSupported(installation())).toBe(true);
    expect(aiTestSupported(installation({ provides: [] }))).toBe(false);
    expect(
      aiTestSupported(installation({ provides: [{ capability: "systemone.decide", version: "1.0" }] })),
    ).toBe(false);
  });

  test("沒有 capabilities() 的 Cube 不跑能力步驟", () => {
    expect(aiTestStepsFor(false)).not.toContain("capabilities");
    expect(aiTestStepsFor(true)).toContain("capabilities");
    expect(aiTestStepsFor(false)).toContain("quality");
  });

  test("能力步驟：把 Cube 的 profile 原樣帶回來，不寫任何東西", async () => {
    writeCube(
      cubesDir,
      `export default {
        async create() { return {}; },
        async capabilities() {
          return {
            ok: true,
            profile: {
              probedAt: 1,
              forConfig: { baseUrl: "x", model: "m", extraBody: {} },
              reasoning: true,
              defaultThinking: true,
              enable: true,
              disable: true,
              efforts: [],
              summary: ["會思考", "可以關閉思考"],
              recommendedDefault: "medium",
            },
          };
        },
      };`,
    );
    const result = await runAiTestStep(deps, installation(), {
      config: {},
      secrets: {},
      step: "capabilities",
    });
    expect(result.ok).toBe(true);
    expect(result.profile).toBeTruthy();
    expect(result.summary).toEqual(["會思考", "可以關閉思考"]);
    expect(result.recommendedDefault).toBe("medium");
  });

  test("Cube 沒實作 capabilities()：能力步驟回一句人話", async () => {
    const result = await runAiTestStep(deps, installation(), {
      config: {},
      secrets: {},
      step: "capabilities",
    });
    expect(result.ok).toBe(false);
    expect(result.message).toContain("沒有提供推理能力偵測");
  });

  test("能力步驟：逐項進度看得出來（9 個小請求各一筆，跑完打勾、沒送寫沒送）", async () => {
    writeCube(
      cubesDir,
      `export default {
        async create() { return {}; },
        async capabilities(ctx) {
          const http = ctx.fetch;
          if (typeof http !== "function") return { ok: true, profile: { reasoning: false, summary: [] } };
          const call = (body) => http("http://fake-endpoint/v1/chat/completions", {
            method: "POST",
            body: JSON.stringify(body),
          });
          // 慢模型走有界重試：基準兩次都送、關思考兩種都試、分級那五筆整段不送。
          await call({ model: "m", max_tokens: 128 });
          await call({ model: "m", max_tokens: 128 });
          await call({ model: "m", reasoning_effort: "none" });
          await call({ model: "m", chat_template_kwargs: { enable_thinking: false } });
          return {
            ok: true,
            profile: {
              reasoning: false,
              summary: ["測不到思考"],
              evidence: {
                off: { chat_template_kwargs: { ok: true, skipped: true } },
                levels: { minimal: { skipped: true } },
              },
            },
          };
        },
      };`,
    );
    // 能力偵測自己打 http：用一個假的 fetch 把所有請求回 200（平台那層只觀察、不改）。
    const originalFetch = globalThis.fetch;
    const asked: string[] = [];
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      asked.push(String(init?.body ?? ""));
      return { ok: true, status: 200 } as unknown as Response;
    }) as unknown as typeof fetch;
    try {
      const result = await runAiTestStep(deps, installation(), {
        config: {},
        secrets: {},
        step: "capabilities",
        progressId: "mt-test-run",
      });
      expect(result.ok).toBe(true);
      // 真的送出去的 4 個請求，平台都看到了。
      expect(asked.length).toBe(4);
      const lines = result.breakdown ?? [];
      // 清單是「計畫的 9 筆」對上「真的送的」：順序照畫面，不照請求到達順序。
      expect(lines.map((line) => line.id)).toEqual([
        "base",
        "base-again",
        "off-effort",
        "off-kwargs",
        "level:minimal",
        "level:low",
        "level:medium",
        "level:high",
        "level:xhigh",
      ]);
      expect(lines.find((line) => line.id === "base")).toMatchObject({ state: "done", ms: expect.any(Number) });
      expect(lines.find((line) => line.id === "base-again")).toMatchObject({ state: "done" });
      expect(lines.find((line) => line.id === "off-effort")).toMatchObject({ state: "done" });
      // 128 token 上限的那兩筆要說清楚為什麼（不是正常路徑的基準）。
      expect(lines.find((line) => line.id === "base")?.note).toContain("128 token 上限");
      // 沒送到的：有 evidence 的就照它說（跳過分級取樣／不必再試），其餘寫「沒有送」。
      expect(lines.find((line) => line.id === "level:minimal")).toMatchObject({
        state: "skipped",
        note: "模型太慢，跳過分級取樣",
      });
      expect(lines.find((line) => line.id === "level:high")?.note).toBe("這一輪沒有送這個請求");

      // 等待中輪詢得到的就是這幾筆（跑完標 done，前端不必再問）。
      const live = aiTestProgressOf("mt-test-run");
      expect(live?.done).toBe(true);
      expect(live?.events.map((event) => event.id)).toEqual([
        "base",
        "base-again",
        "off-effort",
        "off-kwargs",
      ]);
      expect(live?.events.every((event) => event.state === "done")).toBe(true);
      expect(aiTestProgressOf("mt-test-run")?.events[0]).toMatchObject({ label: "基準" });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("沒有 progressId 就不觀察：cube 拿不到 ctx.fetch，回傳也沒有逐項清單", async () => {
    writeCube(
      cubesDir,
      `export default {
        async create() { return {}; },
        async capabilities(ctx) {
          // 沒有 progressId 時平台不給 fetch：cube 不該因此壞掉（它會退回自己的 fetch）。
          if (typeof ctx.fetch === "function") {
            await ctx.fetch("http://fake-endpoint/v1/chat/completions", { method: "POST", body: "{}" });
          }
          return { ok: true, profile: { reasoning: false, summary: [] } };
        },
      };`,
    );
    const originalFetch = globalThis.fetch;
    let asked = 0;
    globalThis.fetch = (async () => {
      asked += 1;
      return { ok: true, status: 200 } as unknown as Response;
    }) as unknown as typeof fetch;
    try {
      const result = await runAiTestStep(deps, installation(), {
        config: {},
        secrets: {},
        step: "capabilities",
      });
      expect(result.ok).toBe(true);
      expect(result.breakdown).toBeUndefined();
      // 沒人要看，就不包 fetch（行為跟以前完全一樣）。
      expect(asked).toBe(0);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("品質步驟：基礎 6 題與深入 5 題分開跑；程式題真的執行、看圖能力記成 ok", async () => {
    writeCube(
      cubesDir,
      `export default {
        async create() {
          return {
            async chat(req) {
              // 看圖題的 content 是陣列（文字＋圖片），一般題是字串：用整包 JSON
              // 找關鍵字，兩種形狀都匹配得到。
              const raw = JSON.stringify(req.messages || []);
              const text = String((req.messages || [{}])[0].content || "");
              const answer = (value) => ({ text: value, toolCalls: [], usage: { promptTokens: 1, completionTokens: 1 }, finishReason: "stop" });
              if (text.includes("17×23+29×7")) return answer("594");
              if (text.includes("17 隻雞")) return answer("24");
              if (text.includes("HELLO WORLD")) return answer("hello world");
              if (text.includes("小明")) return answer('{"name":"小明","age":12}');
              if (text.includes("最高的山")) return answer("A");
              if (text.includes("台北") && text.includes("幾點")) {
                return { text: "", toolCalls: [{ type: "tool_call", id: "t1", name: "get_time", args: { timezone: "Asia/Taipei" } }], usage: { promptTokens: 1, completionTokens: 1 }, finishReason: "tool_calls" };
              }
              if (text.includes("質數")) return answer("25");
              if (text.includes("837")) return answer("246,078");
              if (text.includes("reverseWords")) return answer("function reverseWords(s) { return s.trim().split(/\\\\s+/).reverse().join(' '); }");
              if (text.includes("polyline")) return answer('<svg viewBox="0 0 200 200"><polyline points="0,200 67,0 133,150 200,50" /></svg>');
              if (raw.includes("image_url")) return answer("3");
              return answer("不知道");
            },
          };
        },
      };`,
    );
    const base = await runAiTestStep(deps, installation({ timeoutMs: 60_000 }), {
      config: { defaultReasoning: "medium" },
      secrets: {},
      step: "quality",
    });
    expect(base.ok).toBe(true);
    expect(base.quality?.score).toBe(6);
    expect(base.quality?.total).toBe(6);
    expect(base.quality?.items.filter((item) => !item.ok)).toEqual([]);
    // 看圖在深入那一段：基礎只有語言與工具題。
    expect(base.quality?.vision).toBeUndefined();

    const deep = await runAiTestStep(deps, installation({ timeoutMs: 60_000 }), {
      config: { defaultReasoning: "medium" },
      secrets: {},
      step: "quality-deep",
    });
    expect(deep.ok).toBe(true);
    expect(deep.quality?.score).toBe(5);
    expect(deep.quality?.total).toBe(5);
    expect(deep.quality?.items.map((item) => item.id)).toEqual([
      "prime",
      "multiply",
      "code",
      "svg",
      "vision",
    ]);
    expect(deep.quality?.vision?.state).toBe("ok");
  });

  test("agent 多步題：查客戶 → 用回傳的 id 查訂單 → 寄摘要（三輪）算過", async () => {
    // 實際的 agent 迴圈一輪只推進一步，所以測試照迴圈的方式一輪一輪回填工具結果。
    // 第二步的 customer_id 只能用第一步回傳的 3007：這個 mock 就是照這個形狀寫的。
    writeCube(
      cubesDir,
      `export default {
        async create() {
          return {
            async chat(req) {
              const messages = req.messages || [];
              const toolCount = messages.filter(function (m) { return m && m.role === "tool"; }).length;
              const reply = (toolCalls) => ({ text: "", toolCalls: toolCalls, usage: { promptTokens: 1, completionTokens: 1 }, finishReason: "tool_calls" });
              if (toolCount === 0) return reply([{ name: "find_customer", args: { name: "王小明" } }]);
              if (toolCount === 1) return reply([{ name: "list_orders", args: { customer_id: 3007 } }]);
              return reply([{ name: "send_summary", args: { to: "ops@example.com", subject: "訂單摘要", body: "共 3 筆" } }]);
            },
            async *stream() {
              yield { type: "done", usage: { promptTokens: 1, completionTokens: 0 }, finishReason: "stop" };
            },
          };
        },
      };`,
    );
    const result = await runAiTestStep(deps, installation({ timeoutMs: 60_000 }), {
      config: { defaultReasoning: "medium" },
      secrets: {},
      step: "agent",
    });
    const chain = result.quality?.items.find((item) => item.id === "agent-tool-chain");
    expect(chain?.ok).toBe(true);
  });

  test("agent 多步題：做完第一步就停（沒用回傳的 id 繼續）不算過", async () => {
    writeCube(
      cubesDir,
      `export default {
        async create() {
          return {
            async chat() {
              return { text: "找到客戶了", toolCalls: [{ name: "find_customer", args: { name: "王小明" } }], usage: { promptTokens: 1, completionTokens: 1 }, finishReason: "tool_calls" };
            },
            async *stream() {
              yield { type: "done", usage: { promptTokens: 1, completionTokens: 0 }, finishReason: "stop" };
            },
          };
        },
      };`,
    );
    const result = await runAiTestStep(deps, installation({ timeoutMs: 60_000 }), {
      config: { defaultReasoning: "medium" },
      secrets: {},
      step: "agent",
    });
    const chain = result.quality?.items.find((item) => item.id === "agent-tool-chain");
    expect(chain?.ok).toBe(false);
  });

  test("深入測試：程式碼跑不動＝那一題不算對，並留下哪個案例錯", async () => {
    writeCube(
      cubesDir,
      `export default {
        async create() {
          return {
            async chat(req) {
              const text = String((req.messages || [{}])[0].content || "");
              const answer = (value) => ({ text: value, toolCalls: [], usage: { promptTokens: 1, completionTokens: 1 }, finishReason: "stop" });
              // 少了 trim：三個基本案例過，邊界案例錯 —— 這正是這一題要抓的。
              if (text.includes("reverseWords")) return answer("function reverseWords(s) { return s.split(' ').reverse().join(' '); }");
              return answer("不知道");
            },
          };
        },
      };`,
    );
    const result = await runAiTestStep(deps, installation({ timeoutMs: 60_000 }), {
      config: { defaultReasoning: "medium" },
      secrets: {},
      step: "quality-deep",
    });
    const code = result.quality?.items.find((item) => item.id === "code");
    expect(code?.ok).toBe(false);
    expect(code?.answer).toContain("3/4");
  });

  test("畫圖題答錯：畫面印「y 方向反了」，不是把整段 SVG 原文倒進畫面", async () => {
    writeCube(
      cubesDir,
      `export default {
        async create() {
          return {
            async chat(req) {
              const text = String((req.messages || [{}])[0].content || "");
              const answer = (value) => ({ text: value, toolCalls: [], usage: { promptTokens: 1, completionTokens: 1 }, finishReason: "stop" });
              // 實測 Qwen3.6-35B（medium）偶爾的答案：把資料值直接當 y，圖上下顛倒。
              if (text.includes("polyline")) return answer('<svg viewBox="0 0 200 200"><polyline points="0,10 66.67,90 133.33,30 200,70" fill="none" stroke="black"/></svg>');
              return answer("不知道");
            },
          };
        },
      };`,
    );
    const result = await runAiTestStep(deps, installation({ timeoutMs: 60_000 }), {
      config: { defaultReasoning: "medium" },
      secrets: {},
      step: "quality-deep",
    });
    const svg = result.quality?.items.find((item) => item.id === "svg");
    expect(svg?.ok).toBe(false);
    expect(svg?.answer).toContain("上下顛倒");
    // 原因要短：不能把整段 SVG 原文當答案印出來。
    expect(svg?.answer ?? "").not.toContain("<polyline");
  });

  test("品質題逾時：記成 failure=timeout，不是「答錯」", async () => {
    // 實際踩到的：Sage-A1.5-Loom 在一句「只輸出小寫英文」上想了 2,300+ 個 token，
    // 25 秒到了還沒吐答案。畫面上寫成「答錯」會讓人以為它不會，換模型就換錯。
    writeCube(
      cubesDir,
      `export default {
        async create() {
          return {
            async chat(req) {
              const text = String((req.messages || [{}])[0].content || "");
              if (text.includes("17×23+29×7")) {
                const error = new Error("超過 25 秒還沒有回應");
                error.name = "TimeoutError";
                throw error;
              }
              return { text: "不知道", toolCalls: [], usage: { promptTokens: 1, completionTokens: 1 }, finishReason: "stop" };
            },
          };
        },
      };`,
    );
    const result = await runAiTestStep(deps, installation({ timeoutMs: 60_000 }), {
      config: { defaultReasoning: "medium" },
      secrets: {},
      step: "quality",
    });
    const math = result.quality?.items.find((item) => item.id === "math");
    expect(math?.ok).toBe(false);
    expect(math?.failure).toBe("timeout");
    // 其它題是「有答案、判錯」，兩種不能混在一起。
    const logic = result.quality?.items.find((item) => item.id === "logic");
    expect(logic?.failure).toBeUndefined();
  });

  test("連線被端點關掉：自動重試一次，答對就不記成失敗", async () => {
    // 實際踩到的：agent 第一題（工具參數）回
    // `ECONNRESET: The socket connection was closed unexpectedly…`，畫面變成
    // 「答對 3/4（工具參數：ECONNRESET…）」。重測就過 —— 暖機留下的 keep-alive
    // 連線被上游關掉，重連就好。重試一次不該讓這一題算錯。
    writeCube(
      cubesDir,
      `export default {
        async create() {
          var attempts = 0;
          return {
            async chat(req) {
              var raw = JSON.stringify(req.messages || []);
              if (raw.indexOf("建立一個提醒") === -1) {
                return { text: "不知道", toolCalls: [], usage: { promptTokens: 1, completionTokens: 1 }, finishReason: "stop" };
              }
              attempts += 1;
              if (attempts === 1) throw new Error("ECONNRESET: The socket connection was closed unexpectedly.");
              return {
                text: "",
                toolCalls: [{ name: "create_reminder", args: { title: "開會", at: "2026-12-07T15:00:00+08:00" } }],
                usage: { promptTokens: 1, completionTokens: 1 },
                finishReason: "tool_calls",
              };
            },
          };
        },
      };`,
    );
    const result = await runAiTestStep(deps, installation({ timeoutMs: 60_000 }), {
      config: { defaultReasoning: "medium" },
      secrets: {},
      step: "agent",
    });
    const toolArgs = result.quality?.items.find((item) => item.id === "agent-tool-args");
    expect(toolArgs?.ok).toBe(true);
    expect(toolArgs?.failure).toBeUndefined();
    // 重試沒有把「真的答錯」也算進去：其餘三題是普通答錯，不是 network。
    expect(result.quality?.items.filter((item) => item.failure === "network")).toEqual([]);
  });

  test("連線中斷重試也失敗：記成 failure=network，說「不是模型答錯」", async () => {
    writeCube(
      cubesDir,
      `export default {
        async create() {
          return {
            async chat(req) {
              var raw = JSON.stringify(req.messages || []);
              if (raw.indexOf("建立一個提醒") !== -1) {
                throw new Error("ECONNRESET: The socket connection was closed unexpectedly.");
              }
              return { text: "不知道", toolCalls: [], usage: { promptTokens: 1, completionTokens: 1 }, finishReason: "stop" };
            },
          };
        },
      };`,
    );
    const result = await runAiTestStep(deps, installation({ timeoutMs: 60_000 }), {
      config: { defaultReasoning: "medium" },
      secrets: {},
      step: "agent",
    });
    const toolArgs = result.quality?.items.find((item) => item.id === "agent-tool-args");
    expect(toolArgs?.ok).toBe(false);
    expect(toolArgs?.failure).toBe("network");
    // 畫面上不能再出現原始那串 `ECONNRESET: The socket connection…`，也不能讓人讀成
    // 「模型答錯」。
    expect(toolArgs?.error).toContain("連線中斷");
    expect(toolArgs?.error).toContain("不是模型答錯");
    expect(toolArgs?.error).not.toContain("socket connection was closed");
    // 這一題仍然算進分母（端點真的連不上就是不能用），但答錯的那幾題不該被標成 network。
    expect(result.quality?.total).toBe(4);
    expect(result.quality?.items.find((item) => item.id === "agent-tool-chain")?.failure).toBeUndefined();
  });

  test("認得連線錯誤：ECONNRESET／fetch failed／cause.code，逾時與答錯不算", () => {
    expect(isTransportError(new Error("ECONNRESET: The socket connection was closed unexpectedly."))).toBe(true);
    expect(isTransportError(new TypeError("fetch failed"))).toBe(true);
    const wrapped = new Error("請求失敗");
    (wrapped as { cause?: unknown }).cause = { code: "ECONNREFUSED" };
    expect(isTransportError(wrapped)).toBe(true);
    expect(isTransportError(new Error("一般錯誤：模型回了不該回的字"))).toBe(false);
    expect(isTransportError(new Error("超過 25 秒還沒有回應：這個模型太慢（或端點卡住）"))).toBe(false);
    expect(isTransportError(null)).toBe(false);
  });

  test("速度步驟：端點在連線階段就關掉時，整步自動重跑一次", async () => {
    // 模擬端點連線池裡那條 keep-alive 被上游關掉：第一次 stream 立刻 ECONNRESET，
    // 第二次（重跑）才正常。以前這一步是整輪的終點 —— 死在生成速度，後面的 agent
    // 題目一題都不會跑。
    writeCube(
      cubesDir,
      `var tries = 0;
      export default {
        async create() {
          return {
            async *stream() {
              if (tries++ === 0) throw new Error("ECONNRESET: The socket connection was closed unexpectedly.");
              yield { type: "delta", text: "1,2,3" };
              yield { type: "done", usage: { promptTokens: 10, completionTokens: 12 }, finishReason: "stop" };
            },
          };
        },
      };`,
    );
    const result = await runAiTestStep(deps, installation(), {
      config: {},
      secrets: {},
      step: "throughput",
    });
    expect(result.ok).toBe(true);
    expect(result.message).toContain("每秒");
    // 重跑是一次完整的步驟：量到的速度仍然屬於這一步，不是一個空結果。
    expect(result.tokensPerSecond).toBeGreaterThan(0);
  });

  test("看圖題：端點拒收圖片就記成 unsupported（不是「答錯」）", async () => {
    writeCube(
      cubesDir,
      `export default {
        async create() {
          return {
            async chat(req) {
              const raw = JSON.stringify(req.messages || []);
              if (raw.includes("image_url")) throw new Error("image input is not supported - hint: you may need to provide the mmproj");
              return { text: "不知道", toolCalls: [], usage: { promptTokens: 1, completionTokens: 1 }, finishReason: "stop" };
            },
          };
        },
      };`,
    );
    const result = await runAiTestStep(deps, installation({ timeoutMs: 60_000 }), {
      config: { defaultReasoning: "medium" },
      secrets: {},
      step: "quality-deep",
    });
    expect(result.quality?.vision?.state).toBe("unsupported");
    expect(result.quality?.items.find((item) => item.id === "vision")?.ok).toBe(false);
    // 沒量到就不進分母：深入 5 題扣掉看圖是 4 題。以前分母仍是 5，畫面寫成
    // 「10/11（答錯：看圖）」，把端點缺 mmproj 說成模型答錯。
    expect(result.quality?.total).toBe(4);
    expect(result.quality?.score).toBe(0);
  });

  test("品質步驟：全部答錯也回 ok（0/6），不是把測試說成壞掉", async () => {
    writeCube(
      cubesDir,
      `export default {
        async create() {
          return {
            async chat() {
              return { text: "不知道", toolCalls: [], usage: { promptTokens: 1, completionTokens: 1 }, finishReason: "stop" };
            },
          };
        },
      };`,
    );
    const result = await runAiTestStep(deps, installation({ timeoutMs: 60_000 }), {
      config: { defaultReasoning: "medium" },
      secrets: {},
      step: "quality",
    });
    expect(result.ok).toBe(true);
    expect(result.quality?.score).toBe(0);
    expect(result.quality?.items.every((item) => !item.ok)).toBe(true);
  });
});
