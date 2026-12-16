/**
 * 系統設定 → 排程分頁的路由（v8.70）。
 *
 * 設定值的 schema／預設在 service 測；這裡盯的是真正走一次 HTTP：
 * 分頁進得去、五個欄位畫得出來、存檔有寫進 `settings`、非法值不會覆蓋舊值。
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { openStore } from "@aicubes/kernel";
import type { PlatformStore } from "@aicubes/kernel";
import { PLATFORM_SETTING_KEYS } from "@aicubes/shared";
import type { SessionUser } from "@aicubes/shared";
import type { AppConfig, Deps } from "../config";
import type { AppEnv } from "../middleware/session";
import { getSetting } from "@aicubes/kernel";
import { loadScheduleQueueSettings } from "../services/schedule-queue-settings";
import { testDeps } from "../services/test-support";
import { adminRoutes } from "./admin";

const USER: SessionUser = {
  id: "usr_queue_test",
  email: "queue@example.com",
  displayName: "測試管理員",
  role: "owner",
  status: "active",
};

describe("系統設定：排程佇列分頁", () => {
  let store: PlatformStore;
  let app: Hono<AppEnv>;

  beforeAll(async () => {
    store = await openStore(":memory:");
    const deps: Deps = testDeps(
      store,
      { publicUrl: "http://localhost:7000" } as unknown as AppConfig,
    );
    app = new Hono<AppEnv>();
    app.use("*", async (c, next) => {
      c.set("user", USER);
      await next();
    });
    app.route("/", adminRoutes(deps));
  });

  afterAll(async () => {
    await store.close();
  });

  test("GET ?tab=queue：七個設定欄位、目前狀態與最近執行", async () => {
    const res = await app.request("/admin/settings?tab=queue");
    expect(res.status).toBe(200);
    const html = await res.text();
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
    expect(html).toContain('action="/admin/settings/queue"');
    expect(html).toContain("3:2:1");
    expect(html).toContain("目前狀態");
    expect(html).toContain("最近執行");
  });

  test("POST 合法設定：存進 settings，302 回排程分頁", async () => {
    const res = await app.request("/admin/settings/queue", {
      method: "POST",
      body: new URLSearchParams({
        system: "4",
        high: "8",
        medium: "3",
        low: "2",
        testGlobal: "9",
        timeoutMinutes: "120",
        retentionDays: "60",
      }),
    });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toContain("/admin/settings?tab=queue");
    expect(res.headers.get("location")).toContain("ok=");
    expect(await getSetting<unknown>(store, PLATFORM_SETTING_KEYS.scheduleQueue, null)).toEqual({
      system: 4,
      high: 8,
      medium: 3,
      low: 2,
      testGlobal: 9,
      timeoutMinutes: 120,
      retentionDays: 60,
    });
  });

  test("POST 非法設定：不覆蓋舊值，302 帶錯誤訊息", async () => {
    const res = await app.request("/admin/settings/queue", {
      method: "POST",
      body: new URLSearchParams({
        system: "0",
        high: "8",
        medium: "3",
        low: "2",
        testGlobal: "9",
        timeoutMinutes: "120",
        retentionDays: "60",
      }),
    });
    expect(res.status).toBe(302);
    const location = res.headers.get("location") ?? "";
    expect(location).toContain("/admin/settings?tab=queue");
    expect(location).toContain("error=");
    // 前面的成功值還在。
    expect(await loadScheduleQueueSettings(store)).toEqual({
      system: 4,
      high: 8,
      medium: 3,
      low: 2,
      testGlobal: 9,
      timeoutMinutes: 120,
      retentionDays: 60,
    });
  });

  test("POST 逾時 0 分鐘：不覆蓋舊值", async () => {
    const res = await app.request("/admin/settings/queue", {
      method: "POST",
      body: new URLSearchParams({
        system: "4",
        high: "8",
        medium: "3",
        low: "2",
        testGlobal: "9",
        timeoutMinutes: "0",
        retentionDays: "60",
      }),
    });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toContain("error=");
    expect((await loadScheduleQueueSettings(store)).timeoutMinutes).toBe(120);
  });

  test("POST 重跑：failed 列另插一筆 queued，原本的留著", async () => {
    const scheduledFor = 1_700_000_123_000;
    await store.run(
      `INSERT INTO schedule_queue
         (schedule_id, scheduled_for, queue, target, status, enqueued_at, started_at, finished_at, summary)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      "retry-me",
      scheduledFor,
      "medium",
      "worker.scan",
      "failed",
      scheduledFor - 100,
      scheduledFor - 90,
      scheduledFor,
      "壞了",
    );
    const res = await app.request("/admin/settings/queue/retry", {
      method: "POST",
      body: new URLSearchParams({
        scheduleId: "retry-me",
        scheduledFor: String(scheduledFor),
      }),
    });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toContain("/admin/settings?tab=queue");
    expect(res.headers.get("location")).toContain("ok=");
    const rows = await store.all<{ scheduled_for: number; status: string; summary: string }>(
      "SELECT scheduled_for, status, summary FROM schedule_queue WHERE schedule_id = ? ORDER BY scheduled_for",
      "retry-me",
    );
    expect(rows.length).toBe(2);
    expect(rows[0]).toEqual({ scheduled_for: scheduledFor, status: "failed", summary: "壞了" });
    expect(rows[1].status).toBe("queued");
    expect(rows[1].scheduled_for).not.toBe(scheduledFor);
  });

  test("POST 重跑：不是 failed／interrupted 的列不接受", async () => {
    const scheduledFor = 1_700_000_123_999;
    await store.run(
      `INSERT INTO schedule_queue
         (schedule_id, scheduled_for, queue, target, status, enqueued_at, started_at, finished_at, summary)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      "ok-already",
      scheduledFor,
      "medium",
      "worker.scan",
      "succeeded",
      scheduledFor - 100,
      scheduledFor - 90,
      scheduledFor,
      "好了",
    );
    const res = await app.request("/admin/settings/queue/retry", {
      method: "POST",
      body: new URLSearchParams({
        scheduleId: "ok-already",
        scheduledFor: String(scheduledFor),
      }),
    });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toContain("error=");
    const rows = await store.all<{ count: number }>(
      "SELECT COUNT(*) AS count FROM schedule_queue WHERE schedule_id = ?",
      "ok-already",
    );
    expect(rows[0].count).toBe(1);
  });
});
