/**
 * 排程佇列（v8.70）：平台不再被排程工作綁住。
 *
 * ## 為什麼需要它
 *
 * 排程引擎以前是在 tick 裡 `await runScheduledJob()`：一個跑三小時的插槽動作
 * 會讓之後所有到期工作延後、平台的週期工作也停。v8.70 起排程只負責「到點」：
 * 到期工作先寫進 `schedule_queue`，由這裡的 worker 在背景執行；排程引擎跑完
 * 入隊就返回。這一層同時負責「同時跑幾個」與「四條 queue 誰先跑」。
 *
 * ## 四條 queue 與並發
 *
 * - `system`：平台自己的維護動作（`storage.cleanup`、`audit.purge` 等）。有自己的
 *   並發上限，**不跟測試共用**，免得凌晨清理排在數小時的測試後面。
 * - `high`／`medium`／`low`：插槽動作依 `priority` 分級。高 3／中 2／低 1 的
 *   加權輪替（每 6 次開始名額依序 高、高、高、中、中、低）；輪到空 queue 或
 *   已達該 queue 的並發上限就跳到下一條。高／中／低另共用一個測試全域上限。
 *
 * 權重是**開始次數**的比例，不是執行時間比例（時長未知）。正在跑的工作不會被
 * 搶走；低級也不會永遠排不到（每輪至少有一次機會）。系統 queue 不參與 3:2:1。
 *
 * ## 執行與狀態
 *
 * worker 從資料庫算 `running` 的數量（不是只看記憶體），所以重啟後不會把上次
 * 跑一半的工作算成還在跑。開機時先 `recover()`：上次的 `running` 一律改成
 * `interrupted`，**不自動重跑**——長工作重試可能重複花費／重複執行；下一次排程
 * 到期再跑。`queued` 的保留，重啟後繼續排。
 *
 * 入隊用 `INSERT OR IGNORE`：主鍵 `(schedule_id, scheduled_for)` 是這次到期的
 * 身分；schedule-cube 的 `runOnStart` 在重啟後會再看到同一次，去重才不會重複跑。
 *
 * 呼叫端（排程引擎）只入隊、踢一下 worker；worker 跑的 `runScheduledJob()` 可以
 * 幾小時。平台自己只保留一個 schedule 引擎 timer，worker 沒有 timer：工作完成
 * 與入隊都會踢它，下一個排程 tick 也會再踢一次（失敗後的回復機會）。
 *
 * ## 歷史與重跑（v8.71）
 *
 * 每次執行都留在 `schedule_queue`（`schedule-queue-history.ts` 負責列出與保留）。
 * 平台每天會把 `schedule.prune` 排進 system queue，清掉超過保留天數的 terminal
 * 列；`queued`／`running` 不會被清。失敗或中斷的工作可以「手動重跑」：保留原來
 * 的失敗列，另插一筆新的 queued 列（新的 `scheduled_for`），**不自動重試**。
 *
 * ## 逾時契約（v8.72）
 *
 * 每次工作從 `started_at` 起算，上限是 `settings.schedule.queue.timeoutMinutes`
 * （1–10080 分鐘，預設 360＝6 小時）。到期時 worker 會：
 *
 * 1. abort 交給 `run()` 的 `AbortSignal`（payload 也帶 `timeoutMs`／`deadlineAt`）；
 * 2. 把這一列標成 `failed`，摘要寫「工作逾時（…）」；
 * 3. 不再等這次執行，立即釋放 queue 名額並 kick 下一個工作。
 *
 * `run()` 在**同一個程序**執行，所以取消是合作式的：遵守 signal 的 cube 可以真的
 * 停下來；不理 signal 的 cube 仍會留在背景跑，但平台不再等它，晚到的成功／失敗
 * 也不會覆寫已寫入的逾時結果。要強制終止程序只能把插槽動作移進可終止的 worker，
 * 那是另一個執行模型，不在這個契約裡。
 */
import type { PlatformStore, ScheduleJob } from "@aicubes/kernel";
import { normalizeSchedulePriority } from "@aicubes/kernel";
import type { Deps } from "../config";
import { isKnownTarget, isPlatformTarget, runScheduledJob } from "./schedule-jobs";
import type { ScheduledJobOutcome, ScheduledJobRunContext } from "./schedule-jobs";
import { loadScheduleQueueSettings } from "./schedule-queue-settings";
import type { ScheduleQueueSettings } from "./schedule-queue-settings";

