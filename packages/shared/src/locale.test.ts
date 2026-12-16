/**
 * 語言碼與「介面支援哪些語言」。
 *
 * 這一支守的是三件很容易默默壞掉的事：
 *
 * - **收斂**：`zh_hant` 與 `zh-Hant` 是同一種語言。不一致不會報錯，只會讓設定頁
 *   的值、manifest 的值與翻譯快取的 key 變成三種字。
 * - **只在支援清單裡挑**：德國使用者送 `de` 時，答案必須是「我們有的語言」，不是
 *   `de` —— 介面沒有德文，`lang="de"` 只會讓讀屏與字型挑錯。
 * - **預設語言一定在清單裡**：不然「協商只在清單裡挑」與「挑不到回預設」兩條路會
 *   互相打架，而預設根本不在清單裡。
 */
import { describe, expect, test } from "bun:test";
import { negotiateLocale, normalizeLocale, normalizeLocales } from "./locale";
import { cubeManifestSchema, platformSettingsSchema } from "./schemas";

describe("normalizeLocale", () => {
  test("底線轉連字號、大小寫收斂成 BCP-47", () => {
    expect(normalizeLocale("zh_hant")).toBe("zh-Hant");
    expect(normalizeLocale("ZH-hant")).toBe("zh-Hant");
    expect(normalizeLocale("sr-Latn-RS")).toBe("sr-Latn-RS");
  });

  test("形狀不對就是 null（不要猜）", () => {
    expect(normalizeLocale("")).toBeNull();
    expect(normalizeLocale("zh Hant")).toBeNull();
    expect(normalizeLocale(undefined)).toBeNull();
  });

  test("一串語言碼去壞值、去重（不分大小寫）、保留順序", () => {
    expect(normalizeLocales(["zh_hant", "EN", "zh-Hant", "123", "en"])).toEqual([
      "zh-Hant",
      "en",
    ]);
  });
});

describe("negotiateLocale：只在支援清單裡挑", () => {
  test("沒有清單時照偏好走（行為與以前一樣）", () => {
    expect(negotiateLocale({ acceptLanguage: "de, en;q=0.8" })).toBe("de");
  });

  test("偏好不在清單裡就退回預設語言，不是硬塞一個沒有的語言", () => {
    expect(
      negotiateLocale({
        acceptLanguage: "de, en;q=0.9",
        supported: ["zh-Hant"],
        fallback: "zh-Hant",
      }),
    ).toBe("zh-Hant");
  });

  test("主語言相同可以借用（en-GB 用 en-US 的翻譯）", () => {
    expect(
      negotiateLocale({ acceptLanguage: "en-GB", supported: ["en-US", "zh-Hant"] }),
    ).toBe("en-US");
  });

  test("完全相同優先於主語言相同（有 en 就不要給 en-US）", () => {
    expect(negotiateLocale({ acceptLanguage: "en", supported: ["en-US", "en"] })).toBe("en");
  });

  test("繁體／簡體要靠 script 或地區分清（zh-CN 不能先撞到 zh-Hant）", () => {
    const supported = ["zh-Hant", "en", "zh-Hans"];
    expect(negotiateLocale({ acceptLanguage: "zh-CN,en;q=0.8", supported })).toBe("zh-Hans");
    expect(negotiateLocale({ acceptLanguage: "zh-TW,en;q=0.8", supported })).toBe("zh-Hant");
    expect(negotiateLocale({ acceptLanguage: "zh-Hant", supported })).toBe("zh-Hant");
    expect(negotiateLocale({ acceptLanguage: "zh-Hans", supported })).toBe("zh-Hans");
    expect(negotiateLocale({ acceptLanguage: "zh-SG", supported })).toBe("zh-Hans");
    // 只寫 zh、沒有 script／地區時，沿用清單順序（預設語言 zh-Hant）。
    expect(negotiateLocale({ acceptLanguage: "zh", supported })).toBe("zh-Hant");
  });

  test("script 相同的偏好優先於同主語言（zh-TW 不會借到 zh-Hans）", () => {
    expect(
      negotiateLocale({
        acceptLanguage: "zh-TW",
        supported: ["zh-Hans", "zh-Hant"],
        fallback: "zh-Hans",
      }),
    ).toBe("zh-Hant");
  });

  test("cookie 仍然贏過 Accept-Language（但一樣受清單限制）", () => {
    expect(
      negotiateLocale({ cookie: "ja", acceptLanguage: "en", supported: ["ja", "en"] }),
    ).toBe("ja");
    expect(
      negotiateLocale({ cookie: "ja", acceptLanguage: "en", supported: ["en"], fallback: "en" }),
    ).toBe("en");
  });

  test("q=0 的語言是「不要」，不會因為它在清單裡就被選中", () => {
    expect(
      negotiateLocale({ acceptLanguage: "ja;q=0, en;q=0.5", supported: ["ja", "en"] }),
    ).toBe("en");
  });
});

describe("platformSettingsSchema：介面語言設定", () => {
  test("存進去就收斂成一致的寫法", () => {
    const parsed = platformSettingsSchema.safeParse({
      siteName: "訂單中心",
      defaultLocale: "zh_hant",
      supportedLocales: ["zh-hant", "EN", "en"],
    });
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(parsed.data.defaultLocale).toBe("zh-Hant");
    expect(parsed.data.supportedLocales).toEqual(["zh-Hant", "en"]);
  });

  test("預設語言不在支援清單裡 → 擋下來（兩條退路不能打架）", () => {
    const parsed = platformSettingsSchema.safeParse({
      siteName: "訂單中心",
      defaultLocale: "zh-Hant",
      supportedLocales: ["en"],
    });
    expect(parsed.success).toBe(false);
    if (parsed.success) return;
    expect(parsed.error.issues[0]?.message).toContain("必須包含預設語言");
  });

  test("語言碼形狀不對 → 講得出是哪裡不對", () => {
    const parsed = platformSettingsSchema.safeParse({
      siteName: "訂單中心",
      defaultLocale: "中文",
    });
    expect(parsed.success).toBe(false);
    if (parsed.success) return;
    expect(parsed.error.issues.some((issue) => issue.message.includes("BCP-47"))).toBe(true);
  });
});

describe("cubeManifestSchema：介面語言宣告", () => {
  /** 只填必填欄位的最小 manifest；`locales` 是選填。 */
  function manifest(extra: Record<string, unknown>) {
    return {
      schemaVersion: "1.0",
      id: "official.demo.app",
      name: "示範",
      version: "1.0.0",
      type: "sandbox-cube",
      apiVersion: "^1.0",
      runtime: "worker",
      provides: [],
      requires: [],
      permissions: [],
      limits: { timeoutMs: 30_000, maxConcurrency: 4, memoryMb: 128 },
      ...extra,
    };
  }

  test("不填就跟站台一樣（不是「什麼都不支援」）", () => {
    const parsed = cubeManifestSchema.safeParse(manifest({}));
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(parsed.data.locales).toBeUndefined();
  });

  test("填了就收斂、去重，順序保留", () => {
    const parsed = cubeManifestSchema.safeParse(
      manifest({ locales: ["zh_hant", "EN", "zh-Hant"] }),
    );
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(parsed.data.locales).toEqual(["zh-Hant", "en"]);
  });

  test("語言碼形狀不對 → 安裝前就擋下來", () => {
    const parsed = cubeManifestSchema.safeParse(manifest({ locales: ["中文"] }));
    expect(parsed.success).toBe(false);
    if (parsed.success) return;
    expect(parsed.error.issues.some((issue) => issue.message.includes("BCP-47"))).toBe(true);
  });
});
