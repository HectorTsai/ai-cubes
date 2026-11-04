import type { Store } from "@cubeforge/kernel";
import { createInstallation, getPlatformBinding, listCubeVersions } from "@cubeforge/kernel";
import type { CubeVersionRecord } from "@cubeforge/shared";
import type { Deps } from "../config";

/** 平台五個插槽的固定順序；全部綁定完成才算正式就緒。 */
export const PLATFORM_SLOTS = ["ai", "agent", "db", "auth", "policy"] as const;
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
    deps.store.run(
      "UPDATE sys_cube_installations SET config_json = ?, status = 'active' WHERE id = ?",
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
  locked: boolean;
}

export function slotStatuses(store: Store): SlotStatus[] {
  return PLATFORM_SLOTS.map((slot) => {
    const binding = getPlatformBinding(store, slot);
    return {
      slot,
      bound: Boolean(binding),
      installationId: binding?.installation_id ?? null,
      locked: Boolean(binding?.locked),
    };
  });
}

/** auth 插槽是否已綁定：綁定前任何存取者都視為系統管理員（規劃書 §10.2）。 */
export function isAuthBound(store: Store): boolean {
  return Boolean(getPlatformBinding(store, "auth"));
}

/** 五個插槽都綁定完成，平台才算正式就緒（規劃書 §10.3）。 */
export function isPlatformReady(store: Store): boolean {
  return PLATFORM_SLOTS.every((slot) => Boolean(getPlatformBinding(store, slot)));
}
