import { Hono } from "hono";
import {
  createSession,
  createUser,
  encryptSecret,
  ensureJwtKey,
  ensureWorkspaceSchema,
  isBootstrapComplete,
  markBootstrapComplete,
  resolveAssistantForPage,
  seedDefaultAssistant,
  setPageAssistant,
  setWorkspaceDb,
  WORKSPACE_SCHEMA_VERSION,
  getSetting,
  setSetting,
} from "@aicubes/kernel";
import { seedOfficialCubes } from "@aicubes/cube-loader";
import { PLATFORM_SETTING_KEYS, registerSchema } from "@aicubes/shared";
import type { Deps } from "../config";
import type { AppEnv } from "../middleware/session";
import { setSessionCookie } from "../middleware/session";
import { bootstrapOfficialResources, ensureOfficialSlots } from "../services/bootstrap";
import { seedShelf } from "../services/shelf";
import {
  collectCubeConfig,
  collectCubeSecrets,
  listBuiltinDbCubes,
} from "../services/builtin-db-cubes";
import { loadPlatformSettings } from "../services/platform-settings";
import { openWorkspaceDatabase } from "../services/workspace-store";
import type { WorkspaceDb } from "../services/workspace-store";
import { setupPage } from "../views/setup";

/** 憑證格式與 official auth-local cube 一致（argon2id），之後可直接登入。 */
async function hashPassword(password: string): Promise<string> {
  return Bun.password.hash(password, { algorithm: "argon2id", memoryCost: 65536, timeCost: 3 });
}

/**
 * 初次啟動：**一次寫完**站台、管理員、資料庫（`docs/規格草案-工作區資料庫.md` §5）。
 *
 * 沒有 `pending_admin`、沒有「管理員存在但還沒有資料庫」的中間狀態：任一步失敗
 * 就把剛建好的目錄列刪掉、回到 `/setup`，反正沒有資料要保。
 */
