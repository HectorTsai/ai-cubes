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

const cssPath = new URL("../public/app.css", import.meta.url).pathname;

/** 對外 app：主網站 + 公開區 + 控制台。 */
export function createApp(deps: Deps) {
  const app = new Hono<AppEnv>();

  app.use("*", sessionMiddleware(deps));

  app.get("/assets/app.css", (c) => {
    if (!existsSync(cssPath)) {
      return c.text("/* run: bun run build:css */", 200, {
        "content-type": "text/css; charset=utf-8",
      });
    }
    return c.body(readFileSync(cssPath, "utf8"), 200, {
      "content-type": "text/css; charset=utf-8",
      "cache-control": "public, max-age=300",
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
