import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { openStore } from "@aicubes/kernel";
import type { AuditRow, PlatformStore } from "@aicubes/kernel";

/**
 * 真的把 `official.audit.db` 載進來測，配一個真的（記憶體）平台 store。
 *
 * 這顆 Cube 的邏輯全在 SQL 裡：hash 鏈的順序（`seq`）、篩選、分頁、保留期
 * 刪除、建表。用假 store 測只會測到自己對 SQL 的假設，所以這裡直接跑
 * 平台 migration 出來的那張表 —— 順便驗「平台建的 DDL 跟 cube 用的是同一張」。
 */
const CUBE_ENTRY = join(
  import.meta.dir,
  "..",
  "..",
  "..",
  "..",
  "cubes",
  "official",
  "audit-db",
  "src",
  "index.ts",
);

const DAY = 24 * 60 * 60 * 1000;

interface AuditCube {
  describe(): Promise<{
    driver: string;
    table: string;
    records: number;
    retentionDays: number;
    pageSize: number;
    firstTs: number | null;
    lastTs: number | null;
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
}

type Ctx = { id?: string; config?: Record<string, unknown>; slots?: Record<string, unknown> };

async function openCube(ctx: Ctx): Promise<AuditCube> {
  const mod = (await import(pathToFileURL(CUBE_ENTRY).href)) as {
    default?: { create?: (value: unknown) => Promise<unknown> };
    create?: (value: unknown) => Promise<unknown>;
  };
  const factory = mod.default ?? mod;
  if (typeof factory.create !== "function") throw new Error("audit-cube 沒有匯出 create()");
  return (await factory.create({
    id: "official.audit.db",
    config: {},
    secrets: {},
    log: () => {},
    ...ctx,
  })) as AuditCube;
}

/** 測試用的 store 收集起來，`afterEach` 一律關掉（記憶體 DB 也是資源）。 */
const stores: PlatformStore[] = [];

async function openTestStore(): Promise<PlatformStore> {
  const store = await openStore(":memory:");
  stores.push(store);
  return store;
}

afterEach(async () => {
  while (stores.length > 0) await stores.pop()?.close();
});

function record(overrides: Record<string, unknown> = {}) {
  return {
    id: `log_${Math.random().toString(36).slice(2, 10)}`,
    ts: Date.now(),
    actorType: "user",
    actorId: "usr_1",
    action: "auth.login",
    resource: "session",
    result: "ok",
    detail: { ip: "127.0.0.1" },
    ...overrides,
  };
}

describe("official.audit.db（DB 稽核日誌）", () => {
  test("沒有資料庫插槽就拒絕建立，訊息指出要先綁定 資料庫插槽", async () => {
    await expect(openCube({})).rejects.toThrow(/資料庫插槽/);
    // 連 slots 傳了但沒有 db 也不行（不是「有物件就好」）。
    await expect(openCube({ slots: { db: {} } })).rejects.toThrow(/資料庫插槽/);
  });

  test("表由 cube 自己建（不再由平台 schema 代建），重開也不會撞", async () => {
    // 稽核 sink 的表是**這顆 cube 自己的**，不屬於系統庫的 21 張表
    // （`packages/kernel/src/schema.ts`）。平台只負責把資料庫插槽給它。
    const store = await openTestStore();
    const cube = await openCube({ slots: { db: store } });
    expect((await cube.describe()).table).toBe("audit_db");
    const row = await store.get<{ n: number }>("SELECT COUNT(*) AS n FROM audit_db");
    expect(Number(row?.n)).toBe(0);
    // 第二顆 instance 對同一個庫再開一次：`IF NOT EXISTS` 不能炸。
    const again = await openCube({ slots: { db: store } });
    expect((await again.describe()).table).toBe("audit_db");
  });

  test("append 回傳的 hash 就是存進去的那一筆，新紀錄排前面", async () => {
    const store = await openTestStore();
    const cube = await openCube({ slots: { db: store } });
    const now = Date.now();
    const first = await cube.append(record({ ts: now - 2000, action: "auth.login" }));
    const second = await cube.append(record({ ts: now, action: "run.execute" }));

    expect(first.hash).toHaveLength(64);
    expect(second.hash).not.toBe(first.hash);

    const { rows, total } = await cube.query();
    expect(total).toBe(2);
    expect(rows[0].id).toBe(second.id);
    expect(rows[1].id).toBe(first.id);
    expect(rows[0].hash).toBe(second.hash);
    expect(rows[1].hash).toBe(first.hash);
  });

  test("detail 只留白名單欄位（自由文字不會進資料庫）", async () => {
    const store = await openTestStore();
    const cube = await openCube({ slots: { db: store } });
    await cube.append(
      record({ detail: { ip: "10.0.0.1", prompt: "不該被寫進稽核", slot: "audit", sizeBytes: 12 } }),
    );
    const { rows } = await cube.query();
    expect(JSON.parse(rows[0].detail_json)).toEqual({ ip: "10.0.0.1", slot: "audit", sizeBytes: 12 });
  });

  test("篩選：動作前綴（含底線的動作名不會被當萬用字元）、工作區、平台級", async () => {
    const store = await openTestStore();
    const cube = await openCube({ slots: { db: store } });
    await cube.append(record({ action: "run.execute", workspaceId: "ws_a" }));
    await cube.append(record({ action: "run_request", workspaceId: "ws_a" }));
    await cube.append(record({ action: "auth.login", workspaceId: null }));

    // `_` 在 LIKE 裡是萬用字元；用 substr 比對時 `run_` 只中自己。
    const underscore = await cube.query({ action: "run_" });
    expect(underscore.total).toBe(1);
    expect((await cube.query({ action: "run" })).total).toBe(2);

    expect((await cube.query({ workspaceId: "ws_a" })).total).toBe(2);
    expect((await cube.query({ platformOnly: true })).total).toBe(1);
    expect(await cube.actions()).toEqual(["auth.login", "run.execute", "run_request"]);
  });

  test("分頁：total 是符合條件的全部筆數，不是本頁", async () => {
    const store = await openTestStore();
    const cube = await openCube({ slots: { db: store }, config: { pageSize: 25 } });
    const base = Date.now();
    for (let index = 0; index < 30; index += 1) {
      await cube.append(record({ ts: base + index, action: "run.execute", id: `log_${index}` }));
    }
    const page = await cube.query({ limit: 10, offset: 20 });
    expect(page.total).toBe(30);
    expect(page.rows).toHaveLength(10);
    expect(page.rows[0].id).toBe("log_9");
    // 沒給 limit 就用 cube 自己的 pageSize。
    expect((await cube.query()).rows).toHaveLength(25);
    // 上限 500，不讓人手改 query 把整張表拉出來。
    expect((await cube.query({ limit: 9999 })).rows).toHaveLength(30);
    expect((await cube.describe()).pageSize).toBe(25);
  });

  test("保留期：指定門檻只刪更早的；不給門檻就用 cube 的 retentionDays", async () => {
    const store = await openTestStore();
    const cube = await openCube({ slots: { db: store }, config: { retentionDays: 30 } });
    const now = Date.now();
    await cube.append(record({ ts: now - 40 * DAY, id: "log_old", action: "auth.login" }));
    await cube.append(record({ ts: now - 10 * DAY, id: "log_keep", action: "auth.login" }));

    const cutoff = now - 20 * DAY;
    const byThreshold = await cube.purge({ beforeTs: cutoff });
    expect(byThreshold.deleted).toBe(1);
    expect(byThreshold.cutoff).toBe(cutoff);
    expect((await cube.query()).total).toBe(1);

    await cube.append(record({ ts: now - 40 * DAY, id: "log_old2", action: "run.execute" }));
    const byConfig = await cube.purge();
    expect(byConfig.deleted).toBe(1);
    expect(byConfig.retentionDays).toBe(30);
    expect(Math.abs(byConfig.cutoff - (Date.now() - 30 * DAY))).toBeLessThan(2000);
    expect((await cube.describe()).records).toBe(1);
  });

  test("重開一顆 cube（換 instance）時 seq 與 hash 鏈接得下去", async () => {
    const store = await openTestStore();
    const first = await openCube({ slots: { db: store } });
    await first.append(record({ id: "log_a", action: "auth.login" }));
    await first.close();

    const second = await openCube({ slots: { db: store } });
    const appended = await second.append(record({ id: "log_b", action: "auth.login" }));
    const { rows, total } = await second.query();
    expect(total).toBe(2);
    expect(rows[0].hash).toBe(appended.hash);
    expect(rows[0].hash).not.toBe(rows[1].hash);
  });
});
