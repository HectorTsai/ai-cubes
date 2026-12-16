/**
 * 排程佇列（`services/schedule-queue.ts`）的選擇政策與並發。
 *
 * 這裡盯的是使用者定案的那張表：
 * - 四條 queue：`system` 平台動作、`high`／`medium`／`low` 依 priority；舊資料
 *   沒有 priority 預設 medium。
 * - 高／中／低按 3:2:1 輪替（高、高、高、中、中、低），輪到空 queue 或已達
 *   自己的並發上限就跳下一條。
 * - `system` 不參與比例、不跟測試共用並發名額。
 * - 去重鍵是（schedule id, scheduledFor）；重開機時 running 改成 interrupted。
 *
 * 測試用注入的 `execute`，不真的載入插槽；那條路徑另外由 schedule-jobs 的
 * 測試盯。每個測試一個 `:memory:` 資料庫，不共用 active worker。
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { openStore } from "@aicubes/kernel";
import type { PlatformStore, ScheduleJob } from "@aicubes/kernel";
import type { Deps } from "../config";
import {
  SCHEDULE_QUEUE_PRUNE_JOB_ID,
  SCHEDULE_QUEUE_PRUNE_TARGET,
  createScheduleQueueWorker,
  enqueueDailyScheduleQueuePrune,
  enqueueScheduleJobs,
  retryScheduleQueueJob,
  scheduleQueueOf,
  scheduleQueueStatus,
} from "./schedule-queue";
import { saveScheduleQueueSettings } from "./schedule-queue-settings";
import type { ScheduledJobRunContext } from "./schedule-jobs";

let store: PlatformStore;
let deps: Deps;

beforeEach(async () => {
  store = await openStore(":memory:");
  deps = { store } as unknown as Deps;
});

afterEach(async () => {
  await store.close();
});

function job(
  id: string,
  target: string,
  priority?: "low" | "medium" | "high",
  scheduledFor = 1,
): ScheduleJob {
  return { id, target, scheduledFor, ...(priority ? { priority } : {}) };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((next) => {
    resolve = next;
  });
  return { promise, resolve };
}

/** 等 queue 跑完指定工作（worker 是背景事件驅動的，不用 sleep 猜時間）。 */
async function waitFor(check: () => Promise<boolean>, label: string): Promise<void> {
  const deadline = Date.now() + 2000;
  for (;;) {
    if (await check()) return;
    if (Date.now() > deadline) throw new Error(`waitFor timeout: ${label}`);
    await Bun.sleep(2);
  }
}

describe("scheduleQueueOf：哪個 target 進哪條 queue", () => {
  test("平台動作一律 system，不看 priority", () => {
    expect(scheduleQueueOf({ target: "audit.purge", priority: "low" })).toBe("system");
    expect(scheduleQueueOf({ target: "storage.cleanup", priority: "high" })).toBe("system");
    expect(scheduleQueueOf({ target: "schedule.prune", priority: "high" })).toBe("system");
  });

  test("插槽動作依 priority，缺值預設 medium", () => {
    expect(scheduleQueueOf({ target: "worker.scan" })).toBe("medium");
    expect(scheduleQueueOf({ target: "worker.scan", priority: "low" })).toBe("low");
    expect(scheduleQueueOf({ target: "worker.scan", priority: "medium" })).toBe("medium");
    expect(scheduleQueueOf({ target: "worker.scan", priority: "high" })).toBe("high");
  });

  test("連 <slot>.<action> 都不像的 target 不入隊", () => {
    expect(scheduleQueueOf({ target: "nope" })).toBeNull();
    expect(scheduleQueueOf({ target: ".scan" })).toBeNull();
  });
});

