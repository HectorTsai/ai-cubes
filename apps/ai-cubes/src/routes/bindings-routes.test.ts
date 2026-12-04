import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  createSession,
  createUser,
  deriveSubkey,
  ensureDirs,
  getMasterKey,
  markSetupCompleted,
  openStore,
  resolvePaths,
} from "@aicubes/kernel";
import type { PlatformStore } from "@aicubes/kernel";
import type { AppConfig, Deps } from "../config";
import { createApp } from "../app";
import { testDeps } from "../services/test-support";

/**
 * `/overview` 是**唯一入口**：單節點之後沒有「系統管理員／開發者」兩種人，
 * 所以也沒有「依角色分流」這件事。
 *
 * 這一組守的是路由本身，因為那些「改壞了不會報錯、只是安靜地 404／302 到錯的地方」：
 *
 * - 舊路徑（`/bindings`、`/admin/bindings`、`/app`、`/app/bindings`）一律 302 到總覽；
 * - 單一插槽的設定頁 `/bindings/<slot>` 沒有搬：那一頁只在插槽定義安裝之後存在，
 *   沒安裝就明確說「先安裝插槽定義」，不是默默 404 一頁空白；
 * - 沒登入一律 401，不是先 302 再 401 的假頁面。
 *
 * 這裡走真的 HTTP 路徑（`createApp` + session cookie），不直接呼叫 handler。
 */
describe("GET /overview：單一入口", () => {
  let root: string;
  let store: PlatformStore;
  let deps: Deps;
  let app: ReturnType<typeof createApp>;
  let ownerCookie: string;

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "aicubes-overview-"));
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

    const owner = await createUser(store, {
      email: "owner@example.com",
      displayName: "擁有者",
      passwordHash: "x",
      role: "owner",
    });
    ownerCookie = `cf_session=${(await createSession(store, { userId: owner.id }, {})).token}`;
    // `/overview` 跟其他頁一樣：還沒 setup 就先去 `/setup`。
    await markSetupCompleted(store);
  });

  afterAll(async () => {
    await store?.close();
    rmSync(root, { recursive: true, force: true });
  });

  const get = (path: string, cookie?: string) =>
    app.request(path, { headers: cookie ? { cookie } : {} });

  test("擁有者：看到總覽（機器人＋系統庫位置）", async () => {
    const res = await get("/overview", ownerCookie);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("總覽");
    expect(html).toContain("機器人");
    // 系統庫的位置看得到：單節點就只有這一個庫。
    expect(html).toContain("系統庫");
  });

  test("沒登入：401（身分只來自 session，沒有虛擬管理員）", async () => {
    const res = await get("/overview");
    expect(res.status).toBe(401);
    // 舊路徑也是 401，不是先 302 再 401。
    expect((await get("/bindings")).status).toBe(401);
  });

  test("舊的綁定頁 302 到總覽（查詢字串一起帶過去）", async () => {
    const res = await get("/bindings?ok=hello", ownerCookie);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/overview?ok=hello");
  });

  test("單插槽設定頁沒有搬，而且插槽定義沒安裝就明講「先安裝」", async () => {
    const res = await get("/bindings/ai", ownerCookie);
    // 不是 302 回總覽：`/bindings/<slot>` 還在，只是這個庫還沒有插槽定義。
    expect(res.status).toBe(404);
    const body = await res.text();
    expect(body).toContain("尚未安裝");
  });

  test("舊路徑全部 302 到總覽", async () => {
    const oldAdmin = await get("/admin/bindings", ownerCookie);
    expect(oldAdmin.status).toBe(302);
    expect(oldAdmin.headers.get("location")).toBe("/bindings");
    expect((await get("/bindings", ownerCookie)).headers.get("location")).toBe("/overview");

    const oldSlot = await get("/admin/bindings/ai", ownerCookie);
    expect(oldSlot.status).toBe(302);
    expect(oldSlot.headers.get("location")).toBe("/bindings/ai");

    const oldDev = await get("/app/bindings", ownerCookie);
    expect(oldDev.status).toBe(302);
    expect(oldDev.headers.get("location")).toBe("/overview");

    const oldDevOverview = await get("/app", ownerCookie);
    expect(oldDevOverview.status).toBe(302);
    expect(oldDevOverview.headers.get("location")).toBe("/overview");

    // 頁面對應已經併進 `/assistants` 同一頁；這條舊書籤曾經被 `/admin/assistants/:id`
    // 當成 id = "pages"，導去一個沒有 GET 的頁面（404）。
    const oldPages = await get("/admin/assistants/pages", ownerCookie);
    expect(oldPages.status).toBe(302);
    expect(oldPages.headers.get("location")).toBe("/assistants");
  });

  /**
   * 模型測試的路由（`/bindings/:slot/ai-test`、`/decision-test`）回 JSON，不是重畫
   * 整頁：畫面要邊跑邊更新，收到 HTML 只會讓前端拿到一句「平台回了非 JSON 的回應」。
   *
   * 沒綁定就要在**連出去之前**停下來 —— 不然「插槽是空的」會被講成「端點連不上」。
   */
  test("模型測試沒綁定：400 加一句白話，不是 500 也不是 302", async () => {
    const ai = await app.request("/bindings/ai/ai-test", {
      method: "POST",
      headers: { cookie: ownerCookie, "content-type": "application/x-www-form-urlencoded" },
      body: "step=warmup",
    });
    expect(ai.status).toBe(400);
    const aiBody = (await ai.json()) as { ok: boolean; message: string };
    expect(aiBody.ok).toBe(false);
    expect(aiBody.message).toContain("還沒綁定");

    const decision = await app.request("/bindings/systemone/decision-test", {
      method: "POST",
      headers: { cookie: ownerCookie, "content-type": "application/x-www-form-urlencoded" },
      body: "step=warmup",
    });
    expect(decision.status).toBe(400);
    expect(((await decision.json()) as { message: string }).message).toContain("還沒綁定");
  });

  test("模型測試沒登入：401（不能靠這條路探測插槽狀態）", async () => {
    const res = await app.request("/bindings/ai/ai-test", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "step=warmup",
    });
    expect(res.status).toBe(401);
  });
});
