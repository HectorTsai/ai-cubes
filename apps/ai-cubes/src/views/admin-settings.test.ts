/**
 * 系統設定頁：五個分頁（站台／磁碟／稽核／排程／翻譯）與「自動清理」的說明文字。
 *
 * 自動清理不是平台自己跑的：它由 `schedule` 插槽的 cube 排程驅動，
 * `schedule` 沒綁定時**什麼都不會發生**（`schedule-engine.ts` 每輪問不到 source
 * 就 return）。所以卡片不能寫死「每日凌晨會刪」—— 那會被讀成「已經在跑」。
 * 這裡驗四種狀態各自講對話：
 *
 * 1. 沒綁定 → 明說不會執行，並指向平台綁定頁；
 * 2. 綁定且排到 `storage.cleanup` → 寫出實際時間（時間表是 cube 的設定）；
 * 3. 綁定但那個工作是停用 → 明說不會自動清理；
 * 4. 綁定但時間表根本沒排這個工作 → 一樣明說。
 *
 * 另外驗分頁：預設落在「站台」，磁碟與稽核的卡片不會混進來。
 */

import { describe, expect, test } from "bun:test";
import type { SessionUser } from "@aicubes/shared";
import { adminSettingsPage } from "./admin";
import { visibleHtml } from "./test-helpers";

const USER: SessionUser = {
  id: "u-admin",
  email: "admin@example.com",
  displayName: "管理員",
  role: "owner",
  status: "active",
};

type SettingsInput = Parameters<typeof adminSettingsPage>[0];

/** 只留下要驗的欄位；其餘用固定值。 */
function page(overrides: Partial<SettingsInput> = {}): string {
  // 負向斷言只看得到畫面上的字：頁面資料（JSON）不算文案，見 `visibleHtml()`。
  return visibleHtml(adminSettingsPage({
    user: USER,
    quotaBytes: 1024 * 1024,
    usedBytes: 0,
    versions: [],
    cleanupReady: 0,
    retentionDays: 30,
    auditPageSize: 50,
    auditRetentionDays: 180,
    auditTotal: 0,
    auditDriver: null,
    auditCube: null,
    scheduleEnabled: false,
    scheduleCube: null,
    scheduleDriver: null,
    scheduleJobs: [],
    tab: "storage",
    settings: {
      siteName: "Ai-Cubes",
      defaultLocale: "zh-Hant",
      supportedLocales: ["zh-Hant"],
    },
    defaultAssistant: { slug: "page-helper", name: "頁面助手" },
    localeSlot: { installed: true, bound: false, cube: null },
    publicUrl: "http://localhost:7000",
    queueSettings: {
      system: 2,
      high: 3,
      medium: 2,
      low: 1,
      testGlobal: 6,
      timeoutMinutes: 360,
      retentionDays: 30,
    },
    queueStatus: {
      system: { queued: 0, running: 0, succeeded: 0, failed: 0, interrupted: 0 },
      high: { queued: 0, running: 0, succeeded: 0, failed: 0, interrupted: 0 },
      medium: { queued: 0, running: 0, succeeded: 0, failed: 0, interrupted: 0 },
      low: { queued: 0, running: 0, succeeded: 0, failed: 0, interrupted: 0 },
    },
    queueJobs: [],
    ...overrides,
  }));
}