describe("入隊：去重、預設重要度、不合法 target", () => {
  test("同一 (schedule id, scheduledFor) 只留一列，重開機補跑不會重複", async () => {
    await enqueueScheduleJobs(deps, [
      job("same", "worker.scan", "high", 100),
      job("same", "worker.scan", "high", 100),
    ]);
    await enqueueScheduleJobs(deps, [job("same", "worker.scan", "high", 100)]);

    const rows = await store.all<{ schedule_id: string; queue: string; status: string }>(
      "SELECT schedule_id, queue, status FROM schedule_queue",
    );
    expect(rows).toEqual([{ schedule_id: "same", queue: "high", status: "queued" }]);
  });

  test("四種 queue 的映射寫進資料庫；平台動作的 priority 被忽略", async () => {
    await enqueueScheduleJobs(deps, [
      job("sys", "audit.purge", "low", 1),
      job("h", "worker.scan", "high", 2),
      job("m", "worker.scan", undefined, 3),
      job("l", "worker.scan", "low", 4),
    ]);
    const rows = await store.all<{ schedule_id: string; queue: string }>(
      "SELECT schedule_id, queue FROM schedule_queue ORDER BY scheduled_for",
    );
    expect(rows).toEqual([
      { schedule_id: "sys", queue: "system" },
      { schedule_id: "h", queue: "high" },
      { schedule_id: "m", queue: "medium" },
      { schedule_id: "l", queue: "low" },
    ]);
  });

  test("格式不對的 target 只記警告、不入隊（不會讓整批停掉）", async () => {
    await enqueueScheduleJobs(deps, [job("bad", "nope", "high", 1), job("good", "worker.scan", "high", 2)]);
    const rows = await store.all<{ schedule_id: string }>("SELECT schedule_id FROM schedule_queue");
    expect(rows.map((row) => row.schedule_id)).toEqual(["good"]);
  });

  test("一次 tick 的整批先寫入再開始挑：高、中、低有工作時，不會低級先寫進去就先跑", async () => {
    await saveScheduleQueueSettings(store, {
      system: 1,
      high: 10,
      medium: 10,
      low: 10,
      testGlobal: 1,
    });
    const order: string[] = [];
    const worker = createScheduleQueueWorker(deps, {
      execute: async (next) => {
        order.push(next.id);
        return { ok: true, summary: "ok" };
      },
    });
    await worker.recover();
    // 低級先出現在陣列（若 enqueue 每筆都 kick，低級會被先抓住）。
    await enqueueScheduleJobs(deps, [
      job("low-first", "worker.scan", "low", 1),
      job("high-second", "worker.scan", "high", 2),
    ]);
    await worker.kick();
    await waitFor(async () => {
      const status = await scheduleQueueStatus(store);
      return status.high.succeeded === 1 && status.low.succeeded === 1;
    }, "高與低都跑完");
    expect(order).toEqual(["high-second", "low-first"]);
    worker.stop();
  });
});

describe("3:2:1 輪替與空 queue 跳過", () => {
  test("高×4、中×3、低×2 的開始順序是 高高低…，輪到空 queue 直接換下一條", async () => {
    await saveScheduleQueueSettings(store, {
      system: 1,
      high: 10,
      medium: 10,
      low: 10,
      testGlobal: 1,
    });
    const order: string[] = [];
    const worker = createScheduleQueueWorker(deps, {
      execute: async (next) => {
        order.push(next.id);
        return { ok: true, summary: "ok" };
      },
    });
    await worker.recover();
    await enqueueScheduleJobs(deps, [
      job("h1", "worker.scan", "high", 10),
      job("h2", "worker.scan", "high", 11),
      job("h3", "worker.scan", "high", 12),
      job("h4", "worker.scan", "high", 13),
      job("m1", "worker.scan", "medium", 10),
      job("m2", "worker.scan", "medium", 11),
      job("m3", "worker.scan", "medium", 12),
      job("l1", "worker.scan", "low", 10),
      job("l2", "worker.scan", "low", 11),
    ]);
    await worker.kick();
    await waitFor(async () => {
      const status = await scheduleQueueStatus(store);
      return (
        status.high.succeeded === 4 &&
        status.medium.succeeded === 3 &&
        status.low.succeeded === 2
      );
    }, "九筆全部完成");

    expect(order).toEqual(["h1", "h2", "h3", "m1", "m2", "l1", "h4", "m3", "l2"]);
    const status = await scheduleQueueStatus(store);
    expect(status.high.succeeded).toBe(4);
    expect(status.medium.succeeded).toBe(3);
    expect(status.low.succeeded).toBe(2);
    worker.stop();
  });
});

