/**
 * 排程的來源（schedule source）。
 *
 * ## 這一層是什麼
 *
 * 平台不自己認「每天幾點要做什麼」——那是 `schedule` 插槽的 `schedule-cube`
 * 的事。平台只問一句「從上次到現在，有哪些工作到期了」，然後照著做。所以
 * 換一顆排程 Cube（內建、cron 版、外部排程器版）就換一套時間規則，平台程式
 * 不用動。
 *
 * ## 為什麼 `due()` 是純函式
 *
 * 時間判斷（每天幾點、要不要開機先跑）全在 Cube 裡，但它**不持有計時器**：
 * 計時器由平台每分鐘問一次（`services/schedule-engine.ts`）。原因：
 *
 * - Cube 的執行生命週期是「被載入、被呼叫、被關掉」，讓它自己留一個永遠不
 *   停的 `setTimeout` 等於在平台程序裡開一個沒人管得住的黑洞。
 * - 純函式可以測：同一個 `now`／`since` 永遠得到同一個答案。
 *
 * `since` 由平台記在記憶體裡：重新開機時是 `null`，代表「不知道上次跑到哪」，
 * 交給 Cube 用 `runOnStart` 決定要不要補跑（預設排程 cube 會補跑，所以重啟
 * 不會讓清理延後一整天）。
 *
 * ## 沒有 source 的時候
 *
 * 排程插槽沒綁定就沒有 source：平台照常執行，只是不會自己打掃（沒有週期性
 * 工作）。這是選配插槽的語意 —— 但 `schedule` 是**核心插槽**，所以它沒綁定
 * 時 `isPlatformReady()` 本來就會是 false，開不起來的不是排程，是整個平台。
 */

/** 排程項目的重要度（v8.70）。平台動作一律走 system 佇列，不看這個值。 */
export const SCHEDULE_PRIORITIES = ["low", "medium", "high"] as const;

export type SchedulePriority = (typeof SCHEDULE_PRIORITIES)[number];

/** 缺值／不認識的重要度一律當 medium（舊版 schedule-cube 不用改就能接新平台）。 */
export function normalizeSchedulePriority(value: unknown): SchedulePriority {
  return value === "low" || value === "medium" || value === "high" ? value : "medium";
}

/** 一個到期的工作。`target` 是 `<slot>.<action>`（平台動作或插槽動作）。 */
export interface ScheduleJob {
  /** Cube 端的工作 id（設定裡的名字，給記錄與去重用）。 */
  id: string;
  /** 要執行的動作（`services/schedule-jobs.ts` 先看平台白名單，其餘交給插槽）。 */
  target: string;
  /** 這個工作「本來應該」在哪個時間點跑（epoch ms），只給記錄與說明用。 */
  scheduledFor: number;
  /**
   * 重要度（v8.70）：low／medium／high，缺值＝medium。排程只負責產生它，
   * 真正排隊的是平台佇列；platform 動作（audit.purge 等）固定進 system，不看此值。
   */
  priority?: SchedulePriority;
}

/** `due()` 的輸入。`since` 是上次問到的時間；開機第一次是 `null`。 */
export interface ScheduleDueInput {
  /** 現在時間（epoch ms）。 */
  now: number;
  /** 上次 tick 的時間（epoch ms）；`null` = 剛開機。 */
  since: number | null;
}

/** 排程來源。任何 schedule-cube 的 `create()` 回傳物件只要符合這個形狀。 */
export interface ScheduleSource {
  /** 給設定頁與診斷看的名稱（`daily`、`cron`…）。 */
  readonly driver: string;
  /** 這顆 Cube 現在的時間表（給管理員看，不是平台判斷用）。 */
  describe(): Promise<Record<string, unknown>>;
  /** 從 `since` 到 `now` 之間到期、而且還沒做的工作。 */
  due(input: ScheduleDueInput): Promise<ScheduleJob[]>;
  close(): Promise<void>;
}

let active: ScheduleSource | null = null;

/**
 * 設定目前使用的排程來源；傳 `null` 代表「這次沒有排程」。
 *
 * 稽核的 sink 也是同一個模式（`configureAuditSink`）：平台的核心服務只認介面，
 * 實例由插槽的綁定決定。
 */
export function configureScheduleSource(source: ScheduleSource | null): void {
  active = source;
}

/** 目前的排程來源（沒有就 `null`）。引擎用它決定要不要啟動。 */
export function activeScheduleSource(): ScheduleSource | null {
  return active;
}

/**
 * 問一次「有沒有到期的工作」。
 *
 * 沒有 source 時回空陣列 —— 呼叫端不必先判斷有沒有綁定。
 */
export async function dueScheduleJobs(input: ScheduleDueInput): Promise<ScheduleJob[]> {
  const source = active;
  if (!source) return [];
  return source.due(input);
}
