import { describe, expect, test } from "bun:test";
import type { BindingMode, CubeCapability, CubeManifest, DeveloperAccess } from "@aicubes/shared";
import { openStore } from "./db";
import type { PlatformStore } from "./platform-store";
import type { InstallationView } from "./cubes";
import {
  createInstallation,
  getInstallation,
  getSystemBinding,
  getWorkspaceBinding,
  resolveSlot,
  setBinding,
} from "./cubes";
import {
  PLATFORM_API_VERSION,
  missingRequiredSlots,
  slotOfType,
  verifyAgainstScope,
  verifyBoundInstallation,
  verifyContract,
  verifySlotCapability,
} from "./contract";
import {
  bootstrapSystemAdmin,
  createUser,
  createWorkspace,
  getSystemWorkspace,
  isSystemWorkspace,
} from "./auth";
import { adoptPlatformBindingsToSystemWorkspace, movedPageKey, remapMovedPageKeys } from "./migrations";
import type { AssistantInput } from "./assistants";
import { createAssistant, listPageAssistants, setPageAssistant } from "./assistants";
import { getSlot, installSlot } from "./slots";
import type { SlotDefinition } from "@aicubes/shared";

/**
 * 系統工作區＝平台（平台規劃書 §2）。
 *
 * migration 12 之後沒有 `platform` scope 了：平台綁定就是**系統工作區的綁定**，
 * 平台安裝也就是系統工作區擁有的安裝。測試要比照正式資料，所以先建一個
 * `system_admin` + 工作區（`sys_cube_installations.workspace_id` 有 FK）。
 */
async function systemWorkspaceId(store: PlatformStore): Promise<string> {
  const existing = await getSystemWorkspace(store);
  if (existing) return existing.id;
  const { workspace } = await bootstrapSystemAdmin(store, {
    email: "admin@test.local",
    displayName: "系統管理員",
    passwordHash: "not-a-real-hash",
  });
  return workspace.id;
}

/** 平台安裝＝系統工作區擁有的安裝實例。 */
async function platformInstallation(
  store: PlatformStore,
  versionId: string,
  config?: Record<string, unknown>,
) {
  return createInstallation(store, { workspaceId: await systemWorkspaceId(store), versionId, config });
}

/** 一個真的開發者工作區（安裝表的 workspace_id 有 FK，不能拿假 id 塞）。 */
async function developerWorkspace(store: PlatformStore): Promise<string> {
  const user = await createUser(store, {
    email: "dev@test.local",
    displayName: "開發者",
    passwordHash: "not-a-real-hash",
    role: "developer",
  });
  return (await createWorkspace(store, user.id, "開發者")).id;
}

