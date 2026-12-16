/**
 * 翻譯插槽的執行期（`services/translation.ts`）。
 *
 * 這一支守的是「界面渲染不能因為翻譯掛掉而 500」與「文字不會被悄悄送出去」這兩
 * 件事，所以測的重點不是譯得準不準，而是：
 *
 * - **沒綁插槽 → 內建 Google**（外部服務開著時）；**關掉 → 明講沒有翻譯**。
 * - **快取**：同一句同一個語言只翻一次（第二次連資料庫查詢都省掉的部分交給 memo）。
 * - **去重**：同一次呼叫裡重複的字串只送一次。
 * - **空白字串原樣回**，不要浪費一次請求、也不要把空字串變成 `undefined`。
 * - **語言碼**：`Accept-Language` 要看 `q`，cookie 優先序最高。
 *
 * 插槽那一條（綁了 Cube 走 `instance.translate()`）沒有在這裡測：那需要真的
 * 裝一顆 Cube，而它走的是 `loadSlotCube()` 那條已經有自己的測試的路徑。
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  ensureSystemSchema,
  openRawStore,
  setSetting,
} from "@aicubes/kernel";
import type { PlatformStore } from "@aicubes/kernel";
import { PLATFORM_SETTING_KEYS } from "@aicubes/shared";
import type { Deps } from "../config";
import { clearTranslationCache } from "./google-translate";
import {
  clearTranslationMemo,
  negotiateLocale,
  normalizeLocale,
  translateForDisplay,
  translateTexts,
  TranslationUnavailableError,
} from "./translation";

let store: PlatformStore;
let deps: Deps;

/** 只給 `loadSlotCube()` 用得到 `config.paths`；這裡沒有綁定，所以永遠不會走到。 */
function fakeDeps(target: PlatformStore): Deps {
  return {
    store: target,
    config: { paths: {}, apiKeyPepper: Buffer.alloc(32) } as unknown as Deps["config"],
  };
}

const originalFetch = globalThis.fetch;
let calls: string[] = [];

/** 假的 `translate_a/single` 回應；把「原文」後面接上目標語言，方便斷言。 */
function stubFetch(): void {
  calls = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    calls.push(url.toString());
    const text = url.searchParams.get("q") ?? "";
    const target = url.searchParams.get("tl") ?? "?";
    return {
      ok: true,
      status: 200,
      json: async () => [[[`${text}→${target}`, text]], null, "zh-TW"],
    } as unknown as Response;
  }) as unknown as typeof fetch;
}

beforeEach(async () => {
  clearTranslationCache();
  clearTranslationMemo();
  store = openRawStore(":memory:");
  await ensureSystemSchema(store);
  deps = fakeDeps(store);
  stubFetch();
});

afterEach(async () => {
  globalThis.fetch = originalFetch;
  await store.close();
});

describe("語言碼", () => {
  test("收成一致的寫法", () => {
    expect(normalizeLocale("zh_hant")).toBe("zh-Hant");
    expect(normalizeLocale("EN-us")).toBe("en-US");
    expect(normalizeLocale("en")).toBe("en");
    expect(normalizeLocale("  ja  ")).toBe("ja");
    expect(normalizeLocale("sr-Latn-RS")).toBe("sr-Latn-RS");
  });

  test("形狀不對就回 null，不要送去給引擎", () => {
    expect(normalizeLocale("")).toBeNull();
    expect(normalizeLocale("x")).toBeNull();
    expect(normalizeLocale("123")).toBeNull();
    expect(normalizeLocale("en--US")).toBeNull();
    expect(normalizeLocale(undefined)).toBeNull();
  });

  test("cookie 優先於 Accept-Language（使用者自己選過就照他選的）", () => {
    expect(negotiateLocale({ cookie: "ja", acceptLanguage: "en-US,en;q=0.9" })).toBe("ja");
  });

  test("Accept-Language 要看 q 值排序", () => {
    expect(negotiateLocale({ acceptLanguage: "en;q=0.9, zh-TW;q=0.8" })).toBe("en");
    expect(negotiateLocale({ acceptLanguage: "en;q=0.2, zh-TW;q=0.8" })).toBe("zh-TW");
  });

  test("q=0 與 * 都不採用，落到下一個或預設", () => {
    expect(negotiateLocale({ acceptLanguage: "ko;q=0, ja;q=0.5" })).toBe("ja");
    expect(negotiateLocale({ acceptLanguage: "*" })).toBe("zh-Hant");
    expect(negotiateLocale({})).toBe("zh-Hant");
    expect(negotiateLocale({ fallback: "en" })).toBe("en");
  });
});

