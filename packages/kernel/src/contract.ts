import { Errors, satisfiesVersion, verifyCapabilities } from "@aicubes/shared";
import type { CubeManifest } from "@aicubes/shared";
import type { PlatformStore } from "./platform-store";
import {
  getInstallation,
  getPlatformBinding,
  markInstallationVerified,
  resolveSlot,
} from "./cubes";
import type { InstallationView } from "./cubes";
import { getSlot, getSlotByCubeType } from "./slots";
import type { InstalledSlot } from "./slots";

/** 平台實作的 Cube API 版本；manifest.apiVersion 必須與此相容。 */
export const PLATFORM_API_VERSION = "1.0.0";

export interface ContractCheckResult {
  ok: boolean;
  reasons: string[];
}

/** cube type（`ai-cube`）對應的插槽名稱（`ai`）。只在查不到插槽定義時當後備。 */
export function slotOfType(type: string): string {
  return type.replace(/-cube$/, "");
}

/**
 * 平台 scope 中，其他已綁定插槽的 installation。
 *
 * 列舉的是**綁定**（`sys_bindings`），不是插槽定義（`sys_slots`）：能力有沒有
 * 被滿足，看的是「現在真的綁了哪幾顆」，插槽定義只是「該要求什麼 API」。
 * 插槽定義被移除時，綁定列還在，能力也還在 —— 這一點不能漏算。
 */
async function platformProviders(
  store: PlatformStore,
  excludeSlot: string,
): Promise<InstallationView[]> {
  const rows = await store.all<{ installation_id: string }>(
    `SELECT installation_id FROM sys_bindings
      WHERE scope_key = 'platform' AND binding_mode = 'bound'
        AND installation_id IS NOT NULL AND slot <> ?`,
    excludeSlot,
  );
  const out: InstallationView[] = [];
  for (const row of rows) {
    const installation = await getInstallation(store, row.installation_id);
    if (installation) out.push(installation);
  }
  return out;
}

/**
 * workspace 實際會用到的其他插槽（含向上繼承平台預設）。
 *
 * 一樣以綁定列為起點：工作區自己綁的 + 平台開放繼承的。逐個用 `resolveSlot()`
 * 解析（它會擋掉 `binding_mode = none` 與不可繼承的插槽），所以這裡看到的集合
 * 跟執行期真正拿到的一致。
 */
async function workspaceProviders(
  store: PlatformStore,
  workspaceId: string,
  excludeSlot: string,
): Promise<InstallationView[]> {
  const rows = await store.all<{ slot: string }>(
    `SELECT slot FROM sys_bindings
      WHERE binding_mode = 'bound'
        AND (scope_key = ? OR (scope_key = 'platform' AND allow_inherit = 1))`,
    `workspace:${workspaceId}`,
  );
  const out: InstallationView[] = [];
  for (const slot of new Set(rows.map((row) => row.slot))) {
    if (slot === excludeSlot) continue;
    const installation = await resolveSlot(store, workspaceId, slot);
    if (installation) out.push(installation);
  }
  return out;
}

/**
 * 插槽的 API 契約：這顆 Cube 的 `provides` 是否滿足它所屬插槽要求的 API。
 *
 * 插槽是「型別 ＋ API」兩件事。綁定路由已經先比對型別（`version.type` 必須等於
 * 插槽的 `cubeType`），這裡補的是另一個洞：**型別對、但沒有插槽要的 API**。
 * 例如一顆 `audit-cube` 只會 `describe()`、沒有 `append()`／`query()`，型別檢查
 * 一樣會過，但它寫不了稽核 —— 這種版本不該綁得上 `audit` 插槽。
 *
 * 要求清單來自**插槽定義**（`sys_slots.capabilities`，由市集安裝）。沒有插槽
 * 定義（`slot === null`）時只驗型別、回傳 ok —— 判斷「這個插槽根本不存在」
 * 是呼叫端的事（綁定路由會直接 404）。
 *
 * `optionalCapabilities` 不參與判斷：那是「有就用」，加了不會讓既有 Cube 失效。
 */
