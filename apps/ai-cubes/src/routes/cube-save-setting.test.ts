/**
 * 設定存檔的整體路徑：表單 → `saveSetting()` → 資料庫 → 再打開設定頁。
 *
 * 這是 `services/cube-runtime.ts` 那幾個純函式的**接線驗證**：單元測試證明
 * 「encode/decode 各自對」，這裡證明「管理員按一次儲存，存進去的是 cube 決定的
 * 形狀，而且重新整理頁面之後它還原得回來」。
 *
 * 用的是一顆真的會被載入的 cube（`embedding-openai-compatible` 的複本，只是把
 * `loadSetting`／`saveSetting` 換成一組刻意不對稱的名字）：如果平台在哪裡偷偷
 * 直接讀 `config_json`，這個測試就會紅 —— 因為存進去的鍵叫 `endpoint`，而表單上
 * 的欄位叫 `baseUrl`。
 */
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, extname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import {
  deriveSubkey,
  ensureDirs,
  getCubeVersionByRef,
  getMasterKey,
  getInstallationSecret,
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
import { bindSlot, seedOwner, testDeps, testInstallation } from "../services/test-support";
import { adminRoutes } from "./admin";

const PROJECT_ROOT = join(import.meta.dir, "../../../..");
const SOURCE_CUBE = join(PROJECT_ROOT, "cubes", "official", "embedding-openai-compatible");

const USER: SessionUser = {
  id: "usr_save_setting_test",
  email: "save@example.com",
  displayName: "測試管理員",
  role: "owner",
  status: "active",
};

/**
 * 複製官方 cube，換上「會改寫、而且會多存一個衍生鍵」的一組鉤子。
 *
 * 兩個刻意的痕跡，用來證明平台沒有繞過 cube：
 *
 * - `saveSetting()` 把 `baseUrl` 的結尾斜線去掉、再自己塞一個 `endpoint`
 * - `loadSetting()` 把結尾斜線加回去
 *
 * 所以「資料庫裡的值」和「畫面上的值」必然不同；任何一處偷讀 `config_json`
 * 都會讓斷言紅掉。schema 的欄位名仍然保留在 `data` 裡 —— 平台的 `required`／
 * `x-immutable` 是照 schema 判定的，cube 若把欄位名整個換掉，那些檢查就看不到
 * 它（這是文件裡寫明的界線）。
 */
function buildTransformingCube(target: string): void {
  cpSync(SOURCE_CUBE, target, { recursive: true });
  // 入口檔名照 manifest 走：cube 可以住 `dist/index.js`，也可以是 `src/index.ts`。
  const manifest = JSON.parse(readFileSync(join(target, "cube.json"), "utf8")) as { entry?: string };
  const entry = manifest.entry || "dist/index.js";
  const entryPath = join(target, entry);
  const dir = dirname(entryPath);
  const baseName = `base${extname(entryPath)}`;
  const original = readFileSync(entryPath, "utf8");
  writeFileSync(join(dir, baseName), original, "utf8");
  writeFileSync(
    entryPath,
    `import base from "./${baseName}";

export default {
  ...base,

  // 資料庫 → 表單：這顆 cube 的「慣用寫法」是把結尾斜線加回去。
  loadSetting(stored) {
    const baseUrl = String(stored.data.baseUrl ?? "");
    return {
      ...stored.data,
      baseUrl: baseUrl && !baseUrl.endsWith("/") ? baseUrl + "/" : baseUrl,
      apiKey: stored.secrets.apiKey ?? "",
    };
  },

  // 表單 → 資料庫：去掉結尾斜線，並自己多存一個衍生鍵。
  saveSetting(values) {
    let baseUrl = String(values.baseUrl ?? "");
    while (baseUrl.endsWith("/")) baseUrl = baseUrl.slice(0, -1);
    if (baseUrl.includes("blocked")) {
      return { ok: false, errors: [{ key: "baseUrl", message: "這個網址被封鎖了" }] };
    }
    return {
      data: { baseUrl, model: values.model, endpoint: baseUrl + "#v1" },
      secrets: { apiKey: values.apiKey },
    };
  },
};
`,
    "utf8",
  );
}

describe("存檔走 cube 的 saveSetting()", () => {
  let root: string;
  let cubeRoot: string;
  let store: PlatformStore;
  let deps: Deps;
  let app: Hono<AppEnv>;
  let installationId: string;

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "aicubes-save-setting-"));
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
    seedShelf(deps, { assetsRoot: PROJECT_ROOT });
    await installShelfEntries(deps, { kinds: ["slot"] });

    cubeRoot = join(root, "cube-src");
    mkdirSync(cubeRoot, { recursive: true });
    buildTransformingCube(cubeRoot);
    const manifest = JSON.parse(readFileSync(join(cubeRoot, "cube.json"), "utf8")) as {
      id: string;
      version: string;
    };
    const existing = await getCubeVersionByRef(store, manifest.id, manifest.version);
    const version =
      existing ??
      (await installCubeFromZip(store, paths, packCubeDir(cubeRoot), { status: "published" }));

    const installation = await testInstallation(store, version.id, {
      baseUrl: "http://127.0.0.1:9999/v1",
      model: "text-embedding-3-small",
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
      apiKey: "sk-typed",
      ...patch,
    });

  async function storedConfig(): Promise<Record<string, unknown>> {
    const row = await store.get<{ config_json: string }>(
      "SELECT config_json FROM cube_installations WHERE id = ?",
      installationId,
    );
    return JSON.parse(row!.config_json) as Record<string, unknown>;
  }

  test("存進資料庫的是 cube 決定的形狀，金鑰在加密那一包", async () => {
    const res = await app.request("/bindings/embedding/settings", {
      method: "POST",
      body: form({ model: "text-embedding-3-large" }),
    });
    expect(res.status).toBe(302);

    // 存進去的正是 `saveSetting()` 回傳的那一份：結尾斜線被 cube 去掉，而且
    // 多了它自己算的 `endpoint`（平台不知道這個名字，也不該清掉它）。
    expect(await storedConfig()).toEqual({
      baseUrl: "http://127.0.0.1:9999/v1",
      model: "text-embedding-3-large",
      endpoint: "http://127.0.0.1:9999/v1#v1",
    });
    const secret = await getInstallationSecret(store, installationId, "apiKey");
    expect(secret).not.toBeNull();
    // 明文不會出現在 config_json 裡。
    expect(JSON.stringify(await storedConfig())).not.toContain("sk-typed");
    // `x-immutable` 的鎖照樣記在 model 上（平台那層驗證沒有被 saveSetting 跳過）。
    const locks = await listImmutableSettings(store, installationId);
    expect(locks.has("model")).toBe(true);
  });

  test("cube 拒絕存檔：整份不寫，錯誤畫在表單上", async () => {
    const before = await storedConfig();
    const res = await app.request("/bindings/embedding/settings", {
      method: "POST",
      // `model` 已經被 `x-immutable` 鎖住：這裡要送同一顆，否則會先撞 409。
      body: form({ baseUrl: "http://blocked.example/v1", model: String(before.model) }),
    });
    expect(res.status).toBe(400);
    expect(await res.text()).toContain("這個網址被封鎖了");
    expect(await storedConfig()).toEqual(before);
  });

  test("重新打開設定頁：loadSetting 把它還原成表單上的欄位", async () => {
    const res = await app.request("/bindings/embedding?tab=config");
    expect(res.status).toBe(200);
    const html = await res.text();
    // 資料庫裡沒有結尾斜線；畫面上是 `loadSetting()` 加上去的那一個 —— 平台顯示
    // 的是 cube 解讀後的結果，不是資料庫原值。
    expect(html).toContain('value="http://127.0.0.1:9999/v1/"');
    // 金鑰不回填，只說「已設定」。
    expect(html).not.toContain("sk-typed");
    expect(html).toContain("已設定");
  });
});
