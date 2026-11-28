/**
 * 「這個插槽**給不給下線用**」——上線那一台的設定（`off`／`fallback`）。
 *
 * 舊的 SaaS 版有三態 `off`／`fallback`／`only`；拓樸模式只留前兩個，因為這裡的
 * 下線是**另一台端點**（有它自己的管理員），不是子租戶：
 *
 * - `fallback`（預設）：下線沒綁這顆時，用我這一顆。自己綁了就用它自己的。
 * - `off`：不借。下線沒綁就是未就緒，它得自己綁。
 *
 * `only`（「連下線自綁都不准」）刻意不做：那在對等拓樸等於硬蓋掉另一台管理員
 * 的決定，而且要靠快照才會生效（上線改設定時下線不會知道）。要統一大家用同一
 * 顆，與其在上線偷偷覆蓋，不如講清楚「我不借」。
 *
 * 存在 `settings`（系統庫）而不是 `bindings` 的欄位：`CREATE TABLE IF NOT EXISTS`
 * 不會替既有的庫補欄位，而這個專案沒有 migration 鏈 —— 加欄位等於讓舊節點壞掉。
 * 一個插槽一個 key（`upline.access.<slot>`），沒寫過就是預設值。
 *
 * 只對 `UPLINE_SLOTS`（`ai`／`agent`／`systemone`）有意義：其餘插槽本來就不會
 * 走上線。
 */
import { UPLINE_SLOTS, getSetting, setSetting } from "@aicubes/kernel";
import type { PlatformStore } from "@aicubes/kernel";

/** 上線對下線的兩種態度（預設 `fallback`）。 */
export type UplineAccess = "off" | "fallback";

/** 沒設定過就是它：與 `off` 之前的所有版本行為一致（借，但不強迫）。 */
export const UPLINE_ACCESS_DEFAULT: UplineAccess = "fallback";

/** 畫面上的順序（「給」在前，「不給」在後）。 */
export const UPLINE_ACCESS_VALUES: readonly UplineAccess[] = ["fallback", "off"];

export function isUplineAccess(value: unknown): value is UplineAccess {
  return value === "off" || value === "fallback";
}

/** 一個插槽的設定 key。 */
export function uplineAccessKey(slot: string): string {
  return `upline.access.${slot}`;
}

/**
 * 讀一個插槽的設定。
 *
 * 手改壞的值退回預設（不丟錯）：一個壞掉的 `settings` 列不該讓整台的上線
 * 提供清單變成空的 —— 那會讓所有下線突然全部未就緒。
 */
export async function uplineAccessFor(store: PlatformStore, slot: string): Promise<UplineAccess> {
  const raw = await getSetting<string>(store, uplineAccessKey(slot), UPLINE_ACCESS_DEFAULT);
  return isUplineAccess(raw) ? raw : UPLINE_ACCESS_DEFAULT;
}

/** 一次讀齊所有可繼承插槽（對外的 `provides` 與畫面都用這一份）。 */
export async function loadUplineAccess(
  store: PlatformStore,
): Promise<Record<string, UplineAccess>> {
  const out: Record<string, UplineAccess> = {};
  for (const slot of UPLINE_SLOTS) out[slot] = await uplineAccessFor(store, slot);
  return out;
}

/**
 * 存一個插槽的設定。不是可繼承的插槽就丟錯 —— 靜靜寫進去只會留下一個
 * 永遠不會被讀的 key，管理員還以為設定生效了。
 */
export async function saveUplineAccess(
  store: PlatformStore,
  slot: string,
  mode: UplineAccess,
): Promise<void> {
  if (!UPLINE_SLOTS.includes(slot)) {
    throw new Error(`${slot} 不是可以給下線的插槽（只有 ${UPLINE_SLOTS.join("／")}）`);
  }
  if (!isUplineAccess(mode)) throw new Error(`不認識的設定值：${String(mode)}`);
  await setSetting(store, uplineAccessKey(slot), mode);
}
