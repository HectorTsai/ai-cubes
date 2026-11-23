/**
 * AI 插槽的「額外請求參數」（`config.extraBody`）：解析設定頁那一格 JSON。
 *
 * 為什麼需要這一格：OpenAI 相容介面只規格化了 `model`／`messages`／`temperature`
 * 這幾個欄位，模型的「開關」卻各吹各的號 ——
 *
 * - Qwen3（llama.cpp／vLLM）：`chat_template_kwargs: { enable_thinking: false }`
 * - OpenAI 推理模型：`reasoning_effort: "low"`
 * - vLLM：`top_k`、`repetition_penalty`
 *
 * 平台不可能替每一家寫一個欄位（而且永遠追不完），所以給一格「原樣併進請求
 * 內容」的 JSON，由官方 AI cube 負責轉送（見 `cubes/official/ai-openai-compatible`）。
 *
 * ## 為什麼保留字要擋，不是默默蓋掉
 *
 * cube 併進請求時把平台欄位放在後面（`model`、`messages`、`stream`…不可能被
 * 覆寫），所以寫在 extraBody 裡的同名欄位會**完全沒有效果**：管理員填了
 * `temperature`，存檔成功、畫面也沒錯，行為卻跟填之前一模一樣 —— 這種「存得
 * 進去但沒有作用」比存不進去更難查。這裡直接回錯誤，並指出該用哪個欄位。
 *
 * @module
 */

/** 平台自己帶、不允許從 extraBody 覆寫的請求欄位（與 cube 的合併順序一致）。 */
export const RESERVED_EXTRA_BODY_KEYS = [
  "model",
  "messages",
  "stream",
  "stream_options",
  "temperature",
  "max_tokens",
] as const;

export interface ExtraBodyParseResult {
  ok: boolean;
  /** 解析成功的物件（失敗時是空物件）。 */
  value: Record<string, unknown>;
  /** 失敗時給管理員看的一句話；成功時是 `null`。 */
  error: string | null;
}

/**
 * 把設定頁的 JSON 文字解析成物件。
 *
 * 空字串視為 `{}`（＝不送任何額外欄位），這樣「先清空、再存檔」是合法操作。
 */
export function parseExtraBody(raw: string): ExtraBodyParseResult {
  const text = raw.trim();
  if (!text) return { ok: true, value: {}, error: null };

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (cause) {
    const reason = (cause as Error).message.replace(/^JSON\.parse: /, "");
    return { ok: false, value: {}, error: `額外請求參數不是合法 JSON（${reason}）` };
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return {
      ok: false,
      value: {},
      error: "額外請求參數必須是一個 JSON 物件，例如 {\"chat_template_kwargs\":{\"enable_thinking\":false}}",
    };
  }

  const value = parsed as Record<string, unknown>;
  const reserved = RESERVED_EXTRA_BODY_KEYS.filter((key) => key in value);
  if (reserved.length > 0) {
    return {
      ok: false,
      value: {},
      error: `${reserved.join("、")} 由平台帶入，寫在額外請求參數裡不會生效（請用上面的欄位改）`,
    };
  }
  return { ok: true, value, error: null };
}

/**
 * 把存下來的 `extraBody` 還原成文字框要顯示的內容。
 *
 * 物件 → 縮排兩格的 JSON（管理員看得出結構）；
 * 空物件 → 空字串，讓「還沒填」跟「填了一個空物件」在畫面上長得一樣 ——
 * 兩者的行為確實也一樣。
 *
 * 字串原樣回傳：存檔或測試失敗重畫表單時，`values.extraBody` 可能還是使用者
 * 剛打、**還沒解析成功**的原文；那時把它 `JSON.stringify` 會多一層引號。
 */
export function formatExtraBody(value: unknown): string {
  if (typeof value === "string") return value;
  if (!value || typeof value !== "object") return "";
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length === 0) return "";
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return "";
  }
}