describe("系統設定：自動清理的排程說明", () => {
  test("schedule 插槽沒綁定時明說不會執行", () => {
    const html = page({ scheduleEnabled: false });
    expect(html).toContain("沒有綁定 schedule 插槽，所以自動清理不會執行");
    expect(html).toContain('href="/bindings/schedule"');
    // 不能留下「每日凌晨刪除…」那種讀起來像已經在跑的字。
    expect(html).not.toContain("每日凌晨");
  });

  test("綁定後寫出 cube 時間表上的實際時間", () => {
    const html = page({
      scheduleEnabled: true,
      scheduleCube: "official.schedule.basic@1.0.1",
      scheduleDriver: "daily",
      scheduleJobs: [
        { id: "storage.cleanup", target: "storage.cleanup", at: "00:10", enabled: true },
      ],
    });
    expect(html).toContain("每天 <strong>00:10</strong>");
    expect(html).toContain("official.schedule.basic@1.0.1");
    expect(html).toContain("daily");
    expect(html).not.toContain("沒有綁定 schedule 插槽");
  });

  test("時間表有這個工作但停用時，不假裝會跑", () => {
    const html = page({
      scheduleEnabled: true,
      scheduleCube: "official.schedule.basic@1.0.1",
      scheduleDriver: "daily",
      scheduleJobs: [
        { id: "storage.cleanup", target: "storage.cleanup", at: "00:10", enabled: false },
      ],
    });
    expect(html).toContain("是停用狀態，所以不會自動清理");
  });

  test("時間表沒排 storage.cleanup 時，不假裝會跑", () => {
    const html = page({
      scheduleEnabled: true,
      scheduleCube: "official.schedule.basic@1.0.1",
      scheduleDriver: "daily",
      scheduleJobs: [{ id: "audit.purge", target: "audit.purge", at: "00:20", enabled: true }],
    });
    expect(html).toContain('沒有 <code class="font-mono">storage.cleanup</code> 這個工作');
  });
});

