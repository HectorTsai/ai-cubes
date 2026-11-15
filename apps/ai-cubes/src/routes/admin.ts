import { Hono } from "hono";
import {
  clearPageAssistant,
  createAssistant,
  createSkill,
  cubeHealth,
  deleteAssistant,
  encryptSecret,
  errorCodeBreakdown,
  getAssistant,
  getCubeVersion,
  getInstallation,
  getInstallationSecret,
  getPlatformBinding,
  getSkill,
  isBootstrapComplete,
  listAssistants,
  listAudit,
  listCubeVersions,
  listInstallations,
  listPageAssistants,
  listSkills,
  recentRuns,
  setAssistantEnabled,
  setBinding,
  setPageAssistant,
  setSkillEnabled,
  updateAssistant,
  updateSkill,
  upsertInstallationSecret,
  verifyAgainstScope,
  verifyBoundScope,
  writeAudit,
} from "@aicubes/kernel";
import { installCubeFromZip } from "@aicubes/cube-loader";
import type { BindingRow, InstallationView } from "@aicubes/kernel";
import type { CubeVersionRecord, MarketplaceCubeEntry } from "@aicubes/shared";
import { AppError, Errors, assistantSchema, pageAssistantSchema, skillSchema } from "@aicubes/shared";
import type { Deps } from "../config";
import type { AppEnv } from "../middleware/session";
import { requireAdmin } from "../middleware/session";
import { ensurePlatformInstallation, isPlatformReady, slotStatuses } from "../services/bootstrap";
import { downloadMarketplaceEntry, loadMarketplace } from "../services/marketplace";
import { assertQuota, cleanupUnusedVersions, deleteVersion, isVersionBound, quotaBytes, usedBytes } from "../services/storage";
import {
  adminAiPage,
  adminAssistantEditPage,
  adminAssistantsPage,
  adminAuditPage,
  adminBindingsPage,
  adminCubesPage,
  adminDashboard,
  adminMarketplacePage,
  adminSettingsPage,
  adminSkillEditPage,
  adminSkillsPage,
  adminUsersPage,
} from "../views/admin";

/** 解析 Assistant 表單（checkbox 多值要用 FormData.getAll）。 */
function parseAssistantForm(form: FormData) {
  const get = (key: string) => String(form.get(key) ?? "");
  return {
    slug: get("slug").trim(),
    name: get("name").trim(),
    description: get("description").trim(),
    systemPrompt: get("systemPrompt"),
    scopeDescription: get("scopeDescription"),
    outOfScopeReply: get("outOfScopeReply"),
    skillSlugs: form.getAll("skillSlugs").map(String).filter(Boolean),
    useTools: get("useTools") === "1",
    allowedModalities: form.getAll("allowedModalities").map(String),
    maxInputBytes: Number(get("maxInputBytes") || 32768),
    maxMessages: Number(get("maxMessages") || 32),
    enabled: get("enabled") === "1",
  };
}

const SLOT_TYPES: Record<string, string> = {
  marketplace: "marketplace-cube",
  ai: "ai-cube",
  agent: "agent-cube",
  policy: "policy-cube",
  db: "db-cube",
  store: "store-cube",
  auth: "auth-cube",
};

function count(store: Deps["store"], sql: string, ...params: unknown[]): number {
  return Number(store.get<{ n: number }>(sql, ...params)?.n ?? 0);
}

function readConfig(value: unknown): Record<string, unknown> {
  if (typeof value !== "string" || !value.trim()) return {};
  try {
    const parsed = JSON.parse(value);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // ignore
  }
  throw Errors.bindingInvalidConfig();
}

function skillFromBody(body: Record<string, string | File>) {
  const parsed = skillSchema.safeParse({
    slug: String(body.slug ?? "").trim(),
    name: String(body.name ?? "").trim(),
    description: String(body.description ?? "").trim(),
    content: String(body.content ?? ""),
    enabled: body.enabled === "1",
  });
  if (!parsed.success) {
    throw Errors.badRequest(parsed.error.issues[0]?.message ?? "Skill 資料不正確");
  }
  return parsed.data;
}