describe("並發上限", () => {
  test("每條 queue 自己的上限會讓它被跳過：high 並發 1 時，第二筆 high 不擋 medium", async () => {
    await saveScheduleQueueSettings(store, {
      system: 1,
      high: 1,
      medium: 10,
      low: 10,
      testGlobal: 2,
    });
    const gates = new Map<string, ReturnType<typeof deferred<{ ok: boolean; summary: string }>>>();
    const started: string[] = [];
    for (const id of ["h1", "h2", "m1"]) {
      gates.set(id, deferred<{ ok: boolean; summary: string }>());
    }
    const worker = createScheduleQueueWorker(deps, {
      execute: async (next) => {
        started.push(next.id);
        return gates.get(next.id)!.promise;
      },
    });
    await worker.recover();
    await enqueueScheduleJobs(deps, [
      job("h1", "worker.scan", "high", 1),
      job("h2", "worker.scan", "high", 2),
      job("m1", "worker.scan", "medium", 3),
    ]);
    await worker.kick();
    await waitFor(async () => started.length === 2, "補滿兩個測試名額");

    // 高級自己已滿 → 第二個名額給中級；不是讓 high 卡住整個全域。
    expect(started).toEqual(["h1", "m1"]);
    let status = await scheduleQueueStatus(store);
    expect(status.high.running).toBe(1);
    expect(status.medium.running).toBe(1);

    // 高級釋放後，第二筆 high 才能再進來。
    gates.get("h1")!.resolve({ ok: true, summary: "ok" });
    await waitFor(async () => started.includes("h2"), "h1 完成後 h2 開始");
    status = await scheduleQueueStatus(store);
    expect(status.high.running).toBe(1);

    gates.get("h2")!.resolve({ ok: true, summary: "ok" });
    gates.get("m1")!.resolve({ ok: true, summary: "ok" });
    await waitFor(async () => {
      const current = await scheduleQueueStatus(store);
      return current.high.running === 0 && current.medium.running === 0;
    }, "全部完成");
    worker.stop();
  });

  test("高／中／低共用全域上限；system 自己一份名額（不跟測試搶）", async () => {
    await saveScheduleQueueSettings(store, {
      system: 1,
      high: 1,
      medium: 1,
      low: 1,
      testGlobal: 1,
    });
    const gates = new Map<string, ReturnType<typeof deferred<{ ok: boolean; summary: string }>>>();
    const started: string[] = [];
    for (const id of ["sys", "high", "medium"]) {
      gates.set(id, deferred<{ ok: boolean; summary: string }>());
    }
    const worker = createScheduleQueueWorker(deps, {
      execute: async (next) => {
        started.push(next.id);
        return gates.get(next.id)!.promise;
      },
    });
    await worker.recover();
    await enqueueScheduleJobs(deps, [
      job("sys", "audit.purge", "low", 1),
      job("high", "worker.scan", "high", 2),
      job("medium", "worker.scan", "medium", 3),
    ]);
    await worker.kick();
    await waitFor(async () => started.length === 2, "system 與 high 同時開始");

    // system 有獨立名額：一個測試名額被 high 佔住，兩個仍可同時跑。
    expect(started.sort()).toEqual(["high", "sys"]);
    let status = await scheduleQueueStatus(store);
    expect(status.system.running).toBe(1);
    expect(status.high.running).toBe(1);
    expect(status.medium.running).toBe(0);

    gates.get("sys")!.resolve({ ok: true, summary: "ok" });
    gates.get("high")!.resolve({ ok: true, summary: "ok" });
    await waitFor(async () => started.includes("medium"), "測試名額釋放後 medium 開始");
    gates.get("medium")!.resolve({ ok: true, summary: "ok" });
    await waitFor(async () => {
      const current = await scheduleQueueStatus(store);
      return current.system.running === 0 && current.high.running === 0 && current.medium.running === 0;
    }, "全部完成");
    worker.stop();
  });
});

