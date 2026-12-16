/**
 * 排程佇列的並發、逾時與歷史設定（v8.70／v8.71／v8.72）。
 *
 * 四條 queue 的並發數字、每次工作的逾時上限與歷史保留天數是**平台設定**，不是
 * 任何一顆 Cube 的設定：排程 Cube 只決定什麼時候有工作、工作的重要度；怎麼在
 * 四條 queue 之間分名額、一次工作最多跑多久、執行紀錄留多久是平台的執行政策。
 * 所以它存在系統庫的 `settings`，由系統設定的「排程」分頁改。
 *
 * ## 為什麼是「每條 queue 上限 ＋ 測試全域上限」
 *
 * - 每條 queue 各自的上限讓高／中／低不會互相吃光（低級至少有自己的名額）。
 * - 高／中／低再共用一個全域測試上限，才不會四條加起來把機器打爆。
 * - `system` 是平台自己的維護工作，**不計入測試全域上限**：先給它獨立額度，
 *   否則凌晨的清理、稽核 purge 會排在數小時的測試後面等。
 *
 * 權重（高 3／中 2／低 1）目前固定，存在程式常數；這裡管的是「可以同時跑幾個」、
 * 「一次工作最多跑多久」與「歷史紀錄留幾天」。
 *
 * ## 壞值怎麼處理
 *
 * 讀到壞資料時**不讓排程停掉**：記一行警告、退回預設值。預設值只是「可以開機
 * 並跑起來」的起點，管理員要調到符合這台機器的數字。
 */
import { getSetting, setSetting } from "@aicubes/kernel";
import type { PlatformStore } from "@aicubes/kernel";
import { PLATFORM_SETTING_KEYS } from "@aicubes/shared";
import { z } from "zod";

/** 每條 queue 一個整數，四條加起來不能超過這個上限。 */
const MAX_CONCURRENCY = 64;
/** 歷史保留最多 10 年；下限 1 天。 */
const MAX_RETENTION_DAYS = 3650;
/** 一次工作最多 7 天；下限 1 分鐘。 */
const MAX_TIMEOUT_MINUTES = 10080;
/**
 * 預設值：系統 2；高 3／中 2／低 1；測試全域 6（＝高＋中＋低）；
 * 工作逾時 360 分鐘（6 小時）；歷史保留 30 天。
 */
export const DEFAULT_SCHEDULE_QUEUE_SETTINGS = {
  system: 2,
  high: 3,
  medium: 2,
  low: 1,
  testGlobal: 6,
  timeoutMinutes: 360,
  retentionDays: 30,
} as const;

function concurrency(label: string) {
  return z
    .coerce.number({
      invalid_type_error: `${label}必須是整數`,
    })
    .int(`${label}必須是整數`)
    .min(1, `${label}至少 1`)
    .max(MAX_CONCURRENCY, `${label}最多 ${MAX_CONCURRENCY}`);
}

export const scheduleQueueSettingsSchema = z
  .object({
    system: concurrency("system 並發數"),
    high: concurrency("high 並發數"),
    medium: concurrency("medium 並發數"),
    low: concurrency("low 並發數"),
    testGlobal: concurrency("高／中／低共用並發數"),
    // 舊設定（v8.70／v8.71）沒有這欄：補預設值，不要因為多一個欄位就把並發數字
    // 或保留天數一起退回出廠值。`strict()` 仍然擋其他打錯的欄位。
    timeoutMinutes: z
      .coerce.number({ invalid_type_error: "工作逾時必須是整數" })
      .int("工作逾時必須是整數")
      .min(1, "工作逾時至少 1 分鐘")
      .max(MAX_TIMEOUT_MINUTES, `工作逾時最多 ${MAX_TIMEOUT_MINUTES} 分鐘`)
      .default(360),
    // 舊設定（v8.70）沒有這欄：補預設值，不要因為多一個欄位就把五個並發數字
    // 一起退回出廠值。`strict()` 仍然擋其他打錯的欄位。
    retentionDays: z
      .coerce.number({ invalid_type_error: "歷史保留天數必須是整數" })
      .int("歷史保留天數必須是整數")
      .min(1, "歷史保留天數至少 1 天")
      .max(MAX_RETENTION_DAYS, `歷史保留天數最多 ${MAX_RETENTION_DAYS} 天`)
      .default(30),
  })
  .strict();

export type ScheduleQueueSettings = z.infer<typeof scheduleQueueSettingsSchema>;

/** 讀目前設定；壞值退回預設值並留一行警告。 */
export async function loadScheduleQueueSettings(
  store: PlatformStore,
): Promise<ScheduleQueueSettings> {
  const raw = await getSetting<unknown>(
    store,
    PLATFORM_SETTING_KEYS.scheduleQueue,
    DEFAULT_SCHEDULE_QUEUE_SETTINGS,
  );
  const parsed = scheduleQueueSettingsSchema.safeParse(raw);
  if (parsed.success) return parsed.data;
  console.warn(
    "[schedule-queue] 佇列設定不合法，使用預設值：",
    parsed.error.issues[0]?.message ?? "形狀不對",
  );
  return { ...DEFAULT_SCHEDULE_QUEUE_SETTINGS };
}

/** 存設定；呼叫端要自己 `kickScheduleQueue()` 讓新額度立刻生效。 */
export async function saveScheduleQueueSettings(
  store: PlatformStore,
  input: unknown,
): Promise<ScheduleQueueSettings> {
  const parsed = scheduleQueueSettingsSchema.parse(input);
  await setSetting(store, PLATFORM_SETTING_KEYS.scheduleQueue, parsed);
  return parsed;
}
