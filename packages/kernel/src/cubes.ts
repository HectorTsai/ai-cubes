import { Errors } from "@aicubes/shared";
import type {
  BindingMode,
  CubeManifest,
  CubeType,
  CubeVersionRecord,
  ExecutionPlan,
  InstallationStatus,
  PageModel,
  ToolSpec,
} from "@aicubes/shared";
import type { PlatformStore } from "./platform-store";
import { buildAssistantSystemPrompt } from "./assistants";
import type { AssistantRecord } from "./assistants";
import { stableStringify } from "./crypto";
import { listEnabledSkills } from "./skills";
import type { SkillRecord } from "./skills";

export interface VersionRow {
  id: string;
  cube_id: string;
  version: string;
  type: CubeType;
  name: string;
  manifest_json: string;
  zip_path: string;
  checksum: string;
  size_bytes: number;
  status: "published" | "security_hold" | "deprecated";
  published_at: number | null;
  created_at: number;
}

export interface InstallationRow {
  id: string;
  cube_version_id: string;
  config_json: string;
  status: InstallationStatus;
  isolation_level: "worker" | "subprocess" | "container";
  verified_at: number | null;
  created_at: number;
}

/**
 * 插槽的綁定。**沒有 `workspace_id`、沒有 `developer_access`**：一個插槽一列，
 * 只有本機綁定、沒有繼承（單節點規格 §3.1）。
 */
export interface BindingRow {
  slot: string;
  installation_id: string | null;
  binding_mode: BindingMode;
  priority: number;
  created_at: number;
}

export interface InstallationView {
  id: string;
  cubeVersionId: string;
  config: Record<string, unknown>;
  status: InstallationRow["status"];
  isolationLevel: InstallationRow["isolation_level"];
  version: CubeVersionRecord;
}

function mapVersion(row: VersionRow): CubeVersionRecord {
  return {
    id: row.id,
    cubeId: row.cube_id,
    version: row.version,
    type: row.type,
    name: row.name,
    manifest: JSON.parse(row.manifest_json) as CubeManifest,
    zipPath: row.zip_path,
    checksum: row.checksum,
    sizeBytes: row.size_bytes,
    status: row.status,
    publishedAt: row.published_at,
    createdAt: row.created_at,
  };
}

export async function listCubeVersions(
  store: PlatformStore,
  filter?: { type?: CubeType; status?: string },
): Promise<CubeVersionRecord[]> {
  const clauses: string[] = [];
  const params: unknown[] = [];
  if (filter?.type) {
    clauses.push("type = ?");
    params.push(filter.type);
  }
  if (filter?.status) {
    clauses.push("status = ?");
    params.push(filter.status);
  }
  const rows = await store.all<VersionRow>(
    `SELECT * FROM cube_versions ${clauses.length ? `WHERE ${clauses.join(" AND ")}` : ""}
     ORDER BY created_at DESC`,
    ...(params as never[]),
  );
  return rows.map(mapVersion);
}

export async function getCubeVersion(
  store: PlatformStore,
  id: string,
): Promise<CubeVersionRecord | null> {
  const row = await store.get<VersionRow>("SELECT * FROM cube_versions WHERE id = ?", id);
  return row ? mapVersion(row) : null;
}

export async function getCubeVersionByRef(
  store: PlatformStore,
  cubeId: string,
  version: string,
): Promise<CubeVersionRecord | null> {
  const row = await store.get<VersionRow>(
    "SELECT * FROM cube_versions WHERE cube_id = ? AND version = ?",
    cubeId,
    version,
  );
  return row ? mapVersion(row) : null;
}

export async function createInstallation(
  store: PlatformStore,
  input: {
    versionId: string;
    config?: Record<string, unknown>;
    isolationLevel?: "worker" | "subprocess" | "container";
    status?: InstallationStatus;
  },
): Promise<InstallationRow> {
  const id = `inst_${Math.random().toString(36).slice(2, 12)}`;
  await store.run(
    `INSERT INTO cube_installations
      (id, cube_version_id, config_json, status, isolation_level, verified_at, created_at)
     VALUES (?, ?, ?, ?, ?, NULL, ?)`,
    id,
    input.versionId,
    JSON.stringify(input.config ?? {}),
    input.status ?? "unverified",
    input.isolationLevel ?? "worker",
    Date.now(),
  );
  return (await store.get<InstallationRow>(
    "SELECT * FROM cube_installations WHERE id = ?",
    id,
  ))!;
}

