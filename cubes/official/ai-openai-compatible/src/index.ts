/**
 * Official OpenAI-compatible AI cube.
 *
 * 插槽 API（`packages/shared/src/slot-api.ts`）：
 *   POST /api/ai-slot/chat    → `chat(req)`
 *   POST /api/ai-slot/stream  → `stream(req, signal)`
 *
 * 設定也由這顆 Cube 自己宣告（`config.schema.json`）：端點、模型、金鑰都是它的
 * 欄位，平台只負責畫表單、把 `writeOnly` 的值加密存起來、執行時放進
 * `ctx.secrets`。宿主另外注入 `ctx.config` / `ctx.fetch` / `ctx.log`。
 *
 * Runs inside a Bun Worker.
 *
 * 型別只在編譯期存在：`import type` 會被 Bun 擦除，所以這顆 cube 打包成 zip 裝到
 * 別台機器（沒有 `node_modules`）也照樣載得起來。
 */
import type {
  CubeContext,
  CubeModule,
  CubeSaveResult,
  CubeSettingContext,
  CubeSettingValues,
  CubeStoredSettings,
} from "@aicubes/cube-sdk";

/** 送進插槽 API 的一則訊息：原樣轉給端點，cube 只讀 `content` 來估 token。 */
export interface AiSlotMessage {
  role?: string;
  content?: unknown;
  tool_calls?: unknown;
  tool_call_id?: unknown;
}

/** 工具規格（宿主給的）；轉成 OpenAI `tools[]` 裡的 `function`。 */
export interface AiSlotToolSpec {
  name?: string;
  description?: string;
  parameters?: Record<string, unknown>;
}

/**
 * 助手要的推理強度（插槽 API 的四級意圖）。
 *
 * 平台只傳這四個字，實際要關掉思考、打開思考或送哪一級，由這顆 Cube 依
 * `ctx.config._capabilities`（上次能力偵測的結果）決定。
 */
export type AiReasoningLevel = "none" | "low" | "medium" | "high";

/** 四級對照表的形狀：每一級要送的參數值（見 {@link AiCapabilityProfile.mapping}）。 */
export type AiReasoningMap = Record<AiReasoningLevel, string | null>;

/**
 * 上次能力偵測的結果（`cube_installations.config_json` 的 `_capabilities`）。
 *
 * `forConfig` 是「這份結果是針對哪一組設定測的」：執行時拿它跟目前的設定比，
 * 換了模型／端點就自動失效，不會拿上一個模型的結果亂套。
 */
export interface AiCapabilityProfile {
  probedAt: number;
  forConfig: { baseUrl: string; model: string; extraBody: Record<string, unknown> };
  reasoning: boolean;
  defaultThinking: boolean;
  enable: boolean;
  disable: boolean;
  /**
   * 「關思考」是哪一種參數真的生效（偵測時兩種都試）。
   *
   * OpenAI 相容端點沒有統一開關：Ollama 只認 `reasoning_effort:"none"`
   * （`chat_template_kwargs` 被忽略），llama.cpp／vLLM／SGLang／Lemonade 認
   * `chat_template_kwargs.enable_thinking=false`。空陣列＝兩種都不生效（關不掉）。
   *
   * 選填是為了 2.4.2 之前寫進 DB 的 profile（那時只知道 `chat_template_kwargs`）；
   * 沒有這個欄位時執行期沿用舊行為，重新偵測就會補上。
   */
  disableVia?: ("chat_template_kwargs" | "reasoning_effort")[];
  /**
   * 四級對照表：平台要的等級 → 實際送出的值（v2.4.5）。
   *
   * `"none"`＝送 `reasoning_effort:"none"`；`"off"`＝靠 `disableVia` 那組開關
   * （例如 `chat_template_kwargs.enable_thinking=false`）；`"on"`＝送
   * `enable_thinking=true`；`null`＝不送（端點預設就是它）。
   *
   * 選填是為了 2.4.4 之前寫進 DB 的 profile：那些沒有對照表，執行期沿用舊的四級
   * 換算（`efforts` ＋ `disableVia`），重新偵測就會補上。
   */
  mapping?: AiReasoningMap;
  efforts: AiReasoningLevel[];
  summary?: string[];
  recommendedDefault?: AiReasoningLevel;
  evidence?: Record<string, unknown>;
}

/** `chat` 與 `stream` 共用的請求。 */
export interface AiSlotRequest {
  messages: AiSlotMessage[];
  model?: string;
  temperature?: number;
  maxTokens?: number;
  tools?: AiSlotToolSpec[];
  /**
   * 推理強度（v1.96，插槽 API 的請求欄位）。
   *
   * `none`／`low`／`medium`／`high` 是「意圖」；翻譯成端點參數是這顆 Cube 的
   * 事（見 `bodyOf()` 與 `resolveReasoningMode()`）。
   */
  reasoning?: AiReasoningLevel;
}

/** 用量：平台拿去記帳；串流沒有 `usage` 時用估的。 */
export interface AiSlotUsage {
  promptTokens: number;
  completionTokens: number;
}

/** 模型要求的一次工具呼叫。 */
export interface AiSlotToolCall {
  type: "tool_call";
  id: string;
  name: string;
  args: unknown;
}

/** `chat` 的回傳：形狀跟 `stream` 最後組出來的那份一致。 */
export interface AiSlotChatResult {
  text: string;
  toolCalls: AiSlotToolCall[];
  usage: AiSlotUsage;
  finishReason: string;
}

/**
 * `stream` 往外丟的事件。
 *
 * 事件名稱與欄位是平台／agent cube 在吃的契約（對照
 * `cubes/official/agent-react/src/index.ts` 的 `AiSlotEvent`），不要改。
 */
export type AiSlotStreamEvent =
  | { type: "delta"; text: string }
  | AiSlotToolCall
  | { type: "done"; usage: AiSlotUsage; finishReason: string };

/** `create()` 回傳的實例：插槽 API 的方法名＝路由最後一段。 */
export interface AiSlotInstance {
  chat(req: AiSlotRequest, signal?: AbortSignal): Promise<AiSlotChatResult>;
  stream(req: AiSlotRequest, signal?: AbortSignal): AsyncGenerator<AiSlotStreamEvent>;
}

/** 端點的 `usage`：我們只信這兩個欄位。 */
interface UsageRow {
  prompt_tokens?: number;
  completion_tokens?: number;
}

/** 端點回的 `choices[].message.tool_calls[]`（`chat`）。 */
interface ToolCallRow {
  id?: string;
  function?: { name?: string; arguments?: string };
}

/** `chat` 回應的 `choices[]`（只列出這顆 cube 讀的欄位）。 */
interface ChatChoice {
  message?: { content?: unknown; tool_calls?: ToolCallRow[] };
  finish_reason?: string | null;
}

/** `chat` 的回應本體。 */
interface ChatCompletionResponse {
  choices?: ChatChoice[];
  usage?: UsageRow;
}

/** 串流裡工具呼叫的**碎片**（`index` 是累積用的鍵）。 */
interface StreamToolDelta {
  index?: number;
  id?: string;
  function?: { name?: string; arguments?: string };
}

/** 串流的一塊 `delta`。 */
interface StreamDelta {
  content?: unknown;
  tool_calls?: StreamToolDelta[];
}

/** 串流的一個 chunk（一行 `data:` 的 JSON）。 */
interface StreamChunk {
  choices?: { delta?: StreamDelta; finish_reason?: string | null }[];
  usage?: UsageRow;
}

/** 依 `index` 累積中的工具呼叫。 */
interface PendingToolCall {
  id: string;
  name: string;
  arguments: string;
}

/** 模型清單回應的殼：三種看過的形狀（見下面 `options`）。 */
interface ModelListBody {
  data?: unknown;
  models?: unknown;
}

/** 模型清單的一列：不同端點用不同欄位放 id。 */
interface ModelRow {
  id?: unknown;
  name?: unknown;
  model?: unknown;
}

/* ──────────────────────── 設定的收斂（loadSetting／saveSetting 共用） ──────────────────────── */

