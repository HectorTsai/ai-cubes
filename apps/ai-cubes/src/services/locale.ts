/**
 * 語言插槽的執行期：**平台這一側**（`<html lang>`、`Accept-Language` 協商、
 * 後台的介面語言設定都走這裡）。
 *
 * ## 為什麼語言是插槽
 *
 * 使用者定案的形狀（2026-12-08）：
 *
 * - 有語言插槽 → 有 API 可以讀預設語言與支援清單、設定預設、增加／移除語言；
 * - 沒安裝插槽 → 沒有相關 API；
 * - 沒綁定 Cube → API 調用會失敗；
 * - 綁定 Cube → API 調用會得到對應的結果。
 *
 * 所以「這台有哪些介面語言」是**那顆 Cube 的狀態**，不是平台的另一張設定表。
 * 官方實作（`official.locale.basic`）把它存在 `data/locale/config.json`；第三方
 * 要從別的地方算出來（例如跟著翻譯引擎的語言清單走）也完全合法。
 *
 * ## 平台為什麼還留一份快照
 *
 * `layout()`／`landingPage()`／`errorPage()` 是同步函式，翻譯與介面語言的協商
 * 也在請求路徑上：不可能每個請求都載入一次 Cube。所以 `site.default_locale`
 * 與 `site.supported_locales` 留著，角色改成**快照**（跟翻譯的 `translations`
 * 表同一個意思）：
 *
 * | 時機 | 做什麼 |
 * | --- | --- |
 * | 開機 | `refreshLocaleFromSlot()`：有綁定就問 Cube，沒綁定就回到內建三語（預設 `zh-Hant`） |
 * | 綁定／解綁／換版 | `reloadPlatformSlot("locale")` 再跑一次 |
 * | 後台改設定 | `changeLocale()` 呼叫 Cube 的方法，成功的回應就是新快照 |
 *
 * **Cube 讀不到時不清快照**：那顆 Cube 只是暫時壞了，上一次的答案仍然是最好的
 * 猜測（而且介面字串本來就還是那個語言）。只有「確定沒有綁定」才退回內建預設 ——
 * 這兩種狀況不能混在一起，否則一次重啟失敗就會把使用者的語言設定吃掉。
 *
 * ## 跟翻譯插槽的界線
 *
 * `locale` 管的是「**介面**有哪些語言、預設是哪一個」；`translation` 管的是
 * 「把一段文字翻成哪個語言」（兩百多種）。增加一個介面語言**不會**讓按鈕變成
 * 那個語言，它只是允許 `Accept-Language` 協商到它 —— 這件事在後台寫明白。
 *
 * @module
 */

import { getBinding, getInstallation, getSlot } from "@aicubes/kernel";
import {
  DEFAULT_LOCALE,
  localeListSchema,
  localeSchema,
  LOCALE_SLOT_API_VERSION,
} from "@aicubes/shared";
import type { Deps } from "../config";
import { resetLocaleSettings, saveLocaleSettings } from "./platform-settings";
import { loadSlotCube } from "./slot-cube";
import { scheduleUiLocalePrewarm } from "./ui-translation-runtime";

/** 插槽 key。跟 `cubes/resources/official/slot.locale.json` 的 `key` 是同一個字。 */
export const LOCALE_SLOT = "locale";

/**
 * 語言 API 現在不可用：插槽沒裝、沒綁，或綁了但載不起來。
 *
 * 呼叫端要分得出來「這台沒有這個能力」（設定問題）與「這次呼叫失敗」（可以
 * 重試）。這一點跟 `TranslationUnavailableError` 同一個形狀。
 */
export class LocaleUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LocaleUnavailableError";
  }
}

/** 語言插槽現在的狀態（後台設定頁用它決定要畫表單還是說明）。 */
export interface LocaleSlotStatus {
  /** 插槽定義在不在這台機器上（開機自舉會從貨架補，通常都在）。 */
  installed: boolean;
  /** 有沒有綁定一顆 locale-cube。 */
  bound: boolean;
  /** 綁定的 Cube（`cubeId@版本`）；沒綁定或安裝列壞掉時是 `null`。 */
  cube: string | null;
}

