/**
 * 市集「更新」對 Cube 的那一步：就地換版本、只動平台綁定。
 *
 * 2026-11-23 的決定：
 * - 誰按更新就只更新誰：工作區安裝不動，只回報數量；
 * - 先驗契約（與必填設定）再換，失敗保留舊版本；
 * - `db` 插槽不自動換（要走資料庫插槽頁的搬移／重啟流程）。
 *
 * 這裡不經 HTTP，直接打 `rebindPlatformCubeVersion()`：路由那一層只負責組合
 * 訊息，真正會把平台弄壞的是這支換版流程。
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  createInstallation,
  ensureDirs,
  getInstallation,
  installSlot,
  openStore,
  resolvePaths,
  setBinding,
} from "@aicubes/kernel";
import type { PlatformStore } from "@aicubes/kernel";
import type { SlotDefinition } from "@aicubes/shared";
import type { AppConfig, Deps } from "../config";
import { rebindPlatformCubeVersion } from "./marketplace-update";
import { bindSystemSlot, systemInstallation } from "./test-support";

const AI_SLOT: SlotDefinition = {
  key: "ai",
  name: "人工智慧插槽",
  nameEn: "ai-slot",
  hint: "語言模型的呼叫端點與金鑰。",
  cubeType: "ai-cube",
  core: true,
  inheritable: true,
  place: "head",
  capabilities: [{ capability: "ai.provider", version: "^1.0" }],
  extraLinks: [],
};

const DB_SLOT: SlotDefinition = {
  key: "db",
  name: "資料庫插槽",
  nameEn: "db-slot",
  hint: "資料的存取端點。",
  cubeType: "db-cube",
  core: true,
  inheritable: false,
  place: "footLeft",
  capabilities: [{ capability: "db.platform", version: "^1.0" }],
  extraLinks: [],
};

const CUBE_ID = "official.ai.openai-compatible";

interface VersionInput {
  id: string;
  version: string;
  type?: string;
  /** 測試「新版本少了能力」時傳 `[]`。 */
  provides?: { capability: string; version: string }[];
}

async function insertVersion(
  store: PlatformStore,
  input: VersionInput,
): Promise<string> {
  const type = input.type ?? "ai-cube";
  const now = Date.now();
  const manifest = {
    schemaVersion: "1.0",
    id: CUBE_ID,
    name: "OpenAI 相容模型",
    version: input.version,
    type,
    apiVersion: "^1.0.0",
    runtime: "worker",
    entry: "dist/index.js",
    provides: input.provides ?? [{ capability: "ai.provider", version: "1.0" }],
    requires: [],
    permissions: [],
    secrets: [],
    limits: { timeoutMs: 1000, maxConcurrency: 1, memoryMb: 64 },
    owner: "test",
    license: "internal",
  };
  await store.run(
    `INSERT INTO sys_cube_versions
      (id, cube_id, version, type, name, manifest_json, zip_path, checksum, size_bytes, status, published_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'published', ?, ?)`,
    input.id,
    CUBE_ID,
    input.version,
    type,
    manifest.name,
    JSON.stringify(manifest),
    join(tmpdir(), `${input.id}.zip`),
    "deadbeef",
    1024,
    now,
    now,
  );
  return input.id;
}

