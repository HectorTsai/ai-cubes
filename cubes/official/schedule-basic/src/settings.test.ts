/**
 * 這顆 cube 的設定收斂與驗證（`loadSetting()`／`saveSetting()`）。
 *
 * 為什麼是這顆 cube 的測試而不是平台的：`jobs` 是**陣列**，平台只知道它是
 * `x-widget: json-editor@1`、只驗「是物件或陣列」，形狀的真相在這顆 cube 手上。
 *
 * 這裡驗的三件事：
 *
 *   1. 收得掉的貼法收乾淨（全形數字／冒號、`9:05` 補零、缺 `enabled`）
 *   2. 收不掉的**在存檔時**擋下來，而且訊息指得出第幾筆（現在是安靜消失）
 *   3. 存進去的 = 讀出來的 = 時間表上跑的（不會「存得進去、跑不起來」）
 */
import { describe, expect, test } from "bun:test";
import cube from "./index.ts";
import type { CubeContext, CubeSettingContext } from "@aicubes/cube-sdk";

/** `loadSetting()`／`saveSetting()` 的環境（平台只給這三個欄位）。 */
function settingCtx(logs: string[] = []): CubeSettingContext {
  return {
    id: "official.schedule.basic",
    version: "1.3.0",
    log: (...args: unknown[]) => logs.push(args.map((item) => String(item)).join(" ")),
  };
}

/** `create()` 的環境。 */
function createCtx(config: Record<string, unknown>): CubeContext {
  return { id: "official.schedule.basic", config, secrets: {}, log: () => {} };
}

/** 一筆正常的工作（測試裡只改要驗的那一格）。 */
function job(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { id: "清理版本", target: "storage.cleanup", at: "09:30", enabled: true, ...overrides };
}

/** 跑一次存檔，回傳錯誤訊息清單（成功時回空陣列）。 */
function saveErrors(values: Record<string, unknown>): string[] {
  const result = cube.saveSetting(values, settingCtx());
  return result.ok === false ? (result.errors ?? []).map((error) => error.message) : [];
}

describe("loadSetting()：資料庫那兩包 → 設定頁與 create() 看到的形狀", () => {
  test("沒有 jobs 時原樣合併（不要無中生有一個空陣列）", () => {
    const flat = cube.loadSetting({ data: { runOnStart: false }, secrets: {} }, settingCtx());
    expect(flat).toEqual({ runOnStart: false });
  });

  test("at 收斂：全形數字／冒號與不補零都變成補零的 HH:MM", () => {
    const flat = cube.loadSetting(
      {
        data: {
          jobs: [
            job({ id: "a", at: "９：０５" }),
            job({ id: "b", at: "9:05" }),
            job({ id: "c", at: "23:59" }),
          ],
        },
        secrets: {},
      },
      settingCtx(),
    );
    expect((flat.jobs as Record<string, unknown>[]).map((item) => item.at)).toEqual([
      "09:05",
      "09:05",
      "23:59",
    ]);
  });

  test("缺 enabled 的舊資料補成 true（create() 本來就是這樣判的）", () => {
    const flat = cube.loadSetting(
      { data: { jobs: [{ id: "a", target: "storage.cleanup", at: "09:30" }] }, secrets: {} },
      settingCtx(),
    );
    expect((flat.jobs as Record<string, unknown>[])[0].enabled).toBe(true);
  });

  test("看不懂的工作原樣留著，不丟也不清（丟掉＝管理員永遠看不到它）", () => {
    const broken = { id: "壞掉的", target: "", at: "930" };
    const flat = cube.loadSetting(
      { data: { jobs: [broken, job({ id: "好的" })] }, secrets: {} },
      settingCtx(),
    );
    expect(flat.jobs).toHaveLength(2);
    expect((flat.jobs as Record<string, unknown>[])[0]).toMatchObject({ id: "壞掉的", at: "930" });
  });

  test("runOnStart 沒設定時視為 true", () => {
    const flat = cube.loadSetting({ data: {}, secrets: {} }, settingCtx());
    expect(flat.runOnStart).toBe(true);
  });

  test("收斂了東西會留一行 log（不是默默改掉）", () => {
    const logs: string[] = [];
    cube.loadSetting({ data: { jobs: [job({ at: "９：０５" })] }, secrets: {} }, settingCtx(logs));
    expect(logs.join("\n")).toContain("收斂");
  });

  test("設定頁送來的 json-editor 值是陣列，原樣就是陣列（不會多包一層）", () => {
    const flat = cube.loadSetting({ data: { jobs: [job()] }, secrets: {} }, settingCtx());
    expect(Array.isArray(flat.jobs)).toBe(true);
    expect((flat.jobs as Record<string, unknown>[])[0].id).toBe("清理版本");
  });
});

