import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  createSession,
  createUser,
  createWorkspace,
  deriveSubkey,
  ensureDirs,
  getMasterKey,
  markBootstrapComplete,
  openStore,
  resolvePaths,
} from "@aicubes/kernel";
import type { PlatformStore } from "@aicubes/kernel";
import type { AppConfig, Deps } from "../config";
import { createApp } from "../app";
import { testDeps } from "../services/test-support";

/**
 * `/overview` 是**同一個入口、兩種人**（`docs/規格草案-工作區資料庫.md` §6）：
 *
 * - 系統管理員 → 系統工作區（＝平台預設機器人）的數字與七個核心插槽
 * - 開發者 → 自己工作區的數字與插槽（含每張卡片的設定表單）
 * - 舊路徑（`/bindings`、`/admin/bindings`、`/app/bindings`、`/app`）一律 302 到總覽；
 *   單一插槽的設定頁 `/bindings/<slot>` 沒有搬。
 *
 * 這裡走真的 HTTP 路徑（`createApp` + session cookie），不直接呼叫 handler ——
 * 分流的順序、註冊的先後、302 的目標都是這次改動的重點，只有打真的路由才驗得到。
 */
describe("GET /overview 依角色分流", () => {
  let root: string;
  let store: PlatformStore;
  let deps: Deps;
  let app: ReturnType<typeof createApp>;
  let adminCookie: string;
  let devCookie: string;

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "aicubes-bindings-"));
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

    const admin = await createUser(store, {
      email: "admin@example.com",
      displayName: "管理員",
      passwordHash: "x",
      role: "system_admin",
    });
    const adminWorkspace = await createWorkspace(store, {
      ownerEmail: admin.email,
      displayName: "管理員",
    });

    const dev = await createUser(store, {
      email: "dev@example.com",
      displayName: "開發者",
      passwordHash: "x",
      role: "developer",
    });
    const devWorkspace = await createWorkspace(store, {
      ownerEmail: dev.email,
      displayName: "開發者",
    });

    adminCookie = `cf_session=${
      (await createSession(store, { userId: admin.id, workspaceId: adminWorkspace.id }, {})).token
    }`;
    devCookie = `cf_session=${
      (await createSession(store, { userId: dev.id, workspaceId: devWorkspace.id }, {})).token
    }`;
    // `/overview` 跟其他頁一樣：還沒 setup 就先去 `/setup`。
    await markBootstrapComplete(store);
  });

  afterAll(async () => {
    await store?.close();
    rmSync(root, { recursive: true, force: true });
  });

  const get = (path: string, cookie?: string) =>
    app.request(path, { headers: cookie ? { cookie } : {} });

  test("系統管理員：看到的是總覽（系統工作區＝平台預設機器人）", async () => {
    const res = await get("/overview", adminCookie);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("總覽");
    expect(html).toContain("機器人");
    // 系統管理員看得到系統庫的位置；開發者那一頁不該出現。
    expect(html).toContain("系統庫");
  });

  test("開發者：看到的是自己工作區的總覽（含插槽表單）", async () => {
    const res = await get("/overview", devCookie);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("總覽");
    expect(html).toContain("工作區");
    expect(html).toContain("儲存綁定");
    expect(html).not.toContain("系統庫");
  });

  test("沒登入：401（身分只來自 session，沒有虛擬管理員）", async () => {
    const res = await get("/overview");
    expect(res.status).toBe(401);
    // 舊路徑也是 401，不是先 302 再 401。
    expect((await get("/bindings")).status).toBe(401);
  });

  test("舊的綁定頁 302 到總覽（查詢字串一起帶過去）", async () => {
    const res = await get("/bindings?ok=hello", adminCookie);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/overview?ok=hello");
  });

  test("開發者進單插槽設定頁：302 回自己的總覽", async () => {
    const res = await get("/bindings/ai", devCookie);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/overview");
  });

  test("舊路徑全部 302 到總覽", async () => {
    const oldAdmin = await get("/admin/bindings", adminCookie);
    expect(oldAdmin.status).toBe(302);
    expect(oldAdmin.headers.get("location")).toBe("/bindings");
    expect((await get("/bindings", adminCookie)).headers.get("location")).toBe("/overview");

    const oldSlot = await get("/admin/bindings/ai", adminCookie);
    expect(oldSlot.status).toBe(302);
    expect(oldSlot.headers.get("location")).toBe("/bindings/ai");

    const oldDev = await get("/app/bindings", devCookie);
    expect(oldDev.status).toBe(302);
    expect(oldDev.headers.get("location")).toBe("/overview");

    const oldDevOverview = await get("/app", devCookie);
    expect(oldDevOverview.status).toBe(302);
    expect(oldDevOverview.headers.get("location")).toBe("/overview");

    // 頁面對應已經併進 `/assistants` 同一頁；這條舊書籤曾經被 `/admin/assistants/:id`
    // 當成 id = "pages"，導去一個沒有 GET 的頁面（404）。
    const oldPages = await get("/admin/assistants/pages", adminCookie);
    expect(oldPages.status).toBe(302);
    expect(oldPages.headers.get("location")).toBe("/assistants");
  });
});