describe("rebindPlatformCubeVersion", () => {
  let root: string;
  let store: PlatformStore;
  let deps: Deps;

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), "aicubes-rebind-"));
    const paths = resolvePaths(root);
    ensureDirs(paths);
    store = await openStore(paths.systemDb);
    deps = { store, config: { paths } as unknown as AppConfig };
    await installSlot(store, { resourceId: "official.slot.ai", version: "1.1.0", definition: AI_SLOT });
    await installSlot(store, { resourceId: "official.slot.db", version: "1.1.0", definition: DB_SLOT });
  });

  afterEach(async () => {
    await store.close();
    rmSync(root, { recursive: true, force: true });
  });

  test("換版成功：同一個 installation 換版本，設定留著", async () => {
    const oldId = await insertVersion(store, { id: "cv_ai_100", version: "1.0.0" });
    const newId = await insertVersion(store, { id: "cv_ai_110", version: "1.1.0" });
    const installation = await createInstallation(store, {
      workspaceId: null,
      versionId: oldId,
      config: { baseUrl: "http://ai.local", model: "mock-1" },
      status: "active",
    });
    await bindSystemSlot(store, {
      slot: "ai",
      installationId: installation.id,
    });

    const result = await rebindPlatformCubeVersion(deps, CUBE_ID, "1.1.0");

    expect(result.rebound).toEqual([{ slot: "ai", from: "1.0.0", to: "1.1.0" }]);
    expect(result.skipped).toEqual([]);
    const after = (await getInstallation(store, installation.id))!;
    expect(after.version.id).toBe(newId);
    // 同一個 installation → config 不會掉回預設值。
    expect(after.config).toEqual({ baseUrl: "http://ai.local", model: "mock-1" });
  });

  test("新版本少了插槽要的能力：不換，保留舊版並回報原因", async () => {
    const oldId = await insertVersion(store, { id: "cv_ai_100", version: "1.0.0" });
    await insertVersion(store, { id: "cv_ai_200", version: "2.0.0", provides: [] });
    const installation = await createInstallation(store, {
      workspaceId: null,
      versionId: oldId,
      status: "active",
    });
    await bindSystemSlot(store, { slot: "ai", installationId: installation.id });

    const result = await rebindPlatformCubeVersion(deps, CUBE_ID, "2.0.0");

    expect(result.rebound).toEqual([]);
    expect(result.skipped).toHaveLength(1);
    expect(result.skipped[0]?.slot).toBe("ai");
    expect(result.skipped[0]?.reason).toContain("ai.provider");
    const after = (await getInstallation(store, installation.id))!;
    expect(after.version.id).toBe(oldId);
  });

  test("db 插槽不自動換：保留舊版並叫管理員去資料庫插槽頁", async () => {
    const oldId = await insertVersion(store, {
      id: "cv_db_100",
      version: "1.0.0",
      type: "db-cube",
      provides: [{ capability: "db.platform", version: "1.0" }],
    });
    await insertVersion(store, {
      id: "cv_db_110",
      version: "1.1.0",
      type: "db-cube",
      provides: [{ capability: "db.platform", version: "1.0" }],
    });
    const installation = await createInstallation(store, {
      workspaceId: null,
      versionId: oldId,
      status: "active",
    });
    await bindSystemSlot(store, { slot: "db", installationId: installation.id });

    const result = await rebindPlatformCubeVersion(deps, CUBE_ID, "1.1.0");

    expect(result.rebound).toEqual([]);
    expect(result.skipped[0]?.reason).toContain("資料庫插槽");
    expect((await getInstallation(store, installation.id))!.version.id).toBe(oldId);
  });

  test("工作區安裝不動，只回報還有幾個工作區在用", async () => {
    const oldId = await insertVersion(store, { id: "cv_ai_100", version: "1.0.0" });
    const newId = await insertVersion(store, { id: "cv_ai_110", version: "1.1.0" });
    const platform = await createInstallation(store, {
      workspaceId: null,
      versionId: oldId,
      status: "active",
    });
    await bindSystemSlot(store, { slot: "ai", installationId: platform.id });

    await store.run(
      "INSERT INTO sys_users (id, email, display_name, password_hash, role, status, created_at) VALUES (?, ?, ?, ?, 'developer', 'active', ?)",
      "usr_dev",
      "dev@example.com",
      "開發者",
      "x",
      Date.now(),
    );
    await store.run(
      "INSERT INTO sys_workspaces (id, owner_id, name, slug, status, created_at) VALUES (?, ?, ?, ?, 'active', ?)",
      "ws_1",
      "usr_dev",
      "Dev",
      "dev",
      Date.now(),
    );
    const workspaceInstall = await createInstallation(store, {
      workspaceId: "ws_1",
      versionId: oldId,
      status: "active",
    });

    const result = await rebindPlatformCubeVersion(deps, CUBE_ID, "1.1.0");

    expect(result.rebound).toHaveLength(1);
    expect(result.workspaceInstalls).toBe(1);
    // 平台換到新版；工作區還在舊版（那是使用者自己的設定）。
    expect((await getInstallation(store, platform.id))!.version.id).toBe(newId);
    expect((await getInstallation(store, workspaceInstall.id))!.version.id).toBe(oldId);
  });
});
