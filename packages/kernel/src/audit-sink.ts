/**
 * 稽核的儲存後端（audit sink）。
 *
 * ## 為什麼要有這一層
 *
 * 稽核日誌的「內容」是平台契約（欄位白名單、hash 鏈、誰能看），但「存在哪」
 * 不是。v1 一開始寫 `sys_audit_logs`，那是 db 插槽的一部分；後來改成走
 * `audit` 插槽的 audit-cube —— 預設是 `official.audit.jsonl`（一天一檔的
 * JSONL），保留期到就刪檔。
 *
 * 這一層就是那個切換點：平台只認 `AuditSink`，實際的 Cube 由 `audit` 插槽的
 * 綁定決定。要換成「匯出版」「安全版（加密＋簽章）」「email 版」，換綁定就好，
 * 平台程式不用動。
 *
 * ## 沒有 sink 的時候
 *
 * `activeAuditSink()` 回 `null` 時走舊的資料庫實作。兩個用途：單元測試不必
 * 起 Cube；audit-cube 載入失敗時平台仍然寫得進稽核（只是回到舊位置）。
 */

import type { AuditFilter, AuditQuery, AuditResult, AuditRow } from "./audit";

/** 寫一筆稽核需要的欄位。`hash` 刻意不在裡面：鏈由 sink 自己算。 */
export interface AuditAppendInput {
  id: string;
  ts: number;
  actorType: string;
  actorId: string | null;
  workspaceId: string | null;
  action: string;
  resource: string | null;
  result: AuditResult;
  detail: Record<string, string | number | boolean>;
}

export interface AuditQueryResult {
  rows: AuditRow[];
  /** 符合條件的**全部**筆數，不是本頁筆數。 */
  total: number;
}

/** `purge()` 的結果。`cutoff` / `days` 由 sink 回報，平台只負責顯示。 */
export interface AuditSinkPurge {
  deleted: number;
  /** 實際的刪除門檻（`ts < cutoff`）。sink 沒回報就是 `null`。 */
  cutoff: number | null;
  /** sink 用的保留天數（呼叫端指定門檻時通常是 `null`）。 */
  days: number | null;
}

/** 稽核後端。任何 audit-cube 的 `create()` 回傳物件只要符合這個形狀。 */
export interface AuditSink {
  /** 給設定頁與診斷看的名稱（`jsonl`、`secure`、`email`…）。 */
  readonly driver: string;
  describe(): Promise<Record<string, unknown>>;
  append(input: AuditAppendInput): Promise<{ id: string; hash: string }>;
  query(filter: AuditQuery): Promise<AuditQueryResult>;
  actions(filter?: Pick<AuditFilter, "platformOnly" | "workspaceId">): Promise<string[]>;
  /**
   * 刪掉過期的紀錄。
   *
   * 不給 `beforeTs` 時，**門檻由 sink 用自己的設定算**（例如 audit-cube 的
   * `retentionDays`）—— 保留期是那顆 cube 的參數，不是平台的常識。
   */
  purge(beforeTs?: number): Promise<AuditSinkPurge>;
  close(): Promise<void>;
}

let active: AuditSink | null = null;

/** 設定目前使用的 sink；傳 `null` 回到資料庫實作（測試用）。 */
export function configureAuditSink(sink: AuditSink | null): void {
  active = sink;
}

export function activeAuditSink(): AuditSink | null {
  return active;
}
