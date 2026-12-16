/**
 * 介面語言的背景自動翻譯（v2.11.26；一次性預熱 v2.11.27）。
 *
 * `t()` 是同步的：缺 key 的那一次請求先回繁體中文原文，並把「這個語言缺這個
 * key」丟到這裡。這支把缺的 key 收一收、一批送進 `translation` 插槽（沒綁就用
 * 內建 Google，受 `translation.external` 開關控制），驗證通過才寫進
 * `data/locales/<locale>.json`。翻譯失敗或驗證不過不寫檔、保留原文，並記下
 * backoff；下一次有頁面用到時再試。
 *
 * ## 為什麼是背景，不是同步
 *
 * 一次頁面可能缺幾十條，若在請求裡等模型，頁面會從「看到一些中文」變成「整個
 * 卡住」。使用者的需求是「新語言慢慢長出來」，不是「第一次就完整」；所以缺的
 * 那次先 fallback，翻完之後下一次載入生效。
 *
 * ## 新語言的一次性預熱（v2.11.27）
 *
 * 新語言第一次出現時（啟動或語言插槽新增），`scheduleUiLocalePrewarm()` 會在
 * 背景把當下 `allUiKeys()` 缺的 key 全部排進去翻一次；完成後寫進
 * `data/locales/.prewarmed.json`，之後重啟不再重跑。平台升級後新增的 key 仍走
 * 「用到才補」的成長路徑；內建三語有完整出廠字典，不預熱。翻譯服務整批不可用
 * 時不記完成，下次啟動再試。
 *
 * ## 驗證（模型輸出是不可信字串）
 *
 * 自動譯文會直接被畫面輸出，所以只收：
 * - 原文的 `{name}` 佔位符一個不少、一個不多；
 * - 原文的 HTML 標籤（含屬性）原樣保留，翻譯不能自己加標籤或改掉 href；
 * - 外層空白（片段拼接用）一致、不是空字串、沒有 code fence、沒有控制字元。
 *
 * 不合格的那一條不寫，原文 fallback 留著；管理員仍可在後台人工覆寫。
 *
 * ## 什麼時候不翻
 *
 * - 原文語言 `zh-Hant`：沒有東西要翻。
 * - 語言插槽現在不支援這個語言：它可能是已被移除的語言。
 * - 這個 key 已經有人工／出廠／自動譯文：可能翻譯途中管理員剛補上。
 * - 同一個 key 剛失敗過：失敗有 backoff，不讓每次頁面請求都重打一次模型。
 *
 * @module
 */

import type { Deps } from "../config";
import {
  SOURCE_UI_LOCALE,
  allUiKeys,
  availableUiLocales,
  baseUiCatalog,
  hasUiTranslation,
  setMissingUiKeyHandler,
} from "../i18n";
import { TranslationUnavailableError, translateTexts } from "./translation";
import {
  configureUiTranslationStore,
  isUiLocalePrewarmed,
  markUiLocalePrewarmed,
  resetUiTranslationStoreForTests,
  saveAutoUiTranslations,
} from "./ui-translations";

/** 收了幾個缺 key 後等這麼久再開始翻，讓同一頁的缺 key 合併成一批。 */
const DRAIN_DELAY_MS = 25;

/** 一次送進平台翻譯服務的條數；服務自己還會切成每批 64。 */
const BATCH_SIZE = 32;

/** 翻譯服務不可用（沒綁且外部關掉、綁了壞掉）時的退避。 */
const UNAVAILABLE_BACKOFF_MS = 5 * 60 * 1000;

/** 模型回了不合格的字串時的退避；避免同一條每次請求都重打。 */
const INVALID_BACKOFF_MS = 6 * 60 * 60 * 1000;

let runtimeDeps: Deps | null = null;
let pending = new Map<string, Set<string>>();
let failedUntil = new Map<string, Map<string, number>>();
/**
 * 這一次「新語言一次性預熱」還剩哪些 key 要送。`failed` 代表途中翻譯服務出過
 * 錯（服務不可用或網路錯誤）；有錯就不寫完成記號，下次啟動再試。
 */
