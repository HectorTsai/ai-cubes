/**
 * 排程佇列的歷史與保留（v8.71）。
 *
 * ## 為什麼要有這個模組
 *
 * v8.70 的 worker 已經把每一次工作的開始／結束／摘要寫進 `schedule_queue`，
 * 但系統設定頁只看得到「各狀態有幾筆」。半夜跑了什麼、跑多久、失敗原因，
 * 畫面沒有地方看 —— 這裡補上「最近執行」與「保留策略」，不動 worker 的
 * 排隊／並發語義。
 *
 * ## 保留策略
 *
 * 只清 terminal（`succeeded`／`failed`／`interrupted`）而且已經超過保留天數
 * 的列。`queued`／`running` 永遠不動：前者還沒跑、後者正在跑，刪掉等於弄丟
 * 工作。保留天數由 `settings.schedule.queue.retentionDays` 決定，預設 30 天。
 *
 * ## 為什麼是獨立的模組
 *
 * `schedule-jobs.ts` 需要 `pruneScheduleQueue()` 當平台動作，而 `schedule-queue.ts`
 * 需要 `listScheduleQueueJobs()` 餵畫面；兩邊不能互相 import 成一圈。這一支只
 * 依賴 kernel 的 store，型別從 `schedule-queue.ts` **type-only** 借過來（編譯後
 * 沒有執行期 import，不會成環）。
 *
 * @module
 */
import type { PlatformStore } from "@aicubes/kernel";
import type { ScheduleQueueName, ScheduleQueueStatus } from "./schedule-queue";

const DAY_MS = 24 * 60 * 60 * 1000;

/** 系統設定頁預設抓多少筆；資料庫裡的完整歷史仍由保留策略決定長度。 */
export const SCHEDULE_QUEUE_HISTORY_LIMIT = 50;
/** 查詢上限：給未來的分頁或測試用，避免一次把整張表拉進記憶體。 */
export const SCHEDULE_QUEUE_HISTORY_MAX = 500;

export interface ScheduleQueueHistoryItem {
  scheduleId: string;
  scheduledFor: number;
  queue: ScheduleQueueName;
  target: string;
  status: ScheduleQueueStatus;
  enqueuedAt: number;
  startedAt: number | null;
  finishedAt: number | null;
  summary: string;
  /** 已經結束的工作＝結束−開始；執行中＝現在−開始；還沒開始＝null。 */
  durationMs: number | null;
}

interface HistoryRow {
  schedule_id: string;
  scheduled_for: number;
  queue: string;
  target: string;
  status: string;
  enqueued_at: number;
  started_at: number | null;
  finished_at: number | null;
  summary: string | null;
}

function durationOf(row: HistoryRow, now: number): number | null {
  if (row.started_at == null) return null;
  if (row.finished_at != null) return Math.max(0, row.finished_at - row.started_at);
  if (row.status === "running") return Math.max(0, now - row.started_at);
  return null;
}

/**
 * 最近的執行紀錄，新的在前。
 *
 * 排序用 `enqueued_at`（工作什麼時候進佇列），不是 `scheduled_for`：重試列會用
 * 當下的時間當新的 `scheduled_for`，而「剛剛又排了一次」應該排在最上面。
 */
export async function listScheduleQueueJobs(
  store: PlatformStore,
  limit = SCHEDULE_QUEUE_HISTORY_LIMIT,
  now = Date.now(),
): Promise<ScheduleQueueHistoryItem[]> {
  const safeLimit = Math.max(
    1,
    Math.min(SCHEDULE_QUEUE_HISTORY_MAX, Math.floor(Number(limit) || SCHEDULE_QUEUE_HISTORY_LIMIT)),
  );
  const rows = await store.all<HistoryRow>(
    `SELECT schedule_id, scheduled_for, queue, target, status, enqueued_at,
            started_at, finished_at, summary
       FROM schedule_queue
      ORDER BY enqueued_at DESC, scheduled_for DESC, schedule_id ASC
      LIMIT ?`,
    safeLimit,
  );
  return rows.map((row) => ({
    scheduleId: row.schedule_id,
    scheduledFor: row.scheduled_for,
    queue: row.queue as ScheduleQueueName,
    target: row.target,
    status: row.status as ScheduleQueueStatus,
    enqueuedAt: row.enqueued_at,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    summary: row.summary ?? "",
    durationMs: durationOf(row, now),
  }));
}

/**
 * 刪掉超過保留天數的 terminal 紀錄；回傳實際刪了幾筆。
 *
 * 用 `COALESCE(finished_at, enqueued_at)` 是為了舊資料：以前的列一定有
 * `finished_at`，但壞掉的資料不該因為它 NULL 就永遠清不掉。`queued`／`running`
 * 不在條件裡，這兩個狀態不能被清理。
 */
export async function pruneScheduleQueue(
  store: PlatformStore,
  retentionDays: number,
  now = Date.now(),
): Promise<number> {
  const days = Math.max(1, Math.floor(Number(retentionDays) || 1));
  const cutoff = now - days * DAY_MS;
  return await store.transaction(async (tx) => {
    const counted = await tx.get<{ count: number }>(
      `SELECT COUNT(*) AS count
         FROM schedule_queue
        WHERE status IN ('succeeded', 'failed', 'interrupted')
          AND COALESCE(finished_at, enqueued_at) < ?`,
      cutoff,
    );
    const count = Number(counted?.count ?? 0);
    if (count === 0) return 0;
    await tx.run(
      `DELETE FROM schedule_queue
        WHERE status IN ('succeeded', 'failed', 'interrupted')
          AND COALESCE(finished_at, enqueued_at) < ?`,
      cutoff,
    );
    return count;
  });
}