/** 平台綁定＝系統工作區的綁定。 */
async function bindSystem(
  store: PlatformStore,
  input: {
    slot: string;
    installationId?: string | null;
    bindingMode?: BindingMode;
    developerAccess?: DeveloperAccess;
  },
) {
  return setBinding(store, { ...input, workspaceId: await systemWorkspaceId(store) });
}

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
    const dbInstallation = await platformInstallation(store, dbVersion);
    await bindSystem(store, { slot: "db", installationId: dbInstallation.id });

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
    const installation = await platformInstallation(store, versionId);
    await bindSystem(store, { slot: "db", installationId: installation.id });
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

    const aiInst = await platformInstallation(store, aiVersion);
    const agentInst = await platformInstallation(store, agentVersion);
    await bindSystem(store, { slot: "ai", installationId: aiInst.id });
    await bindSystem(store, { slot: "agent", installationId: agentInst.id });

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
    const agentInst = await platformInstallation(store, agentVersion);
    await bindSystem(store, { slot: "agent", installationId: agentInst.id });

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
    const agentInst = await platformInstallation(store, agentVersion);
    await bindSystem(store, { slot: "agent", installationId: agentInst.id });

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

  async function boundPlatformAi(store: PlatformStore, developerAccess: DeveloperAccess) {
    // 能不能開放繼承由插槽定義決定，所以要先裝定義（ai 是 inheritable: true）。
    await installTestSlots(store);
    const versionId = await insertVersion(
      store,
      manifest({ id: "official.ai", type: "ai-cube", provides: [capability("ai.provider", "1.0")] }),
    );
    const installation = await platformInstallation(store, versionId);
    await bindSystem(store, {
      slot: "ai",
      installationId: installation.id,
      developerAccess,
    });
    return installation;
  }

  test("workspace 未綁定時繼承系統綁定（developer_access = fallback）", async () => {
    const store = await openStore(":memory:");
    const platform = await boundPlatformAi(store, "fallback");
    expect((await resolveSlot(store, WS, "ai"))?.id).toBe(platform.id);
    await store.close();
  });

  test("developer_access = off 時 workspace 拿不到", async () => {
    const store = await openStore(":memory:");
    await boundPlatformAi(store, "off");
    expect(await resolveSlot(store, WS, "ai")).toBeNull();
    await store.close();
  });

  test("workspace none 阻斷平台 fallback", async () => {
    const store = await openStore(":memory:");
    await boundPlatformAi(store, "fallback");
    await setBinding(store, {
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
    const platform = await boundPlatformAi(store, "fallback");
    await setBinding(store, {
      workspaceId: WS,
      slot: "ai",
      installationId: platform.id,
    });
    expect(await resolveSlot(store, WS, "ai")).toBeNull();
    await store.close();
  });

  test("developer_access = only：開發者拿到系統安裝，且不能自己綁", async () => {
    const store = await openStore(":memory:");
    const systemInstallation = await boundPlatformAi(store, "only");
    const dev = await developerWorkspace(store);

    expect((await resolveSlot(store, dev, "ai"))?.id).toBe(systemInstallation.id);
    await expect(
      setBinding(store, { workspaceId: dev, slot: "ai", installationId: systemInstallation.id }),
    ).rejects.toThrow();

    await store.close();
  });

  test("only 之後，開發者原本自綁的那條列會被忽略", async () => {
    const store = await openStore(":memory:");
    const systemInstallation = await boundPlatformAi(store, "fallback");
    const dev = await developerWorkspace(store);
    const devVersion = await insertVersion(
      store,
      manifest({ id: "official.ai.dev", type: "ai-cube", provides: [capability("ai.provider", "1.0")] }),
    );
    const own = await createInstallation(store, { workspaceId: dev, versionId: devVersion });
    await setBinding(store, { workspaceId: dev, slot: "ai", installationId: own.id });
    expect((await resolveSlot(store, dev, "ai"))?.id).toBe(own.id);

    // 管理員改成「只能用系統那一顆」：舊的開發者綁定列刻意不刪，解析時要忽略。
    await bindSystem(store, {
      slot: "ai",
      installationId: systemInstallation.id,
      developerAccess: "only",
    });
    expect((await resolveSlot(store, dev, "ai"))?.id).toBe(systemInstallation.id);

    await store.close();
  });

  test("系統工作區自己看得到不可繼承的插槽（db）", async () => {
    const store = await openStore(":memory:");
    await installTestSlots(store);
    const versionId = await insertVersion(store, manifest({ id: "official.db", type: "db-cube" }));
    const installation = await platformInstallation(store, versionId);
    await bindSystem(store, { slot: "db", installationId: installation.id });

    const system = await systemWorkspaceId(store);
    expect((await resolveSlot(store, system, "db"))?.id).toBe(installation.id);
    // 開發者沒有自綁、db 又不可繼承 → 解析不到。
    expect(await resolveSlot(store, await developerWorkspace(store), "db")).toBeNull();

    await store.close();
  });

  test("db 插槽不可開放繼承", async () => {
    const store = await openStore(":memory:");
    await installTestSlots(store);
    const versionId = await insertVersion(store, manifest({ id: "official.db", type: "db-cube" }));
    const installation = await platformInstallation(store, versionId);
    await expect(
      bindSystem(store, {
        slot: "db",
        installationId: installation.id,
        developerAccess: "fallback",
      }),
    ).rejects.toThrow();
    await store.close();
  });
});

