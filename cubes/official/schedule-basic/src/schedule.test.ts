/**
 * 這顆 cube 的核心契約：`due({ now, since })` 什麼時候該回哪一筆。
 *
 * 這是排程插槽唯一真正的邏輯 —— 平台每分鐘問一次，問到什麼就執行什麼。錯的方向
 * 有兩種，都很難在畫面上看出來：
 *
 * - **多回**：同一個工作一天跑兩次（清理多跑無害，但別的工作不一定）。
 * - **少回**：停機三天之後只補一天，或重啟當天整批延後一整天。
 *
 * 所以這裡把時間判斷寫成固定時間點（不依賴現在幾點），`runOnStart` 兩邊都驗。
 * 設定形狀的驗證在 `settings.test.ts`（`saveSetting()`），這裡只驗「跑起來對不對」。
 */
import { describe, expect, test } from "bun:test";
import cube from "./index.ts";
import type { CubeContext } from "@aicubes/cube-sdk";

/** `create()` 的環境。 */
function createCtx(config: Record<string, unknown>): CubeContext {
  return { id: "official.schedule.basic", config, secrets: {}, log: () => {} };
}

/** 本地時間的某一天某一刻（`new Date(y, m, d, h, min)`，跟 cube 用同一個時區）。 */
function at(year: number, month: number, day: number, hour: number, minute = 0): number {
  return new Date(year, month - 1, day, hour, minute, 0, 0).getTime();
}

/** 一份只有一筆工作的設定。 */
function config(jobs: Record<string, unknown>[], runOnStart = true): Record<string, unknown> {
  return { runOnStart, jobs };
}

/** 建實例並問一次 `due()`，回傳到期工作的 id。 */
async function dueIds(settings: Record<string, unknown>, now: number, since: number | null): Promise<string[]> {
  const instance = (await cube.create(createCtx(settings))) as {
    due(input: { now: number; since: number | null }): Promise<{ id: string }[]>;
  };
  return (await instance.due({ now, since })).map((job) => job.id);
}

describe("due()：時間判斷", () => {
  test("今天這個時間還沒到 → 回的是昨天那一次", async () => {
    const settings = config([{ id: "清理", target: "storage.cleanup", at: "09:30" }]);
    // 1/2 早上 08:00 問：今天 09:30 還沒到，所以最近一次是 **1/1** 09:30。
    // since 要早於那一次（1/1 00:00）才算「期間內發生過」。
    expect(await dueIds(settings, at(2026, 1, 2, 8), at(2026, 1, 1, 0))).toEqual(["清理"]);
    // 而 since 在 1/1 09:30 之後（1/1 12:00）就代表那一次已經處理過了 → 不回。
    expect(await dueIds(settings, at(2026, 1, 2, 8), at(2026, 1, 1, 12))).toEqual([]);
  });

  test("今天這個時間已經過 → 回今天那一次", async () => {
    const settings = config([{ id: "清理", target: "storage.cleanup", at: "09:30" }]);
    expect(await dueIds(settings, at(2026, 1, 2, 10), at(2026, 1, 1, 12))).toEqual(["清理"]);
  });

  test("since 就在那次之後 → 不回（同一天不會重複）", async () => {
    const settings = config([{ id: "清理", target: "storage.cleanup", at: "09:30" }]);
    expect(await dueIds(settings, at(2026, 1, 2, 10), at(2026, 1, 2, 9, 31))).toEqual([]);
  });

  test("停機三天 → 只回最近一次，不會一次補跑三次", async () => {
    const settings = config([{ id: "清理", target: "storage.cleanup", at: "09:30" }]);
    const dueJobs = (await (async () => {
      const instance = (await cube.create(createCtx(settings))) as {
        due(input: { now: number; since: number | null }): Promise<{ id: string; scheduledFor: number }[]>;
      };
      return instance.due({ now: at(2026, 1, 4, 10), since: at(2026, 1, 1, 0) });
    })());
    expect(dueJobs).toHaveLength(1);
    // 回的是「今天早上 09:30」那一次
    expect(dueJobs[0].scheduledFor).toBe(at(2026, 1, 4, 9, 30));
  });

  test("關掉的工作不回", async () => {
    const settings = config([{ id: "清理", target: "storage.cleanup", at: "09:30", enabled: false }]);
    expect(await dueIds(settings, at(2026, 1, 2, 10), at(2026, 1, 1, 12))).toEqual([]);
  });

  test("工作時間不補零也認得（09:05 與 9:05 是同一件事）", async () => {
    const settings = config([{ id: "清理", target: "storage.cleanup", at: "9:05" }]);
    expect(await dueIds(settings, at(2026, 1, 2, 10), at(2026, 1, 1, 12))).toEqual(["清理"]);
  });

  test("due() 帶 priority：有設的照傳，沒設的補 medium", async () => {
    const settings = config([
      { id: "高", target: "worker.scan", at: "09:30", priority: "high" },
      { id: "低", target: "worker.scan", at: "09:31", priority: "low" },
      { id: "預設", target: "worker.scan", at: "09:32" },
    ]);
    const instance = (await cube.create(createCtx(settings))) as {
      due(input: { now: number; since: number | null }): Promise<{ id: string; priority: string }[]>;
    };
    const due = await instance.due({ now: at(2026, 1, 2, 10), since: at(2026, 1, 1, 0) });
    expect(due.map((item) => [item.id, item.priority])).toEqual([
      ["高", "high"],
      ["低", "low"],
      ["預設", "medium"],
    ]);
  });
});

