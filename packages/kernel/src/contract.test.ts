import { describe, expect, test } from "bun:test";
import type { CubeCapability, CubeManifest } from "@aicubes/shared";
import { openStore } from "./db";
import type { PlatformStore } from "./platform-store";
import type { InstallationView } from "./cubes";
import { createInstallation, getInstallation, resolveSlot, setBinding } from "./cubes";
import {
  PLATFORM_API_VERSION,
  missingRequiredSlots,
  slotOfType,
  verifyAgainstScope,
  verifyBoundInstallation,
  verifyContract,
  verifySlotCapability,
} from "./contract";
import { getSlot, installSlot } from "./slots";
import type { SlotDefinition } from "@aicubes/shared";

/**
 * 測試用的插槽定義。
 *
 * 插槽現在住在 `sys_slots`（由市集安裝），所以「插槽要哪些 API」不再是全域常數 ——
 * 測試要自己把定義裝進去，跟正式流程一樣。`resourceId` 用 `official.` 開頭，
 * 因為核心插槽只認官方市集（`installSlot()` 的規則）。
 */
const SLOT_FIXTURES: SlotDefinition[] = [
  {
    key: "ai",
    name: "人工智慧插槽",
    hint: "",
    cubeType: "ai-cube",
    core: true,
    inheritable: true,
    capabilities: [capability("ai.provider", "^1.0")],
    extraLinks: [],
  },
  {
    key: "agent",
    name: "代理插槽",
    hint: "",
    cubeType: "agent-cube",
    core: true,
    inheritable: true,
    capabilities: [capability("agent.runtime", "^1.0")],
    extraLinks: [],
  },
  {
    key: "db",
    name: "資料庫插槽",
    hint: "",
    cubeType: "db-cube",
    core: true,
    inheritable: false,
    capabilities: [capability("db.provider", "^1.0")],
    extraLinks: [],
  },
  {
    key: "audit",
    name: "稽核插槽",
    hint: "",
    cubeType: "audit-cube",
    core: false,
    inheritable: false,
    capabilities: [capability("audit.entry", "^1.0")],
    extraLinks: [],
    sortOrder: 80,
  },
];

async function installTestSlots(store: PlatformStore): Promise<void> {
  for (const definition of SLOT_FIXTURES) {
    await installSlot(store, {
      resourceId: `official.slot.${definition.key}`,
      version: "1.0.0",
      definition,
    });
  }
}

function capability(capability: string, version: string): CubeCapability {
  return { capability, version };
}

function manifest(overrides: Partial<CubeManifest> = {}): CubeManifest {
  return {
    schemaVersion: "1.0",
    id: "example.cube",
    name: "Example Cube",
    version: "1.0.0",
    type: "agent-cube",
    apiVersion: "^1.0.0",
    runtime: "worker",
    entry: "dist/index.js",
    // 預設讓它滿足自己所屬插槽（agent → agent.runtime）的 API 契約，
    // 個別測試要驗「缺 API」時再覆寫。
    provides: [capability("agent.runtime", "1.0")],
    requires: [],
    permissions: [],
    secrets: [],
    limits: { timeoutMs: 30000, maxConcurrency: 1, memoryMb: 64 },
    ...overrides,
  };
}

function installationWith(cubeManifest: CubeManifest): InstallationView {
  return {
    id: "inst_test",
    workspaceId: null,
    cubeVersionId: "cv_test",
    config: {},
    status: "unverified",
    isolationLevel: "worker",
    version: {
      id: "cv_test",
      cubeId: cubeManifest.id,
      version: cubeManifest.version,
      type: cubeManifest.type,
      name: cubeManifest.name,
      manifest: cubeManifest,
      zipPath: "/tmp/example.zip",
      checksum: "deadbeef",
      sizeBytes: 1,
      status: "published",
      publishedAt: Date.now(),
      createdAt: Date.now(),
    },
  };
}

