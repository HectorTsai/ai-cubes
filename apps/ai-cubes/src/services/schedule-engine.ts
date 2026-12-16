/**
 * 排程引擎：平台唯一的計時器。
 *
 * 它**不認識任何工作**，只做三件事：
 *
 * 1. 每分鐘跑一次平台自己的週期工作（`services/periodic-tasks.ts`：跟插槽無關，
 *    例如「上線同意我的申請了沒」）；
 * 2. 每分鐘問一次 `schedule` 插槽「有沒有到期的工作」（`dueScheduleJobs()`），
 *    把回來的 job **寫進平台排程佇列**（`services/schedule-queue.ts`）就結束；
 * 3. 記住「上次問到哪裡」（`since`），所以同一個工作一天只排隊一次。
 *
 * **不 await 工作本身（v8.70）**：這條路徑以前會等 `runScheduledJob()` 跑完，一個
 * 三小時的插槽動作會讓後面的到期工作全部延後、平台週期工作也停。現在 engine 只
 * 負責到點入隊，實際執行、並發上限與高／中／低輪替都在 queue worker；工作跑多久
 * 不會擋住這個 timer。
 *
 * 為什麼計時器在平台而不是 cube：cube 的生命週期是「被載入、被呼叫、被關掉」，
 * 讓它在平台程序裡留一個永遠不停的 timer 等於沒人收得乾淨（換綁定、換設定、
 * 關機都會漏）。平台這個 timer 只有一條，跟工作無關，所以不會變成新的硬編碼：
 * 幾點做什麼全在 cube 的設定裡。
 *
 * 開機時先 tick 一次：`since` 是 `null`，由 cube 的 `runOnStart` 決定要不要補跑
 * 今天的每日工作 —— 這是「每天凌晨」的排程在「一天重啟很多次」的機器上仍然
 * 成立的原因（舊版 `scheduleAuditRetention` 就是為了這個才在開機先跑一次）。
 */
import { activeScheduleSource, dueScheduleJobs } from "@aicubes/kernel";
import type { Deps } from "../config";
import { runPeriodicTasks } from "./periodic-tasks";
import { enqueueScheduleJobs, kickActiveScheduleQueue } from "./schedule-queue";

/** 檢查頻率。一分鐘足夠：所有工作都是「每天 HH:MM」，精度到分鐘。 */
export const SCHEDULE_TICK_MS = 60_000;

export interface ScheduleEngine {
  /** 手動跑一輪（測試用；平常由 timer 呼叫）。 */
  tick(now?: number): Promise<void>;
  stop(): void;
  /** 最近一次把到期工作送進佇列的時間（`null` = 還沒送過）。 */
  lastRunAt(): number | null;
}

export interface ScheduleEngineOptions {
  /** 檢查頻率；測試會調小。 */
  tickMs?: number;
  /** 啟動時要不要先跑一輪（預設要；測試可以關掉自己控制）。 */
  initialTick?: boolean;
}

/**
 * 啟動排程引擎。**永遠回一個 engine**：排程插槽沒綁定時它照樣每分鐘 tick，
 * 只是問不到工作 —— 綁定之後（reload）下一個 tick 就自動接上，不必重啟平台。
 */
export function startScheduleEngine(
  deps: Deps,
  options: ScheduleEngineOptions = {},
): ScheduleEngine {
  const tickMs = options.tickMs ?? SCHEDULE_TICK_MS;
  /** 上次問到的時間；`null` = 剛開機（交給 cube 的 `runOnStart` 判斷）。 */
  let since: number | null = null;
  let lastRun: number | null = null;
  let stopped = false;
  /** 上一輪還沒跑完就不要再進來（清理可能跑幾秒，重疊會寫兩次）。 */
  let inFlight: Promise<void> | null = null;
  /** 上一輪有沒有排程來源。用來偵測「剛綁定好」的那一刻。 */
  let hadSource = false;

  const tick = async (now: number = Date.now()): Promise<void> => {
    if (stopped) return;
    if (inFlight) return inFlight;
    inFlight = (async () => {
      // 平台自己的週期工作（不受 `schedule` 插槽影響）：例如「上線同意我的申請了沒」。
      // 放在排程來源判斷**之前**，所以沒綁排程插槽也照跑。
      await runPeriodicTasks(deps);
      const source = activeScheduleSource();
      // 沒有排程插槽：這一輪不問到期工作，但 `since` 照樣往前推。之後綁定時
      // 不會把「沒 source 的那段時間」全部補跑一遍。既有佇列仍要接續跑。
      if (!source) {
        hadSource = false;
        since = now;
        kickActiveScheduleQueue(deps.store);
        return;
      }
      // 剛接上（第一次綁定、或載入成功的下一輪）：把 `since` 歸零，讓 cube 的
      // `runOnStart` 決定要不要補跑。不這樣做的話，管理員在下午綁好排程，
      // 要等到隔天才會第一次清理 —— 而「重啟會補跑」正是這個設定的用意。
      if (!hadSource) {
        hadSource = true;
        since = null;
      }
      let jobs;
      try {
        jobs = await dueScheduleJobs({ now, since });
      } catch (error) {
        console.error("[schedule] 問不到到期工作，這一輪跳過：", (error as Error).message);
        since = now;
        kickActiveScheduleQueue(deps.store);
        return;
      }
      try {
        await enqueueScheduleJobs(deps, jobs);
      } catch (error) {
        // 寫不進佇列時**不推 since**：下一輪會再問到同一批，唯一鍵去重讓
        // 已成功寫入的不重複、這次失敗的再試一次。
        console.error("[schedule] 寫入排程佇列失敗，下一輪重試：", (error as Error).message);
        kickActiveScheduleQueue(deps.store);
        return;
      }
      if (jobs.length > 0) lastRun = now;
      // 交給佇列就算「問過」：失敗的執行記錄在佇列，不會在同一分鐘無限重試
      // （重試策略是 schedule-cube 的事，不是引擎的）。
      since = now;
      // 就算這一輪沒有新工作也踢一次：worker 若剛好 dispatch 失敗，下一個
      // 排程 tick 是它重新接上的機會。
      kickActiveScheduleQueue(deps.store);
    })();
    try {
      await inFlight;
    } finally {
      inFlight = null;
    }
  };

  const timer = setInterval(() => {
    void tick();
  }, tickMs);
  timer.unref?.();

  if (options.initialTick !== false) void tick();

  return {
    tick,
    stop() {
      stopped = true;
      clearInterval(timer);
    },
    lastRunAt() {
      return lastRun;
    },
  };
}
