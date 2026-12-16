/**
 * 我的貨架（`services/shelf.ts`）。
 *
 * 貨架要守住的三件事，各有一組測試：
 * 1. 種子把**官方基本貨四類**都放上去，而且每個都是 zip、再跑一次不重複；
 * 2. 含授權的商品**可以上架、但不出貨**（`isRedistributable` 只認明確可轉售）；
 * 3. 下架＝移出清單並刪檔；指定版本只拿掉那一版。
 */

import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unzipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { ensureDirs, openStore, resolvePaths } from "@aicubes/kernel";
import type { PlatformStore } from "@aicubes/kernel";
import type { AppConfig, Deps } from "../config";
import { parseAssistantPayload } from "./marketplace";
import {
  addToShelf,
  isRedistributable,
  readShelfIndex,
  removeFromShelf,
  seedShelf,
  shelfDir,
} from "./shelf";
import { testDeps } from "./test-support";

/** 專案根目錄；官方基本貨在 `cubes/official` 與 `cubes/resources/official`。檔案位於 apps/ai-cubes/src/services。 */
const PROJECT_ROOT = join(import.meta.dir, "../../../..");

describe("我的貨架", () => {
  let root: string;
  let store: PlatformStore;
  let deps: Deps;

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), "aicubes-shelf-"));
    const paths = resolvePaths(root);
    ensureDirs(paths);
    store = await openStore(paths.systemDb);
    deps = testDeps(store, { paths } as unknown as AppConfig);
  });

  afterEach(async () => {
    await store.close();
    rmSync(root, { recursive: true, force: true });
  });

  test("種入官方基本貨：四類都在、每個都是 zip、再跑一次不會重複", () => {
    const first = seedShelf(deps, { assetsRoot: PROJECT_ROOT });
    expect(first.failed).toEqual([]);
    // 38 件＝18 顆官方 Cube ＋ 16 個插槽定義 ＋ 2 個 Skill ＋ 2 個 Assistant
    // （含 coder-openai-compatible 程式碼 Cube、locale-basic 語言 Cube、
    // translation-openai-compatible 翻譯 Cube，以及 coder／translation／locale 三個插槽）。
    expect(first.added).toBe(38);

    const entries = readShelfIndex(deps);
    expect(entries).toHaveLength(38);
    expect(new Set(entries.map((entry) => entry.kind))).toEqual(
      new Set(["cube", "slot", "skill", "assistant"]),
    );

    for (const entry of entries) {
      expect(existsSync(join(shelfDir(deps), entry.file))).toBe(true);
      expect(entry.versions.some((item) => item.version === entry.version)).toBe(true);
      expect(entry.checksum).toMatch(/^[0-9a-f]{64}$/);
    }

    // cube：貨架上的 zip 就是可安裝的套件（有 cube.json）。
    const cube = entries.find((entry) => entry.kind === "cube");
    expect(cube).toBeTruthy();
    const cubeZip = unzipSync(new Uint8Array(readFileSync(join(shelfDir(deps), cube!.file))));
    expect(Object.keys(cubeZip)).toContain("cube.json");

    // slot／skill／assistant：zip 內是 `entry.json`，平台的解析器讀得懂。
    const assistant = entries.find((entry) => entry.kind === "assistant");
    expect(assistant).toBeTruthy();
    const payload = parseAssistantPayload(
      new Uint8Array(readFileSync(join(shelfDir(deps), assistant!.file))),
    );
    expect(payload.slug).toBe("basic-chat");

    const second = seedShelf(deps, { assetsRoot: PROJECT_ROOT });
    expect(second.added).toBe(0);
    expect(second.skipped).toBe(38);
    expect(readShelfIndex(deps)).toHaveLength(38);
  });

  test("含授權的商品照樣上架（買來自己用），但不出貨", () => {
    // 「上架」與「出貨」是兩件事：只有明確可轉售才出貨，其他一律可上架。
    expect(isRedistributable(undefined)).toBe(true);
    expect(isRedistributable({ required: true })).toBe(false);
    expect(isRedistributable({ required: true, redistributable: true })).toBe(true);

    // 買來的付費 Cube：留在貨架上（綁定只列貨架上的商品，擋掉等於綁不了）。
    const paid = addToShelf(deps, {
      kind: "cube",
      id: "paid.cube",
      name: "付費 Cube",
      version: "1.0.0",
      type: "db-cube",
      entitlement: { issuer: "official", required: true },
      bytes: new Uint8Array([1, 2, 3]),
      origin: "import",
    });
    expect(paid.entry.entitlement?.required).toBe(true);
    expect(existsSync(join(shelfDir(deps), "paid.cube@1.0.0.zip"))).toBe(true);

    const resale = addToShelf(deps, {
      kind: "cube",
      id: "resale.cube",
      name: "可轉售 Cube",
      version: "1.0.0",
      type: "db-cube",
      entitlement: { issuer: "official", required: true, redistributable: true },
      bytes: new Uint8Array([4, 5, 6]),
      origin: "marketplace",
    });
    expect(resale.entry.origin).toBe("marketplace");

    const entries = readShelfIndex(deps);
    expect(entries).toHaveLength(2);
    expect(entries.map((entry) => isRedistributable(entry.entitlement))).toEqual([false, true]);
  });

  test("商品的 id／版本會變成檔名：不安全的一律拒絕，不寫到貨架外面", () => {
    for (const id of ["../escape", "a/b", ".hidden", ""]) {
      expect(() =>
        addToShelf(deps, {
          kind: "cube",
          id,
          name: "壞掉",
          version: "1.0.0",
          type: "db-cube",
          bytes: new Uint8Array([1]),
        }),
      ).toThrow();
    }
    expect(() =>
      addToShelf(deps, {
        kind: "cube",
        id: "ok.cube",
        name: "壞版本",
        version: "../../evil",
        type: "db-cube",
        bytes: new Uint8Array([1]),
      }),
    ).toThrow();
    expect(readShelfIndex(deps)).toHaveLength(0);
  });

  test("下架：指定版本只拿掉那一版，省略就整個商品（檔案一起刪）", () => {
    const base = { kind: "cube" as const, id: "demo.cube", name: "示範", type: "db-cube" };
    addToShelf(deps, { ...base, version: "1.0.0", bytes: new Uint8Array([1]) });
    addToShelf(deps, { ...base, version: "2.0.0", bytes: new Uint8Array([2]) });
    expect(readShelfIndex(deps)[0].version).toBe("2.0.0");

    expect(removeFromShelf(deps, "demo.cube", "2.0.0").removed).toBe(true);
    const entry = readShelfIndex(deps)[0];
    expect(entry.version).toBe("1.0.0");
    expect(existsSync(join(shelfDir(deps), "demo.cube@2.0.0.zip"))).toBe(false);
    expect(existsSync(join(shelfDir(deps), "demo.cube@1.0.0.zip"))).toBe(true);

    expect(removeFromShelf(deps, "demo.cube").removed).toBe(true);
    expect(readShelfIndex(deps)).toHaveLength(0);
    expect(existsSync(join(shelfDir(deps), "demo.cube@1.0.0.zip"))).toBe(false);
  });

  test("貨架上沒有的商品下架＝false（呼叫端要能分辨「刪掉了」與「本來就沒有」）", () => {
    expect(removeFromShelf(deps, "not.there").removed).toBe(false);
  });

  test("種子來源指錯目錄要出聲，不是安靜地種 0 件", () => {
    // 貨架是自舉唯一的來源：這裡安靜地成功，新機開起來就是一片空白。
    const wrong = mkdtempSync(join(tmpdir(), "aicubes-not-code-root-"));
    try {
      const result = seedShelf(deps, { assetsRoot: wrong });
      expect(result.added).toBe(0);
      expect(result.failed).toHaveLength(1);
      expect(result.failed[0].message).toMatch(/找不到 cubes\//);
    } finally {
      rmSync(wrong, { recursive: true, force: true });
    }
  });
});
