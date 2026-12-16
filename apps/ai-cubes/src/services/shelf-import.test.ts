/**
 * 四類 zip → 我的貨架 → 資源庫（`services/shelf-import.ts`）。
 *
 * 這是使用者 2026-11-28 要的那條路：「官網或第三方下載的 zip 裝上，也應該在
 * 我的貨架裝上去」。測的是**四類都走得通**，以及三件不能忘的事：
 *
 * 1. 匯入＝上架＋安裝：貨架條目與資源庫那一筆都要出現（綁定只列貨架上的版本）；
 * 2. 含授權的 zip 可以匯入（買來自己用），但標記留著、不出貨；
 * 3. 看不懂的 zip 一個字都不寫（不留半成品）。
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { ensureDirs, getCubeVersionByRef, openStore, resolvePaths } from "@aicubes/kernel";
import type { PlatformStore } from "@aicubes/kernel";
import pack from "../../../../cubes/resources/official/skill.tone-formal.json";
import assistant from "../../../../cubes/resources/official/assistant.basic-chat.json";
import slot from "../../../../cubes/resources/official/slot.schedule.json";
import type { AppConfig, Deps } from "../config";
import { addToShelf, isRedistributable, readShelfIndex, seedShelf, shelfDir } from "./shelf";
import {
  identifyShelfZip,
  importShelfZip,
  installShelfEntries,
  installShelfEntry,
  shelfInstallState,
} from "./shelf-import";
import { testDeps } from "./test-support";
import { unzipSync } from "fflate";
import { readFileSync } from "node:fs";

const PROJECT_ROOT = join(import.meta.dir, "../../../..");

function jsonBytes(value: unknown): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(value));
}

/** 一個合法的 Cube 套件（inline runtime，不需要 entry 檔）。 */
function cubeZip(overrides: Record<string, unknown> = {}): Uint8Array {
  const manifest = {
    schemaVersion: "1.0",
    id: "demo.shelf.cube",
    name: "貨架示範 Cube",
    version: "1.0.0",
    type: "db-cube",
    apiVersion: "^1.0",
    runtime: "inline",
    provides: [],
    requires: [],
    permissions: [],
    limits: { timeoutMs: 1000, maxConcurrency: 1, memoryMb: 16 },
    description: "匯入測試用",
    ...overrides,
  };
  return new Uint8Array(
    zipSync({
      "cube.json": jsonBytes(manifest),
      "dist/index.js": new TextEncoder().encode("export default {};"),
    }),
  );
}

/** 把官方資源封套包成貨架上的 zip（`entry.json`）。 */
function envelopeZip(envelope: unknown): Uint8Array {
  return new Uint8Array(zipSync({ "entry.json": jsonBytes(envelope) }));
}

