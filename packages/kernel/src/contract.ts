import { CORE_SLOTS, Errors, satisfiesVersion, verifyCapabilities } from "@aicubes/shared";
import type { Store } from "./db";
import {
  getInstallation,
  getPlatformBinding,
  getWorkspaceBinding,
  markInstallationVerified,
  resolveSlot,
} from "./cubes";
import type { InstallationView } from "./cubes";

/** 平台實作的 Cube API 版本；manifest.apiVersion 必須與此相容。 */
export const PLATFORM_API_VERSION = "1.0.0";

export interface ContractCheckResult {
  ok: boolean;
  reasons: string[];
}

/** cube type（`ai-cube`）對應的插槽名稱（`ai`）。 */
export function slotOfType(type: string): string {
  return type.replace(/-cube$/, "");
}

/** 平台 scope 中，其他已綁定插槽的 installation。 */
function platformProviders(store: Store, excludeSlot: string): InstallationView[] {
  const out: InstallationView[] = [];
  for (const slot of CORE_SLOTS) {
    if (slot === excludeSlot) continue;
    const binding = getPlatformBinding(store, slot);
    if (!binding || binding.binding_mode !== "bound" || !binding.installation_id) continue;
    const installation = getInstallation(store, binding.installation_id);
    if (installation) out.push(installation);
  }
  return out;
}

/** workspace 實際會用到的其他插槽（含向上繼承平台預設）。 */
function workspaceProviders(
  store: Store,
  workspaceId: string,
  excludeSlot: string,
): InstallationView[] {
  const out: InstallationView[] = [];
  for (const slot of CORE_SLOTS) {
    if (slot === excludeSlot) continue;
    const installation = resolveSlot(store, workspaceId, slot);
    if (installation) out.push(installation);
  }
  return out;
}

/**
 * 契約驗證：apiVersion 需與平台相容，且 requires 的能力都要由
 * 其他已綁定插槽的 provides 滿足。
 */
export function verifyContract(
  installation: InstallationView,
  providers: InstallationView[],
): ContractCheckResult {
  const reasons: string[] = [];
  const manifest = installation.version.manifest;

  if (!satisfiesVersion(manifest.apiVersion, PLATFORM_API_VERSION)) {
    reasons.push(`apiVersion ${manifest.apiVersion} 與平台 ${PLATFORM_API_VERSION} 不相容`);
  }

  const provided = providers.flatMap((provider) => provider.version.manifest.provides);
  const { missing, incompatible } = verifyCapabilities(provided, manifest.requires);
  for (const capability of missing) reasons.push(`缺少能力：${capability}`);
  reasons.push(...incompatible);

  return { ok: reasons.length === 0, reasons };
}

/**
 * 綁定前預檢：以「候選 installation」驗證契約，**不寫入 DB**。
 * 綁定流程必須先通過此檢查才可改動既有綁定（規劃書 §1.2 / §4.3）。
 */
export function verifyAgainstScope(
  store: Store,
  installation: InstallationView,
  workspaceId: string | null,
): ContractCheckResult {
  const excludeSlot = slotOfType(installation.version.type);
  const providers = workspaceId
    ? workspaceProviders(store, workspaceId, excludeSlot)
    : platformProviders(store, excludeSlot);
  return verifyContract(installation, providers);
}

function checkInstallation(store: Store, installation: InstallationView): ContractCheckResult {
  const result = verifyAgainstScope(store, installation, installation.workspaceId);
  if (result.ok) markInstallationVerified(store, installation.id);
  return result;
}

/**
 * 綁定即驗證：通過則轉為 active，失敗僅回報原因，installation 維持 unverified。
 */
export function verifyBoundInstallation(
  store: Store,
  installationId: string,
): ContractCheckResult {
  const installation = getInstallation(store, installationId);
  if (!installation) throw Errors.notFound("安裝實例不存在");
  return checkInstallation(store, installation);
}

/**
 * 重新驗證 scope 內所有「已綁定」的插槽。
 * 新綁定的 provider 可能讓先前因缺能力而 unverified 的 Cube 通過。
 */
export function verifyBoundScope(store: Store, workspaceId: string | null): ContractCheckResult[] {
  const results: ContractCheckResult[] = [];
  for (const slot of CORE_SLOTS) {
    const binding = workspaceId
      ? getWorkspaceBinding(store, workspaceId, slot)
      : getPlatformBinding(store, slot);
    if (!binding || binding.binding_mode !== "bound" || !binding.installation_id) continue;
    const installation = getInstallation(store, binding.installation_id);
    if (!installation) continue;
    results.push(checkInstallation(store, installation));
  }
  return results;
}
