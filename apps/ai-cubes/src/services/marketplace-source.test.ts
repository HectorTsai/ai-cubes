/**
 * 市集的**方向**：入向是上線，本機的貨源是貨架（v1.52）。
 *
 * 使用者定案（2026-11-28）：「就算有 marketplace 也不需要開，那是對下線的；有上線
 * 且認證過了才需要有 marketplace；`/marketplace` 頁是顯示上線的市集內容。」
 *
 * 所以這個檔案釘住兩件事：
 *
 * 1. **`loadShelfMarketplace()` 不是端點，是本機貨源的 adapter**：插槽定義更新、
 *    Skill／Assistant 比新版、還原分叉、補舊資料來源版本都靠它。它必須列得出貨架
 *    上的四類貨、抓得到檔案（目前版與舊版），而且抓不到時要**出聲**（不能靜靜回空陣列，
 *    那會讓「更新定義」變成「已經是最新」）。
 * 2. **`loadMarketplace()` 只認上線，而上線是插槽的一顆 Cube**：沒綁 → `null`，
 *    綁了 HTTP 上線 → 清單與檔案真的從那台來。這件事很容易在未來的重構中被「順手
 *    加個 fallback」救回來，變成 v0.4 拿掉的那個假來源；也很容易有人「順手把上線
 *    寫回平台內建的 HTTP client」—— 使用者 2026-11-28 明確否決了那條路。
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { deriveSubkey, ensureDirs, getMasterKey, installSlot, openStore, resolvePaths } from "@aicubes/kernel";
import { installCubeFromZip, packCubeDir } from "@aicubes/cube-loader";
import type { PlatformStore } from "@aicubes/kernel";
import type { Paths } from "@aicubes/kernel";
import type { AppConfig, Deps } from "../config";
import {
  loadMarketplace,
  loadOfficialResourceStates,
  loadShelfMarketplace,
} from "./marketplace";
import { seedShelf, readShelfIndex } from "./shelf";
import { loadUplineState, resetUplineStateForTests } from "./upline";
import { listUplineEntries, UPLINE_CACHE_TTL_MS } from "./upline-cache";
import { bindSlot, testDeps, testInstallation } from "./test-support";

/** 專案根目錄；`cubes/official` 於此。檔案位於 apps/ai-cubes/src/services。 */
const PROJECT_ROOT = join(import.meta.dir, "../../../..");

/** 官方 HTTP 上線 Cube 的版本（從 manifest 讀：換版不該讓測試紅）。 */
const HTTP_UPLINE_VERSION = (
  JSON.parse(
    readFileSync(join(PROJECT_ROOT, "cubes", "official", "upline-http", "cube.json"), "utf8"),
  ) as { version: string }
).version;

let root: string;
let paths: Paths;
let store: PlatformStore;
let deps: Deps;

beforeEach(async () => {
  resetUplineStateForTests();
  root = mkdtempSync(join(tmpdir(), "aicubes-shelf-source-"));
  paths = resolvePaths(root);
  ensureDirs(paths);
  store = await openStore(paths.systemDb);
  const masterKey = getMasterKey(paths.masterKeyFile);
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
});

afterEach(() => {
  resetUplineStateForTests();
  rmSync(root, { recursive: true, force: true });
});

