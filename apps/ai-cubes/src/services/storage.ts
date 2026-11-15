import { existsSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { cubeDirFor, zipPathFor } from "@aicubes/cube-loader";
import { getCubeVersion, listCubeVersions } from "@aicubes/kernel";
import type { Store } from "@aicubes/kernel";
import { Errors } from "@aicubes/shared";
import type { Deps } from "../config";

/** 預設總容量上限：5 GB。可用 AICUBES_STORAGE_QUOTA_BYTES 覆寫。 */
const DEFAULT_QUOTA_BYTES = 5 * 1024 * 1024 * 1024;
/** 未被綁定且安裝超過 30 天的版本，才納入自動清理。 */
const RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

export function quotaBytes(): number {
  const raw = Number(process.env.AICUBES_STORAGE_QUOTA_BYTES);
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_QUOTA_BYTES;
}

/** 目前佔用量：sys_cube_versions 中所有已安裝版本的 zip 大小總和。 */
export function usedBytes(store: Store): number {
  return Number(
    store.get<{ n: number }>(
      "SELECT COALESCE(SUM(size_bytes), 0) AS n FROM sys_cube_versions",
    )?.n ?? 0,
  );
}

/** 下載 / 匯入前檢查：加上本次位元組後是否超過總容量上限。 */
export function assertQuota(store: Store, incomingBytes: number): void {
  const limit = quotaBytes();
  if (usedBytes(store) + incomingBytes > limit) {
    throw Errors.storageQuotaExceeded(
      `Cube 儲存空間已滿（上限 ${Math.round(limit / 1024 / 1024)} MB），請先清理未使用的版本`,
    );
  }
}

/** 該版本是否被任何 platform / workspace 綁定使用中。 */
export function isVersionBound(store: Store, versionId: string): boolean {
  const row = store.get<{ n: number }>(
    `SELECT 1 AS n FROM sys_bindings b
       JOIN sys_cube_installations i ON i.id = b.installation_id
      WHERE i.cube_version_id = ? LIMIT 1`,
    versionId,
  );
  return Boolean(row);
}

function removeVersionFiles(deps: Deps, cubeId: string, version: string): void {
  const dir = cubeDirFor(deps.config.paths, cubeId, version);
  if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  const parent = join(deps.config.paths.cubesDir, cubeId);
  try {
    if (existsSync(parent) && readdirSync(parent).length === 0) {
      rmSync(parent, { recursive: true, force: true });
    }
  } catch {
    // 目錄被他用中，保留即可
  }
  const zip = zipPathFor(deps.config.paths, cubeId, version);
  if (existsSync(zip)) rmSync(zip, { force: true });
}

/**
 * 刪除單一版本：含其所有 installation、secrets 與實體檔案。
 * 刪除前（含交易內）重查 sys_bindings，確認當下無任何綁定才執行。
 */
export function deleteVersion(deps: Deps, versionId: string): void {
  const version = getCubeVersion(deps.store, versionId);
  if (!version) throw Errors.notFound("Cube 版本不存在");
  const ref = `${version.cubeId}@${version.version}`;
  if (isVersionBound(deps.store, version.id)) throw Errors.storageVersionInUse(ref);

  deps.store.transaction(() => {
    // 競態防護：交易內再查一次綁定狀態。
    if (isVersionBound(deps.store, version.id)) throw Errors.storageVersionInUse(ref);
    deps.store.run(
      `DELETE FROM sys_secrets WHERE owner_type = 'installation'
        AND owner_id IN (SELECT id FROM sys_cube_installations WHERE cube_version_id = ?)`,
      version.id,
    );
    deps.store.run("DELETE FROM sys_cube_installations WHERE cube_version_id = ?", version.id);
    deps.store.run("DELETE FROM sys_cube_versions WHERE id = ?", version.id);
  });

  removeVersionFiles(deps, version.cubeId, version.version);
}

export interface CleanupResult {
  deleted: string[];
  kept: number;
  freedBytes: number;
}

/** 清除「未被綁定」且「安裝超過 retentionMs」的版本。 */
export function cleanupUnusedVersions(deps: Deps, retentionMs = RETENTION_MS): CleanupResult {
  const cutoff = Date.now() - retentionMs;
  const result: CleanupResult = { deleted: [], kept: 0, freedBytes: 0 };
  for (const version of listCubeVersions(deps.store)) {
    if (version.createdAt >= cutoff || isVersionBound(deps.store, version.id)) {
      result.kept += 1;
      continue;
    }
    try {
      deleteVersion(deps, version.id);
      result.deleted.push(`${version.cubeId}@${version.version}`);
      result.freedBytes += version.sizeBytes;
    } catch {
      result.kept += 1;
    }
  }
  return result;
}

/** 每日凌晨執行一次自動清理。 */
export function scheduleDailyCleanup(deps: Deps): void {
  const run = (): void => {
    try {
      const result = cleanupUnusedVersions(deps);
      if (result.deleted.length > 0) {
        console.log(
          `[cleanup] 刪除 ${result.deleted.length} 個未使用版本，釋放 ${result.freedBytes} bytes`,
        );
      }
    } catch (error) {
      console.error("[cleanup] 自動清理失敗", error);
    }
  };

  const scheduleNext = (): void => {
    const now = new Date();
    const next = new Date(now);
    next.setHours(24, 0, 0, 0);
    const timer = setTimeout(() => {
      run();
      scheduleNext();
    }, next.getTime() - now.getTime());
    timer.unref?.();
  };

  scheduleNext();
}