describe("四類 zip 匯入我的貨架", () => {
  let root: string;
  let store: PlatformStore;
  let deps: Deps;

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), "aicubes-shelf-import-"));
    const paths = resolvePaths(root);
    ensureDirs(paths);
    store = await openStore(paths.systemDb);
    deps = testDeps(store, { paths } as unknown as AppConfig);
  });

  afterEach(async () => {
    await store.close();
    rmSync(root, { recursive: true, force: true });
  });

  test("Cube zip：進貨架、也進資源庫（press 一次就兩邊都有）", async () => {
    const bytes = cubeZip();
    const result = await importShelfZip(deps, bytes);

    expect(result.created).toBe(true);
    expect(result.entry.id).toBe("demo.shelf.cube");
    expect(result.entry.kind).toBe("cube");
    expect(result.entry.origin).toBe("import");

    const entries = readShelfIndex(deps);
    expect(entries.map((entry) => `${entry.id}@${entry.version}`)).toEqual([
      "demo.shelf.cube@1.0.0",
    ]);
    // 貨架上的檔案就是上傳的那顆 zip（不是重打包的另一份）。
    const stored = new Uint8Array(readFileSync(join(shelfDir(deps), entries[0].file)));
    // 點號在 `toHaveProperty` 是路徑分隔，所以直接取鍵。
    expect(Object.keys(unzipSync(stored))).toContain("cube.json");

    const version = await getCubeVersionByRef(store, "demo.shelf.cube", "1.0.0");
    expect(version).not.toBeNull();
    expect(version?.status).toBe("published");
    expect(await shelfInstallState(deps, entries[0])).toEqual({ installed: "1.0.0" });
  });

  test("插槽／Skill／Assistant 的 entry.json zip 也走得通", async () => {
    await importShelfZip(deps, envelopeZip(slot));
    await importShelfZip(deps, envelopeZip(pack));
    await importShelfZip(deps, envelopeZip(assistant));

    const entries = readShelfIndex(deps);
    expect(entries.map((entry) => entry.kind).sort()).toEqual(["assistant", "skill", "slot"]);
    for (const entry of entries) {
      expect(await shelfInstallState(deps, entry)).toEqual({ installed: entry.version });
    }

    // 插槽定義真的進得了 `slots` 表（不是只有貨架）。
    const installed = await store.get<{ resource_id: string }>(
      "SELECT resource_id FROM slots WHERE resource_id = ?",
      slot.id,
    );
    expect(installed?.resource_id).toBe(slot.id);
  });

  test("含授權的 zip 可以匯入（買來自己用），但不出貨", async () => {
    const result = await importShelfZip(
      deps,
      cubeZip({ entitlement: { issuer: "official", required: true } }),
    );
    expect(result.entry.entitlement?.required).toBe(true);
    expect(isRedistributable(result.entry.entitlement)).toBe(false);
    // 可轉售的才出貨。
    expect(isRedistributable({ required: true, redistributable: true })).toBe(true);
  });

  test("同一顆 zip 再匯入一次：不重裝、只更新貨架", async () => {
    await importShelfZip(deps, cubeZip());
    const again = await importShelfZip(deps, cubeZip());
    expect(again.created).toBe(false);
    expect(again.entry.versions).toHaveLength(1);
    expect(readShelfIndex(deps)).toHaveLength(1);
  });

  test("看不懂的 zip：一個字都不寫（不留半成品）", async () => {
    const junk = new Uint8Array(zipSync({ "readme.txt": new TextEncoder().encode("hi") }));
    await expect(importShelfZip(deps, junk)).rejects.toThrow(/cube\.json 或 entry\.json/);
    expect(readShelfIndex(deps)).toHaveLength(0);
    expect(await getCubeVersionByRef(store, "demo.shelf.cube", "1.0.0")).toBeNull();

    await expect(importShelfZip(deps, new TextEncoder().encode("not a zip"))).rejects.toThrow(
      /無法解壓縮/,
    );
    expect(readShelfIndex(deps)).toHaveLength(0);
  });

  test("先認出是哪一類，才決定怎麼處理（不猜）", () => {
    expect(identifyShelfZip(cubeZip()).kind).toBe("cube");
    expect(identifyShelfZip(envelopeZip(slot)).kind).toBe("slot");
    expect(identifyShelfZip(envelopeZip(pack)).kind).toBe("skill");
    expect(identifyShelfZip(envelopeZip(assistant)).kind).toBe("assistant");
  });

  test("從貨架安裝：貨架有、資源庫沒有時按「安裝」補上", async () => {
    const result = await importShelfZip(deps, cubeZip());
    // 模擬「貨架有、庫裡被清掉」：直接把版本列刪掉。
    await store.run("DELETE FROM cube_versions WHERE cube_id = ?", "demo.shelf.cube");
    expect(await shelfInstallState(deps, result.entry)).toEqual({ installed: null });

    const installed = await installShelfEntry(
      deps,
      result.entry,
      new Uint8Array(readFileSync(join(shelfDir(deps), result.entry.file))),
    );
    expect(installed.created).toBe(true);
    expect(await shelfInstallState(deps, result.entry)).toEqual({ installed: "1.0.0" });
  });
});

