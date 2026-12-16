/**
 * 排程佇列並發、逾時與歷史設定：預設值、來回、壞值退回。
 *
 * 五個並發數字、一次工作的逾時上限與歷史保留天數，是平台自己的執行政策。存進
 * `settings` 的 `schedule.queue`，由系統設定的「排程」分頁改；讀不到或寫壞時不讓
 * worker 停掉，退回預設值。舊設定缺 `timeoutMinutes`／`retentionDays` 時逐欄補
 * 預設（360 分鐘／30 天），不要把前面的並發值一起退回。
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { getSetting, openStore, setSetting } from "@aicubes/kernel";
import type { PlatformStore } from "@aicubes/kernel";
import { PLATFORM_SETTING_KEYS } from "@aicubes/shared";
import {
  DEFAULT_SCHEDULE_QUEUE_SETTINGS,
  loadScheduleQueueSettings,
  saveScheduleQueueSettings,
  scheduleQueueSettingsSchema,
} from "./schedule-queue-settings";

let store: PlatformStore;

beforeEach(async () => {
  store = await openStore(":memory:");
});

afterEach(async () => {
  await store.close();
});

describe("scheduleQueueSettingsSchema", () => {
  test("五個並發＋逾時＋保留天數都是整數；字串表單值可以收斂", () => {
    expect(
      scheduleQueueSettingsSchema.parse({
        system: "2",
        high: "3",
        medium: "2",
        low: "1",
        testGlobal: "6",
        timeoutMinutes: "90",
        retentionDays: "45",
      }),
    ).toEqual({
      system: 2,
      high: 3,
      medium: 2,
      low: 1,
      testGlobal: 6,
      timeoutMinutes: 90,
      retentionDays: 45,
    });
  });

  test("舊設定沒有逾時／保留天數：補 360 分鐘／30 天，不會把並發值一起退回出廠", () => {
    expect(
      scheduleQueueSettingsSchema.parse({
        system: 8,
        high: 9,
        medium: 4,
        low: 2,
        testGlobal: 10,
      }),
    ).toEqual({
      system: 8,
      high: 9,
      medium: 4,
      low: 2,
      testGlobal: 10,
      timeoutMinutes: 360,
      retentionDays: 30,
    });
  });

  test("0、超出上限、小數、缺欄位、多餘欄位都擋下來", () => {
    const base = {
      system: 2,
      high: 3,
      medium: 2,
      low: 1,
      testGlobal: 6,
      timeoutMinutes: 360,
      retentionDays: 30,
    };
    expect(scheduleQueueSettingsSchema.safeParse({ ...base, high: 0 }).success).toBe(false);
    expect(scheduleQueueSettingsSchema.safeParse({ ...base, high: 65 }).success).toBe(false);
    expect(scheduleQueueSettingsSchema.safeParse({ ...base, high: 1.5 }).success).toBe(false);
    expect(scheduleQueueSettingsSchema.safeParse({ ...base, high: "nope" }).success).toBe(false);
    expect(scheduleQueueSettingsSchema.safeParse({ ...base, testGlobal: undefined }).success).toBe(false);
    expect(scheduleQueueSettingsSchema.safeParse({ ...base, timeoutMinutes: 0 }).success).toBe(false);
    expect(scheduleQueueSettingsSchema.safeParse({ ...base, timeoutMinutes: 10081 }).success).toBe(false);
    expect(scheduleQueueSettingsSchema.safeParse({ ...base, timeoutMinutes: 1.5 }).success).toBe(false);
    expect(scheduleQueueSettingsSchema.safeParse({ ...base, retentionDays: 0 }).success).toBe(false);
    expect(scheduleQueueSettingsSchema.safeParse({ ...base, retentionDays: 3651 }).success).toBe(false);
    expect(scheduleQueueSettingsSchema.safeParse({ ...base, retentionDays: 1.5 }).success).toBe(false);
    expect(scheduleQueueSettingsSchema.safeParse({ ...base, extra: 1 }).success).toBe(false);
  });
});

describe("讀寫與壞值", () => {
  test("沒有存過就用預設值", async () => {
    expect(await loadScheduleQueueSettings(store)).toEqual(DEFAULT_SCHEDULE_QUEUE_SETTINGS);
  });

  test("存進去、讀回來是同一個設定", async () => {
    const next = {
      system: 4,
      high: 8,
      medium: 4,
      low: 2,
      testGlobal: 10,
      timeoutMinutes: 90,
      retentionDays: 90,
    };
    expect(await saveScheduleQueueSettings(store, next)).toEqual(next);
    expect(await loadScheduleQueueSettings(store)).toEqual(next);
    expect(await getSetting<unknown>(store, PLATFORM_SETTING_KEYS.scheduleQueue, null)).toEqual(next);
  });

  test("資料庫裡是壞值：不要讓 worker 停掉，記警告後退回預設值", async () => {
    await setSetting(store, PLATFORM_SETTING_KEYS.scheduleQueue, { system: 0, high: "x" });
    expect(await loadScheduleQueueSettings(store)).toEqual(DEFAULT_SCHEDULE_QUEUE_SETTINGS);
  });
});