export function setupRoutes(deps: Deps) {
  const router = new Hono<AppEnv>();

  const done = async (): Promise<boolean> =>
    (await deps.workspaces.systemWorkspace()) !== null ||
    (await isBootstrapComplete(deps.system));

  router.get("/setup", async (c) => {
    if (await done()) return c.redirect("/login");
    return c.html(setupPage(listBuiltinDbCubes(deps.config.paths)));
  });

  router.post("/setup", async (c) => {
    if (await done()) return c.redirect("/login");

    const body = await c.req.parseBody();
    const cubes = listBuiltinDbCubes(deps.config.paths);
    const form = (name: string): string | null => {
      const value = body[name];
      return typeof value === "string" ? value : null;
    };
    const raw = {
      siteName: String(body.siteName ?? "").trim(),
      displayName: String(body.displayName ?? ""),
      email: String(body.email ?? ""),
      password: String(body.password ?? ""),
      dbCube: String(body.dbCube ?? ""),
    };

    const renderError = (message: string, status = 400) =>
      c.html(
        setupPage(cubes, {
          error: message,
          values: {
            siteName: raw.siteName,
            displayName: raw.displayName,
            email: raw.email,
            ...Object.fromEntries(
              Object.entries(body).filter(
                ([key, value]) => key.startsWith("config.") && typeof value === "string",
              ) as [string, string][],
            ),
          },
        }),
        status as 400,
      );

    const parsed = registerSchema.safeParse({
      displayName: raw.displayName,
      email: raw.email,
      password: raw.password,
    });
    if (!parsed.success) return renderError(parsed.error.issues[0]?.message ?? "輸入資料不正確");
    if (!raw.siteName) return renderError("請填站台名稱");

    const cube = cubes.find((item) => item.cubeId === raw.dbCube) ?? cubes[0];
    if (!cube) return renderError("找不到可用的 db-cube：請確認 cubes/official/* 已隨程式附帶");

    // 連線 JSON：設定與（加密後的）憑據放在一起，整份寫進系統庫 `workspaces.db`。
    const typedSecrets = collectCubeSecrets(cube, form);
    const sealedSecrets = Object.fromEntries(
      Object.entries(typedSecrets).map(([key, value]) => [
        key,
        encryptSecret(value, deps.config.masterKey),
      ]),
    );
    const db: WorkspaceDb = {
      kind: "cube",
      cubeId: cube.cubeId,
      version: cube.version,
      entry: cube.entry,
      config: collectCubeConfig(cube, form),
      ...(Object.keys(sealedSecrets).length > 0 ? { secrets: sealedSecrets } : {}),
    };

    // 1. 先把庫開起來（連不上就停在這一步，什麼都還沒寫）。
    let workspaceStore;
    try {
      const opened = await openWorkspaceDatabase(deps.config.paths, db, deps.config.masterKey);
      workspaceStore = opened.store;
      await ensureWorkspaceSchema(workspaceStore);
    } catch (error) {
      return renderError(`連不上資料庫：${(error as Error).message}`, 400);
    }

    // 2. 系統庫：目錄列（`kind = 'platform'`，全庫唯一）。
    const passwordHash = await hashPassword(parsed.data.password);
    const workspace = await (await import("@aicubes/kernel")).createWorkspace(deps.system, {
      ownerEmail: parsed.data.email,
      displayName: parsed.data.displayName,
      kind: "platform",
    });

    /** 自舉（插槽定義／官方 Skill‧Assistant）裝不起來的項目，最後併進提示訊息。 */
    let bootstrapFailures: { ref: string; message: string }[] = [];

    try {
      // 3. 管理員那一列寫進**這個工作區的庫**（不是系統庫）。
      const user = await createUser(workspaceStore, {
        email: parsed.data.email,
        displayName: parsed.data.displayName,
        passwordHash,
        role: "system_admin",
      });
      // 4. 連線（含加密憑據）與版本標記。
      await setWorkspaceDb(deps.system, workspace.id, {
        db: JSON.stringify(db),
        schemaVersion: WORKSPACE_SCHEMA_VERSION,
      });
      await markBootstrapComplete(deps.system);
      await setSetting(deps.system, PLATFORM_SETTING_KEYS.siteName, raw.siteName);
      // 內部執行信封（gateway → worker）的簽章金鑰只存在系統庫裡，開機那次
      // （`index.ts`）在「還沒 setup」時整段跳過 —— 第一次 setup 之後沒有人補，
      // 於是第一次對話就 500 `JWT key not initialized`。這裡補上，不等重啟。
      await ensureJwtKey(deps.system, deps.config.masterKey, deps.config.paths.jwtPublicPem);

      // 5. 站台設定重新載入（`layout()` 讀的是快取，不能等第一次請求）。
      await loadPlatformSettings(deps.system);

      // 6. 發 session：`workspace_id` 就是剛建好的這一個。
      const session = await createSession(
        deps.system,
        { userId: user.id, workspaceId: workspace.id },
        {
          ip: c.req.header("x-forwarded-for") ?? null,
          userAgent: c.req.header("user-agent") ?? null,
        },
      );
      setSessionCookie(c, session.token, session.expiresAt, deps.config.publicUrl);

      // 7. 其餘「平台自己的東西」都在這個工作區的庫裡：預設助手、插槽定義、官方資源。
      await deps.workspaces.run(workspace.id, async () => {
        // 官方 Cube 先進資源庫：沒有它們，接下來連「要綁哪一顆」都選不出來。
        // 開機時也會跑一次（`seedOfficialCubes()` 冪等），但第一次 setup 之前那段
        // 是跳過的（那時還沒有工作區），所以在這裡補上。
        await seedOfficialCubes(deps.store, deps.config.paths, deps.config.paths.root);
        // 我的貨架的基本貨：四類（cube／slot／skill／assistant）都從同一個來源
        // （repo 的 `cubes/`）種進來，種過就跳過。**必須比下面的安裝更早**：
        // 2.0.0 起自舉只讀貨架，貨架空的就是「沒東西可裝」。
        const shelfSeed = seedShelf(deps, { assetsRoot: deps.config.paths.root });
        for (const failure of shelfSeed.failed) {
          console.warn(`[ai-cubes] shelf seed failed: ${failure.ref} — ${failure.message}`);
        }
        // 插槽定義與官方 Skill／Assistant 一律**從貨架**裝（`installShelfEntries()`），
        // 不再繞經內建市集 —— 那個市集讀的就是這個貨架，多繞一圈還有機會裝 0 個。
        const slots = await ensureOfficialSlots(deps);
        // 官方 Skill／Assistant 先從貨架裝進來，**再**補預設助手：預設聊天助手
        // 就是官方的那一項（`assistant.basic-chat`），先裝它，`seedDefaultAssistant()`
        // 才會是 no-op。反過來的話會在本機建一份同 slug 的副本（`source` 永遠是
        // null）：助手頁永遠標「本機」、貨架上的官方那一項永遠顯示「未安裝」。
        const resources = await bootstrapOfficialResources(deps);
        const seeded = await seedDefaultAssistant(deps.store, user.id);
        if (!(await resolveAssistantForPage(deps.store, "/"))) {
          await setPageAssistant(deps.store, "/", seeded.id);
        }
        // 自舉失敗不吞掉：插槽定義沒裝起來＝沒有綁定頁可開，管理員會一頭霧水。
        // 不讓它把整個 setup 判失敗（貨架上的貨可能只有一件有問題），但一定要講出來。
        bootstrapFailures = [...slots.failed, ...resources.failed];
        for (const failure of bootstrapFailures) {
          console.warn(`[ai-cubes] bootstrap failed: ${failure.ref} — ${failure.message}`);
        }
      });
      // 系統工作區那一列是**快取**的（`systemRow`）：不清掉，同一個 process 的
      // 下一個請求還是「尚未 setup」，會把剛登入的人踢出去。
      deps.workspaces.invalidate();
    } catch (error) {
      // 失敗就退回「沒有平台」的狀態：目錄列刪掉，下一次 POST 重新來。
      await deps.system.run("DELETE FROM workspaces WHERE id = ?", workspace.id);
      await workspaceStore.close().catch(() => undefined);
      return renderError(`初始化失敗：${(error as Error).message}`, 500);
    }

    // 自舉有東西沒裝起來時，訊息要多講一句：貨架上看得到、綁定頁卻選不到，
    // 沒有這句話管理員只會覺得「平台壞了」而不知道去哪裡看原因。
    const warning =
      bootstrapFailures.length > 0
        ? `（有 ${bootstrapFailures.length} 件基本貨沒裝起來：${bootstrapFailures
            .map((failure) => failure.ref)
            .join("、")}，詳見啟動日誌）`
        : "";

    return c.redirect(
      `/overview?ok=${encodeURIComponent(
        `初始化完成！資料庫已建好表，接下來把核心插槽綁一綁就可以開始用。${warning}`,
      )}`,
    );
  });

  return router;
}

/** 站台名稱在 setup 之前是空的；畫首頁時用得到預設值。 */
export async function initialSiteName(deps: Deps): Promise<string> {
  return getSetting<string>(deps.system, PLATFORM_SETTING_KEYS.siteName, "Ai-Cubes");
}