describe("due()：重啟補跑（runOnStart）", () => {
  test("runOnStart 開著：since 是 null（剛接上來源）時補跑最近一次", async () => {
    const settings = config([{ id: "清理", target: "storage.cleanup", at: "09:30" }], true);
    expect(await dueIds(settings, at(2026, 1, 2, 10), null)).toEqual(["清理"]);
  });

  test("runOnStart 關掉：since 是 null 時什麼都不回（等下一次設定的時間）", async () => {
    const settings = config([{ id: "清理", target: "storage.cleanup", at: "09:30" }], false);
    expect(await dueIds(settings, at(2026, 1, 2, 10), null)).toEqual([]);
  });

  test("runOnStart 只補今天已到過的那次：今晚 23:00 的工作在早上十點開機不會提前跑", async () => {
    const settings = config([{ id: "晚上", target: "worker.scan", at: "23:00" }], true);
    expect(await dueIds(settings, at(2026, 1, 2, 10), null)).toEqual([]);
    // 同一個工作到 23:01 才進入 since=null 的補跑範圍（今天那次已到）。
    expect(await dueIds(settings, at(2026, 1, 2, 23, 1), null)).toEqual(["晚上"]);
  });
});

describe("due()：壞設定不拖累整批", () => {
  test("一筆壞掉不影響其他筆（壞的會被丟掉，好的照跑）", async () => {
    const settings = config([
      { id: "壞的", target: "storage.cleanup", at: "930" },
      { id: "好的", target: "storage.cleanup", at: "09:30" },
    ]);
    expect(await dueIds(settings, at(2026, 1, 2, 10), at(2026, 1, 1, 12))).toEqual(["好的"]);
  });

  test("重複的 id 只跑第一次", async () => {
    const settings = config([
      { id: "重複", target: "storage.cleanup", at: "09:30" },
      { id: "重複", target: "storage.cleanup", at: "10:30" },
    ]);
    const instance = (await cube.create(createCtx(settings))) as {
      describe(): Promise<{ jobs: { at: string }[] }>;
    };
    expect((await instance.describe()).jobs.map((job) => job.at)).toEqual(["09:30"]);
  });

  test("jobs 不是陣列 → 當成沒有工作，不丟錯", async () => {
    expect(await dueIds({ jobs: "壞掉" }, at(2026, 1, 2, 10), at(2026, 1, 1, 12))).toEqual([]);
  });
});

describe("describe()：時間表", () => {
  test("回 driver、時區、runOnStart 與每個工作的下一次時間", async () => {
    const instance = (await cube.create(
      createCtx(config([{ id: "清理", target: "storage.cleanup", at: "09:30" }])),
    )) as {
      describe(): Promise<{
        driver: string;
        timezone: string;
        runOnStart: boolean;
        jobs: { id: string; at: string; nextRunAt: number }[];
      }>;
    };
    const described = await instance.describe();
    expect(described.driver).toBe("daily");
    expect(described.runOnStart).toBe(true);
    expect(described.timezone).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
    expect(described.jobs[0].at).toBe("09:30");
    expect(described.jobs[0].nextRunAt).toBeGreaterThan(Date.now());
  });
});
