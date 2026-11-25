import { Hono } from "hono";
import { resolveSlot } from "@aicubes/kernel";
import { Errors, runRequestSchema } from "@aicubes/shared";
import type { Deps } from "../config";
import { executeRun } from "../gateway/execute";
import { findApiKey } from "../services/api-key-auth";
import type { AppEnv } from "../middleware/session";

function bearer(c: { req: { header: (name: string) => string | undefined } }): string {
  const header = c.req.header("authorization") ?? "";
  if (!header.startsWith("Bearer ")) throw Errors.invalidKey();
  const token = header.slice(7).trim();
  if (!token) throw Errors.invalidKey();
  return token;
}

/** 公開 API：`/v1/*`，以 API Key 驗證。 */
export function publicApiRoutes(deps: Deps) {
  const router = new Hono<AppEnv>();

  router.post("/v1/runs", async (c) => {
    const apiKey = bearer(c);
    // Key 屬於哪一個工作區由 `executeRun()` 自己找（它才知道要開哪個庫），
    // 這裡只先擋「根本不是我們的 key」的請求，免得白跑一次 JSON 解析。
    if (!apiKey) throw Errors.invalidKey();
    let json: unknown;
    try {
      json = await c.req.json();
    } catch {
      throw Errors.badRequest("請求必須是 JSON");
    }
    const parsed = runRequestSchema.safeParse(json);
    if (!parsed.success) throw Errors.badRequest("請求格式錯誤", parsed.error.flatten());
    const result = await executeRun(deps, { apiKey, request: parsed.data });
    return result.response;
  });

  router.get("/v1/models", async (c) => {
    const apiKey = bearer(c);
    const found = await findApiKey(deps, apiKey);
    if (!found) throw Errors.invalidKey();
    if (!found.scopes.includes("models:list")) {
      throw Errors.forbidden("此 API Key 沒有 models:list 權限");
    }
    const ai = await deps.workspaces.run(found.workspaceId, async () =>
      resolveSlot(deps.store, "ai", await deps.workspaces.resolver()),
    );
    if (!ai) throw Errors.agentUnavailable();
    const model = String(ai.config.model ?? "unknown");
    return c.json({
      object: "list",
      data: [{ id: model, object: "model", owned_by: "ai-cubes" }],
    });
  });

  return router;
}