/**
 * 系統工作區（平台規劃書 §2）：平台不是另一層，它就是第一個工作區。
 *
 * 這幾條釘住「怎麼認出它」與「舊資料怎麼搬家」—— 沒有 `is_platform` 欄位，
 * 判定一律走 `sys_users.role`。
 */
describe("系統工作區與 migration 13", () => {
  test("getSystemWorkspace：尚未 setup 時回 null", async () => {
    const store = await openStore(":memory:");
    expect(await getSystemWorkspace(store)).toBeNull();
    expect(await isSystemWorkspace(store, null)).toBe(false);
    expect(await isSystemWorkspace(store, "ws_whatever")).toBe(false);
    await store.close();
  });

  test("getSystemWorkspace：就是 system_admin 的工作區，開發者不是", async () => {
    const store = await openStore(":memory:");
    const system = await systemWorkspaceId(store);
    const dev = await developerWorkspace(store);

    expect((await getSystemWorkspace(store))?.id).toBe(system);
    expect(await isSystemWorkspace(store, system)).toBe(true);
    expect(await isSystemWorkspace(store, dev)).toBe(false);
    await store.close();
  });

  test("migration 13：平台綁定與平台安裝歸給系統工作區", async () => {
    const store = await openStore(":memory:");
    const system = await systemWorkspaceId(store);
    const versionId = await insertVersion(store, manifest({ id: "official.db", type: "db-cube" }));

    // 鋪「搬遷前」的資料：platform scope、安裝的 workspace_id 是 NULL。
    await store.run(
      `INSERT INTO sys_cube_installations
        (id, workspace_id, cube_version_id, config_json, status, isolation_level, created_at)
       VALUES ('inst_legacy', NULL, ?, '{}', 'active', 'worker', ?)`,
      versionId,
      Date.now(),
    );
    await store.run(
      `INSERT INTO sys_bindings
        (id, scope, scope_key, workspace_id, slot, installation_id, binding_mode,
         allow_inherit, developer_access, priority, created_at)
       VALUES ('bnd_legacy', 'platform', 'platform', NULL, 'db', 'inst_legacy', 'bound', 0, 'off', 0, ?)`,
      Date.now(),
    );

    await adoptPlatformBindingsToSystemWorkspace(store);

    expect((await getWorkspaceBinding(store, system, "db"))?.installation_id).toBe("inst_legacy");
    expect((await getSystemBinding(store, "db"))?.installation_id).toBe("inst_legacy");
    expect((await getInstallation(store, "inst_legacy"))?.workspaceId).toBe(system);
    await store.close();
  });

  test("migration 13：撞列時以系統綁定為準", async () => {
    const store = await openStore(":memory:");
    const system = await systemWorkspaceId(store);
    const versionId = await insertVersion(store, manifest({ id: "official.db", type: "db-cube" }));
    const systemInst = await platformInstallation(store, versionId);
    const workspaceInst = await createInstallation(store, { workspaceId: system, versionId });

    // 系統工作區先有一條自綁（會被丟棄），平台那邊是正式設定（要留）。
    await setBinding(store, { workspaceId: system, slot: "db", installationId: workspaceInst.id });
    await store.run(
      `INSERT INTO sys_bindings
        (id, scope, scope_key, workspace_id, slot, installation_id, binding_mode,
         allow_inherit, developer_access, priority, created_at)
       VALUES ('bnd_platform', 'platform', 'platform', NULL, 'db', ?, 'bound', 0, 'off', 0, ?)`,
      systemInst.id,
      Date.now(),
    );

    await adoptPlatformBindingsToSystemWorkspace(store);

    expect((await getWorkspaceBinding(store, system, "db"))?.installation_id).toBe(systemInst.id);
    await store.close();
  });

  test("migration 13：沒有 system_admin 時整段跳過", async () => {
    const store = await openStore(":memory:");
    await adoptPlatformBindingsToSystemWorkspace(store);
    expect(await store.all("SELECT id FROM sys_bindings")).toEqual([]);
    await store.close();
  });
});

