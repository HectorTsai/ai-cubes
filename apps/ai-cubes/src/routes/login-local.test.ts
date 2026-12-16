import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  createUser,
  deriveSubkey,
  ensureDirs,
  getActiveJwtKey,
  getMasterKey,
  getRobotApiKey,
  markSetupCompleted,
  openStore,
  resolvePaths,
} from "@aicubes/kernel";
import type { PlatformStore } from "@aicubes/kernel";
import type { AppConfig, Deps } from "../config";
import { createApp } from "../app";
import { bindSlot, testDeps } from "../services/test-support";

/** 專案根目錄：`/setup/init` 要從這裡種貨架（`cubes/` 是程式資產，不是資料）。 */
const PROJECT_ROOT = join(import.meta.dir, "../../../..");

/**
 * 平台登入＝擁有者的本機憑證。
 *
 * `auth` 插槽還沒就緒時退回**本機管理員憑證**（setup 存進 `users` 的 argon2id），
 * 不是「所有人都變成管理員」——後者已經移除（原 `VIRTUAL_ADMIN`）。公開註冊也
 * 一起拿掉了（沒有 `/register`）：一台機器人只有一個擁有者，帳號只能由 setup 建立。
 *
 * 這裡走真的 HTTP 路徑，驗的是「洞關了、但人進得去」這兩件事同時成立。
 */
describe("平台登入：auth 就緒前用本機擁有者憑證", () => {
  const PASSWORD = "correct-horse-8";
  let root: string;
  let store: PlatformStore;
  let deps: Deps;
  let app: ReturnType<typeof createApp>;

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "aicubes-login-local-"));
    const paths = resolvePaths(root);
    ensureDirs(paths);
    const masterKey = getMasterKey(paths.masterKeyFile);
    store = await openStore(paths.systemDb);
    deps = testDeps(store, {
      port: 0,
      hostname: "127.0.0.1",
      publicUrl: "http://localhost:7000",
      internalPort: 0,
      nodeId: "test",
      paths,
      assetsRoot: PROJECT_ROOT,
      masterKey,
      apiKeyPepper: deriveSubkey(masterKey, "api-key-pepper"),
      masterKeyFile: paths.masterKeyFile,
    } as AppConfig);
    app = createApp(deps);
  });

  afterAll(async () => {
    await store?.close();
    rmSync(root, { recursive: true, force: true });
  });

  const login = (email: string, password: string) =>
    app.request("/login", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ email, password }).toString(),
    });

  test("還沒 setup：/login 與 /overview 都導去 /setup", async () => {
    expect((await app.request("/login")).status).toBe(302);
    expect((await app.request("/login")).headers.get("location")).toBe("/setup");
    expect((await app.request("/overview")).headers.get("location")).toBe("/setup");
  });

  test("還沒 setup：未登入也進不了其餘 /admin/*（以前是全開）", async () => {
    const res = await app.request("/admin/settings");
    expect(res.status).toBe(401);
  });

  test("setup 完成後：未登入的 /admin/* 是 401，不是管理員", async () => {
    const passwordHash = await Bun.password.hash(PASSWORD, {
      algorithm: "argon2id",
      memoryCost: 65536,
      timeCost: 3,
    });
    // 單節點沒有 `createWorkspace`：setup＝建擁有者那一列 ＋ 標記完成
    //（`routes/setup.ts`）。
    await createUser(store, {
      email: "admin@example.com",
      displayName: "管理員",
      passwordHash,
      role: "owner",
    });
    await markSetupCompleted(store);
    expect((await app.request("/admin/settings")).status).toBe(401);
    expect((await app.request("/bindings")).status).toBe(401);
  });

  test("auth 未綁定：/login 說明是本機管理員模式，而且沒有公開註冊", async () => {
    const res = await app.request("/login", { headers: { accept: "text/html" } });
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("沒有公開註冊");
    expect(html).not.toContain("免費註冊");
    // 公開註冊整條路都沒有了（`/register` 不再是路由）。
    expect((await app.request("/register", { headers: { accept: "text/html" } })).status).toBe(404);
  });

  test("auth 未綁定：錯的密碼不給進，對的密碼發憑證", async () => {
    const bad = await login("admin@example.com", "wrong-password");
    expect(bad.status).toBe(401);

    const ok = await login("admin@example.com", PASSWORD);
    expect(ok.status).toBe(302);
    expect(ok.headers.get("location")).toBe("/overview");
    const cookie = ok.headers.get("set-cookie") ?? "";
    expect(cookie).toContain("cf_session=");

    const authed = await app.request("/overview", { headers: { cookie: cookie.split(";")[0]! } });
    expect(authed.status).toBe(200);
  });

  test("auth 綁了但 cube 不可用：仍可用本機憑證救援（不鎖死）", async () => {
    // installationId 為 null：`loadAuthCube()` 會回 null，等於「綁定列存在但
    // 沒有可用實作」——真實世界是版本檔案被刪或載入失敗。
    await bindSlot(store, { slot: "auth", installationId: null, bindingMode: "none" });
    const res = await login("admin@example.com", PASSWORD);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/overview");
  });
});

