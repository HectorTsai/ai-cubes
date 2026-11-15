export type Role = "system_admin" | "developer" | "guest";

/** 內建 Cube 類型；僅作為 autocomplete 與內建邏輯使用，不是白名單。 */
export const CORE_CUBE_TYPES = [
  "db-cube",
  "ai-cube",
  "agent-cube",
  "auth-cube",
  "policy-cube",
  "store-cube",
  "marketplace-cube",
  "tool-cube",
] as const;

export type CoreCubeType = (typeof CORE_CUBE_TYPES)[number];

/**
 * 開放式類型：任何 `<slot>-cube` 都是合法 CubeType，
 * 例如 sandbox-cube、backup-cube、comms-cube。
 */
export type CubeType = CoreCubeType | `${string}-cube`;

export function isCoreCubeType(type: string): type is CoreCubeType {
  return (CORE_CUBE_TYPES as readonly string[]).includes(type);
}

/** 七大核心插槽，不可刪除。 */
export const CORE_SLOTS = [
  "marketplace",
  "ai",
  "agent",
  "policy",
  "db",
  "store",
  "auth",
] as const;

export type CoreSlot = (typeof CORE_SLOTS)[number];

/** 核心插槽 + 市集下載的選配插槽（如 sandbox、backup、comms）。 */
export type Slot = CoreSlot | (string & {});

/** 永遠不得由平台 L1 繼承的插槽：開發者必須自備。 */
export const NON_INHERITABLE_SLOTS: readonly string[] = ["db", "store", "auth"];

/** 平台 L1 允許開放的插槽。 */
export const INHERITABLE_SLOTS: readonly string[] = ["marketplace", "ai", "agent", "policy"];

export function isCoreSlot(slot: string): slot is CoreSlot {
  return (CORE_SLOTS as readonly string[]).includes(slot);
}

/** bound = 明確綁定；inherit = 交還上層；none = 拒絕繼承（阻斷 fallback）。 */
export type BindingMode = "bound" | "inherit" | "none";

export type InstallationStatus = "unverified" | "active" | "disabled" | "quarantined";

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
  /**
   * 本次執行使用的 Assistant（規劃書 §8.1）。`systemPrompt` 已含領域守門與安全規則，
   * 由內部區放在所有 system 訊息最前面。
   */
  assistant: { slug: string; name: string; systemPrompt: string } | null;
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
  installationId: string | null;
  bindingMode: BindingMode;
  allowInherit: boolean;
  priority: number;
}

export interface InstallationRecord {
  id: string;
  workspaceId: string | null;
  cubeVersionId: string;
  config: Record<string, unknown>;
  status: InstallationStatus;
  isolationLevel: "worker" | "subprocess" | "container";
  version: CubeVersionRecord;
}

/** marketplace cube 的契約邊界：只負責列表與下載，不碰 System DB。 */
/**
 * 市集條目的資源種類（規劃書 §8.3）。
 *
 * Cube 是壓縮檔（`cube.json` + entry）；Skill / Assistant 不是 Cube（規劃書 §2），
 * 以 JSON 形式隨市集發佈，由 Kernel 分流寫入 `sys_skills` / `sys_assistants`。
 */
export type MarketplaceResourceKind = "cube" | "skill" | "assistant";

export interface MarketplaceCubeEntry {
  id: string;
  name: string;
  version: string;
  /** Cube 用 `<slot>-cube`；Skill / Assistant 資源用 `skill` / `assistant`。 */
  type: CubeType | "skill" | "assistant";
  /** 省略時視為 `cube`，維持舊市集相容。 */
  kind?: MarketplaceResourceKind;
  description?: string;
  sizeBytes?: number;
  checksum?: string;
}

export interface MarketplaceCubeContract {
  listCubes(): Promise<MarketplaceCubeEntry[]>;
  fetchCube(id: string): Promise<Uint8Array>;
}
