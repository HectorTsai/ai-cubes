/**
 * 市集下載驗 checksum（規格 §4〈抓元件〉：上線只是一份目錄，檔案要對得上清單）。
 *
 * 為什麼要驗：上線最常見的長相是**內網 nginx 掛的一份靜態目錄**（`http://`），
 * 那種目錄誰有寫入權就是誰說了算；TLS 只保證「連到的那台是誰」，不保證那份
 * zip 還是上線當初給的那一份。清單本來就帶 `checksum`（出向端點會寫），
 * 收的人不對一次就等於白給。
 *
 * 四件事要釘住：
 * 1. 相符 → 裝進去，結果標 `verified`；
 * 2. 不符 → **丟錯且什麼都不寫**（不留半成品）；
 * 3. 清單沒給 → 照裝，但結果標 `missing`（畫面要把「沒得驗」講出來）；
 * 4. 指定舊版時拿的是 `versions[]` 那一筆，**不是** `entry.checksum`（那是目前
 *    版本的雜湊，拿它比舊版必定不符）。
 */

import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  ensureDirs,
  getCubeVersionByRef,
  getSkillBySlug,
  openStore,
  resolvePaths,
} from "@aicubes/kernel";
import type { PlatformStore } from "@aicubes/kernel";
import type { MarketplaceCubeEntry } from "@aicubes/shared";
import type { AppConfig, Deps } from "../config";
import { testDeps } from "./test-support";
import { downloadMarketplaceEntry } from "./marketplace";
import type { LoadedMarketplace } from "./marketplace";
import { readShelfIndex } from "./shelf";

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function envelope(kind: "skill" | "assistant", payload: Record<string, unknown>): Uint8Array {
  return new TextEncoder().encode(JSON.stringify({ schemaVersion: "1.0", kind, payload }));
}

const SKILL = (content: string) => ({
  slug: "tone-formal",
  name: "正式語氣",
  description: "以正式、專業的繁體中文回覆。",
  content,
  enabled: true,
});

function skillEntry(overrides: Partial<MarketplaceCubeEntry> = {}): MarketplaceCubeEntry {
  return {
    id: "skill.tone-formal",
    name: "正式語氣",
    version: "1.0.0",
    type: "skill",
    kind: "skill",
    ...overrides,
  } as MarketplaceCubeEntry;
}

/** 只回一份檔案的假市集；`calls` 讓「有沒有真的去抓」看得出來。 */
function fakeMarketplace(
  entries: MarketplaceCubeEntry[],
  files: Record<string, Uint8Array>,
  versionFiles: Record<string, Uint8Array> = {},
): LoadedMarketplace & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    installation: null,
    source: "upline",
    key: "test-marketplace",
    cube: {
      listCubes: async () => entries,
      fetchCube: async (id: string) => {
        calls.push(`fetchCube:${id}`);
        const file = files[id];
        if (!file) throw new Error(`市集沒有 ${id}`);
        return file;
      },
      fetchCubeVersion: async (id: string, version: string) => {
        calls.push(`fetchCubeVersion:${id}@${version}`);
        const file = versionFiles[`${id}@${version}`];
        if (!file) throw new Error(`市集沒有 ${id}@${version}`);
        return file;
      },
    },
  };
}

