import { existsSync } from "node:fs";
import { join, normalize } from "node:path";
import { db, migrate } from "./db.ts";
import { seedIfEmpty } from "./seed.ts";
import { userFromRequest } from "./auth.ts";
import { match, htmlResponse, type Ctx, type Route } from "./router.ts";
import { homeRoutes } from "./routes/home.ts";
import { authRoutes } from "./routes/auth.ts";
import { learnRoutes } from "./routes/learn.ts";
import { dashboardRoutes } from "./routes/dashboard.ts";
import { communityRoutes } from "./routes/community.ts";
import { errorPage } from "./views/layout.ts";
import { registerLangs } from "./views/ui.ts";

// ---- 初始化数据库与种子内容 ----
migrate();
seedIfEmpty();
registerLangs(
  db.query("SELECT code, name, flag, accent, speech_code AS speechCode FROM languages ORDER BY sort").all() as {
    code: string;
    name: string;
    flag: string;
    accent: string;
    speechCode: string;
  }[],
);

const routes: Route[] = [
  ...homeRoutes(),
  ...authRoutes(),
  ...learnRoutes(),
  ...dashboardRoutes(),
  ...communityRoutes(),
];

const PUBLIC_DIR = normalize(join(import.meta.dir, "..", "public"));
const MIME: Record<string, string> = {
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".json": "application/json; charset=utf-8",
};

const port = Number(process.env.LINGUA_PORT || process.env.PORT || 8799);
const hostname = process.env.LINGUA_HOST || process.env.HOST || "0.0.0.0";

Bun.serve({
  port,
  hostname,
  idleTimeout: 0,
  async fetch(req) {
    const url = new URL(req.url);
    const path = url.pathname;

    // 静态资源
    if (path.startsWith("/assets/")) {
      const file = normalize(join(PUBLIC_DIR, path.slice("/assets/".length)));
      if (!file.startsWith(PUBLIC_DIR) || !existsSync(file)) {
        return new Response("not found", { status: 404 });
      }
      const ext = file.slice(file.lastIndexOf("."));
      return new Response(Bun.file(file), {
        headers: { "content-type": MIME[ext] ?? "application/octet-stream", "cache-control": "no-cache" },
      });
    }

    const user = userFromRequest(req);
    const m = match(routes, req.method, path);
    if (!m) {
      return htmlResponse(errorPage(404, "找不到这个页面", user), { status: 404 });
    }

    let form: FormData | null = null;
    if (req.method === "POST") {
      const ct = req.headers.get("content-type") ?? "";
      if (ct.includes("application/x-www-form-urlencoded") || ct.includes("multipart/form-data")) {
        form = await req.formData();
      }
    }

    const ctx: Ctx = { req, url, params: m.params, user, query: url.searchParams, form };

    try {
      const result = await m.route.handler(ctx);
      if (result instanceof Response) return result;
      return htmlResponse(result);
    } catch (error) {
      console.error("[lingua] handler error", error);
      return htmlResponse(errorPage(500, "服务器开小差了，请稍后再试", user), { status: 500 });
    }
  },
});

console.log(`[lingua] 多语种学习平台已启动  http://localhost:${port}`);
