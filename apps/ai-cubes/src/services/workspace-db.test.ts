/**
 * `workspaces.db`：**完整連線 JSON**（接線設定＋加密憑據）。
 *
 * 這一層要釘住三件事（規格：`docs/規格草案-工作區資料庫.md` §3）：
 *
 * 1. 換庫／改設定時，密碼**加密**寫進系統庫那一列，明文不落庫。
 * 2. 表單留空＝沿用舊密文（只改主機／port 不會把密碼清掉）。
 * 3. 讀回來的 `config` 就是**這次存進去的那一份**（頁面畫的就是真相）。
 *
 * 用官方 `db-sqlite` 當受測的 db-cube：不需要真的 MariaDB，但走的是同一條
 * `openWorkspaceDatabase()` → `ensureWorkspaceSchema()` 路徑。
 */
import { cpSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  decryptSecret,
  ensureDirs,
  ensureSystemSchema,
  getMasterKey,
  openRawStore,
  resolvePaths,
} from "@aicubes/kernel";
import type { Paths, PlatformStore } from "@aicubes/kernel";
import type { CubeVersionRecord } from "@aicubes/shared";
import type { Deps } from "../config";
import { currentWorkspaceDb, rebindWorkspaceDatabase } from "./workspace-db";

const PROJECT_ROOT = join(import.meta.dir, "../../../..");
const WORKSPACE_ID = "ws_db_test";
const CUBE_ID = "official.db.sqlite";
const CUBE_VERSION = "1.4.0";

function cubeVersion(): CubeVersionRecord {
  return {
    id: `${CUBE_ID}@${CUBE_VERSION}`,
    cubeId: CUBE_ID,
    version: CUBE_VERSION,
    type: "db-cube",
    name: "SQLite 資料庫",
    manifest: {
      schemaVersion: "1.0",
      id: CUBE_ID,
      name: "SQLite 資料庫",
      version: CUBE_VERSION,
      type: "db-cube",
      apiVersion: "^1.0.0",
      runtime: "worker",
      entry: "dist/index.js",
      secrets: [],
      defaultConfig: {},
      limits: { timeoutMs: 30000, maxConcurrency: 8, memoryMb: 128 },
    } as unknown as CubeVersionRecord["manifest"],
    zipPath: "",
    checksum: "",
    sizeBytes: 0,
    status: "published",
    publishedAt: null,
    createdAt: 0,
  };
}

describe("workspaces.db 的連線 JSON", () => {
  let root: string;
  let paths: Paths;
  let system: PlatformStore;
  let masterKey: Buffer;
  let deps: Deps;
  let dbPath: string;

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "aicubes-workspace-db-"));
    paths = resolvePaths(root);
    ensureDirs(paths);
    // `db-sqlite` 的入口（dist/index.js）要在 `cubes/official/` 底下才找得到。
    mkdirSync(join(root, "cubes", "official"), { recursive: true });
    cpSync(join(PROJECT_ROOT, "cubes", "official", "db-sqlite"), join(root, "cubes", "official", "db-sqlite"), {
      recursive: true,
    });
    masterKey = getMasterKey(paths.masterKeyFile);
    system = openRawStore(":memory:");
    await ensureSystemSchema(system);
    await system.run(
      `INSERT INTO workspaces (id, slug, name, owner_email, kind, db, schema_version, status, created_at)
       VALUES (?, 'db-test', '測試工作區', 'x@test.local', 'platform', NULL, 0, 'active', ?)`,
      WORKSPACE_ID,
      Date.now(),
    );
    deps = {
      system,
      workspaces: {
        currentId: async () => WORKSPACE_ID,
        invalidate: () => undefined,
      },
      config: { paths, masterKey },
    } as unknown as Deps;
    dbPath = join(root, "workspace.db");
  });

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  test("rebind 把密碼加密寫進 workspaces.db，明文不落庫", async () => {
    const outcome = await rebindWorkspaceDatabase(
      deps,
      cubeVersion(),
      { engine: "sqlite", path: dbPath },
      { MARIADB_PASSWORD: "p@ss-w0rd" },
    );
    expect(outcome.ok).toBe(true);
    expect(outcome.engine).toBe("sqlite");

    const row = await system.get<{ db: string }>("SELECT db FROM workspaces WHERE id = ?", WORKSPACE_ID);
    expect(row?.db).toBeTruthy();
    // 明文不能出現在系統庫那一列（只有密文）。
    expect(row!.db).not.toContain("p@ss-w0rd");

    const conn = JSON.parse(row!.db) as {
      cubeId: string;
      version: string;
      config: Record<string, unknown>;
      secrets: Record<string, string>;
    };
    expect(conn.cubeId).toBe(CUBE_ID);
    expect(conn.version).toBe(CUBE_VERSION);
    expect(conn.config.path).toBe(dbPath);
    expect(decryptSecret(conn.secrets.MARIADB_PASSWORD!, masterKey)).toBe("p@ss-w0rd");
  });

  test("不傳密碼就沿用舊密文（只改設定不會把密碼清掉）", async () => {
    const before = (
      await system.get<{ db: string }>("SELECT db FROM workspaces WHERE id = ?", WORKSPACE_ID)
    )!.db;
    const sealed = (JSON.parse(before) as { secrets: Record<string, string> }).secrets.MARIADB_PASSWORD;

    const outcome = await rebindWorkspaceDatabase(
      deps,
      cubeVersion(),
      { engine: "sqlite", path: dbPath },
      {},
    );
    expect(outcome.ok).toBe(true);

    const after = (
      await system.get<{ db: string }>("SELECT db FROM workspaces WHERE id = ?", WORKSPACE_ID)
    )!.db;
    expect((JSON.parse(after) as { secrets: Record<string, string> }).secrets.MARIADB_PASSWORD).toBe(
      sealed,
    );
  });

  test("currentWorkspaceDb 讀回同一份連線（config 是這次存的那一份）", async () => {
    const conn = await currentWorkspaceDb(deps);
    expect(conn?.cubeId).toBe(CUBE_ID);
    expect(conn?.config.path).toBe(dbPath);
    // 密文仍加密：頁面只拿 config 與「已設定哪幾把」，不該看到明文。
    expect(conn?.secrets?.MARIADB_PASSWORD).toBeTruthy();
    expect(conn?.secrets?.MARIADB_PASSWORD).not.toBe("p@ss-w0rd");
  });
});
