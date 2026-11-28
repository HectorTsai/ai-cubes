import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { AuditRow } from "@aicubes/kernel";

/**
 * 真的把 `official.audit.jsonl` 載進來測。
 *
 * 稽核的過濾、分頁、保留期刪除現在全在這個 Cube 裡；用假物件測只會測到自己
 * 的假設。這裡用真的檔案＋真的時鐘（時間戳自己造），順便驗「刪掉整天」到底
 * 有沒有真的 unlink。
 */
const CUBE_ENTRY = join(
  import.meta.dir,
  "..",
  "..",
  "..",
  "..",
  "cubes",
  "official",
  "audit-jsonl",
  "src",
  "index.ts",
);

/** 本地時間的毫秒。用本地建構而非 ISO，才不會因測試機時區不同而跨日。 */
function at(year: number, month: number, day: number, hour = 12): number {
  return new Date(year, month - 1, day, hour, 0, 0, 0).getTime();
}

async function openCube(dir: string, config: Record<string, unknown> = {}) {
  const mod = (await import(pathToFileURL(CUBE_ENTRY).href)) as {
    default?: { create?: (ctx: unknown) => Promise<unknown> };
    create?: (ctx: unknown) => Promise<unknown>;
  };
  const factory = mod.default ?? mod;
  if (typeof factory.create !== "function") throw new Error("audit-cube 沒有匯出 create()");
  return (await factory.create({
    id: "official.audit.jsonl",
    config: { dir, ...config },
    secrets: {},
    log: () => {},
  })) as {
    describe(): Promise<{
      driver: string;
      days: number;
      records: number;
      retentionDays: number;
      pageSize: number;
    }>;
    append(input: Record<string, unknown>): Promise<{ id: string; hash: string }>;
    query(filter?: Record<string, unknown>): Promise<{ rows: AuditRow[]; total: number }>;
    actions(filter?: Record<string, unknown>): Promise<string[]>;
    purge(input?: { beforeTs?: number }): Promise<{
      deleted: number;
      cutoff: number;
      retentionDays: number;
    }>;
    close(): Promise<void>;
  };
}

let dirs: string[] = [];

async function freshDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "audit-cube-"));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
  dirs = [];
});

