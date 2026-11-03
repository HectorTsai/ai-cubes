import { Hono } from "hono";
import {
  createSession,
  createUser,
  createWorkspace,
  deleteSession,
  findUserByEmail,
  getSessionUser,
  hashPassword,
  isBootstrapComplete,
  provisionWorkspaceDb,
  verifyPassword,
  writeAudit,
} from "@cubeforge/kernel";
import { loginSchema, registerSchema, setupSchema } from "@cubeforge/shared";
import type { Deps } from "../config";
import type { AppEnv } from "../middleware/session";
import { clearSessionCookie, setSessionCookie, SESSION_COOKIE } from "../middleware/session";
import { bootstrapPlatform } from "../services/bootstrap";
import { docsPage, landingPage, loginPage, registerPage, setupPage } from "../views/public";
import { getCookie } from "hono/cookie";

function homeFor(role: string): string {
  return role === "system_admin" ? "/admin" : "/app";
}

export function pagesRoutes(deps: Deps) {
  const router = new Hono<AppEnv>();

  router.get("/", (c) => {
    if (!isBootstrapComplete(deps.store)) return c.redirect("/setup");
    return c.html(landingPage());
  });

  router.get("/docs", (c) => c.html(docsPage(c.get("user"))));

  router.get("/setup", (c) => {
    if (isBootstrapComplete(deps.store)) return c.redirect("/");
    return c.html(
      setupPage({
        defaults: {
          baseUrl: deps.config.defaultOpenAiBaseUrl,
          model: deps.config.defaultOpenAiModel,
        },
      }),
    );
  });

  router.post("/setup", async (c) => {
    if (isBootstrapComplete(deps.store)) return c.redirect("/");
    const body = await c.req.parseBody();
    const parsed = setupSchema.safeParse({
      displayName: String(body.displayName ?? ""),
      email: String(body.email ?? ""),
      password: String(body.password ?? ""),
      openaiBaseUrl: String(body.openaiBaseUrl ?? ""),
      openaiModel: String(body.openaiModel ?? ""),
      openaiApiKey: String(body.openaiApiKey ?? ""),
    });
    if (!parsed.success) {
      return c.html(
        setupPage({
          defaults: {
            baseUrl: deps.config.defaultOpenAiBaseUrl,
            model: deps.config.defaultOpenAiModel,
          },
          error: parsed.error.issues[0]?.message ?? "輸入資料不正確",
        }),
        400,
      );
    }
    try {
      const { admin } = await bootstrapPlatform(deps, parsed.data);
      const session = createSession(deps.store, admin.id, {
        ip: c.req.header("x-forwarded-for") ?? null,
        userAgent: c.req.header("user-agent") ?? null,
      });
      setSessionCookie(c, session.token, session.expiresAt, deps.config.publicUrl);
      return c.redirect("/admin");
    } catch (error) {
      return c.html(
        setupPage({
          defaults: {
            baseUrl: parsed.data.openaiBaseUrl,
            model: parsed.data.openaiModel,
          },
          error: (error as Error).message,
        }),
        400,
      );
    }
  });

  router.get("/login", (c) => {
    if (!isBootstrapComplete(deps.store)) return c.redirect("/setup");
    const user = c.get("user");
    if (user) return c.redirect(homeFor(user.role));
    return c.html(loginPage());
  });

  router.post("/login", async (c) => {
    const body = await c.req.parseBody();
    const parsed = loginSchema.safeParse({
      email: String(body.email ?? ""),
      password: String(body.password ?? ""),
    });
    if (!parsed.success) return c.html(loginPage("請輸入有效的 Email 與密碼"), 400);
    const user = findUserByEmail(deps.store, parsed.data.email);
    if (!user || user.status !== "active" || !(await verifyPassword(parsed.data.password, user.password_hash))) {
      return c.html(loginPage("Email 或密碼不正確"), 401);
    }
    const session = createSession(deps.store, user.id, {
      ip: c.req.header("x-forwarded-for") ?? null,
      userAgent: c.req.header("user-agent") ?? null,
    });
    setSessionCookie(c, session.token, session.expiresAt, deps.config.publicUrl);
    writeAudit(deps.store, {
      actorType: "user",
      actorId: user.id,
      action: "auth.login",
      result: "ok",
    });
    return c.redirect(homeFor(user.role));
  });

  router.get("/register", (c) => {
    if (!isBootstrapComplete(deps.store)) return c.redirect("/setup");
    const user = c.get("user");
    if (user) return c.redirect(homeFor(user.role));
    return c.html(registerPage());
  });

  router.post("/register", async (c) => {
    if (!isBootstrapComplete(deps.store)) return c.redirect("/setup");
    const body = await c.req.parseBody();
    const parsed = registerSchema.safeParse({
      displayName: String(body.displayName ?? ""),
      email: String(body.email ?? ""),
      password: String(body.password ?? ""),
    });
    if (!parsed.success) {
      return c.html(registerPage(parsed.error.issues[0]?.message ?? "輸入資料不正確"), 400);
    }
    try {
      const passwordHash = await hashPassword(parsed.data.password);
      const user = createUser(deps.store, {
        ...parsed.data,
        passwordHash,
        role: "developer",
      });
      const workspace = createWorkspace(deps.store, user.id, parsed.data.displayName);
      provisionWorkspaceDb(deps.config.paths, workspace.id);
      const session = createSession(deps.store, user.id, {
        ip: c.req.header("x-forwarded-for") ?? null,
        userAgent: c.req.header("user-agent") ?? null,
      });
      setSessionCookie(c, session.token, session.expiresAt, deps.config.publicUrl);
      writeAudit(deps.store, {
        actorType: "user",
        actorId: user.id,
        workspaceId: workspace.id,
        action: "auth.register",
        result: "ok",
      });
      return c.redirect("/app");
    } catch (error) {
      const message = (error as Error).message;
      return c.html(registerPage(message.includes("email") ? "此 Email 已註冊" : message), 400);
    }
  });

  router.post("/logout", (c) => {
    const token = getCookie(c, SESSION_COOKIE);
    if (token) {
      const user = getSessionUser(deps.store, token);
      deleteSession(deps.store, token);
      if (user) {
        writeAudit(deps.store, {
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
     <link rel="stylesheet" href="/assets/app.css"></head>
     <body class="min-h-screen bg-base-200"><div class="mx-auto max-w-md px-4 py-24">
     <div class="card border border-base-300 bg-base-100"><div class="card-body">
     <h1 class="text-3xl font-semibold">${status}</h1>
     <p class="mt-2 text-base-content/70">${safe}</p>
     <a class="btn btn-primary btn-sm mt-4" href="/">回到首頁</a>
     </div></div></div></body></html>`,
    { status, headers: { "content-type": "text/html; charset=utf-8" } },
  );
}
