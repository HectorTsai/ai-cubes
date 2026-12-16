/**
 * 介面缺 key 的背景自動翻譯（`t()` → 佇列 → translation 服務 → data/locales）。
 *
 * 這裡用真的 `translateTexts()`、真的 `translation.external` 開關與真的檔案，
 * 只把 Google 的 HTTP 端點換成假的 fetch：要驗的是「缺的那次先回原文、翻完才
 * 寫檔」、「不合格不寫」、「沒綁插槽且外部翻譯關掉時不動」。
 */
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { openStore, setSetting } from "@aicubes/kernel";
import type { PlatformStore } from "@aicubes/kernel";
import { PLATFORM_SETTING_KEYS } from "@aicubes/shared";
import type { Deps } from "../config";
import { allUiKeys, runWithLocale, t } from "../i18n";
import { clearTranslationCache } from "./google-translate";
import {
  currentPlatformSettings,
  loadPlatformSettings,
  resetPlatformSettingsForTests,
  savePlatformSettings,
} from "./platform-settings";
import { clearTranslationMemo } from "./translation";
import {
  configureUiTranslationRuntime,
  flushUiTranslationQueueForTests,
  isValidUiTranslation,
  resetUiTranslationRuntimeForTests,
  scheduleUiLocalePrewarm,
} from "./ui-translation-runtime";
import {
  getAutoUiTranslation,
  isUiLocalePrewarmed,
  saveAutoUiTranslations,
  uiOverlaySnapshot,
} from "./ui-translations";
import { testDeps } from "./test-support";

const originalFetch = globalThis.fetch;
let calls: string[] = [];

function stubFetch(transform: (text: string, target: string) => string = (text, target) => `${text}→${target}`): void {
  calls = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    calls.push(url.toString());
    const text = url.searchParams.get("q") ?? "";
    const target = url.searchParams.get("tl") ?? "?";
    return {
      ok: true,
      status: 200,
      json: async () => [[[transform(text, target), text]], null, "zh-TW"],
    } as unknown as Response;
  }) as unknown as typeof fetch;
}

let store: PlatformStore;
let root: string;
let deps: Deps;

beforeEach(async () => {
  resetPlatformSettingsForTests();
  resetUiTranslationRuntimeForTests();
  clearTranslationCache();
  clearTranslationMemo();
  root = mkdtempSync(join(tmpdir(), "aicubes-ui-runtime-"));
  store = await openStore(":memory:");
  await loadPlatformSettings(store);
  await savePlatformSettings(store, {
    ...currentPlatformSettings(),
    supportedLocales: ["zh-Hant", "en", "zh-Hans", "ja"],
  });
  deps = testDeps(store, { paths: { dataDir: root } } as unknown as Deps["config"]);
  stubFetch();
  configureUiTranslationRuntime(deps);
});

afterEach(async () => {
  globalThis.fetch = originalFetch;
  resetUiTranslationRuntimeForTests();
  resetPlatformSettingsForTests();
  clearTranslationCache();
  clearTranslationMemo();
  await store.close();
  rmSync(root, { recursive: true, force: true });
});

describe("背景自動補", () => {
  test("缺 key 的那次先回原文；翻完寫進 data/locales/<locale>.json，下一次才用譯文", async () => {
    expect(runWithLocale("ja", () => t("擁有者"))).toBe("擁有者");
    expect(calls).toHaveLength(0);
    await flushUiTranslationQueueForTests();
    expect(calls).toHaveLength(1);
    expect(getAutoUiTranslation("ja", "擁有者")).toBe("擁有者→ja");
    expect(runWithLocale("ja", () => t("擁有者"))).toBe("擁有者→ja");
    // 只翻被用到的那一條，沒有預先翻整份字典。
    expect(uiOverlaySnapshot("ja").auto).toEqual({ 擁有者: "擁有者→ja" });
    expect(existsSync(join(root, "locales", "ja.json"))).toBe(true);
  });

  test("模型漏掉 {name}：不寫檔、保留原文", async () => {
    stubFetch((text, target) => (text.includes("{name}") ? "Deleted!" : `${text}→${target}`));
    const key = "刪除 {name}？";
    expect(runWithLocale("ja", () => t(key, { name: "X" }))).toBe("刪除 X？");
    await flushUiTranslationQueueForTests();
    expect(getAutoUiTranslation("ja", key)).toBeUndefined();
    expect(runWithLocale("ja", () => t(key, { name: "X" }))).toBe("刪除 X？");
  });

  test("語言插槽不支援的語言不排隊、不打翻譯服務", async () => {
    await savePlatformSettings(store, {
      ...currentPlatformSettings(),
      supportedLocales: ["zh-Hant", "en", "zh-Hans"],
    });
    expect(runWithLocale("ja", () => t("擁有者"))).toBe("擁有者");
    await flushUiTranslationQueueForTests();
    expect(calls).toHaveLength(0);
    expect(getAutoUiTranslation("ja", "擁有者")).toBeUndefined();
  });

  test("沒綁插槽且外部翻譯關掉：不送出、不寫檔", async () => {
    await setSetting(store, PLATFORM_SETTING_KEYS.translationExternal, false);
    expect(runWithLocale("ja", () => t("擁有者"))).toBe("擁有者");
    await flushUiTranslationQueueForTests();
    expect(calls).toHaveLength(0);
    expect(getAutoUiTranslation("ja", "擁有者")).toBeUndefined();
  });
});