export interface SlotCapabilityCheck extends ContractCheckResult {
  /** 缺少的能力名稱（`["audit.entry"]`）：畫面要短版，不是一整句原因。 */
  missing: string[];
}

export function verifySlotCapability(
  manifest: Pick<CubeManifest, "type" | "provides">,
  slot: InstalledSlot | null,
): SlotCapabilityCheck {
  if (!slot) return { ok: true, reasons: [], missing: [] };
  const need = slot.definition;
  const provided = Array.isArray(manifest.provides) ? manifest.provides : [];
  const { missing, incompatible } = verifyCapabilities(provided, need.capabilities ?? []);
  const reasons = [
    ...missing.map(
      (capability) =>
        `${need.key} 插槽要求 ${capability}，但這顆 Cube 的 provides 沒有它`,
    ),
    ...incompatible.map((line) => `${need.key} 插槽的 API 版本不相容：${line}`),
  ];
  return { ok: reasons.length === 0, reasons, missing };
}

/**
 * 契約驗證：apiVersion 需與平台相容、requires 的能力都要由其他已綁定插槽的
 * provides 滿足，而且這顆 Cube 要提供**自己所屬插槽**要求的 API
 * （`verifySlotCapability`）。
 */
export function verifyContract(
  installation: InstallationView,
  providers: InstallationView[],
  slot: InstalledSlot | null,
): ContractCheckResult {
  const reasons: string[] = [];
  const manifest = installation.version.manifest;

  if (!satisfiesVersion(manifest.apiVersion, PLATFORM_API_VERSION)) {
    reasons.push(`apiVersion ${manifest.apiVersion} 與平台 ${PLATFORM_API_VERSION} 不相容`);
  }

  reasons.push(...verifySlotCapability(manifest, slot).reasons);

  const provided = providers.flatMap((provider) => provider.version.manifest.provides);
  const { missing, incompatible } = verifyCapabilities(provided, manifest.requires);
  for (const capability of missing) reasons.push(`缺少能力：${capability}`);
  reasons.push(...incompatible);

  return { ok: reasons.length === 0, reasons };
}

/**
 * 綁定前預檢：以「候選 installation」驗證契約，**不寫入 DB**。
 * 綁定流程必須先通過此檢查才可改動既有綁定（規劃書 §1.2 / §4.3）。
 *
 * 除了能力（`requires`）之外，也會檢查 manifest 宣告的 `requiresSlots`：
 * 那些插槽在這個範圍（平台／工作區）解析不到綁定時，回傳的 reasons 會指出
 * 是哪一個插槽 —— 使用者要看到「請先綁定資料庫插槽」，不是能力代號。
 */
export async function verifyAgainstScope(
  store: PlatformStore,
  installation: InstallationView,
  workspaceId: string | null,
): Promise<ContractCheckResult> {
  const slot = await getSlotByCubeType(store, installation.version.type);
  const excludeSlot = slot?.definition.key ?? slotOfType(installation.version.type);
  const providers = workspaceId
    ? await workspaceProviders(store, workspaceId, excludeSlot)
    : await platformProviders(store, excludeSlot);
  const result = verifyContract(installation, providers, slot);
  const missing = await missingRequiredSlots(
    store,
    installation.version.manifest,
    workspaceId,
  );
  for (const item of missing) {
    result.reasons.push(
      item.installed
        ? `需要先綁定 ${item.slot} 插槽：${installation.version.manifest.id} 宣告依賴 ${item.slot}，` +
            `${workspaceId ? "這個工作區" : "平台"}目前解析不到 ${item.slot} 的綁定`
        : `需要先安裝 ${item.slot} 插槽：${installation.version.manifest.id} 宣告依賴 ${item.slot}，` +
            `但平台根本沒有這個插槽定義（請從市集下載）`,
    );
  }
  return { ok: result.ok && missing.length === 0, reasons: result.reasons };
}

/** 平台 scope 某個插槽實際會用到的 installation（沒綁就是 `null`）。 */
async function platformInstallation(
  store: PlatformStore,
  slot: string,
): Promise<InstallationView | null> {
  const binding = await getPlatformBinding(store, slot);
  if (!binding || binding.binding_mode !== "bound" || !binding.installation_id) return null;
  return getInstallation(store, binding.installation_id);
}

