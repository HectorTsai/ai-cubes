/**
 * Google 翻譯（`translate_a/single`）：**參考譯文產生器**。
 *
 * ## 這支是做什麼用的
 *
 * 題庫要「慢慢加題、加語言」，就需要一個能覆蓋 200+ 語言的來源產生參考譯文 Z。
 * Google 的翻譯端點涵蓋 249 種語言（含 `haw`、`nso`、`yue` 這些官方 Cloud
 * Translation API 未必有的），實測 40 個語言並發 1.4 秒、零失敗，所以拿它當
 * **產生 Z 的工具**。它**不是裁判**：裁判要能說明理由、要能被檢驗，那是另一件事。
 *
 * ## 三個刻意的設計
 *
 * 1. **不帶 `tk`**。舊的實作要先抓 `translate.google.com` 首頁、用頁面上的 `tkk`
 *    算 token。實測（2026-12）首頁已經沒有 `tkk` 了，而**不帶 `tk` 一樣翻得動**
 *    （`client=gtx` 不看它）：帶 tk 的版本 300–2500ms，不帶 23–60ms。留著只是
 *    每句多抓一次 3MB 首頁。
 * 2. **失敗一律 throw**。翻譯工具可以把原文當 fallback 回傳；**測試平台不行** ——
 *    那會讓「Google 掛掉」變成「模型的譯文就是原文」，然後被安安靜靜記成分數。
 * 3. **快取 ＋ 併發上限 ＋ 重試**。出題校準是一次性的批次工作：同一句會對很多
 *    語言各打一次，重跑一次就重打一輪。快取擋重複、併發上限擋限流、重試擋偶發 429。
 *
 * ## 不是官方 API
 *
 * 這是 `translate.google.com` 的公開端點，違反 Google ToS、沒有 SLA、隨時可能失效。
 * 所以它必須是**可替換的一支服務**，不能長進核心：呼叫端只認
 * {@link translateText} 的形狀，要換 DeepL／NLLB 時不必動呼叫端。
 *
 * @module
 */

/** 端點：`client=gtx` 是網頁版翻譯用的那一個，不需要 API key。 */
const GOOGLE_TRANSLATE_ENDPOINT = "https://translate.google.com/translate_a/single";

/**
 * 網頁版的 User-Agent。少了它 Google 會回 403 或一個要你開 JS 的頁面。
 *
 * 這裡是**故意**偽裝成瀏覽器：這個端點本來就是給網頁用的，不是 API。
 */
const BROWSER_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
} as const;

/** 單次請求的上限。實測 40 個語言並發最慢 1.4 秒，20 秒留給慢網路。 */
const DEFAULT_TIMEOUT_MS = 20_000;

/** 快取存活時間：同一次校準會重複問同一句。 */
const CACHE_TTL_MS = 60 * 60 * 1000;

/** 快取上限，超過就丟最舊的（不是 LRU，批次工作不需要那麼精細）。 */
const CACHE_MAX = 512;

/** 同時最多幾個請求。40 並發實測沒被擋，但那是幸運；留一點餘裕給長期使用。 */
const MAX_CONCURRENT = 4;

/** 重試幾次（不含第一次）。 */
const MAX_RETRIES = 2;

/** 這些狀態碼值得等一下再試；400／404 這種重試一百次也一樣。 */
const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504]);

/**
 * 平台用的語言碼（BCP-47）→ Google 用的語言碼。
 *
 * 只列**真的不一樣**的：`zh-Hant` 在 Google 是 `zh-TW`、`zh-Hans` 是 `zh-CN`；
 * 其餘（`en`、`ja`、`haw`…）兩邊一樣，直接轉小寫送過去。
 */
