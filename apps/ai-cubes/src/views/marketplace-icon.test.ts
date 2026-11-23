/**
 * 每筆市集條目自己的圖示（v7.12）。
 *
 * 舊版圖示是「類型級」的：同一類型共用一張（`db-cube` → `database.png`）。結果是
 * MariaDB 與 SQLite 兩張卡片長得一模一樣，管理員只能讀文字才知道自己在裝哪一顆。
 * 現在每筆條目自己帶一張，畫面只負責把網址指到 `/assets/marketplace-icons/<id>.png`，
 * 「有沒有圖示、沒有就退回類型圖」全部由路由決定（見 `services/marketplace-icons.ts`）。
 *
 * 這一支測試守的是**畫出來的網址**：兩顆同類型 Cube 的圖示來源必須不同，而且
 * 不能退回去用一張共用的類型圖。
 */

import { describe, expect, test } from "bun:test";
import type { CubeVersionRecord, MarketplaceCubeEntry, SessionUser } from "@aicubes/shared";
import { adminCubesPage, adminMarketplacePage } from "./admin";
import { fallbackIconForEntry, fallbackIconName, isPng } from "../services/marketplace-icons";

const USER: SessionUser = {
  id: "u-test",
  email: "test@example.com",
  displayName: "測試",
  role: "system_admin",
  status: "active",
  workspaceId: null,
  workspaceSlug: null,
};

function entry(patch: Partial<MarketplaceCubeEntry> & { id: string }): MarketplaceCubeEntry {
  return {
    name: patch.id,
    version: "1.0.0",
    type: "ai-cube",
    kind: "cube",
    ...patch,
  } as MarketplaceCubeEntry;
}

function page(entries: MarketplaceCubeEntry[]): string {
  return adminMarketplacePage({
    user: USER,
    available: true,
    entries,
    installedRefs: [],
  });
}

/** 最小的合法 PNG 檔頭（只有 8 bytes 的 signature，用來測 `isPng`）。 */
const PNG_HEAD = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);

describe("市集卡片：每筆條目自己的圖示", () => {
  test("卡片圖示指向該條目的圖示網址，不是共用類型圖", () => {
    const html = page([
      entry({ id: "official.db.mariadb", name: "MariaDB 資料庫", type: "db-cube" }),
    ]);
    expect(html).toContain('src="/assets/marketplace-icons/official.db.mariadb.png"');
    expect(html).not.toContain('src="/assets/icons/database.png"');
  });

  test("兩顆同類型 Cube 的圖示來源不同（MariaDB ≠ SQLite）", () => {
    const html = page([
      entry({ id: "official.db.mariadb", name: "MariaDB 資料庫", type: "db-cube" }),
      entry({ id: "official.db.sqlite", name: "SQLite 資料庫", type: "db-cube" }),
    ]);
    expect(html).toContain("/assets/marketplace-icons/official.db.mariadb.png");
    expect(html).toContain("/assets/marketplace-icons/official.db.sqlite.png");
  });

  test("插槽與 Skill 也走同一套（不是只有 Cube 有圖示）", () => {
    const html = page([
      entry({ id: "official.slot.audit", name: "稽核插槽", type: "slot", kind: "slot" }),
      entry({ id: "skill.json-output", name: "JSON 輸出", type: "skill", kind: "skill" }),
    ]);
    expect(html).toContain("/assets/marketplace-icons/official.slot.audit.png");
    expect(html).toContain("/assets/marketplace-icons/skill.json-output.png");
  });
});

describe("Cube 資源庫：安裝後的圖示從自己的套件讀", () => {
  function version(patch: Partial<CubeVersionRecord> = {}): CubeVersionRecord {
    return {
      id: "cv_official_mariadb_1_2_0",
      cubeId: "official.db.mariadb",
      version: "1.2.0",
      type: "db-cube",
      name: "MariaDB 資料庫",
      manifest: { icon: "icon.png" } as CubeVersionRecord["manifest"],
      zipPath: "/tmp/x.zip",
      checksum: "0".repeat(64),
      sizeBytes: 1024,
      status: "published",
      publishedAt: Date.now(),
      createdAt: Date.now(),
      ...patch,
    };
  }

  test("清單左側是該版本的圖示端點", () => {
    const html = adminCubesPage({ user: USER, versions: [version()], installed: [] });
    expect(html).toContain('src="/assets/cubes/cv_official_mariadb_1_2_0/icon"');
  });
});

describe("後備圖示（沒有任何自己圖示的資源）", () => {
  test("Cube 依類型、插槽依 key，未知類型退回 slot", () => {
    expect(fallbackIconName("db-cube")).toBe("database");
    expect(fallbackIconName("ai-cube")).toBe("ai");
    expect(fallbackIconName("skill")).toBe("skill");
    expect(fallbackIconName("weird-cube")).toBe("slot");

    expect(
      fallbackIconForEntry(entry({ id: "official.slot.db", type: "slot", kind: "slot" })),
    ).toBe("database");
    expect(
      fallbackIconForEntry(entry({ id: "official.slot.unknown", type: "slot", kind: "slot" })),
    ).toBe("slot");
  });

  test("isPng 只看內容：檔頭不對、太小、太大都不算", () => {
    expect(isPng(PNG_HEAD)).toBe(true);
    expect(isPng(new Uint8Array([0x3c, 0x73, 0x76, 0x67]))).toBe(false);
    expect(isPng(new Uint8Array())).toBe(false);
    expect(isPng(null)).toBe(false);
    const tooBig = new Uint8Array(64 * 1024 + 1);
    tooBig.set(PNG_HEAD);
    expect(isPng(tooBig)).toBe(false);
  });
});
