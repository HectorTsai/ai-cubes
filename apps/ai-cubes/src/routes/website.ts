import { Hono } from "hono";
import { getCookie } from "hono/cookie";
import {
  deleteSession,
  getSessionUser,
  isBootstrapComplete,
  writeAudit,
} from "@aicubes/kernel";
import { loginSchema, registerSchema } from "@aicubes/shared";
import type { Deps } from "../config";
import type { AppEnv } from "../middleware/session";
import { clearSessionCookie, setSessionCookie, SESSION_COOKIE } from "../middleware/session";
import { loadPlatformSettings } from "../services/platform-settings";
import {
  authIssueToken,
  authRegister,
  loadAuthCube,
  platformLogin,
  registerWorkspace,
} from "../services/platform-auth";
import { docsPage, landingPage, loginPage, registerPage } from "../views/public";

/**
 * 登入後去哪裡：**所有人都是總覽**（`docs/規格草案-工作區資料庫.md` §6）。
 *
 * 以前系統管理員去 `/overview`、開發者去 `/app`（開發者總覽）；兩頁在 v1.47 併成
 * 同一頁，由 `/overview` 依角色分流。
 */
function homeFor(): string {
  return "/overview";
}

/** 主網站：`/` `/docs` `/login` `/register` `/logout`。 */
export function websiteRoutes(deps: Deps) {
  const router = new Hono<AppEnv>();

  router.get("/", async (c) => {
    if (!(await isBootstrapComplete(deps.system))) return c.redirect("/setup");
    return c.html(landingPage());
  });

  router.get("/docs", (c) => c.html(docsPage(c.get("user"))));

  router.get("/login", async (c) => {
    if (!(await isBootstrapComplete(deps.system))) return c.redirect("/setup");
    const user = c.get("user");
    if (user) return c.redirect(homeFor());
    // auth 插槽還沒就緒 → 本機管理員登入（`platformLogin()` 的 local 分支）。
    // 不再像以前那樣直接 redirect 到 /overview：那等於「任何人打 /login 都登入成功」。
    if (!(await loadAuthCube(deps))) {
      return c.html(loginPage(undefined, { allowRegister: false, localAuth: true }));
    }
    const settings = await loadPlatformSettings(deps.system);
    return c.html(loginPage(undefined, { allowRegister: settings.registration }));
  });

  router.post("/login", async (c) => {
    if (!(await isBootstrapComplete(deps.system))) return c.redirect("/setup");
    const localAuth = !(await loadAuthCube(deps));
    const retry = async (message: string, status: 400 | 401) => {
      const allowRegister = localAuth
        ? false
        : (await loadPlatformSettings(deps.system)).registration;
      return c.html(loginPage(message, { allowRegister, localAuth }), status);
    };
    const body = await c.req.parseBody();
    const parsed = loginSchema.safeParse({
      email: String(body.email ?? ""),
      password: String(body.password ?? ""),
    });
    if (!parsed.success) return retry("請輸入有效的 Email 與密碼", 400);
    try {
      const { user, session, mode } = await platformLogin(deps, {
        email: parsed.data.email,
        password: parsed.data.password,
        ip: c.req.header("x-forwarded-for") ?? null,
        userAgent: c.req.header("user-agent") ?? null,
      });
      setSessionCookie(c, session.token, session.expiresAt, deps.config.publicUrl);
      await writeAudit(deps.store, {
        actorType: "user",
        actorId: user.id,
        action: mode === "local" ? "auth.login.local" : "auth.login",
        result: "ok",
      });
      return c.redirect(homeFor());
    } catch (error) {
      const appError = error as { status?: number };
      if (appError.status === 401) return retry("Email 或密碼不正確", 401);
      throw error;
    }
  });

  router.get("/register", async (c) => {
    if (!(await isBootstrapComplete(deps.system))) return c.redirect("/setup");
    if (!(await loadAuthCube(deps))) {
      return errorPage(403, "尚未綁定 auth 插槽，目前不開放註冊。請先由系統管理員綁定 auth。");
    }
    const user = c.get("user");
    if (user) return c.redirect(homeFor());
    const settings = await loadPlatformSettings(deps.system);
    // 關掉註冊不是 404：這是管理員的選擇，直接說明白，不讓人以為網址打錯。
    if (!settings.registration) {
      return c.html(loginPage("這個站台目前不開放註冊，請聯絡管理員。"), 403);
    }
    return c.html(registerPage(undefined, { passwordMinLength: settings.passwordMinLength }));
  });

  router.post("/register", async (c) => {
    if (!(await isBootstrapComplete(deps.system))) return c.redirect("/setup");
    if (!(await loadAuthCube(deps))) {
      return errorPage(403, "尚未綁定 auth 插槽，目前不開放註冊。請先由系統管理員綁定 auth。");
    }
    const settings = await loadPlatformSettings(deps.system);
    if (!settings.registration) {
      return c.html(loginPage("這個站台目前不開放註冊，請聯絡管理員。"), 403);
    }
    const body = await c.req.parseBody();
    const parsed = registerSchema.safeParse({
      displayName: String(body.displayName ?? ""),
      email: String(body.email ?? ""),
      password: String(body.password ?? ""),
    });
    const passwordPolicyOptions = { passwordMinLength: settings.passwordMinLength };
    if (!parsed.success) {
      return c.html(registerPage(parsed.error.issues[0]?.message ?? "輸入資料不正確", passwordPolicyOptions), 400);
    }
    // `registerSchema` 的下限是 8；管理員可以把政策調更高（只會更嚴，不會更鬆）。
    if (parsed.data.password.length < settings.passwordMinLength) {
      return c.html(
        registerPage(`密碼至少需要 ${settings.passwordMinLength} 碼`, passwordPolicyOptions),
        400,
      );
    }
    try {
      const user = await authRegister(deps, { ...parsed.data, role: "developer" });
      const workspace = await registerWorkspace(deps, {
        email: parsed.data.email,
        displayName: parsed.data.displayName,
      });
      const session = await authIssueToken(deps, {
        userId: user.id,
        ip: c.req.header("x-forwarded-for") ?? null,
        userAgent: c.req.header("user-agent") ?? null,
      });
      setSessionCookie(c, session.token, session.expiresAt, deps.config.publicUrl);
      await writeAudit(deps.store, {
        actorType: "user",
        actorId: user.id,
        workspaceId: workspace.id,
        action: "auth.register",
        result: "ok",
      });
      return c.redirect(homeFor());
    } catch (error) {
      const message = (error as Error).message;
      return c.html(registerPage(message.includes("email") ? "此 Email 已註冊" : message, passwordPolicyOptions), 400);
    }
  });

  router.post("/logout", async (c) => {
    const token = getCookie(c, SESSION_COOKIE);
    if (token) {
      const user = await getSessionUser(deps.system, {
        auth: () => deps.workspaces.systemWorkspaceStore(),
        workspace: (id) => deps.workspaces.forWorkspace(id),
      }, token);
      await deleteSession(deps.store, token);
      if (user) {
        await writeAudit(deps.store, {
          actorType: "user",
          actorId: user.id,
          action: "auth.logout",
          result: "ok",
        });
      }
    }
    clearSessionCookie(c);
    return c.redirect("/");
  });

  return router;
}

export function errorPage(status: number, message: string): Response {
  const safe = message
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
  return new Response(
    `<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><title>${status}</title>
     <!--uno--></head>
     <body class="min-h-screen bg-base-200"><div class="mx-auto max-w-md px-4 py-24">
     <div class="card border border-base-300 bg-base-100"><div class="card-body">
     <h1 class="text-3xl font-semibold">${status}</h1>
     <p class="mt-2 text-base-content/70">${safe}</p>
     <a class="btn btn-primary btn-sm mt-4" href="/">回到首頁</a>
     </div></div></div></body></html>`,
    { status, headers: { "content-type": "text/html; charset=utf-8" } },
  );
}
