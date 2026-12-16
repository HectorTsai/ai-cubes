/**
 * `requiresSlots` 的執行期注入（`services/slot-handles.ts`）。
 *
 * 這一支守的是「宣告了就拿得到、沒實作的不要安靜給空物件」：
 *
 * - `db` 拿到的是**平台自己的 store**（稽核 cube 靠它寫系統庫）。
 * - `translation` 拿到的是「翻一段字」的函式，而且跟平台自己用的是同一支 service
 *   （同一份快取、同一套「沒綁就沒有翻譯」的判斷）。
 * - `locale` 拿到的是唯讀的 `config()`：沒綁定就失敗，改設定不注入（那是後台的動作）。
 * - 自己（`skip`）不算需求，否則一顆翻譯 Cube 一載入就再載一次自己。
 * - 沒實作的插槽要**丟錯**，不是回 `{}`。
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { ensureSystemSchema, openRawStore } from "@aicubes/kernel";
import type { PlatformStore } from "@aicubes/kernel";
import type { Deps } from "../config";
import { clearTranslationCache } from "./google-translate";
import { buildSlotHandles } from "./slot-handles";
import { clearTranslationMemo } from "./translation";

let store: PlatformStore;
let deps: Deps;

const originalFetch = globalThis.fetch;

function fakeDeps(target: PlatformStore): Deps {
  return {
    store: target,
    config: { paths: {} } as unknown as Deps["config"],
  };
}

beforeEach(async () => {
  clearTranslationCache();
  clearTranslationMemo();
  store = openRawStore(":memory:");
  await ensureSystemSchema(store);
  deps = fakeDeps(store);
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    const text = url.searchParams.get("q") ?? "";
    return {
      ok: true,
      status: 200,
      json: async () => [[[`${text}→${url.searchParams.get("tl")}`, text]], null, "zh-TW"],
    } as unknown as Response;
  }) as unknown as typeof fetch;
});

afterEach(async () => {
  globalThis.fetch = originalFetch;
  await store.close();
});

describe("buildSlotHandles", () => {
  test("沒有宣告需要插槽 → 空的（不是 undefined）", () => {
    expect(buildSlotHandles(deps, { id: "x.cube" })).toEqual({});
  });

  test("db → 平台自己的 store（同一個物件）", () => {
    const handles = buildSlotHandles(deps, { id: "x.cube", requiresSlots: ["db"] });
    expect(handles.db).toBe(store);
  });

  test("translation → 跟平台共用同一個 service（快取也共用）", async () => {
    const handles = buildSlotHandles(deps, { id: "x.cube", requiresSlots: ["translation"] });
    const translation = handles.translation as {
      translate(input: { texts: string[]; to: string }): Promise<{ translations: string[] }>;
    };
    const first = await translation.translate({ texts: ["你好"], to: "ja" });
    expect(first.translations).toEqual(["你好→ja"]);
    // 同一個語言同一個字：走快取，不再打端點（`cached` 是 service 的回傳，這裡只驗結果）。
    const second = await translation.translate({ texts: ["你好"], to: "ja" });
    expect(second.translations).toEqual(["你好→ja"]);
  });

  test("skip：自己不算需求（翻譯 Cube 不會遞迴載入自己）", () => {
    const handles = buildSlotHandles(
      deps,
      { id: "x.translation.cube", requiresSlots: ["translation"] },
      { skip: "translation" },
    );
    expect(handles).toEqual({});
  });

  test("locale → 只給讀，而且是「沒綁定就失敗」的同一個判斷", async () => {
    const handles = buildSlotHandles(deps, { id: "x.cube", requiresSlots: ["locale"] });
    const locale = handles.locale as {
      config(): Promise<{ default: string; supported: string[] }>;
    };
    // 這裡沒有插槽定義也沒有綁定：讀取要明講「沒有安裝／沒有綁定」，
    // 不是回一份看起來正常的預設值（那會讓 App 以為站台真的只有 zh-Hant）。
    await expect(locale.config()).rejects.toThrow("語言插槽");
    // 改設定不在 Cube 的把手裡：那是擁有者在後台按的動作。
    expect((handles.locale as Record<string, unknown>).setDefault).toBeUndefined();
  });

  test("skip：語言 Cube 自己不算需要 locale 插槽", () => {
    const handles = buildSlotHandles(
      deps,
      { id: "x.locale.cube", requiresSlots: ["locale"] },
      { skip: "locale" },
    );
    expect(handles).toEqual({});
  });

  test("沒實作的插槽要丟錯，不要給空物件", () => {
    expect(() => buildSlotHandles(deps, { id: "x.cube", requiresSlots: ["sandbox"] })).toThrow(
      /平台還沒實作這個插槽的執行期注入/,
    );
  });
});
