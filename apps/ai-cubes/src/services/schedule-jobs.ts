/**
 * 排程到期之後，平台要執行什麼。
 *
 * ## 兩種工作，兩個擴充點
 *
 * `target` 一律是 `<slot>.<action>` 的字串。平台先看自己的**維護動作表**，
 * 找不到才把工作交給**插槽自己的 cube**：
 *
 * 1. **平台維護動作**（`PLATFORM_ACTIONS`）：動到平台資源庫或平台服務的事，
 *    例如刪掉未使用的 Cube 版本、請稽核插槽刪過期紀錄。這些只能在平台做
 *    （cube 拿不到 `deleteVersion()` 這種權限），數量會很少、也應該很少。
 * 2. **插槽動作**（`loadSlotCube()` → `cube.run(action, payload)`）：插槽自己會做的事，
 *    例如定期安全排查、離峰時段的 AI 沙盒檢查、匯出、報表。平台完全不認識
 *    這些工作，只要 cube 匯出 `run(action)` 就能被排程叫用 —— **加一種新工作
 *    不必改平台程式**，只要在排程插槽的設定裡多一筆 `target: "security.scan"`。
 *
 * 這正是「排程目前只有一個項目、未來會越來越多」的解法：不是把白名單做大，
 * 而是讓工作本身住在各自的插槽裡。
 *
 * ## 安全邊界
 *
 * 插槽動作的路徑只會呼叫**已綁定、且通過插槽契約驗證**的 cube。排程插槽本身
 * 是核心插槽（官方提供），所以「時間表可以指定任意插槽動作」是受控的：能改
 * 時間表的人本來就有平台綁定的管理權。
 *
 * ## 失敗不互相拖累
 *
 * 一個工作失敗只記錄、不往外丟：一天的工作清單裡不該因為「沙盒檢查失敗」
 * 讓「稽核清理」也不跑。未知的 target 也一樣 —— 排程 cube 是市集來的，不能
 * 讓一個錯字把整批停掉。
 */
import type { ScheduleJob } from "@aicubes/kernel";
import type { ScheduleRunPayload } from "@aicubes/cube-sdk";
import type { Deps } from "../config";
import { purgeExpiredAudit } from "./audit-retention";
import { loadSlotCube, supportsScheduledActions } from "./slot-cube";
import { pruneScheduleQueue } from "./schedule-queue-history";
import { loadScheduleQueueSettings } from "./schedule-queue-settings";
import { cleanupUnusedVersions } from "./storage";

export interface ScheduledJobOutcome {
  ok: boolean;
  /** 給 log 與畫面用的一句話（成功摘要或失敗原因）。 */
  summary: string;
}

/**
 * 一次排程工作的執行契約（v8.72）。
 *
 * 佇列 worker 在 `running` 時把這三個欄位交給 `runScheduledJob()`，後者再放進
 * cube 的 payload。逾時由 worker 計時；`signal` 到期 abort，`deadlineAt` 讓 cube
 * 可以自己安排比平台期限更早的取消點。
 */
export interface ScheduledJobRunContext {
  signal: AbortSignal;
  timeoutMs: number;
  deadlineAt: number;
}

/** 平台自己的維護動作。key 就是設定裡的 `target`。 */
const PLATFORM_ACTIONS: Record<string, (deps: Deps, signal?: AbortSignal) => Promise<string>> = {
  // 注意：這份表是平台唯一的白名單。新增一個平台動作＝同時要決定它是不是
  // `system` 佇列（所有平台動作在佇列層都走 system，不看排程的重要度）。
  /** 稽核保留期：請 audit 插槽的 cube 刪掉過期紀錄，並寫一筆 `audit.purge`。 */
  async "audit.purge"(deps) {
    const result = await purgeExpiredAudit(deps.store);
    if (result.deleted === 0) return "沒有過期紀錄";
    return `清除 ${result.deleted} 筆超過 ${result.days} 天的稽核紀錄（${result.driver}）`;
  },
  /** 資源庫打掃：刪掉未綁定且安裝超過保留期的 Cube 版本。 */
  async "storage.cleanup"(deps) {
    const result = await cleanupUnusedVersions(deps);
    if (result.deleted.length === 0) return "沒有可清除的舊版本";
    return `刪除 ${result.deleted.length} 個未使用版本，釋放 ${result.freedBytes} bytes`;
  },
  /**
   * 排程佇列的歷史打掃（v8.71）。
   *
   * 只刪 terminal 且超過 `retentionDays` 的列；`queued`／`running` 不能被清掉。
   * 這支由平台每天自動排進 system queue（不需要 schedule-cube 設定），
   * 所以即使沒綁排程插槽，紀錄也不會無限長。
   */
  async "schedule.prune"(deps) {
    const settings = await loadScheduleQueueSettings(deps.store);
    const deleted = await pruneScheduleQueue(deps.store, settings.retentionDays);
    if (deleted === 0) return `沒有超過 ${settings.retentionDays} 天的排程紀錄`;
    return `清除 ${deleted} 筆超過 ${settings.retentionDays} 天的排程紀錄`;
  },
};

