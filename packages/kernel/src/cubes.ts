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
import { isSlotInheritable } from "./slots";
import type { AssistantRecord } from "./assistants";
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
  workspace_id: string | null;
  cube_version_id: string;
  config_json: string;
  status: InstallationStatus;
  isolation_level: "worker" | "subprocess" | "container";
  verified_at: number | null;
  created_at: number;
}

export interface BindingRow {
  id: string;
  scope: "platform" | "workspace";
  scope_key: string;
  workspace_id: string | null;
  slot: string;
  installation_id: string | null;
  binding_mode: BindingMode;
  allow_inherit: number;
  priority: number;
  created_at: number;
}

export interface InstallationView {
  id: string;
  workspaceId: string | null;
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
    `SELECT * FROM sys_cube_versions ${clauses.length ? `WHERE ${clauses.join(" AND ")}` : ""}
     ORDER BY created_at DESC`,
    ...(params as never[]),
  );
  return rows.map(mapVersion);
}

export async function getCubeVersion(
  store: PlatformStore,
  id: string,
): Promise<CubeVersionRecord | null> {
  const row = await store.get<VersionRow>("SELECT * FROM sys_cube_versions WHERE id = ?", id);
  return row ? mapVersion(row) : null;
}

export async function getCubeVersionByRef(
  store: PlatformStore,
  cubeId: string,
  version: string,
): Promise<CubeVersionRecord | null> {
  const row = await store.get<VersionRow>(
    "SELECT * FROM sys_cube_versions WHERE cube_id = ? AND version = ?",
    cubeId,
    version,
  );
  return row ? mapVersion(row) : null;
}

export async function createInstallation(
  store: PlatformStore,
  input: {
    workspaceId: string | null;
    versionId: string;
    config?: Record<string, unknown>;
    isolationLevel?: "worker" | "subprocess" | "container";
    status?: InstallationStatus;
  },
): Promise<InstallationRow> {
  const id = `inst_${Math.random().toString(36).slice(2, 12)}`;
  await store.run(
    `INSERT INTO sys_cube_installations
      (id, workspace_id, cube_version_id, config_json, status, isolation_level, verified_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, NULL, ?)`,
    id,
    input.workspaceId,
    input.versionId,
    JSON.stringify(input.config ?? {}),
    input.status ?? "unverified",
    input.isolationLevel ?? "worker",
    Date.now(),
  );
  return (await store.get<InstallationRow>(
    "SELECT * FROM sys_cube_installations WHERE id = ?",
    id,
  ))!;
}

/** 綁定即驗證：契約驗證通過後才把 installation 轉為 active。 */
export async function markInstallationVerified(store: PlatformStore, id: string): Promise<void> {
  await store.run(
    "UPDATE sys_cube_installations SET status = 'active', verified_at = ? WHERE id = ?",
    Date.now(),
    id,
  );
}

export async function setInstallationStatus(
  store: PlatformStore,
  id: string,
  status: InstallationStatus,
): Promise<void> {
  await store.run("UPDATE sys_cube_installations SET status = ? WHERE id = ?", status, id);
}