describe("貨架就是本機的貨源", () => {
  test("清單＝貨架上的貨，四類都在；目前版與舊版都抓得到", async () => {
    const seeded = seedShelf(deps, { assetsRoot: PROJECT_ROOT });
    expect(seeded.failed).toEqual([]);

    const loaded = loadShelfMarketplace(deps);
    expect(loaded.source).toBe("shelf");
    const entries = await loaded.cube.listCubes();
    expect(entries.length).toBe(readShelfIndex(deps).length);
    expect(entries.length).toBeGreaterThanOrEqual(24);
    expect([...new Set(entries.map((entry) => entry.kind))].sort()).toEqual([
      "assistant",
      "cube",
      "skill",
      "slot",
    ]);

    // 真的抓得到檔案（zip 檔頭 `PK`）—— 光有清單不算「有貨」。
    const bytes = await loaded.cube.fetchCube("official.slot.agent");
    expect(bytes[0]).toBe(0x50);
    expect(bytes[1]).toBe(0x4b);

    // 舊版走 `fetchCubeVersion`：同一份檔案在貨架上是 `<id>@<version>.zip`。
    const entry = entries.find((candidate) => candidate.id === "official.slot.agent")!;
    const sameVersion = await loaded.cube.fetchCubeVersion!("official.slot.agent", entry.version);
    expect(sameVersion.byteLength).toBe(bytes.byteLength);
  });

  test("抓不到要出聲：不存在的 id／版本丟錯，不是回空的", async () => {
    seedShelf(deps, { assetsRoot: PROJECT_ROOT });
    const loaded = loadShelfMarketplace(deps);
    await expect(loaded.cube.fetchCube("official.not-a-thing")).rejects.toThrow();
    await expect(
      loaded.cube.fetchCubeVersion!("official.slot.agent", "0.0.1"),
    ).rejects.toThrow();
  });

  test("空的貨架是合法狀態：清單空、不炸", async () => {
    const loaded = loadShelfMarketplace(deps);
    expect(await loaded.cube.listCubes()).toEqual([]);
  });

  test("Skill／Assistant 的新版狀態比的是貨架（不是上線）", async () => {
    seedShelf(deps, { assetsRoot: PROJECT_ROOT });
    const states = await loadOfficialResourceStates(deps);
    expect(states.error).toBeNull();
    // 貨架上有官方基本貨的兩支 Skill／兩支 Assistant。
    expect(Object.keys(states.latest).sort()).toEqual([
      "assistant.basic-chat",
      "assistant.page-helper",
      "skill.json-output",
      "skill.tone-formal",
    ]);
  });
});

/**
 * 把上線插槽綁到官方那顆「HTTP 上線」，設定指到 `baseUrl`。
 *
 * 這是產品裡真正的路徑：插槽定義進 `slots`、Cube 從 zip 進資源庫、建立一筆安裝、
 * 綁定一條 `upline`。少了任一步，`loadSlotCube()` 都會安靜地回 `null`。
 */
async function bindHttpUpline(baseUrl: string): Promise<void> {
  const resource = JSON.parse(
    readFileSync(join(PROJECT_ROOT, "cubes", "resources", "official", "slot.upline.json"), "utf8"),
  ) as { id: string; version: string; payload: Record<string, unknown> };
  await installSlot(store, {
    resourceId: resource.id,
    version: resource.version,
    definition: resource.payload as never,
  });
  const cube = await installCubeFromZip(
    store,
    paths,
    packCubeDir(join(PROJECT_ROOT, "cubes", "official", "upline-http")),
    { status: "published" },
  );
  const installation = await testInstallation(store, cube.id, { baseUrl });
  await bindSlot(store, { slot: "upline", installationId: installation.id });
}

/** 一台靜態檔案伺服器：把貨架目錄當成「上線」。上線不必是 Ai-Cubes。 */
function serveDirectory(dir: string) {
  return Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req) {
      const path = new URL(req.url).pathname.replace(/^\/+/, "");
      if (!path || path.includes("..")) return new Response("no", { status: 404 });
      const file = Bun.file(join(dir, path));
      return file.size > 0 ? new Response(file) : new Response("no", { status: 404 });
    },
  });
}

