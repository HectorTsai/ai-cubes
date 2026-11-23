import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createInstallation, ensureDirs, openStore, resolvePaths, setBinding } from "@aicubes/kernel";
import type { PlatformStore } from "@aicubes/kernel";
import type { AppConfig, Deps } from "../config";
import {
  assertQuota,
  cleanupCandidates,
  cleanupUnusedVersions,
  deleteUnusedOldVersions,
  deleteVersion,
  isVersionBound,
  quotaBytes,
  safeDeleteCandidates,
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

async function insertVersion(store: PlatformStore, input: VersionInput): Promise<string> {
  const now = Date.now();
  await store.run(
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
  let store: PlatformStore;
  let deps: Deps;
  const originalQuota = process.env.AICUBES_STORAGE_QUOTA_BYTES;

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), "aicubes-storage-"));
    const paths = resolvePaths(root);
    ensureDirs(paths);
    store = await openStore(paths.systemDb);
    deps = { store, config: { paths } as unknown as AppConfig };
  });

  afterEach(async () => {
    await store.close();
    rmSync(root, { recursive: true, force: true });
    if (originalQuota === undefined) delete process.env.AICUBES_STORAGE_QUOTA_BYTES;
    else process.env.AICUBES_STORAGE_QUOTA_BYTES = originalQuota;
  });

  test("官方市集最後一個 published 版本不能刪；平台不能沒有市集來源", async () => {
    await insertVersion(store, {
      id: "cv_market_130",
      cubeId: "official.marketplace.local",
      version: "1.3.0",
      type: "marketplace-cube",
    });
    let thrown: { code?: string } | null = null;
    try {
      await deleteVersion(deps, "cv_market_130");
    } catch (error) {
      thrown = error as { code?: string };
    }
    expect(thrown?.code).toBe("marketplace.protected");
    expect(
      await store.get("SELECT 1 AS n FROM sys_cube_versions WHERE id = ?", "cv_market_130"),
    ).toBeTruthy();
  });

  test("官方市集還有另一版時，舊版照常可以刪（清舊版是正常維運）", async () => {
    await insertVersion(store, {
      id: "cv_market_130",
      cubeId: "official.marketplace.local",
      version: "1.3.0",
      type: "marketplace-cube",
      createdAt: Date.now() - DAY_MS,
    });
    await insertVersion(store, {
      id: "cv_market_140",
      cubeId: "official.marketplace.local",
      version: "1.4.0",
      type: "marketplace-cube",
    });
    await deleteVersion(deps, "cv_market_130");
    expect(
      await store.get("SELECT 1 AS n FROM sys_cube_versions WHERE id = ?", "cv_market_130"),
    ).toBeFalsy();
  });

  test("usedBytes 加總所有版本大小", async () => {
    await insertVersion(store, { id: "cv_a", cubeId: "a", version: "1.0.0", sizeBytes: 1000 });
    await insertVersion(store, { id: "cv_b", cubeId: "b", version: "1.0.0", sizeBytes: 2500 });
    expect(await usedBytes(store)).toBe(3500);
  });

  test("assertQuota 在超過上限時丟出 storage.quota_exceeded", async () => {
    process.env.AICUBES_STORAGE_QUOTA_BYTES = "1000";
    expect(quotaBytes()).toBe(1000);
    await insertVersion(store, { id: "cv_a", cubeId: "a", version: "1.0.0", sizeBytes: 900 });

    await assertQuota(store, 50);
    try {
      await assertQuota(store, 200);
      throw new Error("should have thrown");
    } catch (error) {
      expect((error as { code?: string }).code).toBe("storage.quota_exceeded");
    }
  });

  test("isVersionBound 反映是否被任何綁定引用", async () => {
    const versionId = await insertVersion(store, { id: "cv_a", cubeId: "a", version: "1.0.0" });
    expect(await isVersionBound(store, versionId)).toBe(false);

    const installation = await createInstallation(store, { workspaceId: null, versionId });
    await setBinding(store, { scope: "platform", slot: "ai", installationId: installation.id });
    expect(await isVersionBound(store, versionId)).toBe(true);
  });

  test("deleteVersion 在綁定中拒絕，解除綁定後刪除實體與資料列", async () => {
    const paths = deps.config.paths;
    const versionId = await insertVersion(store, { id: "cv_a", cubeId: "a", version: "1.0.0" });
    const cubeDir = join(paths.cubesDir, "a", "1.0.0");
    mkdirSync(cubeDir, { recursive: true });
    writeFileSync(join(cubeDir, "cube.json"), "{}");
    const zipPath = join(paths.packagesDir, "a@1.0.0.zip");
    writeFileSync(zipPath, "zip");

    const installation = await createInstallation(store, { workspaceId: null, versionId });
    await setBinding(store, { scope: "platform", slot: "ai", installationId: installation.id });

    try {
      await deleteVersion(deps, versionId);
      throw new Error("should have thrown");
    } catch (error) {
      expect((error as { code?: string }).code).toBe("storage.version_in_use");
    }

    await setBinding(store, {
      scope: "platform",
      slot: "ai",
      installationId: null,
      bindingMode: "inherit",
    });
    await deleteVersion(deps, versionId);

    expect(await store.get("SELECT id FROM sys_cube_versions WHERE id = ?", versionId)).toBeNull();
    expect(
      await store.get("SELECT id FROM sys_cube_installations WHERE cube_version_id = ?", versionId),
    ).toBeNull();
    expect(existsSync(cubeDir)).toBe(false);
    expect(existsSync(zipPath)).toBe(false);
  });

  test("cleanupUnusedVersions 刪除逾齡的舊版，保留近期版本", async () => {
    const oldId = await insertVersion(store, {
      id: "cv_old",
      cubeId: "old",
      version: "1.0.0",
      createdAt: Date.now() - 40 * DAY_MS,
    });
    // 舊版之所以是「舊版」，要有更新且已發佈的版本在。
    await insertVersion(store, { id: "cv_old_110", cubeId: "old", version: "1.1.0" });
    const freshId = await insertVersion(store, {
      id: "cv_fresh",
      cubeId: "fresh",
      version: "1.0.0",
    });

    const result = await cleanupUnusedVersions(deps);
    expect(result.deleted).toEqual(["old@1.0.0"]);
    expect(await store.get("SELECT id FROM sys_cube_versions WHERE id = ?", oldId)).toBeNull();
    expect(await store.get("SELECT id FROM sys_cube_versions WHERE id = ?", freshId)).not.toBeNull();
  });

  test("cleanupUnusedVersions 不會刪除仍被綁定的逾齡版本", async () => {
    const versionId = await insertVersion(store, {
      id: "cv_old",
      cubeId: "old",
      version: "1.0.0",
      createdAt: Date.now() - 40 * DAY_MS,
    });
    await insertVersion(store, { id: "cv_old_110", cubeId: "old", version: "1.1.0" });
    const installation = await createInstallation(store, { workspaceId: null, versionId });
    await setBinding(store, { scope: "platform", slot: "ai", installationId: installation.id });

    const result = await cleanupUnusedVersions(deps);
    expect(result.deleted).toEqual([]);
    expect(await store.get("SELECT id FROM sys_cube_versions WHERE id = ?", versionId)).not.toBeNull();
  });

  test("cleanupUnusedVersions 不刪「唯一版本」——沒有更新版就不算舊版", async () => {
    // 逾齡、未綁定，但這是這個 Cube 唯一的版本：刪了就再也綁不到，必須留著。
    const onlyId = await insertVersion(store, {
      id: "cv_only",
      cubeId: "only",
      version: "1.0.0",
      createdAt: Date.now() - 400 * DAY_MS,
    });
    // 對照組：同樣逾齡未綁定，但已經有更新版 → 該刪。
    const reallyOldId = await insertVersion(store, {
      id: "cv_really_old",
      cubeId: "multi",
      version: "1.0.0",
      createdAt: Date.now() - 40 * DAY_MS,
    });
    await insertVersion(store, { id: "cv_multi_110", cubeId: "multi", version: "1.1.0" });

    expect((await cleanupCandidates(deps)).map((version) => version.id)).toEqual(["cv_really_old"]);

    const result = await cleanupUnusedVersions(deps);
    expect(result.deleted).toEqual(["multi@1.0.0"]);
    expect(result.kept).toBe(2);
    expect(await store.get("SELECT id FROM sys_cube_versions WHERE id = ?", onlyId)).not.toBeNull();
    expect(await store.get("SELECT id FROM sys_cube_versions WHERE id = ?", reallyOldId)).toBeNull();
  });
});

