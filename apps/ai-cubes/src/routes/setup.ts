import { Hono } from "hono";
import {
  createInstallation,
  createSession,
  createUser,
  ensureJwtKey,
  findUserByEmail,
  getSetting,
  isSetupCompleted,
  listCubeVersions,
  markSetupCompleted,
  setBinding,
  setSetting,
  verifyAgainstScope,
} from "@aicubes/kernel";
import type { InstallationView } from "@aicubes/kernel";
import { PLATFORM_SETTING_KEYS, registerSchema } from "@aicubes/shared";
import type { Deps } from "../config";
import type { AppEnv } from "../middleware/session";
import { setSessionCookie } from "../middleware/session";
import { bootstrapOfficialResources, ensureOfficialSlots } from "../services/bootstrap";
import { seedShelf } from "../services/shelf";
import { loadPlatformSettings } from "../services/platform-settings";
import { applyForUpline } from "../services/upline-application";
import { loadUplineState } from "../services/upline";
import { setupPage } from "../views/setup";
import type { SetupViewState } from "../views/setup";
import { t } from "../i18n";

/** 憑證格式與 official auth-local cube 一致（argon2id），之後可直接登入。 */
async function hashPassword(password: string): Promise<string> {
  return Bun.password.hash(password, { algorithm: "argon2id", memoryCost: 65536, timeCost: 3 });
}

const DEFAULT_UPLINE_URL = "https://www.aicubes.net";

/** 官方上線 Cube 的 id（`marketplace.application` 就是它宣告的）。 */
const OFFICIAL_UPLINE_CUBE = "official.upline.http";

/**
 * setup 精靈：**0 → 1 → 2 → 3 → 4**。
 *
 * 只種不綁：六顆核心一律留給擁有者自己在 `/overview` 綁。唯一例外是 `upline`
 * —— 第 3 步的「申請」本身就是那個動作（§6.3）。
 *
 * 沒有 migration、沒有中間狀態：資料表全部 `IF NOT EXISTS`，每一步失敗就停在
 * 那一頁顯示原因，可以改完再送。
 */
