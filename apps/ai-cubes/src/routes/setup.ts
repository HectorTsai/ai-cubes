import { Hono } from "hono";
import {
  bootstrapSystemAdmin,
  isBootstrapComplete,
  resolveAssistantForPage,
  seedDefaultAssistant,
  setPageAssistant,
  writeAudit,
} from "@aicubes/kernel";
import { AppError, registerSchema } from "@aicubes/shared";
import type { Deps } from "../config";
import type { AppEnv } from "../middleware/session";
import { bootstrapOfficialResources, ensureOfficialSlots } from "../services/bootstrap";
import { setupPage } from "../views/setup";

/** 憑證格式與 official auth-local cube 一致（argon2id），之後可直接登入。 */
async function hashPassword(password: string): Promise<string> {
  return Bun.password.hash(password, { algorithm: "argon2id", memoryCost: 65536, timeCost: 3 });
}

/** 初次啟動：建立系統管理員；資料庫非空時一律關閉。 */
export function setupRoutes(deps: Deps) {
  const router = new Hono<AppEnv>();

  router.get("/setup", async (c) => {
    if (await isBootstrapComplete(deps.store)) return c.redirect("/admin");
    return c.html(setupPage());
  });

  router.post("/setup", async (c) => {
    if (await isBootstrapComplete(deps.store)) return c.redirect("/admin");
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
      const { user } = await bootstrapSystemAdmin(deps.store, {
        email: parsed.data.email,
        displayName: parsed.data.displayName,
        passwordHash,
      });
      // 預設聊天助手：不使用任何工具；它同時被登記成頁面對應的 `/` ——
      // 「預設」只有這一個地方（2026-11-22 起不再有系統設定的預設助手）。
      const seeded = await seedDefaultAssistant(deps.store, user.id);
      if (!(await resolveAssistantForPage(deps.store, "/"))) {
        await setPageAssistant(deps.store, "/", seeded.id);
      }
      // 插槽定義先裝：沒有插槽定義就沒有 `/admin/bindings/<slot>` 這頁，
      // 「請綁定核心插槽」也就無處可去。
      const slots = await ensureOfficialSlots(deps);
      // 官方 Assistant / Skill 從市集匯入；八個核心 Cube 已隨安裝內建，不會重複下載。
      const resources = await bootstrapOfficialResources(deps);
      await writeAudit(deps.store, {
        actorType: "user",
        actorId: user.id,
        action: "setup.complete",
        resource: "system_admin",
        result: "ok",
      });
      const slotSummary =
        slots.installed.length > 0
          ? `插槽定義已從市集下載 ${slots.installed.length} 項。`
          : slots.updated.length > 0
            ? `插槽定義已更新 ${slots.updated.length} 項。`
            : "插槽定義已就緒。";
      const resourceSummary =
        resources.downloaded.length > 0
          ? `官方資源已下載 ${resources.downloaded.length} 項。`
          : resources.updated.length > 0
            ? `官方資源已更新 ${resources.updated.length} 項。`
            : "官方資源已就緒。";
      return c.redirect(
        `/admin/bindings?ok=${encodeURIComponent(
          `初始化完成！${slotSummary}官方 Cube 已匯入資源庫，${resourceSummary}請綁定核心插槽。`,
        )}`,
      );
    } catch (error) {
      if (error instanceof AppError && error.code === "setup.disabled") return c.redirect("/admin");
      throw error;
    }
  });

  return router;
}