const LANGUAGE_ALIASES: Record<string, string> = {
  "zh-hant": "zh-TW",
  "zh-tw": "zh-TW",
  "zh-hk": "zh-TW",
  "zh-hans": "zh-CN",
  "zh-cn": "zh-CN",
  "zh-sg": "zh-CN",
  "zh": "zh-CN",
  "pt-br": "pt",
  "pt-pt": "pt",
  iw: "he",
  in: "id",
  ji: "yi",
  jw: "jv",
  mo: "ro",
  nb: "no",
  tl: "tl",
};

/** 呼叫端要的形狀：原文、目標語言、（可選）來源語言。 */
export interface TranslateRequest {
  /** 要翻的文字。空白或只有空白會被擋下，不送請求。 */
  text: string;
  /** 目標語言（BCP-47，例如 `zh-Hant`、`en`、`haw`）。 */
  target: string;
  /** 來源語言；不給就讓 Google 自己偵測。 */
  source?: string;
  /** 單次請求逾時（毫秒）。 */
  timeoutMs?: number;
}

/** 成功的結果。`detected` 是 Google 偵測到的來源語言（沒給 `source` 時才有意義）。 */
export interface TranslateResult {
  /** 譯文。 */
  text: string;
  /** Google 偵測／回報的來源語言碼。 */
  detected?: string;
  /** 這次是從快取拿的（呼叫端可以用來算「真的打了幾個請求」）。 */
  cached: boolean;
}

/** 翻譯失敗。理由放在 `message`，HTTP 狀態碼放在 `status`（不是 HTTP 錯誤時沒有）。 */
export class TranslationError extends Error {
  readonly status?: number;

  constructor(message: string, status?: number) {
    super(message);
    this.name = "TranslationError";
    this.status = status;
  }
}

/**
 * BCP-47 → Google 語言碼。認不得的一律轉小寫原樣送出（Google 會回 400，訊息會說明）。
 */
export function googleLanguageCode(language: string): string {
  const trimmed = language.trim();
  if (!trimmed) throw new TranslationError("沒有指定語言");
  const lower = trimmed.toLowerCase();
  return LANGUAGE_ALIASES[lower] ?? trimmed;
}

/** 快取：key 是「來源｜目標｜原文」。 */
const cache = new Map<string, { text: string; detected?: string; at: number }>();

/** 測試與「重新校準」用：把快取清空。 */
export function clearTranslationCache(): void {
  cache.clear();
}

function readCache(key: string): { text: string; detected?: string } | undefined {
  const hit = cache.get(key);
  if (!hit) return undefined;
  if (Date.now() - hit.at > CACHE_TTL_MS) {
    cache.delete(key);
    return undefined;
  }
  return { text: hit.text, detected: hit.detected };
}

function writeCache(key: string, value: { text: string; detected?: string }): void {
  // Map 的插入順序就是淘汰順序：滿了就先丟最早寫進去的。
  if (cache.size >= CACHE_MAX) {
    const oldest = cache.keys().next();
    if (!oldest.done) cache.delete(oldest.value);
  }
  cache.set(key, { ...value, at: Date.now() });
}

/** 併發閘門：排隊等一個位子，跑完一定還回去（throw 也一樣）。 */
let running = 0;
const waiting: Array<() => void> = [];

async function withSlot<T>(task: () => Promise<T>): Promise<T> {
  if (running >= MAX_CONCURRENT) {
    await new Promise<void>((resolve) => waiting.push(resolve));
  }
  running += 1;
  try {
    return await task();
  } finally {
    running -= 1;
    const next = waiting.shift();
    if (next) next();
  }
}

/** 把一段時間的請求組出來。 */
function buildUrl(request: TranslateRequest, source: string): URL {
  const url = new URL(GOOGLE_TRANSLATE_ENDPOINT);
  url.searchParams.set("client", "gtx");
  url.searchParams.set("sl", source);
  url.searchParams.set("tl", googleLanguageCode(request.target));
  url.searchParams.set("dt", "t");
  url.searchParams.set("ie", "UTF-8");
  url.searchParams.set("oe", "UTF-8");
  url.searchParams.set("q", request.text);
  return url;
}

