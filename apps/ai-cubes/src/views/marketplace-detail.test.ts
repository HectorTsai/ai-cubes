/**
 * 市集商品的詳細頁（`/marketplace/<id>`）。
 *
 * 這一頁存在的理由：卡片只有一行說明與一顆按鈕，而「裝不裝這一版」要看的是
 * **完整說明、每一版的大小與 checksum、跟本機的關係**。三件事各自有測試：
 *
 * 1. 那一筆的資料要真的畫出來（不是只有名稱）。
 * 2. 沒有這一筆時講得出**為什麼**（上線沒載入 vs 上線沒有這一筆），不是一片空白。
 * 3. 與列表頁共用同一套「裝了沒／該按什麼」的判定（`marketplaceActionKit()`）。
 */
import { describe, expect, test } from "bun:test";
import type { MarketplaceCubeEntry, PageModel, SessionUser } from "@aicubes/shared";
import { adminMarketplaceDetailPage } from "./admin";
import type { InstalledCubeState } from "../services/marketplace";
import { visibleHtml } from "./test-helpers";

const USER: SessionUser = {
  id: "u-test",
  email: "test@example.com",
  displayName: "測試",
  role: "owner",
  status: "active",
};

function cubeEntry(patch: Partial<MarketplaceCubeEntry> = {}): MarketplaceCubeEntry {
  return {
    id: "official.db.mariadb",
    name: "MariaDB 資料庫",
    nameEn: "mariadb-db-cube",
    version: "1.4.0",
    type: "db-cube",
    kind: "cube",
    description: "用 MariaDB 當平台資料庫的插槽 Cube。\n支援多語句 DDL 與交易。",
    sizeBytes: 24_576,
    checksum: "a".repeat(64),
    versions: [
      { version: "1.4.0", file: "files/x@1.4.0.zip", sizeBytes: 24_576, checksum: "a".repeat(64) },
      { version: "1.3.0", file: "files/x@1.3.0.zip", sizeBytes: 20_480, checksum: "b".repeat(64) },
    ],
    ...patch,
  } as MarketplaceCubeEntry;
}

type DetailInput = Omit<Parameters<typeof adminMarketplaceDetailPage>[0], "user" | "available">;

function page(input: DetailInput & { available?: boolean }): string {
  return adminMarketplaceDetailPage({ user: USER, available: true, ...input });
}

describe("詳細頁：那一筆的資料", () => {
  test("名稱、識別碼、完整說明、大小、checksum、每個版本都畫得出來", () => {
    const html = page({ entry: cubeEntry() });
    expect(html).toContain("MariaDB 資料庫");
    expect(html).toContain("official.db.mariadb");
    // 完整說明（不是截斷版）：換行原樣保留，兩句都在。
    expect(html).toContain("用 MariaDB 當平台資料庫的插槽 Cube。");
    expect(html).toContain("支援多語句 DDL 與交易。");
    expect(html).toContain("24.0 KB");
    expect(html).toContain("a".repeat(64));
    // 兩個版本都在，舊的那一版有自己的 checksum 與安裝按鈕。
    expect(html).toContain("v1.4.0");
    expect(html).toContain("v1.3.0");
    expect(html).toContain('value="1.3.0"');
    expect(html).toContain("b".repeat(20));
  });

  test("沒裝過：說「未安裝」並給下載；裝過：說出裝的是哪一版", () => {
    const fresh = page({
      entry: cubeEntry(),
      cubeStates: {
        "official.db.mariadb": { versions: ["1.3.0"], boundVersion: null, boundSlot: null, workspaceInstalls: 0 },
      } as unknown as Record<string, InstalledCubeState>,
    });
    expect(fresh).toContain("已下載 v1.3.0（未綁定）");
    expect(fresh).toContain(">更新<");

    const bound = page({
      entry: cubeEntry(),
      cubeStates: {
        "official.db.mariadb": {
          versions: ["1.4.0"],
          boundVersion: "1.4.0",
          boundSlot: "db",
          workspaceInstalls: 0,
        },
      } as unknown as Record<string, InstalledCubeState>,
    });
    expect(bound).toContain("綁定中 v1.4.0");
    expect(bound).toContain("已安裝 v1.4.0");
    // 已經是最新：沒有任何「下載並安裝」的表單（版本表裡那顆是另一件事）。
    expect(visibleHtml(bound)).not.toContain(">更新<");
  });

  test("上線沒載入到：講「沒綁或連不上」，不是「這筆下架了」", () => {
    const html = page({ available: false, entry: null, missingId: "official.db.mariadb" });
    expect(html).toContain("沒有載入到上線的市集");
    expect(html).toContain('href="/bindings/upline"');
    expect(html).not.toContain("已經下架");
  });

  test("上線有回應但沒有這一筆：說可能下架或含授權，並給重新抓取", () => {
    const html = page({ entry: null, missingId: "official.db.mariadb" });
    expect(html).toContain("official.db.mariadb");
    expect(html).toContain("下架");
    expect(html).toContain('href="/marketplace?refresh=1"');
  });

  test("沒有 checksum 時老實說（不影響安裝，但只靠 TLS 背書）", () => {
    const html = page({
      entry: cubeEntry({ checksum: undefined, versions: [{ version: "1.4.0" }] }),
    });
    expect(html).toContain("上線沒有提供 checksum");
  });

  test("頁面資料（給助手）寫得出「裝了沒」與版本數", () => {
    const html = page({
      entry: cubeEntry(),
      cubeStates: {
        "official.db.mariadb": {
          versions: ["1.3.0"],
          boundVersion: "1.3.0",
          boundSlot: "db",
          workspaceInstalls: 0,
        },
      } as unknown as Record<string, InstalledCubeState>,
    });
    const match = /<script type="application\/json" id="page-model">([\s\S]*?)<\/script>/.exec(html);
    expect(match).toBeTruthy();
    const model = JSON.parse(match![1]) as PageModel;
    const text = model.facts.join("\n");
    expect(text).toContain("official.db.mariadb");
    expect(text).toContain("目前裝的是：v1.3.0");
    expect(text).toContain("2 個版本");
  });
});
