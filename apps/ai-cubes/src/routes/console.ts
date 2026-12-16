import { Hono } from "hono";
import type { Context } from "hono";
import {
  createInstallation,
  getCubeVersion,
  getBinding,
  deleteBinding,
  getSlot,
  listCubeVersions,
  listEnabledSkills,
  listSlots,
  listInstallations,
  recentRuns,
  resolveAssistantForRun,
  resolveSlot,
  setBinding,
  usageSummary,
  verifyAgainstScope,
  verifyBoundScope,
  writeAudit,
} from "@aicubes/kernel";
import type { InstallationView } from "@aicubes/kernel";
import type { CubeType } from "@aicubes/shared";
import { auditPageData } from "../services/audit-query";
import { overviewStats } from "../services/overview-data";
import { slotStatuses } from "../services/bootstrap";
import {
  Errors,
  runRequestSchema,
} from "@aicubes/shared";
import type { Deps } from "../config";
import { executeRun } from "../gateway/execute";
import type { AppEnv } from "../middleware/session";
import { requireOwner } from "../middleware/session";
import {
  catalogPage,
  developerAuditPage,
  playgroundPage,
  usagePage,
} from "../views/developer";
import { t } from "../i18n";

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

export function consoleRoutes(deps: Deps) {
  const router = new Hono<AppEnv>();

  // 舊的「開發者總覽」已經併進總覽（v1.47）：四張用量卡、最近執行與快速開始都
  // 搬過去了，這裡只留導頁。書籤、舊的登入後導向都還能用。
  router.get("/app", (c) => c.redirect("/overview"));

  // API Key 只在一個地方管（v8.59）：平台管理 → `/admin/keys`。舊網址留轉址，
  // 書籤與外面貼的文件不會掉進 404。
  router.get("/app/keys", (c) => c.redirect("/admin/keys"));
  router.post("/app/keys", (c) => c.redirect("/admin/keys"));
  router.post("/app/keys/:id/revoke", (c) => c.redirect("/admin/keys"));

  router.get("/app/catalog", async (c) => {
    const user = requireOwner(c);
    return c.html(
      catalogPage({
        user,
        versions: await listCubeVersions(deps.store, { status: "published" }),
        installed: await listInstallations(deps.store),
      }),
    );
  });

  router.post("/app/catalog/:id/install", async (c) => {
    const user = requireOwner(c);
    const version = await getCubeVersion(deps.store, c.req.param("id"));
    if (!version || version.status !== "published") throw Errors.notFound(t("Cube 版本不存在"));
    if (
      !(await listInstallations(deps.store)).some(
        (item) => item.cubeVersionId === version.id,
      )
    ) {
      await createInstallation(deps.store, {
        versionId: version.id,
        config: version.manifest.defaultConfig ?? {},
      });
    }
    await writeAudit(deps.store, {
      actorType: "user",
      actorId: user.id,
      action: "cube.install",
      resource: `${version.cubeId}@${version.version}`,
      result: "ok",
    });
    return c.redirect("/overview");
  });

  // 綁定頁已經搬到 `/bindings`（應用層規劃書 §3）：系統工作區與開發者共用同一個
  // 入口，由那一頁依角色分流。舊路徑留 302，書籤與助手講過的舊連結都還能用。
  router.get("/app/bindings", (c) => c.redirect("/overview"));
  router.post("/app/bindings/:slot", (c) => c.redirect("/overview"));

  router.get("/app/playground", async (c) => {
    const user = requireOwner(c);
    return c.html(
      playgroundPage(user, {
        agent: await resolveSlot(deps.store, "agent"),
        ai: await resolveSlot(deps.store, "ai"),
      }),
    );
  });

  router.post("/app/playground/run", async (c) => {
    const user = requireOwner(c);
    let json: unknown;
    try {
      json = await c.req.json();
    } catch {
      throw Errors.badRequest(t("請求必須是 JSON"));
    }
    const parsed = runRequestSchema.safeParse(json);
    if (!parsed.success) throw Errors.badRequest(t("請求格式錯誤"), parsed.error.flatten());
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
    requireOwner(c);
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
    const user = requireOwner(c);
    let json: unknown;
    try {
      json = await c.req.json();
    } catch {
      throw Errors.badRequest(t("請求必須是 JSON"));
    }
    const parsed = runRequestSchema.safeParse(json);
    if (!parsed.success) throw Errors.badRequest(t("請求格式錯誤"), parsed.error.flatten());
    // 只有這裡採用 `pageModel`：同源對話框送出的是頁面自己渲染出來的資料。
    const result = await executeRun(deps, {
      user,
      request: parsed.data,
      allowPageModel: true,
    });
    return result.response;
  });

  router.get("/app/usage", async (c) => {
    const user = requireOwner(c);
    // 跨工作區的彙總要逐一連線，而且只有系統管理員看得到（規劃書 §5.2）——
    // 那幾個數字跟著「總覽」走，用量頁只講**這一個工作區**的帳。
    return c.html(
      usagePage(user, await usageSummary(deps.store), await recentRuns(deps.store, 40)),
    );
  });

  router.get("/app/audit", async (c) => {
    const user = requireOwner(c);
    return c.html(
      developerAuditPage({
        user,
        ...(await auditPageData(deps.store, {}, c.req.query.bind(c.req))),
      }),
    );
  });

  return router;
}