describe("市集下載驗 checksum", () => {
  let root: string;
  let store: PlatformStore;
  let deps: Deps;

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), "aicubes-marketplace-checksum-"));
    const paths = resolvePaths(root);
    ensureDirs(paths);
    store = await openStore(paths.systemDb);
    deps = testDeps(store, { paths } as unknown as AppConfig);
  });

  afterEach(async () => {
    await store.close();
    rmSync(root, { recursive: true, force: true });
  });

  test("相符：裝進去，結果是 verified", async () => {
    const bytes = envelope("skill", SKILL("第一版"));
    const market = fakeMarketplace([skillEntry({ checksum: sha256(bytes) })], {
      "skill.tone-formal": bytes,
    });

    const result = await downloadMarketplaceEntry(deps, market, skillEntry({ checksum: sha256(bytes) }));

    expect(result.checksum).toBe("verified");
    expect((await getSkillBySlug(store, "tone-formal"))?.content).toBe("第一版");
  });

  test("不符：丟 marketplace.checksum_mismatch，資源庫與貨架都不留東西", async () => {
    const bytes = envelope("skill", SKILL("被換過的內容"));
    const entry = skillEntry({ checksum: sha256(envelope("skill", SKILL("原本的內容"))) });
    const market = fakeMarketplace([entry], { "skill.tone-formal": bytes });

    await expect(downloadMarketplaceEntry(deps, market, entry)).rejects.toMatchObject({
      code: "marketplace.checksum_mismatch",
      status: 502,
    });
    expect(await getSkillBySlug(store, "tone-formal")).toBeNull();
    expect(readShelfIndex(deps)).toHaveLength(0);
  });

  test("清單沒給 checksum：照裝，但標成 missing（畫面要說「沒得驗」）", async () => {
    const bytes = envelope("skill", SKILL("舊市集沒有雜湊"));
    const market = fakeMarketplace([skillEntry()], { "skill.tone-formal": bytes });

    const result = await downloadMarketplaceEntry(deps, market, skillEntry());

    expect(result.checksum).toBe("missing");
    expect(await getSkillBySlug(store, "tone-formal")).not.toBeNull();
  });

  test("指定舊版：比的是 versions[] 那一筆，不是目前版本的 checksum", async () => {
    const v1 = envelope("skill", SKILL("舊版"));
    const v2 = envelope("skill", SKILL("新版"));
    const entry = skillEntry({
      version: "2.0.0",
      checksum: sha256(v2),
      versions: [
        { version: "2.0.0", checksum: sha256(v2) },
        { version: "1.0.0", checksum: sha256(v1) },
      ],
    });
    const market = fakeMarketplace([entry], {}, { "skill.tone-formal@1.0.0": v1 });

    const result = await downloadMarketplaceEntry(deps, market, entry, undefined, {
      version: "1.0.0",
    });

    expect(result.checksum).toBe("verified");
    expect(result.version).toBe("1.0.0");
  });

  test("指定舊版但那一版沒有 checksum：是 missing，不是不符", async () => {
    const v1 = envelope("skill", SKILL("舊版"));
    const v2 = envelope("skill", SKILL("新版"));
    const entry = skillEntry({
      version: "2.0.0",
      checksum: sha256(v2),
      versions: [{ version: "2.0.0", checksum: sha256(v2) }, { version: "1.0.0" }],
    });
    const market = fakeMarketplace([entry], {}, { "skill.tone-formal@1.0.0": v1 });

    const result = await downloadMarketplaceEntry(deps, market, entry, undefined, {
      version: "1.0.0",
    });

    expect(result.checksum).toBe("missing");
  });

  test("Cube 版本已經在庫裡：不抓、不驗，標成 not_fetched", async () => {
    const zip = new Uint8Array([0x50, 0x4b, 0x03, 0x04]);
    const entry = {
      id: "demo.checksum.cube",
      name: "Checksum Cube",
      version: "1.0.0",
      type: "db-cube",
      checksum: "0".repeat(64),
    } as unknown as MarketplaceCubeEntry;
    const market = fakeMarketplace([entry], { "demo.checksum.cube": zip });

    // 先手動塞一筆同版本的紀錄（模擬「已經下載過」）。
    await store.run(
      `INSERT INTO cube_versions
         (id, cube_id, version, type, name, manifest_json, zip_path, checksum, size_bytes, status, published_at, created_at)
       VALUES ('cv_seed', 'demo.checksum.cube', '1.0.0', 'db-cube', 'Checksum Cube', '{}', '/tmp/x.zip', '', 0, 'published', ?, ?)`,
      Date.now(),
      Date.now(),
    );

    const result = await downloadMarketplaceEntry(deps, market, entry);

    expect(result.created).toBe(false);
    expect(result.checksum).toBe("not_fetched");
    expect(market.calls).toHaveLength(0);
    expect(await getCubeVersionByRef(store, "demo.checksum.cube", "1.0.0")).not.toBeNull();
  });
});
