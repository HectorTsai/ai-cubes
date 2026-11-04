import type { Store } from "@cubeforge/kernel";
import {
  createInstallation,
  createUser,
  encryptSecret,
  ensureJwtKey,
  hashPassword,
  listCubeVersions,
  markBootstrapComplete,
  provisionSharedDb,
  seedDefaultSkill,
  seedSharedData,
  setBinding,
  upsertInstallationSecret,
  writeAudit,
  type Paths,
} from "@cubeforge/kernel";
import { seedOfficialCubes } from "@cubeforge/cube-loader";
import type { CubeVersionRecord, Role } from "@cubeforge/shared";
import type { Deps } from "../config";

const SLOT_BY_TYPE: Record<string, string> = {
  "ai-cube": "ai",
  "agent-cube": "agent",
  "db-cube": "db",
  "auth-cube": "auth",
  "policy-cube": "policy",
};

const OFFICIAL_ORDER = [
  "official.db.sqlite",
  "official.auth.local",
  "official.ai.openai-compatible",
  "official.agent.react",
  "official.policy.basic",
];

export function findPublishedVersion(store: Store, cubeId: string): CubeVersionRecord | null {
  const versions = listCubeVersions(store, { status: "published" });
  return versions.find((version) => version.cubeId === cubeId) ?? null;
}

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

export interface BootstrapInput {
  displayName: string;
  email: string;
  password: string;
  openaiBaseUrl: string;
  openaiModel: string;
  openaiApiKey: string;
}

export async function bootstrapPlatform(deps: Deps, input: BootstrapInput) {
  const { store, config } = deps;

  const passwordHash = await hashPassword(input.password);
  const admin = createUser(store, {
    email: input.email,
    displayName: input.displayName,
    passwordHash,
    role: "system_admin" as Role,
  });

  provisionSharedDb(config.paths);
  seedSharedData(config.paths);
  seedDefaultSkill(store, admin.id);

  const seeded = seedOfficialCubes(store, config.paths, config.paths.root);

  const versions = OFFICIAL_ORDER.map((cubeId) => findPublishedVersion(store, cubeId)).filter(
    (version): version is CubeVersionRecord => Boolean(version),
  );

  const aiConfig = {
    baseUrl: input.openaiBaseUrl,
    model: input.openaiModel,
    temperature: 0.7,
    maxTokens: 4096,
  };

  let aiInstallationId: string | null = null;
  for (const version of versions) {
    const slot = SLOT_BY_TYPE[version.type];
    if (!slot) continue;
    const installationId = ensurePlatformInstallation(
      deps,
      version,
      version.type === "ai-cube" ? aiConfig : {},
    );
    if (version.type === "ai-cube") aiInstallationId = installationId;
    setBinding(store, {
      scope: "platform",
      slot,
      installationId,
      locked: false,
    });
  }

  if (aiInstallationId && input.openaiApiKey.trim()) {
    upsertInstallationSecret(
      store,
      aiInstallationId,
      "OPENAI_API_KEY",
      encryptSecret(input.openaiApiKey.trim(), config.masterKey),
    );
  }

  await ensureJwtKey(store, config.masterKey, config.paths.jwtPublicPem);

  const nodeExists = store.get<{ id: string }>(
    "SELECT id FROM sys_agent_nodes WHERE id = ?",
    config.nodeId,
  );
  if (!nodeExists) {
    store.run(
      `INSERT INTO sys_agent_nodes (id, name, base_url, status, created_at)
       VALUES (?, ?, ?, 'active', ?)`,
      config.nodeId,
      config.nodeId,
      config.agentUrl,
      Date.now(),
    );
  }

  markBootstrapComplete(store);
  writeAudit(store, {
    actorType: "system",
    actorId: admin.id,
    action: "platform.bootstrap",
    result: "ok",
    detail: {
      installed: seeded.installed.map((cube) => `${cube.cubeId}@${cube.version}`),
      skipped: seeded.skipped.map((cube) => `${cube.cubeId}@${cube.version}`),
      slots: versions.map((version) => version.type),
    },
  });

  return { admin, versions };
}
