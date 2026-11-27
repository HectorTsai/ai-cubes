/**
 * 上線清單的暫存（`services/upline-cache.ts`，規格 §4〈存放〉的 `data/cache/upline/`）。
 *
 * 要釘住的行為只有三條，但每一條都很容易在「順手加個快取」時弄反：
 *
 * 1. 五分鐘內不重抓（不然暫存只是多一層）；
 * 2. 上線連不上時**退回上次的清單，並講出「這是幾分鐘前的」**（不能假裝是新的）；
 * 3. 下載前一定重抓（`fresh: true`）—— 舊清單說某一版還在，不代表上線還有。
 */

import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { ensureDirs, resolvePaths } from "@aicubes/kernel";
import type { MarketplaceCubeEntry } from "@aicubes/shared";
import type { AppConfig, Deps } from "../config";
import { listUplineEntries, UPLINE_CACHE_TTL_MS } from "./upline-cache";
import type { LoadedMarketplace } from "./marketplace";

const ENTRY: MarketplaceCubeEntry = {
  id: "official.slot.agent",
  name: "AI 插槽",
  version: "1.1.0",
  type: "slot",
  kind: "slot",
} as MarketplaceCubeEntry;

function fakeUpline(): LoadedMarketplace & { calls: number } {
  const market = {
    calls: 0,
    installation: null,
    source: "upline" as const,
    key: "official.upline.http@1.1.0",
    cube: {
      listCubes: async () => {
        market.calls += 1;
        return [ENTRY];
      },
      fetchCube: async () => new Uint8Array(),
    },
  };
  return market;
}

/** 上線掛掉：`listCubes()` 直接丟（連不上、或是回了怪東西）。 */
function brokenUpline(key = "official.upline.http@1.1.0"): LoadedMarketplace {
  return {
    installation: null,
    source: "upline",
    key,
    cube: {
      listCubes: async () => {
        throw new Error("連不上上線（ECONNREFUSED）");
      },
      fetchCube: async () => new Uint8Array(),
    },
  };
}

/** 把暫存的時間往回撥到 TTL 之外（模擬「上次抓是很久以前」）。 */
function ageCache(deps: Deps, key: string): void {
  const file = join(deps.config.paths.uplineCacheDir, `${key}.json`);
  const saved = JSON.parse(readFileSync(file, "utf8")) as { entries: unknown; savedAt: number };
  saved.savedAt = Date.now() - UPLINE_CACHE_TTL_MS - 1000;
  writeFileSync(file, JSON.stringify(saved));
}

describe("上線清單暫存", () => {
  let root: string;
  let deps: Deps;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "aicubes-upline-cache-"));
    const paths = resolvePaths(root);
    ensureDirs(paths);
    deps = { config: { paths } } as unknown as Deps;
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  test("第一次抓完就落地；五分鐘內不再問上線", async () => {
    const upline = fakeUpline();
    const first = await listUplineEntries(deps, upline);
    expect(first.source).toBe("upline");
    expect(first.entries).toHaveLength(1);
    expect(existsSync(join(deps.config.paths.uplineCacheDir, "official.upline.http@1.1.0.json"))).toBe(
      true,
    );

    const second = await listUplineEntries(deps, upline);
    expect(second.source).toBe("cache");
    expect(second.warning).toBeUndefined();
    expect(second.entries[0]!.id).toBe("official.slot.agent");
    expect(upline.calls).toBe(1);
  });

  test("暫存過期就重抓", async () => {
    const upline = fakeUpline();
    await listUplineEntries(deps, upline);
    ageCache(deps, "official.upline.http@1.1.0");

    const again = await listUplineEntries(deps, upline);
    expect(again.source).toBe("upline");
    expect(upline.calls).toBe(2);
  });

  test("上線連不上：退回暫存並帶 warning（不能假裝是新的）", async () => {
    await listUplineEntries(deps, fakeUpline());
    // 暫存還新鮮時根本不會連上線，也就沒機會發現它斷了 —— 要先把時間撥過 TTL。
    ageCache(deps, "official.upline.http@1.1.0");

    const listing = await listUplineEntries(deps, brokenUpline());

    expect(listing.source).toBe("cache");
    expect(listing.entries).toHaveLength(1);
    expect(listing.warning ?? "").toContain("上線現在連不上");
    expect(listing.warning ?? "").toMatch(/分鐘前|小時前|剛剛/);
  });

  test("上線連不上又沒有暫存：直接丟（頁面要說得出原因）", async () => {
    await expect(listUplineEntries(deps, brokenUpline())).rejects.toThrow("連不上上線");
  });

  test("下載前一定重抓：有暫存也不退回", async () => {
    await listUplineEntries(deps, fakeUpline());
    ageCache(deps, "official.upline.http@1.1.0");

    await expect(listUplineEntries(deps, brokenUpline(), { fresh: true })).rejects.toThrow(
      "連不上上線",
    );
  });

  test("上線換一顆（key 不同）：不沿用舊的暫存", async () => {
    await listUplineEntries(deps, fakeUpline());

    const other = brokenUpline("official.upline.http@2.0.0");
    await expect(listUplineEntries(deps, other)).rejects.toThrow("連不上上線");

    const otherUpline = { ...fakeUpline(), key: "official.upline.http@2.0.0" };
    const listing = await listUplineEntries(deps, otherUpline);
    expect(listing.source).toBe("upline");
  });
});
