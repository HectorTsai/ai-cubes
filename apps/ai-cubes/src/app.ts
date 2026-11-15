import { readFileSync, existsSync } from "node:fs";
import { Hono } from "hono";
import { AppError } from "@aicubes/shared";
import type { Deps } from "./config";
import { sessionMiddleware } from "./middleware/session";
import type { AppEnv } from "./middleware/session";
import { adminRoutes } from "./routes/admin";
import { consoleRoutes } from "./routes/console";
import { internalApiRoutes } from "./routes/internal-api";
import { publicApiRoutes } from "./routes/public-api";
import { setupRoutes } from "./routes/setup";
import { errorPage, websiteRoutes } from "./routes/website";
import { unoCssFor } from "./services/uno";

/** layout 會在 <head> 留這個佔位符，回應前換成即時產生的 CSS。 */
export const UNO_PLACEHOLDER = "<!--uno-->";

const alpinePath = new URL(import.meta.resolve("alpinejs/dist/cdn.min.js")).pathname;

/** HTML 回應後處理：把佔位符換成 UnoCSS 即時產生的樣式（不經事先編譯）。 */
async function unoMiddleware(c: Parameters<Parameters<Hono<AppEnv>["use"]>[1]>[0], next: () => Promise<void>): Promise<void> {
  await next();
  const res = c.res;
  const contentType = res.headers.get("content-type") ?? "";
  if (!contentType.includes("text/html") || !res.body) return;
  // 用 clone 讀取，避免消耗原 response 的 body。
  const html = await res.clone().text();
  if (!html.includes(UNO_PLACEHOLDER)) return;
  const css = await unoCssFor(html);
  const headers = new Headers(res.headers);
  headers.delete("content-length");
  c.res = new Response(html.replace(UNO_PLACEHOLDER, `<style>${css}</style>`), {
    status: res.status,
    statusText: res.statusText,
    headers,
  });
}

/** 對外 app：主網站 + 公開區 + 控制台。 */
export function createApp(deps: Deps) {
  const app = new Hono<AppEnv>();

  app.use("*", sessionMiddleware(deps));
  app.use("*", unoMiddleware);

  // Alpine.js 由官方發佈的單檔 bundle 提供，不經打包步驟。
  app.get("/assets/alpine.js", (c) => {
    if (!existsSync(alpinePath)) return c.text("/* alpine.js not found */", 200, {
      "content-type": "text/javascript; charset=utf-8",
    });
    return c.body(readFileSync(alpinePath, "utf8"), 200, {
      "content-type": "text/javascript; charset=utf-8",
      "cache-control": "public, max-age=86400",
    });
  });

  app.route("/", setupRoutes(deps));
  app.route("/", websiteRoutes(deps));
  app.route("/", consoleRoutes(deps));
  app.route("/", adminRoutes(deps));
  app.route("/", publicApiRoutes(deps));

  app.notFound((c) => {
    if (c.req.header("accept")?.includes("text/html")) {
      return errorPage(404, "找不到這個頁面");
    }
    return c.json({ error: { code: "resource.not_found", message: "not found" } }, 404);
  });

  app.onError((error, c) => {
    const isApi =
      c.req.path.startsWith("/v1") || !c.req.header("accept")?.includes("text/html");
    if (error instanceof AppError) {
      if (isApi) {
        return c.json(
          { error: { code: error.code, message: error.message, details: error.details ?? null } },
          error.status as never,
        );
      }
      return errorPage(error.status, error.message);
    }
    console.error("[ai-cubes] unhandled error", error);
    if (isApi) {
      return c.json({ error: { code: "system.internal", message: "系統錯誤" } }, 500);
    }
    return errorPage(500, "系統錯誤");
  });

  return app;
}

/** 內部 app：/internal/v1/*，只綁定 127.0.0.1。 */
export function createInternalApp(deps: Deps) {
  const app = new Hono();
  app.route("/", internalApiRoutes(deps));
  return app;
}