/** 綁定即驗證：契約驗證通過後才把 installation 轉為 active。 */
export async function markInstallationVerified(store: PlatformStore, id: string): Promise<void> {
  await store.run(
    "UPDATE cube_installations SET status = 'active', verified_at = ? WHERE id = ?",
    Date.now(),
    id,
  );
}

export async function setInstallationStatus(
  store: PlatformStore,
  id: string,
  status: InstallationStatus,
): Promise<void> {
  await store.run("UPDATE cube_installations SET status = ? WHERE id = ?", status, id);
}

/**
 * 就地把一個 installation 換到同一個 Cube 的另一個版本（市集「更新」用）。
 *
 * 為什麼不新建 installation 再改綁：`config_json` 與 `secrets` 都掛在
 * installation 上，新建一筆等於把管理員填過的設定與金鑰留在舊的 installation，
 * 新的一筆從預設值開始 —— 那就不是「更新」，是把設定重置。
 *
 * 換完版本要重新驗證（狀態回到 `unverified`，由呼叫端的契約驗證決定能不能
 * 轉 `active`）；呼叫端在驗證失敗時要負責換回舊版本。
 */
export async function setInstallationVersion(
  store: PlatformStore,
  id: string,
  versionId: string,
): Promise<void> {
  await store.run(
    `UPDATE cube_installations
        SET cube_version_id = ?, status = 'unverified', verified_at = NULL
      WHERE id = ?`,
    versionId,
    id,
  );
}

export async function getInstallation(
  store: PlatformStore,
  id: string,
): Promise<InstallationView | null> {
  const row = await store.get<InstallationRow>(
    "SELECT * FROM cube_installations WHERE id = ?",
    id,
  );
  if (!row) return null;
  const version = await getCubeVersion(store, row.cube_version_id);
  if (!version) return null;
  return {
    id: row.id,
    cubeVersionId: row.cube_version_id,
    config: JSON.parse(row.config_json) as Record<string, unknown>,
    status: row.status,
    isolationLevel: row.isolation_level,
    version,
  };
}

/** 這一個工作區裝了哪些 Cube。 */
export async function listInstallations(store: PlatformStore): Promise<InstallationView[]> {
  const rows = await store.all<InstallationRow>(
    "SELECT * FROM cube_installations ORDER BY created_at DESC",
  );
  const views = await Promise.all(rows.map((row) => getInstallation(store, row.id)));
  return views.filter(Boolean) as InstallationView[];
}

export async function getBinding(store: PlatformStore, slot: string): Promise<BindingRow | null> {
  return store.get<BindingRow>("SELECT * FROM bindings WHERE slot = ?", slot);
}

export async function listBindings(store: PlatformStore): Promise<BindingRow[]> {
  return store.all<BindingRow>("SELECT * FROM bindings ORDER BY slot");
}

/**
 * 寫一條綁定（UPSERT 手寫成 UPDATE + INSERT —— `ON CONFLICT` 是方言）。
 *
 * 沒有政策欄位了：單節點沒有「要不要外借」這種事，插槽綁了就是這台機器人自己用。
 */
export async function setBinding(
  store: PlatformStore,
  input: {
    slot: string;
    installationId?: string | null;
    bindingMode?: BindingMode;
  },
): Promise<BindingRow> {
  const bindingMode: BindingMode = input.bindingMode ?? "bound";
  if (bindingMode === "bound" && !input.installationId) {
    throw Errors.badRequest("bindingMode = bound 時必須指定 installationId");
  }
  if (bindingMode !== "bound" && input.installationId) {
    throw Errors.badRequest("只有 bindingMode = bound 才能指定 installationId");
  }

  const existing = await getBinding(store, input.slot);
  if (existing) {
    await store.run(
      "UPDATE bindings SET installation_id = ?, binding_mode = ? WHERE slot = ?",
      input.installationId ?? null,
      bindingMode,
      input.slot,
    );
  } else {
    await store.run(
      `INSERT INTO bindings (slot, installation_id, binding_mode, priority, created_at)
       VALUES (?, ?, ?, 0, ?)`,
      input.slot,
      input.installationId ?? null,
      bindingMode,
      Date.now(),
    );
  }
  return (await getBinding(store, input.slot))!;
}

