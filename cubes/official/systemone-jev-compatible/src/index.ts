/**
 * Official Jev-compatible systemone cube（`systemone.decide ^1.0`）。
 *
 * 契約（`docs/規格草案-系統資料庫.md` §4.5）：
 * `decide({ state, questions, model? }) → Answer[]`
 *
 * 三種題型：`noul`（是非→機率）、`choice`（選項→機率分佈＋confidence）、
 * `score`（刻度→分數）。每題帶 `id`，答案依 `id` 對回去。
 *
 * 這一層刻意**不解析文字**：決策模型回的是結構化機率，平台拿它做判斷，
 * 所以格式不對就丟錯，不要「猜一個看起來合理的值」。
 *
 * ## 為什麼要有 `loadSetting()`／`saveSetting()`（v1.2.0）
 *
 * `baseUrl` 是貼進來的字串，最常錯的不是打錯字，而是多帶了東西：結尾斜線、貼了
 * 完整路徑 `…/decide`（這顆自己會再接一次 `/decide` → 404）、從標頭複製的
 * `Bearer sk-…`（變成 `Bearer Bearer` → 401）。這些 `format: uri`／`password`
 * 全部驗得過，是典型的「schema 說不出來的錯」。
 *
 * 收斂只有一份（`normalizeBaseUrl()`／`normalizeApiKey()`）：畫面顯示的值、資料庫
 * 裡的值、`create()` 送出去的值都經過它，所以「設定頁看到的端點＝實際呼叫的端點」。
 */
import type {
  CubeContext,
  CubeModule,
  CubeSaveResult,
  CubeSettingContext,
  CubeSettingValues,
  CubeStoredSettings,
} from "@aicubes/cube-sdk";

/** 一題決策（由平台依系統資料庫的題庫組出來）。 */
export interface DecideQuestion {
  id?: unknown;
  type?: unknown;
  [key: string]: unknown;
}

/** `decide()` 的請求。 */
export interface DecideRequest {
  state?: unknown;
  questions?: DecideQuestion[];
  model?: string;
  signal?: AbortSignal;
}

/** 三種題型各自的答案。 */
export type DecideAnswer =
  | { id: unknown; probability: number }
  | { id: unknown; choice: string; probabilities: Record<string, unknown>; confidence?: number }
  | { id: unknown; score: number };

/** 端點回的答案（格式一律當成未知，逐項驗）。 */
interface RawAnswer {
  id?: unknown;
  probability?: unknown;
  choice?: unknown;
  probabilities?: unknown;
  confidence?: unknown;
  score?: unknown;
}

/* ──────────────────────── 設定的收斂（loadSetting／saveSetting 共用） ──────────────────────── */

/**
 * 端點收斂：去空白 → 去結尾斜線 → 去掉誤貼的 `/decide`。
 *
 * `create()` 一律組 `${baseUrl}/decide`，所以 `baseUrl` 自己不能再帶著那一段；
 * 帶著的話就是 `/decide/decide`，端點回 404 而畫面上完全看不出來。
 *
 * 空字串**不補預設**（跟 ai／embedding 那兩顆不同）：這顆的 `defaultConfig` 指的
 * 是 Jev 自己的 hosted 端點，使用者可能故意清空來表示「還沒決定」，補一個預設值
 * 反而會在 `decide()` 時打到一個他沒選的地方。
 */
function normalizeBaseUrl(raw: unknown): string {
  const text = (typeof raw === "string" ? raw : "").trim();
  return (
    text
      .replace(/\/+$/, "")
      .replace(/\/decide$/i, "")
      .replace(/\/+$/, "")
  );
}

