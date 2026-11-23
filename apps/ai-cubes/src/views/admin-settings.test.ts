/**
 * 系統設定頁：三個分頁（站台／磁碟／稽核）與「自動清理」的說明文字。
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
  role: "system_admin",
  status: "active",
  workspaceId: null,
  workspaceSlug: null,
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
      registration: true,
      passwordMinLength: 8,
    },
    defaultAssistant: { slug: "page-helper", name: "頁面助手" },
    publicUrl: "http://localhost:7000",
    ...overrides,
  }));
}

describe("系統設定：自動清理的排程說明", () => {
  test("schedule 插槽沒綁定時明說不會執行", () => {
    const html = page({ scheduleEnabled: false });
    expect(html).toContain("沒有綁定 schedule 插槽，所以自動清理不會執行");
    expect(html).toContain('href="/admin/bindings/schedule"');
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
  test("三個分頁都有連結，且只畫目前分頁的內容", () => {
    const site = page({ tab: "site" });
    expect(site).toContain('href="/admin/settings?tab=site"');
    expect(site).toContain('href="/admin/settings?tab=storage"');
    expect(site).toContain('href="/admin/settings?tab=audit"');
    expect(site).toContain("站台名稱");
    // 站台分頁不該出現磁碟與稽核的卡片。
    expect(site).not.toContain("Cube 儲存空間");
    expect(site).not.toContain("立即清除過期紀錄");

    const storage = page({ tab: "storage" });
    expect(storage).toContain("Cube 儲存空間");
    expect(storage).not.toContain("站台名稱");

    const audit = page({ tab: "audit" });
    expect(audit).toContain("立即清除過期紀錄");
    expect(audit).not.toContain("Cube 儲存空間");
  });

  test("站台分頁寫出設定值與公開網址的來源", () => {
    const html = page({
      tab: "site",
      settings: {
        siteName: "訂單中心",
        registration: false,
        passwordMinLength: 12,
      },
      defaultAssistant: { slug: "page-helper", name: "頁面助手" },
      publicUrl: "https://cubes.example.com",
    });
    expect(html).toContain('value="訂單中心"');
    expect(html).toContain("https://cubes.example.com");
    expect(html).toContain("AICUBES_PUBLIC_URL");
    expect(html).toContain('value="12"');
    // 沒勾 registration 時 checkbox 不帶 checked。
    const registration = html.slice(html.indexOf('name="registration"'));
    expect(registration.slice(0, 120)).not.toContain("checked");
  });

  test("預設助手只顯示、不提供下拉：改要在 /admin/assistants 的「頁面 → 助手」", () => {
    const html = page({ tab: "site", defaultAssistant: { slug: "page-helper", name: "頁面助手" } });
    expect(html).toContain("預設助手（頁面對應");
    expect(html).toContain("頁面助手");
    expect(html).toContain('href="/admin/assistants"');
    // 系統設定不再有「選一個預設助手」的控件（那會變成第二個真相）。
    expect(html).not.toContain('name="defaultAssistantSlug"');
  });

  test("連 / 都沒設時要明白說「還沒有預設助手」，而不是默默挑一個", () => {
    const html = page({ tab: "site", defaultAssistant: null });
    expect(html).toContain("還沒有設定預設助手");
    expect(html).toContain("頁面對應");
    expect(html).toContain('href="/admin/assistants"');
  });
});
