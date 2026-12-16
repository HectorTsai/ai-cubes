/**
 * 公開插槽入口的執行期：`POST /v1/slots/:slot/:method`。
 *
 * ## 一句話
 *
 * 「插槽就是幾條路由」的兌現處：App 用 API Key 打同一個入口，平台負責找到
 * 那個插槽、那顆綁定的 Cube，把 payload 原樣交給方法，把結果原樣回出去。
 *
 * ## 只開 `place: "public"` 的插槽
 *
 * `place` 只回答**一**個問題：這顆插槽的動作從哪裡打得進來。
 *
 * - `public`＝對外：App／前端打這條入口，依憑證 scopes 與方法名放行。
 * - `platform`＝不對外（`policy`／`schedule`／`db`／`store`／`ai`／`agent`…）：只有
 *   平台自己與 `requiresSlots` 注入它的 Cube 打得到。App 要讀寫資料就裝／寫一顆
 *   Cube，平台不替它開後門；`ai`／`agent` 是機器人的大腦，對話走 `/v1/runs`，
 *   公開等於繞過政策、用量與稽核。
 *
 * 所以這裡第一次判斷就是插槽定義的 `place`。**不是看插槽名字**：名字是市集
 * 資源決定的，`place` 才是平台對外承諾的邊界（平台規劃書 §4.14）。
 *
 * ## 錯誤要分得出來
 *
 * 沒裝插槽、沒綁 Cube、Cube 載不起來、方法沒實作、payload 不合法 —— 這些的
 * 下一步完全不同（去市集安裝／去綁定／看 log／改請求）。全部混成一句「失敗」
 * 等於沒有訊息，所以每一種都有自己的錯誤碼與句子。
 *
 * @module
 */

import { getBinding, getSlot } from "@aicubes/kernel";
import { AppError, Errors, SLOT_APIS } from "@aicubes/shared";
import type { Deps } from "../config";
import { loadSlotCube } from "./slot-cube";

export interface PublicSlotInvocation {
  /** 插槽 key（`db`）。 */
  slot: string;
  /** 方法名（`get`）；就是路徑最後一段。 */
  method: string;
  /** 請求 JSON（已解析）；沒有 body 時是 `{}`。 */
  payload: unknown;
}

/** 插槽 key 的形狀；擋掉明顯不是插槽的東西，錯誤訊息才不會像系統錯誤。 */
const SLOT_KEY = /^[a-z0-9-]{1,32}$/;

/**
 * 呼叫一個對外插槽（`place: "public"`）的 API。
 *
 * 回傳值**原樣**交給路由（不再包一層 `{ ok, result }`）：插槽 API 的回應就是
 * 公開 API 的回應，多包一層只會讓每顆 Cube 的文件都要寫兩次。
 *
 * Cube 丟出來的錯誤在這裡換成 503：那是「這顆 Cube 這次做不了」，不是 App 的
 * 請求寫錯。`AppError` 原樣往外丟（例如 Cube 自己沒有權限時平台不該改寫它）。
 */
export async function invokePublicSlotApi(
  deps: Deps,
  input: PublicSlotInvocation,
): Promise<unknown> {
  const { slot, method, payload } = input;

  if (!SLOT_KEY.test(slot)) {
    throw Errors.notFound(`沒有這個插槽：${slot}`);
  }

  const installed = await getSlot(deps.store, slot);
  if (!installed) {
    throw Errors.notFound(
      `這台沒有安裝 ${slot} 插槽，所以沒有它的 API（先到市集安裝，平台不會替它假裝一個）`,
    );
  }
  if (installed.definition.place !== "public") {
    // 大腦（`ai`／`agent`）與內部原料（`db`／`store`…）都回 403，但下一步不一樣：
    // 前者要走 `/v1/runs`，後者要找一顆宣告 `requiresSlots` 的 Cube。
    const brain = slot === "ai" || slot === "agent";
    throw Errors.forbidden(
      brain
        ? `插槽 ${slot} 是機器人的大腦（place: platform），不是對外路由；對話請走 /v1/runs`
        : `插槽 ${slot} 不對外（place: platform）：只有平台與需要它的 Cube 打得到。要讓 App 讀寫它，請裝／寫一顆宣告 requiresSlots: ["${slot}"] 的 Cube`,
    );
  }

  const api = SLOT_APIS[slot];
  if (!api) {
    throw Errors.notFound(
      `插槽 ${slot} 沒有定義路由層 API（SLOT_APIS 沒有它），所以沒有可以呼叫的方法`,
    );
  }
  const route = Object.values(api).find((candidate) => candidate.method === method);
  if (!route) {
    throw Errors.badRequest(
      `插槽 ${slot} 沒有 ${method} 這個方法（可用：${Object.values(api)
        .map((candidate) => candidate.method)
        .join("、")}）`,
    );
  }
  if (route.streaming) {
    throw Errors.badRequest(
      `${slot}.${method} 是串流方法，不能走這個請求／回應的入口`,
    );
  }

  const binding = await getBinding(deps.store, slot);
  if (!binding?.installation_id) {
    throw Errors.cubeUnavailable(
      `插槽 ${slot} 沒有綁定 Cube：先到 /bindings/${slot} 綁一顆，再呼叫它的 API`,
    );
  }

  const handle = await loadSlotCube(deps, slot);
  if (!handle) {
    throw Errors.cubeUnavailable(
      `插槽 ${slot} 綁定的 Cube 載不起來（多半是契約不符或檔案不見），詳情看平台 log`,
    );
  }

  try {
    const fn = handle.instance[method];
    if (typeof fn !== "function") {
      throw Errors.cubeUnavailable(
        `${handle.cubeId}@${handle.version} 沒有實作 ${slot} 插槽的 ${method}`,
      );
    }
    return await (fn as (args: unknown) => Promise<unknown>).call(handle.instance, payload);
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw Errors.cubeUnavailable(
      `${slot}.${method} 執行失敗：${error instanceof Error ? error.message : String(error)}`,
    );
  } finally {
    await handle.close();
  }
}
