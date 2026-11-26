import { describe, expect, test } from "bun:test";
import { openStore } from "./db";
import type { PlatformStore } from "./platform-store";
import type { InstallationView, SlotResolver } from "./cubes";
import { createInstallation, getBinding, resolveSlotDetail, setBinding } from "./cubes";
import { installSlot } from "./slots";
import type { CubeManifest, SlotDefinition } from "@aicubes/shared";

/**
 * 插槽繼承**跨庫**（`docs/規格草案-工作區資料庫.md` §4.1，甲案）。
 *
 * 開發者工作區的庫裡沒有那個插槽的綁定 → 往上問**系統工作區的庫**。三個狀態
 * 就是使用者說的三種：
 *
 * | 系統綁定上的 `developer_access` | 使用者說法 | 開發者拿到 |
 * | --- | --- | --- |
 * | `fallback` | 繼承-可綁新的 | 系統那一顆（自己綁了就蓋掉） |
 * | `only` | 繼承-不可綁 | 系統那一顆，而且不准自己綁 |
 * | `off` | 不繼承綁新的 | 什麼都沒有，得自己綁 |
 *
 * 這裡用**兩個真的獨立的** `:memory:` 庫，所以「跨庫」不是靠同一個 store 假裝的：
 * 系統工作區的綁定與安裝只有 `system` 看得到，開發者那一側完全沒有那些列。
 */

const SLOT_AI: SlotDefinition = {
  key: "ai",
  name: "AI 插槽",
  nameEn: "ai-slot",
  hint: "語言模型",
  cubeType: "ai-cube",
  core: true,
  inheritable: true,
  place: "head",
  capabilities: [],
  optionalCapabilities: [],
  extraLinks: [],
  sortOrder: 10,
};

const SLOT_DB: SlotDefinition = {
  key: "db",
  name: "資料庫插槽",
  nameEn: "db-slot",
  hint: "資料放哪",
  cubeType: "db-cube",
  core: true,
  inheritable: false,
  place: "body",
  capabilities: [],
  optionalCapabilities: [],
  extraLinks: [],
  sortOrder: 20,
};

function manifest(id: string, type: string): CubeManifest {
  return {
    schemaVersion: "1.0",
    id,
    name: id,
    version: "1.0.0",
    type,
    apiVersion: "^1.0.0",
    runtime: "worker",
    entry: "dist/index.js",
    provides: [],
    requires: [],
    permissions: [],
    limits: { timeoutMs: 1000, maxConcurrency: 1, memoryMb: 64 },
    defaultConfig: {},
  } as unknown as CubeManifest;
}

/** 把一顆 Cube 的版本塞進某個庫（安裝要先有版本列）。 */
async function insertVersion(store: PlatformStore, data: CubeManifest): Promise<string> {
  const id = `cv_${Math.random().toString(36).slice(2, 10)}`;
  await store.run(
    `INSERT INTO cube_versions
       (id, cube_id, version, type, name, manifest_json, zip_path, checksum, size_bytes, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 'x.zip', 'sum', 1, 'published', ?)`,
    id,
    data.id,
    data.version,
    data.type,
    data.name,
    JSON.stringify(data),
    Date.now(),
  );
  return id;
}

async function installSlotDef(store: PlatformStore, definition: SlotDefinition): Promise<void> {
  await installSlot(store, {
    resourceId: `official.slot.${definition.key}`,
    version: "1.0.0",
    definition,
  });
}

/** 系統工作區的庫：裝插槽定義 + 一顆 ai-cube，綁成系統綁定。 */
async function systemSide(
  developerAccess: "off" | "fallback" | "only",
): Promise<{ store: PlatformStore; installationId: string }> {
  const store = await openStore(":memory:");
  await installSlotDef(store, SLOT_AI);
  await installSlotDef(store, SLOT_DB);
  const versionId = await insertVersion(store, manifest("official.ai", "ai-cube"));
  const installation = await createInstallation(store, { versionId });
  await setBinding(
    store,
    { slot: "ai", installationId: installation.id, developerAccess },
    { system: true },
  );
  return { store, installationId: installation.id };
}

