/**
 * 插槽定義的儲存層（`slots`）。
 *
 * 這一層是「插槽不再是程式碼常數」的落地點：市集下載插槽定義 → 寫進這張表 →
 * 綁定頁、契約驗證、就緒判斷全部改查這裡。所以它的規則要釘住：
 *
 * - 核心插槽只能由官方市集定義（換一個市集不能換掉平台契約）；
 * - 核心插槽不可降級、不可改 key／cubeType（綁定以 key 為索引）；
 * - 同一個 resource id 只能提供一個插槽；
 * - 同版本重複安裝是 no-op（開機補安裝可以重跑），升版就地更新。
 */

import { describe, expect, test } from "bun:test";
import type { SlotDefinition } from "@aicubes/shared";
import { openStore } from "./db";
import { getSlot, getSlotByCubeType, installSlot, listSlots, removeSlot } from "./slots";

function definition(patch: Partial<SlotDefinition> = {}): SlotDefinition {
  return {
    key: "audit",
    name: "稽核插槽",
    nameEn: "audit-slot",
    hint: "稽核日誌的儲存後端",
    cubeType: "audit-cube",
    core: false,
    place: "platform",
    capabilities: [{ capability: "audit.entry", version: "^1.0" }],
    extraLinks: [],
    ...patch,
  };
}

async function memoryStore() {
  return openStore(":memory:");
}

