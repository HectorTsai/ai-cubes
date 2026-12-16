/**
 * 站台層設定：站名、介面語言。
 *
 * 存在系統庫的 `settings` 表（`data/system.db`，不是 db 插槽）。頁面每次都讀同一個
 * 快取，避免每個 view 都打一次資料庫 —— 但**存檔與開機一定要刷新**，否則畫面
 * 還是舊的（`refreshPlatformSettings()`）。
 */
import {
  AppError,
  DEFAULT_PLATFORM_SETTINGS,
  PLATFORM_SETTING_KEYS,
  platformSettingsSchema,
} from "@aicubes/shared";
import type { PlatformSettings } from "@aicubes/shared";
import { getSetting, setSetting } from "@aicubes/kernel";
import type { PlatformStore } from "@aicubes/kernel";

const defaults: PlatformSettings = {
  siteName: DEFAULT_PLATFORM_SETTINGS.siteName,
  defaultLocale: DEFAULT_PLATFORM_SETTINGS.defaultLocale,
  // `as const` 會把陣列變成唯讀 tuple；設定本身要可變（存檔時整包換掉）。
  supportedLocales: [...DEFAULT_PLATFORM_SETTINGS.supportedLocales],
};

let cached: PlatformSettings = { ...defaults };

/** 目前生效的設定。`layout()` 用它畫站名，所以不能是非同步。 */
export function currentPlatformSettings(): PlatformSettings {
  return cached;
}

export async function loadPlatformSettings(store: PlatformStore): Promise<PlatformSettings> {
  const parsed = platformSettingsSchema.safeParse({
    siteName: await getSetting<string>(store, PLATFORM_SETTING_KEYS.siteName, defaults.siteName),
    defaultLocale: await getSetting<string>(
      store,
      PLATFORM_SETTING_KEYS.defaultLocale,
      defaults.defaultLocale,
    ),
    supportedLocales: await getSetting<string[]>(
      store,
      PLATFORM_SETTING_KEYS.supportedLocales,
      defaults.supportedLocales,
    ),
  });
  // 單一欄位壞掉不該讓整個站台設定回預設：逐欄位退，能用的照用。
  cached = parsed.success ? parsed.data : { ...defaults };
  return cached;
}

export async function savePlatformSettings(
  store: PlatformStore,
  next: PlatformSettings,
): Promise<PlatformSettings> {
  await setSetting(store, PLATFORM_SETTING_KEYS.siteName, next.siteName);
  await setSetting(store, PLATFORM_SETTING_KEYS.defaultLocale, next.defaultLocale);
  await setSetting(store, PLATFORM_SETTING_KEYS.supportedLocales, next.supportedLocales);
  cached = next;
  return cached;
}

/** 測試與換庫後重置（不要讓上一個資料庫的站名留在記憶體裡）。 */
export function resetPlatformSettingsForTests(): void {
  cached = { ...defaults };
}

/**
 * 只更新介面語言（`site.default_locale`／`site.supported_locales`）。
 *
 * **這兩個值不是第二個真相**：它們是語言插槽回答的**快照**，由
 * `services/locale.ts` 在「讀到綁定 Cube 的設定」或「成功改完設定」之後寫進來。
 * 平台許多地方是同步渲染（`layout()` 的 `<html lang>`、翻譯與介面語言的協商），
 * 不可能每個請求都去問一次 Cube，所以必須有一份可以同步讀的副本；
 * 但它只跟著 Cube 走，後台不提供直接編輯（見應用層 §4.14）。
 *
 * 寫入前仍走一次 `platformSettingsSchema`：Cube 是外部程式碼，它回來的清單
 * 形狀不對時寧可在這裡留下明確的錯誤，也不要讓 `<html lang>` 拿到 `undefined`。
 */
export async function saveLocaleSettings(
  store: PlatformStore,
  input: { defaultLocale: string; supportedLocales: string[] },
): Promise<void> {
  const next = platformSettingsSchema.safeParse({ ...cached, ...input });
  if (!next.success) {
    throw new AppError(
      "locale.unavailable",
      502,
      `語言插槽回傳的設定不合法：${next.error.issues[0]?.message ?? "形狀不對"}`,
    );
  }
  await setSetting(store, PLATFORM_SETTING_KEYS.defaultLocale, next.data.defaultLocale);
  await setSetting(store, PLATFORM_SETTING_KEYS.supportedLocales, next.data.supportedLocales);
  cached = next.data;
}

/**
 * 語言插槽不在（沒裝／沒綁）時，介面語言回到平台內建的三語（`zh-Hant`／`en`／
 * `zh-Hans`，預設 `zh-Hant`）。
 *
 * 為什麼要**清掉**而不是留著上次的值：語言清單的來源是插槽，插槽不在就沒有
 * 那個答案；留著等於讓一組沒有來源的語言繼續被協商。v2.11.26 起新語言的
 * 字串可以由執行期補丁慢慢長出來，但「有哪些語言」仍然是插槽的能力，不是
 * 解綁後還該留著的第二份設定。回到內建三語是明確、有完整出廠檔的基準。
 */
export async function resetLocaleSettings(store: PlatformStore): Promise<void> {
  await saveLocaleSettings(store, {
    defaultLocale: DEFAULT_PLATFORM_SETTINGS.defaultLocale,
    supportedLocales: [...DEFAULT_PLATFORM_SETTINGS.supportedLocales],
  });
}