/**
 * 自舉：**貨架 → 資源庫**，不經過市集。
 *
 * 使用者 2026-11-28：「部署後預設貨架就會有基本的官方 cube／slot／skill／assistant，
 * 所以也不用去官方下載了吧！setup 時貨架上已經有基本所需的商品了。所以還沒上線的
 * 新機就算沒有插槽，貨架裡應該有可以裝的」。
 *
 * 所以這組測試盯的正是那句話的兩半：種完貨架就能一次裝完（含十六個插槽定義），
 * 以及重跑不會蓋掉管理員改過的東西。
 */
describe("自舉：貨架 → 資源庫（不用去官方下載）", () => {
  let root: string;
  let store: PlatformStore;
  let deps: Deps;

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), "aicubes-shelf-bootstrap-"));
    const paths = resolvePaths(root);
    ensureDirs(paths);
    store = await openStore(paths.systemDb);
    deps = testDeps(store, { paths } as unknown as AppConfig);
  });

  afterEach(async () => {
    await store.close();
    rmSync(root, { recursive: true, force: true });
  });

  test("種完貨架就一次裝完四類：十六個插槽定義到齊、Skill／Assistant 來源是貨架", async () => {
    const seeded = seedShelf(deps, { assetsRoot: PROJECT_ROOT });
    expect(seeded.failed).toEqual([]);
    expect(seeded.added).toBeGreaterThanOrEqual(26);

    const result = await installShelfEntries(deps);
    expect(result.failed).toEqual([]);
    expect(result.skipped).toEqual([]);
    expect(result.installed).toHaveLength(seeded.added);

    // 插槽定義：沒有它們連綁定頁都畫不出來（新機「沒有插槽」的那個情境）。
    // 16 個＝六顆核心（ai／agent／embedding／systemone／policy／schedule）
    // ＋十個選配（db／store／auth／marketplace／audit／upline／downstream／coder／translation／locale）。
    const slots = await store.all<{ key: string }>("SELECT `key` FROM slots");
    expect(slots).toHaveLength(16);

    // Skill／Assistant 的來源就是貨架條目本身，不是「市集下載」。
    const skill = await store.get<{ source: string; source_version: string }>(
      "SELECT source, source_version FROM skills WHERE source = ?",
      "skill.tone-formal",
    );
    expect(skill).toEqual({ source: "skill.tone-formal", source_version: "1.1.0" });
    const assistant = await store.get<{ source: string; source_version: string }>(
      "SELECT source, source_version FROM assistants WHERE source = ?",
      "assistant.basic-chat",
    );
    expect(assistant).toEqual({ source: "assistant.basic-chat", source_version: "1.1.0" });

    // 貨架上每一件都變成資源庫裡的一筆（綁定只列貨架上的版本）。
    for (const entry of readShelfIndex(deps)) {
      expect(await shelfInstallState(deps, entry)).toEqual({ installed: entry.version });
    }
  });

  test("開機／setup 再跑一次：全部 skipped，不會重裝也不會重生版本", async () => {
    const seeded = seedShelf(deps, { assetsRoot: PROJECT_ROOT });
    await installShelfEntries(deps);

    const again = await installShelfEntries(deps);
    expect(again.installed).toEqual([]);
    expect(again.failed).toEqual([]);
    expect(again.skipped).toHaveLength(seeded.added);

    // 重跑不新增版本列（`cube_versions`／`slots` 都還是原本那些）。
    // 18 個版本＝18 顆官方 Cube（貨架上每一顆都裝進來，含程式碼 Cube、語言 Cube 與翻譯 Cube）。
    const versions = await store.get<{ n: number }>("SELECT COUNT(*) AS n FROM cube_versions");
    expect(versions?.n).toBe(18);
  });

  test("開機（missingOnly）：已裝的舊版插槽定義不換 —— 換版是管理員按的事", async () => {
    seedShelf(deps, { assetsRoot: PROJECT_ROOT });
    await installShelfEntries(deps, { kinds: ["slot"] });
    const before = await store.get<{ version: string }>(
      "SELECT version FROM slots WHERE resource_id = ?",
      slot.id,
    );
    expect(before?.version).toBe(slot.version);

    // 平台升級：貨架上出現同一個 id 的新版定義（`place` 這種東西就是這樣改的）。
    addToShelf(deps, {
      kind: "slot",
      id: slot.id,
      name: "排程插槽",
      version: "9.9.9",
      type: "slot",
      bytes: envelopeZip({ ...slot, version: "9.9.9" }),
    });

    // 開機：舊版在庫就跳過，不能默默換版（換版可能讓既有綁定失效，規格 §4.9）。
    const boot = await installShelfEntries(deps, { kinds: ["slot"], missingOnly: true });
    expect(boot.failed).toEqual([]);
    expect(boot.skipped).toContain(`${slot.id}@9.9.9`);
    expect(boot.updated).not.toContain(`${slot.id}@9.9.9`);
    const afterBoot = await store.get<{ version: string }>(
      "SELECT version FROM slots WHERE resource_id = ?",
      slot.id,
    );
    expect(afterBoot?.version).toBe(slot.version);

    // setup／管理員按「更新定義」（不帶 missingOnly）才換得掉，而且歸類成「換版」。
    const manual = await installShelfEntries(deps, { kinds: ["slot"] });
    expect(manual.updated).toContain(`${slot.id}@9.9.9`);
    const afterManual = await store.get<{ version: string }>(
      "SELECT version FROM slots WHERE resource_id = ?",
      slot.id,
    );
    expect(afterManual?.version).toBe("9.9.9");
  });

  test("管理員改過的 Skill 不會被貨架蓋回去", async () => {
    seedShelf(deps, { assetsRoot: PROJECT_ROOT });
    await installShelfEntries(deps, { kinds: ["skill"] });
    await store.run(
      "UPDATE skills SET content = ? WHERE source = ?",
      "管理員在本機改過的內容",
      "skill.tone-formal",
    );

    const again = await installShelfEntries(deps, { kinds: ["skill"] });
    expect(again.installed).toEqual([]);
    expect(again.failed).toEqual([]);
    const row = await store.get<{ content: string }>(
      "SELECT content FROM skills WHERE source = ?",
      "skill.tone-formal",
    );
    expect(row?.content).toBe("管理員在本機改過的內容");
  });

  test("貨架上的檔案不見了：只記那一筆，其餘照裝", async () => {
    const seeded = seedShelf(deps, { assetsRoot: PROJECT_ROOT });
    const victim = readShelfIndex(deps).find((entry) => entry.kind === "assistant");
    expect(victim).toBeDefined();
    rmSync(join(shelfDir(deps), victim!.file));

    const result = await installShelfEntries(deps);
    expect(result.failed.map((failure) => failure.ref)).toEqual([
      `${victim!.id}@${victim!.version}`,
    ]);
    expect(result.failed[0].message).toMatch(/貨架檔案不見了/);
    expect(result.installed).toHaveLength(seeded.added - 1);
  });

  test("只裝插槽：`kinds` 篩得掉其他三類（開機時只補插槽定義）", async () => {
    seedShelf(deps, { assetsRoot: PROJECT_ROOT });
    const result = await installShelfEntries(deps, { kinds: ["slot"] });
    expect(result.failed).toEqual([]);
    // 六顆核心＋十個選配，只有插槽這一類被裝進來。
    expect(result.installed).toHaveLength(16);
    expect(await store.all("SELECT `key` FROM slots")).toHaveLength(16);
    // 其他三類一件都沒動。
    expect(await store.all("SELECT id FROM skills")).toHaveLength(0);
    expect(await store.all("SELECT id FROM assistants")).toHaveLength(0);
  });
});
