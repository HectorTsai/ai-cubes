/**
 * 介面字串的多語言層。
 *
 * ## 出廠語言檔＋執行期補丁
 *
 * 按鈕、標題、提示這些**固定文案**仍然是語言檔：翻一次就穩定，不能每次請求再
 * 問一次翻譯引擎（又慢、又可能不同、測試也無法比對）。差別在 v2.11.26 之後，
 * 語言檔有兩層：
 *
 * 1. **出廠語言檔**：`src/locales/{zh-Hant,en,zh-Hans}.json`，版控、由
 *    `i18n.test` 要求 key 齊全。它們是程式的一部分，不是這台機器的狀態。
 * 2. **執行期補丁**：`data/locales/<locale>.json`（自動翻譯）與
 *    `data/locales/overrides/<locale>.json`（後台人工覆寫）。語言插槽新增語言、
 *    平台升級多出新 key 時，缺的 string 會在使用時送翻譯、寫進補丁，語言檔就
 *    這樣慢慢長出來。補丁的檔案與查表在 `services/ui-translations.ts`。
 *
 * 查表順序是 **人工覆寫 → 出廠 → 自動補丁 → 繁體中文原文**。人工改的永遠優先，
 * 自動翻譯只補沒有出廠與人工譯文的 key。`t()` 本身是同步的：缺 key 的那次請求
 * 先回原文，並把缺的 key 回報給 `services/ui-translation-runtime.ts`；翻譯在背景
 * 做完、寫檔後，下一次載入才看得到。
 *
 * ## Key 的形式
 *
 * 用**繁體中文原文**當 key（`t("總覽")`）。這麼做的理由很實際：畫面文案本來
 * 就是中文，不必再維護一份語意 ID；繁體中文的語言檔因此是「key → 自己」。
 * 新增一個字串＝原始碼裡多一次 `t()`，再補進三份出廠語言檔（自動補丁是給
 * 新語言與漏掉的 key 用的安全網，不是讓開發者不補出廠檔）。
 *
 * 插值用 `{name}`（例如確認對話框的 `刪除 {name}？`）。沒有傳 `vars` 時整串
 * 原樣保留，所以文案裡剛好有 `{ }` 也不會被吃掉。空字串是**合法翻譯**（英文
 * 不需要量詞時就是空的）；只有「檔案沒有這個 key」才 fallback。
 *
 * ## 為什麼用 AsyncLocalStorage
 *
 * `layout()`、`landingPage()`、各頁的渲染函式都是同步的，而且幾十個 view 都在
 * 呼叫樹上。把 locale 一路當參數往下傳會改掉幾十個簽名（與幾百個測試呼叫端），
 * 但 locale 本質上只是「這個請求的環境」。所以 locale middleware 把協商結果放進
 * `AsyncLocalStorage`，`t()` 與 `currentLocale()` 從那裡讀；沒有請求環境（單元
 * 測試直接呼叫 view）時退回站台預設語言。
 *
 * ## 跟語言插槽的關係
 *
 * 「這台介面有哪些語言」由語言插槽的 `supportedLocales` 快照決定（見
 * `services/locale.ts`）；**不再要求該語言先有出廠語言檔**。插槽說有 `ja`，
 * 選單就會出現 `ja`，第一次使用時缺的字由補丁補上。內建三語（沒綁插槽時的
 * 預設）仍然有完整出廠檔。這條界線的完整理由見應用層規劃書 §4.14。
 *
 * 動態內容（Cube 名稱／描述、使用者輸入、模型輸出、翻譯插槽回來的文字）不在
 * 這裡；那條走翻譯快取（§4.13）。`t()` 只管平台固定 UI 的 key。
 *
 * @module
 */

import { AsyncLocalStorage } from "node:async_hooks";
import { negotiateLocale, normalizeLocale, normalizeLocales } from "@aicubes/shared";
import { currentPlatformSettings } from "./services/platform-settings";
import {
  allUiOverlayKeys,
  getAutoUiTranslation,
  getManualUiTranslation,
} from "./services/ui-translations";
import en from "./locales/en.json";
import zhHans from "./locales/zh-Hans.json";
import zhHant from "./locales/zh-Hant.json";
import clientKeys from "./locales/client-keys.json";

/** 出廠就有的三個介面語言；沒綁語言插槽時退回這三個。 */
export const BUILTIN_UI_LOCALES = ["zh-Hant", "en", "zh-Hans"] as const;

export type BuiltinUiLocale = (typeof BUILTIN_UI_LOCALES)[number];

/** 介面語言碼（BCP-47）。可能是語言插槽新增、沒有出廠語言檔的語言。 */
export type UiLocale = string;

/** 翻譯的原文語言；`zh-Hant` 是 key 的來源，不需要自動翻譯。 */
export const SOURCE_UI_LOCALE: BuiltinUiLocale = "zh-Hant";

