import { existsSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { cubeDirFor, zipPathFor } from "@aicubes/cube-loader";
import { getCubeVersion, listCubeVersions } from "@aicubes/kernel";
import type { PlatformStore } from "@aicubes/kernel";
import { Errors, OFFICIAL_MARKETPLACE_CUBE_ID, compareVersions } from "@aicubes/shared";
import type { CubeVersionRecord } from "@aicubes/shared";
import type { Deps } from "../config";

/** 預設總容量上限：5 GB。可用 AICUBES_STORAGE_QUOTA_BYTES 覆寫。 */
const DEFAULT_QUOTA_BYTES = 5 * 1024 * 1024 * 1024;
/** 未被綁定且安裝超過 30 天的版本，才納入自動清理。 */
const RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

export function quotaBytes(): number {
  const raw = Number(process.env.AICUBES_STORAGE_QUOTA_BYTES);
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_QUOTA_BYTES;
}

/** 目前佔用量：cube_versions 中所有已安裝版本的 zip 大小總和。 */
export async function usedBytes(store: PlatformStore): Promise<number> {
  const row = await store.get<{ n: number }>(
    "SELECT COALESCE(SUM(size_bytes), 0) AS n FROM cube_versions",
  );
  return Number(row?.n ?? 0);
}

/** 下載 / 匯入前檢查：加上本次位元組後是否超過總容量上限。 */
export async function assertQuota(store: PlatformStore, incomingBytes: number): Promise<void> {
  const limit = quotaBytes();
  if ((await usedBytes(store)) + incomingBytes > limit) {
    throw Errors.storageQuotaExceeded(
      `Cube 儲存空間已滿（上限 ${Math.round(limit / 1024 / 1024)} MB），請先清理未使用的版本`,
    );
  }
}

/**
 * 官方市集（`official.marketplace.local`）至少要留一個 `published` 版本。
 *
 * 它是**出向**的端點：把「我的貨架」端給下線的那顆 Cube。本機的貨源已經不是它
 * （v0.9 起直接讀貨架，`loadShelfMarketplace()`），所以理由跟著換：連最後一版都
 * 刪掉／下架時，**下線就抓不到貨**，而 `marketplace` 插槽的綁定也還在指一個不存在
 * 的版本 —— 要恢復得重新安裝或手動塞回檔案。
 *
 * 清舊版仍然是正常維運，所以只擋「最後一個」。
 */
export async function assertMarketplaceCoverage(
  store: PlatformStore,
  version: CubeVersionRecord,
  action: "delete" | "unpublish",
): Promise<void> {
  if (version.cubeId !== OFFICIAL_MARKETPLACE_CUBE_ID) return;
  if (version.status !== "published") return;
  const others = (await listCubeVersions(store)).filter(
    (candidate) =>
      candidate.cubeId === version.cubeId &&
      candidate.status === "published" &&
      candidate.id !== version.id,
  );
  if (others.length > 0) return;
  throw Errors.marketplaceProtected(
    action === "delete"
      ? "這是官方市集最後一個已發佈的版本；刪掉之後下線就抓不到你的貨架了"
      : "這是官方市集最後一個已發佈的版本；下架之後下線就抓不到你的貨架了",
  );
}

/** 該版本是否被任何 platform / workspace 綁定使用中。 */
export async function isVersionBound(store: PlatformStore, versionId: string): Promise<boolean> {
  const row = await store.get<{ n: number }>(
    `SELECT 1 AS n FROM bindings b
       JOIN cube_installations i ON i.id = b.installation_id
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
 * 刪除前（含交易內）重查 bindings，確認當下無任何綁定才執行。
 */
export async function deleteVersion(deps: Deps, versionId: string): Promise<void> {
  const version = await getCubeVersion(deps.store, versionId);
  if (!version) throw Errors.notFound("Cube 版本不存在");
  const ref = `${version.cubeId}@${version.version}`;
  if (await isVersionBound(deps.store, version.id)) throw Errors.storageVersionInUse(ref);
  await assertMarketplaceCoverage(deps.store, version, "delete");

  await deps.store.transaction(async (tx) => {
    // 競態防護：交易內再查一次綁定狀態。
    if (await isVersionBound(tx, version.id)) throw Errors.storageVersionInUse(ref);
    await tx.run(
      `DELETE FROM secrets WHERE owner_type = 'installation'
        AND owner_id IN (SELECT id FROM cube_installations WHERE cube_version_id = ?)`,
      version.id,
    );
    await tx.run("DELETE FROM cube_installations WHERE cube_version_id = ?", version.id);
    await tx.run("DELETE FROM cube_versions WHERE id = ?", version.id);
  });

  removeVersionFiles(deps, version.cubeId, version.version);
}

export interface CleanupResult {
  deleted: string[];
  kept: number;
  freedBytes: number;
}

/**
 * 「舊版」的定義：同一個 `cubeId` 存在**更新且已發佈**的版本。
 *
 * 只有「不是最新版」的版本才算舊版。少這個條件就會出現「某個 Cube 只有一個
 * 版本、恰好很久沒人綁定，被清理掉之後這個 Cube 從資源庫消失」——那已經不是
 * 清舊版，是把唯一的版本也清了。版本號壞掉（不是 semver）時不算「有更新」。
 */
function hasNewerPublished(
  versions: readonly CubeVersionRecord[],
  version: CubeVersionRecord,
): boolean {
  return versions.some(
    (other) =>
      other.id !== version.id &&
      other.cubeId === version.cubeId &&
      other.status === "published" &&
      (compareVersions(other.version, version.version) ?? 0) > 0,
  );
}

/**
 * 批次清理的候選：逾齡（安裝超過 `retentionMs`）＋ 是舊版 ＋ 未被綁定，
 * 三個條件都要成立。`cleanupUnusedVersions()` 與畫面計數共用這一份判斷，
 * 避免兩邊的「該不該刪」漂移。
 */
async function cleanupCandidateVersions(
  deps: Deps,
  versions: readonly CubeVersionRecord[],
  retentionMs: number,
): Promise<CubeVersionRecord[]> {
  const cutoff = Date.now() - retentionMs;
  const candidates: CubeVersionRecord[] = [];
  for (const version of versions) {
    if (version.createdAt >= cutoff) continue;
    if (!hasNewerPublished(versions, version)) continue;
    if (await isVersionBound(deps.store, version.id)) continue;
    candidates.push(version);
  }
  return candidates;
}

/** 給畫面算「現在按清理會刪掉幾個」用。 */
export async function cleanupCandidates(
  deps: Deps,
  retentionMs = RETENTION_MS,
): Promise<CubeVersionRecord[]> {
  return cleanupCandidateVersions(deps, await listCubeVersions(deps.store), retentionMs);
}

/** 清除「未被綁定」「是舊版」且「安裝超過 retentionMs」的版本。 */
export async function cleanupUnusedVersions(
  deps: Deps,
  retentionMs = RETENTION_MS,
): Promise<CleanupResult> {
  const versions = await listCubeVersions(deps.store);
  const result: CleanupResult = { deleted: [], kept: 0, freedBytes: 0 };
  for (const version of await cleanupCandidateVersions(deps, versions, retentionMs)) {
    try {
      await deleteVersion(deps, version.id);
      result.deleted.push(`${version.cubeId}@${version.version}`);
      result.freedBytes += version.sizeBytes;
    } catch {
      // 單筆失敗（競態被綁定、檔案權限）就跳過，整批照樣往下跑。
    }
  }
  result.kept = versions.length - result.deleted.length;
  return result;
}

/** 「安全刪除」的結果：只回報真的刪掉的與被跳過的。 */
export interface SafeDeleteResult {
  deleted: string[];
  /** 有資格被刪、但按下確認後發現已經被綁定（競態）或檔案刪不掉而保留的。 */
  skipped: string[];
  freedBytes: number;
}

/**
 * 「安全刪除」的候選：**沒有任何綁定**，而且**同一個 Cube 已經有更新的已發佈版本**。
 *
 * 為什麼要多這兩個條件：
 *
 * - 「未綁定」是硬條件 —— 綁定中的版本一刪，插槽就開天窗。`deleteVersion()`
 *   在交易內會再檢查一次，這裡是先讓管理員知道「現在按下去會刪掉什麼」。
 * - 「更新的版本必須是 `published`」才算數：如果最新版正被安全下架
 *   （`security_hold`），把手上唯一能用的舊版刪掉，就會出現「這個 Cube 沒有
 *   任何可綁定的版本」。比對只走 semver，同版號但不同建置不算更新。
 *
 * 這個判斷**不看年齡** —— 跟 `cleanupUnusedVersions()` 的 30 天保留期不同，
 * 這是管理員按下去才生效的明確動作。
 */
export async function safeDeleteCandidates(deps: Deps): Promise<CubeVersionRecord[]> {
  const versions = await listCubeVersions(deps.store);
  const candidates: CubeVersionRecord[] = [];
  for (const version of versions) {
    if (!hasNewerPublished(versions, version)) continue;
    if (await isVersionBound(deps.store, version.id)) continue;
    candidates.push(version);
  }
  return candidates;
}

/**
 * 一次刪掉所有「舊版且未被綁定」的版本。
 *
 * 逐筆沿用 `deleteVersion()`（含交易內重查綁定、installation／secrets／實體
 * 檔案一併清掉）；單筆失敗（競態被綁定、檔案權限）只跳過，不中斷整批。
 */
export async function deleteUnusedOldVersions(deps: Deps): Promise<SafeDeleteResult> {
  const result: SafeDeleteResult = { deleted: [], skipped: [], freedBytes: 0 };
  for (const version of await safeDeleteCandidates(deps)) {
    const ref = `${version.cubeId}@${version.version}`;
    try {
      await deleteVersion(deps, version.id);
      result.deleted.push(ref);
      result.freedBytes += version.sizeBytes;
    } catch {
      result.skipped.push(ref);
    }
  }
  return result;
}
