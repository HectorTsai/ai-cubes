import type { Store } from "./db";

export function getSetting<T>(store: Store, key: string, fallback: T): T {
  const row = store.get<{ value: string }>("SELECT value FROM sys_settings WHERE key = ?", key);
  if (!row) return fallback;
  try {
    return JSON.parse(row.value) as T;
  } catch {
    return fallback;
  }
}

export function setSetting(store: Store, key: string, value: unknown): void {
  store.run(
    `INSERT INTO sys_settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    key,
    JSON.stringify(value),
    Date.now(),
  );
}

export function isBootstrapComplete(store: Store): boolean {
  return getSetting<boolean>(store, "bootstrap.completed", false) === true;
}

export function markBootstrapComplete(store: Store): void {
  setSetting(store, "bootstrap.completed", true);
  setSetting(store, "bootstrap.completed_at", new Date().toISOString());
}
