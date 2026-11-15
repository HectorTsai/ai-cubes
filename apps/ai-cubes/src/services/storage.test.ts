import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createInstallation, ensureDirs, openStore, resolvePaths, setBinding } from "@aicubes/kernel";
import type { Store } from "@aicubes/kernel";
import type { AppConfig, Deps } from "../config";
import {
  assertQuota,
  cleanupUnusedVersions,
  deleteVersion,
  isVersionBound,
  quotaBytes,
  usedBytes,
} from "./storage";

const DAY_MS = 24 * 60 * 60 * 1000;

interface VersionInput {
  id: string;
  cubeId: string;
  version: string;
  type?: string;
  sizeBytes?: number;
  createdAt?: number;
}

function insertVersion(store: Store, input: VersionInput): string {
  const now = Date.now();
  store.run(
    `INSERT INTO sys_cube_versions
      (id, cube_id, version, type, name, manifest_json, zip_path, checksum, size_bytes, status, published_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'published', ?, ?)`,
    input.id,
    input.cubeId,
    input.version,
    input.type ?? "ai-cube",
    input.cubeId,
    JSON.stringify({ id: input.cubeId, version: input.version }),
    join(tmpdir(), `${input.id}.zip`),
    "deadbeef",
    input.sizeBytes ?? 1024,
    now,
    input.createdAt ?? now,
  );
  return input.id;
}

describe("storage 配額與清理", () => {
  let root: string;
  let store: Store;
  let deps: Deps;
  const originalQuota = process.env.AICUBES_STORAGE_QUOTA_BYTES;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "aicubes-storage-"));
    const paths = resolvePaths(root);
    ensureDirs(paths);
    store = openStore(paths.systemDb);
    deps = { store, config: { paths } as unknown as AppConfig };
  });

  afterEach(() => {
    store.close();
    rmSync(root, { recursive: true, force: true });
    if (originalQuota === undefined) delete process.env.AICUBES_STORAGE_QUOTA_BYTES;
    else process.env.AICUBES_STORAGE_QUOTA_BYTES = originalQuota;
  });

  test("usedBytes 加總所有版本大小", () => {
    insertVersion(store, { id: "cv_a", cubeId: "a", version: "1.0.0", sizeBytes: 1000 });
    insertVersion(store, { id: "cv_b", cubeId: "b", version: "1.0.0", sizeBytes: 2500 });
    expect(usedBytes(store)).toBe(3500);
  });

  test("assertQuota 在超過上限時丟出 storage.quota_exceeded", () => {
    process.env.AICUBES_STORAGE_QUOTA_BYTES = "1000";
    expect(quotaBytes()).toBe(1000);
    insertVersion(store, { id: "cv_a", cubeId: "a", version: "1.0.0", sizeBytes: 900 });

    expect(() => assertQuota(store, 50)).not.toThrow();
    try {
      assertQuota(store, 200);
      throw new Error("should have thrown");
    } catch (error) {
      expect((error as { code?: string }).code).toBe("storage.quota_exceeded");
    }
  });

  test("isVersionBound 反映是否被任何綁定引用", () => {
    const versionId = insertVersion(store, { id: "cv_a", cubeId: "a", version: "1.0.0" });
    expect(isVersionBound(store, versionId)).toBe(false);

    const installation = createInstallation(store, { workspaceId: null, versionId });
    setBinding(store, { scope: "platform", slot: "ai", installationId: installation.id });
    expect(isVersionBound(store, versionId)).toBe(true);
  });

  test("deleteVersion 在綁定中拒絕，解除綁定後刪除實體與資料列", () => {
    const paths = deps.config.paths;
    const versionId = insertVersion(store, { id: "cv_a", cubeId: "a", version: "1.0.0" });
    const cubeDir = join(paths.cubesDir, "a", "1.0.0");
    mkdirSync(cubeDir, { recursive: true });
    writeFileSync(join(cubeDir, "cube.json"), "{}");
    const zipPath = join(paths.packagesDir, "a@1.0.0.zip");
    writeFileSync(zipPath, "zip");

    const installation = createInstallation(store, { workspaceId: null, versionId });
    setBinding(store, { scope: "platform", slot: "ai", installationId: installation.id });

    try {
      deleteVersion(deps, versionId);
      throw new Error("should have thrown");
    } catch (error) {
      expect((error as { code?: string }).code).toBe("storage.version_in_use");
    }

    setBinding(store, { scope: "platform", slot: "ai", installationId: null, bindingMode: "inherit" });
    deleteVersion(deps, versionId);

    expect(store.get("SELECT id FROM sys_cube_versions WHERE id = ?", versionId)).toBeNull();
    expect(store.get("SELECT id FROM sys_cube_installations WHERE cube_version_id = ?", versionId)).toBeNull();
    expect(existsSync(cubeDir)).toBe(false);
    expect(existsSync(zipPath)).toBe(false);
  });

  test("cleanupUnusedVersions 刪除逾齡未綁定版本，保留近期版本", () => {
    const oldId = insertVersion(store, {
      id: "cv_old",
      cubeId: "old",
      version: "1.0.0",
      createdAt: Date.now() - 40 * DAY_MS,
    });
    const freshId = insertVersion(store, { id: "cv_fresh", cubeId: "fresh", version: "1.0.0" });

    const result = cleanupUnusedVersions(deps);
    expect(result.deleted).toEqual(["old@1.0.0"]);
    expect(store.get("SELECT id FROM sys_cube_versions WHERE id = ?", oldId)).toBeNull();
    expect(store.get("SELECT id FROM sys_cube_versions WHERE id = ?", freshId)).not.toBeNull();
  });

  test("cleanupUnusedVersions 不會刪除仍被綁定的逾齡版本", () => {
    const versionId = insertVersion(store, {
      id: "cv_old",
      cubeId: "old",
      version: "1.0.0",
      createdAt: Date.now() - 40 * DAY_MS,
    });
    const installation = createInstallation(store, { workspaceId: null, versionId });
    setBinding(store, { scope: "platform", slot: "ai", installationId: installation.id });

    const result = cleanupUnusedVersions(deps);
    expect(result.deleted).toEqual([]);
    expect(store.get("SELECT id FROM sys_cube_versions WHERE id = ?", versionId)).not.toBeNull();
  });
});
