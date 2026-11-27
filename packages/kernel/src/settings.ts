import type { PlatformStore } from "./platform-store";

export async function getSetting<T>(
  store: PlatformStore,
  key: string,
  fallback: T,
): Promise<T> {
  const row = await store.get<{ value: string }>(
    "SELECT `value` FROM settings WHERE `key` = ?",
    key,
  );
  if (!row) return fallback;
  try {
    return JSON.parse(row.value) as T;
  } catch {
    return fallback;
  }
}

export async function setSetting(
  store: PlatformStore,
  key: string,
  value: unknown,
): Promise<void> {
  // DELETE + INSERT 而不用 `ON CONFLICT`：後者是 SQLite／PostgreSQL 語法，
  // MariaDB 要寫成 `ON DUPLICATE KEY UPDATE`。一個 key 不值得長出方言分支。
  await store.run("DELETE FROM settings WHERE `key` = ?", key);
  await store.run(
    "INSERT INTO settings (`key`, `value`, updated_at) VALUES (?, ?, ?)",
    key,
    JSON.stringify(value),
    Date.now(),
  );
}

/**
 * setup 做完了沒有（`docs/規格草案-系統資料庫.md` §2.1）。
 *
 * 記在 `meta` 而不是「`users` 有沒有列」：擁有者第 2 步就建立了，用它當判定會把
 * 人卡在第 2 步與第 4 步之間。
 */
export async function isSetupCompleted(store: PlatformStore): Promise<boolean> {
  try {
    const row = await store.get<{ value: string }>(
      "SELECT `value` FROM meta WHERE `key` = 'setup_completed'",
    );
    return row?.value === "1";
  } catch {
    return false;
  }
}

export async function markSetupCompleted(store: PlatformStore): Promise<void> {
  await store.run("DELETE FROM meta WHERE `key` = 'setup_completed'");
  await store.run("INSERT INTO meta (`key`, `value`) VALUES ('setup_completed', '1')");
  await store.run("DELETE FROM meta WHERE `key` = 'setup_completed_at'");
  await store.run(
    "INSERT INTO meta (`key`, `value`) VALUES ('setup_completed_at', ?)",
    String(Date.now()),
  );
}
