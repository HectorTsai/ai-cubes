import { afterEach, describe, expect, test } from "bun:test";
import { countAudit, listAudit, listAuditActions, purgeAudit, writeAudit } from "./audit";
import { configureAuditSink } from "./audit-sink";
import type { AuditAppendInput, AuditSink } from "./audit-sink";
import type { AuditRow } from "./audit";
import { createApiKey, createUser, createWorkspace, revokeApiKey } from "./auth";
import { openStore } from "./db";

/**
 * 假 sink：只記下「平台丟了什麼過來」，查詢回固定資料。
 *
 * 真正的過濾／分頁／刪除邏輯在 audit-cube 裡（`cubes/official/audit-jsonl`），
 * 由 `apps/ai-cubes/src/services/audit-sink.test.ts` 用真實檔案測；這裡只驗
 * kernel 這一層的契約：沒有 sink 就不寫、有 sink 就把白名單後的欄位送進去。
 */
function fakeSink(rows: AuditRow[] = [], driver = "fake"): {
  sink: AuditSink;
  state: { lastAppend: AuditAppendInput | null; purged: number | null | undefined };
} {
  const state: { lastAppend: AuditAppendInput | null; purged: number | null | undefined } = {
    lastAppend: null,
    purged: null,
  };
  return {
    state,
    sink: {
      driver,
      async describe() {
        return { driver };
      },
      async append(input) {
        state.lastAppend = input;
        return { id: input.id, hash: "h" };
      },
      async query(filter) {
        const offset = filter.offset ?? 0;
        const limit = filter.limit ?? 100;
        return { rows: rows.slice(offset, offset + limit), total: rows.length };
      },
      async actions() {
        return [...new Set(rows.map((row) => row.action))].sort();
      },
      async purge(beforeTs) {
        state.purged = beforeTs;
        return { deleted: 3, cutoff: null, days: null };
      },
      async close() {},
    },
  };
}

afterEach(() => {
  configureAuditSink(null);
});

describe("沒有 audit sink 時", () => {
  test("writeAudit 不寫任何東西，但照樣回傳 id", async () => {
    // 呼叫端不需要知道稽核開不開；它只需要一個 id 可以放進 detail。
    const id = await writeAudit(null, {
      actorType: "system",
      action: "setup.complete",
      result: "ok",
    });
    expect(id.startsWith("au")).toBe(true);
  });

  test("查詢一律回空，刪除回 0 筆", async () => {
    expect(await listAudit(null)).toEqual([]);
    expect(await countAudit(null)).toBe(0);
    expect(await listAuditActions(null)).toEqual([]);
    expect(await purgeAudit(null, Date.now())).toEqual({
      deleted: 0,
      driver: "none",
      cutoff: null,
      days: null,
    });
  });
});

describe("有 audit sink 時", () => {
  test("detail 只保留白名單欄位，prompt 與自由文字一律丟棄", async () => {
    const { sink, state } = fakeSink();
    configureAuditSink(sink);
    await writeAudit(null, {
      actorType: "api_key",
      actorId: "ak_1",
      workspaceId: "ws_1",
      action: "run.request",
      result: "allow",
      detail: {
        model: "gpt-test",
        promptTokens: 3,
        content: "使用者的訊息內容",
        reasons: ["free text"],
        errorCode: "ok",
      },
    });
    const sent = state.lastAppend;
    expect(sent).not.toBeNull();
    expect(sent?.detail).toEqual({ model: "gpt-test", promptTokens: 3, errorCode: "ok" });
    expect(sent?.workspaceId).toBe("ws_1");
  });

  test("查詢與刪除都交給 sink，kernel 不再自己過濾", async () => {
    const rows: AuditRow[] = [
      {
        id: "au_2",
        ts: 200,
        actor_type: "user",
        actor_id: null,
        workspace_id: null,
        action: "auth.login",
        resource: null,
        result: "ok",
        detail_json: "{}",
        hash: "h2",
      },
      {
        id: "au_1",
        ts: 100,
        actor_type: "user",
        actor_id: null,
        workspace_id: null,
        action: "auth.logout",
        resource: null,
        result: "ok",
        detail_json: "{}",
        hash: "h1",
      },
    ];
    const { sink, state } = fakeSink(rows, "jsonl");
    configureAuditSink(sink);

    expect((await listAudit(null, { limit: 1, offset: 0 })).map((row) => row.id)).toEqual(["au_2"]);
    expect((await listAudit(null, { limit: 1, offset: 1 })).map((row) => row.id)).toEqual(["au_1"]);
    expect(await countAudit(null)).toBe(2);
    expect(await listAuditActions(null)).toEqual(["auth.login", "auth.logout"]);

    const purged = await purgeAudit(null, 12345);
    expect(purged).toEqual({ deleted: 3, driver: "jsonl", cutoff: null, days: null });
    expect(state.purged).toBe(12345);

    // 不給門檻 = 讓 sink 用自己的設定算（保留期是它的參數，不是平台的）。
    await purgeAudit(null);
    expect(state.purged).toBeUndefined();
  });
});

async function fixture() {
  const store = await openStore(":memory:");
  const user = await createUser(store, {
    email: "dev@example.com",
    displayName: "Dev",
    passwordHash: "x",
    role: "developer",
  });
  const workspace = await createWorkspace(store, user.id, "Dev");
  return { store, user, workspace };
}

describe("revokeApiKey", () => {
  test("只能撤銷自己工作區的 key，重複撤銷回報失敗", async () => {
    const { store, user, workspace } = await fixture();
    const { row } = await createApiKey(
      store,
      workspace.id,
      user.id,
      { name: "k", scopes: ["runs:create"] },
      Buffer.from("pepper"),
    );
    expect(await revokeApiKey(store, "ws_other", row.id)).toBe(false);
    expect(await revokeApiKey(store, workspace.id, row.id)).toBe(true);
    expect(await revokeApiKey(store, workspace.id, row.id)).toBe(false);
    await store.close();
  });
});
