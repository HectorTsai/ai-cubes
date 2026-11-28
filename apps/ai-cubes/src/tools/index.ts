import type { ToolSpec } from "@aicubes/shared";
import type { ToolContext, ToolDefinition } from "./types";
import { platformStatusTool } from "./platform-status";
import { validateToolArgs } from "./validate";
import { capToolContent, TOOL_TIMEOUT_MS } from "./types";

/**
 * 平台**內建**工具的清單。
 *
 * 工具的兩個來源：**系統基本內建**（這裡）＋**cube 延伸出來的插槽動作**。
 * 前者只能在宿主跑（要 `deps.store`，Worker 裡沒有也不該有），後者是插槽的事，
 * 不歸這支管。所以這份清單永遠很短，而且每一顆都要有「為什麼不能是插槽動作」
 * 的理由 —— 目前那一顆是平台自己的就緒狀態與用量。
 *
 * 執行器（權限、計時、稽核、結果截斷）留在這裡：它跟「工具有幾顆、叫什麼」無關，
 * 插槽動作進來之後也走同一支 `runToolCall()`。
 */
const REGISTRY: ToolDefinition[] = [platformStatusTool];

/** 送給模型的規格（不含實作）。 */
export function listToolSpecs(): ToolSpec[] {
  return REGISTRY.map((tool) => tool.spec);
}

export function getTool(name: string): ToolDefinition | null {
  return REGISTRY.find((tool) => tool.spec.name === name) ?? null;
}

export interface ToolCallOutcome {
  ok: boolean;
  content: string;
  /** 給稽核用的錯誤碼；成功時為 null。 */
  errorCode: string | null;
  latencyMs: number;
  sizeBytes: number;
}

/**
 * 執行一次工具呼叫。**這裡是唯一的執行入口**，三個必經關卡都在這一支：
 *
 * 1. 名字必須在這一次 run 的 `allowed`（＝信封簽過的 `allow.tools`）裡。
 * 2. 參數要過 schema；不合法就直接回 `ok: false`，不要讓例外一路冒到模型面前。
 * 3. 逾時與結果大小都在這裡收斂，呼叫端不必各自處理。
 */
export async function runToolCall(
  ctx: ToolContext,
  request: { name: string; args: unknown; allowed: string[] },
): Promise<ToolCallOutcome> {
  const startedAt = Date.now();
  const finish = (outcome: Omit<ToolCallOutcome, "latencyMs" | "sizeBytes">): ToolCallOutcome => ({
    ...outcome,
    latencyMs: Date.now() - startedAt,
    sizeBytes: new TextEncoder().encode(outcome.content).byteLength,
  });

  if (!request.allowed.includes(request.name)) {
    return finish({
      ok: false,
      content: `工具「${request.name}」不在這次執行的允許清單裡。`,
      errorCode: "tool.not_allowed",
    });
  }

  const tool = getTool(request.name);
  if (!tool) {
    return finish({
      ok: false,
      content: `工具「${request.name}」不存在。`,
      errorCode: "tool.unknown",
    });
  }

  const validated = validateToolArgs(tool.spec.parameters, request.args);
  if (!validated.ok) {
    return finish({
      ok: false,
      content: `參數不正確：${validated.error ?? "格式錯誤"}`,
      errorCode: "tool.bad_args",
    });
  }

  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    const result = await Promise.race([
      tool.run(ctx, validated.value ?? {}),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error("timeout")), TOOL_TIMEOUT_MS);
      }),
    ]);
    return finish({
      ok: result.ok,
      content: capToolContent(result.content),
      errorCode: result.ok ? null : "tool.failed",
    });
  } catch (error) {
    const timedOut = (error as Error).message === "timeout";
    return finish({
      ok: false,
      content: timedOut
        ? `工具「${request.name}」超過 ${Math.round(TOOL_TIMEOUT_MS / 1000)} 秒沒有回應。`
        : `工具「${request.name}」執行失敗：${(error as Error).message}`,
      errorCode: timedOut ? "tool.timeout" : "tool.error",
    });
  } finally {
    if (timer) clearTimeout(timer);
  }
}
