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

  test("工作區庫剛好 16 張，沒有 meta（版本記在系統庫的 workspaces 那列）", async () => {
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
      "downline_applications",
      "downlines",
      "page_assistants",
      "runs",
      "secrets",
      "skills",
      "slots",
      "upline_applications",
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

  test("v1 的 workspaces.db_pointer 會升級成 db，舊資料還在", async () => {
    const store = openRawStore(":memory:");
    // 造一個 v1 的系統庫：只有舊欄位。`ensureSystemSchema()` 的
    // `CREATE TABLE IF NOT EXISTS` 不會動它，所以一定要真的 RENAME。
    await store.exec(`CREATE TABLE workspaces (
      id VARCHAR(64) PRIMARY KEY,
      slug VARCHAR(128) NOT NULL UNIQUE,
      name VARCHAR(255) NOT NULL,
      owner_email VARCHAR(320) NOT NULL,
      kind VARCHAR(32) NOT NULL DEFAULT 'developer' CHECK (kind IN ('platform','developer')),
      db_pointer TEXT,
      schema_version BIGINT NOT NULL DEFAULT 0,
      status VARCHAR(32) NOT NULL DEFAULT 'active',
      created_at BIGINT NOT NULL
    )`);
    await store.run(
      `INSERT INTO workspaces (id, slug, name, owner_email, kind, db_pointer, schema_version, status, created_at)
       VALUES ('ws_old', 'old', '舊工作區', 'old@test.local', 'platform', ?, 1, 'active', ?)`,
      '{"kind":"cube","cubeId":"official.db.sqlite","version":"1.4.0","entry":"dist/index.js","config":{"path":"data/system.db"}}',
      Date.now(),
    );

    await ensureSystemSchema(store);

    const row = await store.get<{ db: string }>("SELECT db FROM workspaces WHERE id = 'ws_old'");
    expect(row?.db).toContain('"official.db.sqlite"');
    // 舊欄位已經不在（避免兩個欄位各說各話）。
    await expect(store.get("SELECT db_pointer FROM workspaces LIMIT 1")).rejects.toThrow();
    expect(await readSystemSchemaVersion(store)).toBe(SYSTEM_SCHEMA_VERSION);
    await store.close();
  });
});