describe("工作逾時", () => {
  test("期限到 abort signal、標 failed 並釋放名額；晚到的成功不覆寫", async () => {
    await saveScheduleQueueSettings(store, {
      system: 1,
      high: 1,
      medium: 1,
      low: 1,
      testGlobal: 1,
      timeoutMinutes: 1,
    });
    const gate = deferred<{ ok: boolean; summary: string }>();
    const started: { id: string; context: ScheduledJobRunContext }[] = [];
    const worker = createScheduleQueueWorker(deps, {
      timeoutMs: 25,
      execute: async (next, context) => {
        started.push({ id: next.id, context });
        if (next.id === "slow") return gate.promise;
        return { ok: true, summary: "ok" };
      },
    });
    await worker.recover();
    await enqueueScheduleJobs(deps, [
      job("slow", "worker.scan", "high", 1),
      job("next", "worker.scan", "high", 2),
    ]);
    await worker.kick();
    await waitFor(async () => {
      const status = await scheduleQueueStatus(store);
      return status.high.failed === 1 && status.high.succeeded === 1;
    }, "逾時後下一個工作接手");

    const timedOut = await store.get<{ status: string; summary: string }>(
      "SELECT status, summary FROM schedule_queue WHERE schedule_id = 'slow'",
    );
    expect(timedOut?.status).toBe("failed");
    expect(timedOut?.summary).toContain("工作逾時");
    const slow = started.find((item) => item.id === "slow");
    expect(slow?.context.signal.aborted).toBe(true);
    expect(slow?.context.timeoutMs).toBe(25);

    // 逾時後才回來的成功結果不能把已寫入的 failed 翻回去。
    gate.resolve({ ok: true, summary: "其實成功了" });
    await Bun.sleep(10);
    const after = await store.get<{ status: string; summary: string }>(
      "SELECT status, summary FROM schedule_queue WHERE schedule_id = 'slow'",
    );
    expect(after?.status).toBe("failed");
    expect(after?.summary).not.toContain("其實成功了");
    worker.stop();
  });
});

describe("每日歷史清理", () => {
  test("同一天只排一次，隔天再排一次；排的是 platform.queue-prune → schedule.prune", async () => {
    const day = new Date(2026, 11, 15, 10, 0, 0).getTime();
    expect(await enqueueDailyScheduleQueuePrune(deps, day)).toBe(true);
    expect(await enqueueDailyScheduleQueuePrune(deps, day + 1_000)).toBe(false);
    let rows = await store.all<{ schedule_id: string; target: string; queue: string; status: string }>(
      "SELECT schedule_id, target, queue, status FROM schedule_queue WHERE schedule_id = ?",
      SCHEDULE_QUEUE_PRUNE_JOB_ID,
    );
    expect(rows).toEqual([
      {
        schedule_id: SCHEDULE_QUEUE_PRUNE_JOB_ID,
        target: SCHEDULE_QUEUE_PRUNE_TARGET,
        queue: "system",
        status: "queued",
      },
    ]);

    const nextDay = new Date(2026, 11, 16, 0, 1, 0).getTime();
    expect(await enqueueDailyScheduleQueuePrune(deps, nextDay)).toBe(true);
    const nextRows = await store.all<{ schedule_id: string }>(
      "SELECT schedule_id FROM schedule_queue WHERE schedule_id = ?",
      SCHEDULE_QUEUE_PRUNE_JOB_ID,
    );
    expect(nextRows.length).toBe(2);
  });
});