export const SCHEDULE_QUEUE_NAMES = ["system", "high", "medium", "low"] as const;
export type ScheduleQueueName = (typeof SCHEDULE_QUEUE_NAMES)[number];

export const SCHEDULE_QUEUE_STATUSES = [
  "queued",
  "running",
  "succeeded",
  "failed",
  "interrupted",
] as const;
export type ScheduleQueueStatus = (typeof SCHEDULE_QUEUE_STATUSES)[number];

/** 平台每天自動排進 system queue 的歷史清理（不是 schedule-cube 的工作）。 */
export const SCHEDULE_QUEUE_PRUNE_JOB_ID = "platform.queue-prune";
export const SCHEDULE_QUEUE_PRUNE_TARGET = "schedule.prune";

/**
 * 高／中／低輪替的固定循環。改權重就改這一個陣列；`system` 不在裡面。
 */
export const SCHEDULE_TEST_CYCLE = ["high", "high", "high", "medium", "medium", "low"] as const;
type TestQueueName = "high" | "medium" | "low";

/** 資料庫裡的一列。欄位名沿用表名，避免兩套命名互相比對時看錯。 */
interface ScheduleQueueRow {
  schedule_id: string;
  scheduled_for: number;
  queue: ScheduleQueueName;
  target: string;
  status: ScheduleQueueStatus;
  enqueued_at: number;
  started_at: number | null;
  finished_at: number | null;
  summary: string;
}

export interface ScheduleQueueCounts {
  queued: number;
  running: number;
  succeeded: number;
  failed: number;
  interrupted: number;
}

export type ScheduleQueueStatusMap = Record<ScheduleQueueName, ScheduleQueueCounts>;

export interface ScheduleQueueWorker {
  /** 立刻嘗試補滿空閒名額；回傳的是這一輪 dispatch 完成，不是工作跑完。 */
  kick(): Promise<void>;
  stop(): void;
}

/** 測試／未來替代執行器：跟真的 `runScheduledJob()` 拿同一份逾時契約。 */
export type ScheduleQueueExecutor = (
  job: ScheduleJob,
  context: ScheduledJobRunContext,
) => Promise<ScheduledJobOutcome>;

export interface ScheduleQueueWorkerOptions {
  /** 測試用：代替真的載入插槽、呼叫 `run()`。 */
  execute?: ScheduleQueueExecutor;
  /**
   * 測試用：覆蓋 `settings.schedule.queue.timeoutMinutes` 換算出的毫秒數。
   * 正式路徑不傳，一律照系統設定；測試需要毫秒級期限才用這個欄位。
   */
  timeoutMs?: number;
}

type InternalWorker = ScheduleQueueWorker & {
  store: PlatformStore;
  recover(): Promise<void>;
};

/** 這一筆到期工作要進哪一條 queue；不合法的 target 回 `null`（不該入隊）。 */
export function scheduleQueueOf(
  job: Pick<ScheduleJob, "target" | "priority">,
): ScheduleQueueName | null {
  if (!isKnownTarget(job.target)) return null;
  if (isPlatformTarget(job.target)) return "system";
  return normalizeSchedulePriority(job.priority);
}

function emptyCounts(): ScheduleQueueCounts {
  return { queued: 0, running: 0, succeeded: 0, failed: 0, interrupted: 0 };
}

function statusMapFromRows(rows: { queue: string; status: string; count: number }[]): ScheduleQueueStatusMap {
  const map = {} as ScheduleQueueStatusMap;
  for (const queue of SCHEDULE_QUEUE_NAMES) map[queue] = emptyCounts();
  for (const row of rows) {
    if (!(SCHEDULE_QUEUE_NAMES as readonly string[]).includes(row.queue)) continue;
    if (!(SCHEDULE_QUEUE_STATUSES as readonly string[]).includes(row.status)) continue;
    map[row.queue as ScheduleQueueName][row.status as ScheduleQueueStatus] = Number(row.count) || 0;
  }
  return map;
}

/** 給系統設定頁看的目前佇列狀態（依 queue 與 status 分組）。 */
export async function scheduleQueueStatus(store: PlatformStore): Promise<ScheduleQueueStatusMap> {
  const rows = await store.all<{ queue: string; status: string; count: number }>(
    "SELECT queue, status, COUNT(*) AS count FROM schedule_queue GROUP BY queue, status",
  );
  return statusMapFromRows(rows);
}