/** 測試用的助手輸入：頁面對應只認 `assistant_id`，所以內容給最小值就好。 */
function assistantInput(slug: string): AssistantInput {
  return {
    slug,
    name: slug,
    description: "測試用",
    systemPrompt: "測試",
    scopeDescription: "測試",
    outOfScopeReply: "超出範圍",
    skillSlugs: [],
    useTools: false,
    toolNames: [],
    allowedModalities: ["text"],
    maxInputBytes: 1024,
    maxMessages: 4,
    enabled: true,
  };
}

/**
 * `/admin` 收斂之後，頁面對應的鍵要跟著搬家（第 14 條，應用層規劃書 §3）。
 *
 * 這一步壞掉不會有任何錯誤：頁面照常開、助手照常回答，只是那條「這一頁用哪個助手」
 * 永遠不會命中 —— 所以要用測試釘住「搬過去、而且撞鍵時留新的」。
 */
describe("migration 14：頁面對應的鍵跟著頁面搬家", () => {
  test("只有搬過家的前綴會改，系統設定與稽核留在原處", () => {
    expect(movedPageKey("/admin/cubes")).toBe("/cubes");
    expect(movedPageKey("/admin/marketplace")).toBe("/marketplace");
    expect(movedPageKey("/admin/skeleton")).toBe("/skeleton");
    expect(movedPageKey("/admin/skills")).toBe("/skills");
    expect(movedPageKey("/admin/skills/skl_1")).toBe("/skills/skl_1");
    expect(movedPageKey("/admin/assistants/ast_1")).toBe("/assistants/ast_1");
    // 邊界：不是搬過家的、只是剛好同前綴的字串不能改。
    expect(movedPageKey("/admin/settings")).toBeNull();
    expect(movedPageKey("/admin/audit")).toBeNull();
    expect(movedPageKey("/admin")).toBeNull();
    expect(movedPageKey("/admin/skills-old")).toBeNull();
    expect(movedPageKey("/skills")).toBeNull();
  });

  test("舊鍵搬到新鍵，新鍵已經有設定時以新鍵為準", async () => {
    const store = await openStore(":memory:");
    const oldOne = await createAssistant(
      store,
      assistantInput("old"),
      null,
    );
    const newOne = await createAssistant(
      store,
      assistantInput("new"),
      null,
    );
    await setPageAssistant(store, "/admin/skills", oldOne.id);
    await setPageAssistant(store, "/admin/cubes", oldOne.id);
    // 新路徑已經有人填過 —— 搬家時不能被舊資料蓋掉。
    await setPageAssistant(store, "/cubes", newOne.id);

    await remapMovedPageKeys(store);

    const pages = (await listPageAssistants(store)).sort((a, b) => a.pageKey.localeCompare(b.pageKey));
    expect(pages.map((page) => [page.pageKey, page.assistantId])).toEqual([
      ["/cubes", newOne.id],
      ["/skills", oldOne.id],
    ]);
    await store.close();
  });

  test("沒有搬過家的對應時什麼都不動", async () => {
    const store = await openStore(":memory:");
    const assistant = await createAssistant(
      store,
      assistantInput("only"),
      null,
    );
    await setPageAssistant(store, "/admin/settings", assistant.id);
    await setPageAssistant(store, "/", assistant.id);

    await remapMovedPageKeys(store);

    const pages = await listPageAssistants(store);
    expect(pages.map((page) => page.pageKey).sort()).toEqual(["/", "/admin/settings"]);
    await store.close();
  });
});
