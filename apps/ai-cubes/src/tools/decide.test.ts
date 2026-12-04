import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { ensureDirs, openStore, resolvePaths } from "@aicubes/kernel";
import type { PlatformStore } from "@aicubes/kernel";
import { listRunnableToolSpecs, listToolSpecs, runToolCall } from ".";
import type { SlotCubeHandle } from "../services/slot-cube";

/**
 * `decide`（決策插槽）與工具的**分層**。
 *
 * 這裡守兩條線：
 * 1. 工具的可用層由它要的插槽推導 —— `ask_coder`（`coder`＝開放輸出）只有 agent 拿得到，
 *    `decide`（`systemone`＝封閉輸出）兩層都有，內建工具沒有插槽依賴＝兩層都有。
 * 2. `decide` 只**選**不**寫**：候選項由呼叫者給，它把選擇與機率帶回來；任何異常都
 *    說得出一句話，不會 500。
 */
describe("工具的可用層（由插槽推導）", () => {
  test("ask_coder 只有 agent、decide 兩層、platform_status 兩層", () => {
    const specs = listToolSpecs();
    const byName = new Map(specs.map((spec) => [spec.name, spec]));
    expect(byName.get("ask_coder")?.layers).toEqual(["agent"]);
    expect(byName.get("decide")?.layers).toEqual(["preprocess", "agent"]);
    expect(byName.get("platform_status")?.layers).toEqual(["preprocess", "agent"]);
  });

  test("插槽沒綁時 decide 不列給模型（跟 ask_coder 同一條規則）", async () => {
    const bound = new Set<string>(["coder"]);
    const names = (await listRunnableToolSpecs((slot) => bound.has(slot))).map((spec) => spec.name);
    expect(names).toContain("ask_coder");
    expect(names).not.toContain("decide");

    bound.add("systemone");
    const both = (await listRunnableToolSpecs((slot) => bound.has(slot))).map((spec) => spec.name);
    expect(both).toContain("decide");
  });
});

describe("decide 工具", () => {
  let root: string;
  let store: PlatformStore;

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "aicubes-decide-"));
    const paths = resolvePaths(root);
    ensureDirs(paths);
    store = await openStore(paths.systemDb);
  });

  afterAll(async () => {
    await store?.close();
    rmSync(root, { recursive: true, force: true });
  });

  /** 一個只實作 `decide()` 的假插槽 handle。 */
  function fakeHandle(
    decide: (req: unknown) => Promise<unknown>,
    overrides: Partial<SlotCubeHandle> = {},
  ): SlotCubeHandle {
    return {
      slot: "systemone",
      cubeId: "official.systemone.mock",
      version: "1.0.0",
      installationId: "ins_mock",
      installation: {} as SlotCubeHandle["installation"],
      manifest: {} as SlotCubeHandle["manifest"],
      instance: { decide, close: async () => {} },
      close: async () => {},
      ...overrides,
    };
  }

  async function call(args: unknown, handle: SlotCubeHandle | null) {
    return runToolCall(
      { store, runId: "run_test", loadSlot: async () => handle },
      { name: "decide", args, allowed: ["decide"] },
    );
  }

  const twoOptions = { question: "哪一個比較適合？", options: ["甲", "乙"] };

  test("成功時回選擇與機率，候選項原樣變成 criteria", async () => {
    const seen: Record<string, unknown>[] = [];
    const handle = fakeHandle(async (request) => {
      seen.push(request as Record<string, unknown>);
      return [{ id: "decide-1", choice: "甲", probabilities: { 甲: 0.87, 乙: 0.13 } }];
    });
    const outcome = await call({ ...twoOptions, context: "情境說明" }, handle);
    expect(outcome.ok).toBe(true);
    expect(outcome.content).toContain("決策結果：甲");
    expect(outcome.content).toContain("0.870");
    // 題型固定是 choice，題號固定 decide-1：答案才對得回去。
    const question = (seen[0]?.questions as Record<string, unknown>[])[0]!;
    expect(question.type).toBe("choice");
    expect(question.id).toBe("decide-1");
    expect(Object.keys(question.criteria as Record<string, string>)).toEqual(["甲", "乙"]);
    expect(seen[0]?.state).toBe("情境說明");
  });

  test("端點回了空的 choice：說得出是一句話，不是成功", async () => {
    const handle = fakeHandle(async () => [{ id: "decide-1", probabilities: { 甲: 0.5 } }]);
    const outcome = await call(twoOptions, handle);
    expect(outcome.ok).toBe(false);
    expect(outcome.errorCode).toBe("tool.failed");
    expect(outcome.content).toContain("回了空的答案");
  });

  test("插槽叫不到＝不是錯誤，請模型自己判斷（信封是執行開始時簽的）", async () => {
    const outcome = await call(twoOptions, null);
    expect(outcome.ok).toBe(true);
    expect(outcome.content).toContain("叫不到「決策插槽」");
    expect(outcome.content).toContain("自己");
  });

  test("綁的 cube 沒有 decide() 時講清楚要換一顆，不要假裝成功", async () => {
    const handle = fakeHandle(async () => [], { instance: { close: async () => {} } });
    const outcome = await call(twoOptions, handle);
    expect(outcome.ok).toBe(false);
    expect(outcome.content).toContain("沒有實作 decide()");
  });

  test("呼叫決策模型丟錯時，訊息原樣轉給模型", async () => {
    const handle = fakeHandle(async () => {
      throw new Error("決策模型的端點還沒設定（baseUrl）");
    });
    const outcome = await call(twoOptions, handle);
    expect(outcome.ok).toBe(false);
    expect(outcome.content).toContain("端點還沒設定");
  });

  test("參數驗證：少於兩個候選、重複的候選、缺 question 都在送出前擋下", async () => {
    const handle = fakeHandle(async () => [{ id: "decide-1", choice: "甲" }]);
    expect((await call({ question: "只有一個", options: ["甲"] }, handle)).content).toContain(
      "至少要兩個候選項",
    );
    expect((await call({ question: "重複", options: ["甲", "甲"] }, handle)).content).toContain(
      "候選項重複",
    );
    const missing = await call({ options: ["甲", "乙"] }, handle);
    expect(missing.ok).toBe(false);
    expect(missing.content).toContain("question");
  });

  test("不在允許清單裡的名字一律拒絕（兩層各簽各的信封）", async () => {
    const handle = fakeHandle(async () => [{ id: "decide-1", choice: "甲" }]);
    const outcome = await runToolCall(
      { store, runId: "run_test", loadSlot: async () => handle },
      { name: "decide", args: twoOptions, allowed: ["platform_status"] },
    );
    expect(outcome.ok).toBe(false);
    expect(outcome.errorCode).toBe("tool.not_allowed");
  });
});
