/**
 * 排程工作的 dispatcher（`services/schedule-jobs.ts`）。
 *
 * 這組測試盯的是「可擴充」這件事本身：
 *
 * 1. `target` 的 `<slot>.<action>` 格式解析（太寬會把錯字當工作，太窄會擋掉
 *    未來的工作）。
 * 2. 插槽動作的路徑真的會**載入那個插槽的 cube、呼叫 `run()`、關掉它** ——
 *    加一種新工作不必改平台程式，這條路徑就必須是活的。
 * 3. 插槽沒綁定、cube 沒有 `run()` 時要給出可讀的結果，而不是炸掉整批排程。
 *
 * 測試用一顆臨時的小 cube（`worker` 插槽）：它在 `run()` 時寫一個 marker 檔，
 * 所以我們驗的是「真的有呼叫到」，不是「程式沒拋錯」。
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  deriveSubkey,
  ensureDirs,
  getMasterKey,
  installSlot,
  openStore,
  resolvePaths,
  setBinding,
} from "@aicubes/kernel";
import type { PlatformStore } from "@aicubes/kernel";
import { installCubeFromDir } from "@aicubes/cube-loader";
import type { AppConfig, Deps } from "../config";
import { ensureSystemInstallation } from "./bootstrap";
import { isKnownTarget, runScheduledJob, splitTarget } from "./schedule-jobs";
import { bindSystemSlot, seedSystemWorkspace } from "./test-support";

describe("splitTarget", () => {
  test("拆成插槽與動作", () => {
    expect(splitTarget("worker.scan")).toEqual({ slot: "worker", action: "scan" });
  });

  test("action 可以再帶點（插槽不行）", () => {
    expect(splitTarget("audit.purge.expired")).toEqual({ slot: "audit", action: "purge.expired" });
  });

  test("沒有點、只有頭或只有尾都不合法", () => {
    for (const bad of ["scan", ".scan", "worker.", ""]) {
      expect(splitTarget(bad)).toBeNull();
    }
  });

  test("平台維護動作也算認得的 target", () => {
    expect(isKnownTarget("storage.cleanup")).toBe(true);
    expect(isKnownTarget("audit.purge")).toBe(true);
    expect(isKnownTarget("worker.scan")).toBe(true);
    expect(isKnownTarget("nope")).toBe(false);
  });
});

/** 寫一顆最小的 cube（只為了被排程叫用）。 */
function writeWorkerCube(dir: string, withRun: boolean, id = "test.worker"): void {
  mkdirSync(join(dir, "dist"), { recursive: true });
  writeFileSync(
    join(dir, "cube.json"),
    `${JSON.stringify(
      {
        schemaVersion: "1.0",
        id,
        name: "測試工作",
        nameEn: "test-worker-cube",
        version: "1.0.0",
        type: "worker-cube",
        apiVersion: "^1.0.0",
        runtime: "inline",
        entry: "dist/index.js",
        provides: [{ capability: "worker.job", version: "1.0" }],
        requires: [],
        permissions: [],
        secrets: [],
        limits: { timeoutMs: 5000, maxConcurrency: 1, memoryMb: 16 },
        owner: "test",
        license: "internal",
        description: "排程測試用的 cube。",
        defaultConfig: {},
      },
      null,
      2,
    )}\n`,
  );
  writeFileSync(
    join(dir, "dist", "index.js"),
    withRun
      ? `export default {
  async create(ctx) {
    const marker = ctx.config.marker;
    return {
      async run(action, payload) {
        const { writeFileSync } = await import("node:fs");
        writeFileSync(marker, JSON.stringify({ action, payload }));
        return { summary: "掃描完成" };
      },
      async close() {},
    };
  },
};
`
      : `export default {
  async create() {
    return { async close() {} };
  },
};
`,
  );
}