describe("installSlot", () => {
  test("第一次安裝就建一列，回 created", async () => {
    const store = await memoryStore();
    const result = await installSlot(store, {
      resourceId: "official.slot.audit",
      version: "1.0.0",
      definition: definition(),
    });
    expect(result.created).toBe(true);
    expect(result.updated).toBe(false);
    expect(result.slot.version).toBe("1.0.0");
    expect(result.slot.definition.capabilities).toEqual([
      { capability: "audit.entry", version: "^1.0" },
    ]);
    await store.close();
  });

  test("同版本重複安裝是 no-op（開機補安裝可以重跑）", async () => {
    const store = await memoryStore();
    const input = {
      resourceId: "official.slot.audit",
      version: "1.0.0",
      definition: definition(),
    };
    await installSlot(store, input);
    const again = await installSlot(store, input);
    expect(again.created).toBe(false);
    expect(again.updated).toBe(false);
    expect((await listSlots(store)).length).toBe(1);
    await store.close();
  });

  test("升版就地更新同一列，回 updated 與前一版", async () => {
    const store = await memoryStore();
    await installSlot(store, {
      resourceId: "official.slot.audit",
      version: "1.0.0",
      definition: definition(),
    });
    const result = await installSlot(store, {
      resourceId: "official.slot.audit",
      version: "1.1.0",
      definition: definition({
        capabilities: [{ capability: "audit.entry", version: "^1.1" }],
        optionalCapabilities: [{ capability: "audit.query", version: "^1.0" }],
      }),
    });
    expect(result.created).toBe(false);
    expect(result.updated).toBe(true);
    expect(result.previousVersion).toBe("1.0.0");
    const stored = await getSlot(store, "audit");
    expect(stored?.version).toBe("1.1.0");
    expect(stored?.definition.capabilities[0]?.version).toBe("^1.1");
    expect(stored?.definition.optionalCapabilities?.[0]?.capability).toBe("audit.query");
    // 就地更新：不會多一列。
    expect((await listSlots(store)).length).toBe(1);
    await store.close();
  });

  test("沒有 place 的定義裝不進來（必填，沒有預設值）", async () => {
    const store = await memoryStore();
    const { place: _ignored, ...withoutPlace } = definition();
    await expect(
      installSlot(store, {
        resourceId: "official.slot.audit",
        version: "1.0.0",
        definition: withoutPlace as unknown as SlotDefinition,
      }),
    ).rejects.toThrow("place");
    await store.close();
  });

  test("v8.65 之前的 place（dev／head）在安裝時就換成新值", async () => {
    const store = await memoryStore();
    // 貨架上還留著舊版 zip，payload 就是這種寫法：`dev` 現在叫 `public`。
    await installSlot(store, {
      resourceId: "official.slot.audit",
      version: "1.0.0",
      definition: { ...definition(), place: "dev" } as unknown as SlotDefinition,
    });
    expect((await getSlot(store, "audit"))?.definition.place).toBe("public");
    // `head` 現在是 `platform` ＋ `part: "head"`：頭的兩顆不對外，只是畫在頭上。
    await installSlot(store, {
      resourceId: "official.slot.audit",
      version: "1.1.0",
      definition: { ...definition(), place: "head" } as unknown as SlotDefinition,
    });
    const slot = await getSlot(store, "audit");
    expect(slot?.definition.place).toBe("platform");
    expect(slot?.definition.part).toBe("head");
    await store.close();
  });

  test("不認識的 place 仍然被擋下來（只放行真的寫過的兩個舊值）", async () => {
    const store = await memoryStore();
    await expect(
      installSlot(store, {
        resourceId: "official.slot.audit",
        version: "1.0.0",
        definition: { ...definition(), place: "body" } as unknown as SlotDefinition,
      }),
    ).rejects.toThrow("place");
    await store.close();
  });

  test("資料庫裡的舊列（v8.65 之前）：讀的那一次換成新值，資料庫不動", async () => {
    const store = await memoryStore();
    await installSlot(store, {
      resourceId: "official.slot.audit",
      version: "1.0.0",
      definition: definition(),
    });
    // 模擬「平台升級之前就裝好的那一列」：`definition_json` 還是舊的詞。
    await store.run(
      "UPDATE slots SET definition_json = ?, place = ? WHERE `key` = ?",
      JSON.stringify({ ...definition(), place: "dev" }),
      "dev",
      "audit",
    );
    expect((await getSlot(store, "audit"))?.definition.place).toBe("public");
    // 只換讀出來的值，不改寫資料庫：換定義是「更新定義」的事（市集貨架）。
    const raw = await store.get<{ definition_json: string }>(
      "SELECT definition_json FROM slots WHERE `key` = ?",
      "audit",
    );
    expect((JSON.parse(raw!.definition_json) as { place: string }).place).toBe("dev");
    await store.close();
  });

  test("核心插槽只能由官方市集定義", async () => {
    const store = await memoryStore();
    await expect(
      installSlot(store, {
        resourceId: "acme.slot.ai",
        version: "1.0.0",
        definition: definition({ key: "ai", name: "人工智慧插槽", cubeType: "ai-cube", core: true }),
      }),
    ).rejects.toThrow("只能由官方市集定義");
    await store.close();
  });

  test("核心插槽不可降級成選配", async () => {
    const store = await memoryStore();
    await installSlot(store, {
      resourceId: "official.slot.ai",
      version: "1.0.0",
      definition: definition({ key: "ai", name: "人工智慧插槽", cubeType: "ai-cube", core: true }),
    });
    await expect(
      installSlot(store, {
        resourceId: "official.slot.ai",
        version: "1.0.1",
        definition: definition({ key: "ai", name: "人工智慧插槽", cubeType: "ai-cube", core: false }),
      }),
    ).rejects.toThrow("不可降級");
    await store.close();
  });

  test("核心插槽的 cubeType 不可變更", async () => {
    const store = await memoryStore();
    await installSlot(store, {
      resourceId: "official.slot.ai",
      version: "1.0.0",
      definition: definition({ key: "ai", name: "人工智慧插槽", cubeType: "ai-cube", core: true }),
    });
    await expect(
      installSlot(store, {
        resourceId: "official.slot.ai",
        version: "2.0.0",
        definition: definition({ key: "ai", name: "人工智慧插槽", cubeType: "llm-cube", core: true }),
      }),
    ).rejects.toThrow("cubeType 不可變更");
    await store.close();
  });

  test("同一個 key 不能被另一個 resource id 搶走", async () => {
    const store = await memoryStore();
    await installSlot(store, {
      resourceId: "official.slot.audit",
      version: "1.0.0",
      definition: definition(),
    });
    await expect(
      installSlot(store, {
        resourceId: "acme.slot.audit",
        version: "1.0.0",
        definition: definition(),
      }),
    ).rejects.toThrow("已由 official.slot.audit 提供");
    await store.close();
  });

  test("同一個 resource id 不能改裝成別的 key", async () => {
    const store = await memoryStore();
    await installSlot(store, {
      resourceId: "official.slot.audit",
      version: "1.0.0",
      definition: definition(),
    });
    await expect(
      installSlot(store, {
        resourceId: "official.slot.audit",
        version: "2.0.0",
        definition: definition({ key: "audit2" }),
      }),
    ).rejects.toThrow("不能改裝成");
    await store.close();
  });

  test("不合法的定義（缺 capabilities 之外的必要欄位）會被擋下", async () => {
    const store = await memoryStore();
    await expect(
      installSlot(store, {
        resourceId: "official.slot.audit",
        version: "1.0.0",
        // key 含空白：型別上是 string，但 schema 的小寫英數規則要擋下來。
        definition: definition({ key: "Audit Slot" }),
      }),
    ).rejects.toThrow("插槽定義格式不正確");
    await store.close();
  });
});

