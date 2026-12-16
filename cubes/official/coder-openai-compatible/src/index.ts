/**
 * Official OpenAI-compatible **coder** cube（程式碼插槽的後端）。
 *
 * 這顆 Cube 只做一件事：把「需求」變成一塊可以直接用的程式碼。它**不是**另一顆
 * AI 插槽 —— 沒有對話、沒有工具呼叫，也不繼承助手的系統提示詞。
 *
 * 唯一跟 AI 插槽重疊的是**思考等級**（v1.2.0）：寫程式的模型想不想、想多久，對
 * 「同一個需求寫出什麼」的影響一樣大（實測 Qwen3 系列關掉思考時，長函式會少一半
 * 例外處理）。所以設定頁也有 `defaultReasoning` 四級，四級要送什麼參數由「模型
 * 測試」量到的**思考對照表**（`_capabilities`）決定 —— 與 AI cube 同一套契約。
 *
 * ## 為什麼要另外一顆插槽，而不是叫 AI 插槽「順便寫程式」
 *
 * 實測下來的失敗不是「模型不會寫」，而是**任務混淆**：同一顆模型在對話裡被要求
 * 只輸出一個 `<svg>`，它會回「好的，這是你要的圖：」加三段說明，圖本身還可能把
 * 資料值直接當 y 座標填（畫出來上下顛倒）。換成「你只回程式碼、不准解釋」的固定
 * 提示詞與低溫採樣之後，同一顆模型的成功率明顯不同。
 *
 * 所以這是**任務邊界**，不是模型大小：`ai` 插槽負責對話與工具，`coder` 插槽負責
 * 產出程式碼。助手需要時再叫它（`apps/ai-cubes/src/tools/coder.ts`）。
 *
 * ## 插槽動作（不是插槽 API）
 *
 * `coder` 沒有路由層契約（`SLOT_APIS` 沒有它），它走的是**插槽動作**：
 * `loadSlotCube()` 載入後呼叫 `run(action, payload)`（同排程／稽核那條路）。
 *
 *   run("generate", { task?, prompt, constraints?, maxTokens?, temperature?, models? })
 *     → { text, model, usage: { promptTokens, completionTokens }, finishReason, attempts }
 *
 * **失敗會換模型重試**（v1.1.0）：設定頁的 `fallbackModels` 是一條「依序換用」的
 * 模型鏈，逾時／429／5xx／空內容／被長度上限截斷都算失敗；金鑰與權限（401／403）
 * 不算 —— 換模型救不回憑證問題，只是讓使用者多等一輪。回傳的 `attempts` 記下
 * 試過哪些模型，`ask_coder` 用它決定要不要告訴使用者「剛才換過模型」。
 *
 * 不支援的 action 一律 throw —— 安靜地回一個空字串會讓呼叫端以為「模型說沒問題」。
 *
 * Runs inside a Bun Worker（`loadSlotCube` 直接載入模組，`ctx.fetch` 不一定有）。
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

/** `cube.json` 的 `defaultConfig` 也有；這裡是 cube 自己的保底。 */
const DEFAULT_BASE_URL = "https://api.openai.com/v1";
const DEFAULT_MODEL = "qwen3-coder";
const DEFAULT_MAX_TOKENS = 8192;

/**
 * 備援模型**沒有**條數上限（v1.2.1）。
 *
 * 以前寫死 4：理由是「排太長，全部失敗時要等很久」。但那是把管理員的選擇當成
 * 設定錯誤 —— 170 秒的整輪預算本來就依剩下的模型數均分，時間用完就不再送
 * （見 `MIN_ATTEMPT_MS`），排 12 個的實際行為只是「每個少分到一點時間」，
 * 不是「等 12 段逾時」。真正該讓它自己決定的是排鏈的人。
 */

/**
 * 一輪 `generate`（含換模型重試）的總時限。
 *
 * 工具的硬上限是 180 秒（`apps/ai-cubes/src/tools/coder.ts`），留 10 秒給收尾與
 * 寫 log。**這個預算比「單次 150 秒」更外面一層**：三個模型不是各給 150 秒
 * （加起來會爆掉工具上限），而是把 170 秒依剩下的模型數均分。
 */
const TOTAL_BUDGET_MS = 170_000;

/**
 * 一個模型至少要拿到這麼久才值得開始。
 *
 * 剩不到 10 秒還送出去，只會得到一個必定逾時的請求，卻讓使用者多等一輪。
 */
const MIN_ATTEMPT_MS = 10_000;

/** 單次請求的時限上限（與 v1.0.0 的行為一致）。 */
const MAX_ATTEMPT_MS = 150_000;

/** `max_tokens` 的天花板（`config.schema.json` 的 `maximum` 也是這個值）。 */
const MAX_TOKENS_CEILING = 32_768;

/**
 * 哪些 HTTP 狀態碼「換模型也不會有救」。
 *
 * 401／403 是**憑證**問題：金鑰錯了、額度被停、權限不夠 —— 端點認的是那把
 * 金鑰，不是模型。換一個模型名稱只會再被拒一次，還白白燒掉一段等待。
 *
 * 其餘（400 模型不認得、404 端點或模型不存在、408、409、422、429 限流、
 * 5xx 端點壞掉）都可能是**這一個模型的問題**：另一個模型名稱在端點上可能是
 * 認得的、限流是 per-model 的、供應商 5xx 常常只影響一種模型。所以值得換。
 */
const FATAL_HTTP_STATUSES = new Set([401, 403]);

/**
 * 固定系統提示詞。
 *
 * 這三句都是踩過的坑，不是客套話：
 *
 * 1. **只輸出程式碼**：多一句「這是你要的圖」就會讓下游的解析（或貼上的使用者）
 *    多處理一段不是程式碼的東西。
 * 2. **不要用 ``` 圍籬**：模型很愛包，包了之後 `text` 直接貼進檔案就是語法錯誤。
 *    下面還有 `stripFences()` 兜底，但先要求一次能少一次來回。
 * 3. **不要省略**：長程式碼被「以下省略」截斷，比畫錯更難查。
 */
const SYSTEM_PROMPT = [
  "你是專門的程式碼產生器。",
  "只輸出使用者要的程式碼本身：不要說明、不要道歉、不要開場白、不要用 ``` 圍籬包起來。",
  "輸出的內容必須完整、可以直接使用：不要寫「以下省略」或留下 TODO。",
  "使用者指定了輸出格式（例如只輸出一個 <svg> 標籤）時，就只輸出那個東西，不要加上多餘的文字。",
].join("\n");

