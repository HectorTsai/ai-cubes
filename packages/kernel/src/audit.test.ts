import { describe, expect, test } from "bun:test";
import { listAudit, writeAudit } from "./audit";
import { createApiKey, createUser, createWorkspace, revokeApiKey } from "./auth";
import { openStore } from "./db";

function fixture() {
  const store = openStore(":memory:");
  const user = createUser(store, {
    email: "dev@example.com",
    displayName: "Dev",
    passwordHash: "x",
    role: "developer",
  });
  const workspace = createWorkspace(store, user.id, "Dev");
  return { store, user, workspace };
}

describe("writeAudit 欄位白名單", () => {
  test("只保留白名單欄位，prompt 與自由文字一律丟棄", () => {
    const { store, workspace } = fixture();
    writeAudit(store, {
      actorType: "api_key",
      actorId: "ak_1",
      workspaceId: workspace.id,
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
    const [row] = listAudit(store, { workspaceId: workspace.id });
    const detail = JSON.parse(row.detail_json) as Record<string, unknown>;
    expect(detail.model).toBe("gpt-test");
    expect(detail.promptTokens).toBe(3);
    expect(detail.errorCode).toBe("ok");
    expect(detail.content).toBeUndefined();
    expect(detail.reasons).toBeUndefined();
    store.close();
  });
});

describe("listAudit 範圍過濾", () => {
  function seed() {
    const { store, user, workspace } = fixture();
    writeAudit(store, {
      actorType: "user",
      actorId: user.id,
      action: "setup.complete",
      resource: "system_admin",
      result: "ok",
    });
    writeAudit(store, {
      actorType: "user",
      actorId: user.id,
      workspaceId: workspace.id,
      action: "run.request",
      result: "allow",
    });
    return { store, workspace };
  }

  test("platformOnly 只回平台級操作（管理員後台）", () => {
    const { store } = seed();
    const actions = listAudit(store, { platformOnly: true }).map((row) => row.action);
    expect(actions).toEqual(["setup.complete"]);
    store.close();
  });

  test("workspaceId 只回該工作區紀錄（開發者後台）", () => {
    const { store, workspace } = seed();
    const actions = listAudit(store, { workspaceId: workspace.id }).map((row) => row.action);
    expect(actions).toEqual(["run.request"]);
    store.close();
  });
});

describe("revokeApiKey", () => {
  test("只能撤銷自己工作區的 key，重複撤銷回報失敗", () => {
    const { store, user, workspace } = fixture();
    const { row } = createApiKey(
      store,
      workspace.id,
      user.id,
      { name: "k", scopes: ["runs:create"] },
      Buffer.from("pepper"),
    );
    expect(revokeApiKey(store, "ws_other", row.id)).toBe(false);
    expect(revokeApiKey(store, workspace.id, row.id)).toBe(true);
    expect(revokeApiKey(store, workspace.id, row.id)).toBe(false);
    store.close();
  });
});
