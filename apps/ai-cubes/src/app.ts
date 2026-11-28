import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Hono } from "hono";
import { AppError } from "@aicubes/shared";
import { getCubeVersion } from "@aicubes/kernel";
import type { Deps } from "./config";
import { sessionMiddleware } from "./middleware/session";
import type { AppEnv } from "./middleware/session";
import { adminRoutes } from "./routes/admin";
import { consoleRoutes } from "./routes/console";
import { internalApiRoutes } from "./routes/internal-api";
import { marketplaceEndpointRoutes } from "./routes/marketplace-endpoint";
import { uplineApplicationRoutes } from "./routes/upline-application";
import { uplineExecutionRoutes } from "./routes/upline-execution";
import { publicApiRoutes } from "./routes/public-api";
import { setupRoutes } from "./routes/setup";
import { errorPage, websiteRoutes } from "./routes/website";
import { unoCssFor } from "./services/uno";
import {
  findMarketplaceEntry,
  loadInstalledCubeIcon,
  loadMarketplace,
  loadMarketplaceIcon,
} from "./services/marketplace";
import type { LoadedMarketplace } from "./services/marketplace";
import {
  fallbackIconForEntry,
  fallbackIconName,
  readBundledIcon,
  slotIconName,
} from "./services/marketplace-icons";
import { readShelfIndex } from "./services/shelf";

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

  // 市集卡片圖示：`public/icons/*.png`，檔名固定 `[a-z0-9-]`，不經過任何打包。
  app.get("/assets/icons/:file", (c) => {
    const file = c.req.param("file");
    if (!/^[a-z0-9-]+\.png$/.test(file)) return c.notFound();
    const iconPath = fileURLToPath(new URL(`../public/icons/${file}`, import.meta.url));
    if (!existsSync(iconPath)) return c.notFound();
    return c.body(readFileSync(iconPath), 200, {
      "content-type": "image/png",
      "cache-control": "public, max-age=86400",
    });
  });

  // 每筆市集條目自己的圖示（v7.12）：`/assets/marketplace-icons/<條目 id>.png`。
  //
  // 圖示本身由市集 Cube 帶著走（`fetchIcon`），平台不認得任何一個商品；沒有自己
  // 圖示的條目（舊市集、第三方沒帶）退回類型圖，所以這個網址永遠有東西回。
  // 條目 id 含點（`official.ai.openai-compatible`），檔名規則因此允許 `.`。
  app.get("/assets/marketplace-icons/:file", async (c) => {
    const file = c.req.param("file");
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*\.png$/.test(file)) return c.notFound();
    const id = file.slice(0, -".png".length);

    // 上線是插槽 Cube：這條路由每次都是一個新實例，用完（含提前 return）要放掉。
    // 上線連不上時回 404 而不是 500：一張圖的來源掛掉不該讓整個頁面跳出錯誤頁，
    // 卡片會退回類型圖。
    let loaded: LoadedMarketplace | null = null;
    try {
      loaded = await loadMarketplace(deps);
      if (!loaded) return c.notFound();
      // 只問這一筆：走 HTTP 的上線若走 `listCubes()`，一張圖就是「整份目錄 ＋
      // 每一筆各一次 detail 請求」。
      const entry = await findMarketplaceEntry(loaded, id);
      if (!entry) {
        // 條目不在市集裡（換版、刪除）：給類型圖也不對，直接 404。
        return c.notFound();
      }

      const own = await loadMarketplaceIcon(loaded, id);
      const bytes = own ?? readBundledIcon(fallbackIconForEntry(entry));
      if (!bytes) return c.notFound();
      return c.body(Buffer.from(bytes), 200, {
        "content-type": "image/png",
        "cache-control": "public, max-age=86400",
      });
    } catch {
      return c.notFound();
    } finally {
      await loaded?.close?.();
    }
  });

  // 貨架上的商品圖示：上架時從 zip 帶進來的 `icons/<id>.png`；沒有就退回類型圖。
  // 貨架是「我有的貨」，沒有圖示不該是一個破圖 —— 所以這條路由永遠有東西回（除非
  // 那個 id 根本不在貨架上，那才是真的 404）。
  app.get("/assets/shelf-icons/:file", (c) => {
    const file = c.req.param("file");
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*\.png$/.test(file)) return c.notFound();
    const id = file.slice(0, -".png".length);
    const entry = readShelfIndex(deps).find((candidate) => candidate.id === id);
    if (!entry) return c.notFound();
    const own = join(deps.config.paths.shelfDir, "icons", `${id}.png`);
    const bytes =
      (existsSync(own) ? readFileSync(own) : null) ??
      readBundledIcon(entry.kind === "slot" ? slotIconName(entry.id.split(".").pop() ?? "") : fallbackIconName(entry.type));
    if (!bytes) return c.notFound();
    return c.body(Buffer.from(bytes), 200, {
      "content-type": "image/png",
      "cache-control": "public, max-age=300",
    });
  });

  // 已安裝 Cube 自己的圖示：從**它的套件**讀（`cube.json` 的 `icon`）。
  // 版本是不可變的，所以這個網址可以快取；沒有圖示就退回類型圖。
  app.get("/assets/cubes/:versionId/icon", async (c) => {
    const version = await getCubeVersion(deps.store, c.req.param("versionId"));
    if (!version) return c.notFound();
    const own = await loadInstalledCubeIcon(deps, version);
    const bytes = own ?? readBundledIcon(fallbackIconName(version.type));
    if (!bytes) return c.notFound();
    return c.body(Buffer.from(bytes), 200, {
      "content-type": "image/png",
      "cache-control": "public, max-age=86400",
    });
  });

  app.route("/", setupRoutes(deps));
  app.route("/", websiteRoutes(deps));
  app.route("/", consoleRoutes(deps));
  app.route("/", adminRoutes(deps));
  // 對下線的市集端點：`/.well-known/aicubes` ＋ `/api/marketplace/*`。
  // 認證走**下線憑據**（`Authorization: Bearer dl_live_…`），不是 session cookie，
  // 所以排在這裡（與 `/v1` 同一類「程式呼叫」的路由）。
  app.route("/", marketplaceEndpointRoutes(deps));
  // 上線推申請結論進來的收件端點（只在上線 Cube 支援申請時存在，見檔頭）。
  app.route("/", uplineApplicationRoutes(deps));
  // 下線要求**代執行**（`POST /api/upline/run`）：拿的也是下線憑據，但要求
  // `run:execute`（跟拿貨分開，見 `routes/upline-execution.ts`）。
  app.route("/", uplineExecutionRoutes(deps));
  app.route("/", publicApiRoutes(deps));

  app.notFound((c) => {
    // 留一行在 server.log：setup 精靈全靠表單 POST／302，畫面只會說「找不到頁面」，
    // 分不出是「路徑不存在」還是「那一步被關掉了」。method＋path＋referer 就夠定位。
    console.warn(
      `[ai-cubes] 404 ${c.req.method} ${c.req.path} referer=${c.req.header("referer") ?? "-"}`,
    );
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
