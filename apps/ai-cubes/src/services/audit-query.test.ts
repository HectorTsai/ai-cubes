/**
 * 稽核查詢字串與每頁筆數的測試。
 *
 * 這裡驗的是「壞輸入不會把頁面弄壞」與「分頁連結會保留篩選」——
 * 這兩件事在瀏覽器上手動點很難重現，但一旦壞掉就是空白頁或資料看不到。
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { configureAuditSink, openStore, writeAudit } from "@aicubes/kernel";
import type { AuditSink } from "@aicubes/kernel";
import {
  DEFAULT_AUDIT_PAGE_SIZE,
  MAX_AUDIT_PAGE_SIZE,
  MIN_AUDIT_PAGE_SIZE,
  auditPageData,
  auditQueryHref,
  clampAuditPageSize,
  getAuditPageSize,
  parseAuditQuery,
} from "./audit-query";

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

/**
 * 分頁測試需要真的有紀錄可以翻。稽核現在只存在 audit-cube 裡，所以用真的
 * JSONL cube（臨時目錄）——假 sink 只會證明我們自己寫的假設。
 *
 * `config` 是這顆 cube 的設定（`pageSize`／`retentionDays`），測試要靠它驗
 * 「每頁筆數來自 cube，不是平台的全域設定」。
 */
async function openCubeSink(
  dir: string,
  config: Record<string, unknown> = {},
): Promise<AuditSink> {
  const mod = (await import(pathToFileURL(CUBE_ENTRY).href)) as {
    default?: { create?: (ctx: unknown) => Promise<unknown> };
    create?: (ctx: unknown) => Promise<unknown>;
  };
  const factory = mod.default ?? mod;
  const cube = (await factory.create!({
    id: "official.audit.jsonl",
    config: { dir, ...config },
    secrets: {},
    log: () => {},
  })) as {
    describe(): Promise<Record<string, unknown>>;
    append(input: unknown): Promise<{ id: string; hash: string }>;
    query(filter: unknown): Promise<{ rows: never[]; total: number }>;
    actions(filter: unknown): Promise<string[]>;
    purge(input: { beforeTs?: number }): Promise<{ deleted: number }>;
  };
  return {
    driver: "jsonl",
    describe: () => cube.describe(),
    append: (input) => cube.append(input),
    query: (filter) => cube.query(filter),
    actions: (filter) => cube.actions(filter ?? {}),
    async purge(beforeTs) {
      const { deleted } = await cube.purge(beforeTs === undefined ? {} : { beforeTs });
      return { deleted, cutoff: null, days: null };
    },
    async close() {},
  };
}

function queryFrom(params: Record<string, string>): (key: string) => string | undefined {
  return (key) => params[key];
}

describe("parseAuditQuery", () => {
  test("空查詢＝無條件、第 1 頁", () => {
    const state = parseAuditQuery(queryFrom({}));
    expect(state.filters).toEqual({
      action: undefined,
      result: undefined,
      since: undefined,
      until: undefined,
    });
    expect(state.page).toBe(1);
    expect(state.params).toEqual({});
    expect(state.form).toEqual({ action: undefined, result: undefined, from: undefined, to: undefined });
  });

  test("日期換成在地時區的當天邊界（結束含當天最後一毫秒）", () => {
    const state = parseAuditQuery(queryFrom({ from: "2026-11-18", to: "2026-11-18" }));
    const start = new Date(2026, 10, 18, 0, 0, 0, 0).getTime();
    const end = new Date(2026, 10, 19, 0, 0, 0, 0).getTime() - 1;
    expect(state.filters.since).toBe(start);
    expect(state.filters.until).toBe(end);
    expect(state.form.from).toBe("2026-11-18");
  });

  test("壞掉的動作、結果、日期與頁碼一律當沒填", () => {
    const state = parseAuditQuery(
      queryFrom({ action: "run execute!!", result: "maybe", from: "18/11/2026", page: "-3" }),
    );
    expect(state.filters.action).toBeUndefined();
    expect(state.filters.result).toBeUndefined();
    expect(state.form.from).toBeUndefined();
    expect(state.page).toBe(1);
    expect(state.params).toEqual({});
  });

  test("合法條件會留在 params，分頁連結才帶得走", () => {
    const state = parseAuditQuery(
      queryFrom({ action: "run", result: "deny", from: "2026-11-17", to: "2026-11-18" }),
    );
    expect(state.filters.action).toBe("run");
    expect(state.filters.result).toBe("deny");
    expect(state.params).toEqual({
      action: "run",
      result: "deny",
      from: "2026-11-17",
      to: "2026-11-18",
    });
  });
});