describe("附屬頁面（extraLinks）", () => {
  test("多條連結原樣存進 definition_json，讀回來順序不變", async () => {
    const store = await memoryStore();
    const links = [
      { href: "/admin/audit", label: "稽核紀錄" },
      { href: "/admin/audit/export", label: "匯出稽核" },
      { href: "/admin/audit/stats", label: "稽核統計" },
    ];
    await installSlot(store, {
      resourceId: "official.slot.audit",
      version: "1.2.0",
      definition: definition({ extraLinks: links }),
    });
    const stored = await getSlot(store, "audit");
    expect(stored?.definition.extraLinks).toEqual(links);
    // 鏡像欄位跟 capabilities_json 一樣要寫（查詢用的冗餘），內容是同一份。
    const row = await store.get<{ extra_links_json: string }>(
      "SELECT extra_links_json FROM slots WHERE `key` = ?",
      "audit",
    );
    expect(JSON.parse(row!.extra_links_json)).toEqual(links);
    await store.close();
  });

  test("沒有宣告附屬頁面時是空陣列，不是 undefined", async () => {
    const store = await memoryStore();
    const result = await installSlot(store, {
      resourceId: "official.slot.audit",
      version: "1.0.0",
      definition: definition(),
    });
    expect(result.slot.definition.extraLinks).toEqual([]);
    await store.close();
  });

  test("升版以新定義為準：舊的連結不會殘留", async () => {
    const store = await memoryStore();
    await installSlot(store, {
      resourceId: "official.slot.audit",
      version: "1.1.0",
      definition: definition({ extraLinks: [{ href: "/admin/audit", label: "稽核紀錄" }] }),
    });
    const result = await installSlot(store, {
      resourceId: "official.slot.audit",
      version: "1.2.0",
      definition: definition(),
    });
    expect(result.slot.definition.extraLinks).toEqual([]);
    await store.close();
  });
});

describe("listSlots / getSlotByCubeType", () => {
  test("依 sortOrder 排序，並可只取核心插槽", async () => {
    const store = await memoryStore();
    await installSlot(store, {
      resourceId: "official.slot.ai",
      version: "1.0.0",
      definition: definition({ key: "ai", name: "人工智慧插槽", cubeType: "ai-cube", core: true, sortOrder: 20 }),
    });
    await installSlot(store, {
      resourceId: "official.slot.db",
      version: "1.0.0",
      definition: definition({ key: "db", name: "資料庫插槽", cubeType: "db-cube", core: true, sortOrder: 50 }),
    });
    await installSlot(store, {
      resourceId: "official.slot.audit",
      version: "1.0.0",
      definition: definition({ sortOrder: 80 }),
    });

    expect((await listSlots(store)).map((slot) => slot.definition.key)).toEqual([
      "ai",
      "db",
      "audit",
    ]);
    expect((await listSlots(store, { core: true })).map((slot) => slot.definition.key)).toEqual([
      "ai",
      "db",
    ]);
    expect((await listSlots(store, { core: false })).map((slot) => slot.definition.key)).toEqual([
      "audit",
    ]);
    await store.close();
  });

  test("由 cube type 找到插槽（綁定與契約驗證都用這一支）", async () => {
    const store = await memoryStore();
    await installSlot(store, {
      resourceId: "official.slot.audit",
      version: "1.0.0",
      definition: definition(),
    });
    expect((await getSlotByCubeType(store, "audit-cube"))?.definition.key).toBe("audit");
    expect(await getSlotByCubeType(store, "sandbox-cube")).toBeNull();
    await store.close();
  });
});

describe("removeSlot", () => {
  test("核心插槽不可刪除", async () => {
    const store = await memoryStore();
    await installSlot(store, {
      resourceId: "official.slot.ai",
      version: "1.0.0",
      definition: definition({ key: "ai", name: "人工智慧插槽", cubeType: "ai-cube", core: true }),
    });
    await expect(removeSlot(store, "ai")).rejects.toThrow("核心插槽 ai 不可刪除");
    expect(await getSlot(store, "ai")).not.toBeNull();
    await store.close();
  });

  test("選配插槽可以移除", async () => {
    const store = await memoryStore();
    await installSlot(store, {
      resourceId: "official.slot.audit",
      version: "1.0.0",
      definition: definition(),
    });
    const removed = await removeSlot(store, "audit");
    expect(removed.resourceId).toBe("official.slot.audit");
    expect(await getSlot(store, "audit")).toBeNull();
    await store.close();
  });

  test("不存在的插槽回 not found", async () => {
    const store = await memoryStore();
    await expect(removeSlot(store, "sandbox")).rejects.toThrow("不存在");
    await store.close();
  });
});
