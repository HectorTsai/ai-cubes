/**
 * Official OpenAI-compatible **coder** cube（程式碼插槽的後端）。
 *
 * 這顆 Cube 只做一件事：把「需求」變成一塊可以直接用的程式碼。它**不是**另一顆
 * AI 插槽 —— 沒有對話、沒有工具呼叫、沒有推理強度，也不繼承助手的系統提示詞。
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
 *   run("generate", { task?, prompt, constraints?, maxTokens?, temperature? })
 *     → { text, model, usage: { promptTokens, completionTokens }, finishReason }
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
}

/** 一次 `generate` 的結果。`text` 已經去掉 markdown 圍籬。 */
export interface CoderGenerateResult {
  text: string;
  model: string;
  usage: { promptTokens: number; completionTokens: number };
  finishReason: string;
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
     * `run("generate", payload)` —— 插槽動作的唯一入口。
     *
     * 這裡刻意**不吞錯**：呼叫端（`ask_coder` 工具）要把「金鑰沒填」「端點回 500」
     * 原封不動講給模型與使用者聽，包一層「產生失敗」只會讓問題更難查。
     */
    const generate = async (payload: CoderGeneratePayload): Promise<CoderGenerateResult> => {
      if (!apiKey) throw new Error("這顆程式碼 Cube 還沒有 API Key：請到「綁定與版本 → 設定」填上");
      const keyProblem = apiKeyProblemOf(apiKey);
      if (keyProblem) throw new Error(keyProblem);

      const userPrompt = composeUserPrompt(payload);
      if (!userPrompt) throw new Error("generate 需要 prompt（要寫什麼、條件是什麼），收到的是空的");

      const maxTokens =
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

      const res = await http(`${baseUrl}/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({
          model: defaultModel,
          messages: [
            { role: "system", content: SYSTEM_PROMPT },
            { role: "user", content: userPrompt },
          ],
          temperature,
          max_tokens: maxTokens,
          stream: false,
        }),
        // 長程式碼本來就慢；時間給得比平台那個 15 秒的工具上限寬，逾時由上層決定。
        signal: AbortSignal.timeout(150000),
      });
      if (!res.ok) {
        const text = await res.text().catch(() => "");
        throw new Error(`程式碼端點回應 ${res.status}：${text.slice(0, 300).trim() || "（沒有內容）"}`);
      }
      const json = (await res.json()) as ChatCompletionResponse;
      const choice = json.choices?.[0];
      const raw = typeof choice?.message?.content === "string" ? choice.message.content : "";
      const text = stripFences(raw);
      if (!text) throw new Error("程式碼端點回了空內容（模型可能被內容政策擋掉，或 max_tokens 太小被截斷）");
      return {
        text,
        model: String(json.model ?? defaultModel),
        usage: {
          promptTokens: json.usage?.prompt_tokens ?? 0,
          completionTokens: json.usage?.completion_tokens ?? 0,
        },
        finishReason: String(choice?.finish_reason ?? "stop"),
      };
    };

    return {
      async run(action: string, payload?: unknown): Promise<CoderGenerateResult> {
        if (action !== "generate") {
          throw new Error(`程式碼插槽不支援的動作：${action}（目前只有 generate）`);
        }
        const input = (payload ?? {}) as CoderGeneratePayload;
        const result = await generate(input);
        ctx.log(
          `generate 完成：${result.usage.promptTokens}+${result.usage.completionTokens} tokens、${result.text.length} 字（${result.finishReason}）`,
        );
        return result;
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

    if (errors.length > 0) return { ok: false, errors };

    const data: Record<string, unknown> = { ...values, baseUrl: normalizeBaseUrl(rawBaseUrl) };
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
    const started = Date.now();
    try {
      const res = await http(`${baseUrl}/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({ model, messages: [{ role: "user", content: "ping" }], max_tokens: 1 }),
        signal: AbortSignal.timeout(15000),
      });
      const elapsed = Date.now() - started;
      const text = await res.text().catch(() => "");
      if (!res.ok) {
        return { ok: false, reason: `端點回應 ${res.status}：${text.slice(0, 300).trim() || "（沒有內容）"}` };
      }
      return {
        ok: true,
        message: `連線成功（${elapsed} ms）：${model} 可以正常回應`,
        details: [
          { label: "端點", value: baseUrl },
          { label: "模型", value: model },
          { label: "耗時", value: `${elapsed} ms` },
        ],
      };
    } catch (cause) {
      const error = cause as { name?: string; message?: string } | null | undefined;
      const reason =
        error?.name === "TimeoutError" ? "請求逾時（15 秒）" : error?.message ?? String(cause);
      return { ok: false, reason: `連不到端點：${reason}` };
    }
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
