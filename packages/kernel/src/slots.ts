/**
 * 插槽定義的儲存層（`sys_slots`）。
 *
 * 插槽**不是程式碼裡的常數**。每個插槽的定義（吃哪種 cube type、綁定時必須
 * 提供哪些 API、能不能繼承、畫在機器人哪個部位）都存在資料庫，由市集資源
 * （`kind: "slot"`）安裝與更新：
 *
 * - 八大核心插槽：官方市集（`official.slot.*`）提供，`core: true`，不可刪除、
 *   不可改 key／cubeType。它們是平台執行流程直接呼叫的契約。
 * - 選配插槽（`audit`、`sandbox`、`backup`…）：管理員自己從市集下載，不影響
 *   平台就緒，也可以刪除。
 *
 * 為什麼要這樣：插槽的 API 需求會演進，寫死在程式碼裡就等於「改一個 API 就要
 * 發一次平台版本」，而且改下去會立刻讓既有綁定在重驗時失敗。進資料庫之後，
 * 插槽跟 Cube 一樣有版本、可更新，平台不必重新發佈（規劃書 §4.1）。
 */

import { Errors, slotDefinitionSchema } from "@aicubes/shared";
import type { CubeCapability, SlotDefinition, SlotExtraLink } from "@aicubes/shared";
import type { PlatformStore } from "./platform-store";

/** 官方市集資源的 id 前綴。核心插槽只認這個來源。 */
export const OFFICIAL_RESOURCE_PREFIX = "official.";

export interface InstalledSlot {
  /** 完整定義（市集 payload 的正規化結果）。 */
  definition: SlotDefinition;
  /** 提供這個插槽定義的市集資源 id（`official.slot.audit`）。 */
  resourceId: string;
  /** 插槽定義的版本（不是 Cube 的版本）。 */
  version: string;
  installedAt: number;
  updatedAt: number;
}

interface SlotRow {
  key: string;
  resource_id: string;
  name: string;
  hint: string;
  cube_type: string;
  is_core: number;
  inheritable: number;
  place: string | null;
  capabilities_json: string;
  optional_capabilities_json: string;
  extra_links_json: string | null;
  sort_order: number;
  version: string;
  definition_json: string;
  installed_at: number;
  updated_at: number;
}

/**
 * 舊版（≤ v7.18）插槽定義裡的單一條附屬連結。
 *
 * 市集上可能還掛著舊格式的資源，`definition_json` 裡也還留著這兩個欄位；
 * 讀取與安裝時都經 `normalize()` 併進 `extraLinks`，下游只看得到陣列。
 */
type LegacyExtraFields = { extraHref?: string; extraLabel?: string };

/**
 * 補齊 schema 的預設值，順便把舊格式的附屬連結升成陣列。
 *
 * `definition_json` 是市集來的那一份，但讀取端不該自己處理 `undefined` ——
 * `place`、`sortOrder`、兩個能力陣列、`extraLinks` 都在這裡一次補完。舊欄位
 * （`extraHref`／`extraLabel`）從此不再寫回，`normalize()` 的輸出只有新形狀。
 */
function normalize(
  definition: SlotDefinition & LegacyExtraFields,
): Required<
  Pick<
    SlotDefinition,
    "place" | "sortOrder" | "capabilities" | "optionalCapabilities" | "extraLinks"
  >
> &
  SlotDefinition {
  const { extraHref, extraLabel, ...rest } = definition;
  const extraLinks: SlotExtraLink[] = [...(rest.extraLinks ?? [])];
  if (extraHref && extraLabel && !extraLinks.some((link) => link.href === extraHref)) {
    extraLinks.push({ href: extraHref, label: extraLabel });
  }
  return {
    ...rest,
    place: rest.place ?? "rack",
    sortOrder: rest.sortOrder ?? 100,
    capabilities: rest.capabilities ?? [],
    optionalCapabilities: rest.optionalCapabilities ?? [],
    extraLinks,
  };
}

function toInstalled(row: SlotRow): InstalledSlot {
  const parsed = JSON.parse(row.definition_json) as SlotDefinition & LegacyExtraFields;
  return {
    definition: normalize(parsed),
    resourceId: row.resource_id,
    version: row.version,
    installedAt: Number(row.installed_at),
    updatedAt: Number(row.updated_at),
  };
}

