import type { ExecutionLayer, ToolSpec } from "@aicubes/shared";
import { slotAudience } from "@aicubes/kernel";
import type { ToolContext, ToolDefinition } from "./types";
import { platformStatusTool } from "./platform-status";
import { coderTool } from "./coder";
import { decideTool } from "./decide";
import { validateToolArgs } from "./validate";
import { capToolContent, TOOL_TIMEOUT_MS } from "./types";

/**
 * 平台**內建**工具的清單。
 *
 * 工具的兩個來源：**系統基本內建**（這裡）＋**cube 延伸出來的插槽動作**。
 * 前者只能在宿主跑（要 `deps.store`，Worker 裡沒有也不該有），後者是插槽的事，
 * 不歸這支管。所以這份清單永遠很短，而且每一顆都要有「為什麼不能是插槽動作」
 * 的理由 —— 目前那三顆是平台自己的就緒狀態與用量、「叫另一顆模型寫程式」、
 * 以及「在已列好的選項裡挑一個」（插槽動作還沒有通用的呼叫通道，見應用層規劃書 §5.5）。
 *
 * 執行器（權限、計時、稽核、結果截斷）留在這裡：它跟「工具有幾顆、叫什麼」無關，
 * 插槽動作進來之後也走同一支 `runToolCall()`。
 *
 * 需要插槽才叫得動的工具（`requiresSlot`）在**列給模型之前**就篩掉（
 * `listRunnableToolSpecs()`）。設定頁仍然列出全部：管理員要能先勾，等綁好插槽
 * 之後那顆工具才真的出現。
 */
const REGISTRY: ToolDefinition[] = [platformStatusTool, coderTool, decideTool];

/**
 * 這顆工具能用在哪幾層：**由它要的插槽推導**，不逐顆手動標記。
 *
 * 規則只有一條（`packages/kernel/src/cubes.ts` 的 `SLOT_AUDIENCE`）：要的是開放輸出
 * 的插槽（`ai`／`agent`／`coder`）＝只有 agent 能用；其餘（含不靠插槽的內建工具）
 * ＝兩層都能用。所以 `ask_coder` 自動變成 agent-only，`decide` 自動兩層都有。
 */
function layersOf(tool: ToolDefinition): ExecutionLayer[] {
  return slotAudience(tool.requiresSlot);
}

/**
 * 送給 kernel／模型的規格：插槽的可用層轉成 `layers`。
 *
 * 可用層**由插槽推導**（`SLOT_AUDIENCE`），不逐顆工具手寫：一顆工具屬於哪一層，
 * 取決於它要的插槽，不是它的名字。
 *
 * 這裡**不推算「給哪一邊的助手」**（v8.64）：那個問題由「助手勾了沒 × 插槽綁了沒」
 * 決定，跟插槽的 `place`（＝對外嗎、畫在哪一排）無關。
 */
function specOf(tool: ToolDefinition): ToolSpec {
  return { ...tool.spec, layers: layersOf(tool) };
}

/**
 * 送給模型的規格（不含實作）。清單**不判斷插槽綁沒綁** —— 設定頁要列出全部，
 * 管理員要能先勾，等插槽綁好之後那顆工具才真的出現在執行時。
 */
export function listToolSpecs(): ToolSpec[] {
  return REGISTRY.map((tool) => specOf(tool));
}

/**
 * 這次執行**真的叫得動**的規格：需要插槽的那些，插槽沒綁就不列。
 *
 * 為什麼要在這裡篩、而不是等模型叫了再回「沒綁定」：
 *
 * - `coder` 是**選配插槽**。沒綁不是故障，是「這台沒有這個能力」，那就別把工具
 *   遞給模型。模型看不到，就會自己把 SVG 畫完 —— 這是刻意的取捨：畫壞算它的，
 *   總比先叫一次工具、拿到一段像錯誤的字、然後停下來道歉好。
 * - 工具的清單同時是信封 `allow.tools` 的來源，所以篩在這裡等於「沒這個能力時，
 *   連履約那一關都簽不出來」。
 *
 * `isSlotBound` 省略＝全部（沒有需要插槽的工具時，連問都不必問）。
 */
export async function listRunnableToolSpecs(
  isSlotBound?: (slot: string) => Promise<boolean> | boolean,
): Promise<ToolSpec[]> {
  const gated = REGISTRY.filter((tool) => tool.requiresSlot);
  if (!isSlotBound || gated.length === 0) return listToolSpecs();

  const usable = await Promise.all(
    gated.map(async (tool) => [tool.spec.name, await isSlotBound(tool.requiresSlot!)] as const),
  );
  const unavailable = new Set(usable.filter(([, ok]) => !ok).map(([name]) => name));
  return REGISTRY.filter((tool) => !unavailable.has(tool.spec.name)).map((tool) => specOf(tool));
}

/** 這顆工具要先綁哪個插槽（設定頁標示用）；不用插槽的回 `null`。 */
export function slotRequirementOf(toolName: string): string | null {
  return getTool(toolName)?.requiresSlot ?? null;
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
  const timeoutMs = tool.timeoutMs ?? TOOL_TIMEOUT_MS;
  try {
    const result = await Promise.race([
      tool.run(ctx, validated.value ?? {}),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error("timeout")), timeoutMs);
      }),
    ]);
    return finish({
      ok: result.ok,
      content: capToolContent(result.content, tool.maxResultBytes),
      errorCode: result.ok ? null : "tool.failed",
    });
  } catch (error) {
    const timedOut = (error as Error).message === "timeout";
    return finish({
      ok: false,
      content: timedOut
        ? `工具「${request.name}」超過 ${Math.round(timeoutMs / 1000)} 秒沒有回應。`
        : `工具「${request.name}」執行失敗：${(error as Error).message}`,
      errorCode: timedOut ? "tool.timeout" : "tool.error",
    });
  } finally {
    if (timer) clearTimeout(timer);
  }
}
