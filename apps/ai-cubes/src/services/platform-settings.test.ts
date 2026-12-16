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
import { layout } from "../views/layout";
import {
  currentPlatformSettings,
  loadPlatformSettings,
  resetPlatformSettingsForTests,
  savePlatformSettings,
} from "./platform-settings";

describe("platform settings", () => {
  test("空的資料庫回預設值（站名 Ai-Cubes、內建三語）", async () => {
    resetPlatformSettingsForTests();
    const store = await openStore(":memory:");
    const settings = await loadPlatformSettings(store);
    expect(settings).toEqual({
      siteName: "Ai-Cubes",
      defaultLocale: "zh-Hant",
      supportedLocales: ["zh-Hant", "en", "zh-Hans"],
    });
    expect(currentPlatformSettings()).toEqual(settings);
    await store.close();
  });

  test("存檔後快取立刻換新（不必等重啟），重新載入也一致", async () => {
    resetPlatformSettingsForTests();
    const store = await openStore(":memory:");
    const saved = await savePlatformSettings(store, {
      siteName: "訂單中心",
      defaultLocale: "en",
      supportedLocales: ["en", "zh-Hant"],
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
    expect(settings.defaultLocale).toBe("zh-Hant");
    await store.close();
  });

  /**
   * `<html lang>` 必須等於**這份文件實際的語言**。
   *
   * 釘住兩件事：預設是 `zh-Hant`（這是平台本來的語言，不該在四個 view 裡各寫一次
   * 字串），以及它在存檔後立刻跟著換（`layout()` 讀的是快取，不是每次問資料庫）。
   */
  test("html lang 跟著預設語言走（預設 zh-Hant，存檔後立刻換）", async () => {
    resetPlatformSettingsForTests();
    const store = await openStore(":memory:");

    const before = layout({ title: "總覽", user: null, content: "" });
    expect(before).toContain('<html lang="zh-Hant">');

    await savePlatformSettings(store, {
      siteName: "Ai-Cubes",
      defaultLocale: "en",
      supportedLocales: ["en"],
    });
    const after = layout({ title: "Overview", user: null, content: "" });
    expect(after).toContain('<html lang="en">');
    expect(after).not.toContain('<html lang="zh-Hant">');

    resetPlatformSettingsForTests();
    await store.close();
  });
});