/** 開發者工作區的庫：插槽定義也有，但**沒有**任何綁定。 */
async function developerSide(): Promise<PlatformStore> {
  const store = await openStore(":memory:");
  await installSlotDef(store, SLOT_AI);
  await installSlotDef(store, SLOT_DB);
  return store;
}

function resolver(systemStore: PlatformStore, db: InstallationView | null = null): SlotResolver {
  return { isSystem: false, systemStore, db };
}

describe("跨庫繼承：fallback（繼承-可綁新的）", () => {
  test("開發者沒綁 → 用系統工作區那一顆", async () => {
    const system = await systemSide("fallback");
    const dev = await developerSide();
    const detail = await resolveSlotDetail(dev, "ai", resolver(system.store));
    expect(detail.installation?.id).toBe(system.installationId);
    expect(detail.source).toBe("inherited");
    await dev.close();
    await system.store.close();
  });

  test("開發者自己綁了就用自己的，系統那一顆不再被看", async () => {
    const system = await systemSide("fallback");
    const dev = await developerSide();
    const versionId = await insertVersion(dev, manifest("official.ai.dev", "ai-cube"));
    const own = await createInstallation(dev, { versionId });

    const detail = await resolveSlotDetail(dev, "ai", resolver(system.store));
    // 還沒綁：繼承
    expect(detail.source).toBe("inherited");

    await setBinding(dev, { slot: "ai", installationId: own.id }, { system: false });
    const after = await resolveSlotDetail(dev, "ai", resolver(system.store));
    expect(after.source).toBe("own");
    expect(after.installation?.id).toBe(own.id);
    await dev.close();
    await system.store.close();
  });
});

describe("跨庫繼承：only（繼承-不可綁）", () => {
  test("即使自己綁了，也只拿得到系統那一顆", async () => {
    const system = await systemSide("only");
    const dev = await developerSide();
    const versionId = await insertVersion(dev, manifest("official.ai.dev", "ai-cube"));
    const own = await createInstallation(dev, { versionId });
    // 假設在改成 `only` 之前就綁過了：那一列留著，但解析時被忽略。
    await setBinding(dev, { slot: "ai", installationId: own.id }, { system: false });

    const detail = await resolveSlotDetail(dev, "ai", resolver(system.store));
    expect(detail.source).toBe("inherited");
    expect(detail.installation?.id).toBe(system.installationId);
    await dev.close();
    await system.store.close();
  });

  test("assertCanBind 會擋下自綁（政策不是這顆 Cube 的問題）", async () => {
    const system = await systemSide("only");
    const dev = await developerSide();
    const { assertCanBind } = await import("./cubes");
    await expect(assertCanBind(dev, "ai", resolver(system.store))).rejects.toThrow();
    // 系統工作區自己不受限制。
    await expect(assertCanBind(system.store, "ai", {
      isSystem: true,
      systemStore: system.store,
      db: null,
    })).resolves.toBeUndefined();
    await dev.close();
    await system.store.close();
  });
});

describe("跨庫繼承：off（不繼承綁新的）", () => {
  test("什麼都拿不到 —— 開發者得自己綁", async () => {
    const system = await systemSide("off");
    const dev = await developerSide();
    const detail = await resolveSlotDetail(dev, "ai", resolver(system.store));
    expect(detail.installation).toBeNull();
    expect(detail.source).toBe("none");
    await dev.close();
    await system.store.close();
  });

  test("自己綁了之後就用自己的", async () => {
    const system = await systemSide("off");
    const dev = await developerSide();
    const versionId = await insertVersion(dev, manifest("official.ai.dev", "ai-cube"));
    const own = await createInstallation(dev, { versionId });
    await setBinding(dev, { slot: "ai", installationId: own.id }, { system: false });
    const detail = await resolveSlotDetail(dev, "ai", resolver(system.store));
    expect(detail.installation?.id).toBe(own.id);
    await dev.close();
    await system.store.close();
  });
});

