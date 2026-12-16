import { Hono } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import {
  deleteSession,
  getSessionUser,
  isSetupCompleted,
  writeAudit,
} from "@aicubes/kernel";
import { loginSchema, normalizeLocale } from "@aicubes/shared";
import type { Deps } from "../config";
import type { AppEnv } from "../middleware/session";
import { clearSessionCookie, setSessionCookie, SESSION_COOKIE } from "../middleware/session";
import { platformLogin } from "../services/platform-auth";
import { esc } from "../views/layout";
import { LOCALE_COOKIE, availableUiLocales, currentLocale, t } from "../i18n";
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
    return c.html(loginPage());
  });

  router.post("/login", async (c) => {
    if (!(await isSetupCompleted(deps.store))) return c.redirect("/setup");
    const retry = async (message: string, status: 400 | 401) =>
      c.html(loginPage(message), status);
    const body = await c.req.parseBody();
    const parsed = loginSchema.safeParse({
      email: String(body.email ?? ""),
      password: String(body.password ?? ""),
    });
    if (!parsed.success) return retry(t("請輸入有效的 Email 與密碼"), 400);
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
      if (appError.status === 401) return retry(t("Email 或密碼不正確"), 401);
      throw error;
    }
  });

  /**
   * 介面語言切換。只接受「現在真的可切」的語言；cookie 寫一年，下一次請求的
   * locale middleware 會照它走（cookie 優先於 Accept-Language）。
   *
   * 回到來源頁：有 Referer 就取它的 path＋query（不取 host，避免開放轉址），
   * 沒有就回首頁。表單都在同源頁面，正常情況一定帶 Referer。
   */
  router.post("/locale", async (c) => {
    const body = await c.req.parseBody();
    const locale = String(body.locale ?? "");
    let back = "/";
    const referer = c.req.header("referer");
    if (referer) {
      try {
        const url = new URL(referer);
        const path = `${url.pathname}${url.search}`;
        // 只接受站內路徑。`//evil.example` 會被瀏覽器當成 protocol-relative 的外站；
        // Referer 是使用者可控制的標頭，所以這裡一定要擋，不能只取 host 以外的部分。
        back = path.startsWith("/") && !path.startsWith("//") && !path.startsWith("/\\") ? path : "/";
      } catch {
        back = "/";
      }
    }
    const normalized = normalizeLocale(locale);
    if (normalized && availableUiLocales().includes(normalized)) {
      setCookie(c, LOCALE_COOKIE, normalized, {
        httpOnly: true,
        sameSite: "Lax",
        path: "/",
        secure: deps.config.publicUrl.startsWith("https://"),
        maxAge: 60 * 60 * 24 * 365,
      });
    }
    return c.redirect(back);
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
    `<!doctype html><html lang="${esc(currentLocale())}"><head><meta charset="utf-8"><title>${status}</title>
     <!--uno--></head>
     <body class="min-h-screen bg-base-200"><div class="mx-auto max-w-md px-4 py-24">
     <div class="card border border-base-300 bg-base-100"><div class="card-body">
     <h1 class="text-3xl font-semibold">${status}</h1>
     <p class="mt-2 text-base-content/70">${safe}</p>
     <a class="btn btn-primary btn-sm mt-4" href="/">${esc(t("回到首頁"))}</a>
     </div></div></div></body></html>`,
    { status, headers: { "content-type": "text/html; charset=utf-8" } },
  );
}
