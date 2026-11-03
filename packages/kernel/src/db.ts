import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { MIGRATIONS } from "./migrations";

export class Store {
  constructor(public readonly db: Database) {}

  get<T = Record<string, unknown>>(sql: string, ...params: unknown[]): T | null {
    let query;
    try {
      query = this.db.query(sql);
    } catch (error) {
      throw new Error(`SQL error: ${(error as Error).message}\n${sql}`);
    }
    return (query.get(...(params as never[])) as T | null) ?? null;
  }

  all<T = Record<string, unknown>>(sql: string, ...params: unknown[]): T[] {
    return this.db.query(sql).all(...(params as never[])) as T[];
  }

  run(sql: string, ...params: unknown[]): void {
    this.db.query(sql).run(...(params as never[]));
  }

  exec(sql: string): void {
    this.db.exec(sql);
  }

  transaction<T>(fn: () => T): T {
    return this.db.transaction(fn)();
  }

  close(): void {
    this.db.close();
  }
}

export function openStore(path: string): Store {
  mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path, { create: true });
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec("PRAGMA busy_timeout = 5000;");
  migrate(new Store(db));
  return new Store(db);
}

function migrate(store: Store): void {
  const current = Number(
    (store.get<{ user_version: number }>("PRAGMA user_version")?.user_version ?? 0),
  );
  for (let i = current; i < MIGRATIONS.length; i += 1) {
    store.exec(MIGRATIONS[i]);
    store.exec(`PRAGMA user_version = ${i + 1};`);
  }
}

const stores = new Map<string, Store>();

export function getStore(path: string): Store {
  const existing = stores.get(path);
  if (existing) return existing;
  const store = openStore(path);
  stores.set(path, store);
  return store;
}