describe("translateTexts：沒綁插槽時", () => {
  test("外部服務開著（預設）→ 用內建 Google", async () => {
    const result = await translateTexts(deps, { texts: ["你好"], to: "ja" });
    expect(result.engine).toBe("builtin:google");
    expect(result.translations).toEqual(["你好→ja"]);
    expect(result.cached).toBe(0);
    expect(calls).toHaveLength(1);
  });

  test("空白字串原樣回，不送請求", async () => {
    const result = await translateTexts(deps, { texts: ["", "   ", "你好"], to: "en" });
    expect(result.translations[0]).toBe("");
    expect(result.translations[1]).toBe("   ");
    expect(result.translations[2]).toContain("你好");
    expect(calls).toHaveLength(1);
  });

  test("同一次呼叫裡重複的字串只送一次", async () => {
    const result = await translateTexts(deps, { texts: ["確定", "取消", "確定"], to: "en" });
    expect(calls).toHaveLength(2);
    expect(result.translations[0]).toBe(result.translations[2]);
  });

  test("第二次走快取，不再打端點", async () => {
    await translateTexts(deps, { texts: ["你好"], to: "ja" });
    expect(calls).toHaveLength(1);
    // 清掉行程內 memo，逼它去查資料庫 —— 這才是「快取真的寫進去了」。
    clearTranslationMemo();
    const again = await translateTexts(deps, { texts: ["你好"], to: "ja" });
    expect(calls).toHaveLength(1);
    expect(again.cached).toBe(1);
    expect(again.translations).toEqual(["你好→ja"]);
  });

  test("不同語言各自一份快取", async () => {
    await translateTexts(deps, { texts: ["你好"], to: "ja" });
    await translateTexts(deps, { texts: ["你好"], to: "en" });
    expect(calls).toHaveLength(2);
  });

  test("外部服務關掉之後，已經翻過的字仍然拿得到（關掉的是送出去，不是快取）", async () => {
    await translateTexts(deps, { texts: ["你好"], to: "ja" });
    expect(calls).toHaveLength(1);
    await setSetting(store, PLATFORM_SETTING_KEYS.translationExternal, false);
    clearTranslationMemo(); // 逼它去查資料庫
    const served = await translateTexts(deps, { texts: ["你好"], to: "ja" });
    expect(served.translations).toEqual(["你好→ja"]);
    expect(served.cached).toBe(1);
    expect(calls).toHaveLength(1); // 沒有再打端點
  });

  test("外部服務關掉 → 明講沒有翻譯，不退回原文", async () => {
    await setSetting(store, PLATFORM_SETTING_KEYS.translationExternal, false);
    await expect(translateTexts(deps, { texts: ["你好"], to: "en" })).rejects.toBeInstanceOf(
      TranslationUnavailableError,
    );
    expect(calls).toHaveLength(0);
  });

  test("語言碼不合法 → throw（不是送出一個一定被擋的請求）", async () => {
    await expect(translateTexts(deps, { texts: ["你好"], to: "!!" })).rejects.toBeInstanceOf(
      TranslationUnavailableError,
    );
  });

  test("一次超過上限就擋下來（SQLite 參數上限不是拿來撞的）", async () => {
    const texts = Array.from({ length: 513 }, (_, index) => `t${index}`);
    await expect(translateTexts(deps, { texts, to: "en" })).rejects.toBeInstanceOf(
      TranslationUnavailableError,
    );
  });
});

describe("translateForDisplay：界面用", () => {
  test("翻了就回譯文", async () => {
    expect(await translateForDisplay(deps, ["你好"], "ja")).toEqual(["你好→ja"]);
  });

  test("翻不了就回原文，不要把整頁打成 500", async () => {
    await setSetting(store, PLATFORM_SETTING_KEYS.translationExternal, false);
    expect(await translateForDisplay(deps, ["你好", "再見"], "ja")).toEqual(["你好", "再見"]);
  });
});
