/**
 * 清單 → 卡片：**只有真的需要的才問明細**。
 *
 * 上線的貨拆成三階段（清單只有 id 與版本 → 明細 → 檔案），這一層負責在中間做
 * 決定：哪幾筆要為它付一個 detail 請求、哪幾筆本機就知道了。使用者 2026-11-28：
 * 「當下線的市集，分頁切到新商品/更新的商品，再利用 detail 取得詳細資訊，需要下載
 * 再用 file 取得，這樣應該可以減少大量的資訊傳送。」
 *
 * 三種狀態的規則釘在這裡：
 * - `new`：我的貨架沒有這個 id → 要問 detail（不然卡片沒有名字）。
 * - `update`：我有，但市集那一版比較新 → 要問 detail（要知道它變成什麼樣了）。
 * - `same`：我已經是同一版（或更新）→ **一個請求都不發**，名稱與類型本機就有。
 *
 * 最後一條是省下來的全部來源：一個幾百筆的市集，平常開頁面只有清單那一份 JSON。
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { deriveSubkey, ensureDirs, getMasterKey, openStore, resolvePaths } from "@aicubes/kernel";
import type { PlatformStore } from "@aicubes/kernel";
import type { MarketplaceCubeEntry } from "@aicubes/shared";
import type { AppConfig, Deps } from "../config";
import { enrichMarketplaceListing, type LoadedMarketplace } from "./marketplace";
import { seedShelf } from "./shelf";
import { testDeps } from "./test-support";
import agentSlot from "../../../../cubes/resources/official/slot.agent.json";

const PROJECT_ROOT = join(import.meta.dir, "../../../..");

let root: string;
let store: PlatformStore;
let deps: Deps;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "aicubes-listing-"));
  const paths = resolvePaths(root);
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
  seedShelf(deps, { assetsRoot: PROJECT_ROOT });
});

afterEach(async () => {
  await store?.close();
  rmSync(root, { recursive: true, force: true });
});

/** 一筆「上線給的」條目（完整呼叫端要的形狀）。 */
function entry(id: string, version: string): MarketplaceCubeEntry {
  return {
    id,
    name: `${id} 的新名字`,
    version,
    type: "slot" as MarketplaceCubeEntry["type"],
    kind: "slot",
    description: "上線說的說明",
    versions: [{ version, file: `files/${id}@${version}.zip` }],
  };
}

/**
 * 假的 HTTP 上線：**記錄被問了哪幾筆明細**。
 *
 * 用假的而不是真的開一台，是因為這裡要驗的是「問了幾次」——真的伺服器只能看到
 * 結果，看不到「本來可以不問」。
 */
function fakeUpline(available: MarketplaceCubeEntry[], failDetail = false) {
  const asked: string[] = [];
  const loaded: LoadedMarketplace = {
    installation: null,
    source: "upline",
    key: "fake.upline@1",
    cube: {
      async listCubes() {
        return available;
      },
      async listInventory() {
        return available.map((item) => ({ id: item.id, version: item.version }));
      },
      async describeCube(id: string) {
        asked.push(id);
        if (failDetail) throw new Error("上線的 detail 壞了");
        return available.find((item) => item.id === id) ?? null;
      },
      async fetchCube() {
        throw new Error("這一層不該去抓檔案");
      },
    },
  };
  return { loaded, asked };
}

