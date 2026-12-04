import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { ensureDirs, openStore, resolvePaths } from "@aicubes/kernel";
import type { PlatformStore } from "@aicubes/kernel";
import type { ExecutionPlan, ToolSpec } from "@aicubes/shared";
import { testDeps } from "../services/test-support";
import { runPreprocess } from "./preprocess";
import type { SlotCubeHandle } from "../services/slot-cube";

/**
 * 前處理的「裁工具」。
 *
 * 這一步是 `decide` 在**前處理層**的唯一入口（agent 層走工具呼叫），所以測試要釘住
 * 三件事：
 * 1. 只有助手勾了 `decide`（＝它在前處理的允許清單裡）才會跑；
 * 2. **只有明確回「不需要」才拿掉**，其餘一律保留；
 * 3. 任何異常都退回全部 —— 前處理壞掉不該讓使用者安靜地少能力。
 */
const baseTool = (name: string, description = ""): ToolSpec => ({
  name,
  description,
  parameters: { type: "object", properties: {} },
  layers: ["preprocess", "agent"],
});

/** 一個最小可用的計畫：三顆核心 cube ＋ 兩顆工具 ＋ 決策插槽。 */
function planOf(overrides: Partial<ExecutionPlan> = {}): ExecutionPlan {
  const cube = (id: string, type: string) => ({
    id,
    version: "1.0.0",
    checksum: "0".repeat(64),
    type: type as never,
    entry: "src/index.ts",
    config: {},
  });
  return {
    runId: "run_preprocess_test",
    tenantId: "local",
    agent: cube("official.agent.react", "agent-cube"),
    ai: cube("official.ai.openai-compatible", "ai-cube"),
    policy: cube("official.policy.basic", "policy-cube"),
    systemone: cube("official.systemone.jev-compatible", "systemone-cube"),
    assistant: null,
    reasoning: "medium",
    skills: [],
    tools: [baseTool("platform_status"), baseTool("ask_coder"), baseTool("decide")],
    preprocessTools: [baseTool("platform_status"), baseTool("decide")],
    limits: { maxSteps: 8, maxTokens: 8192, timeoutMs: 120_000 },
    ...overrides,
  };
}

function fakeHandle(decide: (req: unknown) => Promise<unknown>): SlotCubeHandle {
  return {
    slot: "systemone",
    cubeId: "official.systemone.mock",
    version: "1.0.0",
    installationId: "ins_mock",
    installation: {} as SlotCubeHandle["installation"],
    manifest: {} as SlotCubeHandle["manifest"],
    instance: { decide, close: async () => {} },
    close: async () => {},
  };
}

