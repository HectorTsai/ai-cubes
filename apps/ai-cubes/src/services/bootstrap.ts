import type { Store } from "@aicubes/kernel";
import { createInstallation, getPlatformBinding, listCubeVersions } from "@aicubes/kernel";
import { downloadMarketplaceEntry, loadMarketplace } from "./marketplace";
import type { CubeVersionRecord } from "@aicubes/shared";
import type { Deps } from "../config";

/** 平台七個核心插槽的固定順序；全部綁定完成才算正式就緒。 */
export const PLATFORM_SLOTS = [
  "marketplace",
  "ai",
  "agent",
  "policy",
  "db",
  "store",
  "auth",
] as const;
export type PlatformSlot = (typeof PLATFORM_SLOTS)[number];

export function findPublishedVersion(store: Store, cubeId: string): CubeVersionRecord | null {
  const versions = listCubeVersions(store, { status: "published" });
  return versions.find((version) => version.cubeId === cubeId) ?? null;
}

/** 為平台插槽建立（或更新）一個 workspace 為 null 的安裝實例。 */
export function ensurePlatformInstallation(
  deps: Deps,
  version: CubeVersionRecord,
  config: Record<string, unknown>,
): string {
  const existing = deps.store.get<{ id: string }>(
    "SELECT id FROM sys_cube_installations WHERE workspace_id IS NULL AND cube_version_id = ? ORDER BY created_at DESC LIMIT 1",
    version.id,
  );
  if (existing) {
    // 狀態交由綁定後的契約驗證決定，這裡只更新設定。
    deps.store.run(
      "UPDATE sys_cube_installations SET config_json = ? WHERE id = ?",
      JSON.stringify(config),
      existing.id,
    );
    return existing.id;
  }
  return createInstallation(deps.store, {
    workspaceId: null,
    versionId: version.id,
    config,
  }).id;
}

export interface SlotStatus {
  slot: PlatformSlot;
  bound: boolean;
  installationId: string | null;
}

export function slotStatuses(store: Store): SlotStatus[] {
  return PLATFORM_SLOTS.map((slot) => {
    const binding = getPlatformBinding(store, slot);
    return {
      slot,
      bound: Boolean(binding),
      installationId: binding?.installation_id ?? null,
    };
  });
}

/** auth 插槽是否已綁定：綁定前任何存取者都視為系統管理員（規劃書 §1.3）。 */
export function isAuthBound(store: Store): boolean {
  return Boolean(getPlatformBinding(store, "auth"));
}

/** 七個插槽都綁定完成，平台才算正式就緒（規劃書 §6）。 */
export function isPlatformReady(store: Store): boolean {
  return PLATFORM_SLOTS.every((slot) => Boolean(getPlatformBinding(store, slot)));
}

export interface ResourceBootstrapResult {
  downloaded: string[];
  updated: string[];
  failed: { ref: string; message: string }[];
}

/**
 * setup 完成後，從市集匯入官方 Assistant / Skill（規劃書 §7.3 / §8.1）。
 *
 * 七個核心 Cube 已隨安裝匯入資源庫，這裡只處理 `kind` 不是 `cube` 的資源，
 * 因此不會重複下載核心 Cube。市集來源在尚未綁定時會退回內建的官方市集。
 */
export async function bootstrapOfficialResources(deps: Deps): Promise<ResourceBootstrapResult> {
  const result: ResourceBootstrapResult = { downloaded: [], updated: [], failed: [] };
  const loaded = await loadMarketplace(deps);
  if (!loaded) return result;

  let entries;
  try {
    entries = await loaded.cube.listCubes();
  } catch (error) {
    result.failed.push({ ref: "marketplace.index", message: (error as Error).message });
    return result;
  }

  for (const entry of entries) {
    if ((entry.kind ?? "cube") === "cube") continue;
    try {
      const outcome = await downloadMarketplaceEntry(deps, loaded, entry);
      (outcome.created ? result.downloaded : result.updated).push(outcome.ref);
    } catch (error) {
      result.failed.push({
        ref: `${entry.id}@${entry.version}`,
        message: (error as Error).message,
      });
    }
  }
  return result;
}
