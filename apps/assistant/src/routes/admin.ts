import { Hono } from "hono";
import {
  createSkill,
  encryptSecret,
  getCubeVersion,
  getInstallation,
  getInstallationSecret,
  getPlatformBinding,
  getSkill,
  listAudit,
  listCubeVersions,
  listInstallations,
  listSkills,
  recentRuns,
  setBinding,
  setSkillEnabled,
  updateSkill,
  upsertInstallationSecret,
  writeAudit,
} from "@cubeforge/kernel";
import { installCubeFromZip } from "@cubeforge/cube-loader";
import type { BindingRow } from "@cubeforge/kernel";
import type { CubeVersionRecord } from "@cubeforge/shared";
import { AppError, Errors, skillSchema } from "@cubeforge/shared";
import type { Deps } from "../config";
import type { AppEnv } from "../middleware/session";
import { requireAdmin } from "../middleware/session";
import { ensurePlatformInstallation } from "../services/bootstrap";
import {
  adminAiPage,
  adminAuditPage,
  adminBindingsPage,
  adminCubesPage,
  adminDashboard,
  adminSkillEditPage,
  adminSkillsPage,
  adminUsersPage,
} from "../views/admin";

const SLOT_TYPES: Record<string, string> = {
  ai: "ai-cube",
  agent: "agent-cube",
  db: "db-cube",
  auth: "auth-cube",
  policy: "policy-cube",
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
  throw new AppError("binding.invalid_config", 400, "Cube 設定必須是合法 JSON 物件");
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

  router.get("/admin", async (c) => {
    const user = requireAdmin(c);
    let agentOk = false;
    try {
      const res = await fetch(`${deps.config.agentUrl}/healthz`, {
        signal: AbortSignal.timeout(1200),
      });
      agentOk = res.ok;
    } catch {
      agentOk = false;
    }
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
        agentOk,
        agentUrl: deps.config.agentUrl,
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
    return c.html(
      adminCubesPage({
        user,
        versions: listCubeVersions(deps.store),
        installed: listInstallations(deps.store, null),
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
            installation: binding ? getInstallation(deps.store, binding.installation_id) : null,
            locked: Boolean(binding?.locked),
          };
        }),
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
    const installationId = ensurePlatformInstallation(deps, version, config);
    setBinding(deps.store, {
      scope: "platform",
      slot,
      installationId,
      locked: body.locked === "1",
    });
    writeAudit(deps.store, {
      actorType: "user",
      actorId: user.id,
      action: "binding.platform.update",
      resource: slot,
      result: "ok",
      detail: { cube: `${version.cubeId}@${version.version}`, config, locked: body.locked === "1" },
    });
    return c.redirect("/admin/bindings");
  });

  router.get("/admin/ai", (c) => {
    const user = requireAdmin(c);
    const binding = getPlatformBinding(deps.store, "ai");
    const installation = binding ? getInstallation(deps.store, binding.installation_id) : null;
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
    if (!binding) throw Errors.notFound("平台尚未綁定 AI Cube");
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
      detail: { baseUrl: config.baseUrl, model: config.model, secretUpdated: Boolean(apiKey) },
    });
    return c.redirect(`/admin/ai?ok=${encodeURIComponent("AI 設定已更新")}`);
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
    return c.html(adminAuditPage({ user, logs: listAudit(deps.store, 200) }));
  });

  return router;
}