describe("runScheduledJob：插槽動作路徑", () => {
  let root: string;
  let store: PlatformStore;
  let deps: Deps;
  let marker: string;

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "aicubes-schedule-"));
    const paths = resolvePaths(root);
    ensureDirs(paths);
    const masterKey = getMasterKey(paths.masterKeyFile);
    store = await openStore(paths.systemDb);
    deps = {
      store,
      config: {
        port: 0,
        hostname: "127.0.0.1",
        publicUrl: "http://localhost:7000",
        internalPort: 0,
        nodeId: "test",
        paths,
        masterKey,
        apiKeyPepper: deriveSubkey(masterKey, "api-key-pepper"),
        masterKeyFile: paths.masterKeyFile,
      } as AppConfig,
    };
    marker = join(root, "ran.json");

    // 插槽定義：選配插槽（`core: false`），型別 worker-cube。
    await installSlot(store, {
      resourceId: "test.slot.worker",
      version: "1.0.0",
      definition: {
        key: "worker",
        name: "測試插槽",
        nameEn: "worker-slot",
        hint: "",
        cubeType: "worker-cube",
        core: false,
        inheritable: false,
        place: "rack",
        capabilities: [{ capability: "worker.job", version: "^1.0" }],
        extraLinks: [],
      },
    });
    // 再一個插槽，綁的 cube 沒有 run()，用來驗「不支援排程動作」。
    await installSlot(store, {
      resourceId: "test.slot.silent",
      version: "1.0.0",
      definition: {
        key: "silent",
        name: "安靜插槽",
        nameEn: "silent-slot",
        hint: "",
        cubeType: "worker-cube",
        core: false,
        inheritable: false,
        place: "rack",
        capabilities: [{ capability: "worker.job", version: "^1.0" }],
        extraLinks: [],
      },
    });

    // 先寫好來源目錄再安裝：installCubeFromDir 會打包整個目錄。
    writeWorkerCube(join(root, "src-run"), true);
    writeWorkerCube(join(root, "src-silent"), false, "test.silent");
    await seedSystemWorkspace(store);
    const runVersion = await installCubeFromDir(store, paths, join(root, "src-run"));
    const silentVersion = await installCubeFromDir(store, paths, join(root, "src-silent"));

    const runInstallation = await ensureSystemInstallation(deps, runVersion, { marker });
    const silentInstallation = await ensureSystemInstallation(deps, silentVersion, {});
    await bindSystemSlot(store, {
      slot: "worker",
      installationId: runInstallation,
    });
    await bindSystemSlot(store, {
      slot: "silent",
      installationId: silentInstallation,
    });
  });

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  test("載入插槽的 cube、呼叫 run(action)，並把 payload 傳進去", async () => {
    const outcome = await runScheduledJob(deps, {
      id: "nightly-scan",
      target: "worker.scan",
      scheduledFor: 1_700_000_000_000,
    });
    expect(outcome.ok).toBe(true);
    expect(outcome.summary).toBe("掃描完成");
    const written = JSON.parse(await Bun.file(marker).text()) as {
      action: string;
      payload: { jobId: string; scheduledFor: number };
    };
    expect(written.action).toBe("scan");
    expect(written.payload.jobId).toBe("nightly-scan");
    expect(written.payload.scheduledFor).toBe(1_700_000_000_000);
  });

  test("插槽沒綁定 → 不拋錯，回一句可讀的原因", async () => {
    const outcome = await runScheduledJob(deps, {
      id: "ghost",
      target: "ghost.scan",
      scheduledFor: Date.now(),
    });
    expect(outcome.ok).toBe(false);
    expect(outcome.summary).toContain("未綁定");
  });

  test("cube 沒有 run() → 說不支援，不是失敗", async () => {
    const outcome = await runScheduledJob(deps, {
      id: "quiet",
      target: "silent.scan",
      scheduledFor: Date.now(),
    });
    expect(outcome.ok).toBe(false);
    expect(outcome.summary).toContain("不支援排程動作");
  });

  test("target 格式不對 → 不拋錯", async () => {
    const outcome = await runScheduledJob(deps, {
      id: "bad",
      target: "nope",
      scheduledFor: Date.now(),
    });
    expect(outcome.ok).toBe(false);
    expect(outcome.summary).toContain("格式");
  });

  test("已知的插槽動作不會被當成平台維護動作", async () => {
    // 只有 PLATFORM_ACTIONS 裡的那兩個會走平台路徑；其餘一律走插槽路徑。
    expect(isKnownTarget("worker.scan")).toBe(true);
    expect(existsSync(marker)).toBe(true);
  });
});