/**
 * 端點收斂：去空白 → 去結尾斜線 → 去掉誤貼的 `/chat/completions` → 空的補預設。
 *
 * 與 `official.ai.openai-compatible` 同一條規則（貼錯的方式一模一樣），但兩顆
 * Cube 各自帶一份：cube 是獨立的散布物，不能互相 import。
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

/** 金鑰收斂：去空白與換行，去掉從標頭複製來的 `Authorization:`／`Bearer ` 前綴。 */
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
 * `fetch` 只收 Latin-1 的標頭值；金鑰裡有一個全形字或注音，請求會在送出去之前
 * 就被丟掉，拋的是 `Header 'Authorization' has invalid value`。先講清楚。
 */
function apiKeyProblemOf(raw: string): string | null {
  if (!raw) return null;
  if (/\s/.test(raw)) return "API Key 中間有空白或換行：可能是複製到兩行，或貼到了別的內容";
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

/** 存檔時對端點的判斷：`format: uri` 驗得過、接上 `/chat/completions` 卻一定失敗的值。 */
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
  if (!/^https?:$/.test(url.protocol)) return "端點只支援 http 或 https";
  return null;
}

/**
 * 平台給的四級思考意圖（`defaultReasoning`）。
 *
 * 平台只認識這四個字；實際要送 `reasoning_effort`、`chat_template_kwargs`，還是
 * 什麼都不送，由這顆 Cube 依「模型測試」量到的**思考對照表**決定 —— 平台不該認識
 * 任何一家端點的開關（平台規劃書 §4 的同一條理由）。
 */
export type CoderReasoningLevel = "none" | "low" | "medium" | "high";

const REASONING_LEVELS: readonly CoderReasoningLevel[] = ["none", "low", "medium", "high"];

/** 四級的中文（只用在 log 與錯誤訊息：使用者看到的字要與設定頁一致）。 */
const REASONING_LEVEL_LABELS: Record<CoderReasoningLevel, string> = {
  none: "關",
  low: "低",
  medium: "中",
  high: "高",
};

/** 「關掉思考」是哪一派參數（端點沒有統一開關，見 {@link reasoningPatch}）。 */
type DisableVia = "chat_template_kwargs" | "reasoning_effort";

/**
 * 沒有 `disableVia` 的 profile（2.4.2 之前量到的）沿用舊行為：只送
 * `chat_template_kwargs.enable_thinking=false`。重新跑一次「基本測試」就會補上
 * 真正有效的那一派。
 */
const DEFAULT_DISABLE_VIA: readonly DisableVia[] = ["chat_template_kwargs"];

/** 思考對照表：四級 → 要原樣送出的 `reasoning_effort` 值（`null`＝這一級不送）。 */
type ReasoningMap = Record<CoderReasoningLevel, string | null>;

/**
 * 「基本測試」量到的思考能力（`cube_installations.config_json` 的 `_capabilities`）。
 *
 * 形狀與 `official.ai.openai-compatible` 完全相同：平台把同一份結果存給**每一個**
 * schema 有 `defaultReasoning` 的插槽設定，怎麼翻成端點參數是各顆 Cube 自己的事。
 * 這裡只讀需要的欄位、自己再驗一次形狀 —— cube 是獨立散布物，不能 import 另一顆
 * cube 的型別（`import type` 也會被 Bun 擦掉，但兩顆 cube 本來就不互相依賴）。
 */
interface CoderReasoningProfile {
  reasoning: boolean;
  enable: boolean;
  disable: boolean;
  disableVia?: DisableVia[];
  mapping?: ReasoningMap;
  efforts?: CoderReasoningLevel[];
}

/** 這次要送出的中性模式：一個 `reasoning_effort` 值／`on`／`off`／`null`（不送）。 */
type ReasoningMode = { effort: string } | "on" | "off" | null;

/** 把設定或表單上的值收斂成四級（舊平台的 `auto`／`off` 也收）。 */
function levelOf(raw: unknown): CoderReasoningLevel {
  if (raw === "none" || raw === "low" || raw === "medium" || raw === "high") return raw;
  if (raw === "off") return "none";
  return "medium";
}

/**
 * 值的穩定字串（物件 key 排序後再比）。
 *
 * 用途只有一個：判斷「這份對照表是不是在**同一組額外請求參數**下量到的」。
 * `{}` 與「沒有這一欄」在畫面上是同一件事，不能因為這樣就把一份有效的結果丟掉。
 */
