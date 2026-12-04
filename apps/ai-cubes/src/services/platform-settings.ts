/**
 * 站台層設定：站名、開放註冊、密碼最短長度。
 *
 * 存在系統庫的 `settings` 表（`data/system.db`，不是 db 插槽）。頁面每次都讀同一個
 * 快取，避免每個 view 都打一次資料庫 —— 但**存檔與開機一定要刷新**，否則畫面
 * 還是舊的（`refreshPlatformSettings()`）。
 */
import {
  DEFAULT_PLATFORM_SETTINGS,
  PLATFORM_SETTING_KEYS,
  platformSettingsSchema,
} from "@aicubes/shared";
import type { PlatformSettings } from "@aicubes/shared";
import { getSetting, setSetting } from "@aicubes/kernel";
import type { PlatformStore } from "@aicubes/kernel";

const defaults: PlatformSettings = {
  siteName: DEFAULT_PLATFORM_SETTINGS.siteName,
  registration: DEFAULT_PLATFORM_SETTINGS.registration,
  passwordMinLength: DEFAULT_PLATFORM_SETTINGS.passwordMinLength,
};

let cached: PlatformSettings = { ...defaults };

/** 目前生效的設定。`layout()` 用它畫站名，所以不能是非同步。 */
export function currentPlatformSettings(): PlatformSettings {
  return cached;
}

export async function loadPlatformSettings(store: PlatformStore): Promise<PlatformSettings> {
  const parsed = platformSettingsSchema.safeParse({
    siteName: await getSetting<string>(store, PLATFORM_SETTING_KEYS.siteName, defaults.siteName),
    registration: await getSetting<boolean>(
      store,
      PLATFORM_SETTING_KEYS.registration,
      defaults.registration,
    ),
    passwordMinLength: await getSetting<number>(
      store,
      PLATFORM_SETTING_KEYS.passwordMinLength,
      defaults.passwordMinLength,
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
  await setSetting(store, PLATFORM_SETTING_KEYS.registration, next.registration);
  await setSetting(store, PLATFORM_SETTING_KEYS.passwordMinLength, next.passwordMinLength);
  cached = next;
  return cached;
}

/** 測試與換庫後重置（不要讓上一個資料庫的站名留在記憶體裡）。 */
export function resetPlatformSettingsForTests(): void {
  cached = { ...defaults };
}
