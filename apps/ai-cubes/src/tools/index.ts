import type { ToolSpec } from "@aicubes/shared";
import type { ToolContext, ToolDefinition } from "./types";
import { workspaceStatusTool } from "./workspace-status";
import { validateToolArgs } from "./validate";
import { capToolContent, TOOL_TIMEOUT_MS } from "./types";

/**
 * 平台內建工具的清單（M1）。
 *
 * 為什麼先寫在程式裡、不先做成 cube：工具要能真的被呼叫，缺的是**宿主端的執行器**
 * （權限、計時、稽核、結果截斷），那一段跟「工具有幾顆、叫什麼」無關。先把執行器
 * 做對、用一顆工具打通全链路，之後的 `tool-cube`（規劃書 §5.4 M3）只是把
 * `ToolDefinition` 換成從 cube 載入而已。
 */
const REGISTRY: ToolDefinition[] = [workspaceStatusTool];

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