/**
 * 解析 `translate_a/single` 的回應：`[[[譯文段, 原文, …], …], …]`。
 *
 * 一次翻譯會被切成很多段（句子、換行），要**照順序接起來**；只取 `body[0][0]`
 * 會把多句翻成第一句。
 */
function parseTranslation(body: unknown): { text: string; detected?: string } {
  if (!Array.isArray(body) || !Array.isArray(body[0])) {
    throw new TranslationError("Google 翻譯回應格式不正確（不是預期的陣列）");
  }
  let text = "";
  for (const segment of body[0] as unknown[]) {
    if (Array.isArray(segment) && typeof segment[0] === "string") text += segment[0];
  }
  if (!text.trim()) throw new TranslationError("Google 翻譯回應是空的");
  const detected = typeof (body as unknown[])[2] === "string" ? ((body as unknown[])[2] as string) : undefined;
  return { text, detected };
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError");
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 打一次端點（不重試、不快取）。 */
async function requestOnce(
  request: TranslateRequest,
  source: string,
): Promise<{ text: string; detected?: string }> {
  const timeoutMs = request.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const url = buildUrl(request, source);

  let response: Response;
  try {
    response = await fetch(url, {
      headers: BROWSER_HEADERS,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    if (isAbortError(error)) throw new TranslationError(`Google 翻譯逾時（${timeoutMs}ms）`);
    throw new TranslationError(`Google 翻譯連線失敗：${messageOf(error)}`);
  }

  if (!response.ok) {
    throw new TranslationError(`Google 翻譯請求失敗（HTTP ${response.status}）`, response.status);
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new TranslationError("Google 翻譯回應不是 JSON");
  }
  return parseTranslation(body);
}

/**
 * 翻一段文字。
 *
 * - 成功回 {@link TranslateResult}；**失敗一律 throw {@link TranslationError}**。
 * - `source` 給了而且與 `target` 相同時直接回原文，不送請求（Google 也是這樣）。
 * - 重試只針對「可能是暫時的」：逾時、連線失敗、429、5xx。
 */
export async function translateText(request: TranslateRequest): Promise<TranslateResult> {
  const text = request.text ?? "";
  if (!text.trim()) throw new TranslationError("沒有要翻的文字");

  const source = request.source ? googleLanguageCode(request.source) : "auto";
  const target = googleLanguageCode(request.target);
  if (source !== "auto" && source === target) {
    return { text, detected: source, cached: false };
  }

  const key = `${source}|${target}|${text}`;
  const hit = readCache(key);
  if (hit) return { ...hit, cached: true };

  let lastError: unknown;
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt += 1) {
    try {
      const result = await withSlot(() => requestOnce(request, source));
      writeCache(key, result);
      return { ...result, cached: false };
    } catch (error) {
      lastError = error;
      const retryable =
        error instanceof TranslationError &&
        (error.status === undefined || RETRYABLE_STATUS.has(error.status));
      if (!retryable || attempt === MAX_RETRIES) break;
      // 300ms、900ms：夠短，批次工作不會等太久。
      await sleep(300 * (attempt + 1) * (attempt + 1));
    }
  }

  if (lastError instanceof TranslationError) throw lastError;
  throw new TranslationError(`Google 翻譯失敗：${messageOf(lastError)}`);
}

/**
 * 一次翻成多個語言（出題校準用）。
 *
 * 走 {@link translateText}，所以共用快取與併發上限。**不要**用 `Promise.all` 直接
 * 打 200 個語言：這裡會排隊，而且失敗只影響那一個語言，不會整批炸掉。
 */
export async function translateToMany(
  text: string,
  targets: readonly string[],
  options: { source?: string; timeoutMs?: number } = {},
): Promise<Array<{ target: string; text?: string; error?: string }>> {
  return Promise.all(
    targets.map(async (target) => {
      try {
        const result = await translateText({ text, target, ...options });
        return { target, text: result.text };
      } catch (error) {
        return { target, error: messageOf(error) };
      }
    }),
  );
}