let prewarmTargets = new Map<string, { remaining: Set<string>; failed: boolean }>();
/** 這次程序已經排過預熱的語言；避免同一次啟動因為重複 trigger 又翻一次。 */
let prewarmAttempted = new Set<string>();
let drainTimer: ReturnType<typeof setTimeout> | null = null;
let drainPromise: Promise<void> | null = null;

const SOURCE_CATALOG = baseUiCatalog(SOURCE_UI_LOCALE);

function sourceText(key: string): string {
  return SOURCE_CATALOG && Object.prototype.hasOwnProperty.call(SOURCE_CATALOG, key)
    ? SOURCE_CATALOG[key]
    : key;
}

function pendingCount(): number {
  let count = 0;
  for (const keys of pending.values()) count += keys.size;
  return count;
}

function resetPrewarmState(): void {
  prewarmTargets = new Map();
  prewarmAttempted = new Set();
}

function markFailed(locale: string, key: string, ms: number): void {
  let byKey = failedUntil.get(locale);
  if (!byKey) {
    byKey = new Map();
    failedUntil.set(locale, byKey);
  }
  byKey.set(key, Date.now() + ms);
}

/**
 * 註冊執行期：載入補丁、設定 `t()` 的缺 key 通知者。
 *
 * `createApp()` 會呼叫；測試直接呼叫 route／view 時可以自己呼叫，或讓
 * `createApp()` 幫它做。`dataDir` 不存在的執行環境（部分單元測試）沒有補丁可寫，
 * 通知者會清掉，行為退回純出廠語言檔。
 */
export function configureUiTranslationRuntime(deps: Deps): void {
  runtimeDeps = deps;
  pending = new Map();
  failedUntil = new Map();
  resetPrewarmState();
  if (drainTimer) {
    clearTimeout(drainTimer);
    drainTimer = null;
  }
  configureUiTranslationStore(deps.config.paths?.dataDir ?? null);
  if (!deps.config.paths?.dataDir) {
    setMissingUiKeyHandler(null);
    return;
  }
  setMissingUiKeyHandler((locale, key) => reportMissing(locale, key));
}

function queueKey(locale: string, key: string): void {
  let keys = pending.get(locale);
  if (!keys) {
    keys = new Set();
    pending.set(locale, keys);
  }
  keys.add(key);
}

function reportMissing(locale: string, key: string): void {
  if (!runtimeDeps || locale === SOURCE_UI_LOCALE) return;
  if (!availableUiLocales().includes(locale)) return;
  const now = Date.now();
  const failed = failedUntil.get(locale);
  const until = failed?.get(key);
  if (until !== undefined) {
    if (until > now) return;
    failed?.delete(key);
  }
  queueKey(locale, key);
  scheduleDrain();
}

/**
 * 新出現的介面語言：在背景把當下整份 UI 字典送翻譯一次。
 *
 * 這是 v2.11.27 的「一次性預熱」：
 * - **只做一次**：完成後寫進 `data/locales/.prewarmed.json`，之後重啟不再重跑。
 * - **只做出廠檔沒有的語言**：內建三語有完整、版控的字典，skip。
 * - **只補當下缺的**：已有出廠／人工／自動譯文的 key 不送；失敗或模型回不合格
 *   的字串仍保留原文，之後真的被用到時照原本的缺 key 流程補。
 * - **翻譯服務當下不可用就不記完成**：下次啟動或語言設定再變動時可以再試。
 *
 * 不在請求路徑上：呼叫端（啟動、語言插槽變更）只負責排隊，不 await。
 */
export function scheduleUiLocalePrewarm(): void {
  const deps = runtimeDeps;
  if (!deps || !deps.config.paths?.dataDir) return;
  let queued = false;
  for (const locale of availableUiLocales()) {
    if (locale === SOURCE_UI_LOCALE) continue;
    if (baseUiCatalog(locale) !== null) continue;
    if (prewarmAttempted.has(locale) || isUiLocalePrewarmed(locale)) continue;
    prewarmAttempted.add(locale);
    const missing = allUiKeys().filter((key) => !hasUiTranslation(locale, key));
    if (missing.length === 0) {
      if (!markPrewarmed(locale)) prewarmAttempted.delete(locale);
      continue;
    }
    prewarmTargets.set(locale, { remaining: new Set(missing), failed: false });
    for (const key of missing) queueKey(locale, key);
    queued = true;
    console.log(`[i18n] ${locale}: 第一次出現，開始一次性預熱 ${missing.length} 條`);
  }
  if (queued) scheduleDrain();
}