describe("新語言的一次性預熱", () => {
  /** 先把大部分 key 塞進補丁，只留下指定的 key 讓背景翻譯真的打出去。 */
  function seedAllExcept(locale: string, keep: string[]): void {
    const skip = new Set(keep);
    const seeded: Record<string, string> = {};
    for (const key of allUiKeys()) {
      if (!skip.has(key)) seeded[key] = `${key}→seed`;
    }
    saveAutoUiTranslations(locale, seeded);
  }

  test("只補當時缺的 key；完成後記住，重新啟動不再重跑", async () => {
    seedAllExcept("ja", ["擁有者"]);
    expect(isUiLocalePrewarmed("ja")).toBe(false);

    scheduleUiLocalePrewarm();
    await flushUiTranslationQueueForTests();
    expect(calls).toHaveLength(1);
    expect(getAutoUiTranslation("ja", "擁有者")).toBe("擁有者→ja");
    expect(isUiLocalePrewarmed("ja")).toBe(true);

    // 重新啟動：補丁與完成記號重新載入，不該再把整份字典送一次。
    configureUiTranslationRuntime(deps);
    scheduleUiLocalePrewarm();
    await flushUiTranslationQueueForTests();
    expect(calls).toHaveLength(1);
    expect(isUiLocalePrewarmed("ja")).toBe(true);
  });

  test("翻譯服務不可用時不記完成，下次啟動可以再試", async () => {
    seedAllExcept("ja", ["擁有者"]);
    await setSetting(store, PLATFORM_SETTING_KEYS.translationExternal, false);
    scheduleUiLocalePrewarm();
    await flushUiTranslationQueueForTests();
    expect(calls).toHaveLength(0);
    expect(isUiLocalePrewarmed("ja")).toBe(false);

    await setSetting(store, PLATFORM_SETTING_KEYS.translationExternal, true);
    configureUiTranslationRuntime(deps);
    scheduleUiLocalePrewarm();
    await flushUiTranslationQueueForTests();
    expect(calls).toHaveLength(1);
    expect(getAutoUiTranslation("ja", "擁有者")).toBe("擁有者→ja");
    expect(isUiLocalePrewarmed("ja")).toBe(true);
  });

  test("出廠三語有完整字典，不排入預熱", async () => {
    await savePlatformSettings(store, {
      ...currentPlatformSettings(),
      supportedLocales: ["zh-Hant", "en", "zh-Hans"],
    });
    scheduleUiLocalePrewarm();
    await flushUiTranslationQueueForTests();
    expect(calls).toHaveLength(0);
    expect(isUiLocalePrewarmed("en")).toBe(false);
    expect(isUiLocalePrewarmed("zh-Hans")).toBe(false);
  });
});

describe("自動譯文的收件閘", () => {
  test("保留 placeholder、HTML 標籤與外層空白；否則拒收", () => {
    expect(isValidUiTranslation("刪除 {name}？", "Delete {name}?")).toBe(true);
    expect(isValidUiTranslation("刪除 {name}？", "Delete?")).toBe(false);
    expect(isValidUiTranslation("<b>只有一種</b>", "<b>Only one</b>")).toBe(true);
    expect(isValidUiTranslation("<b>只有一種</b>", "<b>Only <script>x</script></b>")).toBe(false);
    expect(isValidUiTranslation("Hello", "<a href=\"/x\">Hi</a>")).toBe(false);
    expect(isValidUiTranslation(" 個", " 個")).toBe(true);
    expect(isValidUiTranslation("個", "個 ")).toBe(false);
    expect(isValidUiTranslation("Hello", "")).toBe(false);
    expect(isValidUiTranslation("Hello", "```\nHello\n```")).toBe(false);
  });

});
