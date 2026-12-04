/**
 * `services/cube-settings.ts` 的測試：把 cube 的 `probe()`／`options()` 當黑箱。
 *
 * 這裡刻意用**真的檔案**（暫存目錄裡的一顆假 cube）而不是 mock import：
 * 這支服務的風險就在「路徑怎麼拼、入口怎麼載、逾時怎麼收」，全部 mock 掉就什麼都沒驗到。
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { ensureDirs, openStore, resolvePaths } from "@aicubes/kernel";
import type { InstallationView, PlatformStore } from "@aicubes/kernel";
import type { AppConfig, Deps } from "../config";
import { runCubeOptions, runCubeProbe, settingsCapabilities } from "./cube-settings";
import { testDeps } from "./test-support";

const ENTRY = "dist/index.js";

/** 一顆只為了測試存在的 cube：行為全部由檔案內容決定。 */
function writeCube(cubesDir: string, body: string, cubeId = "test.stub", version = "1.0.0"): void {
  const dir = join(cubesDir, cubeId, version, "dist");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "index.js"), body, "utf8");
}

function installation(
  input: { cubeId?: string; version?: string; entry?: string; timeoutMs?: number } = {},
): InstallationView {
  const cubeId = input.cubeId ?? "test.stub";
  const version = input.version ?? "1.0.0";
  return {
    id: "inst_test",
    cubeVersionId: `cv_${cubeId}_${version}`,
    config: { host: "127.0.0.1" },
    status: "active",
    isolationLevel: "worker",
    version: {
      id: `cv_${cubeId}_${version}`,
      cubeId,
      version,
      type: "db-cube",
      name: "Stub",
      manifest: {
        schemaVersion: "1.0",
        id: cubeId,
        name: "Stub",
        version,
        type: "db-cube",
        apiVersion: "^1.0.0",
        runtime: "worker",
        entry: input.entry ?? ENTRY,
        limits: { timeoutMs: input.timeoutMs ?? 5000, maxConcurrency: 1, memoryMb: 32 },
        permissions: [],
        provides: [],
        requires: [],
      },
      // 其餘欄位這支服務用不到，測試不鋪。
    } as never,
  } as InstallationView;
}

describe("cube-settings", () => {
  let root: string;
  let cubesDir: string;
  let store: PlatformStore;
  let deps: Deps;

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), "aicubes-cube-settings-"));
    const paths = resolvePaths(root);
    ensureDirs(paths);
    cubesDir = paths.cubesDir;
    store = await openStore(paths.systemDb);
    deps = testDeps(store, { paths } as unknown as AppConfig);
  });

  afterEach(async () => {
    await store.close();
    rmSync(root, { recursive: true, force: true });
  });

  test("probe 成功時帶回訊息與 details", async () => {
    writeCube(
      cubesDir,
      `export default {
        async probe(ctx) {
          return {
            ok: true,
            message: "連線成功",
            details: [
              { label: "伺服器", value: "MariaDB 11.8" },
              { label: "資料庫", value: ctx.config.host },
            ],
          };
        },
      };`,
    );
    const result = await runCubeProbe(deps, installation(), { config: { host: "db.local" }, secrets: {} });
    expect(result.ok).toBe(true);
    expect(result.message).toBe("連線成功");
    expect(result.details).toEqual([
      { label: "伺服器", value: "MariaDB 11.8" },
      { label: "資料庫", value: "db.local" },
    ]);
    expect(result.followUp).toBeNull();
  });

  test("probe 失敗時把 followUp 整理成畫面能畫的形狀", async () => {
    writeCube(
      cubesDir,
      `export default {
        async probe() {
          return {
            ok: false,
            reason: "找不到資料庫「a」",
            followUp: {
              name: "createDatabase",
              question: "要建立嗎？",
              confirmLabel: "建立資料庫 a",
              payload: { database: "a" },
            },
          };
        },
      };`,
    );
    const result = await runCubeProbe(deps, installation(), { config: {}, secrets: {} });
    expect(result.ok).toBe(false);
    expect(result.message).toBe("找不到資料庫「a」");
    expect(result.followUp).toEqual({
      label: "建立資料庫 a",
      name: "createDatabase",
      payload: { database: "a" },
      question: "要建立嗎？",
    });
  });

  test("probe 丟例外時翻成一句話，不是 500", async () => {
    writeCube(cubesDir, `export default { probe() { throw new Error("boom"); } };`);
    const result = await runCubeProbe(deps, installation(), { config: {}, secrets: {} });
    expect(result.ok).toBe(false);
    expect(result.message).toBe("boom");
    expect(result.followUp).toBeNull();
  });

  test("probe 逾時會中止並回報逾時（不會把請求拖著）", async () => {
    writeCube(cubesDir, `export default { probe() { return new Promise(() => {}); } };`);
    const started = Date.now();
    const result = await runCubeProbe(deps, installation({ timeoutMs: 80 }), { config: {}, secrets: {} });
    expect(result.ok).toBe(false);
    expect(result.message).toContain("逾時");
    expect(Date.now() - started).toBeLessThan(2000);
  });

  test("cube 沒有 probe() 時說清楚，而不是假裝成功", async () => {
    writeCube(cubesDir, `export default { async options() { return []; } };`);
    const result = await runCubeProbe(deps, installation(), { config: {}, secrets: {} });
    expect(result.ok).toBe(false);
    expect(result.message).toContain("沒有提供設定測試");
  });

  test("options 把值一律轉成字串（數字型選項也塞得回表單）", async () => {
    writeCube(
      cubesDir,
      `export default {
        async options(ctx, source) {
          return [
            { value: 100, label: "一百" },
            { value: "two" },
            { value: "" },
          ];
        },
      };`,
    );
    const result = await runCubeOptions(deps, installation(), { source: "databases", config: {}, secrets: {} });
    expect(result).toEqual({
      ok: true,
      options: [
        { value: "100", label: "一百" },
        { value: "two", label: "two" },
      ],
    });
  });

  test("options 回非陣列時當失敗", async () => {
    writeCube(cubesDir, `export default { options() { return { nope: true }; } };`);
    const result = await runCubeOptions(deps, installation(), { source: "x", config: {}, secrets: {} });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toContain("不是陣列");
  });

  test("入口跑到版本目錄外面會被擋下（manifest 是外部輸入）", async () => {
    const result = await runCubeProbe(deps, installation({ entry: "../../../evil.js" }), {
      config: {},
      secrets: {},
    });
    expect(result.ok).toBe(false);
    expect(result.message).toContain("不合法");
  });

  test("入口檔案不存在時說「版本沒匯入完整」", async () => {
    const result = await runCubeProbe(deps, installation({ cubeId: "missing.cube" }), {
      config: {},
      secrets: {},
    });
    expect(result.ok).toBe(false);
    expect(result.message).toContain("找不到 Cube 的入口檔案");
  });

  test("settingsCapabilities 反映模組真的有沒有那三個方法", async () => {
    writeCube(cubesDir, `export default { probe() {}, options() {}, capabilities() {} };`);
    const both = await settingsCapabilities(deps, installation());
    expect(both).toEqual({ probe: true, options: true, capabilities: true });

    writeCube(cubesDir, `export default { create() {} };`, "test.plain");
    const none = await settingsCapabilities(deps, installation({ cubeId: "test.plain" }));
    expect(none).toEqual({ probe: false, options: false, capabilities: false });
  });
});
