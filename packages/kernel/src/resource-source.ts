import { createHash } from "node:crypto";

/**
 * 市集資源的來源標記（Skill / Assistant）。
 *
 * 為什麼要有 `hash`：`sourceVersion` 只說「裝的是哪一版」，不能回答「管理員
 * 裝完之後有沒有改過」。更新流程要靠雜湊分辨這兩件事 —— 沒改過的直接更新，
 * 改過的要先讓管理員確認覆蓋。
 *
 * `hash` 算的是**內容欄位**，刻意不含 `enabled`：停用是管理員的操作狀態（例如
 * 先把某個 skill 關掉），不該讓「更新內容」把它一起還原成啟用。也不含 id、
 * 時間戳那些平台自己維護的欄位。
 */
export interface ResourceSourceMeta {
  /** 市集條目 id（`skill.<slug>` / `assistant.<slug>`）。 */
  id: string;
  /** 市集條目版本（semver 字串，原樣保存）。 */
  version: string;
  /** 安裝當下的內容雜湊（見 `resourceContentHash`）。 */
  hash: string;
}

/**
 * 內容雜湊：欄位順序固定、用 JSON 陣列包起來，避免「同名不同值」或欄位順序
 * 不同卻算出同一個值。SHA-256 截 32 碼對「判斷有沒有人改過」已經足夠，也讓
 * 資料庫欄位不必存整串 64 碼。
 */
export function resourceContentHash(fields: unknown[]): string {
  return createHash("sha256").update(JSON.stringify(fields)).digest("hex").slice(0, 32);
}