/**
 * 為什麼要有這一層：`baseUrl` 與 `apiKey` 都是**貼進來**的字串，最常錯的不是打錯字，
 * 而是多帶了東西 ——
 *
 *   - `https://api.openai.com/v1/`（結尾斜線）
 *   - `https://api.openai.com/v1/chat/completions`（貼了完整路徑）
 *   - `Bearer sk-...`（從 HTTP 標頭複製）
 *
 * 這三個用 schema 的 `format: uri`／`password` 全部合法，送出去卻一定失敗（404／401），
 * 而且往往要到執行時才看得到。所以**存檔時收斂一次（`saveSetting`）、讀取時再收斂
 * 一次（`loadSetting`）**，`create()`／`probe()`／`options()` 就不必各自防呆。
 *
 * 收斂函式只有這一份：畫面上顯示的值、資料庫裡的值、執行時用的值都經過它。
 */

/** 端點預設值（`cube.json` 的 `defaultConfig` 也有；這裡是 cube 自己的保底）。 */
const DEFAULT_BASE_URL = "https://api.openai.com/v1";

/** 模型預設值（同上）。 */
const DEFAULT_MODEL = "gpt-4.1-mini";

/**
 * `extraBody` 不准出現的欄位：這些由這顆 cube 依請求自己帶。
 *
 * `create()` 把 `extraBody` 併在**最前面**，所以寫在這裡的值蓋不掉平台帶的 ——
 * 蓋不掉正是問題：使用者填了 `"temperature": 0.1`，畫面上一點效果都沒有，也不會
 * 有任何錯誤訊息。存檔時直接講清楚，別讓他去找一個永遠不會生效的設定。
 */
const RESERVED_BODY_KEYS = [
  "model",
  "messages",
  "stream",
  "stream_options",
  "temperature",
  "max_tokens",
  "tools",
  "tool_choice",
];

/**
 * 端點收斂：去空白 → 去結尾斜線 → 去掉誤貼的 `/chat/completions` → 空的補預設。
 *
 * 呼叫端一律組 `${baseUrl}/chat/completions`，所以 `baseUrl` 自己不能再帶著那一段。
 */
function normalizeBaseUrl(raw: unknown): string {
  const text = (typeof raw === "string" ? raw : "").trim();
  if (!text) return DEFAULT_BASE_URL;
  return (
    text
      .replace(/\/+$/, "")
      .replace(/\/chat\/completions$/i, "")
      .replace(/\/+$/, "") || DEFAULT_BASE_URL
  );
}

/**
 * 金鑰收斂：去空白與換行，去掉從標頭複製來的 `Authorization:`／`Bearer ` 前綴。
 *
 * 留著前綴的後果是 `Bearer Bearer sk-...`，端點只會回 401，而畫面上完全看不出來。
 */
function normalizeApiKey(raw: unknown): string {
  return (typeof raw === "string" ? raw : "")
    .trim()
    .replace(/^authorization\s*:\s*/i, "")
    .replace(/^bearer\s+/i, "")
    .trim();
}

/**
 * 金鑰能不能塞進 HTTP 標頭：回一句「哪裡不對」或 `null`。
 *
 * `fetch`（Bun、Node、瀏覽器）只收 Latin-1 的標頭值。金鑰裡只要有一個注音符號
 * 「ㄉ」、一個全形字、一個 emoji 或一個控制字元，請求**在送出去之前**就被丟掉，
 * 拋的是 `Header 'Authorization' has invalid value` —— 一句沒頭沒尾的英文，
 * 使用者看到的是「抓不到模型」，完全猜不到問題在「金鑰打錯一個字」。
 *
 * 所以在每一個會組 `Bearer` 的地方（`create()`／`probe()`／`options()`）與存檔時
 * （`saveSetting()`）都先問一次這支，把同一句話講清楚。**不自動刪字元**：金鑰
 * 被默默改掉會變成另一種更難查的錯（打不通、但畫面上看起來很正常）。
 */
function apiKeyProblemOf(raw: string): string | null {
  if (!raw) return null;
  if (/\s/.test(raw)) {
    return "API Key 中間有空白或換行：可能是複製到兩行，或貼到了別的內容";
  }
  const chars = [...raw];
  for (let index = 0; index < chars.length; index += 1) {
    const code = chars[index].codePointAt(0) ?? 0;
    if (code > 0x7e || code < 0x20 || code === 0x7f) {
      const label = code > 0x20 && code !== 0x7f ? `「${chars[index]}」` : "控制字元";
      const hex = code.toString(16).toUpperCase().padStart(4, "0");
      return `API Key 第 ${index + 1} 個字是${label}（U+${hex}），不能放進 HTTP 標頭：多半是輸入法沒切回英文，或貼到了別的內容`;
    }
  }
  return null;
}

/**
 * 存檔時對端點的判斷：回一句「哪裡不對」或 `null`。
 *
 * 「是不是網址、是不是 http(s)」由平台的 schema 驗證（`format: uri`）負責 ——
 * 這裡只管那之後的事：**平台驗得過的值，接上 `/chat/completions` 仍然可能是錯的**。
 */
function baseUrlProblemOf(raw: string): string | null {
  if (!raw) return null; // 必填由平台的 schema 負責
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return "端點不是合法網址";
  }
  if (url.search || url.hash) {
    return "端點不要帶 ? 查詢字串或 # 片段：這顆 Cube 會在後面接上 /chat/completions，查詢字串會把路徑吃掉";
  }
  return null;
}

/** `extraBody` 的讀取結果：收斂後的值，以及「為什麼看不懂」。 */
interface ExtraBodyRead {
  value: Record<string, unknown>;
  /** `null` ＝ 沒問題；否則是一句人話（呼叫端決定要 log 還是擋下存檔）。 */
  problem: string | null;
}

/**
 * `extraBody` 收斂成物件。
 *
 * 兩邊都要認字串：表單送來的是 JSON 文字、`parseConfigValues()` 會 `JSON.parse` 後
 * 存成物件，但資料庫裡可能有舊版留下來的字串。
 */
function readExtraBody(raw: unknown): ExtraBodyRead {
  if (typeof raw !== "string") {
    if (raw === undefined || raw === null || raw === "") return { value: {}, problem: null };
    if (typeof raw !== "object" || Array.isArray(raw)) return { value: {}, problem: "必須是 JSON 物件" };
    return { value: raw as Record<string, unknown>, problem: null };
  }
  const text = raw.trim();
  if (!text) return { value: {}, problem: null };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return { value: {}, problem: `不是合法 JSON：${(error as Error).message}` };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { value: {}, problem: "必須是 JSON 物件" };
  }
  return { value: parsed as Record<string, unknown>, problem: null };
}

/* ─────────────────────────── 推理能力偵測與換算 ─────────────────────────── */

