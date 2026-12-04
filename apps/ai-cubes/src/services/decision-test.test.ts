/**
 * `services/decision-test.ts` 的測試：把「決策測試」當黑箱，只驗它對外承諾的四件事。
 *
 * 這裡用**真的檔案**（暫存目錄裡的一顆假 cube）而不是 mock import：風險就在
 * 「模組怎麼載、設定怎麼交、逾時怎麼收、答案怎麼摘要」，全部 mock 掉就什麼都沒驗到。
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { ensureDirs, openStore, resolvePaths } from "@aicubes/kernel";
import type { InstallationView, PlatformStore } from "@aicubes/kernel";
import type { AppConfig, Deps } from "../config";
import { testDeps } from "./test-support";
import {
  DECISION_TEST_SLOW_MS,
  DECISION_TEST_STEP_LABELS,
  DECISION_TEST_STEPS,
  decisionTestSupported,
  runDecisionTestStep,
} from "./decision-test";

const ENTRY = "dist/index.js";

/** 一顆假決策 cube：行為由 `ctx.config.mode` 決定（ok／fail／hang／no-decide）。 */
function writeCube(cubesDir: string, body: string): void {
  const dir = join(cubesDir, "test.decision", "1.0.0", "dist");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "index.js"), body, "utf8");
}

const OK_CUBE = `export default {
  async create(ctx) {
    return {
      async decide(req) {
        if (ctx.config.mode === "fail") throw new Error("端點連不上：測試用");
        if (ctx.config.mode === "hang") return await new Promise(function () {});
        var q = (req.questions || [])[0] || {};
        if (q.type === "noul") return [{ id: q.id, probability: 0.9375 }];
        if (q.type === "choice") return [{ id: q.id, choice: "蘋果", probabilities: { "蘋果": 0.8125 } }];
        return [{ id: q.id, score: 4 }];
      },
    };
  },
};`;

function installation(input: { timeoutMs?: number; provides?: { capability: string; version: string }[] } = {}): InstallationView {
  const version = "1.0.0";
  return {
    id: "inst_decision",
    cubeVersionId: `cv_test.decision_${version}`,
    config: {},
    status: "active",
    isolationLevel: "worker",
    version: {
      id: `cv_test.decision_${version}`,
      cubeId: "test.decision",
      version,
      type: "systemone-cube",
      name: "Stub",
      manifest: {
        schemaVersion: "1.0",
        id: "test.decision",
        name: "Stub",
        version,
        type: "systemone-cube",
        apiVersion: "^1.0.0",
        runtime: "worker",
        entry: ENTRY,
        limits: { timeoutMs: input.timeoutMs ?? 5_000, maxConcurrency: 1, memoryMb: 32 },
        permissions: [],
        provides: input.provides ?? [{ capability: "systemone.decide", version: "1.0" }],
        requires: [],
      },
    } as never,
  } as InstallationView;
}

describe("decision-test", () => {
  let root: string;
  let cubesDir: string;
  let store: PlatformStore;
  let deps: Deps;

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), "aicubes-decision-test-"));
    const paths = resolvePaths(root);
    ensureDirs(paths);
    cubesDir = paths.cubesDir;
    store = await openStore(paths.systemDb);
    deps = testDeps(store, { paths } as unknown as AppConfig);
    writeCube(cubesDir, OK_CUBE);
  });

  afterEach(async () => {
    await store.close();
    rmSync(root, { recursive: true, force: true });
  });

  test("四步的名稱與順序是畫面與訊息的共同契約", () => {
    expect(DECISION_TEST_STEPS).toEqual(["warmup", "noul", "choice", "score"]);
    for (const step of DECISION_TEST_STEPS) {
      expect(DECISION_TEST_STEP_LABELS[step].length).toBeGreaterThan(0);
    }
    // 門檻只有一份定義：3 秒。畫面用 `data-slow-ms` 帶同一份。
    expect(DECISION_TEST_SLOW_MS).toBe(3000);
  });

  test("暖機與三種題型各自回 `ok`、耗時與答案摘要", async () => {
    const warmup = await runDecisionTestStep(deps, installation(), {
      config: { mode: "ok" },
      secrets: {},
      step: "warmup",
    });
    expect(warmup.ok).toBe(true);
    expect(warmup.label).toBe(DECISION_TEST_STEP_LABELS.warmup);
    expect(warmup.answer).toContain("機率 0.93");

    const noul = await runDecisionTestStep(deps, installation(), {
      config: { mode: "ok" },
      secrets: {},
      step: "noul",
    });
    expect(noul.ok).toBe(true);
    expect(noul.answer).toContain("0.93");

    const choice = await runDecisionTestStep(deps, installation(), {
      config: { mode: "ok" },
      secrets: {},
      step: "choice",
    });
    expect(choice.ok).toBe(true);
    expect(choice.answer).toContain("蘋果");

    const score = await runDecisionTestStep(deps, installation(), {
      config: { mode: "ok" },
      secrets: {},
      step: "score",
    });
    expect(score.ok).toBe(true);
    expect(score.answer).toContain("分數 4");
    for (const outcome of [warmup, noul, choice, score]) {
      expect(outcome.ms).toBeGreaterThanOrEqual(0);
    }
  });

  test("端點失敗：把 cube 的那句話原樣帶回來（不變 500）", async () => {
    const result = await runDecisionTestStep(deps, installation(), {
      config: { mode: "fail" },
      secrets: {},
      step: "noul",
    });
    expect(result.ok).toBe(false);
    expect(result.message).toContain("端點連不上");
    expect(result.answer).toBeUndefined();
  });

  test("一題超過 manifest 的時限：回「沒有回應」並中止請求", async () => {
    const result = await runDecisionTestStep(deps, installation({ timeoutMs: 40 }), {
      config: { mode: "hang" },
      secrets: {},
      step: "noul",
    });
    expect(result.ok).toBe(false);
    expect(result.message).toContain("沒有回應");
  });

  test("cube 沒有 decide()：說清楚是「不支援測試」，不是端點壞掉", async () => {
    writeCube(cubesDir, `export default { async create() { return {}; } };`);
    const result = await runDecisionTestStep(deps, installation(), {
      config: {},
      secrets: {},
      step: "noul",
    });
    expect(result.ok).toBe(false);
    expect(result.message).toContain("decide()");
  });

  test("能力判斷看 manifest 的 provides，不看插槽 key", () => {
    expect(decisionTestSupported(installation())).toBe(true);
    expect(decisionTestSupported(installation({ provides: [] }))).toBe(false);
    expect(
      decisionTestSupported(installation({ provides: [{ capability: "ai.chat", version: "1.0" }] })),
    ).toBe(false);
  });
});