function publishedVersionOrThrow(deps: Deps, versionId: string): CubeVersionRecord {
  const version = getCubeVersion(deps.store, versionId);
  if (!version || version.status !== "published") throw Errors.notFound("Cube 版本不存在");
  return version;
}

export function adminRoutes(deps: Deps) {
  const router = new Hono<AppEnv>();

  router.get("/admin", (c) => {
    if (!isBootstrapComplete(deps.store)) return c.redirect("/setup");
    const user = requireAdmin(c);
    return c.html(
      adminDashboard({
        user,
        stats: {
          users: count(deps.store, "SELECT COUNT(*) AS n FROM sys_users"),
          workspaces: count(deps.store, "SELECT COUNT(*) AS n FROM sys_workspaces"),
          cubes: count(
            deps.store,
            "SELECT COUNT(*) AS n FROM sys_cube_versions WHERE status = 'published'",
          ),
          runs: count(deps.store, "SELECT COUNT(*) AS n FROM sys_runs"),
        },
        runs: recentRuns(deps.store, undefined, 8),
        slots: slotStatuses(deps.store),
        ready: isPlatformReady(deps.store),
        health: cubeHealth(deps.store),
        errors: errorCodeBreakdown(deps.store),
      }),
    );
  });

  router.get("/admin/users", (c) => {
    const user = requireAdmin(c);
    const users = deps.store.all<{
      id: string;
      email: string;
      display_name: string;
      role: string;
      status: string;
      created_at: number;
      last_login_at: number | null;
      workspace_slug: string | null;
    }>(
      `SELECT u.id, u.email, u.display_name, u.role, u.status, u.created_at, u.last_login_at,
              w.slug AS workspace_slug
         FROM sys_users u
         LEFT JOIN sys_workspaces w ON w.owner_id = u.id
        ORDER BY u.created_at DESC`,
    );
    return c.html(adminUsersPage({ user, users }));
  });

  router.post("/admin/users/:id/status", async (c) => {
    const user = requireAdmin(c);
    const body = await c.req.parseBody();
    const status = String(body.status ?? "");
    if (status !== "active" && status !== "suspended") throw Errors.badRequest("狀態不正確");
    const target = deps.store.get<{ id: string; role: string }>(
      "SELECT id, role FROM sys_users WHERE id = ?",
      c.req.param("id"),
    );
    if (!target) throw Errors.notFound("使用者不存在");
    if (target.role === "system_admin" && status === "suspended") {
      throw Errors.forbidden("不能停權系統管理員");
    }
    deps.store.run("UPDATE sys_users SET status = ? WHERE id = ?", status, target.id);
    writeAudit(deps.store, {
      actorType: "user",
      actorId: user.id,
      action: "user.status",
      resource: target.id,
      result: "ok",
      detail: { status },
    });
    return c.redirect("/admin/users");
  });

  router.get("/admin/cubes", (c) => {
    const user = requireAdmin(c);
    const versions = listCubeVersions(deps.store);
    return c.html(
      adminCubesPage({
        user,
        versions,
        installed: listInstallations(deps.store, null),
        boundVersionIds: versions
          .filter((version) => isVersionBound(deps.store, version.id))
          .map((version) => version.id),
        ok: c.req.query("ok") ?? null,
        error: c.req.query("error") ?? null,
      }),
    );
  });

  router.post("/admin/cubes/upload", async (c) => {
    const user = requireAdmin(c);
    let body: Record<string, string | File>;
    try {
      body = (await c.req.parseBody()) as Record<string, string | File>;
    } catch (error) {
      return c.redirect(`/admin/cubes?error=${encodeURIComponent((error as Error).message)}`);
    }
    const file = body.package;
    if (!file || typeof file === "string") {
      return c.redirect(`/admin/cubes?error=${encodeURIComponent("請選擇 zip 檔案")}`);
    }
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      assertQuota(deps.store, bytes.byteLength);
      const version = installCubeFromZip(deps.store, deps.config.paths, bytes, {
        status: "published",
      });
      writeAudit(deps.store, {
        actorType: "user",
        actorId: user.id,
        action: "cube.upload",
        resource: `${version.cubeId}@${version.version}`,
        result: "ok",
        detail: { checksum: version.checksum },
      });
      return c.redirect(
        `/admin/cubes?ok=${encodeURIComponent(`已發布 ${version.cubeId}@${version.version}`)}`,
      );
    } catch (error) {
      return c.redirect(`/admin/cubes?error=${encodeURIComponent((error as Error).message)}`);
    }
  });

  router.post("/admin/cubes/:id/status", async (c) => {
    const user = requireAdmin(c);
    const body = await c.req.parseBody();
    const status = String(body.status ?? "");
    if (status !== "published" && status !== "security_hold" && status !== "deprecated") {
      throw Errors.badRequest("狀態不正確");
    }
    const version = getCubeVersion(deps.store, c.req.param("id"));
    if (!version) throw Errors.notFound("Cube 版本不存在");
    deps.store.run("UPDATE sys_cube_versions SET status = ? WHERE id = ?", status, version.id);
    writeAudit(deps.store, {
      actorType: "user",
      actorId: user.id,
      action: "cube.status",
      resource: `${version.cubeId}@${version.version}`,
      result: "ok",
      detail: { status },
    });
    return c.redirect("/admin/cubes");
  });

  router.post("/admin/cubes/:id/delete", (c) => {
    const user = requireAdmin(c);
    const version = getCubeVersion(deps.store, c.req.param("id"));
    if (!version) throw Errors.notFound("Cube 版本不存在");
    const ref = `${version.cubeId}@${version.version}`;
    try {
      deleteVersion(deps, version.id);
    } catch (error) {
      const message = error instanceof AppError ? error.message : (error as Error).message;
      return c.redirect(`/admin/cubes?error=${encodeURIComponent(message)}`);
    }
    writeAudit(deps.store, {
      actorType: "user",
      actorId: user.id,
      action: "cube.delete",
      resource: ref,
      result: "ok",
      detail: { sizeBytes: version.sizeBytes },
    });
    return c.redirect(`/admin/cubes?ok=${encodeURIComponent(`已刪除 ${ref}`)}`);
  });

  router.get("/admin/bindings", (c) => {
    const user = requireAdmin(c);
    const bindings = deps.store.all<BindingRow>(
      "SELECT * FROM sys_bindings WHERE scope = 'platform' ORDER BY slot",
    );
    return c.html(
      adminBindingsPage({
        user,
        versions: listCubeVersions(deps.store, { status: "published" }),
        installations: listInstallations(deps.store, null),
        bindings,
        platform: Object.keys(SLOT_TYPES).map((slot) => {
          const binding = getPlatformBinding(deps.store, slot);
          return {
            slot,
            installation: binding?.installation_id
              ? getInstallation(deps.store, binding.installation_id)
              : null,
            allowInherit: Boolean(binding?.allow_inherit),
          };
        }),
        ok: c.req.query("ok") ?? null,
        error: c.req.query("error") ?? null,
      }),
    );
  });

  router.post("/admin/bindings/:slot", async (c) => {
    const user = requireAdmin(c);
    const slot = c.req.param("slot");
    const type = SLOT_TYPES[slot];
    if (!type) throw Errors.notFound("插槽不存在");
    const body = await c.req.parseBody();
    const versionId = String(body.versionId ?? "").trim();
    if (!versionId) {
      deps.store.run("DELETE FROM sys_bindings WHERE scope_key = 'platform' AND slot = ?", slot);
      return c.redirect("/admin/bindings");
    }
    const version = publishedVersionOrThrow(deps, versionId);
    if (version.type !== type) throw Errors.badRequest("選擇的 Cube 版本不適用於此插槽");
    const config = readConfig(body.config);
    // 綁定即驗證：先在記憶體以候選 installation 驗證契約，失敗不動既有綁定。
    const candidate: InstallationView = {
      id: "pending",
      workspaceId: null,
      cubeVersionId: version.id,
      config,
      status: "unverified",
      isolationLevel: "worker",
      version,
    };
    const check = verifyAgainstScope(deps.store, candidate, null);
    if (!check.ok) {
      writeAudit(deps.store, {
        actorType: "user",
        actorId: user.id,
        action: "binding.platform.update",
        resource: slot,
        result: "error",
        detail: { slot, cubeId: version.cubeId, cubeVersion: version.version },
      });
      return c.redirect(
        `/admin/bindings?error=${encodeURIComponent(
          `契約驗證未通過，已保留原有綁定：${check.reasons.join("；")}`,
        )}`,
      );
    }
    const installationId = ensurePlatformInstallation(deps, version, config);
    setBinding(deps.store, {
      scope: "platform",
      slot,
      installationId,
      allowInherit: body.allowInherit === "1",
    });
    // 新綁定的 provider 可能讓先前 unverified 的插槽通過，重新驗證整個 scope。
    const results = verifyBoundScope(deps.store, null);
    const failed = results.filter((result) => !result.ok);
    writeAudit(deps.store, {
      actorType: "user",
      actorId: user.id,
      action: "binding.platform.update",
      resource: slot,
      result: failed.length === 0 ? "ok" : "error",
      detail: { slot, cubeId: version.cubeId, cubeVersion: version.version },
    });
    if (failed.length > 0) {
      return c.redirect(
        `/admin/bindings?error=${encodeURIComponent(
          `已綁定但契約驗證未通過：${failed.flatMap((item) => item.reasons).join("；")}`,
        )}`,
      );
    }
    return c.redirect("/admin/bindings?ok=綁定完成，契約驗證通過");
  });

  router.get("/admin/marketplace", async (c) => {
    const user = requireAdmin(c);
    let error: string | null = c.req.query("error") ?? null;
    const loaded = await loadMarketplace(deps);
    let entries: MarketplaceCubeEntry[] = [];
    if (loaded) {
      try {
        entries = await loaded.cube.listCubes();
      } catch (cause) {
        error = `讀取市集清單失敗：${(cause as Error).message}`;
      }
    }
    const installedRefs = listCubeVersions(deps.store).map(
      (version) => `${version.cubeId}@${version.version}`,
    );
    return c.html(
      adminMarketplacePage({
        user,
        available: Boolean(loaded),
        entries,
        installedRefs,
        ok: c.req.query("ok") ?? null,
        error,
      }),
    );
  });

  router.post("/admin/marketplace/:id/download", async (c) => {
    const user = requireAdmin(c);
    const loaded = await loadMarketplace(deps);
    if (!loaded) throw Errors.badRequest("尚未綁定可用的 marketplace Cube");
    const cubeId = c.req.param("id");
    try {
      const entries = await loaded.cube.listCubes();
      const entry = entries.find((candidate) => candidate.id === cubeId);
      if (!entry) throw Errors.notFound("市集沒有此項目");
      const outcome = await downloadMarketplaceEntry(deps, loaded, entry);
      writeAudit(deps.store, {
        actorType: "user",
        actorId: user.id,
        action: "marketplace.download",
        resource: `${entry.id}@${entry.version}`,
        result: "ok",
        detail: { cubeId: entry.id, cubeVersion: entry.version },
      });
      const message =
        (entry.kind ?? "cube") === "cube"
          ? outcome.created
            ? `已下載 ${outcome.ref}，綁定時才會驗證契約`
            : `${outcome.ref} 已存在，略過下載`
          : outcome.created
            ? `已安裝 ${outcome.kind}：${outcome.ref}`
            : `已更新 ${outcome.kind}：${outcome.ref}`;
      return c.redirect(`/admin/marketplace?ok=${encodeURIComponent(message)}`);
    } catch (cause) {
      const message = cause instanceof AppError ? cause.message : (cause as Error).message;
      writeAudit(deps.store, {
        actorType: "user",
        actorId: user.id,
        action: "marketplace.download",
        resource: cubeId,
        result: "error",
        detail: { errorCode: cause instanceof AppError ? cause.code : "cube.invalid_zip" },
      });
      return c.redirect(
        `/admin/marketplace?error=${encodeURIComponent(`下載失敗：${message}`)}`,
      );
    }
  });

  router.get("/admin/ai", (c) => {
    const user = requireAdmin(c);
    const binding = getPlatformBinding(deps.store, "ai");
    const installation =
      binding?.installation_id ? getInstallation(deps.store, binding.installation_id) : null;
    const hasSecret = Boolean(
      installation && getInstallationSecret(deps.store, installation.id, "OPENAI_API_KEY"),
    );
    return c.html(
      adminAiPage({
        user,
        installation,
        hasSecret,
        ok: c.req.query("ok") ?? null,
        error: c.req.query("error") ?? null,
      }),
    );
  });

  router.post("/admin/ai", async (c) => {
    const user = requireAdmin(c);
    const binding = getPlatformBinding(deps.store, "ai");
    if (!binding?.installation_id) throw Errors.notFound("平台尚未綁定 AI Cube");
    const body = await c.req.parseBody();
    const current = getInstallation(deps.store, binding.installation_id);
    if (!current) throw Errors.notFound("AI 安裝不存在");
    const config = {
      ...current.config,
      baseUrl: String(body.baseUrl ?? "").trim(),
      model: String(body.model ?? "").trim(),
      temperature: Number(body.temperature ?? 0.7),
      maxTokens: Number(body.maxTokens ?? 4096),
    };
    if (!config.baseUrl || !config.model) throw Errors.badRequest("Base URL 與 Model 必填");
    deps.store.run(
      "UPDATE sys_cube_installations SET config_json = ? WHERE id = ?",
      JSON.stringify(config),
      current.id,
    );
    const apiKey = String(body.apiKey ?? "").trim();
    if (apiKey) {
      upsertInstallationSecret(
        deps.store,
        current.id,
        "OPENAI_API_KEY",
        encryptSecret(apiKey, deps.config.masterKey),
      );
    }
    writeAudit(deps.store, {
      actorType: "user",
      actorId: user.id,
      action: "ai.settings.update",
      resource: current.id,
      result: "ok",
      detail: { model: config.model, secretUpdated: Boolean(apiKey) },
    });
    return c.redirect(`/admin/ai?ok=${encodeURIComponent("AI 設定已更新")}`);
  });

  /* ---------------- Assistant（使用者入口層） ---------------- */

  router.get("/admin/assistants", (c) => {
    const user = requireAdmin(c);
    return c.html(
      adminAssistantsPage({
        user,
        assistants: listAssistants(deps.store),
        pages: listPageAssistants(deps.store),
        ok: c.req.query("ok") ?? null,
        error: c.req.query("error") ?? null,
      }),
    );
  });

  router.post("/admin/assistants", async (c) => {
    const user = requireAdmin(c);
    const parsed = assistantSchema.safeParse(parseAssistantForm(await c.req.formData()));
    if (!parsed.success) {
      return c.redirect(
        `/admin/assistants?error=${encodeURIComponent(parsed.error.issues[0]?.message ?? "輸入不正確")}`,
      );
    }
    const assistant = createAssistant(deps.store, parsed.data, user.id);
    writeAudit(deps.store, {
      actorType: "user",
      actorId: user.id,
      action: "assistant.create",
      resource: assistant.slug,
      result: "ok",
      detail: { assistant: assistant.slug, enabled: assistant.enabled },
    });
    return c.redirect(`/admin/assistants?ok=${encodeURIComponent(`已建立 ${assistant.name}`)}`);
  });

  // 頁面對應必須排在 /admin/assistants/:id 之前，否則 "pages" 會被當成 id。
  router.post("/admin/assistants/pages", async (c) => {
    const user = requireAdmin(c);
    const body = await c.req.parseBody();
    const parsed = pageAssistantSchema.safeParse({
      pageKey: String(body.pageKey ?? "").trim(),
      assistantSlug: String(body.assistantSlug ?? "").trim(),
    });
    if (!parsed.success) {
      return c.redirect(
        `/admin/assistants?error=${encodeURIComponent(parsed.error.issues[0]?.message ?? "輸入不正確")}`,
      );
    }
    const assistant = listAssistants(deps.store).find(
      (item) => item.slug === parsed.data.assistantSlug,
    );
    if (!assistant) {
      return c.redirect(`/admin/assistants?error=${encodeURIComponent("選擇的助手不存在")}`);
    }
    setPageAssistant(deps.store, parsed.data.pageKey, assistant.id);
    writeAudit(deps.store, {
      actorType: "user",
      actorId: user.id,
      action: "assistant.page.update",
      resource: parsed.data.pageKey,
      result: "ok",
      detail: { assistant: assistant.slug },
    });
    return c.redirect(
      `/admin/assistants?ok=${encodeURIComponent(`已設定 ${parsed.data.pageKey} → ${assistant.name}`)}`,
    );
  });

  router.post("/admin/assistants/pages/delete", async (c) => {
    const user = requireAdmin(c);
    const body = await c.req.parseBody();
    const pageKey = String(body.pageKey ?? "").trim();
    if (!pageKey) throw Errors.badRequest("缺少 pageKey");
    clearPageAssistant(deps.store, pageKey);
    writeAudit(deps.store, {
      actorType: "user",
      actorId: user.id,
      action: "assistant.page.delete",
      resource: pageKey,
      result: "ok",
    });
    return c.redirect("/admin/assistants");
  });

  router.get("/admin/assistants/:id", (c) => {
    const user = requireAdmin(c);
    const assistant = getAssistant(deps.store, c.req.param("id"));
    if (!assistant) throw Errors.notFound("assistant 不存在");
    return c.html(
      adminAssistantEditPage({
        user,
        assistant,
        skills: listSkills(deps.store),
        error: c.req.query("error") ?? null,
      }),
    );
  });

  router.post("/admin/assistants/:id", async (c) => {
    const user = requireAdmin(c);
    const id = c.req.param("id");
    const parsed = assistantSchema.safeParse(parseAssistantForm(await c.req.formData()));
    if (!parsed.success) {
      return c.redirect(
        `/admin/assistants/${id}?error=${encodeURIComponent(parsed.error.issues[0]?.message ?? "輸入不正確")}`,
      );
    }
    const assistant = updateAssistant(deps.store, id, parsed.data);
    writeAudit(deps.store, {
      actorType: "user",
      actorId: user.id,
      action: "assistant.update",
      resource: assistant.slug,
      result: "ok",
      detail: { assistant: assistant.slug, enabled: assistant.enabled },
    });
    return c.redirect(`/admin/assistants?ok=${encodeURIComponent(`已更新 ${assistant.name}`)}`);
  });

  router.post("/admin/assistants/:id/toggle", (c) => {
    const user = requireAdmin(c);
    const assistant = getAssistant(deps.store, c.req.param("id"));
    if (!assistant) throw Errors.notFound("assistant 不存在");
    setAssistantEnabled(deps.store, assistant.id, !assistant.enabled);
    writeAudit(deps.store, {
      actorType: "user",
      actorId: user.id,
      action: "assistant.toggle",
      resource: assistant.slug,
      result: "ok",
      detail: { assistant: assistant.slug, enabled: !assistant.enabled },
    });
    return c.redirect("/admin/assistants");
  });

  router.post("/admin/assistants/:id/delete", (c) => {
    const user = requireAdmin(c);
    const assistant = getAssistant(deps.store, c.req.param("id"));
    if (!assistant) throw Errors.notFound("assistant 不存在");
    deleteAssistant(deps.store, assistant.id);
    writeAudit(deps.store, {
      actorType: "user",
      actorId: user.id,
      action: "assistant.delete",
      resource: assistant.slug,
      result: "ok",
      detail: { assistant: assistant.slug },
    });
    return c.redirect(`/admin/assistants?ok=${encodeURIComponent(`已刪除 ${assistant.name}`)}`);
  });

  router.get("/admin/skills", (c) => {
    const user = requireAdmin(c);
    return c.html(
      adminSkillsPage({
        user,
        skills: listSkills(deps.store),
        ok: c.req.query("ok") ?? null,
        error: c.req.query("error") ?? null,
      }),
    );
  });

  router.post("/admin/skills", async (c) => {
    const user = requireAdmin(c);
    const body = (await c.req.parseBody()) as Record<string, string | File>;
    let skill;
    try {
      skill = createSkill(deps.store, skillFromBody(body), user.id);
    } catch (error) {
      return c.redirect(`/admin/skills?error=${encodeURIComponent((error as Error).message)}`);
    }
    writeAudit(deps.store, {
      actorType: "user",
      actorId: user.id,
      action: "skill.create",
      resource: skill.slug,
      result: "ok",
      detail: { enabled: skill.enabled },
    });
    return c.redirect(`/admin/skills?ok=${encodeURIComponent(`已新增 ${skill.name}`)}`);
  });

  router.get("/admin/skills/:id", (c) => {
    const user = requireAdmin(c);
    const skill = getSkill(deps.store, c.req.param("id"));
    if (!skill) throw Errors.notFound("Skill 不存在");
    return c.html(adminSkillEditPage({ user, skill }));
  });

  router.post("/admin/skills/:id", async (c) => {
    const user = requireAdmin(c);
    const skill = getSkill(deps.store, c.req.param("id"));
    if (!skill) throw Errors.notFound("Skill 不存在");
    const body = (await c.req.parseBody()) as Record<string, string | File>;
    try {
      const updated = updateSkill(deps.store, skill.id, skillFromBody(body));
      writeAudit(deps.store, {
        actorType: "user",
        actorId: user.id,
        action: "skill.update",
        resource: updated.slug,
        result: "ok",
        detail: { enabled: updated.enabled },
      });
      return c.redirect(`/admin/skills?ok=${encodeURIComponent(`已更新 ${updated.name}`)}`);
    } catch (error) {
      return c.html(
        adminSkillEditPage({ user, skill, error: (error as Error).message }),
        400,
      );
    }
  });

  router.post("/admin/skills/:id/toggle", (c) => {
    const user = requireAdmin(c);
    const skill = getSkill(deps.store, c.req.param("id"));
    if (!skill) throw Errors.notFound("Skill 不存在");
    setSkillEnabled(deps.store, skill.id, !skill.enabled);
    writeAudit(deps.store, {
      actorType: "user",
      actorId: user.id,
      action: "skill.toggle",
      resource: skill.slug,
      result: "ok",
      detail: { enabled: !skill.enabled },
    });
    return c.redirect("/admin/skills");
  });

  router.get("/admin/audit", (c) => {
    const user = requireAdmin(c);
    // 管理員僅能查看平台級操作（規劃書 §4.6 / §5.2）。
    return c.html(
      adminAuditPage({ user, logs: listAudit(deps.store, { platformOnly: true, limit: 200 }) }),
    );
  });

  router.get("/admin/settings", (c) => {
    const user = requireAdmin(c);
    const versions = listCubeVersions(deps.store);
    return c.html(
      adminSettingsPage({
        user,
        quotaBytes: quotaBytes(),
        usedBytes: usedBytes(deps.store),
        // 未綁定的版本才可清理；清單同時用來呈現「手動清理」入口（規劃書 §1.1）。
        versions: versions.map((version) => ({
          ...version,
          bound: isVersionBound(deps.store, version.id),
        })),
        retentionDays: 30,
        ok: c.req.query("ok") ?? null,
        error: c.req.query("error") ?? null,
      }),
    );
  });

  router.post("/admin/settings/cleanup", (c) => {
    const user = requireAdmin(c);
    try {
      const result = cleanupUnusedVersions(deps);
      writeAudit(deps.store, {
        actorType: "user",
        actorId: user.id,
        action: "storage.cleanup",
        resource: "sys_cube_versions",
        result: "ok",
        detail: { deletedCount: result.deleted.length, freedBytes: result.freedBytes },
      });
      return c.redirect(
        `/admin/settings?ok=${encodeURIComponent(
          `已清理 ${result.deleted.length} 個未使用版本，釋放 ${(result.freedBytes / 1024).toFixed(1)} KB`,
        )}`,
      );
    } catch (error) {
      const message = error instanceof AppError ? error.message : (error as Error).message;
      writeAudit(deps.store, {
        actorType: "user",
        actorId: user.id,
        action: "storage.cleanup",
        resource: "sys_cube_versions",
        result: "error",
        detail: { errorCode: error instanceof AppError ? error.code : "system.internal" },
      });
      return c.redirect(`/admin/settings?error=${encodeURIComponent(`清理失敗：${message}`)}`);
    }
  });

  return router;
}