async function insertVersion(store: PlatformStore, cubeManifest: CubeManifest): Promise<string> {
  const id = `cv_${cubeManifest.id.replace(/[^a-z0-9]/g, "_")}`;
  await store.run(
    `INSERT INTO sys_cube_versions
      (id, cube_id, version, type, name, manifest_json, zip_path, checksum, size_bytes, status, published_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'published', ?, ?)`,
    id,
    cubeManifest.id,
    cubeManifest.version,
    cubeManifest.type,
    cubeManifest.name,
    JSON.stringify(cubeManifest),
    `/tmp/${cubeManifest.id}.zip`,
    "deadbeef",
    1,
    Date.now(),
    Date.now(),
  );
  return id;
}

describe("slotOfType", () => {
  test("由 cube type 推導插槽名稱", () => {
    expect(slotOfType("ai-cube")).toBe("ai");
    expect(slotOfType("agent-cube")).toBe("agent");
    expect(slotOfType("sandbox-cube")).toBe("sandbox");
  });
});

describe("verifyContract", () => {
  test("apiVersion 相容且 requires 被滿足時通過", () => {
    const target = installationWith(
      manifest({ requires: [capability("ai.provider", "1.0")] }),
    );
    const providers = [
      installationWith(
        manifest({ id: "ai.cube", type: "ai-cube", provides: [capability("ai.provider", "1.0")] }),
      ),
    ];
    const result = verifyContract(target, providers, null);
    expect(result.ok).toBe(true);
    expect(result.reasons).toEqual([]);
  });

  test("apiVersion 與平台不相容時失敗", () => {
    const target = installationWith(manifest({ apiVersion: "^2.0.0" }));
    const result = verifyContract(target, [], null);
    expect(result.ok).toBe(false);
    expect(result.reasons.some((reason) => reason.includes("apiVersion"))).toBe(true);
  });

  test("缺少 required 能力時列出原因", () => {
    const target = installationWith(manifest({ requires: [capability("store.provider", "1.0")] }));
    const result = verifyContract(target, [], null);
    expect(result.ok).toBe(false);
    expect(result.reasons).toContain("缺少能力：store.provider");
  });

  test("provider 版本不相容時列入 reasons", () => {
    const target = installationWith(manifest({ requires: [capability("ai.provider", "^2.0.0")] }));
    const providers = [
      installationWith(
        manifest({ id: "ai.cube", type: "ai-cube", provides: [capability("ai.provider", "1.0")] }),
      ),
    ];
    const result = verifyContract(target, providers, null);
    expect(result.ok).toBe(false);
    expect(result.reasons.length).toBe(1);
  });

  test("平台 API 版本常數維持 1.0.0", () => {
    expect(PLATFORM_API_VERSION).toBe("1.0.0");
  });
});

/**
 * 插槽的 API 契約（`sys_slots.capabilities`）：型別對，不代表能做事。
 *
 * 綁 `audit` 插槽的 Cube 一定要提供 `audit.entry`，否則綁了也寫不了稽核 ——
 * 這種「型別對、API 不對」的版本要在**綁定前**就被擋下，不是等執行期載入
 * 才在日誌裡出現 `缺少 audit-cube 必要方法 append()`。
 *
 * 要求清單來自**已安裝的插槽定義**，所以每個測試都要先把定義裝進 `sys_slots`。
 */
