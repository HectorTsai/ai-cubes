/**
 * 插槽的 UI 存取層。
 *
 * **插槽定義不在這裡了**：它存在資料庫（`sys_slots`），由市集資源
 * （`kind: "slot"`）安裝與更新（見 `packages/kernel/src/slots.ts`）。這個檔案
 * 只負責把 kernel 的資料轉成畫面要的形狀，以及「插槽的連結怎麼組」這種純 UI
 * 的決定。
 *
 * 為什麼不再有常數：插槽的 API 需求會變。寫在程式碼裡的話，改一個 API 就得
 * 發一次平台版本，而且會立刻讓既有綁定在重驗時失敗。放進資料庫之後，插槽跟
 * Cube 一樣是**有版本、可更新**的資源（規劃書 §4.1）。
 *
 * 兩件事仍然寫在程式碼裡，因為它們是介面而不是資料：
 * - **機器人的部位與捷徑**（`ROBOT_LINKS`、`SlotPlace`）：那是畫面的骨架，
 *   插槽只是「掛上去」。插槽的 `place` 說它掛在哪個部位。
 * - **Skill／Assistant 管理頁不是插槽**：那是平台自己的功能，只是機器人的
 *   左右手剛好拿來當入口；這兩頁也因此不放進左側主選單。
 *
 * 骨架頁（`/admin/skeleton`）**不畫左右手**：那一頁只處理插槽定義，手不是插槽、
 * 沒有定義可以更新，也就不該有入口。
 */

import { getSlot, listSlots, type PlatformStore } from "@aicubes/kernel";
import type { SlotDefinition, SlotPlace } from "@aicubes/shared";

/** 插槽定義（等同 `SlotDefinition`；畫面用這個別名比較短）。 */
export type SlotDef = SlotDefinition;

export type { SlotPlace };

/**
 * 機器人上的**捷徑**（不是插槽）。
 *
 * 左手與右手不綁任何 Cube：點下去就是進 Skill／Assistant 管理頁。這兩件事平台
 * 自己做得很好，沒有理由包成一個插槽再綁回來。所以它們沒有版本、沒有設定、沒有
 * 狀態，只是一個入口。
 *
 * 左右手原本是 Skill／Cube 兩個入口；Cube 資源庫在左側主選單就排在「平台綁定」
 * 正下方，再擺一隻手過去是重複，所以右手改成 Assistant —— 那一頁不在主選單裡，
 * 平台綁定是它唯一的入口。
 */
export interface RobotLinkDef {
  key: string;
  label: string;
  place: "handLeft" | "handRight";
  href: string;
  /** 一句話說明這個入口通往哪裡。 */
  hint: string;
}

export const ROBOT_LINKS: readonly RobotLinkDef[] = [
  {
    key: "skills",
    label: "Skill",
    place: "handLeft",
    href: "/admin/skills",
    hint: "共用技能庫：新增、編輯、啟用停用。",
  },
  {
    key: "assistants",
    label: "Assistants",
    place: "handRight",
    href: "/admin/assistants",
    hint: "頁面助手：每個頁面對應哪個助手、新增與啟停。",
  },
];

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

/** 捷徑定義（`key` 例如 `skills`）；不存在回 `null`。 */
export function linkDef(key: string): RobotLinkDef | null {
  return ROBOT_LINKS.find((link) => link.key === key) ?? null;
}

/**
 * 插槽的「點下去會去哪」—— **每個插槽一頁**（`/admin/bindings/<key>`）。
 *
 * 機器人身上的部位、下方擴充排的卡片都走這一個函式，所以身體與擴充插槽的行為
 * 一致：點下去就是那一插槽自己的綁定與設定頁（`views/admin.ts:adminSlotPage`）。
 * 綁定頁（`/admin/bindings`）本身只剩機器人與擴充排，不放任何表單。
 *
 * `ai` 的端點、模型與金鑰在它自己的「設定」頁籤（`?tab=config`）—— 綁定（用哪個
 * 人工智慧插槽）與設定（那顆 Cube 的參數）分開，但都在同一頁。舊網址 `/admin/ai`
 * 轉到 `?tab=config`。
 *
 * 回傳值一律是能開的頁面；未知插槽退回綁定頁頂端，不做 404（路由端仍會自己擋）。
 */
export function slotHref(key: string): string {
  return `/admin/bindings/${key}`;
}
