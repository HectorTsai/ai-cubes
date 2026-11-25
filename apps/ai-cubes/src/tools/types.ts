import type { PlatformStore, SlotResolver } from "@aicubes/kernel";
import type { ToolResult, ToolSpec } from "@aicubes/shared";

/**
 * 工具執行時拿得到的東西。
 *
 * **只有宿主給得起**：`store` 是平台自己的資料庫連線，Worker 裡沒有，也不該有。
 * 所以工具一律在宿主執行（應用層規劃書 §5.2、§5.3）。
 */
export interface ToolContext {
  store: PlatformStore;
  /** 呼叫方的工作區；工具只能看得到自己那一個。 */
  workspaceId: string;
  /** 插槽解析（要跨庫讀系統工作區，才知道哪些是繼承來的）。 */
  resolver: SlotResolver;
  runId: string;
}

export interface ToolDefinition {
  /** 送給模型看的規格，同時是 `allow.tools` 的名字來源。 */
  spec: ToolSpec;
  run(ctx: ToolContext, args: Record<string, unknown>): Promise<ToolResult>;
}

/** 工具結果的硬上限：模型讀不完的內容只是燒 token，還會把後面的對話擠掉。 */
export const TOOL_RESULT_MAX_BYTES = 8 * 1024;

/** 單顆工具的執行上限；不含在 run 的 `timeoutMs` 之外另計。 */
export const TOOL_TIMEOUT_MS = 15_000;

/** 把結果裁到上限內，並明確標記「被截斷」（不要讓模型以為那就是全部）。 */
export function capToolContent(content: string): string {
  const bytes = new TextEncoder().encode(content).byteLength;
  if (bytes <= TOOL_RESULT_MAX_BYTES) return content;
  const marker = `\n…（結果超過 ${TOOL_RESULT_MAX_BYTES} bytes，已截斷）`;
  // 逐字裁到上限以下；UTF-8 多位元組字元不會被切壞，因為用字串切片。
  let text = content;
  while (new TextEncoder().encode(text + marker).byteLength > TOOL_RESULT_MAX_BYTES && text.length > 0) {
    text = text.slice(0, Math.floor(text.length * 0.9) || text.length - 1);
  }
  return text + marker;
}