describe("插槽 API 契約（sys_slots.capabilities）", () => {
  const auditCube = (provides: CubeCapability[]) =>
    manifest({ id: "official.audit.stub", type: "audit-cube", provides });

  async function auditSlot(store: PlatformStore) {
    await installTestSlots(store);
    const slot = await getSlot(store, "audit");
    if (!slot) throw new Error("fixture missing audit slot");
    return slot;
  }

  test("提供插槽要求的 API 才通過", async () => {
    const store = await openStore(":memory:");
    const slot = await auditSlot(store);
    const result = verifyContract(
      installationWith(auditCube([capability("audit.entry", "1.0")])),
      [],
      slot,
    );
    expect(result).toEqual({ ok: true, reasons: [] });
    await store.close();
  });

  test("型別對但沒有 audit.entry 時擋下（訊息指名插槽與缺的 API）", async () => {
    const store = await openStore(":memory:");
    const slot = await auditSlot(store);
    const cube = auditCube([]);
    const check = verifySlotCapability(cube, slot);
    expect(check.ok).toBe(false);
    expect(check.missing).toEqual(["audit.entry"]);
    expect(check.reasons.some((reason) => reason.includes("audit 插槽"))).toBe(true);

    const result = verifyContract(installationWith(cube), [], slot);
    expect(result.ok).toBe(false);
    expect(result.reasons.some((reason) => reason.includes("audit.entry"))).toBe(true);
    await store.close();
  });

  test("有提供但版本不相容時也算不通過", async () => {
    const store = await openStore(":memory:");
    const slot = await auditSlot(store);
    const result = verifyContract(
      installationWith(auditCube([capability("audit.entry", "0.9")])),
      [],
      slot,
    );
    expect(result.ok).toBe(false);
    expect(result.reasons.some((reason) => reason.includes("版本不相容"))).toBe(true);
    await store.close();
  });

  test("沒有插槽定義的自訂插槽只驗型別", () => {
    const custom = manifest({ id: "acme.sandbox", type: "sandbox-cube", provides: [] });
    expect(verifySlotCapability(custom, null)).toEqual({ ok: true, reasons: [], missing: [] });
    expect(verifyContract(installationWith(custom), [], null).ok).toBe(true);
  });

  test("範圍版本：插槽要求 ^1.0 時，提供 1.1 的 Cube 也通過（加 API 不用改版）", async () => {
    const store = await openStore(":memory:");
    const slot = await auditSlot(store);
    const result = verifyContract(
      installationWith(auditCube([capability("audit.entry", "1.1")])),
      [],
      slot,
    );
    expect(result.ok).toBe(true);
    await store.close();
  });

  test("綁定前預檢就擋下（即使需要的插槽都綁好了）", async () => {
    const store = await openStore(":memory:");
    await installTestSlots(store);
    const dbVersion = await insertVersion(
      store,
      manifest({
        id: "official.db",
        type: "db-cube",
        provides: [capability("db.provider", "1.0"), capability("db.platform", "1.0")],
      }),
    );
    const dbInstallation = await createInstallation(store, {
      workspaceId: null,
      versionId: dbVersion,
    });
    await setBinding(store, { scope: "platform", slot: "db", installationId: dbInstallation.id });

    const fakeAudit = manifest({
      id: "official.audit.fake",
      type: "audit-cube",
      provides: [],
      requiresSlots: ["db"],
    });
    const result = await verifyAgainstScope(store, installationWith(fakeAudit), null);
    expect(result.ok).toBe(false);
    expect(result.reasons.some((reason) => reason.includes("audit.entry"))).toBe(true);
    await store.close();
  });
});

/**
 * `requiresSlots`：不是能力，是「這個插槽要先有綁定」。
 *
 * 情境就是 `official.audit.db`：它要把稽核寫進 db 插槽那顆資料庫，所以 db
 * 沒綁好就不該讓它被綁定 —— 錯誤訊息要指出插槽，不是能力代號。
 */
