import { Hono } from "hono";
import {
  createApiKey,
  createInstallation,
  getCubeVersion,
  getPlatformBinding,
  getWorkspaceBinding,
  listApiKeys,
  listAudit,
  listCubeVersions,
  listEnabledSkills,
  listInstallations,
  recentRuns,
  resolveSlot,
  revokeApiKey,
  setBinding,
  usageByWorkspace,
  usageSummary,
  usageSummaryAll,
  verifyAgainstScope,
  verifyBoundScope,
  writeAudit,
} from "@aicubes/kernel";
import type { InstallationView } from "@aicubes/kernel";
import type { CubeType } from "@aicubes/shared";
import {
  Errors,
  INHERITABLE_SLOTS,
  apiKeyCreateSchema,
  runRequestSchema,
} from "@aicubes/shared";
import type { Deps } from "../config";
import { executeRun } from "../gateway/execute";
import type { AppEnv } from "../middleware/session";
import { requireWorkspaceUser } from "../middleware/session";
import {
  bindingsPage,
  catalogPage,
  developerAuditPage,
  developerDashboard,
  keysPage,
  playgroundPage,
  usagePage,
} from "../views/developer";

const SLOT_TYPES: Record<string, CubeType> = {
  ai: "ai-cube",
  agent: "agent-cube",
  policy: "policy-cube",
  db: "db-cube",
  store: "store-cube",
  auth: "auth-cube",
};

function parseConfig(value: unknown): Record<string, unknown> {
  if (typeof value !== "string" || !value.trim()) return {};
  try {
    const parsed = JSON.parse(value);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // fall through
  }
  throw Errors.bindingInvalidConfig();
}

function workspaceInstallationId(deps: Deps, workspaceId: string, versionId: string): string {
  const existing = listInstallations(deps.store, workspaceId).find(
    (installation) => installation.cubeVersionId === versionId,
  );
  if (existing) return existing.id;
  return createInstallation(deps.store, { workspaceId, versionId }).id;
}

export type WorkspaceBindingMode = "inherit" | "bound" | "none";

/**
 * Workspace 綁定的三種狀態（規劃書 §4.4）：
 * 沒有資料列 = 繼承平台、none = 拒絕繼承、bound = 專屬綁定。
 */
function currentWorkspaceBinding(
  deps: Deps,
  workspaceId: string,
  slot: string,
): { mode: WorkspaceBindingMode; installation: InstallationView | null } {
  const binding = getWorkspaceBinding(deps.store, workspaceId, slot);
  if (!binding) return { mode: "inherit", installation: null };
  if (binding.binding_mode === "none") return { mode: "none", installation: null };
  const installation = listInstallations(deps.store, workspaceId).find(
    (item) => item.id === binding.installation_id,
  );
  return { mode: "bound", installation: installation ?? null };
}