/** 語言插槽的設定；跟 `packages/shared/src/slot-api.ts` 的 `LocaleSlotConfig` 同形。 */
export interface LocaleConfig {
  default: string;
  supported: string[];
}

/** 後台可以做的三個動作；方法名就是插槽 API 的方法名。 */
export type LocaleAction = "setDefault" | "addLocale" | "removeLocale";

/** 讀插槽現在綁的是哪顆 Cube。 */
export async function localeSlotStatus(deps: Deps): Promise<LocaleSlotStatus> {
  const slot = await getSlot(deps.store, LOCALE_SLOT);
  if (!slot) return { installed: false, bound: false, cube: null };
  const binding = await getBinding(deps.store, LOCALE_SLOT);
  if (!binding?.installation_id) return { installed: true, bound: false, cube: null };
  const installation = await getInstallation(deps.store, binding.installation_id);
  return {
    installed: true,
    bound: true,
    cube: installation
      ? `${installation.version.cubeId}@${installation.version.version}`
      : null,
  };
}

/**
 * 把 Cube 的回應收成「一定合法」的設定。
 *
 * 收斂而不是只驗：Cube 可能回 `zh_hant`、`EN`。收斂成 `zh-Hant`／`en` 之後，
 * 快照、`<html lang>` 與協商用到的才是同一個字串。**預設語言一定在支援清單裡**
 * —— 不在的話「只在清單裡挑」與「挑不到回預設」兩條路會互相打架（平台 schema
 * 也是同一條規則，這裡先擋一次，錯誤訊息才講得出是那顆 Cube 的錯）。
 */
function readConfig(raw: unknown): LocaleConfig {
  const payload = raw as { default?: unknown; supported?: unknown } | null;
  const defaultRaw = payload?.default;
  if (typeof defaultRaw !== "string") {
    throw new LocaleUnavailableError("語言插槽回傳的設定缺少 default（預設語言）");
  }
  const parsedDefault = localeSchema.safeParse(defaultRaw);
  if (!parsedDefault.success) {
    throw new LocaleUnavailableError(`語言插槽回傳的預設語言不是有效的語言碼：${defaultRaw}`);
  }
  if (!Array.isArray(payload?.supported)) {
    throw new LocaleUnavailableError("語言插槽回傳的設定缺少 supported（支援清單）");
  }
  const parsedList = localeListSchema.safeParse(payload.supported);
  if (!parsedList.success) {
    throw new LocaleUnavailableError(
      `語言插槽回傳的支援清單不合法：${parsedList.error.issues[0]?.message ?? "形狀不對"}`,
    );
  }
  const supported = parsedList.data;
  const defaultKey = parsedDefault.data.toLowerCase();
  if (!supported.some((tag) => tag.toLowerCase() === defaultKey)) {
    throw new LocaleUnavailableError(
      `語言插槽回傳的預設語言 ${parsedDefault.data} 不在支援清單裡（${supported.join("、")}）`,
    );
  }
  return { default: parsedDefault.data, supported };
}

/**
 * 呼叫綁定的語言 Cube。
 *
 * 分三種失敗講清楚（沒裝／沒綁／綁了但載不起來），因為它們的下一步不一樣：
 * 去市集安裝、去綁定頁綁一顆、去看 log。全部混成一句「不可用」等於沒有訊息。
 */
