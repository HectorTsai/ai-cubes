import type { PlatformStore } from "@aicubes/kernel";
import type { ToolResult, ToolSpec } from "@aicubes/shared";
import type { SlotCubeHandle } from "../services/slot-cube";

/**
 * 工具執行時拿得到的東西。
 *
 * **只有宿主給得起**：`store` 是平台自己的資料庫連線，Worker 裡沒有，也不該有。
 * 所以工具一律在宿主執行（應用層規劃書 §5.2、§5.3）。
 */
export interface ToolContext {
  store: PlatformStore;
  runId: string;
  /**
   * 載入某個插槽目前綁定的 cube（就是 `loadSlotCube()`）。
   *
   * 需要「插槽動作」的工具靠這支：綁定解析、契約驗證、設定解密、關閉 cube 都是
   * 宿主的事，工具只管「叫它做什麼」。不給就代表這次執行拿不到插槽動作 ——
   * 工具要自己講清楚，不要讓模型以為是插槽壞了。
   */
  loadSlot?: (slot: string) => Promise<SlotCubeHandle | null>;
}

export interface ToolDefinition {
  /** 送給模型看的規格，同時是 `allow.tools` 的名字來源。 */
  spec: ToolSpec;
  /**
   * 這顆工具要先綁好哪個插槽才叫得動（例如 `coder`）；省略＝平台上永遠可用。
   *
   * **沒綁就不把工具列給模型**，而不是列出來、等模型叫了再回一句「沒有綁定」。
   * 兩者的差別是使用者的體感：前者模型根本不知道有這顆工具，會直接自己做
   * （選配插槽本來就允許沒綁，做壞也是它自己的事）；後者模型白花一輪、
   * 拿到一段像錯誤的字，還可能停下來問。
   */
  requiresSlot?: string;
  /**
   * 這一顆自己的執行上限；省略用 `TOOL_TIMEOUT_MS`。
   *
   * 有兩種工具需要它：很慢的（叫另一顆模型寫程式，動輒一兩分鐘）與很快但被
   * 統一套用會誤殺的。**不是**拿來放寬所有工具 —— 多數工具查一次資料庫就回來。
   */
  timeoutMs?: number;
  /**
   * 這一顆的結果上限；省略用 `TOOL_RESULT_MAX_BYTES`。
   *
   * 只給「截斷就等於壞掉」的結果用（例如一整份程式碼：切一半不能執行，也不該
   * 讓模型以為那就是全部）。
   */
  maxResultBytes?: number;
  run(ctx: ToolContext, args: Record<string, unknown>): Promise<ToolResult>;
}

/** 工具結果的硬上限：模型讀不完的內容只是燒 token，還會把後面的對話擠掉。 */
export const TOOL_RESULT_MAX_BYTES = 8 * 1024;

/** 單顆工具的執行上限；不含在 run 的 `timeoutMs` 之外另計。 */
export const TOOL_TIMEOUT_MS = 15_000;

/** 把結果裁到上限內，並明確標記「被截斷」（不要讓模型以為那就是全部）。 */
export function capToolContent(content: string, maxBytes: number = TOOL_RESULT_MAX_BYTES): string {
  const bytes = new TextEncoder().encode(content).byteLength;
  if (bytes <= maxBytes) return content;
  const marker = `\n…（結果超過 ${maxBytes} bytes，已截斷）`;
  // 逐字裁到上限以下；UTF-8 多位元組字元不會被切壞，因為用字串切片。
  let text = content;
  while (new TextEncoder().encode(text + marker).byteLength > maxBytes && text.length > 0) {
    text = text.slice(0, Math.floor(text.length * 0.9) || text.length - 1);
  }
  return text + marker;
}