describe("saveSetting()：存檔時就把 schema 說不出來的錯擋下來", () => {
  test("正常存檔：at 補零、id／target 去空白、缺 enabled 補 true", () => {
    const result = cube.saveSetting(
      {
        runOnStart: false,
        jobs: [{ id: "  清理版本  ", target: "  storage.cleanup  ", at: "9:05" }],
      },
      settingCtx(),
    );
    expect(result.ok).toBe(true);
    expect(result.data).toEqual({
      runOnStart: false,
      jobs: [{ id: "清理版本", target: "storage.cleanup", at: "09:05", priority: "medium", enabled: true }],
    });
    // 沒有金鑰，不該亂寫 secrets
    expect(result.secrets).toBeUndefined();
  });

  test("全形數字／冒號收斂後可存（中文輸入法的慣性打錯不該擋人）", () => {
    expect(saveErrors({ jobs: [job({ at: "０９：３０" })] })).toEqual([]);
  });

  test("at 打成 930：擋下來，指得出第幾筆與正確寫法", () => {
    const errors = saveErrors({ jobs: [job({ at: "930" })] });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("第 1 筆");
    expect(errors[0]).toContain("HH:MM");
  });

  test("at 是數字（JSON 少了引號）：擋下來並說出少了引號", () => {
    const errors = saveErrors({ jobs: [job({ at: 930 })] });
    expect(errors[0]).toContain('"09:30"');
  });

  test("at 是 24:00（跨到隔天不算今天）：擋下來", () => {
    expect(saveErrors({ jobs: [job({ at: "24:00" })] })[0]).toContain("HH:MM");
  });

  test("重複的 id：擋下來，指出跟第幾筆重複（重複的那筆本來不會執行）", () => {
    const errors = saveErrors({ jobs: [job({ id: "dup" }), job({ id: "dup", at: "10:00" })] });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("第 2 筆（dup）");
    expect(errors[0]).toContain("第 1 筆");
  });

  test("target 沒有點：擋下來（create() 會跳過它）", () => {
    const errors = saveErrors({ jobs: [job({ target: "cleanup" })] });
    expect(errors[0]).toContain("<插槽>.<動作>");
  });

  test("target 有點但在開頭／結尾：擋下來", () => {
    expect(saveErrors({ jobs: [job({ target: ".cleanup" })] })).toHaveLength(1);
    expect(saveErrors({ jobs: [job({ target: "storage." })] })).toHaveLength(1);
  });

  test("target 中間有空白（複製到兩個字）:擋下來", () => {
    expect(saveErrors({ jobs: [job({ target: "storage . cleanup" })] })).toHaveLength(1);
  });

  test("id 空白：擋下來", () => {
    expect(saveErrors({ jobs: [job({ id: "   " })] })[0]).toContain("沒有 id");
  });

  test("一筆不是物件：擋下來並示範正確形狀", () => {
    expect(saveErrors({ jobs: ["storage.cleanup"] })[0]).toContain("不是物件");
  });

  test("jobs 是物件而不是陣列：擋下來（json-editor 兩種都給過，所以這裡要擋）", () => {
    const errors = saveErrors({ jobs: { id: "a", target: "storage.cleanup", at: "09:30" } });
    expect(errors[0]).toContain("必須是 JSON 陣列");
  });

  test("enabled 不是布林：擋下來", () => {
    expect(saveErrors({ jobs: [job({ enabled: "true" })] })[0]).toContain("true 或 false");
  });

  test("多個問題一次列完（不是遇到第一個就回）", () => {
    const errors = saveErrors({
      jobs: [job({ id: "", at: "930" }), job({ id: "b", target: "cleanup" })],
    });
    // 第 1 筆：沒有 id、時間不是 HH:MM；第 2 筆：target 不是 <插槽>.<動作>
    expect(errors).toHaveLength(3);
    expect(errors.join("\n")).toContain("第 1 筆");
    expect(errors.join("\n")).toContain("第 2 筆（b）");
  });

  test("沒有 jobs 的設定（還沒填）不算錯，不該擋存檔", () => {
    expect(saveErrors({ runOnStart: true })).toEqual([]);
  });

  test("priority 只收 low／medium／high；沒填補 medium", () => {
    expect(saveErrors({ jobs: [job(), job({ id: "低", priority: "low" })] })).toEqual([]);
    const saved = cube.saveSetting(
      { jobs: [job({ priority: "high" }), job({ id: "舊的" })] },
      settingCtx(),
    );
    expect(saved.ok).toBe(true);
    const jobs = (saved.data as { jobs: Record<string, unknown>[] }).jobs;
    expect(jobs.map((item) => item.priority)).toEqual(["high", "medium"]);
  });

  test("priority 打錯（urgent）：存檔就擋下來，不要靜默當成 medium", () => {
    const errors = saveErrors({ jobs: [job({ id: "急件", priority: "urgent" })] });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("第 1 筆（急件）");
    expect(errors[0]).toContain("low、medium 或 high");
  });

  test("loadSetting 會把舊資料缺少的 priority 補成 medium，看不懂的 priority 原樣留著", () => {
    const flat = cube.loadSetting(
      {
        data: {
          jobs: [
            { id: "舊的", target: "storage.cleanup", at: "09:30" },
            { id: "壞的", target: "storage.cleanup", at: "09:30", priority: "urgent" },
          ],
        },
        secrets: {},
      },
      settingCtx(),
    );
    const jobs = flat.jobs as Record<string, unknown>[];
    expect(jobs[0].priority).toBe("medium");
    expect(jobs[1].priority).toBe("urgent");
  });
});