/**
 * 刪掉一條綁定。
 *
 * 與「寫 `binding_mode = 'none'`」不同：刪掉＝這個插槽回到「還沒綁」，
 * `none` ＝明確留白（畫面上一樣是缺，但語意是「我不要」）。
 */
export async function deleteBinding(store: PlatformStore, slot: string): Promise<void> {
  await store.run("DELETE FROM bindings WHERE slot = ?", slot);
}

/**
 * 解析一個插槽該用哪一顆（單節點規格 §3.3）。
 *
 * 只有一種來源：**自己那一條綁定**。沒有繼承、沒有三態政策 —— 那段邏輯隨多租戶
 * 一起拿掉了（v0.16 之後會多一種：上線宣告的 `provides`，見 P5）。
 *
 * - `source = "own"`：本機綁定
 * - `source = "blocked"`：明確留白（`binding_mode = 'none'`）
 * - `source = "none"`：沒有綁定
 */
export interface SlotResolution {
  installation: InstallationView | null;
  source: "own" | "upline" | "blocked" | "none";
  /**
   * 「這個插槽算不算有了」：本機綁了，或上線宣告提供它（`source = "upline"`）。
   *
   * 有它，呼叫端就不必各自記得「上線來源沒有 installation 也算就緒」
   * （單節點規格 v0.16／§3.3）。
   */
  resolved: boolean;
}

/**
 * 可以走上線繼承的插槽（**常數表，不加 DB 欄位**）。
 *
 * `embedding`／`policy`／`schedule` 刻意不在裡面：向量空間綁模型（上線一斷索引就
 * 成孤兒）、政策與排程是「這台自己的決定」，借別人的等於把判斷權交出去。
 */
export const UPLINE_SLOTS: readonly string[] = ["ai", "agent", "systemone"];

/** 上線宣告它提供哪幾顆核心插槽（`/.well-known/aicubes` 的 `upline.provides`）。 */
export interface UplineSlotSource {
  provides: readonly string[];
}

export async function resolveSlotDetail(
  store: PlatformStore,
  slot: string,
  options: { upline?: UplineSlotSource | null } = {},
): Promise<SlotResolution> {
  const own = await getBinding(store, slot);
  if (own?.binding_mode === "none") {
    return { installation: null, source: "blocked", resolved: false };
  }
  if (own?.installation_id) {
    const installation = await getInstallation(store, own.installation_id);
    return { installation, source: "own", resolved: Boolean(installation) };
  }
  // 沒有本機綁定（或那一列沒有安裝）：上線宣告提供它，就算解析得到。
  if (
    options.upline &&
    UPLINE_SLOTS.includes(slot) &&
    options.upline.provides.includes(slot)
  ) {
    return { installation: null, source: "upline", resolved: true };
  }
  return { installation: null, source: "none", resolved: false };
}

export async function resolveSlot(
  store: PlatformStore,
  slot: string,
): Promise<InstallationView | null> {
  return (await resolveSlotDetail(store, slot)).installation;
}

/** 一個安裝實例身上的金鑰（`key`＋已加密的值）。 */
export interface InstallationSecret {
  key: string;
  valueEnc: string;
}

/**
 * 列出某個安裝實例的全部金鑰。
 *
 * 換版本＝換一個安裝實例，金鑰跟著 installation 走。更新流程必須先把它們
 * 讀出來再寫進新實例，否則「升級」會順手把金鑰清空（AI 插槽的
 * `OPENAI_API_KEY` 就是這樣掉的）。
 */
export async function listInstallationSecrets(
  store: PlatformStore,
  installationId: string,
): Promise<InstallationSecret[]> {
  const rows = await store.all<{ key: string; value_enc: string }>(
    "SELECT `key`, value_enc FROM secrets WHERE owner_type = 'installation' AND owner_id = ? ORDER BY created_at",
    installationId,
  );
  return rows.map((row) => ({ key: row.key, valueEnc: row.value_enc }));
}

// ── 不可變的設定（`x-immutable`） ───────────────────────────────────────────

/**
 * 一個被鎖住的設定值。
 *
 * `value` 是**第一次存檔時**的值（不是現在的 config）：拿 config 自己當基準等於
 * 沒有鎖，因為那正是會被改寫的地方。
 */