/** 語言切換選單用的名字；新語言用 `Intl.DisplayNames` 取它自己的名字。 */
const BUILTIN_UI_LOCALE_NAMES: Record<string, string> = {
  "zh-Hant": "繁體中文",
  en: "English",
  "zh-Hans": "简体中文",
};

/** 使用者自己選過的語言放在這個 cookie（比 `Accept-Language` 優先）。 */
export const LOCALE_COOKIE = "cf_locale";

const MESSAGES: Record<BuiltinUiLocale, Record<string, string>> = {
  "zh-Hant": zhHant as Record<string, string>,
  en: en as Record<string, string>,
  "zh-Hans": zhHans as Record<string, string>,
};

/**
 * 內嵌 script 會用到的 key（`__t("...")`）。原始碼裡的 script 是字串，不能在
 * 執行期自動列舉，所以由語言表的 `client-keys.json` 這份清單釘住；`i18n.test.ts`
 * 會檢查它跟原始碼裡的 `__t()` 一致。只送這一批給瀏覽器，不必把整份介面字典
 * （兩千多條）塞進每一頁。
 */
const CLIENT_KEY_SET = new Set((clientKeys as string[]).map(String));

function baseMessages(locale: string): Record<string, string> | undefined {
  return (MESSAGES as Record<string, Record<string, string>>)[locale];
}

/** 出廠語言檔（只有內建三語有）。管理頁用來顯示「出廠」譯文。 */
export function baseUiCatalog(locale: string): Record<string, string> | null {
  return baseMessages(locale) ?? null;
}

/** 取這個語言自己會顯示的名字；沒有 `Intl` 資料時退回語言碼。 */
export function uiLocaleName(tag: string): string {
  const normalized = normalizeLocale(tag) ?? tag;
  const builtin = BUILTIN_UI_LOCALE_NAMES[normalized];
  if (builtin) return builtin;
  try {
    const name = new Intl.DisplayNames([normalized], { type: "language" }).of(normalized);
    if (name) return name;
  } catch {
    // 舊執行環境或壞掉的語言碼：下面的 fallback 還有一個可讀的值。
  }
  return normalized;
}

function sourceMessage(key: string): string {
  const source = MESSAGES[SOURCE_UI_LOCALE];
  return Object.prototype.hasOwnProperty.call(source, key) ? source[key] : key;
}

/** 人工 → 出廠 → 自動；都沒有回 `undefined`。這支不 fallback 到原文。 */
function localizedMessage(locale: string, key: string): string | undefined {
  const manual = getManualUiTranslation(locale, key);
  if (manual !== undefined) return manual;
  const base = baseMessages(locale);
  if (base && Object.prototype.hasOwnProperty.call(base, key)) return base[key];
  return getAutoUiTranslation(locale, key);
}

/** 這個 key 在這個語言目前的譯文是從哪一層來的（管理頁用）。 */
export type UiMessageSource = "manual" | "base" | "auto" | "missing";

export function uiMessageSource(locale: string, key: string): UiMessageSource {
  if (getManualUiTranslation(locale, key) !== undefined) return "manual";
  const base = baseMessages(locale);
  if (base && Object.prototype.hasOwnProperty.call(base, key)) return "base";
  if (getAutoUiTranslation(locale, key) !== undefined) return "auto";
  return "missing";
}

/** 這個 key 在這個語言有沒有任何譯文（人工／出廠／自動）。 */
export function hasUiTranslation(locale: string, key: string): boolean {
  return localizedMessage(locale, key) !== undefined;
}

/** 翻譯服務會用到的 key 清單：出廠三語的聯集，再加上補丁裡出現過的 key。 */
export function allUiKeys(): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (key: string): void => {
    if (seen.has(key)) return;
    seen.add(key);
    out.push(key);
  };
  for (const locale of BUILTIN_UI_LOCALES) {
    for (const key of Object.keys(MESSAGES[locale])) add(key);
  }
  for (const key of CLIENT_KEY_SET) add(key);
  for (const key of allUiOverlayKeys()) add(key);
  return out;
}

/** 缺 key 時的通知者（由 `services/ui-translation-runtime.ts` 設定）。 */
export type MissingUiKeyHandler = (locale: string, key: string) => void;

let missingUiKeyHandler: MissingUiKeyHandler | null = null;

/**
 * 註冊「這個語言缺這個 key」的通知者。傳 `null` 取消（測試與關機用）。
 *
 * `t()` 不能 await，所以這裡只回報；真正的翻譯與寫檔是背景工作。沒有註冊
 * （單元測試直接呼叫 view、尚未 setup）時就只是 fallback，行為與以前一樣。
 */
export function setMissingUiKeyHandler(handler: MissingUiKeyHandler | null): void {
  missingUiKeyHandler = handler;
}