/**
 * setup 精靈：0 初始化 → 1 端點名稱 →
 * 2 擁有者 → 3 上線（可略過）→ 4 完成。
 *
 * 最後一步是同一個請求裡標記完成＋簽 cookie，否則建完帳號就被鎖在 `/overview`
 * 外面。第 0 步要真的種貨架、裝插槽定義、建簽章金鑰 —— 那些是「開機那次跳過、
 * 只有 setup 能補」的東西，少了它第一次對話就會 500 `JWT key not initialized`。
 */
describe("setup 精靈：完成時直接簽發 session", () => {
  let root: string;
  let store: PlatformStore;
  let app: ReturnType<typeof createApp>;

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "aicubes-setup-cookie-"));
    const paths = resolvePaths(root);
    ensureDirs(paths);
    const masterKey = getMasterKey(paths.masterKeyFile);
    store = await openStore(paths.systemDb);
    const deps = testDeps(store, {
      port: 0,
      hostname: "127.0.0.1",
      publicUrl: "http://localhost:7000",
      internalPort: 0,
      nodeId: "test",
      paths,
      // `/setup/init` 從**程式資產根**種貨架；資料目錄只放執行期資料。
      assetsRoot: PROJECT_ROOT,
      masterKey,
      apiKeyPepper: deriveSubkey(masterKey, "api-key-pepper"),
      masterKeyFile: paths.masterKeyFile,
    } as AppConfig);
    app = createApp(deps);
  });

  afterAll(async () => {
    await store?.close();
    rmSync(root, { recursive: true, force: true });
  });

  const post = (path: string, body: Record<string, string>) =>
    app.request(path, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(body).toString(),
    });

  test("走完 0 → 4：完成就帶 cookie，不用再登入就能進總覽", async () => {
    const init = await post("/setup/init", {});
    expect(init.status).toBe(302);
    expect(init.headers.get("location")).toBe("/setup?step=1");

    const step1 = await post("/setup/step/1", { siteName: "測試站台" });
    expect(step1.headers.get("location")).toBe("/setup?step=2");

    // 兩次密碼不一致：回第 2 步顯示原因，而且不能先寫入擁有者 —— 之後若按
    // 「完成」自動登入，下一次登入就會用打錯的那組密碼，這正是要防的事。
    const mismatch = await post("/setup/step/2", {
      displayName: "系統管理員",
      email: "root@example.com",
      password: "setup-password-8",
      passwordConfirm: "setup-password-9",
    });
    expect(mismatch.status).toBe(400);
    expect(await mismatch.text()).toContain("兩次輸入的密碼不相同");
    expect(await store.get("SELECT id FROM users WHERE role = 'owner'")).toBeNull();

    const step2 = await post("/setup/step/2", {
      displayName: "系統管理員",
      email: "root@example.com",
      password: "setup-password-8",
      passwordConfirm: "setup-password-8",
    });
    expect(step2.headers.get("location")).toBe("/setup?step=3");

    // 第 3 步略過：內網機器連不到上線，也照樣要能綁完六顆。
    const step3 = await post("/setup/step/3", { skip: "1" });
    expect(step3.headers.get("location")).toBe("/setup?step=4");

    // v8.62：Setup **不再產生 API Key**（金鑰是識別碼，真正憑證是 App 的裝置
    // 私鑰）。完成只負責標記與自動登入，然後導去總覽；金鑰要擁有者自己到
    // `/admin/keys` 按「產生」再配對。
    const done = await post("/setup/complete", {});
    expect(done.status).toBe(302);
    expect(done.headers.get("location")).toBe("/overview");
    expect(await getRobotApiKey(store)).toBeNull();

    const cookie = done.headers.get("set-cookie") ?? "";
    expect(cookie).toContain("cf_session=");

    const authed = await app.request("/overview", {
      headers: { cookie: cookie.split(";")[0]! },
    });
    expect(authed.status).toBe(200);

    // 內部執行信封的簽章金鑰只存在系統庫（`jwt_keys`），而開機那次建立金鑰的
    // 程式在「還沒 setup」時整段跳過。setup 沒補就會在第一次對話 500。
    expect(await getActiveJwtKey(store)).not.toBeNull();
    expect(existsSync(join(root, "data", "jwt-public.pem"))).toBe(true);
  });

  test("完成之後 /setup 直接導去 /login（不能重跑把擁有者蓋掉）", async () => {
    const res = await app.request("/setup");
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/login");
  });

  /**
   * 改版前的整頁表單送 `POST /setup`；拆成五步之後那條路由不存在了，舊分頁
   * 按下去會撞 404（實際發生過一次）。留一個導回入口，至少回到 `/setup` 重來。
   */
  test("舊版分頁送 POST /setup 不是 404", async () => {
    const res = await post("/setup", { siteName: "舊分頁" });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/setup");
  });

  test("直接打 /setup/step/N（重整或書籤）導回同一步，不是 404", async () => {
    const res = await app.request("/setup/step/2");
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/setup?step=2");
  });
});
