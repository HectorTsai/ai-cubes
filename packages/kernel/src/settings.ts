import type { PlatformStore } from "./platform-store";

export async function getSetting<T>(
  store: PlatformStore,
  key: string,
  fallback: T,
): Promise<T> {
  const row = await store.get<{ value: string }>(
    "SELECT `value` FROM sys_settings WHERE `key` = ?",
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
  await store.run("DELETE FROM sys_settings WHERE `key` = ?", key);
  await store.run(
    "INSERT INTO sys_settings (`key`, `value`, updated_at) VALUES (?, ?, ?)",
    key,
    JSON.stringify(value),
    Date.now(),
  );
}

export async function isBootstrapComplete(store: PlatformStore): Promise<boolean> {
  return (await getSetting<boolean>(store, "bootstrap.completed", false)) === true;
}

export async function markBootstrapComplete(store: PlatformStore): Promise<void> {
  await setSetting(store, "bootstrap.completed", true);
  await setSetting(store, "bootstrap.completed_at", new Date().toISOString());
}