/**
 * 就地把一個 installation 換到同一個 Cube 的另一個版本（市集「更新」用）。
 *
 * 為什麼不新建 installation 再改綁：`config_json` 與 `sys_secrets` 都掛在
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
    `UPDATE sys_cube_installations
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
    "SELECT * FROM sys_cube_installations WHERE id = ?",
    id,
  );
  if (!row) return null;
  const version = await getCubeVersion(store, row.cube_version_id);
  if (!version) return null;
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    cubeVersionId: row.cube_version_id,
    config: JSON.parse(row.config_json) as Record<string, unknown>,
    status: row.status,
    isolationLevel: row.isolation_level,
    version,
  };
}

export async function listInstallations(
  store: PlatformStore,
  workspaceId: string | null,
): Promise<InstallationView[]> {
  const rows = workspaceId
    ? await store.all<InstallationRow>(
        "SELECT * FROM sys_cube_installations WHERE workspace_id = ? ORDER BY created_at DESC",
        workspaceId,
      )
    : await store.all<InstallationRow>(
        "SELECT * FROM sys_cube_installations WHERE workspace_id IS NULL ORDER BY created_at DESC",
      );
  const views = await Promise.all(rows.map((row) => getInstallation(store, row.id)));
  return views.filter(Boolean) as InstallationView[];
}

export async function setBinding(
  store: PlatformStore,
  input: {
    scope: "platform" | "workspace";
    workspaceId?: string | null;
    slot: string;
    installationId?: string | null;
    bindingMode?: BindingMode;
    allowInherit?: boolean;
  },
): Promise<BindingRow> {
  const bindingMode: BindingMode = input.bindingMode ?? "bound";
  const allowInherit = input.allowInherit === true;

  if (bindingMode === "bound" && !input.installationId) {
    throw Errors.badRequest("bindingMode = bound 時必須指定 installationId");
  }
  if (bindingMode !== "bound" && input.installationId) {
    throw Errors.badRequest("只有 bindingMode = bound 才能指定 installationId");
  }
  // 可不可以開放繼承由插槽定義決定（`sys_slots.inheritable`）。查不到定義的
  // 插槽一律不行 —— 繼承是特許，`db`／`store`／`auth` 這類開發者必須自備的
  // 插槽永遠不開放（規劃書 §4.1）。
  if (allowInherit && !(await isSlotInheritable(store, input.slot))) {
    throw Errors.badRequest(`${input.slot} 插槽不可開放繼承`);
  }

  const scopeKey = input.scope === "platform" ? "platform" : `workspace:${input.workspaceId}`;
  // UPDATE + INSERT 兩步，而不是 `ON CONFLICT … DO UPDATE`：後者是 SQLite／
  // PostgreSQL 語法，MariaDB 要寫成 `ON DUPLICATE KEY UPDATE`，不值得為它長方言分支。
  const existing = await store.get<BindingRow>(
    "SELECT * FROM sys_bindings WHERE scope_key = ? AND slot = ?",
    scopeKey,
    input.slot,
  );
  if (existing) {
    await store.run(
      `UPDATE sys_bindings
          SET workspace_id = ?, installation_id = ?, binding_mode = ?, allow_inherit = ?
        WHERE id = ?`,
      input.workspaceId ?? null,
      input.installationId ?? null,
      bindingMode,
      allowInherit ? 1 : 0,
      existing.id,
    );
  } else {
    await store.run(
      `INSERT INTO sys_bindings
        (id, scope, scope_key, workspace_id, slot, installation_id, binding_mode, allow_inherit, priority, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
      `bnd_${Math.random().toString(36).slice(2, 12)}`,
      input.scope,
      scopeKey,
      input.workspaceId ?? null,
      input.slot,
      input.installationId ?? null,
      bindingMode,
      allowInherit ? 1 : 0,
      Date.now(),
    );
  }
  return (await store.get<BindingRow>(
    "SELECT * FROM sys_bindings WHERE scope_key = ? AND slot = ?",
    scopeKey,
    input.slot,
  ))!;
}

export function getPlatformBinding(store: PlatformStore, slot: string): Promise<BindingRow | null> {
  return store.get<BindingRow>(
    "SELECT * FROM sys_bindings WHERE scope_key = 'platform' AND slot = ?",
    slot,
  );
}

export function getWorkspaceBinding(
  store: PlatformStore,
  workspaceId: string,
  slot: string,
): Promise<BindingRow | null> {
  return store.get<BindingRow>(
    "SELECT * FROM sys_bindings WHERE scope_key = ? AND slot = ?",
    `workspace:${workspaceId}`,
    slot,
  );
}

/**
 * 解析順序：
 * 1. workspace bound → 使用（不 fallback）
 * 2. workspace none → 拒絕
 * 3. db/store/auth → 永遠拒絕繼承
 * 4. 平台 allow_inherit → 使用平台預設
 */
export async function resolveSlot(
  store: PlatformStore,
  workspaceId: string,
  slot: string,
): Promise<InstallationView | null> {
  const workspace = await getWorkspaceBinding(store, workspaceId, slot);
  if (workspace) {
    if (workspace.binding_mode === "none") return null;
    if (workspace.binding_mode === "bound") {
      if (!workspace.installation_id) return null;
      const installation = await getInstallation(store, workspace.installation_id);
      if (!installation || installation.workspaceId !== workspaceId) return null;
      return installation;
    }
  }

  // 不可繼承的插槽直接斷在這裡（包含「插槽定義不存在」的特例）。
  if (!(await isSlotInheritable(store, slot))) return null;

  const platform = await getPlatformBinding(store, slot);
  if (!platform || platform.binding_mode !== "bound" || !platform.allow_inherit) return null;
  if (!platform.installation_id) return null;
  return getInstallation(store, platform.installation_id);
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
    "SELECT `key`, value_enc FROM sys_secrets WHERE owner_type = 'installation' AND owner_id = ? ORDER BY created_at",
    installationId,
  );
  return rows.map((row) => ({ key: row.key, valueEnc: row.value_enc }));
}

export async function getInstallationSecret(
  store: PlatformStore,
  installationId: string,
  key: string,
): Promise<{ id: string; valueEnc: string } | null> {
  const row = await store.get<{ id: string; value_enc: string }>(
    "SELECT id, value_enc FROM sys_secrets WHERE owner_type = 'installation' AND owner_id = ? AND `key` = ?",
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
      "UPDATE sys_secrets SET value_enc = ?, updated_at = ? WHERE id = ?",
      valueEnc,
      Date.now(),
      existing.id,
    );
    return;
  }
  await store.run(
    `INSERT INTO sys_secrets (id, owner_type, owner_id, \`key\`, value_enc, created_at, updated_at)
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
  const allowed = new Set(assistant.toolNames);
  return tools.filter((tool) => allowed.has(tool.name));
}

export async function resolveExecutionPlan(
  store: PlatformStore,
  workspaceId: string,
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
  const agent = await resolveSlot(store, workspaceId, "agent");
  const ai = await resolveSlot(store, workspaceId, "ai");
  const policy = await resolveSlot(store, workspaceId, "policy");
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
    tenantId: workspaceId,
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