/** 粗略 token 估法：中日韓一字一 token，其餘四字一 token（跟測試頁一致）。 */
function estimateTokens(text: string): number {
  let cjk = 0;
  for (const char of text) {
    if (/[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/u.test(char)) cjk += 1;
  }
  return cjk + Math.ceil(Math.max(0, text.length - cjk) / 4);
}

/** 穩定序列化（比較 `forConfig` 用；key 排序，物件內容一樣就一樣）。 */
function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    const row = value as Record<string, unknown>;
    return `{${Object.keys(row)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableJson(row[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

/** 把助手／請求上的值收斂成四級（舊平台的 `auto`／`off` 也收）。 */
function levelOf(raw: unknown): AiReasoningLevel {
  if (raw === "none" || raw === "low" || raw === "medium" || raw === "high") return raw;
  if (raw === "off") return "none";
  return "medium";
}

/**
 * 讀出並驗證 `_capabilities`；`forConfig` 跟目前設定不同就當作沒有。
 *
 * 這樣換了模型／端點之後，舊的測試結果不會被套到新模型上。
 */
/** 讀出四級對照表；形狀不對就當沒有（2.4.4 之前的 profile 沒有這一欄是正常的）。 */
function readReasoningMap(raw: unknown): AiReasoningMap | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const row = raw as Record<string, unknown>;
  const result = {} as AiReasoningMap;
  for (const level of ["none", "low", "medium", "high"] as const) {
    const value = row[level];
    if (value === null) {
      result[level] = null;
      continue;
    }
    if (typeof value === "string" && value.trim()) {
      result[level] = value.trim();
      continue;
    }
    return undefined;
  }
  return result;
}

function readCapabilityProfile(
  raw: unknown,
  current: { baseUrl: string; model: string; extraBody: Record<string, unknown> },
): AiCapabilityProfile | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const row = raw as Record<string, unknown>;
  const forConfig = row.forConfig;
  if (!forConfig || typeof forConfig !== "object" || Array.isArray(forConfig)) return null;
  const saved = forConfig as Record<string, unknown>;
  if (normalizeBaseUrl(saved.baseUrl) !== current.baseUrl) return null;
  if (String(saved.model ?? "") !== current.model) return null;
  if (stableJson(saved.extraBody ?? {}) !== stableJson(current.extraBody)) return null;
  if (
    typeof row.reasoning !== "boolean" ||
    typeof row.defaultThinking !== "boolean" ||
    typeof row.enable !== "boolean" ||
    typeof row.disable !== "boolean"
  ) {
    return null;
  }
  const efforts = Array.isArray(row.efforts)
    ? row.efforts.filter(
        (item): item is AiReasoningLevel => item === "low" || item === "medium" || item === "high",
      )
    : [];
  const disableVia = Array.isArray(row.disableVia)
    ? row.disableVia.filter(
        (item): item is DisableVia =>
          item === "chat_template_kwargs" || item === "reasoning_effort",
      )
    : undefined;
  return {
    probedAt: Number(row.probedAt) || 0,
    forConfig: {
      baseUrl: current.baseUrl,
      model: current.model,
      extraBody: current.extraBody,
    },
    reasoning: row.reasoning,
    defaultThinking: row.defaultThinking,
    enable: row.enable,
    disable: row.disable,
    disableVia,
    mapping: readReasoningMap(row.mapping),
    efforts,
    summary: Array.isArray(row.summary) ? row.summary.map(String) : undefined,
    recommendedDefault:
      row.recommendedDefault === "none" ||
      row.recommendedDefault === "low" ||
      row.recommendedDefault === "medium" ||
      row.recommendedDefault === "high"
        ? row.recommendedDefault
        : undefined,
    evidence:
      row.evidence && typeof row.evidence === "object" && !Array.isArray(row.evidence)
        ? (row.evidence as Record<string, unknown>)
        : undefined,
  };
}

/** 這次要送出的中性模式：一個 `reasoning_effort` 值／`on`／`off`／`null`（不送）。 */
type ReasoningMode = { effort: string } | "on" | "off" | null;

const EFFORT_ORDER: AiReasoningLevel[] = ["low", "medium", "high"];

function nearestEffort(level: AiReasoningLevel, efforts: AiReasoningLevel[]): AiReasoningLevel | null {
  if (efforts.length === 0) return null;
  const wanted = EFFORT_ORDER.indexOf(level);
  return efforts.reduce((best, item) =>
    Math.abs(EFFORT_ORDER.indexOf(item) - wanted) < Math.abs(EFFORT_ORDER.indexOf(best) - wanted)
      ? item
      : best,
  );
}

/**
 * 助手要的等級 × 模型能力 → 實際要送的中性模式。
 *
 * - 非推理模型：一律不送（模型本來就不會想）。
 * - 只支援開／關：`none`／`low` → 關（關不掉就不送）；`medium`／`high` → 開。
 * - 支援分級：直接送對應等級；`none` → 關，關不掉就退到最低等級。
 */
function resolveReasoningMode(
  level: AiReasoningLevel,
  profile: AiCapabilityProfile | null,
): ReasoningMode {
  if (!profile || !profile.reasoning) return null;
  // 有對照表就照它送：這是基本測試量出來的「這個模型吃哪個字」（Qwen4 的高＝
  // xhigh、中＝high）。沒有對照表的舊 profile 才走下面的四級換算。
  if (profile.mapping) {
    const mapped = profile.mapping[level];
    if (mapped === null) return null;
    if (mapped === "off") return "off";
    if (mapped === "on") return "on";
    return { effort: mapped };
  }
  if (level === "none") {
    if (profile.disable) return "off";
    const nearest = profile.efforts.length > 0 ? nearestEffort("low", profile.efforts) : null;
    return nearest ? { effort: nearest } : null;
  }
  if (profile.efforts.length > 0) {
    if (profile.efforts.includes(level)) return { effort: level };
    const nearest = nearestEffort(level, profile.efforts);
    return nearest ? { effort: nearest } : null;
  }
  if (level === "low") return profile.disable ? "off" : null;
  return profile.enable ? "on" : null;
}

/** 把 `extraBody` 與這次的額外欄位合併（`chat_template_kwargs` 逐 key 疊）。 */
function mergeBodyPatch(
  extraBody: Record<string, unknown>,
  patch: Record<string, unknown>,
): Record<string, unknown> {
  const body: Record<string, unknown> = { ...extraBody };
  for (const [key, value] of Object.entries(patch)) {
    if (
      key === "chat_template_kwargs" &&
      value &&
      typeof value === "object" &&
      !Array.isArray(value)
    ) {
      const existing = body.chat_template_kwargs;
      body.chat_template_kwargs = {
        ...(existing && typeof existing === "object" && !Array.isArray(existing)
          ? (existing as Record<string, unknown>)
          : {}),
        ...(value as Record<string, unknown>),
      };
    } else {
      body[key] = value;
    }
  }
  return body;
}

/** `disableVia` 的兩派參數名。 */
type DisableVia = "chat_template_kwargs" | "reasoning_effort";

/**
 * 沒有 `disableVia` 的 profile（2.4.2 之前只知道這一種關法）沿用舊行為。
 * 重新跑一次能力偵測就會補上真正的結果。
 */
const DEFAULT_DISABLE_VIA: DisableVia[] = ["chat_template_kwargs"];

/** 中性模式 → 端點參數。`null` 代表這次不送任何推理參數。 */
function bodyWithReasoning(
  extraBody: Record<string, unknown>,
  mode: ReasoningMode,
  disableVia: DisableVia[] = DEFAULT_DISABLE_VIA,
): Record<string, unknown> {
  if (!mode) return { ...extraBody };
  // 對照表上的其中一級：原樣送那個字（`low`／`high`／`xhigh`／`none` 都可能）。
  if (typeof mode === "object") return effortBody(extraBody, mode.effort);
  if (mode === "on") {
    return mergeBodyPatch(extraBody, { chat_template_kwargs: { enable_thinking: true } });
  }
  // `off`：端點沒有統一開關（Ollama 只認 `reasoning_effort:"none"`，llama.cpp／
  // vLLM／SGLang／Lemonade 認 `chat_template_kwargs.enable_thinking=false`）。
  // 偵測時兩種都試過，這裡只送真的有效的那些；兩種都有效就兩個一起送。
  let body: Record<string, unknown> = { ...extraBody };
  for (const via of disableVia) {
    body =
      via === "reasoning_effort"
        ? { ...body, reasoning_effort: "none" }
        : mergeBodyPatch(body, { chat_template_kwargs: { enable_thinking: false } });
  }
  return body;
}

/** 一個 `reasoning_effort` 值：對照表上的名字原樣送（`xhigh`／`minimal` 也照送）。 */
function effortBody(extraBody: Record<string, unknown>, effort: string): Record<string, unknown> {
  return { ...extraBody, reasoning_effort: effort };
}

/** 一次能力探測的結果（給 `detectCapabilities()` 用）。 */
interface CapabilityProbe {
  ok: boolean;
  status?: number;
  error?: string;
  /** 是我們自己的計時器踩的（不是端點回錯）。「想太久」的判定要用它。 */
  timedOut?: boolean;
  /** 太慢時主動跳過的探測（不是失敗，不能算進「逾時」）。 */
  skipped?: boolean;
  ms: number;
  thinking: boolean;
  score: number;
  answer: string;
}

/** 跳過的探測：`ok:false`，但不帶 `timedOut`，不會把「太慢」的判定弄髒。 */
function skippedProbe(reason: string): CapabilityProbe {
  return { ok: false, skipped: true, error: reason, ms: 0, thinking: false, score: 0, answer: "" };
}

/**
 * 能力偵測的題目：要**真的讓思考預算吃緊**，不然分級量不出來。
 *
 * 以前是 `(17×23+29×7)`：四個等級都只想 9 個 token（連 35B 也是），於是每一顆
 * 模型都被判成「不支援分級」—— 那張對照表等於全部空白（v2.4.5 修掉）。
 * 換成三位數乘法之後，同一顆 Qwen4 的 low 是 57 token、預設（high）127、
 * xhigh 162，三輪重測都一樣。
 */
const CAPABILITY_PROBE_PROMPT = "計算 8743×6157 是多少？只回答最終數字。";

/** 對照表要試的 `reasoning_effort` 值：從最省到最強。 */
const CAPABILITY_EFFORT_VALUES = ["minimal", "low", "medium", "high", "xhigh"] as const;

/** 對照表上四級的字（summary 給人看的那一行）。 */
const REASONING_LEVEL_LABEL: Record<AiReasoningLevel, string> = {
  none: "關",
  low: "低",
  medium: "中",
  high: "高",
};

/**
 * 整個能力偵測的預算（毫秒）：平台的這一步上限是 120 秒。
 *
 * 一次偵測要送 9 個請求（基準 ×2、關 ×2、五個等級各一次），每個 4–6 秒；慢機器
 * 上任何一個 20 秒逾時都會把總時間吃掉。留 100 秒自己收手，才不會整步被平台
 * 砍掉、連 profile 都存不進去。
 */
const CAPABILITY_TOTAL_BUDGET_MS = 100_000;

/** 單次能力探測的上限。 */
const CAPABILITY_PROBE_TIMEOUT_MS = 20_000;

/** 正常探測的 token 上限：要留給「思考」把答案擠掉的空間。 */
const CAPABILITY_PROBE_MAX_TOKENS = 1024;

/**
 * 不帶參數的探測就逾時時的**有界重試**：token 上限降到 128。
 *
 * 為什麼要有這條：慢機器上的思考型模型（實測 2026-12-06，n305 的 `qwen3.5:2b`）
 * 不帶參數時會一路想到 1024 個 token 才停，基準探測 20 秒逾時 → 整個偵測直接
 * 失敗，這顆模型連「關思考」都存不進 profile。上限降到 128 之後，同一顆 12.7
 * 秒就回來（`finish_reason=length`、`content` 空、completion 吃滿 128），單這
 * 一步就足以證明「預設就在想」；真的只是慢的非推理模型會正常吐答案。
 */
const CAPABILITY_RETRY_MAX_TOKENS = 128;

/** 有界重試自己的上限：128 個 token 在慢機器上也可能跑到十幾秒。 */
const CAPABILITY_RETRY_TIMEOUT_MS = 30_000;

/**
 * 單次探測超過這個時間就算「想太久」，建議的預設推理強度要從 medium 改成 none。
 *
 * 為什麼要有這條：思考型模型的 `medium` 就是「開思考」，開著就會慢。實測
 * Sage-A1.5-Loom：首字那一步 1024 個 token 全在想、一個答案字都沒吐（9.8 秒），
 * 品質還有三題直接逾時——這時建議 `medium` 等於建議它繼續慢。8 秒是量出來的：
 * 這台機器上正常思考的 Qwen3.6 單次探測 2–5 秒，超過 8 秒就是「一句話要想很久」。
 */
const CAPABILITY_SLOW_PROBE_MS = 8_000;

/**
 * 偵測這顆模型的能力（設定頁「測試 AI 模型」的能力步驟）。
 *
 * 全部用**行為**判斷：同一個題目、不同參數，比較 reasoning 的長度／token 數。
 * 端點不一定回 `reasoning_content`（OpenAI o 系列只回 `reasoning_tokens`），
 * 所以兩邊都看；兩邊都沒有時才用「總 token 減答案 token」推。
 */
async function detectCapabilities(ctx: CubeContext): Promise<
  | { ok: true; profile: AiCapabilityProfile }
  | { ok: false; reason: string }
> {
  const baseUrl = normalizeBaseUrl(ctx.config.baseUrl);
  const model = String(ctx.config.model || DEFAULT_MODEL).trim() || DEFAULT_MODEL;
  const apiKey = normalizeApiKey(ctx.secrets?.apiKey);
  const keyProblem = apiKeyProblemOf(apiKey);
  if (keyProblem) return { ok: false, reason: keyProblem };
  if (!apiKey) return { ok: false, reason: "這顆 AI Cube 還沒有 API Key：請先到「設定」填上" };
  const extraBody = readExtraBody(ctx.config.extraBody).value;
  const http = typeof ctx.fetch === "function" ? ctx.fetch : fetch;
  const headers = {
    "content-type": "application/json",
    authorization: `Bearer ${apiKey}`,
  };

  // 整段偵測從這裡開始計時：每一次探測都只能用到「剩下的預算」，才不會整步被
  // 平台的 120 秒砍掉（見 CAPABILITY_TOTAL_BUDGET_MS）。
  const detectStarted = Date.now();

  const probe = async (
    patch: Record<string, unknown>,
    opts: { maxTokens?: number; timeoutMs?: number } = {},
  ): Promise<CapabilityProbe> => {
    const started = Date.now();
    const budgetLeft = CAPABILITY_TOTAL_BUDGET_MS - (started - detectStarted);
    if (budgetLeft < 1_500) return skippedProbe("偵測時間用完（慢模型＋太慢的端點）");
    const timeoutMs = Math.min(opts.timeoutMs ?? CAPABILITY_PROBE_TIMEOUT_MS, budgetLeft);
    const maxTokens = opts.maxTokens ?? CAPABILITY_PROBE_MAX_TOKENS;
    try {
      const res = await http(`${baseUrl}/chat/completions`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          ...mergeBodyPatch(extraBody, patch),
          model,
          messages: [{ role: "user", content: CAPABILITY_PROBE_PROMPT }],
          temperature: 0,
          max_tokens: maxTokens,
          stream: false,
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      const text = await res.text().catch(() => "");
      const ms = Date.now() - started;
      if (!res.ok) {
        return {
          ok: false,
          status: res.status,
          error: `端點回應 ${res.status}：${text.slice(0, 200).trim() || "（沒有內容）"}`,
          ms,
          thinking: false,
          score: 0,
          answer: "",
        };
      }
      let json: unknown;
      try {
        json = JSON.parse(text);
      } catch {
        return { ok: false, error: "端點回應的不是 JSON", ms, thinking: false, score: 0, answer: "" };
      }
      const payload = (json ?? {}) as {
        choices?: {
          message?: {
            content?: unknown;
            reasoning_content?: unknown;
            reasoning?: unknown;
            analysis?: unknown;
          };
        }[];
        usage?: {
          completion_tokens?: number;
          completion_tokens_details?: { reasoning_tokens?: number };
        };
      };
      const message = payload.choices?.[0]?.message ?? {};
      const answer = typeof message.content === "string" ? message.content : "";
      const reasoningText = [message.reasoning_content, message.reasoning, message.analysis]
        .filter((value): value is string => typeof value === "string")
        .join("");
      const reasoningTokens =
        Number(payload.usage?.completion_tokens_details?.reasoning_tokens ?? 0) || 0;
      const completionTokens = Number(payload.usage?.completion_tokens ?? 0) || 0;
      const inferred = Math.max(0, completionTokens - estimateTokens(answer));
      const score =
        reasoningTokens > 0
          ? reasoningTokens
          : reasoningText
            ? Math.ceil(reasoningText.length / 4)
            : inferred;
      const thinking = reasoningText.length > 0 || reasoningTokens > 0 || inferred >= 24;
      return { ok: true, ms, thinking, score, answer };
    } catch (cause) {
      const error = cause as { name?: string; message?: string } | null | undefined;
      const timedOut = error?.name === "TimeoutError";
      return {
        ok: false,
        ...(timedOut ? { timedOut: true } : {}),
        error: timedOut
          ? `逾時（${timeoutMs / 1000} 秒）`
          : error?.message ?? String(cause),
        ms: Date.now() - started,
        thinking: false,
        score: 0,
        answer: "",
      };
    }
  };

  // 基準：不帶參數，先確認端點正常。跑兩次是為了量「同一個設定下的自然變異」：
  // 推理長度本來就會浮動，沒有這個基準，一點雜訊就會被誤判成「支援分級」。
  //
  // 慢機器上的思考型模型（n305 的 qwen3.5:2b）不帶參數會一路想到 1024 個 token，
  // 20 秒內回不來，以前整個偵測就直接失敗。逾時就降成 128 token 再試一次：能不
  // 能有界地回來本身就是答案（吃滿 128、content 空 = 預設就在想）。
  let base = await probe({});
  let boundedRetry = false;
  if (!base.ok && base.timedOut) {
    base = await probe({}, { maxTokens: CAPABILITY_RETRY_MAX_TOKENS, timeoutMs: CAPABILITY_RETRY_TIMEOUT_MS });
    boundedRetry = base.ok;
  }
  if (!base.ok) return { ok: false, reason: `能力偵測失敗：${base.error}` };
  const baseAgain = boundedRetry ? base : await probe({});
  // 「關」有兩派：Ollama 只認 `reasoning_effort:"none"`（`chat_template_kwargs` 被
  // 忽略），llama.cpp／vLLM／SGLang／Lemonade 認
  // `chat_template_kwargs.enable_thinking=false`。正常路徑兩個平行試，各自看
  // reasoning 有沒有消失；記下有效的那一種，執行時只送它（不對 strict 端點亂送
  // `reasoning_effort:"none"`）。
  //
  // 有界重試路徑（模型慢）先試 `reasoning_effort`，有效就不再試另一個：它有效
  // 時一次只吐幾個 token，幾乎不用等；被忽略時會一路想到上限，在慢機器上就是
  // 十幾秒。`disableVia` 只要一個能用的就夠了。
  const [offEffort, offKwargs]: [CapabilityProbe, CapabilityProbe] = boundedRetry
    ? await (async (): Promise<[CapabilityProbe, CapabilityProbe]> => {
        const effort = await probe(
          { reasoning_effort: "none" },
          { maxTokens: CAPABILITY_RETRY_MAX_TOKENS },
        );
        if (effort.ok && !effort.thinking) {
          return [effort, skippedProbe("reasoning_effort 已經關得掉，不必再試")];
        }
        const kwargs = await probe(
          { chat_template_kwargs: { enable_thinking: false } },
          { maxTokens: CAPABILITY_RETRY_MAX_TOKENS },
        );
        return [effort, kwargs];
      })()
    : await Promise.all([
        probe({ reasoning_effort: "none" }),
        probe({ chat_template_kwargs: { enable_thinking: false } }),
      ]);
  // 五個候選值各跑一次：對照表要知道「低／中／高」各自要送哪個字（Qwen4 是
  // low／high／xhigh），不是只有「有沒有分級」。太慢的模型（有界重試路徑）跳過
  // 這一段：每一級都可能想超過 20 秒，跑完也只是全部逾時（舊行為）。
  const levels = new Map<string, CapabilityProbe>();
  for (const value of CAPABILITY_EFFORT_VALUES) {
    levels.set(
      value,
      boundedRetry
        ? skippedProbe("模型太慢，跳過分級取樣")
        : await probe({ reasoning_effort: value }),
    );
  }

  const thinkingDefault = base.thinking;
  const reasoning =
    base.thinking || [...levels.values()].some((item) => item.ok && item.thinking);
  const offEffortWorks = offEffort.ok && !offEffort.thinking;
  const offKwargsWorks = offKwargs.ok && !offKwargs.thinking;
  const thinkingOff = offEffortWorks || offKwargsWorks;
  const highProbe = levels.get("high");
  const disable =
    reasoning && thinkingOff && (thinkingDefault || Boolean(highProbe?.ok && highProbe.thinking));
  const disableVia: DisableVia[] = [
    ...(offEffortWorks ? (["reasoning_effort"] as const) : []),
    ...(offKwargsWorks ? (["chat_template_kwargs"] as const) : []),
  ];
  const enable = reasoning;

  /** 關思考要送什麼：`none`＝`reasoning_effort`、`off`＝`disableVia` 那組開關、null＝關不掉。 */
  const offValue: string | null = offEffortWorks ? "none" : offKwargsWorks ? "off" : null;
  const scoredLevels = [...CAPABILITY_EFFORT_VALUES]
    .map((value) => ({ value, probe: levels.get(value) as CapabilityProbe }))
    .filter((row) => row.probe.ok);
  const thinkingLevels = scoredLevels.filter((row) => row.probe.thinking);
  // 只有「最省 → 最強」的差距**明顯大於自然變異**才算支援分級：
  //   - 最強 ≥ 最省 × 1.7
  //   - 差距 ≥ max(48 tokens, 2 × 基準兩次的差)
  // 48 是量出來的（2026-12-03）：gpt-oss-20b 真的吃 reasoning_effort（low 10、
  // medium 69、high 84），用 128 會把它誤判成「不支援分級」；而 35B 忽略這個
  // 參數時，同一級數的自然變異可以到 250–434。
  const noise = Math.abs(baseAgain.score - base.score);
  const minThinkingScore =
    thinkingLevels.length > 0 ? Math.min(...thinkingLevels.map((row) => row.probe.score)) : 0;
  const maxThinkingScore =
    thinkingLevels.length > 0 ? Math.max(...thinkingLevels.map((row) => row.probe.score)) : 0;
  const graded =
    reasoning &&
    thinkingLevels.length >= 2 &&
    maxThinkingScore >= minThinkingScore * 1.7 &&
    maxThinkingScore - minThinkingScore >= Math.max(48, noise * 2);
  let mapping: AiReasoningMap | undefined;
  if (reasoning) {
    if (graded) {
      // 最低／最高分的那一級；同分時取「更極端」的名字（低取 minimal、高取 xhigh），
      // 兩個都只是端點的別名時，至少選到的還是同一個行為。
      const lowRow = thinkingLevels.reduce((best, row) => {
        if (row.probe.score !== best.probe.score) return row.probe.score < best.probe.score ? row : best;
        return CAPABILITY_EFFORT_VALUES.indexOf(row.value) < CAPABILITY_EFFORT_VALUES.indexOf(best.value)
          ? row
          : best;
      });
      const highRow = thinkingLevels.reduce((best, row) => {
        if (row.probe.score !== best.probe.score) return row.probe.score > best.probe.score ? row : best;
        return CAPABILITY_EFFORT_VALUES.indexOf(row.value) > CAPABILITY_EFFORT_VALUES.indexOf(best.value)
          ? row
          : best;
      });
      // 中＝分數最接近「不帶參數」那一次的一級；同距離取較強的名字（Qwen4 的
      // medium 被忽略、分數與預設相同 → 對照表寫 high，不寫一個沒有作用的 medium）。
      const mediumRow = thinkingLevels.reduce((best, row) => {
        const distance = Math.abs(row.probe.score - base.score);
        const bestDistance = Math.abs(best.probe.score - base.score);
        if (distance !== bestDistance) return distance < bestDistance ? row : best;
        return CAPABILITY_EFFORT_VALUES.indexOf(row.value) >
          CAPABILITY_EFFORT_VALUES.indexOf(best.value)
          ? row
          : best;
      });
      mapping = {
        none: offValue,
        low: lowRow.value,
        medium: mediumRow.value,
        high: highRow.value,
      };
    } else {
      // 只認開／關（或分不出級）：低＝關（與舊行為一致）、中／高＝開；端點不認
      // `chat_template_kwargs` 時中／高就不送（端點的預設就是它）。
      mapping = {
        none: offValue,
        low: disable ? offValue : null,
        medium: offKwargsWorks ? "on" : null,
        high: offKwargsWorks ? "on" : null,
      };
    }
  }
  const efforts: AiReasoningLevel[] = graded ? ["low", "medium", "high"] : [];

  // 「想太久」→ 建議 none，不要 medium：該模型每次回答都要先想好幾秒，而 medium
  // 就是開著思考跑。只在模型能關思考時才有意義；關不掉時 none 會退到它能給的
  // 最低等級（省一點算一點），summary 會說清楚。
  const thinkingProbes = [base, baseAgain, ...levels.values()];
  const probeTimedOut = thinkingProbes.some((item) => !item.ok && item.timedOut);
  const slowestMs = thinkingProbes.reduce((max, item) => (item.ok ? Math.max(max, item.ms) : max), 0);
  // 有界重試本身也算「太慢」：基準探測原本是真的逾時了，只是換了上限才量到。
  const tooSlow = reasoning && (boundedRetry || probeTimedOut || slowestMs >= CAPABILITY_SLOW_PROBE_MS);

  const summary: string[] = [];
  const boundedNote =
    `不帶參數的探測 ${CAPABILITY_PROBE_TIMEOUT_MS / 1000} 秒逾時，` +
    `改用 ${CAPABILITY_RETRY_MAX_TOKENS} token 上限才量得到`;
  if (!reasoning) {
    summary.push("測不到思考：當成非推理模型，所有等級都不送思考參數");
    if (boundedRetry) summary.push(`很慢：${boundedNote}`);
  } else {
    summary.push(thinkingDefault ? "會思考（預設就在想）" : "會思考（預設不主動想）");
    summary.push(disable ? "可以關閉思考" : "無法完全關閉思考");
    summary.push(
      efforts.length
        ? "支援分級（四級對照表見下）"
        : boundedRetry
          ? "分級未取樣（太慢：每一級都可能要想超過 20 秒）"
          : "不支援分級（只認開／關）",
    );
    if (mapping) {
      const table = (["none", "low", "medium", "high"] as const)
        .map((level) => `${REASONING_LEVEL_LABEL[level]} ${mapping[level] ?? "不送"}`)
        .join("／");
      summary.push(`對照表：${table}`);
    }
    if (tooSlow) {
      summary.push(
        `想太久（${boundedRetry ? `探測 ${CAPABILITY_PROBE_TIMEOUT_MS / 1000} 秒逾時，改成 ${CAPABILITY_RETRY_MAX_TOKENS} token 上限才回得來` : probeTimedOut ? `探測 ${CAPABILITY_PROBE_TIMEOUT_MS / 1000} 秒逾時` : `單次探測最慢 ${(slowestMs / 1000).toFixed(1)} 秒`}）：建議預設 none` +
          (disable ? "，關掉思考再測一次品質，確認答案還對不對" : "，但這顆關不掉，只能退到它能給的最低級"),
      );
    }
  }

  const evidence = {
    // 這次的基準是 1024 還是 128 token 量到的（128 = 有界重試，代表模型慢到
    // 20 秒內回不了 1024）。
    boundedRetry,
    default: {
      ms: base.ms,
      thinking: base.thinking,
      score: base.score,
      maxTokens: boundedRetry ? CAPABILITY_RETRY_MAX_TOKENS : CAPABILITY_PROBE_MAX_TOKENS,
    },
    defaultAgain: { ms: baseAgain.ms, thinking: baseAgain.thinking, score: baseAgain.score },
    off: {
      reasoning_effort: {
        ok: offEffort.ok,
        ms: offEffort.ms,
        thinking: offEffort.thinking,
        ...(offEffort.skipped ? { skipped: true } : {}),
      },
      chat_template_kwargs: {
        ok: offKwargs.ok,
        ms: offKwargs.ms,
        thinking: offKwargs.thinking,
        ...(offKwargs.skipped ? { skipped: true } : {}),
      },
    },
    // 每個候選值各自回了什麼：對照表為什麼長那樣，看這裡就懂（`skipped`＝太慢跳過）。
    levels: Object.fromEntries(
      [...CAPABILITY_EFFORT_VALUES].map((value) => {
        const item = levels.get(value) as CapabilityProbe;
        return [
          value,
          {
            ok: item.ok,
            ms: item.ms,
            thinking: item.thinking,
            score: item.score,
            ...(item.skipped ? { skipped: true } : {}),
          },
        ];
      }),
    ),
  };

  return {
    ok: true,
    profile: {
      probedAt: Date.now(),
      forConfig: { baseUrl, model, extraBody },
      reasoning,
      defaultThinking: thinkingDefault,
      enable,
      disable,
      disableVia,
      ...(mapping ? { mapping } : {}),
      efforts,
      summary,
      recommendedDefault: reasoning && !tooSlow ? "medium" : "none",
      evidence,
    },
  };
}

export default {
  async create(ctx: CubeContext): Promise<AiSlotInstance> {
    const baseUrl = normalizeBaseUrl(ctx.config.baseUrl);
    const defaultModel = String(ctx.config.model || DEFAULT_MODEL);
    // `ctx.fetch` 是 optional（設定頁的 probe 沒有它）；沒給就退回全局 fetch，
    // 不要讓 `create()` 因為少了受控 fetch 就丟錯。
    const doFetch = ctx.fetch ?? fetch;

    /**
     * 端點特有的額外請求欄位（`config.extraBody`）。
     *
     * 為什麼需要：同一個 OpenAI 相容介面底下，各家模型的「開關」不在規格裡 ——
     * Qwen3 的思考要關得送 `chat_template_kwargs.enable_thinking=false`，
     * OpenAI 的推理要 `reasoning_effort`，vLLM 有 `top_k`／`repetition_penalty`。
     * 平台不認識這些名字，硬寫死等於只支援一種模型，所以原樣轉送。
     *
     * 併在最前面（平台上自己的欄位在後面），讓 `model`／`messages`／`stream`
     * 這類欄位**不可能**被 extraBody 蓋掉：蓋掉就是整條執行路徑壞掉，而那些
     * 值管理員在設定頁都有正式的欄位可以改（`saveSetting()` 會擋下想寫這些
     * 欄位的人，不會讓他以為自己改到了）。
     */
    const extraBody = readExtraBody(ctx.config.extraBody).value;

    /**
     * 上次「能力偵測」的結果（設定頁按「測試 AI 模型」時寫進來的）。
     *
     * 執行時拿 `forConfig` 跟目前設定比：換了模型或端點就當作沒有，不把上一個
     * 模型的結論套到新模型上。**翻譯留在這顆 Cube**：平台只傳四級意圖
     * （`none`／`low`／`medium`／`high`），要不要關、要不要開、送哪一級由這裡決定。
     */
    const capabilityProfile = readCapabilityProfile(ctx.config._capabilities, {
      baseUrl,
      model: defaultModel,
      extraBody,
    });
    const defaultLevel = levelOf(ctx.config.defaultReasoning);

    /**
     * 這次請求實際送出的額外欄位：`config.extraBody` 再加上依能力換算後的推理模式。
     *
     * 為什麼不是由平台直接塞 `chat_template_kwargs`：那是**模型專屬**的參數名，
     * 平台不該認識任何一家端點的開關（平台規劃書 §4）。插槽 API 只講四級意圖，
     * 翻譯留在這顆 Cube。
     */
    const bodyOf = (req: AiSlotRequest): Record<string, unknown> =>
      bodyWithReasoning(
        extraBody,
        resolveReasoningMode(levelOf(req.reasoning ?? defaultLevel), capabilityProfile),
        capabilityProfile?.disableVia,
      );

    const apiKey = normalizeApiKey(ctx.secrets.apiKey);
    if (!apiKey) throw new Error("這顆 AI Cube 還沒有 API Key：請到「綁定與版本 → 設定」填上");
    const createKeyProblem = apiKeyProblemOf(apiKey);
    if (createKeyProblem) throw new Error(createKeyProblem);

    const headers = {
      "content-type": "application/json",
      authorization: `Bearer ${apiKey}`,
    };

    /** 工具規格 → OpenAI 的 `tools` 陣列（`chat` 與 `stream` 共用）。 */
    const toolsOf = (req: AiSlotRequest): Record<string, unknown> => {
      const specs = Array.isArray(req.tools) ? req.tools : [];
      if (specs.length === 0) return {};
      return {
        tools: specs.map((tool) => ({
          type: "function",
          function: {
            name: tool.name,
            description: tool.description,
            parameters: tool.parameters || { type: "object", properties: {} },
          },
        })),
        tool_choice: "auto",
      };
    };

    return {
      /**
       * POST /api/ai-slot/chat —— 一次回完。
       *
       * 回 `{ text, toolCalls, usage, finishReason }`，形狀跟 `stream` 最後組出來的
       * 那份一致，所以 agent cube 兩條路都能用同一段程式接。
       */
      async chat(req: AiSlotRequest, signal?: AbortSignal): Promise<AiSlotChatResult> {
        const res = await doFetch(`${baseUrl}/chat/completions`, {
          method: "POST",
          headers,
          body: JSON.stringify({
            ...bodyOf(req),
            model: req.model || defaultModel,
            messages: req.messages,
            temperature: req.temperature ?? ctx.config.temperature ?? 0.7,
            max_tokens: req.maxTokens ?? ctx.config.maxTokens ?? 4096,
            stream: false,
            ...toolsOf(req),
          }),
          signal,
        });
        if (!res.ok) {
          const text = await res.text().catch(() => "");
          throw new Error(`AI provider ${res.status}: ${text.slice(0, 300)}`);
        }
        const json = (await res.json()) as ChatCompletionResponse;
        const choice = json.choices?.[0];
        const text = typeof choice?.message?.content === "string" ? choice.message.content : "";
        const toolCalls: AiSlotToolCall[] = Array.isArray(choice?.message?.tool_calls)
          ? (choice.message.tool_calls as ToolCallRow[]).map(
              (call: ToolCallRow, index: number): AiSlotToolCall => {
                let args: unknown = {};
                if (typeof call?.function?.arguments === "string" && call.function.arguments) {
                  try {
                    args = JSON.parse(call.function.arguments);
                  } catch {
                    args = { __raw: call.function.arguments };
                  }
                }
                return {
                  type: "tool_call",
                  id: call?.id || `call-${index}`,
                  name: String(call?.function?.name ?? ""),
                  args,
                };
              },
            )
          : [];
        return {
          text,
          toolCalls,
          usage: {
            promptTokens: json.usage?.prompt_tokens ?? 0,
            completionTokens: json.usage?.completion_tokens ?? 0,
          },
          finishReason: String(choice?.finish_reason ?? "stop"),
        };
      },

      /** POST /api/ai-slot/stream —— 逐段回（async generator）。 */
      async *stream(req: AiSlotRequest, signal?: AbortSignal): AsyncGenerator<AiSlotStreamEvent> {
        // 空陣列時**不送** `tools`（有些端點看到空陣列會回 400）。
        const toolsPayload = toolsOf(req);

        const res = await doFetch(`${baseUrl}/chat/completions`, {
          method: "POST",
          headers,
          body: JSON.stringify({
            ...bodyOf(req),
            model: req.model || defaultModel,
            messages: req.messages,
            temperature: req.temperature ?? ctx.config.temperature ?? 0.7,
            max_tokens: req.maxTokens ?? ctx.config.maxTokens ?? 4096,
            stream: true,
            stream_options: { include_usage: true },
            ...toolsPayload,
          }),
          signal,
        });

        if (!res.ok) {
          const text = await res.text().catch(() => "");
          throw new Error(`AI provider ${res.status}: ${text.slice(0, 300)}`);
        }
        if (!res.body) throw new Error("AI provider returned no body");

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        let usage: AiSlotUsage | null = null;
        let sawDone = false;
        let finishReason: string | null = null;

        /**
         * 串流裡的工具呼叫是**碎片**：`id`、`function.name` 只在第一塊出現，
         * `function.arguments` 是一段一段的 JSON 字串（可能被切成兩半）。
         * 所以依 `index` 累積，最後才組合成完整的一次呼叫。
         */
        const toolCalls = new Map<number, PendingToolCall>();

        const handleLine = (line: string): StreamChunk | null => {
          const trimmed = line.trim();
          if (!trimmed.startsWith("data:")) return null;
          const data = trimmed.slice(5).trim();
          if (!data || data === "[DONE]") return null;
          try {
            return JSON.parse(data) as StreamChunk;
          } catch {
            return null;
          }
        };

        const absorbToolDeltas = (delta: StreamDelta | undefined): void => {
          if (!Array.isArray(delta?.tool_calls)) return;
          for (const piece of delta.tool_calls) {
            const index = Number(piece.index ?? toolCalls.size);
            const current = toolCalls.get(index) ?? { id: "", name: "", arguments: "" };
            if (piece.id) current.id = piece.id;
            if (piece.function?.name) current.name += piece.function.name;
            if (typeof piece.function?.arguments === "string") {
              current.arguments += piece.function.arguments;
            }
            toolCalls.set(index, current);
          }
        };

        while (!sawDone) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() || "";
          for (const line of lines) {
            const json = handleLine(line);
            if (!json) continue;
            const choice = json.choices?.[0];
            const delta = choice?.delta?.content;
            if (typeof delta === "string" && delta.length > 0) {
              yield { type: "delta", text: delta };
            }
            absorbToolDeltas(choice?.delta);
            if (json.usage) {
              usage = {
                promptTokens: json.usage.prompt_tokens ?? 0,
                completionTokens: json.usage.completion_tokens ?? 0,
              };
            }
            if (choice?.finish_reason) {
              finishReason = choice.finish_reason;
              sawDone = true;
            }
          }
        }

        if (buffer) {
          const json = handleLine(buffer);
          const choice = json?.choices?.[0];
          const delta = choice?.delta?.content;
          if (typeof delta === "string" && delta.length > 0) yield { type: "delta", text: delta };
          absorbToolDeltas(choice?.delta);
        }

        // 工具呼叫要排在 `done` 之前：agent 得先拿到「要呼叫什麼」才能決定下一步。
        for (const [index, call] of [...toolCalls.entries()].sort((a, b) => a[0] - b[0])) {
          let args: unknown = {};
          if (call.arguments) {
            try {
              args = JSON.parse(call.arguments);
            } catch {
              // 模型吐了不完整的 JSON：原樣留著，讓平台端的 schema 驗證去報錯，
              // 比在這裡默默吞掉好除錯。
              args = { __raw: call.arguments };
            }
          }
          yield {
            type: "tool_call",
            id: call.id || `call-${index}`,
            name: call.name,
            args,
          };
        }

        if (!usage) {
          const promptApprox = req.messages.reduce((n, m) => n + Math.ceil(String(m.content).length / 4), 0);
          usage = { promptTokens: promptApprox, completionTokens: 0 };
        }
        yield { type: "done", usage, finishReason: finishReason || "stop" };
      },
    };
  },

  /**
   * 資料庫那兩包 → 這顆 cube 看到的形狀（`CubeModule.loadSetting`）。
   *
   * 三件事：合併、收斂、把看不懂的值記一行 log。設定頁的「目前設定」、`probe()`、
   * `options()` 與每一條執行請求都吃這一份，所以**畫面上顯示的端點就是實際會呼叫的
   * 那一個** —— 貼了 `.../v1/` 或 `Bearer ` 的人，存檔後會看到它被收乾淨。
   *
   * 沒實作這個方法的 cube 會拿到「兩包直接合併」，也就是沒有收斂的原始值；這顆
   * 之所以要實作，是因為它接的是「什麼都可能」的 OpenAI 相容端點。
   */
  loadSetting(stored: CubeStoredSettings, ctx: CubeSettingContext): CubeSettingValues {
    const flat: Record<string, unknown> = { ...stored.data, ...stored.secrets };
    const extra = readExtraBody(flat.extraBody);
    if (extra.problem) ctx.log(`額外請求參數${extra.problem}，已忽略`);
    return {
      ...flat,
      baseUrl: normalizeBaseUrl(flat.baseUrl),
      apiKey: normalizeApiKey(flat.apiKey),
      extraBody: extra.value,
    };
  },

  /**
   * 「表單上剛填的值」→ 要落庫的兩包（`CubeModule.saveSetting`）。
   *
   * 平台那層（`parseConfigValues()`）已經擋掉型別、必填、`format: uri` 這些 schema
   * 說得出來的事；這裡只做**schema 說不出來**的三件事：
   *
   * 1. **端點**貼成 `.../v1/chat/completions`（URI 合法，但我們會再接一次路徑 → 404）
   *    或帶了 `?query`／`#hash`（接上 `/chat/completions` 之後查詢字串會吃掉路徑）。
   * 2. **金鑰**中間有空白／換行（複製到兩行）、或整格貼成網址（貼錯欄位）。
   *    `Bearer ` 這類前綴不擋，前面 `normalizeApiKey()` 會收掉。
   * 3. **`extraBody`** 寫了平台自己帶的欄位（`temperature`、`model`⋯⋯）—— 執行時會被
   *    蓋掉、畫面上一點效果都沒有，這種沉默最難查。
   *
   * 回傳的 `data` 是**完整狀態**（不是差異）：平台整份寫進 `config_json`，少一個 key
   * 就等於把那個設定刪掉。`apiKey` 只放 `secrets`，不進 `data`。
   */
  saveSetting(values: CubeSettingValues, ctx: CubeSettingContext): CubeSaveResult {
    const errors: { key?: string; message: string }[] = [];

    const rawBaseUrl = typeof values.baseUrl === "string" ? values.baseUrl.trim() : "";
    const baseUrlProblem = baseUrlProblemOf(rawBaseUrl);
    if (baseUrlProblem) errors.push({ key: "baseUrl", message: baseUrlProblem });

    const rawApiKey = typeof values.apiKey === "string" ? values.apiKey.trim() : "";
    const apiKey = normalizeApiKey(rawApiKey);
    const apiKeyProblem = apiKeyProblemOf(apiKey);
    if (apiKeyProblem) {
      errors.push({ key: "apiKey", message: apiKeyProblem });
    } else if (/^https?:\/\//i.test(apiKey)) {
      errors.push({ key: "apiKey", message: "這一格是 API Key；網址請填在上面的「API 端點」" });
    }

    const extra = readExtraBody(values.extraBody);
    if (extra.problem) errors.push({ key: "extraBody", message: `「額外請求參數」${extra.problem}` });
    const reserved = RESERVED_BODY_KEYS.filter((key) => key in extra.value);
    if (reserved.length > 0) {
      errors.push({
        key: "extraBody",
        message: `「額外請求參數」不能有 ${reserved.join("、")}：這些欄位由這顆 Cube 依請求自己帶，寫在這裡不會生效`,
      });
    }

    // 一次列完所有問題（不是遇到第一個就回）：管理員改一輪就好。
    if (errors.length > 0) return { ok: false, errors };

    if (/\/chat\/completions\/?$/i.test(rawBaseUrl)) {
      ctx.log(`端點帶著 /chat/completions 一起貼進來，已收斂成 ${normalizeBaseUrl(rawBaseUrl)}`);
    }

    const data: Record<string, unknown> = {
      ...values,
      baseUrl: normalizeBaseUrl(rawBaseUrl),
      extraBody: extra.value,
    };
    delete data.apiKey;
    const secrets: Record<string, string> = {};
    if (apiKey) secrets.apiKey = apiKey;
    return { ok: true, data, secrets };
  },

  /**
   * 設定頁的「模型」下拉選單（`config.schema.json` 的 `x-options-source: "models"`）。
   *
   * 為什麼由 Cube 提供而不是平台：`GET /models` 是 OpenAI 的慣例，不是每個端點都有
   * （Ollama 是 `/api/tags`，有些代理直接回陣列）。平台不該認識這些形狀；換一顆
   * Cube 就換一份實作，平台一行都不用改。
   */
  async options(ctx: CubeContext, source: string) {
    if (source !== "models") throw new Error(`這個 Cube 沒有「${source}」這種選項來源`);
    const baseUrl = normalizeBaseUrl(ctx.config?.baseUrl);
    const apiKey = normalizeApiKey(ctx.secrets?.apiKey);
    // 先講清楚，不要讓 `fetch` 拋一句 `Header 'Authorization' has invalid value`。
    const optionsKeyProblem = apiKeyProblemOf(apiKey);
    if (optionsKeyProblem) throw new Error(optionsKeyProblem);
    const headers: Record<string, string> = { accept: "application/json" };
    if (apiKey) headers.authorization = `Bearer ${apiKey}`;
    const http = typeof ctx.fetch === "function" ? ctx.fetch : fetch;
    const res = await http(`${baseUrl}/models`, {
      headers,
      signal: AbortSignal.timeout(10000),
    });
    const text = await res.text().catch(() => "");
    if (!res.ok) {
      const hint =
        res.status === 401 || res.status === 403
          ? "（金鑰被拒絕）"
          : res.status === 404
            ? "（這個端點沒有 /models；API 端點通常要指到 .../v1 這一層）"
            : "";
      throw new Error(`讀取模型清單失敗：HTTP ${res.status}${hint} ${text.slice(0, 200).trim()}`.trim());
    }
    let body: ModelListBody | unknown[] | null = null;
    try {
      body = JSON.parse(text) as ModelListBody | unknown[] | null;
    } catch {
      throw new Error("端點回應的不是 JSON，無法解析模型清單");
    }
    // 三種看過的形狀：OpenAI `{data:[{id}]}`、Ollama `{models:[{name}]}`、直接回陣列。
    const list: unknown[] = Array.isArray(body)
      ? body
      : Array.isArray(body?.data)
        ? body.data
        : Array.isArray(body?.models)
          ? body.models
          : [];
    const ids = list
      .map((item: unknown) => {
        if (typeof item === "string") return item.trim();
        const row = item as ModelRow | null;
        return String(row?.id ?? row?.name ?? row?.model ?? "").trim();
      })
      .filter((id) => id.length > 0);
    const models = [...new Set(ids)].sort((a, b) => a.localeCompare(b)).slice(0, 500);
    if (models.length === 0) throw new Error("端點沒有回報任何模型");
    return models.map((id) => ({ value: id, label: id }));
  },

  /**
   * 設定頁的「偵測推理能力」（AI 測試的能力步驟）。
   *
   * 只探測、不寫任何東西：結果由平台在存檔時一起寫進 `config_json` 的
   * `_capabilities`。這樣「測試一個新模型」不會蓋掉舊設定的測試結果。
   */
  async capabilities(ctx: CubeContext) {
    return detectCapabilities(ctx);
  },

  /**
   * 設定頁的「測試設定」：用表單上的值真的打一次（`max_tokens: 1`），不存任何東西。
   *
   * 只檢查格式沒有用 —— `https://api.openai.com/v1` 這種字串十個有九個打對了，
   * 真正卡住人的是「金鑰過期」「模型名稱打錯」「代理要特別的 header」，那些只有
   * 真的送一次才知道。
   */
  async probe(ctx: CubeContext) {
    const config = ctx.config ?? {};
    const baseUrl = normalizeBaseUrl(config.baseUrl);
    const model = String(config.model || "").trim();
    const apiKey = normalizeApiKey(ctx.secrets?.apiKey);
    const probeKeyProblem = apiKeyProblemOf(apiKey);
    if (probeKeyProblem) return { ok: false, reason: probeKeyProblem };
    if (!model) return { ok: false, reason: "還沒有填模型名稱" };
    const extraBody = readExtraBody(config.extraBody).value;
    const http = typeof ctx.fetch === "function" ? ctx.fetch : fetch;
    const started = Date.now();
    try {
      const res = await http(`${baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
        },
        body: JSON.stringify({
          ...extraBody,
          model,
          messages: [{ role: "user", content: "ping" }],
          max_tokens: 1,
          stream: false,
        }),
        signal: AbortSignal.timeout(15000),
      });
      const elapsed = Date.now() - started;
      const text = await res.text().catch(() => "");
      if (!res.ok) {
        return { ok: false, reason: `端點回應 ${res.status}：${text.slice(0, 300).trim() || "（沒有內容）"}` };
      }
      let reply = "";
      try {
        reply = String(JSON.parse(text)?.choices?.[0]?.message?.content ?? "").trim();
      } catch {
        // 回的不是 JSON —— 對「連得上、認證過」這件事仍然算成功。
      }
      return {
        ok: true,
        message: `連線成功（${elapsed} ms）：${model} 可以正常回應`,
        details: [
          { label: "端點", value: baseUrl },
          { label: "模型", value: model },
          ...(reply ? [{ label: "回應", value: reply.slice(0, 40) }] : []),
          { label: "耗時", value: `${elapsed} ms` },
        ],
      };
    } catch (cause) {
      // `catch` 的 `cause` 是 `unknown`：窄化成「有 name／message 的東西」再用。
      const error = cause as { name?: string; message?: string } | null | undefined;
      const reason =
        error?.name === "TimeoutError" ? "請求逾時（15 秒）" : error?.message ?? String(cause);
      return { ok: false, reason: `連不到端點：${reason}` };
    }
  },
} satisfies CubeModule;