describe("跨庫繼承的邊界", () => {
  test("本地寫 `none` 會擋掉 fallback（我明確不要）", async () => {
    const system = await systemSide("fallback");
    const dev = await developerSide();
    await setBinding(dev, { slot: "ai", installationId: null, bindingMode: "none" }, { system: false });
    const detail = await resolveSlotDetail(dev, "ai", resolver(system.store));
    expect(detail.installation).toBeNull();
    expect(detail.source).toBe("blocked");
    await dev.close();
    await system.store.close();
  });

  test("不可繼承的插槽不會往上找（db）", async () => {
    const system = await systemSide("fallback");
    const dev = await developerSide();
    const detail = await resolveSlotDetail(dev, "db", resolver(system.store));
    expect(detail.installation).toBeNull();
    await dev.close();
    await system.store.close();
  });

  test("系統工作區沒有那個插槽的綁定時，fallback 也是空的", async () => {
    const system = await systemSide("fallback");
    const dev = await developerSide();
    const detail = await resolveSlotDetail(dev, "db", resolver(system.store));
    expect(detail.systemBinding).toBeNull();
    // 系統工作區自己也沒有：`bindings` 表裡沒有 db 這一列。
    expect(await getBinding(system.store, "db")).toBeNull();
    await dev.close();
    await system.store.close();
  });

  test("開發者那一側完全看不到系統的安裝（真的兩個庫）", async () => {
    const system = await systemSide("fallback");
    const dev = await developerSide();
    const rows = await dev.all<{ id: string }>("SELECT id FROM cube_installations");
    expect(rows).toEqual([]);
    const bindings = await dev.all<{ slot: string }>("SELECT slot FROM bindings");
    expect(bindings).toEqual([]);
    await dev.close();
    await system.store.close();
  });
});

/**
 * 沒指定政策時的預設值（2026-11-26 使用者拍板）：可繼承的插槽預設 `fallback`，
 * 其餘一律 `off`。這條線很容易在重構 `setBinding()` 時被改掉，而畫面上完全看不出來
 * —— 系統管理員只會覺得「開發者怎麼突然什麼都拿不到（或什麼都拿得到）」。
 */
describe("預設政策：可繼承的插槽 fallback、其餘 off", () => {
  test("ai（可繼承）沒指定 → fallback", async () => {
    const store = await openStore(":memory:");
    await installSlotDef(store, SLOT_AI);
    const versionId = await insertVersion(store, manifest("official.ai", "ai-cube"));
    const installation = await createInstallation(store, { versionId });
    const binding = await setBinding(
      store,
      { slot: "ai", installationId: installation.id },
      { system: true },
    );
    expect(binding.developer_access).toBe("fallback");
    await store.close();
  });

  test("db（不可繼承）沒指定 → off，不會意外外借", async () => {
    const store = await openStore(":memory:");
    await installSlotDef(store, SLOT_DB);
    const versionId = await insertVersion(store, manifest("official.db", "db-cube"));
    const installation = await createInstallation(store, { versionId });
    const binding = await setBinding(
      store,
      { slot: "db", installationId: installation.id },
      { system: true },
    );
    expect(binding.developer_access).toBe("off");
    await store.close();
  });

  test("開發者自己的綁定永遠是 off（政策只存在系統工作區那一列）", async () => {
    const store = await openStore(":memory:");
    await installSlotDef(store, SLOT_AI);
    const versionId = await insertVersion(store, manifest("official.ai", "ai-cube"));
    const installation = await createInstallation(store, { versionId });
    const binding = await setBinding(
      store,
      { slot: "ai", installationId: installation.id },
      { system: false },
    );
    expect(binding.developer_access).toBe("off");
    await store.close();
  });
});