describe("安全刪除舊版", () => {
  let root: string;
  let store: PlatformStore;
  let deps: Deps;

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), "aicubes-safe-delete-"));
    const paths = resolvePaths(root);
    ensureDirs(paths);
    store = await openStore(paths.systemDb);
    deps = { store, config: { paths } as unknown as AppConfig };
  });

  afterEach(async () => {
    await store.close();
    rmSync(root, { recursive: true, force: true });
  });

  test("只挑「未綁定」且「同一個 Cube 有更新的已發佈版本」的舊版", async () => {
    await insertVersion(store, { id: "cv_ai_100", cubeId: "ai", version: "1.0.0" });
    await insertVersion(store, { id: "cv_ai_110", cubeId: "ai", version: "1.1.0" });
    // 新版本被安全下架 → 舊版不能刪，否則這個 Cube 會一個可綁定的版本都不剩。
    await insertVersion(store, { id: "cv_other_100", cubeId: "other", version: "1.0.0" });
    await insertVersion(store, { id: "cv_other_200", cubeId: "other", version: "2.0.0" });
    await store.run("UPDATE sys_cube_versions SET status = 'security_hold' WHERE id = ?", "cv_other_200");

    const candidates = await safeDeleteCandidates(deps);
    expect(candidates.map((version) => version.id)).toEqual(["cv_ai_100"]);
  });

  test("綁定中的舊版不會被選中，解除綁定後才會", async () => {
    await insertVersion(store, { id: "cv_ai_100", cubeId: "ai", version: "1.0.0" });
    await insertVersion(store, { id: "cv_ai_110", cubeId: "ai", version: "1.1.0" });
    const installation = await createInstallation(store, {
      workspaceId: null,
      versionId: "cv_ai_100",
    });
    await setBinding(store, { scope: "platform", slot: "ai", installationId: installation.id });

    expect(await safeDeleteCandidates(deps)).toEqual([]);
    expect(await deleteUnusedOldVersions(deps)).toEqual({ deleted: [], skipped: [], freedBytes: 0 });

    await setBinding(store, {
      scope: "platform",
      slot: "ai",
      installationId: null,
      bindingMode: "inherit",
    });
    const result = await deleteUnusedOldVersions(deps);
    expect(result.deleted).toEqual(["ai@1.0.0"]);
    expect(result.freedBytes).toBe(1024);
    expect(await store.get("SELECT id FROM sys_cube_versions WHERE id = ?", "cv_ai_100")).toBeNull();
    expect(await store.get("SELECT id FROM sys_cube_versions WHERE id = ?", "cv_ai_110")).not.toBeNull();
  });

  test("每個 Cube 的最新版本一定留著（即使沒有綁定）", async () => {
    await insertVersion(store, { id: "cv_b_100", cubeId: "b", version: "1.0.0" });
    await insertVersion(store, { id: "cv_b_101", cubeId: "b", version: "1.0.1" });
    await insertVersion(store, { id: "cv_b_110", cubeId: "b", version: "1.1.0" });

    const result = await deleteUnusedOldVersions(deps);
    expect(result.deleted.toSorted()).toEqual(["b@1.0.0", "b@1.0.1"]);
    expect(await store.get("SELECT id FROM sys_cube_versions WHERE id = ?", "cv_b_110")).not.toBeNull();
  });

  test("版本號壞掉時不當成「有新版」，寧可不刪", async () => {
    await insertVersion(store, { id: "cv_x_100", cubeId: "x", version: "1.0.0" });
    await insertVersion(store, { id: "cv_x_bad", cubeId: "x", version: "not-a-version" });
    expect(await safeDeleteCandidates(deps)).toEqual([]);
  });
});

