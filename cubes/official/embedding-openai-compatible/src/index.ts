/**
 * Official OpenAI-compatible embedding cube（`embedding.provider ^1.0`）。
 *
 * 契約：`embed({ texts, signal? }) → { vectors: number[][], model, dim }`
 *
 * 回傳的 `dim` 一定要跟設定的 `dimensions` 一致：平台拿它當「同一個向量空間」的
 * 判準，兩個不同的值混在一起算餘弦只會得到看起來像分數的垃圾。
 *
 * ## 為什麼要有 `loadSetting()`／`saveSetting()`（v2.2.0）
 *
 * `baseUrl` 與 `apiKey` 都是**貼進來**的字串，最常錯的不是打錯字，而是多帶了東西：
 * 結尾斜線、貼了完整路徑 `…/v1/embeddings`（這顆自己會再接一次 `/embeddings` → 404）、
 * 從標頭複製的 `Bearer sk-…`（變成 `Bearer Bearer` → 401）。這三個 `format: uri`／
 * `password` 全部驗得過，是典型的「schema 說不出來的錯」。
 *
 * 收斂只有一份（`normalizeBaseUrl()`／`normalizeApiKey()`）：畫面顯示的值、資料庫裡
 * 的值、`create()` 送出去的值都經過它，所以「設定頁看到的端點＝實際呼叫的端點」。
 *
 * `model`／`dimensions` 是 `x-immutable`（存檔後凍結），這裡**不碰**它們 ——
 * 只把它們原樣留在 `data` 裡。
 *
 * ## 為什麼要有 `options()`（v2.2.1）
 *
 * `model` 這一格以前只能用打的，可是端點上到底有哪些嵌入模型，只有端點自己知道。
 * 設定頁的「抓取選項」會打 `GET <baseUrl>/models`，由這顆 Cube 解析 —— 平台不該
 * 認識那條路徑。順帶把「金鑰含非 ASCII 字元」的錯在**這裡**就講清楚：`fetch` 會
 * 直接拋 `Header 'Authorization' has invalid value`，看起來跟模型清單無關。
 *
 * ## 為什麼 `dimensions` 變成選填、又為什麼要 `probe()`（v2.3.0）
 *
 * 維度是**模型的屬性**，不是使用者該記住的設定：沒有哪個 API 會把「這顆模型幾維」
 * 寫在 `/models` 裡（Ollama 的 `/api/show` 也不是每顆都有），唯一可靠的來源是
 * 「送一段文字進去，量回來的向量有多長」。逼使用者自己去查、再把數字打進欄位，
 * 就是把一件機器量得出來的事變成一件猜錯就整條索引作廢的事。
 *
 * 所以：
 *
 * - `dimensions` **留空＝自動**：不送 `dimensions` 參數，端點回幾維就是幾維
 *   （`create()` 早就這樣寫，只是以前 schema 把它標成必填）。
 * - `options(ctx, "dimension")`：設定頁按「抓取選項」＝實測一次，把量到的數字填進欄位。
 * - `probe(ctx)`：設定頁的「測試連線」＝用同一支實測，順便把「設定寫 1536、端點回
 *   1024」這種**一定壞掉的組合**在存檔前就講出來。
 */
import type {
  CubeContext,
  CubeModule,
  CubeSaveResult,
  CubeSettingContext,
  CubeSettingValues,
  CubeStoredSettings,
} from "@aicubes/cube-sdk";

/** `embedding.provider ^1.0` 的請求與回應。 */
export interface EmbedRequest {
  texts?: unknown[];
  signal?: AbortSignal;
}

export interface EmbedResult {
  vectors: number[][];
  model: string;
  dim: number;
}

export interface EmbeddingInstance {
  embed(req: EmbedRequest): Promise<EmbedResult>;
}

