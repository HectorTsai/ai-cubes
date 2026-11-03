import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { CubeManifest, CubeType, CubeVersionRecord, ExecutionPlan } from "@cubeforge/shared";
import type { Store } from "./db";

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
  status: "active" | "disabled" | "quarantined";
  isolation_level: "worker" | "subprocess" | "container";
  created_at: number;
}

export interface BindingRow {
  id: string;
  scope: "platform" | "workspace";
  scope_key: string;
  workspace_id: string | null;
  slot: string;
  installation_id: string;
  locked: number;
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
  },
): InstallationRow {
  const id = `inst_${Math.random().toString(36).slice(2, 12)}`;
  store.run(
    `INSERT INTO sys_cube_installations
      (id, workspace_id, cube_version_id, config_json, status, isolation_level, created_at)
     VALUES (?, ?, ?, ?, 'active', ?, ?)`,
    id,
    input.workspaceId,
    input.versionId,
    JSON.stringify(input.config ?? {}),
    input.isolationLevel ?? "worker",
    Date.now(),
  );
  return store.get<InstallationRow>(
    "SELECT * FROM sys_cube_installations WHERE id = ?",
    id,
  )!;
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
    installationId: string;
    locked?: boolean;
  },
): BindingRow {
  const scopeKey = input.scope === "platform" ? "platform" : `workspace:${input.workspaceId}`;
  const id = `bnd_${Math.random().toString(36).slice(2, 12)}`;
  store.run(
    `INSERT INTO sys_bindings
      (id, scope, scope_key, workspace_id, slot, installation_id, locked, priority, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)
     ON CONFLICT(scope_key, slot) DO UPDATE SET
       installation_id = excluded.installation_id,
       locked = excluded.locked`,
    id,
    input.scope,
    scopeKey,
    input.workspaceId ?? null,
    input.slot,
    input.installationId,
    input.locked ? 1 : 0,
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

export function resolveSlot(
  store: Store,
  workspaceId: string,
  slot: string,
): InstallationView | null {
  const platform = getPlatformBinding(store, slot);
  if (platform && platform.locked) {
    return getInstallation(store, platform.installation_id);
  }
  const workspace = getWorkspaceBinding(store, workspaceId, slot);
  if (workspace) {
    const installation = getInstallation(store, workspace.installation_id);
    if (installation && installation.workspaceId === workspaceId) return installation;
  }
  if (platform) return getInstallation(store, platform.installation_id);
  return null;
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

export function resolveExecutionPlan(
  store: Store,
  workspaceId: string,
  runId: string,
  cubesDir: string,
  policyDecision: "allow" | "rewrite" | "deny" = "allow",
): ExecutionPlan {
  const agent = resolveSlot(store, workspaceId, "agent");
  const ai = resolveSlot(store, workspaceId, "ai");
  const policy = resolveSlot(store, workspaceId, "policy");
  const skill = resolveSlot(store, workspaceId, "skill");
  if (!agent || agent.status !== "active") throw new Error("agent cube unavailable");
  if (!ai || ai.status !== "active") throw new Error("ai cube unavailable");
  if (!policy) throw new Error("policy cube unavailable");
  if (!skill) throw new Error("skill cube unavailable");

  const skillDir = join(cubesDir, skill.version.cubeId, skill.version.version);
  const skillMdPath = join(skillDir, "SKILL.md");
  let skillContent = "";
  try {
    skillContent = readFileSync(skillMdPath, "utf8");
  } catch {
    skillContent = `# ${skill.version.name}\n\nYou are a helpful assistant.`;
  }

  const agentEntry = agent.version.manifest.entry ?? null;
  const aiEntry = ai.version.manifest.entry ?? null;
  const policyEntry = policy.version.manifest.entry ?? null;

  return {
    runId,
    tenantId: workspaceId,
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
    skill: {
      id: skill.version.cubeId,
      version: skill.version.version,
      checksum: skill.version.checksum,
      title: skill.version.name,
      content: skillContent,
    },
    limits: {
      maxSteps: 8,
      maxTokens: Number(ai.config.maxTokens ?? 8192),
      timeoutMs: Number(agent.version.manifest.limits.timeoutMs ?? 120000),
    },
  };
}
