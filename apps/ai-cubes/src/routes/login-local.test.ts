import { cpSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  createUser,
  createWorkspace,
  deriveSubkey,
  ensureDirs,
  getActiveJwtKey,
  getMasterKey,
  markBootstrapComplete,
  openStore,
  resolvePaths,
} from "@aicubes/kernel";
import type { PlatformStore } from "@aicubes/kernel";
import type { AppConfig, Deps } from "../config";
import { createApp } from "../app";
import { createStoreProxy, openWorkspaceStores } from "../services/workspace-store";
import { bindSystemSlot, testDeps } from "../services/test-support";

/**
 * 平台登入＝系統工作區那個機器人的 auth-cube 會員（平台規劃書 §1.3）。
 *
 * `auth` 插槽還沒就緒時退回**本機管理員憑證**（setup 存進 `users` 的
 * argon2id），不是「所有人都變成管理員」——後者已經移除（原 `VIRTUAL_ADMIN`）。
 * 這裡走真的 HTTP 路徑，驗的是「洞關了、但人進得去」這兩件事同時成立。
 */
describe("平台登入：auth 就緒前用本機管理員憑證", () => {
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
    // 新模型沒有 `bootstrapSystemAdmin()`：setup 就是「系統庫建目錄列、
    // 工作區庫建管理員、標記 bootstrap 完成」這三步（`routes/setup.ts`）。
    await createUser(store, {
      email: "admin@example.com",
      displayName: "管理員",
      passwordHash,
      role: "system_admin",
    });
    await createWorkspace(store, {
      ownerEmail: "admin@example.com",
      displayName: "管理員",
      kind: "platform",
    });
    await markBootstrapComplete(store);
    expect((await app.request("/admin/settings")).status).toBe(401);
    expect((await app.request("/bindings")).status).toBe(401);
  });

  test("auth 未綁定：/login 說明是本機管理員模式", async () => {
    const res = await app.request("/login", { headers: { accept: "text/html" } });
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("尚未綁定");
    expect(html).not.toContain("免費註冊");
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

  test("開發者不能用本機憑證登入（本機只認 system_admin）", async () => {
    const passwordHash = await Bun.password.hash("dev-password-8", {
      algorithm: "argon2id",
      memoryCost: 65536,
      timeCost: 3,
    });
    const dev = await createUser(store, {
      email: "dev@example.com",
      displayName: "開發者",
      passwordHash,
      role: "developer",
    });
    await createWorkspace(store, { ownerEmail: dev.email, displayName: "開發者" });

    const res = await login("dev@example.com", "dev-password-8");
    expect(res.status).toBe(401);
  });

  test("auth 綁了但 cube 不可用：仍可用本機憑證救援（不鎖死）", async () => {
    // installationId 為 null：`loadAuthCube()` 會回 null，等於「綁定列存在但
    // 沒有可用實作」——真實世界是版本檔案被刪或載入失敗。
    await bindSystemSlot(store, { slot: "auth", installationId: null, bindingMode: "none" });
    const res = await login("admin@example.com", PASSWORD);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/overview");
  });
});

/**
 * `POST /setup` 是同一個請求裡建帳號＋簽 cookie（v1.43）。沒有這一步，刪掉
 * `VIRTUAL_ADMIN` 後管理員建完帳號就被鎖在 `/bindings` 外面。
 */
describe("POST /setup 直接簽發 session", () => {
  const PROJECT_ROOT = join(import.meta.dir, "../../../..");
  let root: string;
  let workspaces: Awaited<ReturnType<typeof openWorkspaceStores>>;
  let app: ReturnType<typeof createApp>;

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "aicubes-setup-cookie-"));
    const paths = resolvePaths(root);
    ensureDirs(paths);
    // `/setup` 現在真的去開一個 db-cube，而且要把官方插槽／資源從市集裝進來；
    // 暫存資料根裡沒有這兩份（<2MB），從專案根複製。
    cpSync(join(PROJECT_ROOT, "cubes"), join(paths.root, "cubes"), { recursive: true });
    cpSync(join(PROJECT_ROOT, "data", "marketplace"), join(paths.dataDir, "marketplace"), {
      recursive: true,
    });
    const masterKey = getMasterKey(paths.masterKeyFile);
    // 這個測試必須走**正式的兩個資料庫角色**（系統庫＋工作區庫）：`/setup`
    // 自己就是「開一個新工作區庫」的那支流程，單一測試庫假不出這個狀態。
    workspaces = await openWorkspaceStores(paths, masterKey);
    const deps: Deps = {
      store: createStoreProxy(workspaces),
      system: workspaces.system,
      workspaces,
      config: {
        port: 0,
        hostname: "127.0.0.1",
        publicUrl: "http://localhost:7000",
        internalPort: 0,
        nodeId: "test",
        paths,
        masterKey,
        apiKeyPepper: deriveSubkey(masterKey, "api-key-pepper"),
        masterKeyFile: paths.masterKeyFile,
      } as AppConfig,
    };
    app = createApp(deps);
  });

  afterAll(async () => {
    await workspaces?.close();
    rmSync(root, { recursive: true, force: true });
  });

  test("初始化完成就帶 cookie，不用再登入就能進總覽", async () => {
    // 這條測試要驗的是「setup 會直接發 session」，不是「哪一顆 db-cube 能用」。
    // 跑測試時沒有 MariaDB，所以打開那個**只給開發與測試**的逃生門，讓 setup
    // 也能選內建的 sqlite cube（產品預設看不到它，見 `builtin-db-cubes.ts`）。
    process.env.AICUBES_ALLOW_SQLITE_DB = "1";
    const res = await app.request("/setup", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        siteName: "測試站台",
        displayName: "系統管理員",
        email: "root@example.com",
        password: "setup-password-8",
        dbCube: "official.db.sqlite",
        "config.path": join(root, "data", "workspace.db"),
      }).toString(),
    });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toContain("/overview");

    const cookie = res.headers.get("set-cookie") ?? "";
    expect(cookie).toContain("cf_session=");

    const authed = await app.request("/overview", {
      headers: { cookie: cookie.split(";")[0]! },
    });
    expect(authed.status).toBe(200);

    // 內部執行信封的簽章金鑰只存在系統庫（`jwt_keys`），而開機那次建立金鑰的
    // 程式在「還沒 setup」時整段跳過。setup 不自己補一次，第一次對話就會
    // 500 `JWT key not initialized` —— 而且撐得到重啟才修好，中間每一步都失敗。
    expect(await getActiveJwtKey(workspaces.system)).not.toBeNull();
    expect(existsSync(join(root, "data", "jwt-public.pem"))).toBe(true);
  });
});
