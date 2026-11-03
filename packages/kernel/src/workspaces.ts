import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { Paths } from "./config";
import { newId } from "@cubeforge/shared";

export function provisionWorkspaceDb(paths: Paths, workspaceId: string): string {
  const file = `${paths.workspacesDir}/${workspaceId}.db`;
  mkdirSync(dirname(file), { recursive: true });
  const db = new Database(file, { create: true });
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec(`
    CREATE TABLE IF NOT EXISTS app_kv (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS app_events (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL,
      payload TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
  `);
  db.close();
  return file;
}

export function provisionSharedDb(paths: Paths): string {
  mkdirSync(dirname(paths.sharedDb), { recursive: true });
  const db = new Database(paths.sharedDb, { create: true });
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec(`
    CREATE TABLE IF NOT EXISTS shared_kv (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS shared_notes (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
  `);
  db.close();
  return paths.sharedDb;
}

export function seedSharedData(paths: Paths): void {
  const db = new Database(paths.sharedDb, { create: true });
  const exists = db.query("SELECT id FROM shared_notes LIMIT 1").get();
  if (!exists) {
    db.query(
      "INSERT INTO shared_notes (id, title, body, created_at) VALUES (?, ?, ?, ?)",
    ).run(
      newId("note"),
      "平台公告",
      "歡迎使用 CubeForge。此資料存放在平台共用的 db-cube。",
      Date.now(),
    );
  }
  db.close();
}