/** 端點回的 `data[]` 我們只信這兩個欄位。 */
interface EmbeddingRow {
  index?: unknown;
  embedding?: unknown;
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

/** 端點預設值（`cube.json` 的 `defaultConfig` 也有；這裡是 cube 自己的保底）。 */
const DEFAULT_BASE_URL = "https://api.openai.com/v1";

/**
 * 端點收斂：去空白 → 去結尾斜線 → 去掉誤貼的 `/embeddings` → 空的補預設。
 *
 * `create()` 一律組 `${baseUrl}/embeddings`，所以 `baseUrl` 自己不能再帶著那一段；
 * 帶著的話就是 `/embeddings/embeddings`，端點回 404 而畫面上完全看不出來。
 */
function normalizeBaseUrl(raw: unknown): string {
  const text = (typeof raw === "string" ? raw : "").trim();
  if (!text) return DEFAULT_BASE_URL;
  return (
    text
      .replace(/\/+$/, "")
      .replace(/\/embeddings$/i, "")
      .replace(/\/+$/, "") || DEFAULT_BASE_URL
  );
}

/**
 * 金鑰收斂：去前後空白，去掉從 HTTP 標頭複製來的 `Authorization:`／`Bearer ` 前綴。
 *
 * 留著前綴的後果是 `Bearer Bearer sk-...`，端點只會回 401，而畫面上看不出來。
 */
function normalizeApiKey(raw: unknown): string {
  return (typeof raw === "string" ? raw : "")
    .trim()
    .replace(/^authorization\s*:\s*/i, "")
    .replace(/^bearer\s+/i, "")
    .trim();
}

/**
 * 金鑰能不能組進 HTTP 標頭：回一句「哪裡不對」或 `null`。
 *
 * `fetch`（Bun、Node、瀏覽器）只收 Latin-1 的標頭值。金鑰裡只要有一個注音符號
 * 「ㄉ」、一個全形字、一個 emoji 或一個控制字元，請求**在送出去之前**就被丟掉，
 * 拋的是 `Header 'Authorization' has invalid value` —— 一句沒頭沒尾的英文，畫面
 * 上看到的是「抓不到模型」，完全猜不到問題在「金鑰打錯一個字」。
 *
 * 所以在會組 `Bearer` 的 `create()`／`options()` 與存檔時都先問一次這支。
 * **不自動刪字元**：金鑰被默默改掉會變成另一種更難查的錯（打不通、但畫面看起來很正常）。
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
 * 「是不是網址、是不是 http(s)」由平台的 schema（`format: uri`）負責 —— 這裡只管
 * 那之後的事：**平台驗得過的值，接上 `/embeddings` 仍然可能是錯的**。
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
    return "端點不要帶 ? 查詢字串或 # 片段：這顆 Cube 會在後面接上 /embeddings，查詢字串會把路徑吃掉";
  }
  return null;
}

/** 實測維度用的文字：一句就夠，越短越不燒端點的 token。 */
const DIMENSION_PROBE_TEXT = "dimension probe";

/**
 * 實測一顆模型的向量維度：送一段文字進 `/embeddings`，量回來的向量有多長。
 *
 * **刻意不帶 `dimensions`**：那個參數是「我要端點截短成幾維」，不是「這顆模型幾維」。
 * 帶著問，OpenAI 會照要求回截短後的長度 —— 量到的就是我們自己填的數字，等於沒量。
 *
 * 這是「哪個模型幾維」唯一可靠的通解：`/models` 只有名稱（Ollama 的 `/api/show`
 * 也不是每顆模型都有 `embedding_length`），量一次比查文件準，而且就只有一次。
 */
async function detectDimension(input: {
  http: typeof fetch;
  baseUrl: string;
  apiKey: string;
  model: string;
}): Promise<number> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (input.apiKey) headers.authorization = `Bearer ${input.apiKey}`;
  const res = await input.http(`${input.baseUrl}/embeddings`, {
    method: "POST",
    headers,
    body: JSON.stringify({ model: input.model, input: [DIMENSION_PROBE_TEXT] }),
    signal: AbortSignal.timeout(15000),
  });
  const text = await res.text().catch(() => "");
  if (!res.ok) {
    const hint =
      res.status === 401 || res.status === 403
        ? "（金鑰被拒絕）"
        : res.status === 404
          ? "（這個端點沒有 /embeddings，或沒有這顆模型；API 端點通常要指到 .../v1 這一層）"
          : "";
    throw new Error(`實測維度失敗：HTTP ${res.status}${hint} ${text.slice(0, 200).trim()}`.trim());
  }
  let body: { data?: EmbeddingRow[] } | null = null;
  try {
    body = JSON.parse(text) as { data?: EmbeddingRow[] } | null;
  } catch {
    throw new Error("端點回應的不是 JSON，無法量維度");
  }
  const rows = Array.isArray(body?.data) ? body.data : [];
  const first = rows[0]?.embedding;
  const dim = Array.isArray(first) ? first.length : 0;
  if (dim <= 0) throw new Error(`端點沒有回傳向量：「${input.model}」可能不是嵌入模型`);
  return dim;
}

