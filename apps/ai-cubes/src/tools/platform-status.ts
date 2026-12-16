import { listSlots, resolveSlot, usageSummary } from "@aicubes/kernel";
import type { ToolDefinition } from "./types";
import { workspaceReadiness } from "../services/bootstrap";

/**
 * 平台現況查詢（第一顆工具，應用層規劃書 §5.5）。
 *
 * 解決的是最常被問、但模型原本完全看不到的那類問題：「我的插槽綁好了嗎？」
 * 「我現在用的是哪個版本？」「這個月跑了幾次？」
 *
 * **名字不再叫 workspace**：單節點之後已經沒有「工作區」這個東西（`workspaces`
 * 表已刪），它查的是**這台平台**。工具的兩個來源是「系統基本內建」＋「cube
 * 延伸出來的插槽動作」；這一顆屬於前者 —— 它要讀平台自己的資料庫，而 cube
 * 在 Worker 裡沒有那種東西（見 `./types.ts` 的 `ToolContext`）。
 *
 * 刻意做成**純讀**：不寫 DB、不連外、不接受使用者提供的 SQL 或表格名。
 * 回傳的是給人看也給模型讀的行式文字，而不是 JSON —— 模型不必再學一份結構，
 * 也不會因為欄位改名而誤讀。
 */
function formatNumber(value: number): string {
  return value.toLocaleString("en-US");
}

export const platformStatusTool: ToolDefinition = {
  /**
   * 讀的是**平台的系統庫**（插槽綁定、版本、用量），所以只能在宿主跑。
   *
   * v8.64 起不宣告「只給哪一邊的助手」：`place` 只管插槽對不對外，助手想用它就
   * 在設定頁勾起來 —— 勾不勾是擁有者的決定，不是插槽的屬性。
   */
  spec: {
    name: "platform_status",
    description:
      "查詢這台平台目前的狀況：核心插槽各自綁了哪個 Cube 與版本、有沒有缺、" +
      "以及最近幾天的執行次數與 token 用量。問題若在問「我綁好了嗎／我用的是哪一版／" +
      "我用了多少」就先呼叫這個工具，不要憑印象回答。插槽狀態一律在總覽（/overview）。",
    parameters: {
      type: "object",
      properties: {
        include: {
          type: "string",
          enum: ["all", "slots", "usage"],
          description: "要看哪一部分；預設 all。",
        },
        days: {
          type: "integer",
          minimum: 1,
          maximum: 90,
          description: "用量統計的回溯天數，預設 30。",
        },
      },
      additionalProperties: false,
    },
  },

  async run(ctx, args) {
    const include = typeof args.include === "string" ? args.include : "all";
    const days = typeof args.days === "number" ? args.days : 30;
    const lines: string[] = [];

    if (include === "all" || include === "slots") {
      const readiness = await workspaceReadiness(ctx.store);
      lines.push(`平台就緒：${readiness.ready ? "是" : "否"}`);
      const core = await listSlots(ctx.store, { core: true });
      if (core.length === 0) {
        lines.push("核心插槽：插槽定義還沒從市集安裝，所以還不知道要綁哪幾個。");
      } else {
        lines.push(`核心插槽（${core.length} 個）：`);
        for (const { definition } of core) {
          const installation = await resolveSlot(ctx.store, definition.key);
          if (!installation) {
            lines.push(`- ${definition.key}（${definition.name}）：未綁定`);
            continue;
          }
          const { cubeId, version, status } = installation.version;
          lines.push(`- ${definition.key}（${definition.name}）：${cubeId}@${version}（${status}）`);
        }
      }
      lines.push(
        readiness.missing.length === 0
          ? "缺少的插槽：無"
          : `缺少的插槽：${readiness.missing.map((item) => `${item.slot}（${item.name}）`).join("、")}`,
      );
      // 路由寫對，模型才不會編出舊路徑（`/admin/bindings`、`/bindings` 都已經搬走了）。
      lines.push("插槽與綁定狀態在總覽：/overview");
    }

    if (include === "all" || include === "usage") {
      const usage = await usageSummary(ctx.store, days);
      const runs = usage.total_runs ?? 0;
      const average = runs > 0 ? Math.round((usage.total_latency_ms ?? 0) / runs) : 0;
      lines.push(
        `最近 ${days} 天用量：執行 ${formatNumber(runs)} 次、` +
          `prompt ${formatNumber(usage.total_prompt_tokens ?? 0)} tokens、` +
          `completion ${formatNumber(usage.total_completion_tokens ?? 0)} tokens、` +
          `平均延遲 ${formatNumber(average)} ms`,
      );
    }

    return { ok: true, content: lines.join("\n") };
  },
};
