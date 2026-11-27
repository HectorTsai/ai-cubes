import { Errors } from "@aicubes/shared";
import type {
  BindingMode,
  CubeManifest,
  DeveloperAccess,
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
  cube_version_id: string;
  config_json: string;
  status: InstallationStatus;
  isolation_level: "worker" | "subprocess" | "container";
  verified_at: number | null;
  created_at: number;
}

/**
 * 插槽的綁定。**沒有 `workspace_id`**：這個 store 就是那一個工作區。
 *
 * `developer_access` 只有系統工作區那一列有意義（見 `resolveSlot()`）。
 */
export interface BindingRow {
  slot: string;
  installation_id: string | null;
  binding_mode: BindingMode;
  developer_access: DeveloperAccess;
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
 * `system` 由呼叫端說明「這個 store 是不是系統工作區的那一個」，因為那是
 * **系統庫**才知道的事（`workspaces.kind`），工作區庫自己看不出來。
 */
export async function setBinding(
  store: PlatformStore,
  input: {
    slot: string;
    installationId?: string | null;
    bindingMode?: BindingMode;
    developerAccess?: DeveloperAccess;
  },
  options: { system: boolean },
): Promise<BindingRow> {
  const bindingMode: BindingMode = input.bindingMode ?? "bound";
  // 沒指定政策時的預設值（2026-11-26）：可繼承的系統插槽＝`fallback`（開發者開箱
  // 就能繼承，自己綁就蓋掉），其餘一律 `off`。不可繼承的插槽（`db`／`store`／
  // `auth`／`schedule`）本來就只准自己綁 —— 預設值不能讓它們意外外借。
  const inheritable = options.system ? await isSlotInheritable(store, input.slot) : false;
  const developerAccess: DeveloperAccess =
    input.developerAccess ?? (options.system && inheritable ? "fallback" : "off");

  if (bindingMode === "bound" && !input.installationId) {
    throw Errors.badRequest("bindingMode = bound 時必須指定 installationId");
  }
  if (bindingMode !== "bound" && input.installationId) {
    throw Errors.badRequest("只有 bindingMode = bound 才能指定 installationId");
  }

  if (options.system) {
    // 可不可以開放給開發者由插槽定義決定（`slots.inheritable`）。查不到
    // 定義的插槽一律不行 —— 繼承是特許，`db`／`store`／`auth` 這類開發者
    // 必須自備的插槽永遠不開放（規劃書 §4.1）。
    if (developerAccess !== "off" && !inheritable) {
      throw Errors.badRequest(`${input.slot} 插槽不可開放給開發者工作區`);
    }
  } else if (developerAccess !== "off") {
    throw Errors.badRequest("開發者政策只能設定在系統工作區的綁定上");
  }

  const existing = await getBinding(store, input.slot);
  if (existing) {
    await store.run(
      `UPDATE bindings
          SET installation_id = ?, binding_mode = ?, developer_access = ?
        WHERE slot = ?`,
      input.installationId ?? null,
      bindingMode,
      developerAccess,
      input.slot,
    );
  } else {
    await store.run(
      `INSERT INTO bindings
        (slot, installation_id, binding_mode, developer_access, priority, created_at)
       VALUES (?, ?, ?, ?, 0, ?)`,
      input.slot,
      input.installationId ?? null,
      bindingMode,
      developerAccess,
      Date.now(),
    );
  }
  return (await getBinding(store, input.slot))!;
}

/**
 * 刪掉一條綁定。
 *
 * 與「寫 `binding_mode = 'none'`」不同：刪掉＝恢復繼承（往上找系統工作區），
 * `none` ＝我明確不要，連繼承都不找（見 `docs/規格草案-工作區資料庫.md` §4.1）。
 */
export async function deleteBinding(store: PlatformStore, slot: string): Promise<void> {
  await store.run("DELETE FROM bindings WHERE slot = ?", slot);
}

/**
 * 解析一個插槽該用哪一顆（平台規劃書 §4.5；跨庫版本見
 * `docs/規格草案-工作區資料庫.md` §4.1）。
 *
 * - `source = "own"`：本地綁定（開發者自己綁的／系統工作區自己的）
 * - `source = "inherited"`：系統工作區那一顆（`fallback` 或 `only`）
 * - `source = "blocked"`：本地寫了 `none`，明確拒絕
 * - `source = "none"`：什麼都沒有
 */
export interface SlotResolution {
  installation: InstallationView | null;
  source: "own" | "inherited" | "blocked" | "none";
  /** 系統綁定上的政策（`isSystem` 時＝自己那一條）。`null` ＝系統沒綁這個插槽。 */
  systemBinding: BindingRow | null;
  inheritable: boolean;
}

export async function resolveSlotDetail(
  store: PlatformStore,
  slot: string,
  resolver: SlotResolver,
): Promise<SlotResolution> {
  const inheritable = await isSlotInheritable(store, slot);
  if (slot === "db") {
    // 特例：`db` 的答案在系統庫（`workspaces.db`），不在這個庫裡。
    return {
      installation: resolver.db,
      source: resolver.db ? "own" : "none",
      systemBinding: null,
      inheritable: false,
    };
  }
  const systemBinding = resolver.isSystem
    ? await getBinding(store, slot)
    : await getBinding(resolver.systemStore, slot);

  // 0. 系統指定「只能用我這一顆」：開發者連自綁都不准，直接用系統的。
  if (
    !resolver.isSystem &&
    inheritable &&
    systemBinding?.developer_access === "only" &&
    systemBinding.binding_mode === "bound" &&
    systemBinding.installation_id
  ) {
    return {
      installation: await getInstallation(resolver.systemStore, systemBinding.installation_id),
      source: "inherited",
      systemBinding,
      inheritable,
    };
  }

  // 1. 本地這一條。
  const own = resolver.isSystem ? systemBinding : await getBinding(store, slot);
  if (own) {
    if (own.binding_mode === "none") {
      return { installation: null, source: "blocked", systemBinding, inheritable };
    }
    if (own.installation_id) {
      return {
        installation: await getInstallation(store, own.installation_id),
        source: "own",
        systemBinding,
        inheritable,
      };
    }
  }

  // 2. 不可繼承的插槽到此為止（含「插槽定義不存在」）。
  if (resolver.isSystem || !inheritable) {
    return { installation: null, source: "none", systemBinding, inheritable };
  }

  // 3. `fallback` 才繼承；`off` 不外借（對方得自己綁）。
  if (
    !systemBinding ||
    systemBinding.binding_mode !== "bound" ||
    systemBinding.developer_access !== "fallback" ||
    !systemBinding.installation_id
  ) {
    return { installation: null, source: "none", systemBinding, inheritable };
  }
  return {
    installation: await getInstallation(resolver.systemStore, systemBinding.installation_id),
    source: "inherited",
    systemBinding,
    inheritable,
  };
}

/**
 * 系統工作區（＝平台）與「現在這個工作區」的關係。
 *
 * 這三件事只有**系統庫**答得出來，所以由應用層算好再傳進來：
 * 工作區庫裡沒有 `workspaces` 這張表，它也不該有。
 */
export interface SlotResolver {
  /** 這個 store 就是系統工作區（＝平台本身）的那一個。 */
  isSystem: boolean;
  /** 系統工作區的 store（`isSystem` 時等於自己）。繼承要跨庫讀它。 */
  systemStore: PlatformStore;
  /**
   * `db` 插槽的安裝。
   *
   * **這一條永遠不在工作區庫裡**：`bindings` 指著的安裝要先開那個庫才讀得到，
   * 而「去哪個庫」正是 `db` 插槽要回答的問題（循環）。所以 `db` 的綁定就是
   * 系統庫的 `workspaces.db`，由應用層翻成一個 `InstallationView` 傳進來
   * （`docs/規格草案-工作區資料庫.md` §3）。
   */
  db: InstallationView | null;
}

export async function resolveSlot(
  store: PlatformStore,
  slot: string,
  resolver: SlotResolver,
): Promise<InstallationView | null> {
  return (await resolveSlotDetail(store, slot, resolver)).installation;
}

/**
 * 綁定前的政策關卡：系統工作區指定 `only` 的插槽，開發者不得自綁。
 *
 * 錯誤碼刻意與「能力不符」分開：這是規則，不是這顆 Cube 的問題。
 */
export async function assertCanBind(
  store: PlatformStore,
  slot: string,
  resolver: SlotResolver,
): Promise<void> {
  if (resolver.isSystem) return;
  const systemBinding = await getBinding(resolver.systemStore, slot);
  if (systemBinding?.developer_access === "only" && (await isSlotInheritable(store, slot))) {
    throw Errors.badRequest(`${slot} 插槽由系統指定，開發者不可自行綁定`);
  }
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
  resolver: SlotResolver,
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
  const agent = await resolveSlot(store, "agent", resolver);
  const ai = await resolveSlot(store, "ai", resolver);
  const policy = await resolveSlot(store, "policy", resolver);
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