export interface ImmutableSetting {
  key: string;
  value: unknown;
  lockedAt: number;
}

/** 讀一個安裝實例上所有鎖住的設定。沒有就是空 Map（多數 Cube 一個都沒有）。 */
export async function listImmutableSettings(
  store: PlatformStore,
  installationId: string,
): Promise<Map<string, ImmutableSetting>> {
  const rows = await store.all<{ key: string; value: string; created_at: number }>(
    "SELECT `key`, `value`, created_at FROM immutable_settings WHERE installation_id = ? ORDER BY `key`",
    installationId,
  );
  const out = new Map<string, ImmutableSetting>();
  for (const row of rows) {
    let value: unknown = row.value;
    try {
      value = JSON.parse(row.value);
    } catch {
      // 手改壞的列就照原樣當字串比對 —— 至少不會因此變成「沒有鎖」。
    }
    out.set(row.key, { key: row.key, value, lockedAt: row.created_at });
  }
  return out;
}

/** 兩個值在「存進 JSON 之後」是不是同一個（物件鍵序不影響）。 */
function sameSettingValue(a: unknown, b: unknown): boolean {
  return stableStringify(a ?? null) === stableStringify(b ?? null);
}

/**
 * 存檔**之前**比對：哪些欄位已經鎖住、而這次要改成別的值。
 *
 * 只讀不寫。回傳的 `conflicts` 不是空的就**整份不要寫**（跟欄位驗證失敗同一條路）：
 * 寫了一半再回錯誤，DB 就從一個沒人確認過的狀態出發。
 */
export async function findImmutableConflicts(
  store: PlatformStore,
  installationId: string,
  keys: readonly string[],
  next: Record<string, unknown>,
): Promise<Array<ImmutableSetting & { nextValue: unknown }>> {
  if (keys.length === 0) return [];
  const locks = await listImmutableSettings(store, installationId);
  const out: Array<ImmutableSetting & { nextValue: unknown }> = [];
  for (const key of keys) {
    const lock = locks.get(key);
    if (!lock) continue;
    if (!sameSettingValue(lock.value, next[key])) {
      out.push({ ...lock, nextValue: next[key] ?? null });
    }
  }
  return out;
}

/**
 * 存檔**之後**記下這次的值（第一次看到這個欄位時才寫）。
 *
 * `INSERT ... ON CONFLICT DO NOTHING`：兩個管理員同時存檔時，先寫進去的那一個
 * 就是鎖；後來的被 `findImmutableConflicts()` 擋掉。這裡不覆寫是刻意的 ——
 * 覆寫等於讓第二個人把鎖換成自己的值。
 */
export async function recordImmutableSettings(
  store: PlatformStore,
  installationId: string,
  keys: readonly string[],
  values: Record<string, unknown>,
): Promise<string[]> {
  const existing = await listImmutableSettings(store, installationId);
  const locked: string[] = [];
  const now = Date.now();
  for (const key of keys) {
    if (!(key in values)) continue;
    await store.run(
      `INSERT INTO immutable_settings (installation_id, \`key\`, \`value\`, created_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT (installation_id, \`key\`) DO NOTHING`,
      installationId,
      key,
      stableStringify(values[key] ?? null),
      now,
    );
    if (!existing.has(key)) locked.push(key);
  }
  return locked;
}

/**
 * 解除一個鎖（管理員明確決定「我知道舊資料會對不上」）。
 *
 * 回 `true` ＝真的解掉一筆。解鎖本身**不會**清掉既有資料，也**不會**改 config：
 * 下一次存檔才會寫入新的值，並重新鎖成那個值。
 */
export async function unlockImmutableSetting(
  store: PlatformStore,
  installationId: string,
  key: string,
): Promise<boolean> {
  const before = await listImmutableSettings(store, installationId);
  await store.run(
    "DELETE FROM immutable_settings WHERE installation_id = ? AND `key` = ?",
    installationId,
    key,
  );
  return before.has(key);
}

export async function getInstallationSecret(
  store: PlatformStore,
  installationId: string,
  key: string,
): Promise<{ id: string; valueEnc: string } | null> {
  const row = await store.get<{ id: string; value_enc: string }>(
    "SELECT id, value_enc FROM secrets WHERE owner_type = 'installation' AND owner_id = ? AND `key` = ?",
    installationId,
    key,
  );
  return row ? { id: row.id, valueEnc: row.value_enc } : null;
}

