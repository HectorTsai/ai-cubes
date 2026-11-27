/**
 * 官方貨架端點（`official.marketplace.local` 2.0.0）出貨前的最後一道門。
 *
 * 2.0.0 換了資料來源（`registryDir` → `shelfDir`），契約四方法不變。這支測的是
 * **平台那一側驗不到的部分**：
 *
 * 1. 讀的是貨架目錄，不是舊的 `data/marketplace`；
 * 2. **含授權的貨不端出去**——`services/shelf.ts` 的 `addToShelf()` 就不讓它進
 *    `index.json`，但 `index.json` 是可以手改的檔案，所以端點自己再擋一次
 *    （使用者 2026-11-27 的定調：貨架是可出貨清單，不能有轉賣付費商品這條路）。
 *
 * 直接載入真的 `dist/index.js`（不是替身）：這個檔案就是出貨時跑的那一份。
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { MarketplaceCubeContract } from "@aicubes/shared";

/** 專案根目錄；檔案位於 apps/ai-cubes/src/services。 */
const PROJECT_ROOT = join(import.meta.dir, "../../../..");
const CUBE_ENTRY = join(
  PROJECT_ROOT,
  "cubes",
  "official",
  "marketplace-local",
  "dist",
  "index.js",
);

/** 用真的 cube 模組開一個貨架；`config` 給什麼就代表安裝時傳什麼進去。 */
async function openShelf(
  config: Record<string, unknown>,
): Promise<MarketplaceCubeContract> {
  const mod = (await import(pathToFileURL(CUBE_ENTRY).href)) as {
    default: { create(ctx: unknown): Promise<MarketplaceCubeContract> };
  };
  return mod.default.create({
    id: "official.marketplace.local",
    config,
    log: () => {},
  });
}

let shelf: string;

beforeEach(() => {
  shelf = mkdtempSync(join(tmpdir(), "aicubes-shelf-cube-"));
  mkdirSync(join(shelf, "icons"), { recursive: true });
  writeFileSync(join(shelf, "free.cube@1.0.0.zip"), "free-1.0.0");
  writeFileSync(join(shelf, "free.cube@0.9.0.zip"), "free-0.9.0");
  writeFileSync(join(shelf, "icons", "free.cube.png"), "png");
  // 手改出來的付費商品：有授權宣告、沒有可轉售授權。
  writeFileSync(join(shelf, "paid.cube@1.0.0.zip"), "paid-1.0.0");
  writeFileSync(
    join(shelf, "index.json"),
    JSON.stringify([
      {
        id: "free.cube",
        name: "免費貨",
        version: "1.0.0",
        type: "agent-cube",
        kind: "cube",
        icon: "icons/free.cube.png",
        sizeBytes: 9,
        checksum: "x",
        file: "free.cube@1.0.0.zip",
        versions: [
          { version: "1.0.0", file: "free.cube@1.0.0.zip" },
          { version: "0.9.0", file: "free.cube@0.9.0.zip" },
        ],
      },
      {
        id: "paid.cube",
        name: "付費貨",
        version: "1.0.0",
        type: "agent-cube",
        kind: "cube",
        entitlement: { issuer: "official", required: true },
        file: "paid.cube@1.0.0.zip",
        versions: [{ version: "1.0.0", file: "paid.cube@1.0.0.zip" }],
      },
    ]),
  );
});

afterEach(() => {
  rmSync(shelf, { recursive: true, force: true });
});

describe("official.marketplace.local 2.0.0（貨架端點）", () => {
  test("讀的是 shelfDir：清單、檔案、指定版本、圖示都來自貨架", async () => {
    const cube = await openShelf({ shelfDir: shelf });

    const entries = await cube.listCubes();
    expect(entries.map((entry) => entry.id)).toEqual(["free.cube"]);
    expect(entries[0]!.versions?.map((item) => item.version)).toEqual(["1.0.0", "0.9.0"]);

    expect(new TextDecoder().decode(await cube.fetchCube("free.cube"))).toBe("free-1.0.0");
    expect(new TextDecoder().decode(await cube.fetchCubeVersion!("free.cube", "0.9.0"))).toBe(
      "free-0.9.0",
    );
    expect(new TextDecoder().decode((await cube.fetchIcon!("free.cube"))!)).toBe("png");
  });

  test("含授權的貨不端出去：不列、不給檔、不給圖示", async () => {
    const cube = await openShelf({ shelfDir: shelf });

    const entries = await cube.listCubes();
    expect(entries.some((entry) => entry.id === "paid.cube")).toBe(false);

    // 就算知道 id 也拿不到：清單被手改時，擋在端點上才算擋住。
    await expect(cube.fetchCube("paid.cube")).rejects.toThrow(/not found on the shelf/);
    await expect(cube.fetchCubeVersion!("paid.cube", "1.0.0")).rejects.toThrow(
      /not found on the shelf/,
    );
    expect(await cube.fetchIcon!("paid.cube")).toBeNull();
  });

  test("明確可轉售（redistributable: true）的授權貨照常出貨", async () => {
    writeFileSync(
      join(shelf, "index.json"),
      JSON.stringify([
        {
          id: "resale.cube",
          name: "可轉售",
          version: "1.0.0",
          type: "agent-cube",
          kind: "cube",
          entitlement: { required: true, redistributable: true },
          file: "resale.cube@1.0.0.zip",
          versions: [{ version: "1.0.0", file: "resale.cube@1.0.0.zip" }],
        },
      ]),
    );
    writeFileSync(join(shelf, "resale.cube@1.0.0.zip"), "resale");

    const cube = await openShelf({ shelfDir: shelf });
    expect((await cube.listCubes()).map((entry) => entry.id)).toEqual(["resale.cube"]);
    expect(new TextDecoder().decode(await cube.fetchCube("resale.cube"))).toBe("resale");
  });

  test("安裝裡殘留的 `registryDir` 不會讓貨架整片空掉", async () => {
    // 換版時平台合出來的設定是 `{...defaultConfig, ...installation.config}` —— 舊版留下的
    // 鍵不會被清掉，所以同一份 config 裡可能同時有 registryDir 與 shelfDir。shelfDir 要贏。
    const cube = await openShelf({ registryDir: "/nonexistent/marketplace", shelfDir: shelf });
    expect((await cube.listCubes()).map((entry) => entry.id)).toEqual(["free.cube"]);
  });

  test("貨架空著（全部下架）是合法狀態，不是錯誤", async () => {
    writeFileSync(join(shelf, "index.json"), "[]");
    const cube = await openShelf({ shelfDir: shelf });
    expect(await cube.listCubes()).toEqual([]);
  });
});
