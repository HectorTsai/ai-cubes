import { Hono } from "hono";
import { authenticateApiKey, resolveSlot } from "@aicubes/kernel";
import { Errors, runRequestSchema } from "@aicubes/shared";
import type { Deps } from "../config";
import { executeRun } from "../gateway/execute";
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
    const auth = await authenticateApiKey(deps.store, apiKey, deps.config.apiKeyPepper);
    if (!auth) throw Errors.invalidKey();
    if (!auth.key.scopes.split(",").includes("runs:create")) {
      throw Errors.forbidden("此 API Key 沒有 runs:create 權限");
    }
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
    const auth = await authenticateApiKey(deps.store, apiKey, deps.config.apiKeyPepper);
    if (!auth) throw Errors.invalidKey();
    if (!auth.key.scopes.split(",").includes("models:list")) {
      throw Errors.forbidden("此 API Key 沒有 models:list 權限");
    }
    const ai = await resolveSlot(deps.store, auth.workspace.id, "ai");
    if (!ai) throw Errors.agentUnavailable();
    const model = String(ai.config.model ?? "unknown");
    return c.json({
      object: "list",
      data: [{ id: model, object: "model", owned_by: "ai-cubes" }],
    });
  });

  return router;
}
