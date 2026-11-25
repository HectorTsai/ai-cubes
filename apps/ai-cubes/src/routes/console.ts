import { Hono } from "hono";
import type { Context } from "hono";
import {
  createApiKey,
  createInstallation,
  getCubeVersion,
  getSystemBinding,
  getSlot,
  getWorkspaceBinding,
  listApiKeys,
  listCubeVersions,
  listEnabledSkills,
  listSlots,
  listInstallations,
  recentRuns,
  resolveAssistantForRun,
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
import { auditPageData } from "../services/audit-query";
import { slotStatuses } from "../services/bootstrap";
import {
  Errors,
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

async function workspaceInstallationId(
  deps: Deps,
  workspaceId: string,
  versionId: string,
): Promise<string> {
  const existing = (await listInstallations(deps.store, workspaceId)).find(
    (installation) => installation.cubeVersionId === versionId,
  );
  if (existing) return existing.id;
  return (await createInstallation(deps.store, { workspaceId, versionId })).id;
}

export type WorkspaceBindingMode = "inherit" | "bound" | "none";

/**
 * Workspace 綁定的三種狀態（規劃書 §4.4）：
 * 沒有資料列 = 繼承平台、none = 拒絕繼承、bound = 專屬綁定。
 */
async function currentWorkspaceBinding(
  deps: Deps,
  workspaceId: string,
  slot: string,
): Promise<{ mode: WorkspaceBindingMode; installation: InstallationView | null }> {
  const binding = await getWorkspaceBinding(deps.store, workspaceId, slot);
  if (!binding) return { mode: "inherit", installation: null };
  if (binding.binding_mode === "none") return { mode: "none", installation: null };
  const installation = (await listInstallations(deps.store, workspaceId)).find(
    (item) => item.id === binding.installation_id,
  );
  return { mode: "bound", installation: installation ?? null };
}

export function consoleRoutes(deps: Deps) {
  const router = new Hono<AppEnv>();

  router.get("/app", async (c) => {
    const user = requireWorkspaceUser(c);
    const summary = await usageSummary(deps.store, user.workspaceId);
    const runs = await recentRuns(deps.store, user.workspaceId, 10);
    return c.html(
      developerDashboard({
        user,
        summary,
        runs,
        plan: {
          agent: await resolveSlot(deps.store, user.workspaceId, "agent"),
          ai: await resolveSlot(deps.store, user.workspaceId, "ai"),
        },
        skills: await listEnabledSkills(deps.store),
      }),
    );
  });

  router.get("/app/keys", async (c) => {
    const user = requireWorkspaceUser(c);
    return c.html(
      keysPage({
        user,
        keys: await listApiKeys(deps.store, user.workspaceId),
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
          keys: await listApiKeys(deps.store, user.workspaceId),
          error: parsed.error.issues[0]?.message ?? "API Key 設定不正確",
        }),
        400,
      );
    }
    const days = parsed.data.expiresInDays ?? 0;
    const { row, plain } = await createApiKey(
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
    await writeAudit(deps.store, {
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
        keys: await listApiKeys(deps.store, user.workspaceId),
        newPlain: plain,
      }),
    );
  });

  router.post("/app/keys/:id/revoke", async (c) => {
    const user = requireWorkspaceUser(c);
    const id = c.req.param("id");
    const revoked = await revokeApiKey(deps.store, user.workspaceId, id);
    if (!revoked) {
      return c.redirect(`/app/keys?error=${encodeURIComponent("API Key 不存在或已撤銷")}`);
    }
    await writeAudit(deps.store, {
      actorType: "user",
      actorId: user.id,
      workspaceId: user.workspaceId,
      action: "apikey.revoke",
      resource: id,
      result: "ok",
    });
    return c.redirect("/app/keys");
  });

  router.get("/app/catalog", async (c) => {
    const user = requireWorkspaceUser(c);
    return c.html(
      catalogPage({
        user,
        versions: await listCubeVersions(deps.store, { status: "published" }),
        installed: await listInstallations(deps.store, user.workspaceId),
      }),
    );
  });

  router.post("/app/catalog/:id/install", async (c) => {
    const user = requireWorkspaceUser(c);
    const version = await getCubeVersion(deps.store, c.req.param("id"));
    if (!version || version.status !== "published") throw Errors.notFound("Cube 版本不存在");
    if (
      !(await listInstallations(deps.store, user.workspaceId)).some(
        (item) => item.cubeVersionId === version.id,
      )
    ) {
      await createInstallation(deps.store, {
        workspaceId: user.workspaceId,
        versionId: version.id,
        config: version.manifest.defaultConfig ?? {},
      });
    }
    await writeAudit(deps.store, {
      actorType: "user",
      actorId: user.id,
      workspaceId: user.workspaceId,
      action: "cube.install",
      resource: `${version.cubeId}@${version.version}`,
      result: "ok",
    });
    return c.redirect("/bindings");
  });

  // 綁定頁已經搬到 `/bindings`（應用層規劃書 §3）：系統工作區與開發者共用同一個
  // 入口，由那一頁依角色分流。舊路徑留 302，書籤與助手講過的舊連結都還能用。
  router.get("/app/bindings", (c) => c.redirect("/bindings"));
  router.post("/app/bindings/:slot", (c) => c.redirect("/bindings"));

  router.get("/app/playground", async (c) => {
    const user = requireWorkspaceUser(c);
    return c.html(
      playgroundPage(user, {
        agent: await resolveSlot(deps.store, user.workspaceId, "agent"),
        ai: await resolveSlot(deps.store, user.workspaceId, "ai"),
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

  /**
   * 對話面板開場要的資料：這個頁面現在配到哪個助手、它的對話歷史政策。
   *
   * 面板一打開就打這支（不是等使用者送出才知道跟誰講話），所以「我是誰」與
   * 「這段對話會不會被留下來」都要在送出前就講清楚。`assistant=` 可指定助手，
   * 管理後台的試聊就是用它；解析不到的助手直接 404，不默默換一個。
   */
  router.get("/app/chat/context", async (c) => {
    requireWorkspaceUser(c);
    const page = c.req.query("page") ?? "";
    const slug = c.req.query("assistant") ?? "";
    const assistant = await resolveAssistantForRun(deps.store, {
      slug: slug || null,
      pageKey: page || null,
    });
    return c.json(
      {
        page,
        assistant: assistant
          ? {
              slug: assistant.slug,
              name: assistant.name,
              description: assistant.description,
              scopeDescription: assistant.scopeDescription,
              history: assistant.history,
            }
          : null,
      },
      200,
      { "cache-control": "no-store" },
    );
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
    // 只有這裡採用 `pageModel`：同源對話框送出的是頁面自己渲染出來的資料。
    const result = await executeRun(deps, {
      user,
      request: parsed.data,
      allowPageModel: true,
    });
    return result.response;
  });

  router.get("/app/usage", async (c) => {
    const user = requireWorkspaceUser(c);
    // 同一頁、同一套邏輯；管理員額外看到全平台彙總（規劃書 §5.2）。
    const platform =
      user.role === "system_admin"
        ? {
            summary: await usageSummaryAll(deps.store),
            workspaces: await usageByWorkspace(deps.store),
          }
        : null;
    return c.html(
      usagePage(
        user,
        await usageSummary(deps.store, user.workspaceId),
        await recentRuns(deps.store, user.workspaceId, 40),
        platform,
      ),
    );
  });

  router.get("/app/audit", async (c) => {
    const user = requireWorkspaceUser(c);
    return c.html(
      developerAuditPage({
        user,
        ...(await auditPageData(deps.store, { workspaceId: user.workspaceId }, c.req.query.bind(c.req))),
      }),
    );
  });

  return router;
}

/**
 * 開發者工作區的綁定頁（`GET /bindings` 的非管理員分支）。
 *
 * 從 `/app/bindings` 搬過來時只改了 URL：這一頁回答的是「我這個工作區實際會用到
 * 哪一顆」，所以一律走 `resolveSlot()`（自己綁的優先、可繼承才落到系統工作區、
 * `only` 只能用它、`off` 拿不到）。
 */
export async function renderWorkspaceBindings(
  c: Context<AppEnv>,
  deps: Deps,
): Promise<Response> {
    const user = requireWorkspaceUser(c);
    // 插槽清單來自 `sys_slots`（市集安裝的定義），不是寫死在這裡的型別對照表。
    // `db`／`store`／`auth` 這些開發者必須自備的插槽 `inheritable: false`，
    // 所以工作區頁不會出現「拒絕繼承」的選項（規劃書 §4.1）。
    const installed = await listSlots(deps.store);
    const slots = await Promise.all(
      installed.map(async ({ definition }) => ({
        slot: definition.key,
        name: definition.name,
        nameEn: definition.nameEn ?? definition.key,
        hint: definition.hint,
        ...(await currentWorkspaceBinding(deps, user.workspaceId, definition.key)),
        // `cubeType` 在插槽定義裡是 `string`（市集可定義任何 `<slot>-cube`），
        // 這裡只拿來篩選版本清單，型別上當成 `CubeType` 是安全的。
        versions: await listCubeVersions(deps.store, {
          type: definition.cubeType as CubeType,
          status: "published",
        }),
        inheritable: definition.inheritable === true,
      })),
    );
    return c.html(
      bindingsPage({
        user,
        statuses: await slotStatuses(deps.store, { workspaceId: user.workspaceId }),
        slots,
        ok: c.req.query("ok") ?? null,
        error: c.req.query("error") ?? null,
      }),
    );
  }

/**
 * 開發者工作區改綁（`POST /bindings/:slot` 的非管理員分支）。
 *
 * `only` 的插槽由 `setBinding()` 在宿主端擋下（開發者不可自綁），所以這裡不必
 * 再判斷一次政策 —— 錯誤會是 400，訊息寫得出來。
 */
export async function saveWorkspaceBinding(
  c: Context<AppEnv>,
  deps: Deps,
): Promise<Response> {
    const user = requireWorkspaceUser(c);
    // 這個函式不是直接掛在 router 上，Hono 推不出 `:slot` 的型別。
    const slot = c.req.param("slot") ?? "";
    const installedSlot = await getSlot(deps.store, slot);
    if (!installedSlot) throw Errors.notFound(`插槽 ${slot} 尚未安裝（請洽管理員從市集下載）`);
    const type = installedSlot.definition.cubeType;
    const body = await c.req.parseBody();
    const versionId = String(body.versionId ?? "").trim();

    // 拒絕繼承：寫入 binding_mode = none，阻斷平台 fallback（規劃書 §4.4）。
    if (versionId === "__none__") {
      if (installedSlot.definition.inheritable !== true) {
        return c.redirect(
          `/bindings?error=${encodeURIComponent("此插槽本來就不會繼承平台預設")}`,
        );
      }
      await setBinding(deps.store, {
        workspaceId: user.workspaceId,
        slot,
        installationId: null,
        bindingMode: "none",
      });
      await writeAudit(deps.store, {
        actorType: "user",
        actorId: user.id,
        workspaceId: user.workspaceId,
        action: "binding.workspace.update",
        resource: slot,
        result: "ok",
        detail: { slot, bindingMode: "none" },
      });
      return c.redirect("/bindings?ok=已設定為拒絕繼承，此插槽不會使用平台預設");
    }

    if (!versionId) {
      await deps.store.run(
        "DELETE FROM sys_bindings WHERE scope_key = ? AND slot = ?",
        `workspace:${user.workspaceId}`,
        slot,
      );
      return c.redirect("/bindings?ok=已改為繼承平台預設");
    }
    const version = await getCubeVersion(deps.store, versionId);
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
    const check = await verifyAgainstScope(deps.store, candidate, user.workspaceId);
    if (!check.ok) {
      await writeAudit(deps.store, {
        actorType: "user",
        actorId: user.id,
        workspaceId: user.workspaceId,
        action: "binding.workspace.update",
        resource: slot,
        result: "error",
        detail: { slot, cubeId: version.cubeId, cubeVersion: version.version },
      });
      return c.redirect(
        `/bindings?error=${encodeURIComponent(
          `契約驗證未通過，已保留原有綁定：${check.reasons.join("；")}`,
        )}`,
      );
    }
    const installationId = await workspaceInstallationId(deps, user.workspaceId, version.id);
    await deps.store.run(
      "UPDATE sys_cube_installations SET config_json = ? WHERE id = ?",
      JSON.stringify(config),
      installationId,
    );
    await setBinding(deps.store, {
      workspaceId: user.workspaceId,
      slot,
      installationId,
    });
    // 新綁定的 provider 可能讓先前 unverified 的插槽通過，重新驗證整個 scope。
    const results = await verifyBoundScope(deps.store, user.workspaceId);
    const failed = results.filter((result) => !result.ok);
    await writeAudit(deps.store, {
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
        `/bindings?error=${encodeURIComponent(
          `已綁定但契約驗證未通過：${failed.flatMap((item) => item.reasons).join("；")}`,
        )}`,
      );
    }
    return c.redirect("/bindings?ok=綁定完成，契約驗證通過");
  }
