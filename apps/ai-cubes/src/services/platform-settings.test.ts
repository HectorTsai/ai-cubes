/**
 * 站台設定的讀寫與快取。
 *
 * 這層存在的理由只有一個：`layout()` 要同步取得站名（每個頁面都呼叫它），
 * 不能為了一個字串讓每個 view 都變成 async。所以設定必須有記憶體快取，而
 * 「存檔後一定要刷新」就是最容易漏的一步 —— 這裡把它釘住。
 */

import { describe, expect, test } from "bun:test";
import { setSetting } from "@aicubes/kernel";
import { openStore } from "@aicubes/kernel";
import {
  currentPlatformSettings,
  loadPlatformSettings,
  resetPlatformSettingsForTests,
  savePlatformSettings,
} from "./platform-settings";

describe("platform settings", () => {
  test("空的資料庫回預設值（站名 Ai-Cubes、開放註冊、8 碼）", async () => {
    resetPlatformSettingsForTests();
    const store = await openStore(":memory:");
    const settings = await loadPlatformSettings(store);
    expect(settings).toEqual({
      siteName: "Ai-Cubes",
      registration: true,
      passwordMinLength: 8,
    });
    expect(currentPlatformSettings()).toEqual(settings);
    await store.close();
  });

  test("存檔後快取立刻換新（不必等重啟），重新載入也一致", async () => {
    resetPlatformSettingsForTests();
    const store = await openStore(":memory:");
    const saved = await savePlatformSettings(store, {
      siteName: "訂單中心",
      registration: false,
      passwordMinLength: 12,
    });
    expect(saved.siteName).toBe("訂單中心");
    // 關鍵：`layout()` 讀的是快取，存完就要是新的。
    expect(currentPlatformSettings().siteName).toBe("訂單中心");
    expect(await loadPlatformSettings(store)).toEqual(saved);
    await store.close();
  });

  test("欄位被手改成壞值時退回預設，不要讓整站設定失控", async () => {
    resetPlatformSettingsForTests();
    const store = await openStore(":memory:");
    await setSetting(store, "site.name", 42);
    const settings = await loadPlatformSettings(store);
    expect(settings.siteName).toBe("Ai-Cubes");
    expect(settings.passwordMinLength).toBe(8);
    await store.close();
  });
});
