/**
 * 插槽的 UI 存取層。
 *
 * **插槽定義不在這裡了**：它存在資料庫（`slots`），由市集資源
 * （`kind: "slot"`）安裝與更新（見 `packages/kernel/src/slots.ts`）。這個檔案
 * 只負責把 kernel 的資料轉成畫面要的形狀，以及「插槽的連結怎麼組」這種純 UI
 * 的決定。
 *
 * 為什麼不再有常數：插槽的 API 需求會變。寫在程式碼裡的話，改一個 API 就得
 * 發一次平台版本，而且會立刻讓既有綁定在重驗時失敗。放進資料庫之後，插槽跟
 * Cube 一樣是**有版本、可更新**的資源（規劃書 §4.1）。
 *
 * 兩件事仍然寫在程式碼裡，因為它們是介面而不是資料：
 * - **機器人的部位**（`SlotPlace`）：那是畫面的骨架，插槽只是「掛上去」。
 *   插槽的 `place` 說它掛在哪個部位；六個部位＝六顆核心插槽。
 * - **Skill／Assistant 管理頁不是插槽**：那是平台自己的功能，直接進左側選單。
 *
 * 骨架頁（`/skeleton`）畫的是「還沒有定義的機器人」：手腳在那裡是純裝飾。
 */

import { getSlot, listSlots, type PlatformStore } from "@aicubes/kernel";
import type { SlotDefinition, SlotPlace } from "@aicubes/shared";

/** 插槽定義（等同 `SlotDefinition`；畫面用這個別名比較短）。 */
export type SlotDef = SlotDefinition;

export type { SlotPlace };

/** 已安裝的插槽定義，順序就是 `sortOrder`、再按 key。 */
export async function listSlotDefs(store: PlatformStore): Promise<SlotDefinition[]> {
  return (await listSlots(store)).map((slot) => slot.definition);
}

/** 單一插槽定義；沒安裝就是 `null`（不是空殼物件 —— 呼叫端要分得出「不存在」）。 */
export async function slotDef(
  store: PlatformStore,
  key: string,
): Promise<SlotDefinition | null> {
  const slot = await getSlot(store, key);
  return slot?.definition ?? null;
}

/**
 * 插槽的「點下去會去哪」—— **每個插槽一頁**（`/bindings/<key>`）。
 *
 * 機器人身上的部位、下方擴充排的卡片都走這一個函式，所以身體與擴充插槽的行為
 * 一致：點下去就是那一插槽自己的綁定與設定頁（`views/admin.ts:adminSlotPage`）。
 * 綁定頁（`/bindings`）本身只剩機器人與擴充排，不放任何表單。
 *
 * `ai` 的端點、模型與金鑰在它自己的「設定」頁籤（`?tab=config`）—— 綁定（用哪個
 * 人工智慧插槽）與設定（那顆 Cube 的參數）分開，但都在同一頁。舊網址 `/admin/ai`
 * 轉到 `?tab=config`。
 *
 * 回傳值一律是能開的頁面；未知插槽退回綁定頁頂端，不做 404（路由端仍會自己擋）。
 */
export function slotHref(key: string): string {
  return `/bindings/${key}`;
}