export async function upsertInstallationSecret(
  store: PlatformStore,
  installationId: string,
  key: string,
  valueEnc: string,
): Promise<void> {
  const existing = await getInstallationSecret(store, installationId, key);
  if (existing) {
    await store.run(
      "UPDATE secrets SET value_enc = ?, updated_at = ? WHERE id = ?",
      valueEnc,
      Date.now(),
      existing.id,
    );
    return;
  }
  await store.run(
    `INSERT INTO secrets (id, owner_type, owner_id, \`key\`, value_enc, created_at, updated_at)
     VALUES (?, 'installation', ?, ?, ?, ?, ?)`,
    `sec_${Math.random().toString(36).slice(2, 12)}`,
    installationId,
    key,
    valueEnc,
    Date.now(),
    Date.now(),
  );
}

/**
 * 刪掉某個安裝實例的一把金鑰（換上線／被撤銷時用）。回傳是否真的刪到。
 *
 * 為什麼要有這個：換了 `baseUrl`（換一台完全不同的上線）或上線撤銷了憑據，
 * 那把金鑰就只會變成「每次載入都拿去撞 401」的垃圾；更糟的是插槽還綁著、
 * `sendToken` 還開著，它會被當成 `Authorization: Bearer` **送到新的那一台**。
 */
export async function deleteInstallationSecret(
  store: PlatformStore,
  installationId: string,
  key: string,
): Promise<boolean> {
  const existing = await getInstallationSecret(store, installationId, key);
  if (!existing) return false;
  await store.run("DELETE FROM secrets WHERE id = ?", existing.id);
  return true;
}

/**
 * 選出這次執行要帶的 skill（規劃書 §8.1）：
 * - 沒有 assistant：維持舊行為（全部啟用，或指定單一）。
 * - `assistant.useTools = false`：一律不帶 skill（例如預設聊天助手）。
 *   **平台工具不看這個欄位**，看 `assistant.toolNames`（見 `selectTools()`）。
 * - 有 assistant：只允許 assistant 設定的 skill；請求指定的必須在允許清單內。
 */
function selectSkills(
  enabledSkills: SkillRecord[],
  skillSlug: string | undefined,
  assistant: AssistantRecord | null | undefined,
): SkillRecord[] {
  if (!assistant) {
    const selected = skillSlug
      ? enabledSkills.filter((skill) => skill.slug === skillSlug)
      : enabledSkills;
    if (skillSlug && selected.length === 0) throw Errors.skillUnavailable(skillSlug);
    return selected;
  }
  if (!assistant.useTools) {
    if (skillSlug) throw Errors.skillUnavailable(skillSlug);
    return [];
  }
  const allowed = enabledSkills.filter((skill) => assistant.skillSlugs.includes(skill.slug));
  if (!skillSlug) return allowed;
  const selected = allowed.filter((skill) => skill.slug === skillSlug);
  if (selected.length === 0) throw Errors.skillUnavailable(skillSlug);
  return selected;
}

/**
 * 改過名的工具：助手設定裡存的是舊名字，改版後不該讓它**安靜地**失去能力。
 *
 * `workspace_status` → `platform_status`（單節點之後沒有「工作區」了）。留著這張
 * 表，既有的助手不必重勾一次；新設定一律寫新名字。
 */
const LEGACY_TOOL_NAMES: Record<string, string> = {
  workspace_status: "platform_status",
};

/**
 * 助手有沒有勾這顆工具（含改名前後的相容）。
 *
 * 畫面與計畫**共用同一份判斷**：只有一條規則時，就不會出現「畫面上沒打勾、
 * 執行時卻有效」或反過來——那兩種不一致都會讓人存一次檔就默默改掉能力。
 */
export function assistantUsesTool(toolNames: readonly string[], name: string): boolean {
  return toolNames.some((stored) => stored === name || LEGACY_TOOL_NAMES[stored] === name);
}

