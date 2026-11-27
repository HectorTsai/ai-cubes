import { Hono } from "hono";
import { getCookie } from "hono/cookie";
import {
  deleteSession,
  getSessionUser,
  isSetupCompleted,
  writeAudit,
} from "@aicubes/kernel";
import { loginSchema } from "@aicubes/shared";
import type { Deps } from "../config";
import type { AppEnv } from "../middleware/session";
import { clearSessionCookie, setSessionCookie, SESSION_COOKIE } from "../middleware/session";
import { loadPlatformSettings } from "../services/platform-settings";
import { platformLogin } from "../services/platform-auth";
import { docsPage, landingPage, loginPage } from "../views/public";

/**
 * 登入後去哪裡：**總覽**。單節點只有擁有者，沒有「開發者總覽」那一頁。
 */
function homeFor(): string {
  return "/overview";
}

/** 主網站：`/` `/docs` `/login` `/logout`（沒有公開註冊：單節點只有擁有者）。 */
export function websiteRoutes(deps: Deps) {
  const router = new Hono<AppEnv>();

  router.get("/", async (c) => {
    if (!(await isSetupCompleted(deps.store))) return c.redirect("/setup");
    return c.html(landingPage());
  });

  router.get("/docs", (c) => c.html(docsPage(c.get("user"))));

  router.get("/login", async (c) => {
    if (!(await isSetupCompleted(deps.store))) return c.redirect("/setup");
    const user = c.get("user");
    if (user) return c.redirect(homeFor());
    // 登入只有一條路：擁有者的本機密碼（`platformLogin()`）。
    return c.html(loginPage(undefined, { allowRegister: false, localAuth: true }));
  });

  router.post("/login", async (c) => {
    if (!(await isSetupCompleted(deps.store))) return c.redirect("/setup");
    const retry = async (message: string, status: 400 | 401) =>
      c.html(loginPage(message, { allowRegister: false, localAuth: true }), status);
    const body = await c.req.parseBody();
    const parsed = loginSchema.safeParse({
      email: String(body.email ?? ""),
      password: String(body.password ?? ""),
    });
    if (!parsed.success) return retry("請輸入有效的 Email 與密碼", 400);
    try {
      const { user, session } = await platformLogin(deps, {
        email: parsed.data.email,
        password: parsed.data.password,
        ip: c.req.header("x-forwarded-for") ?? null,
        userAgent: c.req.header("user-agent") ?? null,
      });
      setSessionCookie(c, session.token, session.expiresAt, deps.config.publicUrl);
      await writeAudit(deps.store, {
        actorType: "user",
        actorId: user.id,
        action: "auth.login",
        result: "ok",
      });
      return c.redirect(homeFor());
    } catch (error) {
      const appError = error as { status?: number };
      if (appError.status === 401) return retry("Email 或密碼不正確", 401);
      throw error;
    }
  });

  router.post("/logout", async (c) => {
    const token = getCookie(c, SESSION_COOKIE);
    if (token) {
      const user = await getSessionUser(deps.store, token);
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