/**
 * 這顆 Cube 宣告的 `requiresSlots` 裡，**目前範圍解析不到綁定**的插槽。
 *
 * 只回答「有沒有綁定」：能力版本相容與否是 `requires` 的事（`verifyContract`）。
 * 這裡刻意分成兩件事，是因為綁定頁要對人講「請先綁定 db」，而能力代號
 * （`db.platform@1.0`）對使用者沒有意義。
 *
 * `installed: false` 代表插槽定義本身不在 `sys_slots`（還沒從市集下載）——
 * 那不是「沒綁」，訊息要講「請先安裝這個插槽」，不是給一條連不到的連結。
 *
 * 解析跟著綁定範圍走：平台插槽看平台綁定；工作區插槽看 `resolveSlot`
 * （含可繼承的向上解析，可不可以繼承由插槽定義的 `inheritable` 決定）。
 * 自己的插槽不算依賴（一顆 audit-cube 不需要 audit 插槽先綁定它自己）。
 */
export interface MissingSlot {
  slot: string;
  /** 插槽定義存在嗎（false = 還沒從市集下載）。 */
  installed: boolean;
}

export async function missingRequiredSlots(
  store: PlatformStore,
  manifest: Pick<CubeManifest, "type" | "requiresSlots">,
  workspaceId: string | null,
): Promise<MissingSlot[]> {
  const own = await getSlotByCubeType(store, manifest.type);
  const ownSlot = own?.definition.key ?? slotOfType(manifest.type);
  const missing: MissingSlot[] = [];
  for (const slot of manifest.requiresSlots ?? []) {
    if (slot === ownSlot) continue;
    const definition = await getSlot(store, slot);
    if (!definition) {
      // 插槽定義本身沒安裝：不是「沒綁」，是「這個插槽還不存在」。
      missing.push({ slot, installed: false });
      continue;
    }
    const installation = workspaceId
      ? await resolveSlot(store, workspaceId, slot)
      : await platformInstallation(store, slot);
    if (!installation) missing.push({ slot, installed: true });
  }
  return missing;
}

async function checkInstallation(
  store: PlatformStore,
  installation: InstallationView,
): Promise<ContractCheckResult> {
  const result = await verifyAgainstScope(store, installation, installation.workspaceId);
  if (result.ok) await markInstallationVerified(store, installation.id);
  return result;
}

/**
 * 綁定即驗證：通過則轉為 active，失敗僅回報原因，installation 維持 unverified。
 */
export async function verifyBoundInstallation(
  store: PlatformStore,
  installationId: string,
): Promise<ContractCheckResult> {
  const installation = await getInstallation(store, installationId);
  if (!installation) throw Errors.notFound("安裝實例不存在");
  return checkInstallation(store, installation);
}

/**
 * 重新驗證 scope 內所有「已綁定」的插槽。
 * 新綁定的 provider 可能讓先前因缺能力而 unverified 的 Cube 通過。
 */
export async function verifyBoundScope(
  store: PlatformStore,
  workspaceId: string | null,
): Promise<ContractCheckResult[]> {
  const results: ContractCheckResult[] = [];
  // 以綁定列為起點（不是插槽定義）：重驗的目的就是「現在綁著的東西還合不合法」。
  const rows = workspaceId
    ? await store.all<{ installation_id: string }>(
        `SELECT installation_id FROM sys_bindings
          WHERE scope_key = ? AND binding_mode = 'bound' AND installation_id IS NOT NULL`,
        `workspace:${workspaceId}`,
      )
    : await store.all<{ installation_id: string }>(
        `SELECT installation_id FROM sys_bindings
          WHERE scope_key = 'platform' AND binding_mode = 'bound' AND installation_id IS NOT NULL`,
      );
  for (const row of rows) {
    const installation = await getInstallation(store, row.installation_id);
    if (!installation) continue;
    results.push(await checkInstallation(store, installation));
  }
  return results;
}
