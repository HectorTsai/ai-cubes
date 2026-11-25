import { describe, expect, test } from "bun:test";
import { openRawStore } from "./db";
import type { PlatformStore } from "./platform-store";
import {
  SYSTEM_SCHEMA_VERSION,
  WORKSPACE_SCHEMA_STATEMENTS,
  ensureSystemSchema,
  ensureWorkspaceSchema,
  readSystemSchemaVersion,
} from "./schema";

async function tableNames(store: PlatformStore): Promise<string[]> {
  const rows = await store.all<{ name: string }>(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
  );
  return rows.map((row) => row.name);
}

describe("schema 分家", () => {
  test("系統庫剛好 5 張，沒有 sys_ 前綴，也碰不到業務表", async () => {
    const store = openRawStore(":memory:");
    await ensureSystemSchema(store);

    expect(await tableNames(store)).toEqual(["jwt_keys", "meta", "sessions", "settings", "workspaces"]);
    expect(await readSystemSchemaVersion(store)).toBe(SYSTEM_SCHEMA_VERSION);

    // 業務表一張都不該在這邊（尤其是 users：它在工作區庫）。
    for (const name of ["users", "bindings", "cube_versions", "skills", "runs", "api_keys"]) {
      expect(await tableNames(store)).not.toContain(name);
    }
    await store.close();
  });

  test("工作區庫剛好 13 張，沒有 meta（版本記在系統庫的 workspaces 那列）", async () => {
    const store = openRawStore(":memory:");
    await ensureWorkspaceSchema(store);

    const names = await tableNames(store);
    expect(names).toEqual([
      "agent_nodes",
      "api_keys",
      "assistants",
      "bindings",
      "cube_installations",
      "cube_versions",
      "page_assistants",
      "runs",
      "secrets",
      "skills",
      "slots",
      "usage_records",
      "users",
    ]);
    expect(names).not.toContain("meta");
    expect(names.filter((name) => name.startsWith("sys_"))).toEqual([]);
    await store.close();
  });

  test("兩邊的 DDL 沒有共用的表名", async () => {
    const system = openRawStore(":memory:");
    await ensureSystemSchema(system);
    const workspace = openRawStore(":memory:");
    await ensureWorkspaceSchema(workspace);

    const systemTables = new Set(await tableNames(system));
    const shared = (await tableNames(workspace)).filter((name) => systemTables.has(name));
    expect(shared).toEqual([]);
    await system.close();
    await workspace.close();
  });

  test("重跑 ensureSystemSchema 不會炸（開機每次都會跑）", async () => {
    const store = openRawStore(":memory:");
    await ensureSystemSchema(store);
    await ensureSystemSchema(store);
    expect(await readSystemSchemaVersion(store)).toBe(SYSTEM_SCHEMA_VERSION);
    await store.close();
  });

  test("工作區 DDL 不含 sqlite 專屬語法（要能原樣丟給 MariaDB）", () => {
    for (const statement of WORKSPACE_SCHEMA_STATEMENTS) {
      expect(statement).not.toContain("AUTOINCREMENT");
      expect(statement).not.toContain("WITHOUT ROWID");
      expect(statement).not.toContain("PRAGMA");
    }
  });
});