describe("清單 → 卡片", () => {
  test("已經是最新的一筆：一個 detail 都不發，名稱與類型用本機貨架的", async () => {
    // 貨架上 agent 插槽定義的版本（`cubes/resources/official/slot.agent.json`）：
    // 直接讀資源檔，升版時不必回來改這裡的數字。
    const shelfVersion = agentSlot.version;
    const { loaded, asked } = fakeUpline([entry("official.slot.agent", shelfVersion)]);
    const listing = await enrichMarketplaceListing(deps, loaded, [
      { id: "official.slot.agent", version: shelfVersion },
    ]);
    expect(asked).toEqual([]);
    expect(listing.failedDetails).toBe(0);
    expect(listing.rows[0]?.state).toBe("same");
    expect(listing.rows[0]?.localVersion).toBe(shelfVersion);
    // 名稱來自貨架（不是上線亂編的），版本用市集那一版。
    expect(listing.rows[0]?.entry.name).not.toBe("official.slot.agent 的新名字");
    expect(listing.rows[0]?.entry.version).toBe(shelfVersion);
  });

  test("有新版：問那一筆的明細，狀態是 update（舊版號留著給畫面比較）", async () => {
    const { loaded, asked } = fakeUpline([entry("official.slot.agent", "9.0.0")]);
    const listing = await enrichMarketplaceListing(deps, loaded, [
      { id: "official.slot.agent", version: "9.0.0" },
    ]);
    expect(asked).toEqual(["official.slot.agent"]);
    expect(listing.rows[0]?.state).toBe("update");
    expect(listing.rows[0]?.localVersion).toBe(agentSlot.version);
    expect(listing.rows[0]?.entry.name).toBe("official.slot.agent 的新名字");
  });

  test("沒看過的商品：問明細才知道叫什麼，狀態是 new", async () => {
    const { loaded, asked } = fakeUpline([entry("official.brand.new", "1.0.0")]);
    const listing = await enrichMarketplaceListing(deps, loaded, [
      { id: "official.brand.new", version: "1.0.0" },
    ]);
    expect(asked).toEqual(["official.brand.new"]);
    expect(listing.rows[0]?.state).toBe("new");
    expect(listing.rows[0]?.localVersion).toBeNull();
  });

  test("只有差集要問：三筆裡一筆最新、一筆有新版、一筆全新 → 只問兩筆", async () => {
    const available = [
      entry("official.slot.agent", "1.1.0"),
      entry("official.db.sqlite", "9.0.0"),
      entry("official.brand.new", "2.0.0"),
    ];
    const { loaded, asked } = fakeUpline(available);
    const listing = await enrichMarketplaceListing(
      deps,
      loaded,
      available.map((item) => ({ id: item.id, version: item.version })),
    );
    expect([...asked].sort()).toEqual(["official.brand.new", "official.db.sqlite"]);
    expect(listing.rows.map((row) => row.state)).toEqual(["same", "update", "new"]);
  });

  test("明細拿不到：不編名字、計數說出來（畫面才講得出有幾筆沒載入）", async () => {
    const { loaded } = fakeUpline([entry("official.brand.new", "1.0.0")], true);
    const listing = await enrichMarketplaceListing(deps, loaded, [
      { id: "official.brand.new", version: "1.0.0" },
    ]);
    expect(listing.failedDetails).toBe(1);
    expect(listing.rows[0]?.entry.name).toBe("official.brand.new");
    expect(listing.rows[0]?.entry.version).toBe("1.0.0");
  });

  test("切到某一種狀態時，其他狀態的差集連明細都不問（?state=same 不抓新商品的說明）", async () => {
    const available = [entry("official.brand.new", "1.0.0")];
    const { loaded, asked } = fakeUpline(available);
    const listing = await enrichMarketplaceListing(
      deps,
      loaded,
      [{ id: "official.brand.new", version: "1.0.0" }],
      { only: "same" },
    );
    expect(asked).toEqual([]);
    // 狀態照樣算得出來（畫面要顯示「新商品 1」這個數字），只是沒有去要明細。
    expect(listing.rows[0]?.state).toBe("new");
    // **不編名字**：沒有明細就只有 id 與版本。
    expect(listing.rows[0]?.entry.name).toBe("official.brand.new");
    expect(listing.rows[0]?.entry.version).toBe("1.0.0");
  });

  test("來源本來就給完整條目（貨架、舊上線、自己當上線）：一個 detail 都不問", async () => {
    const { loaded, asked } = fakeUpline([]);
    const complete = entry("official.slot.agent", "9.0.0");
    const listing = await enrichMarketplaceListing(deps, loaded, [complete]);
    expect(asked).toEqual([]);
    expect(listing.rows[0]?.entry).toEqual(complete);
    // 狀態照樣比得出來（完整條目不代表不用比版本）。
    expect(listing.rows[0]?.state).toBe("update");
  });
});