/**
 * 金鑰收斂：去前後空白，去掉從 HTTP 標頭複製來的 `Authorization:`／`Bearer ` 前綴。
 *
 * 留著前綴的後果是 `Bearer Bearer sk-...`，端點只會回 401。這顆的 `apiKey` 是
 * **選填**（Jev 的相容實作常常不驗），所以空字串是合法的常態。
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
 * 那之後的事：**平台驗得過的值，接上 `/decide` 仍然可能是錯的**。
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
    return "端點不要帶 ? 查詢字串或 # 片段：這顆 Cube 會在後面接上 /decide，查詢字串會把路徑吃掉";
  }
  return null;
}

export default {
  async create(ctx: CubeContext) {
    const baseUrl = normalizeBaseUrl(ctx.config.baseUrl);
    const defaultModel = String(ctx.config.model || "jev-1");
    // `ctx.fetch` 只有 worker 內的呼叫端會給；沒給就退回全局 fetch（不改變原本行為）。
    const doFetch = ctx.fetch ?? fetch;

    return {
      async decide(req: DecideRequest): Promise<DecideAnswer[]> {
        if (!baseUrl) throw new Error("決策模型的端點還沒設定（baseUrl）");
        const questions = Array.isArray(req?.questions) ? req.questions : [];
        if (questions.length === 0) return [];
        const headers: Record<string, string> = { "content-type": "application/json" };
        // 選填的金鑰：名字由這顆 Cube 的 `config.schema.json` 宣告。
        const apiKey = normalizeApiKey(ctx.secrets.apiKey);
        if (apiKey) headers.authorization = `Bearer ${apiKey}`;
        const res = await doFetch(`${baseUrl}/decide`, {
          method: "POST",
          headers,
          body: JSON.stringify({
            state: req.state,
            model: req.model || defaultModel,
            questions,
          }),
          signal: req?.signal,
        });
        if (!res.ok) {
          const detail = await res.text().catch(() => "");
          throw new Error(`decide ${res.status}: ${detail.slice(0, 300)}`);
        }
        const json = (await res.json()) as { answers?: RawAnswer[] };
        const answers = Array.isArray(json?.answers) ? json.answers : [];
        const byId = new Map(questions.map((question) => [String(question.id ?? ""), question]));
        return answers.map((answer): DecideAnswer => {
          const question = byId.get(String(answer?.id ?? ""));
          if (!question) throw new Error(`決策模型回了不存在的題號：${answer?.id}`);
          if (question.type === "noul") {
            const probability = Number(answer.probability);
            if (!Number.isFinite(probability)) throw new Error(`noul 題 ${question.id} 沒有 probability`);
            return { id: question.id, probability: Math.min(1, Math.max(0, probability)) };
          }
          if (question.type === "choice") {
            const choice = String(answer.choice ?? "");
            const probabilities =
              answer.probabilities && typeof answer.probabilities === "object"
                ? (answer.probabilities as Record<string, unknown>)
                : {};
            return {
              id: question.id,
              choice,
              probabilities,
              confidence: Number.isFinite(Number(answer.confidence))
                ? Number(answer.confidence)
                : undefined,
            };
          }
          const score = Number(answer.score);
          if (!Number.isFinite(score)) throw new Error(`score 題 ${question.id} 沒有 score`);
          return { id: question.id, score };
        });
      },
    };
  },

  /**
   * 資料庫那兩包 → 這顆 cube 看的形狀（`CubeModule.loadSetting`）。
   *
   * 只做「合併＋收斂」：端點去結尾斜線與誤貼的 `/decide`、金鑰去 `Bearer ` 前綴。
   * 設定頁的「目前設定」、`create()` 與每一條決策請求都吃這一份。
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
   * 平台那層已經擋掉型別、必填、`format: uri`；這裡只做**schema 說不出來**的兩件事：
   *
   * 1. **端點**帶了 `?query`／`#hash`（URI 合法，但接上 `/decide` 之後查詢字串會把
   *    路徑吃掉）。貼了完整路徑 `…/decide` **不擋**，`normalizeBaseUrl()` 收得掉。
   * 2. **金鑰**中間有空白／換行（複製到兩行）、或整格貼成網址（貼錯欄位）。
   *    金鑰是選填，空字串是合法的常態，所以空的就不放進 `secrets`。
   *
   * 回傳的 `data` 是**完整狀態**（不是差異），`apiKey` 只放 `secrets`。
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

    if (/\/decide\/?$/i.test(rawBaseUrl)) {
      ctx.log(`端點帶著 /decide 一起貼進來，已收斂成 ${normalizeBaseUrl(rawBaseUrl)}`);
    }

    const data: Record<string, unknown> = { ...values, baseUrl: normalizeBaseUrl(rawBaseUrl) };
    delete data.apiKey;
    const secrets: Record<string, string> = {};
    if (apiKey) secrets.apiKey = apiKey;
    return { ok: true, data, secrets };
  },
} satisfies CubeModule;