export function consoleRoutes(deps: Deps) {
  const router = new Hono<AppEnv>();

  router.get("/app", (c) => {
    const user = requireWorkspaceUser(c);
    const summary = usageSummary(deps.store, user.workspaceId);
    const runs = recentRuns(deps.store, user.workspaceId, 10);
    return c.html(
      developerDashboard({
        user,
        summary,
        runs,
        plan: {
          agent: resolveSlot(deps.store, user.workspaceId, "agent"),
          ai: resolveSlot(deps.store, user.workspaceId, "ai"),
        },
        skills: listEnabledSkills(deps.store),
      }),
    );
  });

  router.get("/app/keys", (c) => {
    const user = requireWorkspaceUser(c);
    return c.html(
      keysPage({
        user,
        keys: listApiKeys(deps.store, user.workspaceId),
      }),
    );
  });

  router.post("/app/keys", async (c) => {
    const user = requireWorkspaceUser(c);
    const form = await c.req.formData();
    const parsed = apiKeyCreateSchema.safeParse({
      name: String(form.get("name") ?? ""),
      scopes: form.getAll("scopes").map(String),
      expiresInDays: String(form.get("expiresInDays") ?? "0"),
    });
    if (!parsed.success) {
      return c.html(
        keysPage({
          user,
          keys: listApiKeys(deps.store, user.workspaceId),
          error: parsed.error.issues[0]?.message ?? "API Key 設定不正確",
        }),
        400,
      );
    }
    const days = parsed.data.expiresInDays ?? 0;
    const { row, plain } = createApiKey(
      deps.store,
      user.workspaceId,
      user.id,
      {
        name: parsed.data.name,
        scopes: parsed.data.scopes,
        expiresAt: days > 0 ? Date.now() + days * 24 * 60 * 60 * 1000 : null,
      },
      deps.config.apiKeyPepper,
    );
    writeAudit(deps.store, {
      actorType: "user",
      actorId: user.id,
      workspaceId: user.workspaceId,
      action: "apikey.create",
      resource: row.id,
      result: "ok",
      detail: { scopes: parsed.data.scopes.join(",") },
    });
    return c.html(
      keysPage({
        user,
        keys: listApiKeys(deps.store, user.workspaceId),
        newPlain: plain,
      }),
    );
  });

  router.post("/app/keys/:id/revoke", (c) => {
    const user = requireWorkspaceUser(c);
    const id = c.req.param("id");
    const revoked = revokeApiKey(deps.store, user.workspaceId, id);
    if (!revoked) {
      return c.redirect(`/app/keys?error=${encodeURIComponent("API Key 不存在或已撤銷")}`);
    }
    writeAudit(deps.store, {
      actorType: "user",
      actorId: user.id,
      workspaceId: user.workspaceId,
      action: "apikey.revoke",
      resource: id,
      result: "ok",
    });
    return c.redirect("/app/keys");
  });

  router.get("/app/catalog", (c) => {
    const user = requireWorkspaceUser(c);
    return c.html(
      catalogPage({
        user,
        versions: listCubeVersions(deps.store, { status: "published" }),
        installed: listInstallations(deps.store, user.workspaceId),
      }),
    );
  });

  router.post("/app/catalog/:id/install", (c) => {
    const user = requireWorkspaceUser(c);
    const version = getCubeVersion(deps.store, c.req.param("id"));
    if (!version || version.status !== "published") throw Errors.notFound("Cube 版本不存在");
    if (!listInstallations(deps.store, user.workspaceId).some((item) => item.cubeVersionId === version.id)) {
      createInstallation(deps.store, {
        workspaceId: user.workspaceId,
        versionId: version.id,
        config: version.manifest.defaultConfig ?? {},
      });
    }
    writeAudit(deps.store, {
      actorType: "user",
      actorId: user.id,
      workspaceId: user.workspaceId,
      action: "cube.install",
      resource: `${version.cubeId}@${version.version}`,
      result: "ok",
    });
    return c.redirect("/app/bindings");
  });

  router.get("/app/bindings", (c) => {
    const user = requireWorkspaceUser(c);
    const slots = Object.entries(SLOT_TYPES).map(([slot, type]) => ({
      slot,
      ...currentWorkspaceBinding(deps, user.workspaceId, slot),
      versions: listCubeVersions(deps.store, { type, status: "published" }),
      // 只有可繼承的插槽（ai / agent / policy）才有「拒絕繼承」可選（規劃書 §4.4）。
      inheritable: (INHERITABLE_SLOTS as readonly string[]).includes(slot),
    }));
    return c.html(
      bindingsPage({
        user,
        slots,
        ok: c.req.query("ok") ?? null,
        error: c.req.query("error") ?? null,
      }),
    );
  });

  router.post("/app/bindings/:slot", async (c) => {
    const user = requireWorkspaceUser(c);
    const slot = c.req.param("slot");
    const type = SLOT_TYPES[slot];
    if (!type) throw Errors.notFound("插槽不存在");
    const body = await c.req.parseBody();
    const versionId = String(body.versionId ?? "").trim();

    // 拒絕繼承：寫入 binding_mode = none，阻斷平台 fallback（規劃書 §4.4）。
    if (versionId === "__none__") {
      if (!(INHERITABLE_SLOTS as readonly string[]).includes(slot)) {
        return c.redirect(
          `/app/bindings?error=${encodeURIComponent("此插槽本來就不會繼承平台預設")}`,
        );
      }
      setBinding(deps.store, {
        scope: "workspace",
        workspaceId: user.workspaceId,
        slot,
        installationId: null,
        bindingMode: "none",
      });
      writeAudit(deps.store, {
        actorType: "user",
        actorId: user.id,
        workspaceId: user.workspaceId,
        action: "binding.workspace.update",
        resource: slot,
        result: "ok",
        detail: { slot, bindingMode: "none" },
      });
      return c.redirect("/app/bindings?ok=已設定為拒絕繼承，此插槽不會使用平台預設");
    }

    if (!versionId) {
      deps.store.run(
        "DELETE FROM sys_bindings WHERE scope_key = ? AND slot = ?",
        `workspace:${user.workspaceId}`,
        slot,
      );
      return c.redirect("/app/bindings?ok=已改為繼承平台預設");
    }
    const version = getCubeVersion(deps.store, versionId);
    if (!version || version.status !== "published" || version.type !== type) {
      throw Errors.badRequest("選擇的 Cube 版本不適用於此插槽");
    }
    const config = parseConfig(body.config);
    // 綁定即驗證：先以候選 installation 驗證契約，失敗不動既有綁定（規劃書 §1.2 / §4.3）。
    const candidate: InstallationView = {
      id: "pending",
      workspaceId: user.workspaceId,
      cubeVersionId: version.id,
      config,
      status: "unverified",
      isolationLevel: "worker",
      version,
    };
    const check = verifyAgainstScope(deps.store, candidate, user.workspaceId);
    if (!check.ok) {
      writeAudit(deps.store, {
        actorType: "user",
        actorId: user.id,
        workspaceId: user.workspaceId,
        action: "binding.workspace.update",
        resource: slot,
        result: "error",
        detail: { slot, cubeId: version.cubeId, cubeVersion: version.version },
      });
      return c.redirect(
        `/app/bindings?error=${encodeURIComponent(
          `契約驗證未通過，已保留原有綁定：${check.reasons.join("；")}`,
        )}`,
      );
    }
    const installationId = workspaceInstallationId(deps, user.workspaceId, version.id);
    deps.store.run(
      "UPDATE sys_cube_installations SET config_json = ? WHERE id = ?",
      JSON.stringify(config),
      installationId,
    );
    setBinding(deps.store, {
      scope: "workspace",
      workspaceId: user.workspaceId,
      slot,
      installationId,
    });
    // 新綁定的 provider 可能讓先前 unverified 的插槽通過，重新驗證整個 scope。
    const results = verifyBoundScope(deps.store, user.workspaceId);
    const failed = results.filter((result) => !result.ok);
    writeAudit(deps.store, {
      actorType: "user",
      actorId: user.id,
      workspaceId: user.workspaceId,
      action: "binding.workspace.update",
      resource: slot,
      result: failed.length === 0 ? "ok" : "error",
      detail: { slot, cubeId: version.cubeId, cubeVersion: version.version },
    });
    if (failed.length > 0) {
      return c.redirect(
        `/app/bindings?error=${encodeURIComponent(
          `已綁定但契約驗證未通過：${failed.flatMap((item) => item.reasons).join("；")}`,
        )}`,
      );
    }
    return c.redirect("/app/bindings?ok=綁定完成，契約驗證通過");
  });

  router.get("/app/playground", (c) => {
    const user = requireWorkspaceUser(c);
    return c.html(
      playgroundPage(user, {
        agent: resolveSlot(deps.store, user.workspaceId, "agent"),
        ai: resolveSlot(deps.store, user.workspaceId, "ai"),
      }),
    );
  });

  router.post("/app/playground/run", async (c) => {
    const user = requireWorkspaceUser(c);
    let json: unknown;
    try {
      json = await c.req.json();
    } catch {
      throw Errors.badRequest("請求必須是 JSON");
    }
    const parsed = runRequestSchema.safeParse(json);
    if (!parsed.success) throw Errors.badRequest("請求格式錯誤", parsed.error.flatten());
    const result = await executeRun(deps, { user, request: parsed.data });
    return result.response;
  });

  /** 右側 AI 對話框（規劃書 §5.3）：帶目前頁面路徑，由後端解析該用哪個助手。 */
  router.post("/app/chat", async (c) => {
    const user = requireWorkspaceUser(c);
    let json: unknown;
    try {
      json = await c.req.json();
    } catch {
      throw Errors.badRequest("請求必須是 JSON");
    }
    const parsed = runRequestSchema.safeParse(json);
    if (!parsed.success) throw Errors.badRequest("請求格式錯誤", parsed.error.flatten());
    const result = await executeRun(deps, { user, request: parsed.data });
    return result.response;
  });

  router.get("/app/usage", (c) => {
    const user = requireWorkspaceUser(c);
    // 同一頁、同一套邏輯；管理員額外看到全平台彙總（規劃書 §5.2）。
    const platform =
      user.role === "system_admin"
        ? {
            summary: usageSummaryAll(deps.store),
            workspaces: usageByWorkspace(deps.store),
          }
        : null;
    return c.html(
      usagePage(
        user,
        usageSummary(deps.store, user.workspaceId),
        recentRuns(deps.store, user.workspaceId, 40),
        platform,
      ),
    );
  });

  router.get("/app/audit", (c) => {
    const user = requireWorkspaceUser(c);
    return c.html(
      developerAuditPage({
        user,
        logs: listAudit(deps.store, { workspaceId: user.workspaceId, limit: 200 }),
      }),
    );
  });

  return router;
}
