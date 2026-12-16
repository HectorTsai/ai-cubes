/**
 * `requiresSlots` 的執行期注入：**Cube 宣告它需要哪個插槽，平台就把那個插槽的
 * 動作包成 `ctx.slots.<key>` 交給它**。
 *
 * 契約驗證（`verifyAgainstScope`）只管「綁了沒有」，這一支管「拿到什麼」。兩者
 * 必須一起成立：少了這一支，一顆宣告 `requiresSlots: ["db"]` 的 Cube 綁得起來
 * 卻在執行時拿到空物件，錯誤會延後到它第一次用才爆。
 *
 * ## 為什麼是白名單而不是「全部都能注入」
 *
 * 每個插槽要給什麼是**平台決定**的，不是那顆 Cube 說了算：`db` 給的是平台自己
 * 的 store（所以稽核 cube 才寫得進系統庫），`translation` 給的是「叫翻譯插槽
 * 翻一段字」的函式而不是那顆 Cube 的實例。沒列到的插槽一律丟錯而不是給 `{}`
 * —— 安靜地給空物件等於讓一顆 Cube 以為自己拿到了東西。
 *
 * ## 為什麼 `translation` 用動態 import
 *
 * `services/translation.ts` 自己會 `loadSlotCube()` 找翻譯插槽，而 `slot-cube.ts`
 * 又要這一支來組 `ctx` —— 三支靜態互相 import 就成環。動態 import 把「真的要用
 * 的時候才載」寫明白，也讓這支在沒有翻譯功能的執行路徑上不拉那一串進來。
 *
 * @module
 */

import type { CubeManifest } from "@aicubes/shared";
import type { Deps } from "../config";

/**
 * 依 manifest 的 `requiresSlots` 組出 `ctx.slots`。
 *
 * `skip` 是「正在載入的那個插槽自己」：一顆翻譯 Cube 宣告需要 `translation`
 * 不該被當成需求（`verifyAgainstScope` 也是這樣看的），否則它一載入就再載一次
 * 自己。
 */
export function buildSlotHandles(
  deps: Deps,
  manifest: Pick<CubeManifest, "id" | "requiresSlots">,
  options: { skip?: string } = {},
): Record<string, unknown> {
  const handles: Record<string, unknown> = {};
  for (const slot of manifest.requiresSlots ?? []) {
    if (slot === options.skip) continue;
    if (slot === "db") {
      handles.db = deps.store;
      continue;
    }
    if (slot === "translation") {
      handles.translation = {
        /**
         * 跟平台自己用的是同一支（`services/translation.ts`），所以快取、去重、
         * 「沒綁就沒有翻譯」的判斷全部一致 —— 不會出現「App 自己翻一次、平台
         * 又翻一次」或兩邊對同一個語言有不同答案。
         */
        async translate(input: { texts: string[]; to: string; from?: string }) {
          const { translateTexts } = await import("./translation");
          return translateTexts(deps, input);
        },
      };
      continue;
    }
    if (slot === "locale") {
      handles.locale = {
        /**
         * **只給讀**：回那顆 Cube 當下的設定（不是平台的快照 —— 快照只保證
         * 「上次讀到的」，Cube 才是真相）。沒綁定就 throw，跟平台自己呼叫
         * 時是同一個判斷。
         *
         * 改設定（預設／新增／移除）刻意不注入：那是擁有者在後台按的動作。
         * 一顆只是宣告 `requiresSlots: ["locale"]` 的 Cube 若也能改，等於綁一顆
         * App Cube 就把站台的介面語言交出去。
         */
        async config() {
          const { readLocaleFromSlot } = await import("./locale");
          return readLocaleFromSlot(deps);
        },
      };
      continue;
    }
    throw new Error(
      `${manifest.id} 宣告需要 ${slot} 插槽，但平台還沒實作這個插槽的執行期注入`,
    );
  }
  return handles;
}