function markPrewarmed(locale: string): boolean {
  try {
    markUiLocalePrewarmed(locale);
    console.log(`[i18n] ${locale}: 一次性預熱完成`);
    return true;
  } catch (error) {
    console.warn(`[i18n] ${locale}: 無法寫入預熱完成記號：${(error as Error).message}`);
    return false;
  }
}

function scheduleDrain(): void {
  if (drainTimer || drainPromise) return;
  drainTimer = setTimeout(() => {
    drainTimer = null;
    void drainUiTranslations();
  }, DRAIN_DELAY_MS);
  // 背景翻譯不該讓一個已經做完工作的測試／程序離不開；正式服務有 HTTP server
  // 在跑，不差這個 timer。
  (drainTimer as { unref?: () => void }).unref?.();
}

/** 取出下一個語言的一批 key；已經不可用或已有人工／出廠譯文的就丟掉。 */
function takeBatch(): { locale: string; keys: string[] } | null {
  for (const [locale, keys] of pending) {
    if (keys.size === 0) {
      pending.delete(locale);
      continue;
    }
    if (locale === SOURCE_UI_LOCALE || !availableUiLocales().includes(locale)) {
      pending.delete(locale);
      prewarmTargets.delete(locale);
      continue;
    }
    const target = prewarmTargets.get(locale);
    const batch: string[] = [];
    for (const key of keys) {
      if (hasUiTranslation(locale, key)) {
        keys.delete(key);
        target?.remaining.delete(key);
        continue;
      }
      batch.push(key);
      keys.delete(key);
      target?.remaining.delete(key);
      if (batch.length >= BATCH_SIZE) break;
    }
    if (keys.size === 0) pending.delete(locale);
    if (batch.length > 0) return { locale, keys: batch };
  }
  return null;
}

/**
 * 把排隊中的缺 key 送到翻譯服務；一次處理一批，直到佇列空。
 *
 * 失敗的 key 會移出佇列並進 backoff。背景翻譯不在請求路徑上，所以這裡的原則
 * 是「不吵、不無限重試」：下一次真的有人用到這個 key 時才會再進來。
 */
async function drainUiTranslations(): Promise<void> {
  if (drainPromise) return drainPromise;
  drainPromise = (async () => {
    for (;;) {
      const deps = runtimeDeps;
      if (!deps) {
        pending.clear();
        prewarmTargets.clear();
        return;
      }
      const next = takeBatch();
      if (!next) {
        settlePrewarmTargets();
        return;
      }
      const { locale, keys } = next;
      const target = prewarmTargets.get(locale);
      try {
        const sources = keys.map(sourceText);
        const result = await translateTexts(deps, { texts: sources, to: locale });
        const accepted: Record<string, string> = {};
        for (let index = 0; index < keys.length; index++) {
          const key = keys[index] ?? "";
          const source = sources[index] ?? key;
          const translated = result.translations[index];
          if (typeof translated === "string" && isValidUiTranslation(source, translated)) {
            accepted[key] = translated;
          } else {
            markFailed(locale, key, INVALID_BACKOFF_MS);
            console.warn(
              `[i18n] ${locale}: 自動翻譯不合格，保留原文：${JSON.stringify(key).slice(0, 120)}`,
            );
          }
        }
        if (Object.keys(accepted).length > 0) {
          saveAutoUiTranslations(locale, accepted);
          console.log(
            `[i18n] ${locale}: 自動補 ${Object.keys(accepted).length}/${keys.length} 條（${result.engine}）`,
          );
        }
      } catch (error) {
        const unavailable = error instanceof TranslationUnavailableError;
        const backoff = unavailable ? UNAVAILABLE_BACKOFF_MS : UNAVAILABLE_BACKOFF_MS;
        for (const key of keys) markFailed(locale, key, backoff);
        if (target) {
          target.failed = true;
          // 一整批都連不上翻譯服務時，剩下的批次也一樣；丟掉這個語言的佇列，
          // 不要為了幾千條 key 重複打同一個失敗。
          if (unavailable) {
            pending.delete(locale);
            target.remaining.clear();
          }
        }
        console.warn(
          `[i18n] ${locale}: 背景翻譯失敗，保留原文（${keys.length} 條）：${(error as Error).message}`,
        );
      }
    }
  })().finally(() => {
    drainPromise = null;
  });
  return drainPromise;
}

