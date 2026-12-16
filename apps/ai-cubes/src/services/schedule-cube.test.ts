/**
 * 排程 Cube 的時間判斷（契約 `schedule.job@1.0`）。
 *
 * 測試放在 app 這一側、不放在 `cubes/official/schedule-basic/`：那個目錄就是 cube 套件
 * 的內容，打包時會整包帶走（安裝到 `data/cubes` 之後 `bun test` 還會把它再跑一次）。
 *
 * 這裡測的是**純函式**的部分：同一個 `now`／`since` 永遠得到同一個答案。
 * 真正的計時器在平台（`services/schedule-engine.ts`），所以不必起伺服器、
 * 也不必等一分鐘。
 *
 * 測試用「本地時間」組日子：Cube 的規則是「每天本地時間 HH:MM」，跟舊版
 * `setHours(24,0,0,0)` 一致，所以這裡也用本地時間算預期值。
 */
import { describe, expect, test } from "bun:test";
import cube from "../../../../cubes/official/schedule-basic/src/index.ts";
import { normalizeDueJobs } from "./schedule-source";

/** 組一個「今天或指定日」的本地時間 epoch。 */
function at(dayOffset: number, hour: number, minute: number): number {
  const date = new Date();
  date.setHours(hour, minute, 0, 0);
  return date.getTime() + dayOffset * 24 * 60 * 60 * 1000;
}

async function create(config: Record<string, unknown>) {
  return cube.create({ id: "official.schedule.basic", config, secrets: {}, log: () => {} });
}

const JOB = { id: "audit.purge", target: "audit.purge", at: "00:20", enabled: true };

describe("schedule-cube due()", () => {
  test("開機（since=null）且 runOnStart → 補回今天那次", async () => {
    const instance = await create({ runOnStart: true, jobs: [JOB] });
    const now = at(0, 10, 0);
    const jobs = await instance.due({ now, since: null });
    expect(jobs).toHaveLength(1);
    expect(jobs[0].id).toBe("audit.purge");
    // 現在是 10:00，今天的 00:20 已經過了 → scheduledFor 是今天 00:20。
    expect(jobs[0].scheduledFor).toBe(at(0, 0, 20));
  });

  test("開機但 runOnStart=false → 不補跑", async () => {
    const instance = await create({ runOnStart: false, jobs: [JOB] });
    expect(await instance.due({ now: at(0, 10, 0), since: null })).toHaveLength(0);
  });

  test("時間到了才回：now 在 at 之前不回，跨過 at 才回", async () => {
    const instance = await create({ runOnStart: false, jobs: [JOB] });
    // 今天 00:19 → 還沒到 00:20
    expect(await instance.due({ now: at(0, 0, 19), since: at(0, 0, 18) })).toHaveLength(0);
    // 00:20 過了（上次是 00:19）→ 回一次
    const jobs = await instance.due({ now: at(0, 0, 21), since: at(0, 0, 19) });
    expect(jobs).toHaveLength(1);
    expect(jobs[0].scheduledFor).toBe(at(0, 0, 20));
  });

  test("已經跑過就不再回（since 在 at 之後）", async () => {
    const instance = await create({ runOnStart: false, jobs: [JOB] });
    expect(await instance.due({ now: at(0, 2, 0), since: at(0, 0, 21) })).toHaveLength(0);
  });

  test("停機三天也只補一次，不會一次跑三次", async () => {
    const instance = await create({ runOnStart: false, jobs: [JOB] });
    const jobs = await instance.due({ now: at(0, 10, 0), since: at(-3, 10, 0) });
    expect(jobs).toHaveLength(1);
  });

  test("enabled=false 的工作永遠不回", async () => {
    const instance = await create({ runOnStart: true, jobs: [{ ...JOB, enabled: false }] });
    expect(await instance.due({ now: at(0, 10, 0), since: null })).toHaveLength(0);
  });

  test("壞掉的工作設定被丟掉，好的照跑", async () => {
    const instance = await create({
      runOnStart: true,
      jobs: [
        { id: "", target: "audit.purge", at: "00:20" },
        { id: "bad-time", target: "audit.purge", at: "25:00" },
        { id: "no-target", at: "00:20" },
        JOB,
      ],
    });
    const jobs = await instance.due({ now: at(0, 10, 0), since: null });
    expect(jobs.map((job: { id: string }) => job.id)).toEqual(["audit.purge"]);
  });

  test("重複的 id 只留第一筆", async () => {
    const instance = await create({
      runOnStart: true,
      jobs: [JOB, { ...JOB, at: "01:00" }],
    });
    expect(await instance.due({ now: at(0, 10, 0), since: null })).toHaveLength(1);
  });

  test("describe() 列出每個工作的下一次時間", async () => {
    const instance = await create({ runOnStart: true, jobs: [JOB] });
    const info = await instance.describe();
    expect(info.driver).toBe("daily");
    expect(info.jobs).toHaveLength(1);
    expect(info.jobs[0].at).toBe("00:20");
    expect(typeof info.jobs[0].nextRunAt).toBe("number");
  });
});

describe("normalizeDueJobs：平台從外部 schedule-cube 收下的形狀", () => {
  test("priority 原樣保留；缺值或不認識的值一律 medium（舊版 cube 不用改）", () => {
    const jobs = normalizeDueJobs([
      { id: "a", target: "worker.scan", scheduledFor: 1, priority: "high" },
      { id: "b", target: "worker.scan", scheduledFor: 2 },
      { id: "c", target: "worker.scan", scheduledFor: 3, priority: "urgent" },
      { id: "", target: "worker.scan", scheduledFor: 4 },
    ]);
    expect(jobs).toEqual([
      { id: "a", target: "worker.scan", scheduledFor: 1, priority: "high" },
      { id: "b", target: "worker.scan", scheduledFor: 2, priority: "medium" },
      { id: "c", target: "worker.scan", scheduledFor: 3, priority: "medium" },
    ]);
  });
});