function reportMissing(locale: string, key: string): void {
  if (!missingUiKeyHandler || locale === SOURCE_UI_LOCALE || !key) return;
  try {
    missingUiKeyHandler(locale, key);
  } catch (error) {
    // 通知者只是背景翻譯的入口；它壞掉不該讓這一頁變 500。
    console.warn("[i18n] 回報缺少翻譯失敗：", (error as Error).message);
  }
}

/** 是不是一個形狀正確的 BCP-47 語言碼（不代表這台支援它）。 */
export function isUiLocale(value: unknown): value is UiLocale {
  return typeof value === "string" && normalizeLocale(value) === value;
}

const requestLocale = new AsyncLocalStorage<string>();

/** 在一個「這個請求用這個語言」的環境裡執行（locale middleware 用）。 */
export function runWithLocale<T>(locale: string, fn: () => T): T {
  return requestLocale.run(normalizeLocale(locale) ?? SOURCE_UI_LOCALE, fn);
}

/** 這個請求的語言；不在請求環境裡（測試、開機）就用站台預設。 */
export function currentLocale(): UiLocale {
  const fromRequest = requestLocale.getStore();
  if (fromRequest) return fromRequest;
  return defaultUiLocale();
}

/**
 * 這台現在真的能選的介面語言。
 *
 * **由語言插槽的快照決定，不再跟出廠語言檔取交集**（v2.11.26）。沒有語言檔的
 * 新語言一樣可以選；缺的字由執行期補丁補。沒綁插槽時快照退回內建三語。
 */
export function availableUiLocales(): UiLocale[] {
  const supported = normalizeLocales(currentPlatformSettings().supportedLocales);
  return supported.length > 0 ? supported : [...BUILTIN_UI_LOCALES];
}

/** 這台介面的預設語言：站台預設在可用清單裡就用它，否則退回第一個可用語言。 */
export function defaultUiLocale(): UiLocale {
  const available = availableUiLocales();
  const wanted = normalizeLocale(currentPlatformSettings().defaultLocale);
  if (wanted && available.includes(wanted)) return wanted;
  return available[0] ?? SOURCE_UI_LOCALE;
}

/**
 * 這個請求該用哪個介面語言。
 *
 * 優先序沿用 `negotiateLocale()`：cookie（明確選過）→ `Accept-Language` →
 * 站台預設。差別只在候選清單是語言插槽宣告的語言，而不是「出廠有檔案」的語言。
 */
export function resolveRequestLocale(input: {
  cookie?: string | null;
  acceptLanguage?: string | null;
}): UiLocale {
  const available = availableUiLocales();
  const negotiated = negotiateLocale({
    cookie: input.cookie,
    acceptLanguage: input.acceptLanguage,
    supported: available,
    fallback: defaultUiLocale(),
  });
  return normalizeLocale(negotiated) ?? defaultUiLocale();
}

/**
 * 查表取字串。
 *
 * 語言檔缺 key 時退回繁體中文原文（也就是 key 本身），而不是讓畫面出現
 * `undefined`；這是「翻譯漏了一條」時最不傷的失敗方式。同時把缺的 key 回報給
 * 背景翻譯；那一次請求仍然顯示原文。
 */
export function t(key: string, vars?: Record<string, string | number>): string {
  const locale = currentLocale();
  let message = localizedMessage(locale, key);
  if (message === undefined) {
    reportMissing(locale, key);
    message = sourceMessage(key);
  }
  if (vars) {
    message = message.replace(/\{([A-Za-z0-9_]+)\}/g, (match, name: string) =>
      Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : match,
    );
  }
  return message;
}

/**
 * 給瀏覽器端用的字典與 `window.__t()`。
 *
 * 內嵌在 `<script>` 裡的舊程式（模型挑選、密碼確認、對話面板…）不能直接呼叫
 * 伺服器的 `t()`；它們在瀏覽器跑，所以另外給一份只含用到的 key 的字典。內容是
 * JSON，`<` 一律跳脫，避免字串裡的標籤提早結束 script。
 *
 * 沒翻到的 client key 一樣回報背景翻譯；這個請求拿到的是原文，下一次載入才換。
 */
export function clientI18nSource(locale: UiLocale = currentLocale()): string {
  const normalized = normalizeLocale(locale) ?? currentLocale();
  const table: Record<string, string> = {};
  for (const key of CLIENT_KEY_SET) {
    const localized = localizedMessage(normalized, key);
    if (localized !== undefined) {
      table[key] = localized;
    } else {
      reportMissing(normalized, key);
      table[key] = sourceMessage(key);
    }
  }
  const json = JSON.stringify(table)
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
  return `window.__I18N__ = ${json};
window.__t = function (key) {
  var table = window.__I18N__ || {};
  return Object.prototype.hasOwnProperty.call(table, key) ? table[key] : key;
};`;
}
