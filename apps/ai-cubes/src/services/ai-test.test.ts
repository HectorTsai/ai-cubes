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
  aiTestSupported,
  aiTestStepsFor,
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
