/**
 * 排程引擎 v8.70：到點只入隊，不等待工作跑完。
 *
 * 這個測試直接重現使用者問的情境：「一個 3:00、一個 3:10，第一個跑了一小時，
 * 第二個會不會被卡住？」——排程引擎的 tick 必須在第一個還在跑時就返回，工作
 * 留在 queue 由 worker 的背景執行。若有人把 `await runScheduledJob()` 加回來，
 * 下面的 `Promise.race` 會失敗，而不是讓整個測試卡住。
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { configureScheduleSource, openStore } from "@aicubes/kernel";
import type { PlatformStore, ScheduleJob, ScheduleSource } from "@aicubes/kernel";
import type { Deps } from "../config";
import { startScheduleEngine } from "./schedule-engine";
import { startScheduleQueue } from "./schedule-queue";
import type { ScheduleQueueWorker } from "./schedule-queue";
import { scheduleQueueStatus } from "./schedule-queue";

let store: PlatformStore;
let deps: Deps;

beforeAll(async () => {
  store = await openStore(":memory:");
  deps = { store } as unknown as Deps;
});

afterAll(async () => {
  configureScheduleSource(null);
  await store.close();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((next) => {
    resolve = next;
  });
  return { promise, resolve };
}

async function waitFor(check: () => Promise<boolean>, label: string): Promise<void> {
  const deadline = Date.now() + 2000;
  for (;;) {
    if (await check()) return;
    if (Date.now() > deadline) throw new Error(`waitFor timeout: ${label}`);
    await Bun.sleep(2);
  }
}

/** 一個「永遠等訊號」的 promise；用來證明 tick 不等它。 */
function rejectAfter(ms: number, label: string): Promise<never> {
  return new Promise((_, reject) => {
    const timer = setTimeout(() => reject(new Error(label)), ms);
    timer.unref?.();
  });
}

describe("schedule-engine：到點入隊，不等待執行", () => {
  test("工作還在跑，tick 已返回；同一筆只進 queue 一次", async () => {
    const started = deferred<void>();
    const release = deferred<{ ok: boolean; summary: string }>();
    let worker: ScheduleQueueWorker | null = null;
    const job: ScheduleJob = {
      id: "slow-note",
      target: "worker.scan",
      scheduledFor: 1_700_000_000_000,
      priority: "high",
    };
    const source: ScheduleSource = {
      driver: "test",
      describe: async () => ({}),
      due: async () => [job],
      close: async () => {},
    };
    configureScheduleSource(source);
    worker = await startScheduleQueue(deps, {
      execute: async (next) => {
        // 平台每天會自動排一筆歷史清理（platform.queue-prune）；它不該讓
        // 這個測試以為「慢工作已經開始了」。只讓真正的 slow-note 用 gate。
        if (next.id !== "slow-note") return { ok: true, summary: "背景整理" };
        started.resolve();
        return release.promise;
      },
    });
    const engine = startScheduleEngine(deps, { initialTick: false, tickMs: 1_000_000 });
    try {
      // 引擎自己只入隊；若它又 await 工作，這裡會 timeout 而不是一直掛著。
      await Promise.race([engine.tick(Date.now()), rejectAfter(500, "tick 被工作卡住了")]);
      await started.promise;

      const status = await scheduleQueueStatus(store);
      expect(status.high.running).toBe(1);
      expect(status.high.queued).toBe(0);

      // 同一批再送一次（模擬重開機 runOnStart 又看到同一天）：主鍵去重。
      await Promise.race([engine.tick(Date.now() + 1_000), rejectAfter(500, "第二個 tick 被卡住")]);
      const rows = await store.all<{ count: number }>(
        "SELECT COUNT(*) AS count FROM schedule_queue WHERE schedule_id = 'slow-note'",
      );
      expect(rows[0].count).toBe(1);

      release.resolve({ ok: true, summary: "done" });
      await waitFor(async () => (await scheduleQueueStatus(store)).high.succeeded === 1, "工作完成");
    } finally {
      release.resolve({ ok: true, summary: "測試清理" });
      engine.stop();
      worker.stop();
      configureScheduleSource(null);
    }
  });
});