async function countsByQueue(
  store: PlatformStore,
  status: "queued" | "running",
): Promise<Record<ScheduleQueueName, number>> {
  const rows = await store.all<{ queue: string; count: number }>(
    "SELECT queue, COUNT(*) AS count FROM schedule_queue WHERE status = ? GROUP BY queue",
    status,
  );
  const counts = {} as Record<ScheduleQueueName, number>;
  for (const queue of SCHEDULE_QUEUE_NAMES) counts[queue] = 0;
  for (const row of rows) {
    if ((SCHEDULE_QUEUE_NAMES as readonly string[]).includes(row.queue)) {
      counts[row.queue as ScheduleQueueName] = Number(row.count) || 0;
    }
  }
  return counts;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function truncateSummary(summary: string): string {
  return summary.slice(0, 500);
}

/** 給人看的逾時長度：6 小時、90 分鐘、30 秒、250 毫秒。 */
function timeoutLabel(ms: number): string {
  if (ms >= 3_600_000 && ms % 3_600_000 === 0) return `${ms / 3_600_000} 小時`;
  if (ms >= 60_000 && ms % 60_000 === 0) return `${ms / 60_000} 分鐘`;
  if (ms >= 1_000 && ms % 1_000 === 0) return `${ms / 1_000} 秒`;
  return `${ms} 毫秒`;
}

function timeoutSummary(ms: number): string {
  return `工作逾時（${timeoutLabel(ms)}）：已送出取消訊號，平台不再等待`;
}

/**
 * 用一個 AbortController 包住一次執行，並在期限到了就停止等待。
 *
 * - 正常結束：回傳執行器給的 outcome；`finally` 清掉計時器。
 * - 到期：先 abort signal，再回傳 timeout outcome。`expired` 是 authoritative
 *   的旗標：即使執行器剛好在此刻回成功，也不能把逾時翻成功。
 * - 執行器不理 signal 也不會卡住 worker：`work` 只在背景繼續，晚到的結果只記
 *   一行警告，不寫回資料庫（`launch()` 只會 `finish()` 一次）。
 */
async function executeWithDeadline(
  execute: ScheduleQueueExecutor,
  job: ScheduleJob,
  timeoutMs: number,
  deadlineAt: number,
): Promise<ScheduledJobOutcome> {
  const controller = new AbortController();
  let expired = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeout = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => {
      expired = true;
      controller.abort(new Error(`工作逾時（${timeoutLabel(timeoutMs)}）`));
      resolve("timeout");
    }, Math.max(0, deadlineAt - Date.now()));
  });
  // 執行器自己丟出的錯也在這裡收成 failed；`work` 永不 reject，避免 unhandled。
  const work = (async (): Promise<ScheduledJobOutcome> => {
    try {
      return await execute(job, {
        signal: controller.signal,
        timeoutMs,
        deadlineAt,
      });
    } catch (error) {
      return { ok: false, summary: messageOf(error) };
    }
  })();
  try {
    const result = await Promise.race([work, timeout]);
    if (expired || result === "timeout") {
      void work.then((late) => {
        console.warn(
          `[schedule-queue] ${job.id} 逾時後才結束（${late.ok ? "成功" : "失敗"}）：` +
            truncateSummary(late.summary),
        );
      });
      return { ok: false, summary: timeoutSummary(timeoutMs) };
    }
    return result;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * 把到期工作寫進佇列，最後踢一下 worker。
 *
 * 一次 tick 的所有到期工作先全部寫入再踢，這樣高／中／低是**對整批**依權重挑，
 * 不會因為「低級先寫進去就被 worker 先抓走」。不合法的 target 只記警告、不入隊
 * （跟以前 dispatcher 的處理一致：錯字不該讓整批停掉）。
 *
 * 交易放在這裡：中間任何一筆寫失敗就整批 rollback，排程引擎下一次 tick 會
 * 重試（同一 `(schedule_id, scheduled_for)` 會被主鍵去重，重試安全）。
 */
export async function enqueueScheduleJobs(
  deps: Deps,
  jobs: readonly ScheduleJob[],
): Promise<void> {
  if (jobs.length === 0) return;
  const now = Date.now();
  const rows: { queue: ScheduleQueueName; job: ScheduleJob }[] = [];
  for (const job of jobs) {
    const queue = scheduleQueueOf(job);
    if (!queue) {
      console.warn(`[schedule-queue] 工作 ${job.id} 的 target「${job.target}」格式不對，略過`);
      continue;
    }
    rows.push({ queue, job });
  }
  if (rows.length === 0) return;

  await deps.store.transaction(async (tx) => {
    for (const { queue, job } of rows) {
      await tx.run(
        `INSERT OR IGNORE INTO schedule_queue
           (schedule_id, scheduled_for, queue, target, status, enqueued_at)
         VALUES (?, ?, ?, ?, 'queued', ?)`,
        job.id,
        job.scheduledFor,
        queue,
        job.target,
        now,
      );
    }
  });
  kickActiveScheduleQueue(deps.store);
}

/**
 * 平台每天幫排程佇列做的歷史清理（v8.71）。
 *
 * 第一次跑（或跨到新的一天）時把 `schedule.prune` 放進 system queue；同一天
 * 已經有一筆（不管還在等、在跑、成功或失敗）就不再排。**不依賴 schedule-cube**：
 * 就算沒綁排程插槽，紀錄也不會無限長。
 *
 * 用 `scheduled_for = now` 而不是凌晨 0 點：這是一個「今天有沒有人做過」的記號，
 * 不是使用者設定的一天一次時間表。隔天的第一輪引擎 tick 就會補上。
 */
export async function enqueueDailyScheduleQueuePrune(
  deps: Deps,
  now: number = Date.now(),
): Promise<boolean> {
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  const dayStart = day.getTime();
  const existing = await deps.store.get<{ one: number }>(
    `SELECT 1 AS one
       FROM schedule_queue
      WHERE schedule_id = ? AND scheduled_for >= ?
      LIMIT 1`,
    SCHEDULE_QUEUE_PRUNE_JOB_ID,
    dayStart,
  );
  if (existing) return false;
  await enqueueScheduleJobs(deps, [
    {
      id: SCHEDULE_QUEUE_PRUNE_JOB_ID,
      target: SCHEDULE_QUEUE_PRUNE_TARGET,
      scheduledFor: now,
    },
  ]);
  return true;
}

let active: InternalWorker | null = null;

/**
 * 叫醒目前這一個 store 的 worker（沒有 worker 就什么都不做）。
 *
 * 排程引擎與 worker 都用同一個 store；用 store 比對可以避免測試裡同時開著的
 * 另一個 worker 被踢到。只觸發、不等待（工作可能跑幾小時）。
 */
export function kickActiveScheduleQueue(store: PlatformStore): void {
  const worker = active;
  if (!worker || worker.store !== store) return;
  void worker.kick().catch((error) => {
    console.error("[schedule-queue] dispatch 失敗：", messageOf(error));
  });
}

export type RetryScheduleQueueResult =
  | { ok: true; scheduledFor: number }
  | { ok: false; reason: string };

/**
 * 手動重跑一筆失敗或中斷的工作（v8.71）。
 *
 * 不改原本那一列（它留著讓你看為什麼失敗），而是用同一個 `schedule_id` 和
 * `target`、新的 `scheduled_for` 再插一筆 queued。新的 `scheduled_for` 是「現在」，
 * 確保主鍵不撞到任何舊列；它不代表原本的時間表，只代表這一次重跑。
 *
 * 只有 `failed`／`interrupted` 可以重跑：`queued`／`running` 已經在系統裡，
 * 再插一筆會重複；`succeeded` 重跑可能重複做有副作用的清理，保留給管理員手動
 * 重新安排（不從這個按鈕）。
 */
export async function retryScheduleQueueJob(
  deps: Deps,
  scheduleId: string,
  scheduledFor: number,
  now: number = Date.now(),
): Promise<RetryScheduleQueueResult> {
  const row = await deps.store.get<ScheduleQueueRow>(
    `SELECT schedule_id, scheduled_for, queue, target, status, enqueued_at,
            started_at, finished_at, summary
       FROM schedule_queue
      WHERE schedule_id = ? AND scheduled_for = ?`,
    scheduleId,
    scheduledFor,
  );
  if (!row) return { ok: false, reason: "找不到這筆排程紀錄（可能已被保留策略清掉）" };
  if (row.status !== "failed" && row.status !== "interrupted") {
    return { ok: false, reason: "只有失敗或中斷的工作可以重跑" };
  }
  const priority = row.queue === "system" ? undefined : row.queue;
  const queue = scheduleQueueOf({ target: row.target, priority });
  if (!queue) {
    return { ok: false, reason: `target「${row.target}」目前不是合法的排程工作` };
  }

  // 用現在時間當新的 occurrence；同一個 schedule_id 若剛好有相同毫秒的列
  // （極少見），往後挪 1ms 直到空位。原本那筆不動。
  let next = Math.max(1, Math.floor(now));
  let available = false;
  for (let attempt = 0; attempt < 1000; attempt += 1) {
    const used = await deps.store.get<{ one: number }>(
      "SELECT 1 AS one FROM schedule_queue WHERE schedule_id = ? AND scheduled_for = ? LIMIT 1",
      row.schedule_id,
      next,
    );
    if (!used) {
      available = true;
      break;
    }
    next += 1;
  }
  if (!available) return { ok: false, reason: "找不到可用的重跑時間，請稍後再試" };

  await deps.store.run(
    `INSERT INTO schedule_queue
       (schedule_id, scheduled_for, queue, target, status, enqueued_at)
     VALUES (?, ?, ?, ?, 'queued', ?)`,
    row.schedule_id,
    next,
    queue,
    row.target,
    Date.now(),
  );
  kickActiveScheduleQueue(deps.store);
  return { ok: true, scheduledFor: next };
}

/**
 * 建一個 worker（不註冊成 active）。測試直接用它；正式路徑走 `startScheduleQueue()`。
 */
export function createScheduleQueueWorker(
  deps: Deps,
  options: ScheduleQueueWorkerOptions = {},
): InternalWorker {
  const store = deps.store;
  const execute: ScheduleQueueExecutor =
    options.execute ?? ((job, context) => runScheduledJob(deps, job, context));
  let stopped = false;
  let dispatch: Promise<void> | null = null;
  let rerun = false;
  /** 高／中／低的循環指標。重啟後從高級開頭；公平性不需要跨重啟保存。 */
  let cycleCursor = 0;

  const nextTestQueue = (
    settings: ScheduleQueueSettings,
    running: Record<ScheduleQueueName, number>,
    queued: Record<ScheduleQueueName, number>,
  ): TestQueueName | null => {
    for (let step = 0; step < SCHEDULE_TEST_CYCLE.length; step += 1) {
      const index = (cycleCursor + step) % SCHEDULE_TEST_CYCLE.length;
      const queue = SCHEDULE_TEST_CYCLE[index];
      // 空的、或這條 queue 自己的並發已滿，就跳過（不空等）。
      if (queued[queue] > 0 && running[queue] < settings[queue]) {
        cycleCursor = (index + 1) % SCHEDULE_TEST_CYCLE.length;
        return queue;
      }
    }
    return null;
  };

  /** 取得下一筆 queued 工作並標成 running；沒有回 null。 */
  const claimNext = async (queue: ScheduleQueueName): Promise<ScheduleQueueRow | null> => {
    const row = await store.get<ScheduleQueueRow>(
      `SELECT schedule_id, scheduled_for, queue, target, status, enqueued_at,
              started_at, finished_at, summary
         FROM schedule_queue
        WHERE status = 'queued' AND queue = ?
        ORDER BY scheduled_for ASC, enqueued_at ASC, schedule_id ASC
        LIMIT 1`,
      queue,
    );
    if (!row) return null;
    const startedAt = Date.now();
    await store.run(
      `UPDATE schedule_queue
          SET status = 'running', started_at = ?, finished_at = NULL, summary = ''
        WHERE schedule_id = ? AND scheduled_for = ? AND status = 'queued'`,
      startedAt,
      row.schedule_id,
      row.scheduled_for,
    );
    return { ...row, status: "running", started_at: startedAt, finished_at: null };
  };

  const finish = async (row: ScheduleQueueRow, outcome: ScheduledJobOutcome): Promise<void> => {
    try {
      await store.run(
        `UPDATE schedule_queue
            SET status = ?, finished_at = ?, summary = ?
          WHERE schedule_id = ? AND scheduled_for = ? AND status = 'running'`,
        outcome.ok ? "succeeded" : "failed",
        Date.now(),
        truncateSummary(outcome.summary),
        row.schedule_id,
        row.scheduled_for,
      );
    } catch (error) {
      console.error(
        `[schedule-queue] 無法寫回 ${row.schedule_id}@${row.scheduled_for} 的結果：`,
        messageOf(error),
      );
    }
  };

  const launch = (row: ScheduleQueueRow, timeoutMinutes: number): void => {
    const job: ScheduleJob = {
      id: row.schedule_id,
      target: row.target,
      scheduledFor: row.scheduled_for,
    };
    // 從 started_at 起算；如果設定在 claim 到 launch 之間改過，這一輪仍用同一份
    // settings（drainOnce 讀的那份）。`timeoutMs` 只給測試覆蓋。
    const timeoutMs = options.timeoutMs ?? timeoutMinutes * 60_000;
    const startedAt = row.started_at ?? Date.now();
    const deadlineAt = startedAt + timeoutMs;
    void (async () => {
      let outcome: ScheduledJobOutcome;
      try {
        outcome = await executeWithDeadline(execute, job, timeoutMs, deadlineAt);
      } catch (error) {
        outcome = { ok: false, summary: messageOf(error) };
      }
      await finish(row, outcome);
      if (!stopped) {
        // 釋放一個名額：直接踢自己的 dispatch。不靠 active singleton ——
        // 沒有註冊成 active 的 worker（測試、或未來第二個 worker）也要能接續。
        void kick().catch((error) => {
          console.error("[schedule-queue] dispatch 失敗：", messageOf(error));
        });
      }
    })();
  };

  /**
   * 一輪補位：先看 system，再把高／中／低依權重補到各自與全域上限。
   *
   * 每圈都重新讀 running 數量（資料庫是真相），所以某個 queue 已滿時不會誤抓；
   * 抓到一筆就 launch 一筆，直到沒有可跑的為止。
   */
  const drainOnce = async (): Promise<void> => {
    const settings = await loadScheduleQueueSettings(store);
    for (;;) {
      if (stopped) return;
      const running = await countsByQueue(store, "running");
      const queued = await countsByQueue(store, "queued");

      if (running.system < settings.system && queued.system > 0) {
        const row = await claimNext("system");
        if (row) {
          launch(row, settings.timeoutMinutes);
          continue;
        }
      }

      const testRunning = running.high + running.medium + running.low;
      if (testRunning < settings.testGlobal) {
        const queue = nextTestQueue(settings, running, queued);
        if (queue) {
          const row = await claimNext(queue);
          if (row) {
            launch(row, settings.timeoutMinutes);
            continue;
          }
        }
      }
      return;
    }
  };

  function kick(): Promise<void> {
    if (stopped) return Promise.resolve();
    if (dispatch) {
      rerun = true;
      return dispatch;
    }
    dispatch = (async () => {
      try {
        do {
          rerun = false;
          await drainOnce();
        } while (rerun && !stopped);
      } finally {
        dispatch = null;
        if (rerun && !stopped) {
          rerun = false;
          kick().catch((error) => {
            console.error("[schedule-queue] dispatch 失敗：", messageOf(error));
          });
        }
      }
    })();
    return dispatch;
  }

  const worker: InternalWorker = {
    store,
    kick,
    stop() {
      stopped = true;
      if (active === worker) active = null;
    },
    async recover() {
      // 上次程序結束時跑一半的（running）不可能接回來：標成 interrupted，
      // 不自動重試。未開始的 queued 保留。
      await store.run(
        `UPDATE schedule_queue
            SET status = 'interrupted', finished_at = ?, summary = ?
          WHERE status = 'running'`,
        Date.now(),
        "平台重新啟動，執行中斷",
      );
    },
  };
  return worker;
}

/**
 * 啟動正式 worker：先收斂上次的 running，再註冊成 active 並踢一次。
 *
 * 排程來源（schedule cube）由 index 先開好；worker 本身不依賴有沒有排程來源，
 * 既有 queued 的工作照樣會跑。
 */
export async function startScheduleQueue(
  deps: Deps,
  options: ScheduleQueueWorkerOptions = {},
): Promise<ScheduleQueueWorker> {
  const worker = createScheduleQueueWorker(deps, options);
  await worker.recover();
  active = worker;
  const settings = await loadScheduleQueueSettings(deps.store);
  console.log(
    `[schedule-queue] worker started (system=${settings.system}, high=${settings.high}, ` +
      `medium=${settings.medium}, low=${settings.low}, testGlobal=${settings.testGlobal}, ` +
      `timeoutMinutes=${settings.timeoutMinutes}, retentionDays=${settings.retentionDays})`,
  );
  void worker.kick().catch((error) => {
    console.error("[schedule-queue] 開機 dispatch 失敗：", messageOf(error));
  });
  return {
    kick: worker.kick,
    stop() {
      worker.stop();
    },
  };
}