/**
 * 佇列清空後收尾：把「當下缺的 key 都送過一遍」的語言記成完成。
 *
 * 個別 key 被模型回不合格是品質問題，仍算送過（之後有人用到時照 backoff 再試；
 * 管理員也可以在後台人工覆寫）。只有整批服務失敗（`target.failed`）才不記完成，
 * 讓下次啟動還有機會補齊。
 */
function settlePrewarmTargets(): void {
  for (const [locale, target] of [...prewarmTargets]) {
    if (target.remaining.size > 0) {
      // 佇列已空但還有 key 沒被處理：通常是語言被移除了。不記完成，留給下次。
      prewarmTargets.delete(locale);
      continue;
    }
    if (target.failed) {
      console.warn(`[i18n] ${locale}: 一次性預熱失敗，下次啟動再試；缺的字仍會在使用時補`);
    } else if (!markPrewarmed(locale)) {
      prewarmAttempted.delete(locale);
    }
    prewarmTargets.delete(locale);
  }
}

/** 測試用：不要等 timer，直接把目前排隊的缺 key 翻完。 */
export async function flushUiTranslationQueueForTests(): Promise<void> {
  if (drainTimer) {
    clearTimeout(drainTimer);
    drainTimer = null;
  }
  for (let i = 0; i < 1000; i++) {
    if (pendingCount() === 0) return;
    await drainUiTranslations();
  }
}

/** 測試用：停掉 timer、清空佇列與補丁記憶體（不刪磁碟上的檔案）。 */
export function resetUiTranslationRuntimeForTests(): void {
  if (drainTimer) {
    clearTimeout(drainTimer);
    drainTimer = null;
  }
  runtimeDeps = null;
  pending = new Map();
  failedUntil = new Map();
  resetPrewarmState();
  drainPromise = null;
  setMissingUiKeyHandler(null);
  resetUiTranslationStoreForTests();
}

function tagsOf(text: string): string[] {
  // 連 `<script>` 這種不在排版白名單裡的標籤也要抓：模型自己加一個就是危險，
  // 不能只比對「我們認得的」那幾個。`<版本>` 這種文字（`<` 後面不是英文字母）
  // 不是標籤，不在此列。
  const htmlTags = /<\/?[A-Za-z][A-Za-z0-9-]*(?:\s[^<>]*?)?\/?>/g;
  return [...text.matchAll(htmlTags)].map((match) => match[0].replace(/\s+/g, " ").trim()).sort();
}

function placeholdersOf(text: string): string[] {
  return [...text.matchAll(/\{[A-Za-z0-9_]+\}/g)].map((match) => match[0]).sort();
}

/**
 * 自動翻譯的收件閘。回傳 true 才寫檔。
 *
 * 這裡刻意比 `i18n.test` 對出廠語言檔的檢查更嚴：出廠檔是人審過、版控的，
 * 自動翻譯是模型輸出；加標籤、改屬性或丟 placeholder 都可能變成 XSS／壞畫面。
 */
export function isValidUiTranslation(source: string, translated: string): boolean {
  if (typeof translated !== "string") return false;
  if (!translated.trim()) return false;
  if (taggedContainingControl(translated)) return false;
  if (!source.includes("```") && translated.includes("```")) return false;

  const lead = (text: string): string => (text.match(/^\s*/) ?? [""])[0];
  const trail = (text: string): string => (text.match(/\s*$/) ?? [""])[0];
  if (lead(source) !== lead(translated)) return false;
  if (trail(source) !== trail(translated)) return false;

  if (JSON.stringify(placeholdersOf(source)) !== JSON.stringify(placeholdersOf(translated))) {
    return false;
  }
  if (JSON.stringify(tagsOf(source)) !== JSON.stringify(tagsOf(translated))) return false;
  return true;
}

function taggedContainingControl(text: string): boolean {
  // 允許 tab、LF、CR；其他 C0 控制字元與 DEL 一律拒絕。模型不該把這些塞進 UI。
  return /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(text);
}