describe("auditQueryHref", () => {
  test("page=1 省略頁碼，其他頁保留篩選", () => {
    const params = { action: "run", result: "deny" };
    expect(auditQueryHref("/admin/audit", params, 1)).toBe("/admin/audit?action=run&result=deny");
    expect(auditQueryHref("/admin/audit", params, 3)).toBe(
      "/admin/audit?action=run&result=deny&page=3",
    );
    expect(auditQueryHref("/admin/audit", {}, 1)).toBe("/admin/audit");
  });
});

describe("每頁筆數（來自 audit-cube 的設定）", () => {
  test("夾在 25–500，壞值回預設 200", () => {
    expect(clampAuditPageSize(undefined)).toBe(DEFAULT_AUDIT_PAGE_SIZE);
    expect(clampAuditPageSize("abc")).toBe(DEFAULT_AUDIT_PAGE_SIZE);
    expect(clampAuditPageSize(1)).toBe(MIN_AUDIT_PAGE_SIZE);
    expect(clampAuditPageSize(9999)).toBe(MAX_AUDIT_PAGE_SIZE);
    expect(clampAuditPageSize("120")).toBe(120);
    expect(clampAuditPageSize(99.6)).toBe(100);
  });

  test("沒有 sink 時回平台預設 200", async () => {
    configureAuditSink(null);
    expect(await getAuditPageSize()).toBe(DEFAULT_AUDIT_PAGE_SIZE);
  });

  test("cube 的 config.pageSize 決定每頁筆數，describe() 也回報它", async () => {
    const dir = await mkdtemp(join(tmpdir(), "audit-page-size-"));
    try {
      const sink = await openCubeSink(dir, { pageSize: 25, retentionDays: 30 });
      configureAuditSink(sink);
      expect(await getAuditPageSize()).toBe(MIN_AUDIT_PAGE_SIZE);
      // 保留天數跟每頁筆數一樣：cube 自己說，平台照抄。
      expect(await sink.describe()).toMatchObject({ pageSize: 25, retentionDays: 30 });
    } finally {
      configureAuditSink(null);
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("cube 沒宣告 pageSize 時回平台預設 200", async () => {
    const dir = await mkdtemp(join(tmpdir(), "audit-page-size-"));
    try {
      configureAuditSink(await openCubeSink(dir));
      expect(await getAuditPageSize()).toBe(DEFAULT_AUDIT_PAGE_SIZE);
    } finally {
      configureAuditSink(null);
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("auditPageData", () => {
  let dir: string | null = null;

  afterEach(async () => {
    configureAuditSink(null);
    if (dir) await rm(dir, { recursive: true, force: true });
    dir = null;
  });

  /** `pageSize` 傳進 cube 的 config —— 每頁筆數是 cube 的設定，不是平台的。 */
  async function seed(count: number, pageSize?: number) {
    const store = await openStore(":memory:");
    dir = await mkdtemp(join(tmpdir(), "audit-page-"));
    configureAuditSink(await openCubeSink(dir, pageSize ? { pageSize } : {}));
    for (let index = 0; index < count; index += 1) {
      await writeAudit(store, {
        actorType: "user",
        action: index % 2 === 0 ? "run.execute" : "auth.login",
        result: "ok",
      });
      await Bun.sleep(1);
    }
    return store;
  }

  test("先算總數再夾頁碼：?page=999 拿到最後一頁而不是空頁", async () => {
    // 每頁 25 筆 → 5 筆只有 1 頁，任何頁碼都夾成 1。
    const store = await seed(5, MIN_AUDIT_PAGE_SIZE);
    const single = await auditPageData(store, {}, queryFrom({ page: "999" }));
    expect(single.total).toBe(5);
    expect(single.pageCount).toBe(1);
    expect(single.page).toBe(1);
    expect(single.logs).toHaveLength(5);
    await store.close();
  });

  test("篩選同時套在清單與總數上", async () => {
    const store = await seed(6);
    const state = await auditPageData(store, {}, queryFrom({ action: "run" }));
    expect(state.total).toBe(3);
    expect(state.logs.every((log) => log.action === "run.execute")).toBe(true);
    expect(state.page).toBe(1);
    // datalist 來源跟著範圍走，但不是跟著篩選走（否則選過就看不到其他動作）。
    expect(state.actions).toEqual(["auth.login", "run.execute"]);
    await store.close();
  });

  test("limit/offset 真的換頁：30 筆、每頁 25 → 兩頁且不重複", async () => {
    const store = await seed(30, MIN_AUDIT_PAGE_SIZE);
    const first = await auditPageData(store, {}, queryFrom({ page: "1" }));
    const second = await auditPageData(store, {}, queryFrom({ page: "2" }));
    expect(first.total).toBe(30);
    expect(first.pageCount).toBe(2);
    expect(first.logs).toHaveLength(25);
    expect(second.page).toBe(2);
    expect(second.logs).toHaveLength(5);
    const ids = new Set([...first.logs, ...second.logs].map((log) => log.id));
    expect(ids.size).toBe(30);
    await store.close();
  });
});