/**
 * 選出這次執行要帶的**平台工具**（§5.3）。
 *
 * 規則只有一條：**助手設定勾了哪幾顆，就帶哪幾顆**（`assistant.toolNames`）。
 * 沒勾＝這個助手不能用工具；沒有 assistant＝一顆都不帶（沒有「誰被授權」這件事，
 * 就不要預設放行）。
 *
 * 刻意**不看 `useTools`**：那個欄位的歷史語意是「這個助手會不會用 Skill」
 * （`selectSkills()` 在用），拿它當工具的總開關會變成「勾了工具還要再開一個開關
 * 才會動」，兩顆開關的意義記不住。工具歸工具、Skill 歸 Skill。
 *
 * 這裡只是「計畫裡放哪些」，真正的履約檢查在宿主端：`runToolCall()` 會再比對一次
 * 信封簽過的 `allow.tools`，兩邊都沒列到就拒絕。
 */
function selectTools(
  tools: ToolSpec[],
  assistant: AssistantRecord | null | undefined,
): ToolSpec[] {
  if (!assistant) return [];
  return tools.filter((tool) => assistantUsesTool(assistant.toolNames, tool.name));
}

export async function resolveExecutionPlan(
  store: PlatformStore,
  runId: string,
  policyDecision: "allow" | "rewrite" | "deny" = "allow",
  skillSlug?: string,
  assistant?: AssistantRecord | null,
  /** 使用者正在看的頁面；只有頁面助手會用到（寫進 system prompt 當座標）。 */
  pageKey?: string | null,
  /** 那一頁自己整理的資料（`pageModelSchema`）；同樣只寫進 system prompt。 */
  pageModel?: PageModel | null,
  /**
   * 本次執行可用的工具（§5.3）。由應用層的 registry 決定，kernel 只負責
   * 原樣放進計畫——履約驗證（名字要簽進 `allow.tools`）在宿主端做。
   */
  tools: ToolSpec[] = [],
): Promise<ExecutionPlan> {
  const agent = await resolveSlot(store, "agent");
  const ai = await resolveSlot(store, "ai");
  const policy = await resolveSlot(store, "policy");
  if (!agent) throw Errors.cubeUnavailable("agent 插槽未綁定");
  if (!ai) throw Errors.cubeUnavailable("ai 插槽未綁定");
  if (!policy) throw Errors.cubeUnavailable("policy 插槽未綁定");
  if (agent.status !== "active") throw Errors.installationUnverified("agent");
  if (ai.status !== "active") throw Errors.installationUnverified("ai");
  if (policy.status !== "active") throw Errors.installationUnverified("policy");

  const enabledSkills = await listEnabledSkills(store);
  const selectedSkills = selectSkills(enabledSkills, skillSlug, assistant);
  const selectedTools = selectTools(tools, assistant);

  const agentEntry = agent.version.manifest.entry ?? null;
  const aiEntry = ai.version.manifest.entry ?? null;
  const policyEntry = policy.version.manifest.entry ?? null;

  return {
    runId,
    tenantId: "local",
    assistant: assistant
      ? {
          slug: assistant.slug,
          name: assistant.name,
          systemPrompt: buildAssistantSystemPrompt(assistant, { pageKey, pageModel }),
        }
      : null,
    agent: {
      id: agent.version.cubeId,
      version: agent.version.version,
      checksum: agent.version.checksum,
      type: "agent-cube",
      entry: agentEntry,
      config: { ...(agent.version.manifest.defaultConfig ?? {}), ...agent.config },
    },
    ai: {
      id: ai.version.cubeId,
      version: ai.version.version,
      checksum: ai.version.checksum,
      type: "ai-cube",
      entry: aiEntry,
      config: { ...(ai.version.manifest.defaultConfig ?? {}), ...ai.config },
    },
    policy: {
      id: policy.version.cubeId,
      version: policy.version.version,
      checksum: policy.version.checksum,
      type: "policy-cube",
      entry: policyEntry,
      config: { ...(policy.version.manifest.defaultConfig ?? {}), ...policy.config },
    },
    skills: selectedSkills.map((skill) => ({
      id: skill.id,
      slug: skill.slug,
      name: skill.name,
      content: skill.content,
    })),
    tools: selectedTools,
    limits: {
      maxSteps: 8,
      maxTokens: Number(ai.config.maxTokens ?? 8192),
      timeoutMs: Number(agent.version.manifest.limits.timeoutMs ?? 120000),
    },
  };
}
