/**
 * `x-immutable`：存過一次就鎖住的設定值（規格 §3.2）。
 *
 * 為什麼這種欄位需要「資料層」的鎖，而不是畫面 `disabled` 就好：嵌入模型的
 * `model`／`dimensions` 一改，**不會有任何錯誤** —— 舊向量只是再也對不上，
 * 檢索品質悄悄變差。而且設定不只有一個入口（API、未來的 CLI、直接改 JSON）。
 *
 * 三件事，各一條測試：
 *
 * 1. 第一次存檔＝寫下鎖；同一個值再存幾次都不算「改」。
 * 2. 改成別的值＝**整份不寫**（config 也不能變），錯誤訊息要說出鎖住的值。
 * 3. 解除鎖定之後才能寫新值，而新值會重新鎖住。
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import {
  deriveSubkey,
  ensureDirs,
  getCubeVersionByRef,
  getMasterKey,
  listImmutableSettings,
  openStore,
  resolvePaths,
} from "@aicubes/kernel";
import type { PlatformStore } from "@aicubes/kernel";
import { installCubeFromZip, packCubeDir } from "@aicubes/cube-loader";
import type { SessionUser } from "@aicubes/shared";
import type { AppConfig, Deps } from "../config";
import type { AppEnv } from "../middleware/session";
import { installShelfEntries } from "../services/shelf-import";
import { seedShelf } from "../services/shelf";
import { adminRoutes } from "./admin";
import { bindSlot, seedOwner, testDeps, testInstallation } from "../services/test-support";
import { visibleHtml } from "../views/test-helpers";

const PROJECT_ROOT = join(import.meta.dir, "../../../..");
const CUBES = join(PROJECT_ROOT, "cubes", "official");

const USER: SessionUser = {
  id: "usr_immutable_test",
  email: "immutable@example.com",
  displayName: "測試管理員",
  role: "owner",
  status: "active",
};

describe("x-immutable：存過一次就鎖住", () => {
  let root: string;
  let store: PlatformStore;
  let deps: Deps;
  let app: Hono<AppEnv>;
  let installationId: string;

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "aicubes-immutable-"));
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

    await seedOwner(store);
    // 真的插槽定義與真的官方 Cube：這一條路才測得到 schema 的 `x-immutable`。
    seedShelf(deps, { assetsRoot: PROJECT_ROOT });
    await installShelfEntries(deps, { kinds: ["slot"] });
    const manifest = JSON.parse(
      readFileSync(join(CUBES, "embedding-openai-compatible", "cube.json"), "utf8"),
    ) as { id: string; version: string };
    const existing = await getCubeVersionByRef(store, manifest.id, manifest.version);
    const version =
      existing ??
      (await installCubeFromZip(
        store,
        paths,
        packCubeDir(join(CUBES, "embedding-openai-compatible")),
        { status: "published" },
      ));
    // 已經有一組值（沒有鎖）：第一次**透過表單**存檔才會鎖住 —— 這是實務上的順序
    // （安裝時帶預設值、之後管理員才第一次打開設定頁）。
    const installation = await testInstallation(store, version.id, {
      baseUrl: "http://127.0.0.1:9999/v1",
      model: "text-embedding-3-small",
      dimensions: 1536,
    });
    installationId = installation.id;
    await bindSlot(store, { slot: "embedding", installationId });

    app = new Hono<AppEnv>();
    app.use("*", async (c, next) => {
      c.set("user", USER);
      await next();
    });
    app.route("/", adminRoutes(deps));
  });

  afterAll(async () => {
    await store?.close();
    if (root) rmSync(root, { recursive: true, force: true });
  });

  const form = (patch: Record<string, string> = {}): URLSearchParams =>
    new URLSearchParams({
      baseUrl: "http://127.0.0.1:9999/v1",
      model: "text-embedding-3-small",
      dimensions: "1536",
      // 金鑰是必填：沒有它連「第一關」都過不了（會停在 configErrors，什麼都測不到）。
      apiKey: "sk-test",
      ...patch,
    });

  async function save(patch: Record<string, string> = {}) {
    return app.request("/bindings/embedding/settings", { method: "POST", body: form(patch) });
  }

  async function storedConfig(): Promise<Record<string, unknown>> {
    const row = await store.get<{ config_json: string }>(
      "SELECT config_json FROM cube_installations WHERE id = ?",
      installationId,
    );
    return JSON.parse(row!.config_json) as Record<string, unknown>;
  }

  async function locks(): Promise<Map<string, { value: unknown; lockedAt: number }>> {
    return listImmutableSettings(store, installationId);
  }

  test("第一次存檔寫下鎖，訊息說得出「從此鎖住」", async () => {
    expect((await locks()).size).toBe(0);
    const res = await save();
    expect(res.status).toBe(302);
    const location = decodeURIComponent(res.headers.get("location") ?? "");
    expect(location).toContain("ok=");
    expect(location).toContain("鎖住");
    const locked = await locks();
    expect([...locked.keys()].sort()).toEqual(["dimensions", "model"]);
    expect(locked.get("model")?.value).toBe("text-embedding-3-small");
    // 值是 JSON：數字就是數字，不是字串 "1536"（不然下一次比對永遠不相等）。
    expect(locked.get("dimensions")?.value).toBe(1536);
  });

  test("同一個值再存幾次都不算改（送到畫面上的值本來就是鎖住的值）", async () => {
    const before = await locks();
    const res = await save({ model: "text-embedding-3-small" });
    expect(res.status).toBe(302);
    const after = await locks();
    expect(after.get("model")?.lockedAt).toBe(before.get("model")?.lockedAt);
  });

  test("改成別的值：409、整份不寫（config 維持原狀），訊息說出鎖住的值", async () => {
    const before = await storedConfig();
    expect(before.model).toBe("text-embedding-3-small");
    const res = await save({ model: "text-embedding-3-large" });
    expect(res.status).toBe(409);
    const html = visibleHtml(await res.text());
    expect(html).toContain("已鎖定為「text-embedding-3-small」");
    expect(html).toContain("這次輸入的是「text-embedding-3-large」");
    // 整份不寫：連沒被鎖的 baseUrl 也不能偷偷改掉。
    expect(await storedConfig()).toEqual(before);
    expect((await locks()).get("model")?.value).toBe("text-embedding-3-small");
  });

  test("頁面上：鎖住的欄位唯讀，並列出「已鎖定的設定」與解鎖按鈕", async () => {
    const res = await app.request("/bindings/embedding?tab=config");
    expect(res.status).toBe(200);
    const html = visibleHtml(await res.text());
    expect(html).toContain("已鎖定的設定");
    expect(html).toContain('action="/bindings/embedding/config/unlock"');
    expect(html).toContain("text-embedding-3-small");
    // v2.11.9 起模型是「從測過的模型挑一顆」決定的（hidden input），不再有可編輯的框；
    // 鎖住的那個值仍然照實送回伺服器，不會因為表單沒那一格就被當成「清空」。
    expect(html).toContain('type="hidden" name="model" value="text-embedding-3-small"');
    // 維度還是表單上的欄位：唯讀而不是 disabled（disabled 的欄位不會送出，
    // 存一次檔就會被當成「清空」）。
    expect(html).toMatch(/id="cfg-dimensions"[^>]*readonly/);
  });

  test("解除鎖定之後才能寫新值，而新值會重新鎖住", async () => {
    const unlock = await app.request("/bindings/embedding/config/unlock", {
      method: "POST",
      body: new URLSearchParams({ key: "model" }),
    });
    expect(unlock.status).toBe(302);
    expect((await locks()).has("model")).toBe(false);
    // 解鎖不會自己改值：config 還是舊的，直到下一次存檔。
    expect((await storedConfig()).model).toBe("text-embedding-3-small");

    const res = await save({ model: "text-embedding-3-large" });
    expect(res.status).toBe(302);
    expect((await storedConfig()).model).toBe("text-embedding-3-large");
    // 重新鎖成**新的**那個值（不是舊的）。
    expect((await locks()).get("model")?.value).toBe("text-embedding-3-large");
  });

  test("沒有鎖的欄位照樣可以改（鎖是逐欄位的，不是整張表單）", async () => {
    const res = await save({
      model: "text-embedding-3-large",
      baseUrl: "http://127.0.0.1:9998/v1",
    });
    expect(res.status).toBe(302);
    expect((await storedConfig()).baseUrl).toBe("http://127.0.0.1:9998/v1");
  });

  test("解鎖一個本來就沒鎖的欄位：回錯誤訊息（不是假裝成功）", async () => {
    const res = await app.request("/bindings/embedding/config/unlock", {
      method: "POST",
      body: new URLSearchParams({ key: "baseUrl" }),
    });
    expect(res.status).toBe(302);
    const location = decodeURIComponent(res.headers.get("location") ?? "");
    expect(location).toContain("error=");
    expect(location).toContain("本來就沒有鎖");
  });
});
