import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { ensureDirs, installSlot, openStore, resolvePaths } from "@aicubes/kernel";
import type { PlatformStore } from "@aicubes/kernel";
import { getTool, listToolSpecs, runToolCall } from ".";
import { bindSlot } from "../services/test-support";
import { capToolContent, TOOL_RESULT_MAX_BYTES } from "./types";
import { validateToolArgs } from "./validate";

describe("工具參數驗證", () => {
  const schema = {
    type: "object",
    properties: {
      include: { type: "string", enum: ["all", "slots", "usage"] },
      days: { type: "integer", minimum: 1, maximum: 90 },
    },
    additionalProperties: false,
  };

  test("合法參數原樣放行", () => {
    expect(validateToolArgs(schema, { include: "slots", days: 7 })).toEqual({
      ok: true,
      value: { include: "slots", days: 7 },
    });
  });

  test("沒帶參數＝空物件（沒有必填）", () => {
    expect(validateToolArgs(schema, undefined)).toEqual({ ok: true, value: {} });
  });

  test("多餘的欄位要擋下來，並告訴模型可用的是哪些", () => {
    const result = validateToolArgs(schema, { include: "all", sql: "DROP TABLE x" });
    expect(result.ok).toBe(false);
    expect(result.error).toContain("不認得的參數「sql」");
    // 訊息要寫給模型看：它得知道正確的欄位名才有機會自己修。
    expect(result.error).toContain("include");
  });

  test("型別錯、超出範圍、列舉外都要各自的說明", () => {
    expect(validateToolArgs(schema, { days: "7" }).error).toContain("要是數字");
    expect(validateToolArgs(schema, { days: 1.5 }).error).toContain("要是整數");
    expect(validateToolArgs(schema, { days: 0 }).error).toContain("不能小於 1");
    expect(validateToolArgs(schema, { include: "everything" }).error).toContain("只能是");
  });

  test("必填缺了要明講缺哪一個", () => {
    const required = { type: "object", properties: { q: { type: "string" } }, required: ["q"] };
    expect(validateToolArgs(required, {}).error).toContain("缺少必填參數：q");
  });
});

describe("工具結果裁切", () => {
  test("沒超過上限就原樣回傳", () => {
    expect(capToolContent("短內容")).toBe("短內容");
  });

  test("超過上限要截斷並標記（不能讓模型以為那就是全部）", () => {
    const huge = "あ".repeat(TOOL_RESULT_MAX_BYTES);
    const capped = capToolContent(huge);
    expect(new TextEncoder().encode(capped).byteLength).toBeLessThanOrEqual(TOOL_RESULT_MAX_BYTES);
    expect(capped).toContain("已截斷");
  });
});

describe("runToolCall（宿主端唯一執行入口）", () => {
  let root: string;
  let store: PlatformStore;

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "aicubes-tools-"));
    const paths = resolvePaths(root);
    ensureDirs(paths);
    store = await openStore(paths.systemDb);
  });

  afterAll(async () => {
    await store?.close();
    rmSync(root, { recursive: true, force: true });
  });

  // 單節點：工具拿到的就是那一個 store（沒有工作區解析器）。
  const ctx = () => ({ store, runId: "run_test" });

  test("清單裡有一顆唯讀工具，且規格帶得出去", () => {
    const specs = listToolSpecs();
    expect(specs.map((spec) => spec.name)).toContain("platform_status");
    expect(getTool("platform_status")?.spec.parameters).toBeDefined();
  });

  test("不在 allow.tools 裡的名字一律拒絕（信封是唯一依據）", async () => {
    const outcome = await runToolCall(ctx(), {
      name: "platform_status",
      args: {},
      allowed: [],
    });
    expect(outcome.ok).toBe(false);
    expect(outcome.errorCode).toBe("tool.not_allowed");
  });

  test("不存在的工具回 tool.unknown", async () => {
    const outcome = await runToolCall(ctx(), {
      name: "no_such_tool",
      args: {},
      allowed: ["no_such_tool"],
    });
    expect(outcome.errorCode).toBe("tool.unknown");
  });

  test("參數不合 schema 時回 tool.bad_args，不執行", async () => {
    const outcome = await runToolCall(ctx(), {
      name: "platform_status",
      args: { include: "everything" },
      allowed: ["platform_status"],
    });
    expect(outcome.ok).toBe(false);
    expect(outcome.errorCode).toBe("tool.bad_args");
    expect(outcome.content).toContain("參數不正確");
  });

  test("插槽定義與綁定都讀資料庫：逐顆列出狀態，並指回 /overview", async () => {
    // 插槽不是程式常數：定義裝了、綁了，工具才看得到。
    await installSlot(store, {
      resourceId: "official.slot.ai",
      version: "1.0.0",
      definition: {
        key: "ai",
        name: "人工智慧插槽",
        hint: "",
        cubeType: "ai-cube",
        core: true,
        place: "platform",
        part: "head",
        capabilities: [{ capability: "ai.provider", version: "^1.0" }],
        extraLinks: [],
      },
    });
    const outcome = await runToolCall(ctx(), {
      name: "platform_status",
      args: { include: "slots" },
      allowed: ["platform_status"],
    });
    expect(outcome.ok).toBe(true);
    expect(outcome.content).toContain("平台就緒：否");
    expect(outcome.content).toContain("核心插槽（1 個）");
    expect(outcome.content).toContain("- ai（人工智慧插槽）：未綁定");
    expect(outcome.content).toContain("缺少的插槽：ai（人工智慧插槽）");
    expect(outcome.content).toContain("插槽與綁定狀態在總覽：/overview");
    // 舊路徑已經搬走，工具不可以再把它講出來。
    expect(outcome.content).not.toContain("/admin/bindings");
  });

  test("正常執行：回真的插槽狀態與用量（暫存 DB 沒插槽時的實話）", async () => {
    // 這條驗的是「一個插槽定義都沒有」的實話：前面的測試可能裝過定義，先清掉。
    await store.run("DELETE FROM slots");
    const outcome = await runToolCall(ctx(), {
      name: "platform_status",
      args: { include: "all" },
      allowed: ["platform_status"],
    });
    expect(outcome.ok).toBe(true);
    expect(outcome.errorCode).toBeNull();
    expect(outcome.content).toContain("平台就緒：否");
    expect(outcome.content).toContain("插槽定義還沒從市集安裝");
    expect(outcome.content).toContain("最近 30 天用量：執行 0 次");
    expect(outcome.sizeBytes).toBeGreaterThan(0);
    expect(outcome.latencyMs).toBeGreaterThanOrEqual(0);
  });
});