describe("系統設定：分頁", () => {
  test("五個分頁都有連結，且只畫目前分頁的內容", () => {
    const site = page({ tab: "site" });
    expect(site).toContain('href="/admin/settings?tab=site"');
    expect(site).toContain('href="/admin/settings?tab=storage"');
    expect(site).toContain('href="/admin/settings?tab=audit"');
    expect(site).toContain('href="/admin/settings?tab=queue"');
    expect(site).toContain('href="/admin/settings?tab=translations"');
    expect(site).toContain("站台名稱");
    // 站台分頁不該出現磁碟、稽核與排程的卡片。
    expect(site).not.toContain("Cube 儲存空間");
    expect(site).not.toContain("立即清除過期紀錄");
    expect(site).not.toContain("高／中／低共用並發數");

    const storage = page({ tab: "storage" });
    expect(storage).toContain("Cube 儲存空間");
    expect(storage).not.toContain("站台名稱");

    const audit = page({ tab: "audit" });
    expect(audit).toContain("立即清除過期紀錄");
    expect(audit).not.toContain("Cube 儲存空間");
  });

  test("排程分頁：四條 queue 的並發欄位與 3:2:1 規則，目前狀態用資料庫回來的數字", () => {
    const html = page({
      tab: "queue",
      queueStatus: {
        system: { queued: 0, running: 1, succeeded: 2, failed: 0, interrupted: 0 },
        high: { queued: 3, running: 2, succeeded: 0, failed: 1, interrupted: 0 },
        medium: { queued: 0, running: 0, succeeded: 0, failed: 0, interrupted: 0 },
        low: { queued: 1, running: 0, succeeded: 0, failed: 0, interrupted: 1 },
      },
      queueJobs: [],
    });
    for (const field of [
      "system",
      "high",
      "medium",
      "low",
      "testGlobal",
      "timeoutMinutes",
      "retentionDays",
    ]) {
      expect(html).toContain(`name="${field}"`);
    }
    expect(html).toContain('value="2"');
    expect(html).toContain('value="6"');
    expect(html).toContain("1–10080 分鐘");
    expect(html).toContain("3:2:1");
    expect(html).toContain("高、高、高、中、中、低");
    expect(html).toContain("不會自動重跑");
    expect(html).toContain("排程插槽目前未綁定");
    expect(html).toContain(">3<");
    expect(html).toContain(">1<");
  });

  test("排程分頁：最近執行顯示時間／耗時／摘要，失敗與中斷各有一顆重跑", () => {
    const html = page({
      tab: "queue",
      queueJobs: [
        {
          scheduleId: "nightly-scan",
          scheduledFor: 1_700_000_000_000,
          queue: "medium",
          target: "worker.scan",
          status: "failed",
          enqueuedAt: 1_699_999_999_000,
          startedAt: 1_700_000_000_000,
          finishedAt: 1_700_000_065_000,
          summary: "端點連不上",
          durationMs: 65_000,
        },
        {
          scheduleId: "was-running",
          scheduledFor: 1_700_000_100_000,
          queue: "high",
          target: "worker.check",
          status: "interrupted",
          enqueuedAt: 1_700_000_099_000,
          startedAt: 1_700_000_100_000,
          finishedAt: 1_700_000_102_000,
          summary: "平台重新啟動，執行中斷",
          durationMs: 2_000,
        },
        {
          scheduleId: "still-waiting",
          scheduledFor: 1_700_000_200_000,
          queue: "low",
          target: "worker.clean",
          status: "queued",
          enqueuedAt: 1_700_000_199_000,
          startedAt: null,
          finishedAt: null,
          summary: "",
          durationMs: null,
        },
      ],
    });
    expect(html).toContain("最近執行");
    expect(html).toContain("nightly-scan");
    expect(html).toContain("端點連不上");
    expect(html).toContain("1 分 5 秒");
    expect(html).toContain("was-running");
    expect(html).toContain("still-waiting");
    expect((html.match(/action="\/admin\/settings\/queue\/retry"/g) ?? []).length).toBe(2);
  });

  test("站台分頁寫出設定值與公開網址的來源", () => {
    const html = page({
      tab: "site",
      settings: {
        siteName: "訂單中心",
        defaultLocale: "zh-Hant",
        supportedLocales: ["zh-Hant"],
      },
      defaultAssistant: { slug: "page-helper", name: "頁面助手" },
      publicUrl: "https://cubes.example.com",
    });
    expect(html).toContain('value="訂單中心"');
    expect(html).toContain("https://cubes.example.com");
    expect(html).toContain("AICUBES_PUBLIC_URL");
    // 介面語言不在這張表單裡：那兩個值屬於語言插槽，表單只放站台自己的欄位。
    expect(html).not.toContain('name="defaultLocale"');
    expect(html).not.toContain('name="supportedLocales"');
    // 單節點沒有公開註冊：舊的「開放註冊」「密碼最短長度」控件已移除。
    expect(html).not.toContain('name="registration"');
    expect(html).not.toContain('name="passwordMinLength"');
  });

  test("語言插槽沒綁定：明說語言 API 呼叫會失敗、介面改用內建三語，並指出去哪裡綁", () => {
    const html = page({ tab: "site", localeSlot: { installed: true, bound: false, cube: null } });
    expect(html).toContain("語言 API 呼叫會失敗");
    expect(html).toContain("zh-Hant");
    expect(html).toContain("zh-Hans");
    expect(html).toContain("en");
    expect(html).toContain('href="/bindings/locale"');
    // 沒有可用的語言 API 時不畫表單：畫了就會變成假旋鈕。
    expect(html).not.toContain('action="/admin/settings/locale"');
    expect(html).not.toContain('name="action" value="default"');
  });

  test("語言插槽綁定之後：三條獨立的動作（設預設／新增／移除）與目前的清單", () => {
    const html = page({
      tab: "site",
      localeSlot: { installed: true, bound: true, cube: "official.locale.basic@1.0.0" },
      settings: {
        siteName: "Ai-Cubes",
        defaultLocale: "zh-Hant",
        supportedLocales: ["zh-Hant", "en"],
      },
    });
    expect(html).toContain("official.locale.basic@1.0.0");
    expect(html).toContain('action="/admin/settings/locale"');
    expect(html).toContain('value="default"');
    expect(html).toContain('value="add"');
    expect(html).toContain('value="remove"');
    // 預設語言不能移除：那一個 badge 沒有 remove 表單。
    expect(html).toContain("預設</span>");
    expect(html).not.toContain("語言 API 呼叫會失敗");
  });

  test("預設助手只顯示、不提供下拉：改要在 /assistants 的「頁面 → 助手」", () => {
    const html = page({ tab: "site", defaultAssistant: { slug: "page-helper", name: "頁面助手" } });
    expect(html).toContain("預設助手（頁面對應");
    expect(html).toContain("頁面助手");
    expect(html).toContain('href="/assistants"');
    // 系統設定不再有「選一個預設助手」的控件（那會變成第二個真相）。
    expect(html).not.toContain('name="defaultAssistantSlug"');
  });

  test("連 / 都沒設時要明白說「還沒有預設助手」，而不是默默挑一個", () => {
    const html = page({ tab: "site", defaultAssistant: null });
    expect(html).toContain("還沒有設定預設助手");
    expect(html).toContain("頁面對應");
    expect(html).toContain('href="/assistants"');
  });
});

