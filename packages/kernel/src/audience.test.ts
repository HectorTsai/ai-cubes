/**
 * 「插槽 → 可用層」與「工具 → 可用層」的分層規則（v2.00）。
 *
 * 這一組測試守的是**資安分類**，不是功能：哪些插槽能給前處理層用，決定了一顆
 * 工具能不能繞過「前處理只能選與轉」那條線（`ask_coder` 就是例子）。
 *
 * 規則只有一條：**開放輸出 → agent only；封閉輸出 → 兩層共用。** 表格是程式常數
 * （`SLOT_AUDIENCE`），不放進插槽定義 —— 不然市集上的一顆資源就能自己宣告
 * 「我可以給前處理用」。
 */
import { describe, expect, test } from "bun:test";
import type { AssistantRecord } from "./assistants";
import { slotAudience, toolLayers, selectToolsForLayer, UPLINE_SLOTS } from "./cubes";
import type { ToolSpec } from "@aicubes/shared";

const spec = (name: string, layers?: ToolSpec["layers"]): ToolSpec => ({
  name,
  description: "",
  parameters: { type: "object", properties: {} },
  ...(layers ? { layers } : {}),
});

/** 只用到 `toolNames`；其餘欄位在這個判斷裡沒有意義。 */
const assistantWith = (toolNames: string[]): AssistantRecord =>
  ({ toolNames }) as unknown as AssistantRecord;

describe("插槽的可用層（輸出空間作判準）", () => {
  test("開放輸出的三顆只有 agent 能用", () => {
    for (const slot of ["ai", "agent", "coder"]) {
      expect(slotAudience(slot)).toEqual(["agent"]);
    }
  });

  test("封閉輸出的插槽兩層都能用（決策模型是代表）", () => {
    for (const slot of ["systemone", "embedding", "policy", "schedule", "db", "store", "audit"]) {
      expect(slotAudience(slot)).toEqual(["preprocess", "agent"]);
    }
  });

  test("沒有插槽依賴的工具、不認得的插槽：預設兩層（新增插槽不會安靜消失）", () => {
    expect(slotAudience(null)).toEqual(["preprocess", "agent"]);
    expect(slotAudience("brand-new-slot")).toEqual(["preprocess", "agent"]);
  });

  test("決策插槽同時在上線繼承表與兩層表：這兩張表回答不同問題", () => {
    expect(UPLINE_SLOTS).toContain("systemone");
    expect(slotAudience("systemone")).toContain("preprocess");
  });
});

describe("工具的可用層", () => {
  test("沒帶 layers 的工具視為兩層（內建工具）", () => {
    expect(toolLayers(spec("platform_status"))).toEqual(["preprocess", "agent"]);
  });

  test("帶了 layers 就照它走", () => {
    expect(toolLayers(spec("ask_coder", ["agent"]))).toEqual(["agent"]);
  });
});

describe("selectToolsForLayer（助手白名單 × 執行層）", () => {
  const tools = [
    spec("platform_status"),
    spec("ask_coder", ["agent"]),
    spec("decide"),
  ];

  test("沒有助手＝一顆都不帶（沒有「誰被授權」這件事）", () => {
    expect(selectToolsForLayer(tools, null, "agent")).toEqual([]);
    expect(selectToolsForLayer(tools, undefined, "preprocess")).toEqual([]);
  });

  test("agent 層拿到助手勾的全部（含 ask_coder）", () => {
    const assistant = assistantWith(["platform_status", "ask_coder", "decide"]);
    expect(selectToolsForLayer(tools, assistant, "agent").map((tool) => tool.name)).toEqual([
      "platform_status",
      "ask_coder",
      "decide",
    ]);
  });

  test("前處理層拿不到 open-output 的工具（勾了也一樣）", () => {
    const assistant = assistantWith(["platform_status", "ask_coder", "decide"]);
    expect(selectToolsForLayer(tools, assistant, "preprocess").map((tool) => tool.name)).toEqual([
      "platform_status",
      "decide",
    ]);
  });

  test("沒勾的工具兩層都拿不到", () => {
    const assistant = assistantWith(["platform_status"]);
    for (const layer of ["agent", "preprocess"] as const) {
      expect(selectToolsForLayer(tools, assistant, layer).map((tool) => tool.name)).toEqual([
        "platform_status",
      ]);
    }
  });

  test("改過名的舊工具名仍算勾了（workspace_status → platform_status）", () => {
    const assistant = assistantWith(["workspace_status"]);
    expect(selectToolsForLayer(tools, assistant, "agent").map((tool) => tool.name)).toEqual([
      "platform_status",
    ]);
  });
});