describe("手動重跑", () => {
  test("failed 可以重跑：原本那筆留著，另插一筆同 queue 的 queued", async () => {
    await store.run(
      `INSERT INTO schedule_queue
         (schedule_id, scheduled_for, queue, target, status, enqueued_at, started_at, finished_at, summary)
       VALUES ('retry-me', 1234, 'high', 'worker.scan', 'failed', 1200, 1210, 1230, '壞了')`,
    );
    const result = await retryScheduleQueueJob(deps, "retry-me", 1234, 5000);
    expect(result).toEqual({ ok: true, scheduledFor: 5000 });
    const rows = await store.all<{ scheduled_for: number; queue: string; status: string; summary: string }>(
      "SELECT scheduled_for, queue, status, summary FROM schedule_queue WHERE schedule_id = 'retry-me' ORDER BY scheduled_for",
    );
    expect(rows).toEqual([
      { scheduled_for: 1234, queue: "high", status: "failed", summary: "壞了" },
      { scheduled_for: 5000, queue: "high", status: "queued", summary: "" },
    ]);
  });

  test("現在時間撞到既有列時往後挪 1ms；不是 failed／interrupted 不能重跑", async () => {
    await store.run(
      `INSERT INTO schedule_queue
         (schedule_id, scheduled_for, queue, target, status, enqueued_at, started_at, finished_at, summary)
       VALUES ('collision', 4000, 'medium', 'worker.scan', 'interrupted', 1, 2, 3, '中斷')`,
    );
    await store.run(
      `INSERT INTO schedule_queue
         (schedule_id, scheduled_for, queue, target, status, enqueued_at)
       VALUES ('collision', 5000, 'medium', 'worker.scan', 'queued', 4)`,
    );
    const result = await retryScheduleQueueJob(deps, "collision", 4000, 5000);
    expect(result).toEqual({ ok: true, scheduledFor: 5001 });

    await store.run(
      `INSERT INTO schedule_queue
         (schedule_id, scheduled_for, queue, target, status, enqueued_at, started_at, finished_at, summary)
       VALUES ('done', 6000, 'medium', 'worker.scan', 'succeeded', 1, 2, 3, '好了')`,
    );
    const notAllowed = await retryScheduleQueueJob(deps, "done", 6000, 7000);
    expect(notAllowed.ok).toBe(false);
    if (!notAllowed.ok) expect(notAllowed.reason).toContain("失敗或中斷");
    const missing = await retryScheduleQueueJob(deps, "missing", 1, 7000);
    expect(missing.ok).toBe(false);
  });
});

describe("重啟", () => {
  test("上次 running 的改成 interrupted（不自動重跑）；queued 保留並繼續", async () => {
    await store.run(
      `INSERT INTO schedule_queue
         (schedule_id, scheduled_for, queue, target, status, enqueued_at, started_at)
       VALUES ('old', 1, 'high', 'worker.scan', 'running', 1, 2)`,
    );
    await enqueueScheduleJobs(deps, [job("still-queued", "worker.scan", "medium", 2)]);
    const worker = createScheduleQueueWorker(deps, {
      execute: async () => ({ ok: true, summary: "ok" }),
    });
    await worker.recover();
    const interrupted = await store.get<{ status: string; summary: string }>(
      "SELECT status, summary FROM schedule_queue WHERE schedule_id = 'old'",
    );
    expect(interrupted?.status).toBe("interrupted");
    expect(interrupted?.summary).toContain("中斷");
    await worker.kick();
    await waitFor(async () => {
      const current = await scheduleQueueStatus(store);
      return current.medium.succeeded === 1;
    }, "queued 的工作重啟後繼續");
    worker.stop();
  });

  test("失敗會標 failed 並留下摘要；其他工作照跑", async () => {
    await saveScheduleQueueSettings(store, {
      system: 1,
      high: 10,
      medium: 10,
      low: 10,
      testGlobal: 2,
    });
    const worker = createScheduleQueueWorker(deps, {
      execute: async (next) => {
        if (next.id === "boom") throw new Error("爆炸");
        return { ok: true, summary: "ok" };
      },
    });
    await worker.recover();
    await enqueueScheduleJobs(deps, [
      job("boom", "worker.scan", "high", 1),
      job("fine", "worker.scan", "high", 2),
    ]);
    await worker.kick();
    await waitFor(async () => {
      const status = await scheduleQueueStatus(store);
      return status.high.failed === 1 && status.high.succeeded === 1;
    }, "一敗一成");
    const row = await store.get<{ summary: string }>(
      "SELECT summary FROM schedule_queue WHERE schedule_id = 'boom'",
    );
    expect(row?.summary).toBe("爆炸");
    worker.stop();
  });
});