export function setupRoutes(deps: Deps) {
  const router = new Hono<AppEnv>();

  /** 目前的進度：由「站台名稱有沒有設」「擁有者有沒有列」推回來。 */
  async function currentState(step: number): Promise<SetupViewState> {
    const siteName = await getSetting<string>(deps.store, PLATFORM_SETTING_KEYS.siteName, "");
    const owner = await deps.store.get<{ email: string }>(
      "SELECT email FROM users WHERE role = 'owner' ORDER BY created_at LIMIT 1",
    );
    return {
      step: Math.max(0, Math.min(4, step)),
      siteName: siteName || "Ai-Cubes",
      ownerEmail: owner?.email ?? "",
      baseUrl: DEFAULT_UPLINE_URL,
    };
  }

  router.get("/setup", async (c) => {
    if (await isSetupCompleted(deps.store)) return c.redirect("/login");
    const raw = Number(c.req.query("step") ?? "0");
    const step = Number.isFinite(raw) ? raw : 0;
    return c.html(setupPage(await currentState(step)));
  });

  /**
   * 舊版分頁的落點。
   *
   * 五步拆開之前，整頁只有一張表單、送去 `/setup`。改版後那條路由變成
   * `/setup/step/1..3`／`/setup/init`／`/setup/complete`，舊分頁按下「下一步」
   * 就是 POST 一個不存在的路徑 —— 瀏覽器只會說「找不到這個頁面」，看不出是
   * 版本落差（實際發生過一次）。這裡導回 `/setup` 讓人重來一次：**不接手舊
   * 欄位**（端點名稱／擁有者／上線現在分屬三步，語意不同），也不寫任何東西。
   */
  router.post("/setup", (c) => c.redirect("/setup"));

  /**
   * 步數真正的入口是 `/setup?step=N`；直接打 `/setup/step/N`（重整、書籤、
   * 上一頁之後的網址）給 404 沒有意義，導回同一步。
   */
  router.get("/setup/step/:step", (c) => {
    const raw = Number(c.req.param("step"));
    const step = Number.isFinite(raw) ? Math.max(0, Math.min(4, Math.trunc(raw))) : 0;
    return c.redirect(`/setup?step=${step}`);
  });

  /**
   * 第 0 步：初始化（冪等）。
   *
   * 建庫本身是 `openSystemStore()` 做的（開機就跑過 `ensureSystemSchema()`）；
   * 這裡補「開機跑的順序」在第一次 setup 之前做不了的那些：貨架、插槽定義、
   * 官方 Skill／Assistant、內部信封的簽章金鑰。
   */
  router.post("/setup/init", async (c) => {
    if (await isSetupCompleted(deps.store)) return c.redirect("/login");
    try {
      await ensureJwtKey(deps.store, deps.config.masterKey, deps.config.paths.jwtPublicPem);
      const shelf = seedShelf(deps, { assetsRoot: deps.config.assetsRoot });
      for (const failure of shelf.failed) {
        console.warn(`[ai-cubes] shelf seed failed: ${failure.ref} — ${failure.message}`);
      }
      const slots = await ensureOfficialSlots(deps);
      const resources = await bootstrapOfficialResources(deps);
      for (const failure of [...slots.failed, ...resources.failed]) {
        console.warn(`[ai-cubes] bootstrap failed: ${failure.ref} — ${failure.message}`);
      }
      await loadPlatformSettings(deps.store);
      return c.redirect("/setup?step=1");
    } catch (error) {
      return c.html(setupPage(await currentState(0), `${t("初始化失敗：")}${(error as Error).message}`), 500);
    }
  });

  router.post("/setup/step/1", async (c) => {
    if (await isSetupCompleted(deps.store)) return c.redirect("/login");
    const body = await c.req.parseBody();
    const siteName = String(body.siteName ?? "").trim();
    if (!siteName) {
      return c.html(setupPage(await currentState(1), t("請填端點名稱")), 400);
    }
    await setSetting(deps.store, PLATFORM_SETTING_KEYS.siteName, siteName);
    await loadPlatformSettings(deps.store);
    return c.redirect("/setup?step=2");
  });

  router.post("/setup/step/2", async (c) => {
    if (await isSetupCompleted(deps.store)) return c.redirect("/login");
    const body = await c.req.parseBody();
    const parsed = registerSchema.safeParse({
      displayName: String(body.displayName ?? ""),
      email: String(body.email ?? ""),
      password: String(body.password ?? ""),
    });
    if (!parsed.success) {
      return c.html(setupPage(await currentState(2), parsed.error.issues[0]?.message ?? t("輸入資料不正確")), 400);
    }
    if (parsed.data.password !== String(body.passwordConfirm ?? "")) {
      return c.html(setupPage(await currentState(2), t("兩次輸入的密碼不相同")), 400);
    }
    const passwordHash = await hashPassword(parsed.data.password);
    const existing = await findUserByEmail(deps.store, parsed.data.email);
    if (existing) {
      // 重跑＝更新（規格 §6.1 第 2 步）。
      await deps.store.run(
        "UPDATE users SET display_name = ?, password_hash = ? WHERE id = ?",
        parsed.data.displayName.trim(),
        passwordHash,
        existing.id,
      );
    } else {
      const other = await deps.store.get<{ id: string }>("SELECT id FROM users WHERE role = 'owner' LIMIT 1");
      if (other) {
        // 單節點只有一個擁有者：第二次填不同的 email 就是更新那一列，不是新增。
        await deps.store.run(
          "UPDATE users SET email = ?, display_name = ?, password_hash = ? WHERE id = ?",
          parsed.data.email.trim().toLowerCase(),
          parsed.data.displayName.trim(),
          passwordHash,
          other.id,
        );
      } else {
        await createUser(deps.store, {
          email: parsed.data.email,
          displayName: parsed.data.displayName,
          passwordHash,
          role: "owner",
        });
      }
    }
    return c.redirect("/setup?step=3");
  });

  /**
   * 第 3 步：申請上線（可略過）。
   *
   * 做的順序＝把「綁上線插槽」與「申請」一起完成：先裝／綁 `official.upline.http`
   * （設定只有一個 `baseUrl`），再交給 `applyForUpline()` 送申請。失敗不擋流程
   * —— 一台內網機器可能永遠連不到上線，它照樣要能自己綁完六顆。
   */
  router.post("/setup/step/3", async (c) => {
    if (await isSetupCompleted(deps.store)) return c.redirect("/login");
    const body = await c.req.parseBody();
    if (String(body.skip ?? "") === "1") return c.redirect("/setup?step=4");

    const baseUrl = String(body.baseUrl ?? "").trim().replace(/\/+$/, "");
    if (!baseUrl) return c.redirect("/setup?step=4");
    try {
      const version = await findUplineCubeVersion(deps);
      if (!version) throw new Error(t("資源庫裡沒有官方上線 Cube（請確認貨架已種好）"));
      let installationId = (
        await deps.store.get<{ id: string }>(
          "SELECT id FROM cube_installations WHERE cube_version_id = ? ORDER BY created_at DESC LIMIT 1",
          version.id,
        )
      )?.id;
      if (!installationId) {
        const installation = await createInstallation(deps.store, {
          versionId: version.id,
          config: { baseUrl },
        });
        installationId = installation.id;
      } else {
        await deps.store.run(
          "UPDATE cube_installations SET config_json = ? WHERE id = ?",
          JSON.stringify({ baseUrl }),
          installationId,
        );
      }
      const candidate: InstallationView = {
        id: installationId,
        cubeVersionId: version.id,
        config: { baseUrl },
        status: "unverified",
        isolationLevel: "worker",
        version,
      };
      const check = await verifyAgainstScope(deps.store, candidate);
      if (!check.ok) throw new Error(check.reasons.join(t("；")));
      await setBinding(deps.store, { slot: "upline", installationId });
      await applyForUpline(deps, { label: await getSetting<string>(deps.store, PLATFORM_SETTING_KEYS.siteName, "Ai-Cubes") });
      await loadUplineState(deps);
      return c.redirect("/setup?step=4");
    } catch (error) {
      const state = await currentState(3);
      state.baseUrl = baseUrl;
      return c.html(
        setupPage(state, `${t("申請上線沒有成功（可以先略過）：")}${(error as Error).message}`),
        400,
      );
    }
  });

  /** 第 4 步：完成 → 標記 ＋ 自動登入 → `/overview`。 */
  router.post("/setup/complete", async (c) => {
    if (await isSetupCompleted(deps.store)) return c.redirect("/login");
    const owner = await deps.store.get<{ id: string; email: string }>(
      "SELECT id, email FROM users WHERE role = 'owner' ORDER BY created_at LIMIT 1",
    );
    if (!owner) {
      return c.html(setupPage(await currentState(4), t("還沒有建立擁有者，請回到第 2 步")), 400);
    }
    await ensureJwtKey(deps.store, deps.config.masterKey, deps.config.paths.jwtPublicPem);
    await loadPlatformSettings(deps.store);
    // v8.62：**Setup 不再產生 API Key**。金鑰是「這台機器人的識別碼」，而真正
    // 的憑證是 App 自己的裝置私鑰 —— 只有一個擁有者、一個 App 的機器人，沒有
    // 理由在還沒有人要連進來之前先發一把可能被貼進 repo 的字串。
    // 擁有者到「平台管理 → API Key」自己按「產生」再配對（那是刻意的動作）。
    await markSetupCompleted(deps.store);
    const session = await createSession(
      deps.store,
      { userId: owner.id },
      {
        ip: c.req.header("x-forwarded-for") ?? null,
        userAgent: c.req.header("user-agent") ?? null,
      },
    );
    setSessionCookie(c, session.token, session.expiresAt, deps.config.publicUrl);
    return c.redirect("/overview");
  });

  return router;
}

/** 找官方的上線 Cube 版本（已發佈）。 */
async function findUplineCubeVersion(deps: Deps) {
  const versions = await listCubeVersions(deps.store, { status: "published" });
  return versions.find((version) => version.cubeId === OFFICIAL_UPLINE_CUBE) ?? null;
}

/** 站台名稱在 setup 之前是空的；畫首頁時用得到預設值。 */
export async function initialSiteName(deps: Deps): Promise<string> {
  return getSetting<string>(deps.store, PLATFORM_SETTING_KEYS.siteName, "Ai-Cubes");
}
