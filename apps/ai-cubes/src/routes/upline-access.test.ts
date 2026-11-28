/**
 * 上線插槽「給不給下線用」——**路由與對外廣告**。
 *
 * 為什麼要走到真的 HTTP：這個開關的價值全在「對外說的等於真的給的」。
 * `settings` 寫進去了但 `upline.provides` 照樣廣告，等於下線會看到一個
 * 「眼睛綠、實際借不到」的插槽 —— 那種錯只有整條路徑一起驗才抓得到。
 *
 * 三件事一起看：
 *
 * 1. 設定頁籤畫得出那張卡（不然管理員根本找不到開關）。
 * 2. `POST /bindings/<slot>/upline-access` 改得動，而且寫一筆稽核。
 * 3. `/.well-known/aicubes` 的 `upline.provides` 立刻跟著變（不經快取）。
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  configureAuditSink,
  createSession,
  createUser,
  deriveSubkey,
  ensureDirs,
  getCubeVersionByRef,
  getMasterKey,
  markSetupCompleted,
  openStore,
  resolvePaths,
} from "@aicubes/kernel";
import type { AuditSink, PlatformStore } from "@aicubes/kernel";
import { installCubeFromZip, packCubeDir } from "@aicubes/cube-loader";
import type { AppConfig, Deps } from "../config";
import { createApp } from "../app";
import { installShelfEntries } from "../services/shelf-import";
import { seedShelf } from "../services/shelf";
import { uplineAccessFor } from "../services/upline-access";
import { bindSlot, testDeps, testInstallation } from "../services/test-support";

const PROJECT_ROOT = join(import.meta.dir, "../../../..");
const CUBES = join(PROJECT_ROOT, "cubes", "official");

/** 假稽核 sink：只要記得住了哪幾筆。 */
function memorySink(): AuditSink & { rows: { action: string; detail: Record<string, unknown> }[] } {
  const rows: { action: string; detail: Record<string, unknown> }[] = [];
  return {
    rows,
    driver: "jsonl",
    describe: async () => ({ driver: "jsonl", writable: true }),
    async append(entry) {
      rows.push({ action: entry.action, detail: (entry.detail ?? {}) as Record<string, unknown> });
      return { id: entry.id, hash: "h" };
    },
    query: async () => ({ rows: [], total: 0 }),
    actions: async () => [],
    purge: async () => ({ deleted: 0, cutoff: null, days: null }),
    close: async () => {},
  };
}

describe("上線插槽「給下線用」", () => {
  let root: string;
  let store: PlatformStore;
  let deps: Deps;
  let app: ReturnType<typeof createApp>;
  let ownerCookie = "";
  let sink: ReturnType<typeof memorySink>;

  const provides = async (): Promise<string[]> => {
    const res = await app.request("/.well-known/aicubes");
    const body = (await res.json()) as { upline: { provides: string[] } };
    return body.upline.provides;
  };

  const post = (path: string, body: string, cookie = ownerCookie) =>
    app.request(path, {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body,
    });

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "aicubes-upline-access-route-"));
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
    await markSetupCompleted(store);

    // 貨架 ＋ 插槽定義（插槽頁只在定義安裝之後存在）。
    seedShelf(deps, { assetsRoot: PROJECT_ROOT });
    await installShelfEntries(deps, { kinds: ["slot"] });

    // 綁一顆真的 AI：有綁才有東西可以「給」。
    const manifest = JSON.parse(readFileSync(join(CUBES, "ai-openai-compatible", "cube.json"), "utf8")) as {
      id: string;
      version: string;
    };
    const version =
      (await getCubeVersionByRef(store, manifest.id, manifest.version)) ??
      (await installCubeFromZip(store, paths, packCubeDir(join(CUBES, "ai-openai-compatible")), {
        status: "published",
      }));
    const installation = await testInstallation(store, version.id, {
      baseUrl: "http://127.0.0.1:9",
      model: "test-model",
    });
    await bindSlot(store, { slot: "ai", installationId: installation.id });

    sink = memorySink();
    configureAuditSink(sink);
  });

  afterAll(async () => {
    configureAuditSink(null);
    await store?.close();
    rmSync(root, { recursive: true, force: true });
  });

  test("設定頁籤畫得出「給下線用」，預設是「給」", async () => {
    const res = await app.request("/bindings/ai?tab=config", { headers: { cookie: ownerCookie } });
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("給下線用");
    // 表單打到正確的路由，而且預設值已勾選（不然畫面會是「兩個都沒選」）。
    expect(html).toContain('action="/bindings/ai/upline-access"');
    expect(html).toMatch(/name="mode" value="fallback"\s+checked/);
    // 兩種態度都要畫出來，管理員才知道有得選。
    expect(html).toContain('value="off"');
  });

  test("預設就廣告：綁了 ai，自我介紹的 provides 裡有它", async () => {
    expect(await provides()).toContain("ai");
  });

  test("切成「不給」：provides 立刻拿掉 ai，而且記一筆稽核", async () => {
    const before = sink.rows.filter((row) => row.action === "upline.access").length;
    const res = await post("/bindings/ai/upline-access", "mode=off");
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toContain("/bindings/ai?tab=config");

    expect(await uplineAccessFor(store, "ai")).toBe("off");
    expect(await provides()).not.toContain("ai");

    const rows = sink.rows.filter((row) => row.action === "upline.access");
    expect(rows).toHaveLength(before + 1);
    // 只記白名單欄位：`enabled: false` ＝「不給」。
    expect(rows.at(-1)?.detail).toMatchObject({ slot: "ai", enabled: false });
  });

  test("切回「給」：provides 又出現，這台自己不受影響", async () => {
    const res = await post("/bindings/ai/upline-access", "mode=fallback");
    expect(res.status).toBe(302);
    expect(await provides()).toContain("ai");
    // 這台自己照樣解析得到 ai（這個開關只管出向）。
    const status = await store.get<{ installation_id: string | null }>(
      "SELECT installation_id FROM bindings WHERE slot = 'ai'",
    );
    expect(status?.installation_id).toBeTruthy();
  });

  test("不認識的值：400；不是可繼承的插槽：404", async () => {
    expect((await post("/bindings/ai/upline-access", "mode=only")).status).toBe(400);
    expect((await post("/bindings/policy/upline-access", "mode=off")).status).toBe(404);
  });

  test("沒登入：401（不是先 302 再 401 的假頁面）", async () => {
    expect((await post("/bindings/ai/upline-access", "mode=off", "")).status).toBe(401);
  });
});
