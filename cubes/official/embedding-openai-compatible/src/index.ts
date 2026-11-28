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
 * `model`／`dimensions` 是 `x-immutable`（綁定後凍結），這裡**不碰**它們 ——
 * 只把它們原樣留在 `data` 裡。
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
   * 2. **金鑰**中間有空白／換行（複製到兩行）、或整格貼成網址（貼錯欄位）。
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
    if (/\s/.test(apiKey)) {
      errors.push({ key: "apiKey", message: "API Key 中間有空白或換行：可能是複製到兩行，或貼到了別的內容" });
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
} satisfies CubeModule;