export interface ListSlotsOptions {
  /** 只看核心／只看選配；省略就是全部。 */
  core?: boolean;
}

/** 已安裝的插槽（預設按 `sortOrder`、再按 key）。 */
export async function listSlots(
  store: PlatformStore,
  options: ListSlotsOptions = {},
): Promise<InstalledSlot[]> {
  const where = options.core === undefined ? "" : "WHERE is_core = ?";
  const params = options.core === undefined ? [] : [options.core ? 1 : 0];
  const rows = await store.all<SlotRow>(
    `SELECT * FROM sys_slots ${where} ORDER BY sort_order ASC, \`key\` ASC`,
    ...(params as never[]),
  );
  return rows.map(toInstalled);
}

export async function getSlot(
  store: PlatformStore,
  key: string,
): Promise<InstalledSlot | null> {
  const row = await store.get<SlotRow>("SELECT * FROM sys_slots WHERE `key` = ?", key);
  return row ? toInstalled(row) : null;
}

/**
 * 依照 Cube 的 `type` 找它所屬的插槽。
 *
 * 一個 cube type 對到多個插槽在技術上可能（例如兩個插槽都吃 `tool-cube`），
 * 這時回傳 `sortOrder` 最前面的那一個。實務上 core 插槽的 type 都是唯一的。
 */
export async function getSlotByCubeType(
  store: PlatformStore,
  cubeType: string,
): Promise<InstalledSlot | null> {
  const row = await store.get<SlotRow>(
    "SELECT * FROM sys_slots WHERE cube_type = ? ORDER BY sort_order ASC, `key` ASC LIMIT 1",
    cubeType,
  );
  return row ? toInstalled(row) : null;
}

/** 插槽存在嗎；`sys_slots` 還沒安裝任何定義時一律 false。 */
export async function hasSlot(store: PlatformStore, key: string): Promise<boolean> {
  return (await getSlot(store, key)) !== null;
}

/**
 * 平台 scope 能不能把這個插槽開放給工作區繼承。
 *
 * 未安裝的插槽一律 **false**：繼承是特許（`db`／`store`／`auth` 這類開發者
 * 必須自備的插槽永遠不可繼承），不能因為查不到定義就放行。
 */
export async function isSlotInheritable(store: PlatformStore, key: string): Promise<boolean> {
  const slot = await getSlot(store, key);
  return slot?.definition.inheritable === true;
}

export interface InstallSlotInput {
  /** 市集資源 id（`official.slot.audit`）。 */
  resourceId: string;
  /** 插槽定義版本。 */
  version: string;
  /** 市集 payload。 */
  definition: SlotDefinition;
}

export interface InstallSlotResult {
  created: boolean;
  updated: boolean;
  slot: InstalledSlot;
  /** 更新時的前一版（新安裝為 null）。 */
  previousVersion: string | null;
}

/**
 * 安裝或更新一個插槽定義（市集下載的落地點）。
 *
 * 三條保護規則，都是「核心插槽是平台契約」的具體化：
 *
 * 1. **核心插槽只能由官方市集定義**（`resourceId` 以 `official.` 開頭）。
 *    否則換一個第三方市集就等於換掉平台的執行契約。
 * 2. **核心插槽不可降級**（`core: true` → `false`），也不可改 `key`／`cubeType`。
 *    綁定資料以 key 為索引，改了會讓既有綁定指向一個不存在的插槽。
 * 3. **同一個 resource id 只能提供一個插槽**（資料庫唯一索引），避免兩個資源
 *    搶同一個 key。
 *
 * 版本相同時是 no-op（回 `created: false, updated: false`），所以開機時的
 * 補安裝可以重複跑。
 */