describe("requiresSlots（Cube 互相參照）", () => {
  const auditDb = () =>
    manifest({
      id: "official.audit.db",
      type: "audit-cube",
      provides: [capability("audit.entry", "1.0")],
      requiresSlots: ["db"],
    });

  async function boundPlatformDb(store: PlatformStore) {
    await installTestSlots(store);
    const versionId = await insertVersion(store, manifest({ id: "official.db", type: "db-cube" }));
    const installation = await createInstallation(store, { workspaceId: null, versionId });
    await setBinding(store, { scope: "platform", slot: "db", installationId: installation.id });
    return installation;
  }

  test("插槽沒綁定時列出要綁哪一個（不是能力代號）", async () => {
    const store = await openStore(":memory:");
    await installTestSlots(store);
    const result = await verifyAgainstScope(store, installationWith(auditDb()), null);
    expect(result.ok).toBe(false);
    expect(result.reasons.some((reason) => reason.includes("需要先綁定 db 插槽"))).toBe(true);
    await store.close();
  });

  test("插槽綁好之後預檢通過", async () => {
    const store = await openStore(":memory:");
    await boundPlatformDb(store);
    const result = await verifyAgainstScope(store, installationWith(auditDb()), null);
    expect(result.ok).toBe(true);
    expect(result.reasons).toEqual([]);
    await store.close();
  });

  test("工作區不會因為平台綁了 db 就繼承（db 不可繼承）", async () => {
    const store = await openStore(":memory:");
    await boundPlatformDb(store);
    const probe: InstallationView = { ...installationWith(auditDb()), workspaceId: "ws_test" };
    const result = await verifyAgainstScope(store, probe, "ws_test");
    expect(result.ok).toBe(false);
    expect(result.reasons.some((reason) => reason.includes("db"))).toBe(true);
    await store.close();
  });

  test("自己的插槽不算依賴：audit-cube 不需要 audit 先綁它自己", async () => {
    const store = await openStore(":memory:");
    await installTestSlots(store);
    const own = manifest({ id: "official.audit.self", type: "audit-cube", requiresSlots: ["audit"] });
    expect(await missingRequiredSlots(store, own, null)).toEqual([]);
    const other = manifest({ id: "official.audit.db", type: "audit-cube", requiresSlots: ["db"] });
    expect(await missingRequiredSlots(store, other, null)).toEqual([
      { slot: "db", installed: true },
    ]);
    await store.close();
  });

  test("插槽定義沒安裝時講的是「先安裝」而不是「先綁定」", async () => {
    const store = await openStore(":memory:");
    const other = manifest({ id: "official.audit.db", type: "audit-cube", requiresSlots: ["db"] });
    expect(await missingRequiredSlots(store, other, null)).toEqual([
      { slot: "db", installed: false },
    ]);
    const result = await verifyAgainstScope(store, installationWith(other), null);
    expect(result.reasons.some((reason) => reason.includes("需要先安裝 db 插槽"))).toBe(true);
    await store.close();
  });
});

/** 關聯式契約驗證：綁定即驗證會把通過的 installation 轉為 active。 */
describe("verifyBoundInstallation", () => {
  test("provider 先綁定後，consumer 驗證通過並轉為 active", async () => {
    const store = await openStore(":memory:");
    const aiVersion = await insertVersion(
      store,
      manifest({ id: "official.ai", type: "ai-cube", provides: [capability("ai.provider", "1.0")] }),
    );
    const agentVersion = await insertVersion(
      store,
      manifest({ id: "official.agent", requires: [capability("ai.provider", "1.0")] }),
    );

    const aiInst = await createInstallation(store, { workspaceId: null, versionId: aiVersion });
    const agentInst = await createInstallation(store, { workspaceId: null, versionId: agentVersion });
    await setBinding(store, { scope: "platform", slot: "ai", installationId: aiInst.id });
    await setBinding(store, { scope: "platform", slot: "agent", installationId: agentInst.id });

    const result = await verifyBoundInstallation(store, agentInst.id);
    expect(result.ok).toBe(true);
    expect((await getInstallation(store, agentInst.id))?.status).toBe("active");
    await store.close();
  });

  test("缺少能力時維持 unverified", async () => {
    const store = await openStore(":memory:");
    const agentVersion = await insertVersion(
      store,
      manifest({ id: "official.agent", requires: [capability("ai.provider", "1.0")] }),
    );
    const agentInst = await createInstallation(store, { workspaceId: null, versionId: agentVersion });
    await setBinding(store, { scope: "platform", slot: "agent", installationId: agentInst.id });

    const result = await verifyBoundInstallation(store, agentInst.id);
    expect(result.ok).toBe(false);
    expect((await getInstallation(store, agentInst.id))?.status).toBe("unverified");
    await store.close();
  });

  test("verifyAgainstScope 只預檢、不寫入 DB（綁定失敗可保留舊綁定）", async () => {
    const store = await openStore(":memory:");
    const agentVersion = await insertVersion(
      store,
      manifest({ id: "official.agent", requires: [capability("ai.provider", "1.0")] }),
    );
    const agentInst = await createInstallation(store, { workspaceId: null, versionId: agentVersion });
    await setBinding(store, { scope: "platform", slot: "agent", installationId: agentInst.id });

    const probe: InstallationView = {
      id: "pending",
      workspaceId: null,
      cubeVersionId: agentVersion,
      config: {},
      status: "unverified",
      isolationLevel: "worker",
      version: (await getInstallation(store, agentInst.id))!.version,
    };
    const result = await verifyAgainstScope(store, probe, null);
    expect(result.ok).toBe(false);
    expect(await getInstallation(store, "pending")).toBeNull();
    expect((await getInstallation(store, agentInst.id))?.status).toBe("unverified");
    await store.close();
  });
});