describe("round trip：存檔 → 讀回 → 時間表", () => {
  test("存進去的值就是讀出來的值", () => {
    const saved = cube.saveSetting({ jobs: [job({ at: "9:05" })] }, settingCtx());
    expect(saved.ok).toBe(true);
    const flat = cube.loadSetting(
      { data: saved.data as Record<string, unknown>, secrets: {} },
      settingCtx(),
    );
    expect(flat.jobs).toEqual([
      { id: "清理版本", target: "storage.cleanup", at: "09:05", priority: "medium", enabled: true },
    ]);
  });

  test("create() 的 describe() 看到的就是存進去的那一筆（不會存得進去、跑不起來）", async () => {
    const saved = cube.saveSetting({ jobs: [job({ at: "９：３０" })] }, settingCtx());
    const instance = (await cube.create(createCtx(saved.data as Record<string, unknown>))) as {
      describe(): Promise<{ jobs: Record<string, unknown>[] }>;
    };
    const described = await instance.describe();
    expect(described.jobs).toEqual([
      {
        id: "清理版本",
        at: "09:30",
        target: "storage.cleanup",
        priority: "medium",
        enabled: true,
        nextRunAt: expect.any(Number),
      },
    ]);
  });

  test("舊資料（全形 at、缺 enabled）不用重存也能跑：收斂發生在 create() 那一側", async () => {
    const instance = (await cube.create(
      createCtx({ jobs: [{ id: "舊的", target: "storage.cleanup", at: "９：３０" }] }),
    )) as { due(input: { now: number; since: number }): Promise<{ id: string }[]> };
    const now = new Date(2026, 0, 2, 10, 0, 0).getTime();
    const since = new Date(2026, 0, 1, 0, 0, 0).getTime();
    const due = await instance.due({ now, since });
    expect(due.map((item) => item.id)).toEqual(["舊的"]);
  });
});