function stableJson(value: unknown): string {
  if (value === undefined || value === null) return "{}";
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (typeof value === "object") {
    const row = value as Record<string, unknown>;
    return `{${Object.keys(row)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableJson(row[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/** 讀出四級對照表；形狀不對就當沒有（2.4.4 之前的 profile 沒有這一欄是正常的）。 */
function readReasoningMap(raw: unknown): ReasoningMap | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const row = raw as Record<string, unknown>;
  const result = {} as ReasoningMap;
  for (const level of REASONING_LEVELS) {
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

/**
 * 讀出並驗證 `_capabilities`；`forConfig` 跟目前設定不同就當作沒有。
 *
 * 這才是「換了模型／端點，舊的測試結果不會被套到新模型上」的那一步：設定頁只是
 * 把測試當下的端點、模型與額外參數記在 `forConfig` 裡，真假由執行時自己判。
 *
 * 這顆 Cube **沒有**「額外請求參數」那一格（程式碼插槽的參數由固定欄位決定），
 * 所以帶著別組額外參數量到的對照表不算數 —— 送出去的請求與量測時不同，那份結論
 * 就不能拿來推論。這一條與 AI cube 同一個規矩。
 */
function readReasoningProfile(
  raw: unknown,
  current: { baseUrl: string; model: string },
): CoderReasoningProfile | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const row = raw as Record<string, unknown>;
  const forConfig = row.forConfig;
  if (!forConfig || typeof forConfig !== "object" || Array.isArray(forConfig)) return null;
  const saved = forConfig as Record<string, unknown>;
  if (normalizeBaseUrl(saved.baseUrl) !== current.baseUrl) return null;
  if (String(saved.model ?? "").trim() !== current.model) return null;
  if (saved.extraBody !== undefined && stableJson(saved.extraBody) !== "{}") return null;
  if (
    typeof row.reasoning !== "boolean" ||
    typeof row.enable !== "boolean" ||
    typeof row.disable !== "boolean"
  ) {
    return null;
  }
  const efforts = Array.isArray(row.efforts)
    ? row.efforts.filter(
        (item): item is CoderReasoningLevel =>
          item === "low" || item === "medium" || item === "high",
      )
    : [];
  const disableVia = Array.isArray(row.disableVia)
    ? row.disableVia.filter(
        (item): item is DisableVia =>
          item === "chat_template_kwargs" || item === "reasoning_effort",
      )
    : undefined;
  return {
    reasoning: row.reasoning,
    enable: row.enable,
    disable: row.disable,
    disableVia,
    mapping: readReasoningMap(row.mapping),
    efforts,
  };
}

const EFFORT_ORDER: readonly CoderReasoningLevel[] = ["low", "medium", "high"];

/** 端點只支援其中幾級時，挑最接近的那一級（`none` 由呼叫端處理）。 */
function nearestEffort(
  level: CoderReasoningLevel,
  efforts: CoderReasoningLevel[],
): string | null {
  if (efforts.length === 0) return null;
  const wanted = EFFORT_ORDER.indexOf(level);
  return efforts.reduce((best, item) =>
    Math.abs(EFFORT_ORDER.indexOf(item) - wanted) < Math.abs(EFFORT_ORDER.indexOf(best) - wanted)
      ? item
      : best,
  );
}

/**
 * 要的等級 × 模型能力 → 實際要送的中性模式。
 *
 * - 非推理模型（或沒量到）：一律不送 —— 模型本來就不會想，送了只會被嚴格端點退貨。
 * - 有對照表：照它送（這是「基本測試」量出來的「這個模型吃哪個字」：Qwen4 的中＝
 *   `high`、高＝`xhigh`；沒有對照表就無從得知這種對應）。
 * - 只有四級 `efforts`：挑最接近的一級；`none` 就靠「關得掉嗎」。
 */
function resolveReasoningMode(
  level: CoderReasoningLevel,
  profile: CoderReasoningProfile | null,
): ReasoningMode {
  if (!profile || !profile.reasoning) return null;
  if (profile.mapping) {
    const mapped = profile.mapping[level];
    if (mapped === null) return null;
    if (mapped === "off") return "off";
    if (mapped === "on") return "on";
    return { effort: mapped };
  }
  if (level === "none") {
    if (profile.disable) return "off";
    const nearest = nearestEffort("low", profile.efforts ?? []);
    return nearest ? { effort: nearest } : null;
  }
  if ((profile.efforts ?? []).length > 0) {
    const nearest = nearestEffort(level, profile.efforts ?? []);
    return nearest ? { effort: nearest } : null;
  }
  if (level === "low") return profile.disable ? "off" : null;
  return profile.enable ? "on" : null;
}

/**
 * 中性模式 → 要併進請求內容的欄位（空物件＝這次不送任何推理相關欄位）。
 *
 * `off` 有兩派寫法，而端點沒有統一開關：Ollama 只認 `reasoning_effort:"none"`
 * （`chat_template_kwargs` 被忽略），llama.cpp／vLLM／SGLang／Lemonade 認
 * `chat_template_kwargs.enable_thinking=false`。偵測時兩種都試過，這裡只送真的
 * 有效的那些；兩種都有效就兩個一起送（與 AI cube 的 `bodyWithReasoning` 同一條）。
 */
function reasoningPatch(mode: ReasoningMode, disableVia?: DisableVia[]): Record<string, unknown> {
  if (!mode) return {};
  if (typeof mode === "object") return { reasoning_effort: mode.effort };
  if (mode === "on") return { chat_template_kwargs: { enable_thinking: true } };
  let patch: Record<string, unknown> = {};
  for (const via of disableVia && disableVia.length > 0 ? disableVia : DEFAULT_DISABLE_VIA) {
    if (via === "reasoning_effort") {
      patch = { ...patch, reasoning_effort: "none" };
      continue;
    }
    const kwargs = patch.chat_template_kwargs;
    patch = {
      ...patch,
      chat_template_kwargs: {
        ...(kwargs && typeof kwargs === "object" && !Array.isArray(kwargs)
          ? (kwargs as Record<string, unknown>)
          : {}),
        enable_thinking: false,
      },
    };
  }
  return patch;
}

/** 一次 `generate` 的要求（呼叫端＝`ask_coder` 工具）。 */
export interface CoderGeneratePayload {
  /** 簡短標籤（例：「折線圖」）；只用來組成提示詞的第一行，省略也可以。 */
  task?: string;
  /** 需求本體：要寫什麼、條件是什麼。 */
  prompt?: string;
  /** 額外限制（例：「只輸出 <svg>」「不要用外部字型」），一行一條。 */
  constraints?: string[];
  maxTokens?: number;
  temperature?: number;
  /**
   * 這次要用的模型鏈（第一個先試，失敗依序換下一個）。
   *
   * 省略＝用設定頁的「主模型」＋「備援模型」。呼叫端指定時**完全取代**設定，
   * 給「這次要用便宜模型跑」這類需求留一個出口；目前 `ask_coder` 不帶它。
   */
  models?: string[];
}

/** 某一個模型試過之後的結果（成功與失敗都記）。 */
export interface CoderAttempt {
  model: string;
  ok: boolean;
  /** 失敗的原因；成功時沒有。 */
  reason?: string;
}

/** 一次 `generate` 的結果。`text` 已經去掉 markdown 圍籬。 */
export interface CoderGenerateResult {
  text: string;
  model: string;
  usage: { promptTokens: number; completionTokens: number };
  finishReason: string;
  /**
   * 這一輪試過哪些模型（**最後一個一定是成功的**）。
   *
   * 只有一筆＝主模型一次就過；多筆＝前面那些失敗了，`model` 是最後接手的
   * 那一個。`ask_coder` 用它決定要不要在結果後面補一句「換過模型」——
   * 不補的話，使用者只會看到一張圖，不知道剛才其實失敗過兩次。
   */
  attempts: CoderAttempt[];
}

/**
 * 把模型很愛加的 markdown 圍籬剝掉。
 *
 * ```ts / ```svg / ``` 這三種都收；只有**整段被同一個圍籬包住**時才剝，中間那些
 * 正常的圍籬不動（有些題目本來就要輸出 markdown）。
 */
function stripFences(text: string): string {
  const trimmed = text.trim();
  const match = /^```[A-Za-z0-9+#._-]*\n([\s\S]*?)\n?```$/.exec(trimmed);
  if (!match) return trimmed;
  return match[1].trim();
}

/** 把 payload 收斂成提示詞；缺 `prompt` 就是呼叫端寫錯，直接說清楚。 */
function composeUserPrompt(payload: CoderGeneratePayload): string | null {
  const prompt = typeof payload.prompt === "string" ? payload.prompt.trim() : "";
  if (!prompt) return null;
  const task = typeof payload.task === "string" ? payload.task.trim() : "";
  const constraints = Array.isArray(payload.constraints)
    ? payload.constraints.map((line) => String(line).trim()).filter((line) => line.length > 0)
    : [];
  const lines: string[] = [];
  if (task) lines.push(`任務：${task}`);
  lines.push(prompt);
  if (constraints.length > 0) {
    lines.push("", "限制：");
    for (const line of constraints) lines.push(`- ${line}`);
  }
  return lines.join("\n");
}

interface ChatCompletionResponse {
  model?: string;
  choices?: {
    message?: { content?: string | null };
    finish_reason?: string | null;
  }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

/**
 * 把設定或呼叫端給的「模型清單」收斂成字串陣列。
 *
 * 三種寫法都收，因為設定頁的 JSON 編輯器只驗「是陣列」，管理員實際可能寫成
 * ①`["qwen3-coder", "deepseek-v3"]`（最直覺）
 * ②`[{"model": "qwen3-coder"}, …]`（從別的設定抄過來，多包一層）
 * ③`"qwen3-coder"`（忘了用陣列的單一字串）
 * —— 三種都是「想填模型名稱」，差別只是括號與鍵名。這裡收成統一形狀，
 * 後面才不必判斷「這筆是不是物件」。
 */
function normalizeModelList(raw: unknown): string[] {
  if (typeof raw === "string") {
    const single = raw.trim();
    return single ? [single] : [];
  }
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    let id = "";
    if (typeof item === "string") {
      id = item.trim();
    } else if (item && typeof item === "object") {
      const row = item as { model?: unknown; id?: unknown; name?: unknown };
      id = String(row.model ?? row.id ?? row.name ?? "").trim();
    }
    if (id) out.push(id);
  }
  return out;
}

/**
 * 備援鏈上的一項：**換去哪一顆、想它多少**（v1.2.2）。
 *
 * `reasoning` 是 `null` 時＝沿用主模型那一格（`defaultReasoning`）：舊設定
 * `["deepseek-v3"]` 讀出來就是這個形狀，行為與 v1.2.1 完全相同。反過來說，
 * 「同一顆模型、換一個思考等級再試一次」也寫得出來
 * （`[{model:"Qwen4-…", reasoning:"medium"}]`）—— 那是這條鏈以前表達不了的事。
 */
export interface CoderChainEntry {
  model: string;
  reasoning: CoderReasoningLevel | null;
}

/** 四級才算「這一項指定了等級」；其餘（沒寫、拼錯、null）一律當成沿用主模型。 */
function reasoningLevelOf(raw: unknown): CoderReasoningLevel | null {
  return raw === "none" || raw === "low" || raw === "medium" || raw === "high" ? raw : null;
}

/**
 * 把設定裡的備援鏈（字串或 `{model, reasoning}` 混用）收成一串
 * {@link CoderChainEntry}。
 *
 * 形狀寬鬆是刻意的：設定頁的 JSON 編輯器只驗「是陣列」，而管理員可能寫成
 * ①`["qwen3-coder"]` ②`[{"model":"qwen3-coder"}]` ③`[{"model":"qwen3-coder","reasoning":"low"}]`
 * —— 都是「想換去哪一顆」，差別只在有沒有指定思考等級。
 */
function normalizeModelChain(raw: unknown): CoderChainEntry[] {
  const items = Array.isArray(raw) ? raw : typeof raw === "string" && raw.trim() ? [raw] : [];
  const out: CoderChainEntry[] = [];
  for (const item of items) {
    if (typeof item === "string") {
      const model = item.trim();
      if (model) out.push({ model, reasoning: null });
      continue;
    }
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const row = item as { model?: unknown; id?: unknown; name?: unknown; reasoning?: unknown };
    const model = String(row.model ?? row.id ?? row.name ?? "").trim();
    if (!model) continue;
    out.push({ model, reasoning: reasoningLevelOf(row.reasoning) });
  }
  return out;
}

/**
 * {@link normalizeModelChain} 的反向：要寫回設定的那一份。
 *
 * 沒指定等級的寫回純字串（`"deepseek-v3"`）—— 舊設定升級後不該突然變成
 * 一堆 `{"model":…,"reasoning":null}`，那是讓人以為設定被改過的雜訊。
 */
function chainToSetting(chain: CoderChainEntry[]): (string | CoderChainEntry)[] {
  return chain.map((entry) =>
    entry.reasoning === null ? entry.model : { model: entry.model, reasoning: entry.reasoning },
  );
}

/**
 * 字串形式的 JSON 陣列（有些呼叫端把 `x-widget` 的值當字串送進來）。
 *
 * 解析失敗或結果不是陣列就回 `null` —— 呼叫端據此報「這一格要填陣列」，
 * 而不是把一段壞掉的文字當成一個模型名稱去呼叫端點。
 */
function safeJsonArray(raw: string): unknown[] | null {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * 這次要依序試哪些模型（每一項帶著自己的思考等級）。
 *
 * 呼叫端指定 `models` 時就以它為準（不再混入設定，否則「這次只想用便宜模型」
 * 會被設定裡的備援偷偷推翻）；沒指定就用主模型 → 備援模型。
 *
 * 去重是必要的：管理員把主模型也寫進備援清單是很容易發生的事，不去重等於
 * 「失敗之後再撞一次同一個模型」，白等一輪。**但「同一顆模型、不同等級」不是
 * 重複**（v1.2.2）：關掉思考失敗、想一下再試一次是這條鏈存在的理由之一，
 * 所以去重的鍵是「模型＋等級」，不是只有名字。
 */
function resolveModelChain(
  requested: unknown,
  primary: string,
  fallbacks: unknown,
): CoderChainEntry[] {
  const explicit = normalizeModelList(requested);
  const primaryEntry: CoderChainEntry = { model: primary, reasoning: null };
  const raw: CoderChainEntry[] =
    explicit.length > 0
      ? explicit.map((model) => ({ model, reasoning: null }))
      : [primaryEntry, ...normalizeModelChain(fallbacks)];
  const seen = new Set<string>();
  const chain: CoderChainEntry[] = [];
  for (const entry of raw) {
    const key = `${entry.model}\u0000${entry.reasoning ?? ""}`;
    if (!entry.model || seen.has(key)) continue;
    seen.add(key);
    chain.push(entry);
  }
  return chain.length > 0 ? chain : [primaryEntry];
}

/**
 * 一次請求的失敗：要不要換模型、以及要不要把原因回饋到下一個模型的提示詞。
 *
 * `feedback` 只給「模型自己改得動」的失敗用。端點 500 或網路斷掉不是模型的
 * 錯，把它寫進提示詞只是多燒 token；「上次被截斷」與「上次回空內容」則是真的
 * 可以靠一句話改善的。
 */
interface AttemptFailure {
  kind: "fatal" | "retryable";
  reason: string;
  feedback?: string;
  /** 是不是被回覆長度上限截斷（決定下一個模型要不要放大 `max_tokens`）。 */
  truncated?: boolean;
}

interface ModelRow {
  id?: string;
  name?: string;
  model?: string;
}

interface ModelListBody {
  data?: unknown[];
  models?: unknown[];
}

export default {
  async create(ctx: CubeContext) {
    const baseUrl = normalizeBaseUrl(ctx.config.baseUrl);
    const defaultModel = String(ctx.config.model || DEFAULT_MODEL).trim() || DEFAULT_MODEL;
    const apiKey = normalizeApiKey(ctx.secrets.apiKey);
    // `ctx.fetch` 是 optional（設定頁的 probe 沒有它）；沒給就退回全局 fetch。
    const http = ctx.fetch ?? fetch;

    /**
     * 這次要送出的推理參數：思考等級 × 那一顆模型量到的思考對照表。
     *
     * 等級來自兩層（v1.2.2）：備援鏈的這一項自己指定了就用它，否則用設定頁的
     * `defaultReasoning`。對照表則是**那一顆模型**的（`_capabilitiesByModel`，
     * 平台在存檔時一併放進來）—— 「Qwen4 的中要送 `high`」不是 Ornith 的對照表，
     * 拿主模型的表去翻譯備援模型的等級是猜的。
     *
     * 那一顆**從來沒量過**對照表時（v1.2.1 以前的行為）：等級沒另外指定的話，
     * 沿用主模型那一組參數 —— 這些是端點層的開關，「備援也一起關思考」是使用者
     * 在設定頁表達過的意思，悄悄不送反而更糟。等級是這一項自己指定、而那一顆又
     * 沒量過表時就只能什麼都不送：拿 A 的表去翻 B 的等級是編的。
     *
     * 嚴格端點真的不認得這些字時會回 400，那正是要看見的錯（換模型重試會把真相
     * 帶上來），不該在這裡先猜。
     */
    const defaultLevel = levelOf(ctx.config.defaultReasoning);
    const byModelRaw = ctx.config._capabilitiesByModel;
    const byModel =
      byModelRaw && typeof byModelRaw === "object" && !Array.isArray(byModelRaw)
        ? (byModelRaw as Record<string, unknown>)
        : null;
    const patchCache = new Map<string, Record<string, unknown>>();
    /** 主模型在預設等級下的那一組（「沒量過表的備援」沿用它）。 */
    let primaryPatch: Record<string, unknown> | null = null;
    /** 這一項要用哪一組推理參數（同一組算一次就夠，一輪最多算鏈長那麼多次）。 */
    const reasoningFor = (entry: CoderChainEntry): Record<string, unknown> => {
      const level = entry.reasoning ?? defaultLevel;
      const cacheKey = `${entry.model}\u0000${level}`;
      const cached = patchCache.get(cacheKey);
      if (cached) return cached;
      const rawProfile =
        entry.model === defaultModel ? ctx.config._capabilities : byModel?.[entry.model];
      const profile = readReasoningProfile(rawProfile, { baseUrl, model: entry.model });
      const patch = profile
        ? reasoningPatch(resolveReasoningMode(level, profile), profile.disableVia)
        : entry.reasoning === null && entry.model !== defaultModel && primaryPatch
          ? primaryPatch
          : {};
      patchCache.set(cacheKey, patch);
      return patch;
    };
    primaryPatch = reasoningFor({ model: defaultModel, reasoning: null });
    /** 打一次端點。成功回結果，失敗回「要不要換模型」與原因。 */
    const callOnce = async (
      model: string,
      options: {
        maxTokens: number;
        temperature: number;
        userPrompt: string;
        timeoutMs: number;
        reasoning: Record<string, unknown>;
      },
    ): Promise<{ ok: true; result: CoderGenerateResult } | ({ ok: false } & AttemptFailure)> => {
      let res: Response;
      try {
        res = await http(`${baseUrl}/chat/completions`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
          body: JSON.stringify({
            model,
            messages: [
              { role: "system", content: SYSTEM_PROMPT },
              { role: "user", content: options.userPrompt },
            ],
            temperature: options.temperature,
            max_tokens: options.maxTokens,
            stream: false,
            ...options.reasoning,
          }),
          signal: AbortSignal.timeout(options.timeoutMs),
        });
      } catch (cause) {
        const error = cause as { name?: string; message?: string } | null | undefined;
        const timedOut = error?.name === "TimeoutError" || error?.name === "AbortError";
        return {
          ok: false,
          kind: "retryable",
          reason: timedOut
            ? `請求逾時（${Math.round(options.timeoutMs / 1000)} 秒）`
            : `連不到端點：${error?.message ?? String(cause)}`,
        };
      }

      if (!res.ok) {
        const text = await res.text().catch(() => "");
        const detail = text.slice(0, 300).trim() || "（沒有內容）";
        return {
          ok: false,
          kind: FATAL_HTTP_STATUSES.has(res.status) ? "fatal" : "retryable",
          reason: `程式碼端點回應 ${res.status}：${detail}`,
        };
      }

      let json: ChatCompletionResponse;
      try {
        json = (await res.json()) as ChatCompletionResponse;
      } catch {
        return { ok: false, kind: "retryable", reason: "端點回應的不是 JSON（可能是代理的錯誤頁）" };
      }

      const choice = json.choices?.[0];
      const raw = typeof choice?.message?.content === "string" ? choice.message.content : "";
      const text = stripFences(raw);
      const finishReason = String(choice?.finish_reason ?? "stop");

      // 被 `max_tokens` 截斷的程式碼「看起來有內容」，但少了尾巴就是不能執行。
      // 以前的版本把它當成功回出去，使用者拿到的是一份半成品。
      if (finishReason === "length") {
        return {
          ok: false,
          kind: "retryable",
          reason: `輸出被回覆長度上限截斷（${text.length} 字，finish_reason=length）`,
          truncated: true,
          feedback: "上一次的輸出被回覆長度上限截斷了。請完整輸出但更精簡：省略註解與空白行，不要寫「以下省略」。",
        };
      }

      if (!text) {
        return {
          ok: false,
          kind: "retryable",
          reason: "程式碼端點回了空內容（模型可能被內容政策擋掉）",
          feedback: "上一次回了空內容。請直接輸出程式碼本身，不要只回一句話或空白。",
        };
      }

      return {
        ok: true,
        result: {
          text,
          model: String(json.model ?? model),
          usage: {
            promptTokens: json.usage?.prompt_tokens ?? 0,
            completionTokens: json.usage?.completion_tokens ?? 0,
          },
          finishReason,
          attempts: [],
        },
      };
    };

    /**
     * `run("generate", payload)` —— 插槽動作的唯一入口。
     *
     * ## 為什麼要換模型重試
     *
     * 同一個端點上不同模型的失敗方式不一樣：快的模型容易「回空內容」或把長
     * SVG 截斷，慢的模型容易逾時，有的模型在 429 之後另一個卻還能用。與其在
     * 使用者面前顯示一顆紅字，不如**依序換下一個模型再試一次**——這也是設定頁
     * `fallbackModels` 存在的理由（建議排「快 → 中等 → 高思考」）。
     *
     * ## 什麼時候**不**換
     *
     * 金鑰與權限（401／403）換模型沒有用（見 `FATAL_HTTP_STATUSES`），直接
     * 把原因丟上去，讓管理員去改設定。全部模型都失敗時丟一個「每個模型各失敗
     * 在哪」的錯誤，而不是只回最後一次的原因 —— 使用者才知道要修哪一個。
     *
     * 這裡刻意**不吞錯**：呼叫端（`ask_coder` 工具）要把原因原封不動講給模型
     * 與使用者聽，包一層「產生失敗」只會讓問題更難查。
     */
    const generate = async (payload: CoderGeneratePayload): Promise<CoderGenerateResult> => {
      if (!apiKey) throw new Error("這顆程式碼 Cube 還沒有 API Key：請到「綁定與版本 → 設定」填上");
      const keyProblem = apiKeyProblemOf(apiKey);
      if (keyProblem) throw new Error(keyProblem);

      const userPrompt = composeUserPrompt(payload);
      if (!userPrompt) throw new Error("generate 需要 prompt（要寫什麼、條件是什麼），收到的是空的");

      let maxTokens =
        typeof payload.maxTokens === "number" && payload.maxTokens > 0
          ? Math.floor(payload.maxTokens)
          : Number(ctx.config.maxTokens) > 0
            ? Math.floor(Number(ctx.config.maxTokens))
            : DEFAULT_MAX_TOKENS;
      const temperature =
        typeof payload.temperature === "number"
          ? payload.temperature
          : Number.isFinite(Number(ctx.config.temperature))
            ? Number(ctx.config.temperature)
            : 0.2;

      const chain = resolveModelChain(payload.models, defaultModel, ctx.config.fallbackModels);
      const startedAt = Date.now();
      const attempts: CoderAttempt[] = [];
      /** 上一次失敗留給下一個模型的叮嚀（只有模型自己改得動的失敗才有）。 */
      let feedback = "";

      for (let index = 0; index < chain.length; index += 1) {
        const entry = chain[index]!;
        const model = entry.model;
        const level = entry.reasoning ?? defaultLevel;
        const levelText = REASONING_LEVEL_LABELS[level] ?? level;
        const attemptsLeft = chain.length - index;
        const remaining = TOTAL_BUDGET_MS - (Date.now() - startedAt);
        // 時間用完就別再送：必定逾時的請求只會讓使用者多等一輪。
        if (remaining < MIN_ATTEMPT_MS) break;
        const timeoutMs = Math.min(
          MAX_ATTEMPT_MS,
          Math.max(MIN_ATTEMPT_MS, Math.floor(remaining / attemptsLeft)),
        );

        const prompt = feedback ? `${userPrompt}\n\n${feedback}` : userPrompt;
        const outcome = await callOnce(model, {
          maxTokens,
          temperature,
          userPrompt: prompt,
          timeoutMs,
          reasoning: reasoningFor(entry),
        });

        if (outcome.ok) {
          attempts.push({ model, ok: true });
          ctx.log(
            `generate 完成：${model}（思考 ${levelText}）${attempts.length > 1 ? `（第 ${attempts.length} 個模型才成功）` : ""}、` +
              `${outcome.result.usage.promptTokens}+${outcome.result.usage.completionTokens} tokens、` +
              `${outcome.result.text.length} 字（${outcome.result.finishReason}）`,
          );
          return { ...outcome.result, attempts };
        }

        attempts.push({ model, ok: false, reason: outcome.reason });

        if (outcome.kind === "fatal") {
          const rest = chain.slice(index + 1).map((item) => item.model);
          throw new Error(
            `${outcome.reason}${rest.length > 0
              ? `（這是金鑰或權限的問題，換模型也不會好，所以沒有再試 ${rest.join("、")}）`
              : ""}`,
          );
        }

        if (outcome.truncated) {
          // 換一個模型往往還是同一個 `max_tokens`；不放大就只是再截一次。
          maxTokens = Math.min(MAX_TOKENS_CEILING, Math.round(maxTokens * 1.5));
        }
        feedback = outcome.feedback ?? "";

        const next = chain[index + 1];
        ctx.log(
          `generate：${model}（思考 ${levelText}）失敗（${outcome.reason}）` +
            (next ? `，改用 ${next.model}` : attemptsLeft === 1 ? "，沒有下一個模型了" : "，時間預算用完"),
        );
      }

      const detail = attempts.map((attempt) => `- ${attempt.model}：${attempt.reason ?? "失敗"}`).join("\n");
      throw new Error(
        `程式碼插槽試過的 ${attempts.length} 個模型都失敗了：\n${detail}`,
      );
    };

    return {
      async run(action: string, payload?: unknown): Promise<CoderGenerateResult> {
        if (action !== "generate") {
          throw new Error(`程式碼插槽不支援的動作：${action}（目前只有 generate）`);
        }
        const input = (payload ?? {}) as CoderGeneratePayload;
        return generate(input);
      },
    };
  },

  /**
   * 資料庫那兩包 → 這顆 cube 看到的形狀（`CubeModule.loadSetting`）。
   *
   * 與 AI cube 同樣的理由：端點與金鑰都是「貼進來」的字串，最常見的錯不是打錯字，
   * 而是多帶了 `/chat/completions`、結尾斜線或 `Bearer `。收斂一次，畫面上顯示的
   * 端點就是實際會呼叫的那一個。
   */
  loadSetting(stored: CubeStoredSettings): CubeSettingValues {
    const flat: Record<string, unknown> = { ...stored.data, ...stored.secrets };
    return {
      ...flat,
      baseUrl: normalizeBaseUrl(flat.baseUrl),
      apiKey: normalizeApiKey(flat.apiKey),
      // JSON 編輯器要看到陣列，不是它自己上次存進去的字串；舊版沒有這個鍵時給空陣列。
      // 每一項可以自己帶思考等級（v1.2.2）：沒帶的寫回純字串，看起來與以前一樣。
      fallbackModels: chainToSetting(normalizeModelChain(flat.fallbackModels)),
      // 舊設定沒有這一格：`medium`（＝照模型預設行為，與 v1.1.0 相同），不要因為
      // 加了新欄位就讓升級後的第一次執行悄悄關掉思考。
      defaultReasoning: levelOf(flat.defaultReasoning),
    };
  },

  /**
   * 表單值 → 要落庫的兩包（`CubeModule.saveSetting`）。
   *
   * 平台已經擋掉型別、必填與 `format: uri`；這裡只做 schema 說不出來的事，
   * 而且**一次列完所有問題**（管理員改一輪就好）。
   *
   * 回傳的 `data` 是完整狀態（不是差異）：平台整份寫進 `config_json`，少一個 key
   * 就等於把那個設定刪掉。`apiKey` 只放 `secrets`，不進 `data`。
   */
  saveSetting(values: CubeSettingValues): CubeSaveResult {
    const errors: { key?: string; message: string }[] = [];

    const rawBaseUrl = typeof values.baseUrl === "string" ? values.baseUrl.trim() : "";
    const baseUrlProblem = baseUrlProblemOf(rawBaseUrl);
    if (baseUrlProblem) errors.push({ key: "baseUrl", message: baseUrlProblem });

    const apiKey = normalizeApiKey(values.apiKey);
    const apiKeyProblem = apiKeyProblemOf(apiKey);
    if (apiKeyProblem) {
      errors.push({ key: "apiKey", message: apiKeyProblem });
    } else if (/^https?:\/\//i.test(apiKey)) {
      errors.push({ key: "apiKey", message: "這一格是 API Key；網址請填在上面的「API 端點」" });
    }

    /**
     * 備援模型清單（JSON 編輯器送來的值）。
     *
     * 陣列裡可能混進三種東西，三種都要處理：模型名稱、`{"model": "…"}`、以及
     * 管理員手誤留下的空字串／數字。**看不懂的項目要報錯**，不要靜默丟掉 ——
     * 安靜丟掉的話，畫面存檔成功、執行時卻只有一個模型，沒人知道少了一段。
     *
     * v1.2.2 起每一項可以帶自己的思考等級（`{"model": "…", "reasoning": "medium"}`）：
     * 同一顆模型「關思考失敗 → 想一下再試」寫得出來，這是這條鏈最重要的用法之一。
     * 等級寫錯（`"middle"`）要擋下來：靜默當成「沿用主模型」等於使用者以為排了
     * 一件事、實際排的是另一件。
     */
    const rawFallbacks = values.fallbackModels;
    const fallbackChain: CoderChainEntry[] = [];
    if (rawFallbacks !== undefined && rawFallbacks !== null && rawFallbacks !== "") {
      const items = Array.isArray(rawFallbacks)
        ? rawFallbacks
        : typeof rawFallbacks === "string"
          ? safeJsonArray(rawFallbacks)
          : null;
      if (!items) {
        errors.push({ key: "fallbackModels", message: "備援模型要填一個陣列，例如 [\"qwen3-coder-fast\", \"deepseek-v3\"]" });
      } else {
        items.forEach((item, index) => {
          // 空字串／空物件只是「清單裡多留了一格」，不是錯誤 —— JSON 編輯器很
          // 容易多一行，為這種事擋存檔只會讓人以為是平台壞了。
          if (item === null || item === undefined) return;
          if (typeof item === "string" && !item.trim()) return;
          const row =
            item && typeof item === "object" && !Array.isArray(item)
              ? (item as { model?: unknown; id?: unknown; name?: unknown; reasoning?: unknown })
              : null;
          const name = typeof item === "string"
            ? item.trim()
            : row
              ? String(row.model ?? row.id ?? row.name ?? "").trim()
              : "";
          if (!name) {
            errors.push({ key: "fallbackModels", message: `備援模型的第 ${index + 1} 項不是模型名稱` });
            return;
          }
          let reasoning: CoderReasoningLevel | null = null;
          if (row && row.reasoning !== undefined && row.reasoning !== null && row.reasoning !== "") {
            reasoning = reasoningLevelOf(row.reasoning);
            if (!reasoning) {
              errors.push({
                key: "fallbackModels",
                message: `備援模型的第 ${index + 1} 項（${name}）思考等級要填 none／low／medium／high，收到的是「${String(row.reasoning)}」`,
              });
              return;
            }
          }
          const duplicate = fallbackChain.some(
            (entry) => entry.model === name && entry.reasoning === reasoning,
          );
          if (!duplicate) fallbackChain.push({ model: name, reasoning });
        });
      }
      // 主模型也在清單裡是很容易犯的錯（複製貼上），不是錯誤：存檔時去掉就好，
      // 否則失敗之後會再撞同一個模型一次。**但只去掉「同一顆、同一級」**：
      // 主模型關思考、備援同一顆想一下，是兩次不同的嘗試，不是重複。
      const primary = typeof values.model === "string" ? values.model.trim() : "";
      const primaryLevel = levelOf(values.defaultReasoning);
      const kept = fallbackChain.filter(
        (entry) => !(entry.model === primary && (entry.reasoning ?? primaryLevel) === primaryLevel),
      );
      fallbackChain.length = 0;
      fallbackChain.push(...kept);
    }

    if (errors.length > 0) return { ok: false, errors };

    const data: Record<string, unknown> = {
      ...values,
      baseUrl: normalizeBaseUrl(rawBaseUrl),
      fallbackModels: chainToSetting(fallbackChain),
    };
    delete data.apiKey;
    const secrets: Record<string, string> = {};
    if (apiKey) secrets.apiKey = apiKey;
    return { ok: true, data, secrets };
  },

  /**
   * 設定頁的「測試設定」：用表單上的值真的打一次（`max_tokens: 1`），不存任何東西。
   *
   * 只驗格式沒有用 —— 真正卡住人的是「金鑰過期」「模型名稱打錯」「代理要特別的
   * header」，那些只有真的送一次才知道。
   *
   * 送出的內容要與執行時**一致**（v1.2.0 起包含思考等級換算出來的參數）：一個會
   * 拒絕 `reasoning_effort` 的嚴格端點，就該在這一顆按鈕上紅字，而不是等使用者
   * 真的叫了一次 `ask_coder` 才發現。
   */
  async probe(ctx: CubeContext) {
    const baseUrl = normalizeBaseUrl(ctx.config?.baseUrl);
    const model = String(ctx.config?.model || "").trim();
    const apiKey = normalizeApiKey(ctx.secrets?.apiKey);
    const keyProblem = apiKeyProblemOf(apiKey);
    if (keyProblem) return { ok: false, reason: keyProblem };
    if (!apiKey) return { ok: false, reason: "還沒有填 API Key" };
    if (!model) return { ok: false, reason: "還沒有填模型名稱" };
    const http = ctx.fetch ?? fetch;

    /**
     * 每一個模型都真的打一次（`max_tokens: 1`）。
     *
     * 只驗主模型是不夠的：備援模型最常見的故障是**名字打錯**——那時每一次
     * 換模型都會多等一段失敗，而管理員在畫面上只看到「主模型正常」。一次
     * 幾百毫秒的探測能把它變成一句看得懂的紅字。
     */
    const chain = resolveModelChain(undefined, model, ctx.config?.fallbackModels);
    const byModelRaw = ctx.config?._capabilitiesByModel;
    const byModel =
      byModelRaw && typeof byModelRaw === "object" && !Array.isArray(byModelRaw)
        ? (byModelRaw as Record<string, unknown>)
        : null;
    const defaultLevel = levelOf(ctx.config?.defaultReasoning);
    /** 與執行時同一套換算：每一顆用自己的對照表，沒量過才沿用主模型那一組。 */
    let primaryPatch: Record<string, unknown> | null = null;
    const reasoningFor = (entry: CoderChainEntry): Record<string, unknown> => {
      const level = entry.reasoning ?? defaultLevel;
      const rawProfile =
        entry.model === model ? ctx.config?._capabilities : byModel?.[entry.model];
      const profile = readReasoningProfile(rawProfile, { baseUrl, model: entry.model });
      if (profile) return reasoningPatch(resolveReasoningMode(level, profile), profile.disableVia);
      return entry.reasoning === null && entry.model !== model && primaryPatch ? primaryPatch : {};
    };
    primaryPatch = reasoningFor({ model, reasoning: null });
    const details: { label: string; value: string }[] = [{ label: "端點", value: baseUrl }];
    const failures: string[] = [];
    for (const entry of chain) {
      const id = entry.model;
      const level = entry.reasoning ?? defaultLevel;
      const started = Date.now();
      try {
        const res = await http(`${baseUrl}/chat/completions`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
          body: JSON.stringify({
            model: id,
            messages: [{ role: "user", content: "ping" }],
            max_tokens: 1,
            ...reasoningFor(entry),
          }),
          signal: AbortSignal.timeout(15000),
        });
        const elapsed = Date.now() - started;
        const text = await res.text().catch(() => "");
        if (!res.ok) {
          const detail = `HTTP ${res.status} ${text.slice(0, 200).trim()}`.trim();
          failures.push(`${id}（${detail}）`);
          details.push({ label: id, value: `失敗：${detail}` });
          continue;
        }
        details.push({
          label: id,
          value: `可以回應（${elapsed} ms，思考 ${REASONING_LEVEL_LABELS[level] ?? level}）`,
        });
      } catch (cause) {
        const error = cause as { name?: string; message?: string } | null | undefined;
        const reason =
          error?.name === "TimeoutError" ? "請求逾時（15 秒）" : error?.message ?? String(cause);
        failures.push(`${id}（${reason}）`);
        details.push({ label: id, value: `失敗：${reason}` });
      }
    }

    if (failures.length === chain.length) {
      return { ok: false, reason: `每一個模型都連不上：${failures.join("；")}` };
    }
    if (failures.length > 0) {
      return {
        ok: true,
        message: `主模型可以回應，但有 ${failures.length} 個備援模型失敗：${failures.join("；")}`,
        details,
      };
    }
    return {
      ok: true,
      message:
        chain.length > 1
          ? `連線成功：${chain.length} 個模型都可以回應（失敗時會依序換用）`
          : `連線成功：${model} 可以正常回應`,
      details,
    };
  },

  /** 設定頁的「模型」下拉選單（`x-options-source: "models"`）。 */
  async options(ctx: CubeContext, source: string) {
    if (source !== "models") throw new Error(`這個 Cube 沒有「${source}」這種選項來源`);
    const baseUrl = normalizeBaseUrl(ctx.config?.baseUrl);
    const apiKey = normalizeApiKey(ctx.secrets?.apiKey);
    const keyProblem = apiKeyProblemOf(apiKey);
    if (keyProblem) throw new Error(keyProblem);
    const headers: Record<string, string> = { accept: "application/json" };
    if (apiKey) headers.authorization = `Bearer ${apiKey}`;
    const http = ctx.fetch ?? fetch;
    const res = await http(`${baseUrl}/models`, { headers, signal: AbortSignal.timeout(10000) });
    const text = await res.text().catch(() => "");
    if (!res.ok) throw new Error(`讀取模型清單失敗：HTTP ${res.status} ${text.slice(0, 200).trim()}`.trim());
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
} satisfies CubeModule;
