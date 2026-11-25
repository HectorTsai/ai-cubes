import {
  getWorkspaceBinding,
  isSystemWorkspace,
  listSlots,
  resolveSlot,
  usageSummary,
} from "@aicubes/kernel";
import type { ToolDefinition } from "./types";
import { workspaceReadiness } from "../services/bootstrap";

/**
 * 工作區現況查詢（M1 的第一顆工具，應用層規劃書 §5.5）。
 *
 * 解決的是最常被問、但模型原本完全看不到的那類問題：「我的插槽綁好了嗎？」
 * 「我現在用的是哪個版本？」「這個月跑了幾次？」
 *
 * 刻意做成**純讀**：不寫 DB、不連外、不接受使用者提供的 SQL 或表格名。
 * 回傳的是給人看也給模型讀的行式文字，而不是 JSON —— 模型不必再學一份結構，
 * 也不會因為欄位改名而誤讀。
 */
function formatNumber(value: number): string {
  return value.toLocaleString("en-US");
}

export const workspaceStatusTool: ToolDefinition = {
  spec: {
    name: "workspace_status",
    description:
      "查詢這個工作區目前的狀況：核心插槽各自綁了哪個 Cube 與版本、有沒有缺、" +
      "以及最近幾天的執行次數與 token 用量。問題若在問「我綁好了嗎／我用的是哪一版／" +
      "我用了多少」就先呼叫這個工具，不要憑印象回答。綁定頁一律是 /bindings。",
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
      // 系統工作區就是平台本身（規劃書 §2）：它的綁定就是「平台的綁定」，
      // 所以只講一層，不要讓模型把管理員自己的插槽講成「還缺 4 個」。
      const isSystem = await isSystemWorkspace(ctx.store, ctx.workspaceId);
      const readiness = await workspaceReadiness(ctx.store, ctx.workspaceId);
      if (isSystem) {
        lines.push("這是系統工作區（＝平台本身），下面的插槽就是平台的綁定。");
      }
      lines.push(`工作區就緒：${readiness.ready ? "是" : "否"}`);
      const core = await listSlots(ctx.store, { core: true });
      if (core.length === 0) {
        lines.push("核心插槽：插槽定義還沒從市集安裝，所以還不知道要綁哪幾個。");
      } else {
        lines.push(`核心插槽（${core.length} 個）：`);
        for (const { definition } of core) {
          const installation = await resolveSlot(ctx.store, ctx.workspaceId, definition.key);
          if (!installation) {
            // 開發者沒綁、插槽又不可繼承時，講清楚是「你不能用」而不是「平台沒綁」。
            const inheritable = definition.inheritable === true;
            lines.push(
              `- ${definition.key}（${definition.name}）：未綁定${
                isSystem || inheritable ? "" : "（這個插槽要自己綁）"
              }`,
            );
            continue;
          }
          const { cubeId, version, status } = installation.version;
          // 來源講出來，使用者才分得出「自己的」與「繼承系統工作區的」。
          const own = await getWorkspaceBinding(ctx.store, ctx.workspaceId, definition.key);
          const fromSystem =
            !isSystem && !(own?.binding_mode === "bound" && own.installation_id === installation.id);
          lines.push(
            `- ${definition.key}（${definition.name}）：${cubeId}@${version}（${status}${
              fromSystem ? "，繼承系統工作區" : ""
            }）`,
          );
        }
      }
      lines.push(
        readiness.missing.length === 0
          ? "缺少的插槽：無"
          : `缺少的插槽：${readiness.missing.map((item) => `${item.slot}（${item.name}）`).join("、")}`,
      );
      // 路由寫對，模型才不會編出舊路徑（`/admin/bindings` 已經搬走了）。
      lines.push("綁定頁：/bindings");
    }

    if (include === "all" || include === "usage") {
      const usage = await usageSummary(ctx.store, ctx.workspaceId, days);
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
