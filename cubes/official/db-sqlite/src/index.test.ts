/**
 * 文件表的形狀，與舊版（`api_key` 當命名空間）的遷移。
 *
 * 為什麼在 cube 裡測而不是平台：表長什麼樣子、舊資料怎麼搬，是這顆 cube 的
 * 實作細節；平台只看得到 `get`／`put`／`find` 的回應。
 *
 * 驗的是使用者定案的形狀（2026-12-10）：**一台機器人＝一個 App、一把金鑰**，
 * 文件屬於這台機器人，`collection` ＋ `doc_id` 就是身分；舊表留著多把 key 的
 * 資料時，遷移會把它們併進同一個命名空間（同一個 id 取最新的那一份）。
 */
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "bun:test";
import type { CubeContext } from "@aicubes/cube-sdk";
import cube from "./index.ts";

const root = mkdtempSync(join(tmpdir(), "aicubes-db-sqlite-"));

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

/** 只有 `path` 是這顆 cube 真的用到的設定。 */
function ctx(path: string): CubeContext {
  return {
    id: "official.db.sqlite",
    version: "1.7.0",
    config: { path },
    secrets: {},
    log: () => {},
  };
}

/** 建一個實例；回傳值直接當物件用（插槽方法就掛在上面）。 */
async function open(path: string) {
  return (await cube.create(ctx(path))) as unknown as {
    get(input: { collection: string; id: string }): { id: string; doc: unknown };
    put(input: { collection: string; id: string; doc: unknown }): { id: string; created: boolean };
    find(input: { collection: string }): { count: number };
    collections(): { collections: string[] };
    close(): void;
  };
}

describe("db-sqlite 文件表", () => {
  test("新表沒有 api_key 欄位：collection ＋ id 就是身分", async () => {
    const path = join(root, "fresh.db");
    const instance = await open(path);
    expect(instance.put({ collection: "notes", id: "n1", doc: { title: "a" } })).toEqual({
      id: "n1",
      created: true,
    });
    instance.close();

    const db = new Database(path, { readonly: true });
    const columns = (db.query("PRAGMA table_info(cube_documents)").all() as { name: string }[]).map(
      (column) => column.name,
    );
    db.close();
    expect(columns).toEqual(["collection", "doc_id", "body", "updated_at"]);
  });

  test("舊表的多把 key 併進同一個命名空間，同一個 id 取最新的", async () => {
    const path = join(root, "legacy.db");
    const legacy = new Database(path, { create: true });
    legacy.exec(`CREATE TABLE cube_documents (
      api_key TEXT NOT NULL,
      collection TEXT NOT NULL,
      doc_id TEXT NOT NULL,
      body TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (api_key, collection, doc_id)
    )`);
    const insert = legacy.query(
      "INSERT INTO cube_documents (api_key, collection, doc_id, body, updated_at) VALUES (?, ?, ?, ?, ?)",
    );
    insert.run("key-a", "notes", "n1", JSON.stringify({ v: "old" }), 1_000);
    insert.run("key-b", "notes", "n1", JSON.stringify({ v: "new" }), 2_000);
    insert.run("key-b", "notes", "n2", JSON.stringify({ v: "only" }), 1_500);
    legacy.close();

    const instance = await open(path);
    expect(instance.get({ collection: "notes", id: "n1" })).toEqual({ id: "n1", doc: { v: "new" } });
    expect(instance.find({ collection: "notes" }).count).toBe(2);
    expect(instance.collections()).toEqual({ collections: ["notes"] });
    instance.close();

    const check = new Database(path, { readonly: true });
    const tables = (check.query("SELECT name FROM sqlite_master WHERE type = 'table'").all() as {
      name: string;
    }[]).map((table) => table.name);
    check.close();
    expect(tables).toContain("cube_documents");
    expect(tables).not.toContain("cube_documents_old");

    // 已經是新表：再開一次不會再遷移，資料還在。
    const again = await open(path);
    expect(again.get({ collection: "notes", id: "n1" })).toEqual({ id: "n1", doc: { v: "new" } });
    again.close();
  });
});