export default {
  async create(ctx: CubeContext): Promise<EmbeddingInstance> {
    const baseUrl = normalizeBaseUrl(ctx.config.baseUrl);
    const model = String(ctx.config.model || "text-embedding-3-small");
    const dimensions = Number(ctx.config.dimensions || 0);
    // `ctx.fetch` 只有 worker 內的呼叫端會給；沒給就退回全局 fetch（不改變原本行為）。
    const doFetch = ctx.fetch ?? fetch;

    return {
      async embed(req) {
        // 金鑰名由這顆 Cube 自己的 `config.schema.json` 宣告（`apiKey`／`writeOnly`）。
        const apiKey = normalizeApiKey(ctx.secrets.apiKey);
        if (!apiKey) throw new Error("API Key 尚未設定：請到「綁定與版本 → 設定」填上");
        // 先講清楚，不要讓 `fetch` 拋一句 `Header 'Authorization' has invalid value`。
        const apiKeyProblem = apiKeyProblemOf(apiKey);
        if (apiKeyProblem) throw new Error(apiKeyProblem);
        const texts = Array.isArray(req?.texts) ? req.texts.map((text) => String(text)) : [];
        if (texts.length === 0) return { vectors: [], model, dim: dimensions };
        const body: { model: string; input: string[]; dimensions?: number } = { model, input: texts };
        if (dimensions > 0) body.dimensions = dimensions;
        const res = await doFetch(`${baseUrl}/embeddings`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
          body: JSON.stringify(body),
          signal: req?.signal,
        });
        if (!res.ok) {
          const detail = await res.text().catch(() => "");
          throw new Error(`embeddings ${res.status}: ${detail.slice(0, 300)}`);
        }
        const json = (await res.json()) as { data?: EmbeddingRow[] };
        const rows = Array.isArray(json?.data) ? json.data : [];
        const vectors = rows
          .slice()
          .sort((left, right) => Number(left.index ?? 0) - Number(right.index ?? 0))
          .map((row) => (Array.isArray(row.embedding) ? row.embedding.map(Number) : []));
        const dim = vectors[0]?.length ?? dimensions;
        if (dimensions > 0 && dim !== dimensions) {
          throw new Error(`嵌入維度不符：設定 ${dimensions}，端點回 ${dim}`);
        }
        return { vectors, model, dim };
      },
    };
  },

  /**
   * 資料庫那兩包 → 這顆 cube 看的形狀（`CubeModule.loadSetting`）。
   *
   * 只做「合併＋收斂」：端點去結尾斜線與誤貼的 `/embeddings`、金鑰去 `Bearer ` 前綴。
   * 設定頁的「目前設定」、`create()` 與每一條嵌入請求都吃這一份，所以畫面顯示的
   * 端點就是實際會呼叫的那一個。
   */
  loadSetting(stored: CubeStoredSettings, _ctx: CubeSettingContext): CubeSettingValues {
    const flat: Record<string, unknown> = { ...stored.data, ...stored.secrets };
    return {
      ...flat,
      baseUrl: normalizeBaseUrl(flat.baseUrl),
      apiKey: normalizeApiKey(flat.apiKey),
    };
  },

  /**
   * 「表單上剛填的值」→ 要落庫的兩包（`CubeModule.saveSetting`）。
   *
   * 平台那層（`parseConfigValues()`）已經擋掉型別、必填、`format: uri`；這裡只做
   * **schema 說不出來**的兩件事：
   *
   * 1. **端點**帶了 `?query`／`#hash`（URI 合法，但接上 `/embeddings` 之後查詢字串
   *    會把路徑吃掉）。貼了完整路徑 `…/v1/embeddings` **不擋**，`normalizeBaseUrl()`
   *    收得掉，收的時候記一行 log。
   * 2. **金鑰**中間有空白／換行（複製到兩行）、**含非 ASCII 字元**（輸入法沒切回
   *    英文，`fetch` 連請求都送不出去）、或整格貼成網址（貼錯欄位）。
   *    `Bearer ` 這類前綴不擋，`normalizeApiKey()` 會收掉。
   *
   * `model`／`dimensions` 是 `x-immutable`：原樣留在 `data` 裡，這顆 cube 不改它們
   * （改了也過不了平台的凍結鎖）。`apiKey` 只放 `secrets`，不進 `data`。
   */
  saveSetting(values: CubeSettingValues, ctx: CubeSettingContext): CubeSaveResult {
    const errors: { key?: string; message: string }[] = [];

    const rawBaseUrl = typeof values.baseUrl === "string" ? values.baseUrl.trim() : "";
    const baseUrlProblem = baseUrlProblemOf(rawBaseUrl);
    if (baseUrlProblem) errors.push({ key: "baseUrl", message: baseUrlProblem });

    const apiKey = normalizeApiKey(values.apiKey);
    const apiKeyProblem = apiKeyProblemOf(apiKey);
    if (apiKeyProblem) {
      errors.push({ key: "apiKey", message: apiKeyProblem });
    } else if (/^https?:\/\//i.test(apiKey)) {
      errors.push({ key: "apiKey", message: "這一格是 API Key；網址請填在上面的「端點」" });
    }

    // 一次列完所有問題（不是遇到第一個就回）：管理員改一輪就好。
    if (errors.length > 0) return { ok: false, errors };

    if (/\/embeddings\/?$/i.test(rawBaseUrl)) {
      ctx.log(`端點帶著 /embeddings 一起貼進來，已收斂成 ${normalizeBaseUrl(rawBaseUrl)}`);
    }

    const data: Record<string, unknown> = { ...values, baseUrl: normalizeBaseUrl(rawBaseUrl) };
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
   *
   * 用的是**表單上的值**（`ctx.config`／`ctx.secrets`）：第一次設定時資料庫裡還
   * 沒有東西，只有表單上有。
   */
  async options(ctx: CubeContext, source: string) {
    // 「維度」這一格：實測一次，把量到的數字給使用者挑（值只有一個，選單也只是
    // 為了讓平台既有的「抓取選項」管線能把數字填進去）。
    if (source === "dimension") {
      const dimensionBaseUrl = normalizeBaseUrl(ctx.config?.baseUrl);
      const dimensionApiKey = normalizeApiKey(ctx.secrets?.apiKey);
      const dimensionKeyProblem = apiKeyProblemOf(dimensionApiKey);
      if (dimensionKeyProblem) throw new Error(dimensionKeyProblem);
      const dimensionModel = String(ctx.config?.model ?? "").trim();
      if (!dimensionModel) throw new Error("先選好模型：維度是那顆模型的屬性，不知道模型就量不出來");
      const dim = await detectDimension({
        http: typeof ctx.fetch === "function" ? ctx.fetch : fetch,
        baseUrl: dimensionBaseUrl,
        apiKey: dimensionApiKey,
        model: dimensionModel,
      });
      const configured = Number(ctx.config?.dimensions ?? 0);
      return [
        {
          value: String(dim),
          label:
            configured > 0 && configured !== dim
              ? `${dim} 維（實測；目前設定 ${configured} 對不上）`
              : `${dim} 維（實測）`,
        },
      ];
    }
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
   * 設定頁的「測試連線」（`CubeModule.probe`）。
   *
   * 嵌入插槽沒有「打開某個端點看它活著」這種事可以測 —— 唯一有意義的測試就是
   * **真的算一次向量**，所以這裡直接跑 `detectDimension()`：它同時證明
   * 端點可達、金鑰有效、模型存在、而且量出維度。
   *
   * 量到之後拿它跟設定的 `dimensions` 比：**不符就回失敗**。這是最值得在存檔前
   * 攔下來的一種錯 —— 端點會直接 400（`dimensions 1536 exceeds embedding length
   * 1024`），但如果哪天某個代理默默截短／補零，寫進去的向量就是另一套座標系，
   * 而畫面上一切正常。
   *
   * 失敗一律回 `{ ok: false, reason }`（不丟例外）：這是預期中的結果，平台要把它
   * 畫成紅字，不是 500。
   */
  async probe(ctx: CubeContext) {
    const baseUrl = normalizeBaseUrl(ctx.config?.baseUrl);
    const apiKey = normalizeApiKey(ctx.secrets?.apiKey);
    const probeKeyProblem = apiKeyProblemOf(apiKey);
    if (probeKeyProblem) return { ok: false, reason: probeKeyProblem };
    if (!apiKey) return { ok: false, reason: "API Key 尚未設定：填上之後再按「測試連線」" };
    const model = String(ctx.config?.model ?? "").trim();
    if (!model) return { ok: false, reason: "模型還沒填：沒有模型就沒有向量可以量" };

    const configured = Number(ctx.config?.dimensions ?? 0);
    const details: { label: string; value: string }[] = [
      { label: "端點", value: `${baseUrl}/embeddings` },
      { label: "模型", value: model },
    ];
    if (configured > 0) details.push({ label: "設定的維度", value: `${configured} 維` });

    let dim: number;
    try {
      dim = await detectDimension({
        http: typeof ctx.fetch === "function" ? ctx.fetch : fetch,
        baseUrl,
        apiKey,
        model,
      });
    } catch (error) {
      return { ok: false, reason: (error as Error)?.message || "連線失敗" };
    }
    details.push({ label: "實測維度", value: `${dim} 維` });

    if (configured > 0 && configured !== dim) {
      return {
        ok: false,
        reason: `模型 ${model} 實際回傳 ${dim} 維，但設定寫的是 ${configured} 維 —— 這份設定送出去會被端點拒絕（或存成另一套座標系）。把「維度」改成 ${dim}，或清空讓它自動採用。`,
        details,
      };
    }
    return {
      ok: true,
      message: `連線成功：${model} 回傳 ${dim} 維${configured > 0 ? "" : "（維度留空，執行時自動採用這個值）"}`,
      details,
    };
  },
} satisfies CubeModule;