/**
 * 把 `"security.scan"` 拆成 `{ slot: "security", action: "scan" }`。
 *
 * 只切**第一個**點：action 名稱可以再帶點（`"audit.purge.expired"`），插槽
 * 不行（插槽 key 的格式由 schema 限制成小寫英數字與連字號）。
 */
export function splitTarget(target: string): { slot: string; action: string } | null {
  const dot = target.indexOf(".");
  if (dot <= 0 || dot === target.length - 1) return null;
  return { slot: target.slice(0, dot), action: target.slice(dot + 1) };
}

/**
 * 這個 target 看起來是不是合法的呼叫（給設定頁與測試用）。
 *
 * **不保證**工作會成功：插槽可能沒綁、cube 可能不支援那個 action。這裡只回答
 * 「格式對不對、是不是平台維護動作」。
 */
export function isKnownTarget(target: string): boolean {
  return Object.hasOwn(PLATFORM_ACTIONS, target) || splitTarget(target) !== null;
}

/**
 * 這個 target 是不是平台自己的維護動作。
 *
 * 平台動作在佇列層一律進 `system`（不受排程的重要度影響）；其餘合法的
 * `<slot>.<action>` 才依高／中／低排隊。排程佇列用這一支決定 queue。
 */
export function isPlatformTarget(target: string): boolean {
  return Object.hasOwn(PLATFORM_ACTIONS, target);
}

/** 把 cube 的 `run()` 回傳值收成一句話；太大或太亂的就不要硬塞進 log。 */
function summarizeResult(result: unknown): string {
  if (typeof result === "string" && result.trim()) return result.trim().slice(0, 200);
  if (result && typeof result === "object") {
    const summary = (result as { summary?: unknown }).summary;
    if (typeof summary === "string" && summary.trim()) return summary.trim().slice(0, 200);
    const json = JSON.stringify(result);
    return json.length > 200 ? `${json.slice(0, 200)}…` : json;
  }
  return "完成";
}

/**
 * 執行一個到期的工作。
 *
 * 順序是刻意的：**先看平台維護動作，再交給插槽**。`audit.purge` 兩邊都成立
 * （audit 插槽的 cube 也有 `purge` 能力），但平台的版本會寫 `audit.purge`
 * 稽核紀錄、也處理「沒有 audit 插槽」的情況，所以要優先。
 */
export async function runScheduledJob(
  deps: Deps,
  job: ScheduleJob,
  context?: Partial<ScheduledJobRunContext>,
): Promise<ScheduledJobOutcome> {
  // 期限在載入插槽／準備 payload 的期間就到了：不要再開始一件已經逾時的工作。
  if (context?.signal?.aborted) {
    return { ok: false, summary: "工作已取消（期限已到）" };
  }
  const platform = PLATFORM_ACTIONS[job.target];
  if (platform) {
    try {
      const summary = await platform(deps, context?.signal);
      console.log(`[schedule] ${job.id} → ${summary}`);
      return { ok: true, summary };
    } catch (error) {
      const message = (error as Error).message;
      console.error(`[schedule] ${job.id} 執行失敗：${message}`);
      return { ok: false, summary: message };
    }
  }

  const parsed = splitTarget(job.target);
  if (!parsed) {
    console.warn(
      `[schedule] 工作 ${job.id} 的 target「${job.target}」格式不對（應為 <slot>.<action>），略過`,
    );
    return { ok: false, summary: `target 格式不對：${job.target}` };
  }

  const handle = await loadSlotCube(deps, parsed.slot);
  if (context?.signal?.aborted) {
    // 載入插槽是 await 的：這期間可能已經到期。拿到了也要收掉，然後不要再 run()。
    if (handle) await handle.close();
    return { ok: false, summary: "工作已取消（期限已到）" };
  }
  if (!handle) {
    // 選配插槽沒綁定是正常狀態，不是錯誤：記一行、明天再看。
    console.warn(
      `[schedule] ${job.id} 需要插槽「${parsed.slot}」，但它未綁定或載入失敗，略過`,
    );
    return { ok: false, summary: `插槽 ${parsed.slot} 未綁定或載入失敗` };
  }

  try {
    if (!supportsScheduledActions(handle)) {
      console.warn(
        `[schedule] 插槽「${parsed.slot}」的 Cube（${handle.cubeId}）沒有匯出 run()，不能被排程叫用`,
      );
      return { ok: false, summary: `插槽 ${parsed.slot} 的 Cube 不支援排程動作` };
    }
    const payload: ScheduleRunPayload = {
      jobId: job.id,
      scheduledFor: job.scheduledFor,
      ...(context?.signal ? { signal: context.signal } : {}),
      ...(context?.timeoutMs !== undefined ? { timeoutMs: context.timeoutMs } : {}),
      ...(context?.deadlineAt !== undefined ? { deadlineAt: context.deadlineAt } : {}),
    };
    const result = await handle.instance.run!(parsed.action, payload);
    const summary = summarizeResult(result);
    console.log(`[schedule] ${job.id} → ${summary}`);
    return { ok: true, summary };
  } catch (error) {
    const message = (error as Error).message;
    console.error(`[schedule] ${job.id} 執行失敗：${message}`);
    return { ok: false, summary: message };
  } finally {
    await handle.close();
  }
}