describe("resolveSlot 綁定解析順序（§4.4）", () => {
  const WS = "ws_test";

  async function boundPlatformAi(store: PlatformStore, allowInherit: boolean) {
    // 能不能開放繼承由插槽定義決定，所以要先裝定義（ai 是 inheritable: true）。
    await installTestSlots(store);
    const versionId = await insertVersion(
      store,
      manifest({ id: "official.ai", type: "ai-cube", provides: [capability("ai.provider", "1.0")] }),
    );
    const installation = await createInstallation(store, { workspaceId: null, versionId });
    await setBinding(store, { scope: "platform", slot: "ai", installationId: installation.id, allowInherit });
    return installation;
  }

  test("workspace 未綁定時繼承平台（allow_inherit = true）", async () => {
    const store = await openStore(":memory:");
    const platform = await boundPlatformAi(store, true);
    expect((await resolveSlot(store, WS, "ai"))?.id).toBe(platform.id);
    await store.close();
  });

  test("平台未開放繼承時 workspace 拿不到", async () => {
    const store = await openStore(":memory:");
    await boundPlatformAi(store, false);
    expect(await resolveSlot(store, WS, "ai")).toBeNull();
    await store.close();
  });

  test("workspace none 阻斷平台 fallback", async () => {
    const store = await openStore(":memory:");
    await boundPlatformAi(store, true);
    await setBinding(store, {
      scope: "workspace",
      workspaceId: WS,
      slot: "ai",
      installationId: null,
      bindingMode: "none",
    });
    expect(await resolveSlot(store, WS, "ai")).toBeNull();
    await store.close();
  });

  test("workspace bound 指向他人 installation 時不 fallback 回平台", async () => {
    const store = await openStore(":memory:");
    const platform = await boundPlatformAi(store, true);
    await setBinding(store, {
      scope: "workspace",
      workspaceId: WS,
      slot: "ai",
      installationId: platform.id,
    });
    expect(await resolveSlot(store, WS, "ai")).toBeNull();
    await store.close();
  });

  test("db 插槽不可開放繼承", async () => {
    const store = await openStore(":memory:");
    await installTestSlots(store);
    const versionId = await insertVersion(store, manifest({ id: "official.db", type: "db-cube" }));
    const installation = await createInstallation(store, { workspaceId: null, versionId });
    await expect(
      setBinding(store, {
        scope: "platform",
        slot: "db",
        installationId: installation.id,
        allowInherit: true,
      }),
    ).rejects.toThrow();
    await store.close();
  });
});