const SAMPLE_TRANSLATIONS: NonNullable<SettingsInput["translations"]> = {
  locale: "en",
  languages: [
    { tag: "en", name: "English" },
    { tag: "ja", name: "日本語" },
  ],
  q: "",
  status: "all",
  page: 1,
  pageCount: 1,
  perPage: 40,
  total: 3,
  counts: { all: 3, base: 1, auto: 1, manual: 1, missing: 0 },
  rows: [
    {
      key: "擁有者",
      source: "manual",
      value: "Manual Owner",
      base: "Owner",
      auto: "Auto Owner",
      manual: "Manual Owner",
      fallback: "擁有者",
    },
    {
      key: "總覽",
      source: "auto",
      value: "Auto Overview",
      base: null,
      auto: "Auto Overview",
      manual: null,
      fallback: "總覽",
    },
    {
      key: "登入",
      source: "base",
      value: "Sign in",
      base: "Sign in",
      auto: null,
      manual: null,
      fallback: "登入",
    },
  ],
  edit: {
    key: "擁有者",
    source: "manual",
    value: "Manual Owner",
    base: "Owner",
    auto: "Auto Owner",
    manual: "Manual Owner",
    fallback: "擁有者",
    input: "Manual Owner",
  },
  dataDir: "/srv/aicubes/data",
};

describe("系統設定：翻譯分頁", () => {
  test("列出原文、目前譯文、來源與編輯入口；人工覆寫有重設", () => {
    const html = page({ tab: "translations", translations: SAMPLE_TRANSLATIONS });
    expect(html).toContain('href="/admin/settings?tab=translations"');
    expect(html).toContain("目標語言");
    expect(html).toContain("搜尋");
    expect(html).toContain("篩選");
    expect(html).toContain("目前共 3 條");
    expect(html).toContain("編輯翻譯");
    expect(html).toContain("Manual Owner");
    expect(html).toContain("Auto Overview");
    expect(html).toContain("Sign in");
    expect(html).toContain("/srv/aicubes/data/locales/en.json");
    expect(html).toContain("/srv/aicubes/data/locales/overrides/en.json");
    expect(html).toContain('name="text"');
    expect(html).toContain("要重設這筆人工覆寫嗎？");
    expect(html).toContain('value="reset"');
    // 不是把整份字典 Render 成 HTML 標籤：原文與譯文都只是文字。
    expect(html).not.toContain('<script>alert');
  });

  test("只有原文語言時，明確說沒有可編輯的目標語言", () => {
    const html = page({
      tab: "translations",
      translations: {
        ...SAMPLE_TRANSLATIONS,
        locale: null,
        languages: [],
        rows: [],
        total: 0,
        counts: { all: 0, base: 0, auto: 0, manual: 0, missing: 0 },
        edit: null,
      },
    });
    expect(html).toContain("沒有可編輯的目標語言");
    expect(html).not.toContain("篩選");
  });
});