export async function installSlot(
  store: PlatformStore,
  input: InstallSlotInput,
): Promise<InstallSlotResult> {
  const parsed = slotDefinitionSchema.safeParse(input.definition);
  if (!parsed.success) {
    throw Errors.badRequest(
      `插槽定義格式不正確：${parsed.error.issues[0]?.message ?? "未知錯誤"}`,
    );
  }
  const definition = normalize(parsed.data);

  if (definition.core && !input.resourceId.startsWith(OFFICIAL_RESOURCE_PREFIX)) {
    throw Errors.badRequest(
      `核心插槽 ${definition.key} 只能由官方市集定義（resource id 需以 official. 開頭）`,
    );
  }

  const byKey = await getSlot(store, definition.key);
  if (byKey && byKey.resourceId !== input.resourceId) {
    throw Errors.conflict(
      `插槽 ${definition.key} 已由 ${byKey.resourceId} 提供，不能換成 ${input.resourceId}`,
    );
  }
  const byResource = await store.get<SlotRow>(
    "SELECT * FROM sys_slots WHERE resource_id = ?",
    input.resourceId,
  );
  if (byResource && byResource.key !== definition.key) {
    throw Errors.conflict(
      `資源 ${input.resourceId} 已安裝為插槽 ${byResource.key}，不能改裝成 ${definition.key}`,
    );
  }

  const existing = byKey;
  if (existing) {
    if (existing.definition.core) {
      if (!definition.core) {
        throw Errors.badRequest(`核心插槽 ${definition.key} 不可降級為選配插槽`);
      }
      if (existing.definition.cubeType !== definition.cubeType) {
        throw Errors.badRequest(
          `核心插槽 ${definition.key} 的 cubeType 不可變更（${existing.definition.cubeType} → ${definition.cubeType}）`,
        );
      }
    }
    if (existing.version === input.version) {
      return { created: false, updated: false, slot: existing, previousVersion: existing.version };
    }
    const now = Date.now();
    await store.run(
      `UPDATE sys_slots
          SET name = ?, hint = ?, cube_type = ?, is_core = ?, inheritable = ?, place = ?,
              capabilities_json = ?, optional_capabilities_json = ?, extra_links_json = ?,
              sort_order = ?, version = ?, definition_json = ?, updated_at = ?
        WHERE \`key\` = ?`,
      definition.name,
      definition.hint,
      definition.cubeType,
      definition.core ? 1 : 0,
      definition.inheritable ? 1 : 0,
      definition.place ?? "rack",
      JSON.stringify(definition.capabilities),
      JSON.stringify(definition.optionalCapabilities),
      JSON.stringify(definition.extraLinks),
      definition.sortOrder,
      input.version,
      JSON.stringify(definition),
      now,
      definition.key,
    );
    const slot = await getSlot(store, definition.key);
    return {
      created: false,
      updated: true,
      slot: slot!,
      previousVersion: existing.version,
    };
  }

  const now = Date.now();
  await store.run(
    `INSERT INTO sys_slots
      (\`key\`, resource_id, name, hint, cube_type, is_core, inheritable, place,
       capabilities_json, optional_capabilities_json, extra_links_json,
       sort_order, version, definition_json, installed_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    definition.key,
    input.resourceId,
    definition.name,
    definition.hint,
    definition.cubeType,
    definition.core ? 1 : 0,
    definition.inheritable ? 1 : 0,
    definition.place ?? "rack",
    JSON.stringify(definition.capabilities),
    JSON.stringify(definition.optionalCapabilities),
    JSON.stringify(definition.extraLinks),
    definition.sortOrder,
    input.version,
    JSON.stringify(definition),
    now,
    now,
  );
  const slot = await getSlot(store, definition.key);
  return { created: true, updated: false, slot: slot!, previousVersion: null };
}

/**
 * 移除插槽定義。核心插槽永遠拒絕（它們是平台契約）。
 *
 * 呼叫端要先確認沒有殘留綁定 —— 這裡刻意不自動刪 `sys_bindings`：悄悄把管理員
 * 的綁定清掉，比留著一條指向不存在插槽的綁定更難追。
 */
export async function removeSlot(store: PlatformStore, key: string): Promise<InstalledSlot> {
  const slot = await getSlot(store, key);
  if (!slot) throw Errors.notFound(`插槽 ${key} 不存在`);
  if (slot.definition.core) throw Errors.badRequest(`核心插槽 ${key} 不可刪除`);
  await store.run("DELETE FROM sys_slots WHERE `key` = ?", key);
  return slot;
}

/** 這個插槽要求的 API（必要 + 選配）。 */
export function slotCapabilities(slot: InstalledSlot): {
  required: CubeCapability[];
  optional: CubeCapability[];
} {
  return {
    required: slot.definition.capabilities ?? [],
    optional: slot.definition.optionalCapabilities ?? [],
  };
}
