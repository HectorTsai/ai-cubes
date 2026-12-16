/**
 * 排程佇列的歷史與保留（v8.71）。
 *
 * 畫面要看的不是「總共幾筆」，而是每一筆：哪個工作、什麼時候排的、什麼時候
 * 開始／結束、跑多久、失敗摘要。這裡直接對真的 `schedule_queue` 表插列，避免
 * 用 worker 的時間點讓測試變得難預期。
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { openStore } from "@aicubes/kernel";
import type { PlatformStore } from "@aicubes/kernel";
import { listScheduleQueueJobs, pruneScheduleQueue } from "./schedule-queue-history";

const DAY = 24 * 60 * 60 * 1000;

let store: PlatformStore;

beforeEach(async () => {
  store = await openStore(":memory:");
});

afterEach(async () => {
  await store.close();
});

interface RowInput {
  id: string;
  scheduledFor?: number;
  queue?: string;
  target?: string;
  status: string;
  enqueuedAt: number;
  startedAt?: number | null;
  finishedAt?: number | null;
  summary?: string;
}

async function insert(row: RowInput): Promise<void> {
  await store.run(
    `INSERT INTO schedule_queue
       (schedule_id, scheduled_for, queue, target, status, enqueued_at, started_at, finished_at, summary)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    row.id,
    row.scheduledFor ?? row.enqueuedAt,
    row.queue ?? "medium",
    row.target ?? "worker.scan",
    row.status,
    row.enqueuedAt,
    row.startedAt ?? null,
    row.finishedAt ?? null,
    row.summary ?? "",
  );
}

describe("listScheduleQueueJobs：最近執行", () => {
  test("新的在前、帶摘要，finished 算耗時、running 用 now 算、queued 沒有", async () => {
    await insert({
      id: "done",
      status: "succeeded",
      enqueuedAt: 300,
      startedAt: 350,
      finishedAt: 900,
      summary: "掃描完成",
    });
    await insert({
      id: "running",
      status: "running",
      enqueuedAt: 400,
      startedAt: 500,
    });
    await insert({
      id: "queued",
      status: "queued",
      enqueuedAt: 450,
    });

    const items = await listScheduleQueueJobs(store, 10, 1000);
    expect(items.map((item) => item.scheduleId)).toEqual(["queued", "running", "done"]);
    expect(items[0]).toMatchObject({
      status: "queued",
      summary: "",
      durationMs: null,
      startedAt: null,
      finishedAt: null,
    });
    expect(items[1]).toMatchObject({
      status: "running",
      durationMs: 500,
      startedAt: 500,
      finishedAt: null,
    });
    expect(items[2]).toMatchObject({
      status: "succeeded",
      queue: "medium",
      target: "worker.scan",
      summary: "掃描完成",
      durationMs: 550,
    });
  });

  test("limit 有作用，且不會大於上限", async () => {
    await insert({ id: "a", status: "succeeded", enqueuedAt: 1 });
    await insert({ id: "b", status: "succeeded", enqueuedAt: 2 });
    await insert({ id: "c", status: "succeeded", enqueuedAt: 3 });
    const items = await listScheduleQueueJobs(store, 2, 1000);
    expect(items.map((item) => item.scheduleId)).toEqual(["c", "b"]);
    // 不是正整數（或 0）時用預設值，不讓畫面整個空白。
    const fallback = await listScheduleQueueJobs(store, 0, 1000);
    expect(fallback.length).toBe(3);
  });
});

describe("pruneScheduleQueue：保留策略", () => {
  test("只刪 terminal 且逾期的列；queued／running 與未到期的 terminal 留著", async () => {
    const now = 100 * DAY;
    const old = now - 40 * DAY;
    const recent = now - 10 * DAY;

    await insert({
      id: "old-done",
      status: "succeeded",
      enqueuedAt: old,
      startedAt: old,
      finishedAt: old + 100,
    });
    await insert({
      id: "old-failed",
      status: "failed",
      enqueuedAt: old,
      startedAt: old,
      finishedAt: old + 100,
      summary: "壞了",
    });
    await insert({
      id: "old-interrupted",
      status: "interrupted",
      enqueuedAt: old,
      startedAt: old,
      finishedAt: old + 100,
    });
    await insert({
      id: "old-failed-no-finished",
      status: "failed",
      enqueuedAt: old,
      startedAt: old,
    });
    await insert({
      id: "old-queued",
      status: "queued",
      enqueuedAt: old,
    });
    await insert({
      id: "old-running",
      status: "running",
      enqueuedAt: old,
      startedAt: old,
    });
    await insert({
      id: "recent-done",
      status: "succeeded",
      enqueuedAt: recent,
      startedAt: recent,
      finishedAt: recent + 100,
    });

    const deleted = await pruneScheduleQueue(store, 30, now);
    expect(deleted).toBe(4);
    const remaining = await store.all<{ schedule_id: string }>(
      "SELECT schedule_id FROM schedule_queue ORDER BY schedule_id",
    );
    expect(remaining.map((row) => row.schedule_id)).toEqual([
      "old-queued",
      "old-running",
      "recent-done",
    ]);
  });

  test("沒有東西可刪時回 0，也不改動任何列", async () => {
    await insert({
      id: "fresh",
      status: "succeeded",
      enqueuedAt: 1_000,
      startedAt: 1_000,
      finishedAt: 1_100,
    });
    expect(await pruneScheduleQueue(store, 30, 2_000)).toBe(0);
    const rows = await store.all<{ count: number }>(
      "SELECT COUNT(*) AS count FROM schedule_queue",
    );
    expect(rows[0].count).toBe(1);
  });
});
