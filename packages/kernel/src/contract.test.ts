import { describe, expect, test } from "bun:test";
import type { CubeCapability, CubeManifest } from "@aicubes/shared";
import { openStore } from "./db";
import type { InstallationView } from "./cubes";
import { createInstallation, getInstallation, resolveSlot, setBinding } from "./cubes";
import {
  PLATFORM_API_VERSION,
  slotOfType,
  verifyAgainstScope,
  verifyBoundInstallation,
  verifyContract,
} from "./contract";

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
    provides: [],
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

function insertVersion(store: ReturnType<typeof openStore>, cubeManifest: CubeManifest): string {
  const id = `cv_${cubeManifest.id.replace(/[^a-z0-9]/g, "_")}`;
  store.run(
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
    const result = verifyContract(target, providers);
    expect(result.ok).toBe(true);
    expect(result.reasons).toEqual([]);
  });

  test("apiVersion 與平台不相容時失敗", () => {
    const target = installationWith(manifest({ apiVersion: "^2.0.0" }));
    const result = verifyContract(target, []);
    expect(result.ok).toBe(false);
    expect(result.reasons.some((reason) => reason.includes("apiVersion"))).toBe(true);
  });

  test("缺少 required 能力時列出原因", () => {
    const target = installationWith(manifest({ requires: [capability("store.provider", "1.0")] }));
    const result = verifyContract(target, []);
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
    const result = verifyContract(target, providers);
    expect(result.ok).toBe(false);
    expect(result.reasons.length).toBe(1);
  });

  test("平台 API 版本常數維持 1.0.0", () => {
    expect(PLATFORM_API_VERSION).toBe("1.0.0");
  });
});

/** 關聯式契約驗證：綁定即驗證會把通過的 installation 轉為 active。 */
describe("verifyBoundInstallation", () => {
  test("provider 先綁定後，consumer 驗證通過並轉為 active", () => {
    const store = openStore(":memory:");
    const aiVersion = insertVersion(
      store,
      manifest({ id: "official.ai", type: "ai-cube", provides: [capability("ai.provider", "1.0")] }),
    );
    const agentVersion = insertVersion(
      store,
      manifest({ id: "official.agent", requires: [capability("ai.provider", "1.0")] }),
    );

    const aiInst = createInstallation(store, { workspaceId: null, versionId: aiVersion });
    const agentInst = createInstallation(store, { workspaceId: null, versionId: agentVersion });
    setBinding(store, { scope: "platform", slot: "ai", installationId: aiInst.id });
    setBinding(store, { scope: "platform", slot: "agent", installationId: agentInst.id });

    const result = verifyBoundInstallation(store, agentInst.id);
    expect(result.ok).toBe(true);
    expect(getInstallation(store, agentInst.id)?.status).toBe("active");
    store.close();
  });

  test("缺少能力時維持 unverified", () => {
    const store = openStore(":memory:");
    const agentVersion = insertVersion(
      store,
      manifest({ id: "official.agent", requires: [capability("ai.provider", "1.0")] }),
    );
    const agentInst = createInstallation(store, { workspaceId: null, versionId: agentVersion });
    setBinding(store, { scope: "platform", slot: "agent", installationId: agentInst.id });

    const result = verifyBoundInstallation(store, agentInst.id);
    expect(result.ok).toBe(false);
    expect(getInstallation(store, agentInst.id)?.status).toBe("unverified");
    store.close();
  });

  test("verifyAgainstScope 只預檢、不寫入 DB（綁定失敗可保留舊綁定）", () => {
    const store = openStore(":memory:");
    const agentVersion = insertVersion(
      store,
      manifest({ id: "official.agent", requires: [capability("ai.provider", "1.0")] }),
    );
    const agentInst = createInstallation(store, { workspaceId: null, versionId: agentVersion });
    setBinding(store, { scope: "platform", slot: "agent", installationId: agentInst.id });

    const probe: InstallationView = {
      id: "pending",
      workspaceId: null,
      cubeVersionId: agentVersion,
      config: {},
      status: "unverified",
      isolationLevel: "worker",
      version: getInstallation(store, agentInst.id)!.version,
    };
    const result = verifyAgainstScope(store, probe, null);
    expect(result.ok).toBe(false);
    expect(getInstallation(store, "pending")).toBeNull();
    expect(getInstallation(store, agentInst.id)?.status).toBe("unverified");
    store.close();
  });
});

describe("resolveSlot 綁定解析順序（§4.4）", () => {
  const WS = "ws_test";

  function boundPlatformAi(store: ReturnType<typeof openStore>, allowInherit: boolean) {
    const versionId = insertVersion(
      store,
      manifest({ id: "official.ai", type: "ai-cube", provides: [capability("ai.provider", "1.0")] }),
    );
    const installation = createInstallation(store, { workspaceId: null, versionId });
    setBinding(store, { scope: "platform", slot: "ai", installationId: installation.id, allowInherit });
    return installation;
  }

  test("workspace 未綁定時繼承平台（allow_inherit = true）", () => {
    const store = openStore(":memory:");
    const platform = boundPlatformAi(store, true);
    expect(resolveSlot(store, WS, "ai")?.id).toBe(platform.id);
    store.close();
  });

  test("平台未開放繼承時 workspace 拿不到", () => {
    const store = openStore(":memory:");
    boundPlatformAi(store, false);
    expect(resolveSlot(store, WS, "ai")).toBeNull();
    store.close();
  });

  test("workspace none 阻斷平台 fallback", () => {
    const store = openStore(":memory:");
    boundPlatformAi(store, true);
    setBinding(store, {
      scope: "workspace",
      workspaceId: WS,
      slot: "ai",
      installationId: null,
      bindingMode: "none",
    });
    expect(resolveSlot(store, WS, "ai")).toBeNull();
    store.close();
  });

  test("workspace bound 指向他人 installation 時不 fallback 回平台", () => {
    const store = openStore(":memory:");
    const platform = boundPlatformAi(store, true);
    setBinding(store, {
      scope: "workspace",
      workspaceId: WS,
      slot: "ai",
      installationId: platform.id,
    });
    expect(resolveSlot(store, WS, "ai")).toBeNull();
    store.close();
  });

  test("db 插槽不可開放繼承", () => {
    const store = openStore(":memory:");
    const versionId = insertVersion(store, manifest({ id: "official.db", type: "db-cube" }));
    const installation = createInstallation(store, { workspaceId: null, versionId });
    expect(() =>
      setBinding(store, {
        scope: "platform",
        slot: "db",
        installationId: installation.id,
        allowInherit: true,
      }),
    ).toThrow();
    store.close();
  });
});