describe("前處理：裁工具", () => {
  let root: string;
  let store: PlatformStore;

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "aicubes-preprocess-"));
    const paths = resolvePaths(root);
    ensureDirs(paths);
    store = await openStore(paths.systemDb);
  });

  afterAll(async () => {
    await store?.close();
    rmSync(root, { recursive: true, force: true });
  });

  const deps = () => testDeps(store, {} as never);

  const allNeeded = async () => [{ id: "platform_status", choice: "需要" }];

  test("助手沒勾 decide：整步不跑，工具一顆都不動", async () => {
    const plan = planOf({
      preprocessTools: [baseTool("platform_status")],
    });
    const before = plan.tools.map((tool) => tool.name);
    let called = 0;
    const steps = await runPreprocess(deps(), {
      plan,
      question: "你好",
      loadSlot: async () => {
        called += 1;
        return fakeHandle(allNeeded);
      },
    });
    expect(steps).toEqual([]);
    expect(called).toBe(0);
    expect(plan.tools.map((tool) => tool.name)).toEqual(before);
  });

  test("決策插槽沒綁（plan.systemone = null）：不跑，也不記成錯誤", async () => {
    const plan = planOf({ systemone: null });
    const steps = await runPreprocess(deps(), { plan, question: "你好", loadSlot: async () => null });
    expect(steps).toEqual([]);
    expect(plan.tools.map((tool) => tool.name)).toContain("ask_coder");
  });

  test("候選不到兩顆就不問：一顆的「裁」只是多花一次模型呼叫", async () => {
    const plan = planOf({
      tools: [baseTool("platform_status"), baseTool("decide")],
    });
    let called = 0;
    const steps = await runPreprocess(deps(), {
      plan,
      question: "你好",
      loadSlot: async () => {
        called += 1;
        return fakeHandle(allNeeded);
      },
    });
    expect(steps).toEqual([]);
    expect(called).toBe(0);
  });

  test("明確回「不需要」的那顆才拿掉，decide 自己留著", async () => {
    const plan = planOf();
    const asked: Record<string, unknown>[] = [];
    const steps = await runPreprocess(deps(), {
      plan,
      question: "幫我看一下平台的插槽狀況",
      loadSlot: async () =>
        fakeHandle(async (request) => {
          asked.push(request as Record<string, unknown>);
          return [
            { id: "platform_status", choice: "需要" },
            { id: "ask_coder", choice: "不需要" },
          ];
        }),
    });
    expect(plan.tools.map((tool) => tool.name)).toEqual(["platform_status", "decide"]);
    expect(steps[0]).toMatchObject({ step: "trim_tools", ok: true, asked: 2, kept: 2 });
    // 題目：一題一顆候選工具，題號＝工具名（答案才對得回去），選項固定兩個。
    const questions = asked[0]?.questions as Record<string, unknown>[];
    expect(questions.map((question) => question.id)).toEqual(["platform_status", "ask_coder"]);
    expect(questions[0]?.type).toBe("choice");
    expect(Object.keys(questions[0]?.criteria as Record<string, string>)).toEqual(["需要", "不需要"]);
    // 使用者的請求要進題目（決策模型看不到對話）。
    expect(String(questions[0]?.instructions)).toContain("幫我看一下平台的插槽狀況");
  });

  test("沒回答案、回了別的 key：一律保留（不確定時不要裁）", async () => {
    const plan = planOf();
    await runPreprocess(deps(), {
      plan,
      question: "你好",
      loadSlot: async () => fakeHandle(async () => [{ id: "platform_status", choice: "不曉得" }]),
    });
    expect(plan.tools.map((tool) => tool.name)).toEqual([
      "platform_status",
      "ask_coder",
      "decide",
    ]);
  });

  test("全部「不需要」→ 退回全部（不能安靜地讓 agent 什麼都不能做）", async () => {
    const plan = planOf();
    const before = plan.tools.map((tool) => tool.name);
    const steps = await runPreprocess(deps(), {
      plan,
      question: "你好",
      loadSlot: async () =>
        fakeHandle(async () => [
          { id: "platform_status", choice: "不需要" },
          { id: "ask_coder", choice: "不需要" },
        ]),
    });
    expect(plan.tools.map((tool) => tool.name)).toEqual(before);
    expect(steps[0]).toMatchObject({ ok: false, asked: 2 });
    expect(steps[0]?.note).toContain("退回全部");
  });

  test("決策模型丟錯 → 工具全部保留，記一筆失敗", async () => {
    const plan = planOf();
    const before = plan.tools.map((tool) => tool.name);
    const steps = await runPreprocess(deps(), {
      plan,
      question: "你好",
      loadSlot: async () =>
        fakeHandle(async () => {
          throw new Error("端點連不上");
        }),
    });
    expect(plan.tools.map((tool) => tool.name)).toEqual(before);
    expect(steps[0]).toMatchObject({ ok: false, asked: 2 });
    expect(steps[0]?.note).toContain("端點連不上");
  });

  test("插槽叫不到 → 全部保留，訊息說明不是插槽壞了", async () => {
    const plan = planOf();
    const steps = await runPreprocess(deps(), { plan, question: "你好", loadSlot: async () => null });
    expect(steps[0]).toMatchObject({ step: "trim_tools", ok: false, asked: 0 });
    expect(steps[0]?.note).toContain("全部保留");
    expect(plan.tools.map((tool) => tool.name)).toContain("ask_coder");
  });
});
