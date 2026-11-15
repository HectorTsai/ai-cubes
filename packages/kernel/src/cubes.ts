import {
  Errors,
  INHERITABLE_SLOTS,
  NON_INHERITABLE_SLOTS,
} from "@aicubes/shared";
import type {
  BindingMode,
  CubeManifest,
  CubeType,
  CubeVersionRecord,
  ExecutionPlan,
  InstallationStatus,
} from "@aicubes/shared";
import type { Store } from "./db";
import { buildAssistantSystemPrompt } from "./assistants";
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

export function listCubeVersions(
  store: Store,
  filter?: { type?: CubeType; status?: string },
): CubeVersionRecord[] {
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
  const rows = store.all<VersionRow>(
    `SELECT * FROM sys_cube_versions ${clauses.length ? `WHERE ${clauses.join(" AND ")}` : ""}
     ORDER BY created_at DESC`,
    ...params,
  );
  return rows.map(mapVersion);
}

export function getCubeVersion(store: Store, id: string): CubeVersionRecord | null {
  const row = store.get<VersionRow>("SELECT * FROM sys_cube_versions WHERE id = ?", id);
  return row ? mapVersion(row) : null;
}

export function getCubeVersionByRef(
  store: Store,
  cubeId: string,
  version: string,
): CubeVersionRecord | null {
  const row = store.get<VersionRow>(
    "SELECT * FROM sys_cube_versions WHERE cube_id = ? AND version = ?",
    cubeId,
    version,
  );
  return row ? mapVersion(row) : null;
}

