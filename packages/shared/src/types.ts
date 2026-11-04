export type Role = "system_admin" | "developer" | "guest";

export type CubeType =
  | "db-cube"
  | "ai-cube"
  | "agent-cube"
  | "auth-cube"
  | "policy-cube"
  | "tool-cube";

export type Slot = "ai" | "agent" | "db" | "auth" | "policy";

export interface CubeCapability {
  capability: string;
  version: string;
}

export interface CubeManifest {
  schemaVersion: string;
  id: string;
  name: string;
  version: string;
  type: CubeType;
  apiVersion: string;
  runtime: "worker" | "inline";
  entry?: string;
  configSchema?: string;
  provides: CubeCapability[];
  requires: CubeCapability[];
  permissions: string[];
  secrets: { key: string; required: boolean }[];
  limits: { timeoutMs: number; maxConcurrency: number; memoryMb: number };
  owner?: string;
  license?: string;
  description?: string;
  defaultConfig?: Record<string, unknown>;
}

export interface CubeVersionRecord {
  id: string;
  cubeId: string;
  version: string;
  type: CubeType;
  name: string;
  manifest: CubeManifest;
  zipPath: string;
  checksum: string;
  sizeBytes: number;
  status: "published" | "security_hold" | "deprecated";
  publishedAt: number | null;
  createdAt: number;
}

export interface CubePlanRef {
  id: string;
  version: string;
  checksum: string;
  type: CubeType;
  entry: string | null;
  config: Record<string, unknown>;
}

/** A skill is a platform-level DB record, not a cube. */
export interface SkillPlan {
  id: string;
  slug: string;
  name: string;
  content: string;
}

export interface ExecutionPlan {
  runId: string;
  tenantId: string;
  agent: CubePlanRef;
  ai: CubePlanRef;
  policy: CubePlanRef;
  skills: SkillPlan[];
  limits: {
    maxSteps: number;
    maxTokens: number;
    timeoutMs: number;
  };
}

export interface EnvelopeClaims {
  iss: string;
  aud: string;
  sub: string;
  jti: string;
  iat: number;
  nbf: number;
  exp: number;
  tenant: string;
  keyId: string | null;
  allow: {
    cubes: string[];
    models: string[];
    tools: string[];
  };
  limits: ExecutionPlan["limits"];
  policy: {
    decision: "allow" | "rewrite" | "deny";
    reasons: string[];
    auditId: string;
    planHash: string;
  };
}

export type RunEvent =
  | { type: "run.started"; runId: string; agent: string; model: string }
  | { type: "message.delta"; delta: string }
  | { type: "tool.started"; tool: string; argsSummary?: string }
  | { type: "tool.completed"; tool: string; ok: boolean }
  | { type: "usage"; promptTokens: number; completionTokens: number }
  | { type: "run.completed"; finishReason: string; latencyMs: number }
  | { type: "run.failed"; code: string; message: string };

export interface SessionUser {
  id: string;
  email: string;
  displayName: string;
  role: Role;
  status: "active" | "suspended";
  workspaceId: string | null;
  workspaceSlug: string | null;
}

export interface BindingRecord {
  id: string;
  scope: "platform" | "workspace";
  scopeKey: string;
  workspaceId: string | null;
  slot: string;
  installationId: string;
  locked: boolean;
  priority: number;
}

export interface InstallationRecord {
  id: string;
  workspaceId: string | null;
  cubeVersionId: string;
  config: Record<string, unknown>;
  status: "active" | "disabled" | "quarantined";
  isolationLevel: "worker" | "subprocess" | "container";
  version: CubeVersionRecord;
}