describe("official.audit.jsonl", () => {
  test("一筆一行、依本地日期分檔，hash 串接前一筆", async () => {
    const dir = await freshDir();
    const cube = await openCube(dir);

    const first = await cube.append({
      id: "au_1",
      ts: at(2026, 1, 2, 9),
      actorType: "user",
      actorId: "u1",
      action: "auth.login",
      result: "ok",
      detail: { model: "gpt-test" },
    });
    await cube.append({
      id: "au_2",
      ts: at(2026, 1, 2, 10),
      actorType: "user",
      action: "auth.logout",
      result: "ok",
    });
    await cube.append({
      id: "au_3",
      ts: at(2026, 1, 3, 10),
      actorType: "system",
      action: "audit.purge",
      result: "ok",
    });

    expect((await readdir(dir)).sort()).toEqual(["2026-01-02.jsonl", "2026-01-03.jsonl"]);
    const lines = (await readFile(join(dir, "2026-01-02.jsonl"), "utf8")).trim().split("\n");
    expect(lines).toHaveLength(2);

    const [row1, row2] = lines.map((line) => JSON.parse(line) as AuditRow);
    expect(row1.action).toBe("auth.login");
    // 第一筆的前一筆 hash 是空字串；payload 的欄位順序就是鏈的定義。
    const payload = JSON.stringify({
      id: "au_1",
      ts: at(2026, 1, 2, 9),
      actorType: "user",
      actorId: "u1",
      // 單節點每一筆都是平台紀錄，`workspaceId` 一律 null（欄位留著是為了舊資料）。
      workspaceId: null,
      action: "auth.login",
      resource: null,
      result: "ok",
      detail: { model: "gpt-test" },
    });
    const expected = createHash("sha256").update(payload, "utf8").digest("hex");
    expect(first.hash).toBe(expected);
    expect(row2.hash).not.toBe(row1.hash);

    expect(await cube.describe()).toMatchObject({ driver: "jsonl", days: 2, records: 3 });
  });

  test("白名單欄位照樣過濾（prompt 內容不會落檔）", async () => {
    const dir = await freshDir();
    const cube = await openCube(dir);
    await cube.append({
      id: "au_1",
      ts: at(2026, 2, 1),
      actorType: "user",
      action: "run.request",
      result: "allow",
      detail: { model: "gpt-test", content: "使用者的訊息", promptTokens: 5 },
    });
    const { rows } = await cube.query({});
    const detail = JSON.parse(rows[0].detail_json) as Record<string, unknown>;
    expect(detail).toEqual({ model: "gpt-test", promptTokens: 5 });
    expect(detail.content).toBeUndefined();
  });

  test("query：範圍、前綴、結果、分頁一起看，total 是全部符合的筆數", async () => {
    const dir = await freshDir();
    const cube = await openCube(dir);
    // 單節點沒有工作區維度：每一筆都是「平台本身」的紀錄（`workspace_id = null`）。
    const rows = [
      { id: "a", ts: at(2026, 3, 1, 9), action: "auth.login", result: "ok" },
      { id: "b", ts: at(2026, 3, 1, 10), action: "run.request", result: "allow" },
      { id: "c", ts: at(2026, 3, 2, 9), action: "run.execute", result: "allow" },
      { id: "d", ts: at(2026, 3, 2, 10), action: "run.policy_denied", result: "deny" },
    ];
    for (const row of rows) {
      await cube.append({
        id: row.id,
        ts: row.ts,
        actorType: "user",
        action: row.action,
        result: row.result,
      });
    }

    // 新的在前。
    const all = await cube.query({});
    expect(all.rows.map((row) => row.id)).toEqual(["d", "c", "b", "a"]);
    expect(all.total).toBe(4);

    // 分頁：total 不隨 limit 改變。
    const page2 = await cube.query({ limit: 2, offset: 2 });
    expect(page2.rows.map((row) => row.id)).toEqual(["b", "a"]);
    expect(page2.total).toBe(4);

    // `platformOnly` 現在等於「全部」：沒有別的工作區可以排除。
    expect((await cube.query({ platformOnly: true })).rows.map((row) => row.id)).toEqual([
      "d",
      "c",
      "b",
      "a",
    ]);
    // 動作是前綴比對：`run` 中三個，完整名稱只中自己。
    expect((await cube.query({ action: "run" })).total).toBe(3);
    expect((await cube.query({ action: "run.execute" })).total).toBe(1);
    expect((await cube.query({ result: "deny" })).rows.map((row) => row.id)).toEqual(["d"]);

    // 時間範圍：只命中 3/2 那兩筆。
    const since = at(2026, 3, 2, 0);
    expect((await cube.query({ since })).rows.map((row) => row.id)).toEqual(["d", "c"]);
    const until = at(2026, 3, 1, 23);
    expect((await cube.query({ until })).rows.map((row) => row.id)).toEqual(["b", "a"]);
  });

  test("actions 列出出現過的動作名", async () => {
    const dir = await freshDir();
    const cube = await openCube(dir);
    for (const action of ["auth.login", "run.request", "auth.login"]) {
      await cube.append({
        id: `au_${action}_${Math.random()}`,
        ts: at(2026, 4, 1),
        actorType: "user",
        action,
        result: "ok",
      });
    }
    expect(await cube.actions({})).toEqual(["auth.login", "run.request"]);
  });

  test("purge 刪掉整天檔案，門檻當天只砍較早的紀錄", async () => {
    const dir = await freshDir();
    const cube = await openCube(dir);
    for (const [day, hour] of [
      [1, 9],
      [1, 18],
      [2, 9],
      [2, 18],
    ] as const) {
      await cube.append({
        id: `au_${day}_${hour}`,
        ts: at(2026, 5, day, hour),
        actorType: "user",
        action: "auth.login",
        result: "ok",
      });
    }

    // 門檻 = 5/2 00:00：5/1 整天比它早 → 整個檔案刪掉。
    const result = await cube.purge({ beforeTs: at(2026, 5, 2, 0) });
    expect(result.deleted).toBe(2);
    expect((await readdir(dir)).sort()).toEqual(["2026-05-02.jsonl"]);

    // 門檻 = 5/2 12:00：只砍 09:00 那筆，18:00 留著。
    const partial = await cube.purge({ beforeTs: at(2026, 5, 2, 12) });
    expect(partial.deleted).toBe(1);
    const { rows } = await cube.query({});
    expect(rows.map((row) => row.id)).toEqual(["au_2_18"]);
  });

  test("沒有設定時用預設值：保留 180 天、每頁 200 筆", async () => {
    const dir = await freshDir();
    const cube = await openCube(dir);
    expect(await cube.describe()).toMatchObject({ retentionDays: 180, pageSize: 200 });
  });

  test("保留天數與每頁筆數來自 cube 的 config，describe() 會回報", async () => {
    const dir = await freshDir();
    const cube = await openCube(dir, { retentionDays: 2, pageSize: 25 });
    expect(await cube.describe()).toMatchObject({ retentionDays: 2, pageSize: 25 });

    // query 沒給 limit → 用 config 的 pageSize。
    for (let index = 0; index < 30; index += 1) {
      await cube.append({
        id: `au_page_${index}`,
        ts: Date.now(),
        actorType: "user",
        action: "auth.login",
        result: "ok",
      });
    }
    const page = await cube.query({});
    expect(page.total).toBe(30);
    expect(page.rows).toHaveLength(25);

    // 壞值（0／負數）要被夾回合法範圍，否則 purge 會把全部紀錄刪光。
    const clamped = await openCube(dir, { retentionDays: 0, pageSize: 9999 });
    expect(await clamped.describe()).toMatchObject({ retentionDays: 1, pageSize: 500 });
  });

  test("purge() 不給門檻時，用 cube 自己的 retentionDays 算", async () => {
    const dir = await freshDir();
    const cube = await openCube(dir, { retentionDays: 2 });
    const now = Date.now();
    const old = now - 3 * 24 * 60 * 60 * 1000;
    await cube.append({
      id: "au_old",
      ts: old,
      actorType: "user",
      action: "auth.login",
      result: "ok",
    });
    await cube.append({
      id: "au_new",
      ts: now,
      actorType: "user",
      action: "auth.login",
      result: "ok",
    });

    const before = Date.now();
    const result = await cube.purge();
    // 門檻 ≈ 現在 - 2 天（不是現在、也不是呼叫端另外給的值）。
    expect(result.retentionDays).toBe(2);
    expect(result.cutoff).toBeLessThanOrEqual(Date.now());
    expect(result.cutoff).toBeGreaterThanOrEqual(before - 2 * 24 * 60 * 60 * 1000);
    expect(result.deleted).toBe(1);
    const { rows } = await cube.query({});
    expect(rows.map((row) => row.id)).toEqual(["au_new"]);
  });

  test("purge 之後新寫的紀錄還是接著最新的 hash", async () => {
    const dir = await freshDir();
    const cube = await openCube(dir);
    await cube.append({
      id: "au_1",
      ts: at(2026, 6, 1),
      actorType: "user",
      action: "auth.login",
      result: "ok",
    });
    await cube.purge({ beforeTs: at(2026, 7, 1) });
    // 全部被刪掉之後，鏈要從空字串重新開始，不能沿用記憶體裡的舊 hash。
    const fresh = await openCube(dir);
    const written = await fresh.append({
      id: "au_2",
      ts: at(2026, 7, 1),
      actorType: "user",
      action: "auth.login",
      result: "ok",
    });
    expect(written.hash).toHaveLength(64);
    const { rows } = await fresh.query({});
    expect(rows).toHaveLength(1);
  });
});