async function callSlot(deps: Deps, method: string, payload: unknown): Promise<unknown> {
  const status = await localeSlotStatus(deps);
  if (!status.installed) {
    throw new LocaleUnavailableError(
      "這台沒有安裝語言插槽（locale）：沒有語言 API；介面使用內建語言檔（zh-Hant／zh-Hans／en，預設 zh-Hant）。到市集安裝 official.slot.locale。",
    );
  }
  if (!status.bound) {
    throw new LocaleUnavailableError(
      "沒有綁定語言插槽：語言 API 呼叫會失敗；介面使用內建語言檔（zh-Hant／zh-Hans／en，預設 zh-Hant）。到 /bindings/locale 綁一顆 locale-cube。",
    );
  }
  const handle = await loadSlotCube(deps, LOCALE_SLOT);
  if (!handle) {
    throw new LocaleUnavailableError(
      `語言插槽綁的 ${status.cube ?? "Cube"} 載不起來（多半是契約不符或檔案不見），詳情看平台 log。`,
    );
  }
  try {
    const fn = handle.instance[method];
    if (typeof fn !== "function") {
      throw new LocaleUnavailableError(
        `${handle.cubeId}@${handle.version} 沒有實作語言插槽 API：${method}`,
      );
    }
    return await (fn as (input: unknown) => Promise<unknown>).call(handle.instance, payload);
  } finally {
    await handle.close();
  }
}

/** 讀插槽目前的設定（會驗形狀，但**不寫快照**；快照由 refresh 負責）。 */
export async function readLocaleFromSlot(deps: Deps): Promise<LocaleConfig> {
  return readConfig(await callSlot(deps, "config", {}));
}

/**
 * 改設定：呼叫 Cube 的 `setDefault`／`addLocale`／`removeLocale`，成功就把回應
 * 寫成新快照。
 *
 * **快照只跟著 Cube 的回應走**：如果 Cube 說「不行」（預設不能移除、語言碼不
 * 合法…），它會 throw，快照連動都不動 —— 不會出現「畫面顯示改成英文、但 Cube
 * 其實拒絕了」這種兩邊不一致。
 */
export async function changeLocale(
  deps: Deps,
  action: LocaleAction,
  localeInput: string,
): Promise<LocaleConfig> {
  const parsed = localeSchema.safeParse(localeInput);
  if (!parsed.success) {
    throw new LocaleUnavailableError(`不是有效的語言碼：${localeInput}`);
  }
  const config = readConfig(await callSlot(deps, action, { locale: parsed.data }));
  await saveLocaleSettings(deps.store, {
    defaultLocale: config.default,
    supportedLocales: config.supported,
  });
  // 語言插槽新增了語言：排入一次性預熱（只排隊，不阻塞這個回應）。
  scheduleUiLocalePrewarm();
  return config;
}

/**
 * 開機／綁定變更之後，把快照拉回跟 Cube 一致。
 *
 * - **沒綁定**（含插槽根本沒裝）→ 回到內建三語（`zh-Hant`／`en`／`zh-Hans`，預設
 *   `zh-Hant`）。插槽在時它仍是語言清單的唯一來源；不在時平台仍保有自己的語言檔。
 * - **有綁定但讀不到** → 保留快照，只記一行警告。暫時性的失敗不該把使用者的
 *   設定吃掉；下次開機或重新綁定就會再對一次。
 *
 * 刻意**不 throw**：這是自舉的一部分，語言讀不到不該讓平台起不來。
 */
export async function refreshLocaleFromSlot(deps: Deps): Promise<void> {
  const status = await localeSlotStatus(deps);
  if (!status.bound) {
    await resetLocaleSettings(deps.store);
    scheduleUiLocalePrewarm();
    return;
  }
  try {
    const config = await readLocaleFromSlot(deps);
    await saveLocaleSettings(deps.store, {
      defaultLocale: config.default,
      supportedLocales: config.supported,
    });
    scheduleUiLocalePrewarm();
  } catch (error) {
    console.warn(
      "[locale] 讀不到綁定的語言插槽，介面沿用上次的語言：",
      (error as Error).message,
    );
  }
}

/** 介面語言的內建值；語言插槽不在時就是它（與平台預設一致）。 */
export const BUILTIN_LOCALE = DEFAULT_LOCALE;

/** 插槽要求的 API 版本（畫設定頁、寫文件用）。 */
export const LOCALE_API_VERSION = LOCALE_SLOT_API_VERSION;
