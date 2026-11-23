/**
 * 稽核保留期。
 *
 * ## 規則
 *
 * 「保留幾天」是 **audit-cube 自己的設定**（`official.audit.jsonl` 的
 * `retentionDays`，管理員在 `/admin/bindings/audit` 改），不是平台的全域設定：
 * 換一顆 audit-cube 就換一套保留規則，平台不必知道「180 天」是什麼意思。
 *
 * 平台只做兩件事：請 audit 插槽的 cube 刪一次（`purgeAudit()`，**不帶門檻**，
 * 讓 cube 用自己的設定算），以及把 cube 回報的結果寫成一筆 `audit.purge`。
 *
 * 沒有可用 audit-cube 時什麼都不刪 —— 沒有在記稽核，就沒有東西可留。
 *
 * ## 誰決定「什麼時候清」
 *
 * 不是這個檔案：時間表住在 `schedule` 插槽的 schedule-cube 設定裡（預設
 * `official.schedule.basic` 的 `jobs`，每天 00:20）。引擎（`schedule-engine.ts`）
 * 到期時呼叫 `schedule-jobs.ts` 的白名單，那裡再呼叫這裡的 `purgeExpiredAudit()`。
 *
 * 換時間（例如改成每 6 小時）只要改排程 cube 的設定，不必改平台程式 ——
 * 這就是把舊版硬編碼的 `setTimeout(setHours(24,0,0,0))` 抽掉的原因。
 *
 * 開機之後要不要補跑今天那次，由排程 cube 的 `runOnStart` 決定（預設要），
 * 所以「一天重啟很多次」的機器不會讓保留期延後一整天。
 */
import type { PlatformStore } from "@aicubes/kernel";
import { purgeAudit, writeAudit } from "@aicubes/kernel";

/** 平台端顯示用：cube 沒回報保留天數時，畫面就寫這個預設值。 */
export const DEFAULT_AUDIT_RETENTION_DAYS = 180;

export interface AuditPurgeRun {
  deleted: number;
  driver: string;
  /** 這次用的保留天數（cube 回報的；它沒說就用預設值顯示）。 */
  days: number;
  /** 刪除門檻：`ts < cutoff` 的紀錄都被刪掉（cube 沒回報時是現在）。 */
  cutoff: number;
}

export interface PurgeExpiredOptions {
  /** 管理員手動執行時給他的 id；每日排程不給（記成 system）。 */
  actorId?: string | null;
}

/**
 * 請 audit-cube 刪一次過期紀錄。回傳刪了幾筆，以及**當時**的門檻（給畫面顯示）。
 *
 * 刪完會寫一筆 `audit.purge` —— 不過如果這時把稽核插槽關掉了（driver 是
 * `none`），這筆也寫不進去，這是刻意的：沒有 audit-cube 就沒有紀錄。
 */
export async function purgeExpiredAudit(
  store: PlatformStore,
  options: PurgeExpiredOptions = {},
): Promise<AuditPurgeRun> {
  const result = await purgeAudit(store);
  const days = result.days ?? DEFAULT_AUDIT_RETENTION_DAYS;
  if (result.deleted > 0) {
    await writeAudit(store, {
      actorType: options.actorId ? "user" : "system",
      actorId: options.actorId ?? null,
      action: "audit.purge",
      resource: "audit",
      result: "ok",
      detail: { deletedCount: result.deleted, retentionDays: days },
    });
  }
  return {
    deleted: result.deleted,
    driver: result.driver,
    days,
    cutoff: result.cutoff ?? Date.now(),
  };
}