export function createInstallation(
  store: Store,
  input: {
    workspaceId: string | null;
    versionId: string;
    config?: Record<string, unknown>;
    isolationLevel?: "worker" | "subprocess" | "container";
    status?: InstallationStatus;
  },
): InstallationRow {
  const id = `inst_${Math.random().toString(36).slice(2, 12)}`;
  store.run(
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
  return store.get<InstallationRow>(
    "SELECT * FROM sys_cube_installations WHERE id = ?",
    id,
  )!;
}

/** 綁定即驗證：契約驗證通過後才把 installation 轉為 active。 */
export function markInstallationVerified(store: Store, id: string): void {
  store.run(
    "UPDATE sys_cube_installations SET status = 'active', verified_at = ? WHERE id = ?",
    Date.now(),
    id,
  );
}

export function setInstallationStatus(
  store: Store,
  id: string,
  status: InstallationStatus,
): void {
  store.run("UPDATE sys_cube_installations SET status = ? WHERE id = ?", status, id);
}

export function getInstallation(store: Store, id: string): InstallationView | null {
  const row = store.get<InstallationRow>(
    "SELECT * FROM sys_cube_installations WHERE id = ?",
    id,
  );
  if (!row) return null;
  const version = getCubeVersion(store, row.cube_version_id);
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

export function listInstallations(store: Store, workspaceId: string | null): InstallationView[] {
  const rows = workspaceId
    ? store.all<InstallationRow>(
        "SELECT * FROM sys_cube_installations WHERE workspace_id = ? ORDER BY created_at DESC",
        workspaceId,
      )
    : store.all<InstallationRow>(
        "SELECT * FROM sys_cube_installations WHERE workspace_id IS NULL ORDER BY created_at DESC",
      );
  return rows.map((row) => getInstallation(store, row.id)).filter(Boolean) as InstallationView[];
}

export function setBinding(
  store: Store,
  input: {
    scope: "platform" | "workspace";
    workspaceId?: string | null;
    slot: string;
    installationId?: string | null;
    bindingMode?: BindingMode;
    allowInherit?: boolean;
  },
): BindingRow {
  const bindingMode: BindingMode = input.bindingMode ?? "bound";
  const allowInherit = input.allowInherit === true;

  if (bindingMode === "bound" && !input.installationId) {
    throw Errors.badRequest("bindingMode = bound 時必須指定 installationId");
  }
  if (bindingMode !== "bound" && input.installationId) {
    throw Errors.badRequest("只有 bindingMode = bound 才能指定 installationId");
  }
  if (allowInherit && (NON_INHERITABLE_SLOTS.includes(input.slot) || !INHERITABLE_SLOTS.includes(input.slot))) {
    throw Errors.badRequest(`${input.slot} 插槽不可開放繼承`);
  }

  const scopeKey = input.scope === "platform" ? "platform" : `workspace:${input.workspaceId}`;
  const id = `bnd_${Math.random().toString(36).slice(2, 12)}`;
  store.run(
    `INSERT INTO sys_bindings
      (id, scope, scope_key, workspace_id, slot, installation_id, binding_mode, allow_inherit, priority, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
     ON CONFLICT(scope_key, slot) DO UPDATE SET
       installation_id = excluded.installation_id,
       binding_mode = excluded.binding_mode,
       allow_inherit = excluded.allow_inherit`,
    id,
    input.scope,
    scopeKey,
    input.workspaceId ?? null,
    input.slot,
    input.installationId ?? null,
    bindingMode,
    allowInherit ? 1 : 0,
    Date.now(),
  );
  return store.get<BindingRow>(
    "SELECT * FROM sys_bindings WHERE scope_key = ? AND slot = ?",
    scopeKey,
    input.slot,
  )!;
}

export function getPlatformBinding(store: Store, slot: string): BindingRow | null {
  return store.get<BindingRow>(
    "SELECT * FROM sys_bindings WHERE scope_key = 'platform' AND slot = ?",
    slot,
  );
}

export function getWorkspaceBinding(
  store: Store,
  workspaceId: string,
  slot: string,
): BindingRow | null {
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
 * 4. 平台 allow_inherit → 使用 L1
 */
export function resolveSlot(
  store: Store,
  workspaceId: string,
  slot: string,
): InstallationView | null {
  const workspace = getWorkspaceBinding(store, workspaceId, slot);
  if (workspace) {
    if (workspace.binding_mode === "none") return null;
    if (workspace.binding_mode === "bound") {
      if (!workspace.installation_id) return null;
      const installation = getInstallation(store, workspace.installation_id);
      if (!installation || installation.workspaceId !== workspaceId) return null;
      return installation;
    }
  }

  if (NON_INHERITABLE_SLOTS.includes(slot)) return null;

  const platform = getPlatformBinding(store, slot);
  if (!platform || platform.binding_mode !== "bound" || !platform.allow_inherit) return null;
  if (!platform.installation_id) return null;
  return getInstallation(store, platform.installation_id);
}

export function getInstallationSecret(
  store: Store,
  installationId: string,
  key: string,
): { id: string; valueEnc: string } | null {
  const row = store.get<{ id: string; value_enc: string }>(
    "SELECT id, value_enc FROM sys_secrets WHERE owner_type = 'installation' AND owner_id = ? AND key = ?",
    installationId,
    key,
  );
  return row ? { id: row.id, valueEnc: row.value_enc } : null;
}

export function upsertInstallationSecret(
  store: Store,
  installationId: string,
  key: string,
  valueEnc: string,
): void {
  const existing = getInstallationSecret(store, installationId, key);
  if (existing) {
    store.run(
      "UPDATE sys_secrets SET value_enc = ?, updated_at = ? WHERE id = ?",
      valueEnc,
      Date.now(),
      existing.id,
    );
    return;
  }
  store.run(
    `INSERT INTO sys_secrets (id, owner_type, owner_id, key, value_enc, created_at, updated_at)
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
 * - `assistant.useTools = false`：一律不帶 skill / tool（例如預設聊天助手）。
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

export function resolveExecutionPlan(
  store: Store,
  workspaceId: string,
  runId: string,
  policyDecision: "allow" | "rewrite" | "deny" = "allow",
  skillSlug?: string,
  assistant?: AssistantRecord | null,
): ExecutionPlan {
  const agent = resolveSlot(store, workspaceId, "agent");
  const ai = resolveSlot(store, workspaceId, "ai");
  const policy = resolveSlot(store, workspaceId, "policy");
  if (!agent) throw Errors.cubeUnavailable("agent 插槽未綁定");
  if (!ai) throw Errors.cubeUnavailable("ai 插槽未綁定");
  if (!policy) throw Errors.cubeUnavailable("policy 插槽未綁定");
  if (agent.status !== "active") throw Errors.installationUnverified("agent");
  if (ai.status !== "active") throw Errors.installationUnverified("ai");
  if (policy.status !== "active") throw Errors.installationUnverified("policy");

  const enabledSkills = listEnabledSkills(store);
  const selectedSkills = selectSkills(enabledSkills, skillSlug, assistant);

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
          systemPrompt: buildAssistantSystemPrompt(assistant),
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
    limits: {
      maxSteps: 8,
      maxTokens: Number(ai.config.maxTokens ?? 8192),
      timeoutMs: Number(agent.version.manifest.limits.timeoutMs ?? 120000),
    },
  };
}