describe("市集只認上線（上線＝插槽裡的一顆 Cube）", () => {
  test("沒綁上線插槽＝沒有來源", async () => {
    seedShelf(deps, { assetsRoot: PROJECT_ROOT });
    expect((await loadUplineState(deps)).cubeId).toBeNull();
    expect(await loadMarketplace(deps)).toBeNull();
  });

  test("綁了 HTTP 上線：清單與檔案真的從那台來（不是偷偷拿本機的貨冒充）", async () => {
    seedShelf(deps, { assetsRoot: PROJECT_ROOT });
    const server = serveDirectory(join(deps.config.paths.shelfDir));
    try {
      await bindHttpUpline(`http://127.0.0.1:${server.port}`);
      const upline = await loadUplineState(deps);
      expect(upline.cubeId).toBe("official.upline.http");
      // 版本從 manifest 讀，不寫死在測試裡（換版不該讓這條紅）。
      expect(upline.version).toBe(HTTP_UPLINE_VERSION);
      expect(upline.name).toBe("HTTP 上線");

      const loaded = await loadMarketplace(deps);
      expect(loaded).not.toBeNull();
      expect(loaded?.source).toBe("upline");
      const entries = await loaded!.cube.listCubes();
      expect(entries.length).toBe(readShelfIndex(deps).length);
      expect(entries.some((entry) => entry.id === "official.slot.agent")).toBe(true);

      // 檔案是真的抓回來了（zip 檔頭 `PK`），不是空陣列。
      const bytes = await loaded!.cube.fetchCube("official.slot.agent");
      expect(bytes[0]).toBe(0x50);
      expect(bytes[1]).toBe(0x4b);
      await loaded!.close?.();
    } finally {
      server.stop(true);
    }
  });

  test("清單暫存在真的上線上：抓一次落地、斷線後退回上次的清單", async () => {
    seedShelf(deps, { assetsRoot: PROJECT_ROOT });
    const server = serveDirectory(join(deps.config.paths.shelfDir));
    const baseUrl = `http://127.0.0.1:${server.port}`;
    let loaded = await loadMarketplace(deps);
    try {
      await bindHttpUpline(baseUrl);
      loaded = await loadMarketplace(deps);
      expect(loaded).not.toBeNull();

      const first = await listUplineEntries(deps, loaded!);
      expect(first.source).toBe("upline");
      expect(first.entries.some((entry) => entry.id === "official.slot.agent")).toBe(true);

      // 落地位置就是規格說的那一個，檔名帶上線的識別（換一顆就不共用）。
      const file = join(paths.uplineCacheDir, `official.upline.http@${HTTP_UPLINE_VERSION}.json`);
      expect(existsSync(file)).toBe(true);

      // 五分鐘內不重抓：連上線已經關掉也還回得來（TTL 分支根本不去連）。
      server.stop(true);
      const second = await listUplineEntries(deps, loaded!);
      expect(second.source).toBe("cache");
      expect(second.entries.length).toBe(first.entries.length);

      // 暫存變舊 → 會去連；連不上就退回同一份清單，並把原因講出來。
      const saved = JSON.parse(readFileSync(file, "utf8")) as { entries: unknown; savedAt: number };
      saved.savedAt = Date.now() - UPLINE_CACHE_TTL_MS - 1000;
      writeFileSync(file, JSON.stringify(saved));
      // 換一個實例：上線那顆 Cube 自己會在**實例內**把 index.json 記住
      // （`readIndex()` 的 `indexPromise`），同一個實例永遠不會真的出去抓。
      await loaded!.close?.();
      loaded = await loadMarketplace(deps);
      const third = await listUplineEntries(deps, loaded!);
      expect(third.source).toBe("cache");
      expect(third.warning ?? "").toContain("上線現在連不上");
      expect(third.entries.some((entry) => entry.id === "official.slot.agent")).toBe(true);
    } finally {
      server.stop(true);
      await loaded?.close?.();
    }
  });

  test("上線關掉了：不是「沒有上線」，是抓清單時出聲", async () => {
    const server = serveDirectory(join(deps.config.paths.shelfDir));
    const baseUrl = `http://127.0.0.1:${server.port}`;
    await bindHttpUpline(baseUrl);
    server.stop(true);

    const loaded = await loadMarketplace(deps);
    expect(loaded).not.toBeNull();
    await expect(loaded!.cube.listCubes()).rejects.toThrow(/連不上上線/);
    await loaded!.close?.();
  });

  test("上線的 index.json 指向目錄外面：檔案的來源不合法就丟錯（路徑逃逸擋得住）", async () => {
    const upstream = mkdtempSync(join(tmpdir(), "aicubes-upline-"));
    const { writeFileSync } = await import("node:fs");
    writeFileSync(
      join(upstream, "index.json"),
      JSON.stringify([{ id: "official.evil", name: "壞貨", version: "1.0.0", type: "db-cube", file: "../../etc/passwd" }]),
    );
    const server = serveDirectory(upstream);
    try {
      await bindHttpUpline(`http://127.0.0.1:${server.port}`);
      const loaded = await loadMarketplace(deps);
      const entries = await loaded!.cube.listCubes();
      expect(entries.map((entry) => entry.id)).toEqual(["official.evil"]);
      await expect(loaded!.cube.fetchCube("official.evil")).rejects.toThrow(/相對路徑/);
      await loaded!.close?.();
    } finally {
      server.stop(true);
      rmSync(upstream, { recursive: true, force: true });
    }
  });
});
