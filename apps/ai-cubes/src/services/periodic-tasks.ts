/**
 * 平台自己的**週期工作**（跟 `schedule` 插槽無關）。
 *
 * 為什麼放在排程引擎那一輪：平台只能有一個計時器（`services/schedule-engine.ts`
 * 的檔頭說明了理由 —— cube 的生命週期是「載入、呼叫、關掉」，讓它在程序裡留一個
 * 永遠不停的 timer 等於沒人收得乾淨）。排程引擎的那個 timer 是平台自己的，
 * 所以「平台每隔多久做一件事」掛在它身上最省：多一個 timer 就多一個要收的東西。
 *
 * 跟 `schedule` 插槽的分工：
 *
 * - `schedule` 插槽決定「幾點做什麼工作」（稽核清理、資源庫打掃…），沒綁就沒有工作。
 * - 這裡的工作**不受插槽綁定影響**：例如「有沒有上線同意我的申請」或「排程佇列
 *   的歷史清理」—— 那些事跟排程插槽一點關係都沒有，沒綁排程也該發生。
 *
 * 失敗一律吞掉（記一行 log）：週期工作壞掉不該讓稽核清理也停擺。
 */
import type { Deps } from "../config";
import { enqueueDailyScheduleQueuePrune } from "./schedule-queue";
import { checkUplineApplication } from "./upline-application";

/**
 * 跑一輪平台週期工作。
 *
 * 目前兩件：上線申請的狀態，以及每天排一次排程佇列的歷史清理。前者自己會判斷
 * 「有沒有在等的申請」「是不是才剛問過」，後者由 `enqueueDailyScheduleQueuePrune()`
 * 判斷「今天做過了沒」，所以這裡不需要額外的排程表。歷史清理放在這裡而不是
 * schedule-cube：它是平台自己的資料，不該因為沒綁排程插槽就永遠不清。
 */
export async function runPeriodicTasks(deps: Deps): Promise<void> {
  try {
    const result = await checkUplineApplication(deps);
    if (result.error) {
      console.warn("[upline] 查不到申請狀態：", result.error);
    }
  } catch (error) {
    console.error("[upline] 查詢申請狀態時發生未預期的錯誤：", (error as Error).message);
  }
  try {
    const queued = await enqueueDailyScheduleQueuePrune(deps);
    if (queued) console.log("[schedule-queue] 已排入每日歷史清理");
  } catch (error) {
    console.error("[schedule-queue] 排入每日歷史清理失敗：", (error as Error).message);
  }
}
