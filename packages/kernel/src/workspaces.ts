import type { Paths } from "./config";
import { openRawStore } from "./db";
import { newId } from "@aicubes/shared";

// 開發者業務資料採 BYO DB：平台不代建、不託管工作區資料庫，
// 開發者自行準備資料庫並透過所選的 db-cube 接入。
//
// 這裡的 `shared.db` 只是「平台共用資料」的示範容器，不是系統庫也不是任何
// 工作區庫。系統庫是 `data/platform.db`（5 張表）；每個工作區的資料在它自己
// `db` 插槽綁的 db-cube 裡（`docs/規格草案-工作區資料庫.md` §2）。
export async function provisionSharedDb(paths: Paths): Promise<string> {
  const store = openRawStore(paths.sharedDb);
  try {
    await store.exec(`
      CREATE TABLE IF NOT EXISTS shared_kv (
        key VARCHAR(255) PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at BIGINT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS shared_notes (
        id VARCHAR(64) PRIMARY KEY,
        title TEXT NOT NULL,
        body TEXT NOT NULL,
        created_at BIGINT NOT NULL
      );
    `);
  } finally {
    await store.close();
  }
  return paths.sharedDb;
}

export async function seedSharedData(paths: Paths): Promise<void> {
  const store = openRawStore(paths.sharedDb);
  try {
    const exists = await store.get("SELECT id FROM shared_notes LIMIT 1");
    if (!exists) {
      await store.run(
        "INSERT INTO shared_notes (id, title, body, created_at) VALUES (?, ?, ?, ?)",
        newId("note"),
        "平台公告",
        "歡迎使用 Ai-Cubes。此資料存放在平台共用的 db-cube。",
        Date.now(),
      );
    }
  } finally {
    await store.close();
  }
}
