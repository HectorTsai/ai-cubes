import { Hono } from "hono";
import {
  bootstrapSystemAdmin,
  isBootstrapComplete,
  seedDefaultAssistant,
  writeAudit,
} from "@aicubes/kernel";
import { AppError, registerSchema } from "@aicubes/shared";
import type { Deps } from "../config";
import type { AppEnv } from "../middleware/session";
import { bootstrapOfficialResources } from "../services/bootstrap";
import { setupPage } from "../views/setup";

/** 憑證格式與 official auth-local cube 一致（argon2id），之後可直接登入。 */
async function hashPassword(password: string): Promise<string> {
  return Bun.password.hash(password, { algorithm: "argon2id", memoryCost: 65536, timeCost: 3 });
}

/** 初次啟動：建立系統管理員；資料庫非空時一律關閉。 */
export function setupRoutes(deps: Deps) {
  const router = new Hono<AppEnv>();

  router.get("/setup", (c) => {
    if (isBootstrapComplete(deps.store)) return c.redirect("/admin");
    return c.html(setupPage());
  });

  router.post("/setup", async (c) => {
    if (isBootstrapComplete(deps.store)) return c.redirect("/admin");
    const body = await c.req.parseBody();
    const parsed = registerSchema.safeParse({
      displayName: String(body.displayName ?? ""),
      email: String(body.email ?? ""),
      password: String(body.password ?? ""),
    });
    if (!parsed.success) {
      return c.html(setupPage(parsed.error.issues[0]?.message ?? "輸入資料不正確"), 400);
    }

    try {
      const passwordHash = await hashPassword(parsed.data.password);
      const { user } = bootstrapSystemAdmin(deps.store, {
        email: parsed.data.email,
        displayName: parsed.data.displayName,
        passwordHash,
      });
      // 預設聊天助手：不使用任何工具，所有未指定頁面對應的入口都落到它。
      seedDefaultAssistant(deps.store, user.id);
      // 官方 Assistant / Skill 從市集匯入；七個核心 Cube 已隨安裝內建，不會重複下載。
      const resources = await bootstrapOfficialResources(deps);
      writeAudit(deps.store, {
        actorType: "user",
        actorId: user.id,
        action: "setup.complete",
        resource: "system_admin",
        result: "ok",
      });
      const resourceSummary =
        resources.downloaded.length > 0
          ? `官方資源已下載 ${resources.downloaded.length} 項。`
          : resources.updated.length > 0
            ? `官方資源已更新 ${resources.updated.length} 項。`
            : "官方資源已就緒。";
      return c.redirect(
        `/admin/bindings?ok=${encodeURIComponent(
          `初始化完成！官方 Cube 已匯入資源庫，${resourceSummary}請綁定七個核心插槽。`,
        )}`,
      );
    } catch (error) {
      if (error instanceof AppError && error.code === "setup.disabled") return c.redirect("/admin");
      throw error;
    }
  });

  return router;
}
