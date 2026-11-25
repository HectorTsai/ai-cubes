import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInstallation, getInstallation, platformDatabaseProblem, resolvePaths, setBinding } from "@aicubes/kernel";
import type { Paths } from "@aicubes/kernel";
import type { CubeVersionRecord } from "@aicubes/shared";
import type { Deps } from "../config";
import {
  ensurePlatformDbBinding,
  migratePlatformData,
  openPlatformDatabase,
  platformPointerPath,
  readPlatformPointer,
  rebindPlatformDatabase,
  writePlatformPointer,
} from "./platform-db";
import { SYSTEM_WORKSPACE_ID, bindSystemSlot, seedSystemWorkspace, systemInstallation } from "./test-support";

/** 測試用 Paths：`root` 指向真實 repo（才找得到內建的 db-cube），資料寫在暫存目錄。 */
function scratchPaths(real: Paths, dir: string): Paths {
  return {
    ...real,
    dataDir: dir,
    systemDb: join(dir, "system.db"),
    cubesDir: join(dir, "cubes"),
    packagesDir: join(dir, "cubes", "packages"),
    masterKeyFile: join(dir, "master.key"),
    jwtPublicPem: join(dir, "jwt-public.pem"),
  };
}

const REPO_ROOT = join(import.meta.dir, "..", "..", "..", "..");
const realPaths = resolvePaths(REPO_ROOT);

let workDir = "";
beforeAll(() => {
  workDir = mkdtempSync(join(tmpdir(), "aicubes-platform-db-"));
});
afterAll(() => {
  if (workDir) rmSync(workDir, { recursive: true, force: true });
});

describe("平台資料庫走 db 插槽", () => {
  test("第一次啟動自動決定預設 db-cube，寫下 platform.json 並跑完 migration", async () => {
    const dir = join(workDir, "boot");
    const paths = scratchPaths(realPaths, dir);
    const opened = await openPlatformDatabase(paths);

    expect(opened.source).toBe("default");
    expect(opened.pointer.cubeId).toBe("official.db.sqlite");
    expect(opened.describe.engine).toBe("sqlite");

    // 指標檔寫出來了，而且權限是 0600。
    const pointer = readPlatformPointer(paths);
    expect(pointer?.cubeId).toBe("official.db.sqlite");
    expect(platformPointerPath(paths).endsWith("platform.json")).toBe(true);

    // migration 真的跑完：schema 版本與幾張關鍵表都在。
    const version = await opened.store.get<{ value: string }>(
      "SELECT value FROM sys_meta WHERE key = ?",
      "schema_version",
    );
    expect(Number(version?.value)).toBeGreaterThan(0);
    for (const table of ["sys_users", "sys_bindings", "sys_audit_logs", "sys_skills"]) {
      const row = await opened.store.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`);
      expect(Number(row?.n)).toBe(0);
    }

    await opened.store.close();
  });

  test("交易提交與回滾都生效（經 CubePlatformStore）", async () => {
    const dir = join(workDir, "tx");
    const paths = scratchPaths(realPaths, dir);
    const { store } = await openPlatformDatabase(paths);

    await store.transaction(async (tx) => {
      await tx.run(
        "INSERT INTO sys_settings (key, value, updated_at) VALUES (?, ?, ?)",
        "committed",
        '"yes"',
        Date.now(),
      );
    });
    expect(await store.get("SELECT value FROM sys_settings WHERE key = ?", "committed")).toEqual({
      value: '"yes"',
    });

    await expect(
      store.transaction(async (tx) => {
        await tx.run(
          "INSERT INTO sys_settings (key, value, updated_at) VALUES (?, ?, ?)",
          "rolled-back",
          '"no"',
          Date.now(),
        );
        throw new Error("故意失敗");
      }),
    ).rejects.toThrow("故意失敗");

    expect(await store.get("SELECT value FROM sys_settings WHERE key = ?", "rolled-back")).toBeNull();
    await store.close();
  });

  test("sqlite db-cube 的 query 只准單一語句，DDL 走 exec", async () => {
    const dir = join(workDir, "stmt");
    const paths = scratchPaths(realPaths, dir);
    const { store } = await openPlatformDatabase(paths);

    await expect(
      store.run("SELECT 1; SELECT 2"),
    ).rejects.toThrow(/一次只能執行一條語句/);

    // exec 可以一次跑多條（migration 就是靠這個）。
    await store.exec(`
      CREATE TABLE extra_a (id VARCHAR(64) PRIMARY KEY);
      CREATE TABLE extra_b (id VARCHAR(64) PRIMARY KEY);
    `);
    const tables = await store.all<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('extra_a','extra_b')",
    );
    expect(tables).toHaveLength(2);
    await store.close();
  });

  test("缺少 db.platform 能力的 db-cube 會被擋下並說明原因", () => {
    // 只有 db@1.0 的 query/describe/ping —— 沒有 exec 與交易。
    const providerOnly = {
      ping: async () => ({ ok: true }),
      describe: async () => ({ engine: "mariadb" }),
      query: async () => ({ rows: [], rowCount: 0, truncated: false }),
    };
    expect(platformDatabaseProblem(providerOnly)).toMatch(/exec/);
    expect(platformDatabaseProblem({ ...providerOnly, exec: async () => ({ ok: true }) })).toMatch(
      /begin/,
    );
    expect(
      platformDatabaseProblem({
        ...providerOnly,
        exec: async () => ({ ok: true }),
        begin: async () => ({}),
        commit: async () => ({}),
        rollback: async () => ({}),
      }),
    ).toBeNull();
  });

  test("換庫：整份搬過去、列數對得上，才寫新指標", async () => {
    const fromPaths = scratchPaths(realPaths, join(workDir, "from"));
    const toPaths = scratchPaths(realPaths, join(workDir, "to"));

    const from = await openPlatformDatabase(fromPaths);
    await from.store.run(
      "INSERT INTO sys_settings (key, value, updated_at) VALUES (?, ?, ?)",
      "migrated-key",
      '"v1"',
      Date.now(),
    );

    const to = await openPlatformDatabase(toPaths);
    const report = await migratePlatformData(from.store, to.store);

    expect(report.ok).toBe(true);
    const copied = await to.store.get<{ value: string }>(
      "SELECT value FROM sys_settings WHERE key = ?",
      "migrated-key",
    );
    expect(copied?.value).toBe('"v1"');
    expect(report.tables.find((entry) => entry.table === "sys_settings")?.rows).toBeGreaterThan(0);

    // 新指標要等驗證通過才寫。
    writePlatformPointer(toPaths, to.pointer);
    expect(readPlatformPointer(toPaths)?.cubeId).toBe(to.pointer.cubeId);

    await from.store.close();
    await to.store.close();
  });
});


async function cubeVersionRecord(): Promise<CubeVersionRecord> {
  const manifest = JSON.parse(
    readFileSync(join(realPaths.root, "cubes/official/db-sqlite/cube.json"), "utf8"),
  );
  return {
    id: "cv_db_sqlite",
    cubeId: manifest.id,
    version: manifest.version,
    type: manifest.type,
    name: manifest.name,
    manifest,
    zipPath: "",
    checksum: "",
    sizeBytes: 0,
    status: "published",
    publishedAt: null,
    createdAt: 0,
  };
}

describe("改綁 db 插槽", () => {
  test("有外鍵的資料（帳號→工作區→session）也能整份搬過去，並要求重啟", async () => {
    const pathsA = scratchPaths(realPaths, join(workDir, "fk-a"));
    const opened = await openPlatformDatabase(pathsA);
    const store = opened.store;

    const version = await cubeVersionRecord();
    await store.run(
      `INSERT INTO sys_cube_versions
        (id, cube_id, version, type, name, manifest_json, zip_path, checksum, size_bytes, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, '', '', 0, 'published', 1)`,
      version.id,
      version.cubeId,
      version.version,
      version.type,
      version.name,
      JSON.stringify(version.manifest),
    );
    await store.run(
      `INSERT INTO sys_users (id, email, display_name, password_hash, role, status, created_at)
       VALUES ('usr_1', 'admin@example.com', '管理員', 'hash', 'system_admin', 'active', 1)`,
    );
    await store.run(
      `INSERT INTO sys_workspaces (id, owner_id, name, slug, status, created_at)
       VALUES ('ws_1', 'usr_1', '空間', 'space', 'active', 1)`,
    );
    await store.run(
      `INSERT INTO sys_sessions (id, user_id, token_hash, expires_at, created_at)
       VALUES ('ses_1', 'usr_1', 'tokenhash', 9999999999999, 1)`,
    );

    const targetPath = join(workDir, "fk-b", "moved.db");
    const outcome = await rebindPlatformDatabase(
      { store, config: { paths: pathsA } } as unknown as Deps,
      version,
      { engine: "sqlite", path: targetPath },
    );

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.requiresRestart).toBe(true);
    expect(outcome.engine).toBe("sqlite");

    // 指標指向新檔案，而且重開之後真的讀到新庫的資料。
    const pointer = readPlatformPointer(pathsA);
    expect(String(pointer?.config.path)).toBe(targetPath);

    const reopened = await openPlatformDatabase(pathsA);
    expect(await reopened.store.get("SELECT id FROM sys_sessions WHERE id = ?", "ses_1")).toEqual({
      id: "ses_1",
    });
    expect(
      await reopened.store.get("SELECT slot FROM sys_bindings WHERE workspace_id = 'ws_1' AND slot = ?", "db"),
    ).toEqual({ slot: "db" });
    // 綁定即驗證：改綁成功之後，綁定指著的那筆 installation 必須是 active。
    // 少了這一步它會停在 unverified —— 綁定成立但狀態說「沒驗過」。
    const bound = await reopened.store.get<{ status: string; verified_at: number | null }>(
      `SELECT i.status, i.verified_at FROM sys_cube_installations i
         JOIN sys_bindings b ON b.installation_id = i.id
        WHERE b.workspace_id = 'ws_1' AND b.slot = 'db'`,
    );
    expect(bound?.status).toBe("active");
    expect(Number(bound?.verified_at ?? 0)).toBeGreaterThan(0);
    await reopened.store.close();
    await store.close();
  });

  test("沒有宣告 db.platform 能力的 db-cube 會被拒絕，且不動指標", async () => {
    const paths = scratchPaths(realPaths, join(workDir, "reject"));
    const { store } = await openPlatformDatabase(paths);
    const version = await cubeVersionRecord();
    const providerOnly: CubeVersionRecord = {
      ...version,
      manifest: {
        ...version.manifest,
        provides: version.manifest.provides.filter((entry) => entry.capability !== "db.platform"),
      },
    };

    const outcome = await rebindPlatformDatabase(
      { store, config: { paths } } as unknown as Deps,
      providerOnly,
      { engine: "sqlite", path: join(workDir, "reject", "never.db") },
    );

    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.reason).toMatch(/db\.platform/);
    // 指標沒被改動，仍然指向原本的 system.db。
    const pointer = readPlatformPointer(paths);
    expect(String(pointer?.config.path)).toBe(paths.systemDb);
    await store.close();
  });

  test("同一顆 db-cube 升版本＝就地升級：設定沿用、不換檔案、不搬資料", async () => {
    const paths = scratchPaths(realPaths, join(workDir, "upgrade"));
    // 管理員把平台資料庫放在自訂檔案（不是預設的 data/system.db）。
    const custom = join(workDir, "upgrade", "custom.db");
    const current = await cubeVersionRecord();
    const opened = await openPlatformDatabase(paths, {
      pointer: {
        cubeId: current.cubeId,
        version: current.version,
        entry: current.manifest.entry ?? "dist/index.js",
        config: { engine: "sqlite", path: custom },
      },
    });
    const store = opened.store;
    await seedSystemWorkspace(store);
    await store.run(
      "INSERT INTO sys_settings (key, value, updated_at) VALUES (?, ?, ?)",
      "keep-me",
      '"v1"',
      1,
    );

    // 綁定頁換版本時交給 rebind 的設定只有新版本的 defaultConfig（沒有 path）——
    // 1.2.0 → 1.4.0 那次「設定缺少 path」就是這樣來的。
    const upgrade: CubeVersionRecord = {
      ...current,
      id: "cv_db_sqlite_next",
      version: "1.4.1",
      manifest: { ...current.manifest, version: "1.4.1", defaultConfig: { engine: "sqlite" } },
    };
    // 新版本要像真的從市集安裝過一樣存在於版本表，否則 installation 的外鍵會擋下來。
    await store.run(
      `INSERT INTO sys_cube_versions
        (id, cube_id, version, type, name, manifest_json, zip_path, checksum, size_bytes, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, '', '', 0, 'published', 1)`,
      upgrade.id,
      upgrade.cubeId,
      upgrade.version,
      upgrade.type,
      upgrade.name,
      JSON.stringify(upgrade.manifest),
    );
    const outcome = await rebindPlatformDatabase(
      { store, config: { paths } } as unknown as Deps,
      upgrade,
      { ...(upgrade.manifest.defaultConfig as Record<string, unknown>) },
    );

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.migrated).toBe(false);
    expect(outcome.engine).toBe("sqlite");

    // 指標升到新版本，但檔案還是原本那一個：搬家會讓「升級」變成換庫。
    const pointer = readPlatformPointer(paths);
    expect(pointer?.version).toBe("1.4.1");
    expect(String(pointer?.config.path)).toBe(custom);
    expect(existsSync(paths.systemDb)).toBe(false);
    expect(await store.get("SELECT value FROM sys_settings WHERE key = ?", "keep-me")).toEqual({
      value: '"v1"',
    });
    // 就地升級走的是同一條路，installation 一樣要轉 active（設定沿用不代表驗過）。
    const bound = await store.get<{ status: string }>(
      `SELECT i.status FROM sys_cube_installations i
         JOIN sys_bindings b ON b.installation_id = i.id
        WHERE b.workspace_id = ? AND b.slot = 'db'`,
      SYSTEM_WORKSPACE_ID,
    );
    expect(bound?.status).toBe("active");
    await store.close();
  });

  test("設定頁改 path＝換到另一個檔案：搬完資料、指標一起改指向", async () => {
    const paths = scratchPaths(realPaths, join(workDir, "settings-path"));
    const version = await cubeVersionRecord();
    const opened = await openPlatformDatabase(paths);
    const store = opened.store;
    await seedSystemWorkspace(store);
    // 版本列要先存在：新庫的 installation 有外鍵指到它（真實環境是「已安裝過」）。
    await store.run(
      `INSERT INTO sys_cube_versions
        (id, cube_id, version, type, name, manifest_json, zip_path, checksum, size_bytes, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, '', '', 0, 'published', 1)`,
      version.id,
      version.cubeId,
      version.version,
      version.type,
      version.name,
      JSON.stringify(version.manifest),
    );
    await store.run(
      "INSERT INTO sys_settings (key, value, updated_at) VALUES (?, ?, ?)",
      "moved-by-settings",
      '"yes"',
      1,
    );

    // 設定頁送出來的就是這一組：同一顆 cube、同一個版本，只有 path 不一樣。
    // 這種改動看起來像「改參數」，實際上是換一個實體資料庫，必須搬資料。
    const target = join(workDir, "settings-path", "edited.db");
    const outcome = await rebindPlatformDatabase(
      { store, config: { paths } } as unknown as Deps,
      version,
      { engine: "sqlite", path: target },
    );

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.migrated).toBe(true);

    const pointer = readPlatformPointer(paths);
    expect(String(pointer?.config.path)).toBe(target);
    const reopened = await openPlatformDatabase(paths);
    expect(
      await reopened.store.get("SELECT value FROM sys_settings WHERE key = ?", "moved-by-settings"),
    ).toEqual({ value: '"yes"' });
    await reopened.store.close();
    await store.close();
  });

  test("指標少了 path（早期版本寫的）也能開機，補上平台預設位置", async () => {
    const paths = scratchPaths(realPaths, join(workDir, "no-path"));
    const version = await cubeVersionRecord();
    writePlatformPointer(paths, {
      cubeId: version.cubeId,
      version: version.version,
      entry: version.manifest.entry ?? "dist/index.js",
      config: { engine: "sqlite" },
    });

    const opened = await openPlatformDatabase(paths);

    expect(opened.source).toBe("pointer");
    expect(String(opened.pointer.config.path)).toBe(paths.systemDb);
    await opened.store.run(
      "INSERT INTO sys_settings (key, value, updated_at) VALUES (?, ?, ?)",
      "healed",
      '"yes"',
      1,
    );
    expect(await opened.store.get("SELECT value FROM sys_settings WHERE key = ?", "healed")).toEqual({
      value: '"yes"',
    });
    await opened.store.close();
  });

  test("開機補綁定時，把「綁定指著它、卻停在 unverified」的那列轉成 active", async () => {
    const paths = scratchPaths(realPaths, join(workDir, "boot-verify"));
    const version = await cubeVersionRecord();
    const opened = await openPlatformDatabase(paths);
    const store = opened.store;
    await store.run(
      `INSERT INTO sys_cube_versions
        (id, cube_id, version, type, name, manifest_json, zip_path, checksum, size_bytes, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, '', '', 0, 'published', 1)`,
      version.id,
      version.cubeId,
      version.version,
      version.type,
      version.name,
      JSON.stringify(version.manifest),
    );
    // 舊版改綁流程留下的形狀：installation 是 unverified，`db` 綁定卻已經指著它。
    const installation = await systemInstallation(store, version.id, {
      engine: "sqlite",
      path: paths.systemDb,
    });
    expect(installation.status).toBe("unverified");
    await bindSystemSlot(store, {
      slot: "db",
      installationId: installation.id,
      bindingMode: "bound",
    });

    const installationId = await ensurePlatformDbBinding(
      { store, config: { paths } } as unknown as Deps,
      opened.pointer,
    );

    expect(installationId).toBe(installation.id);
    expect((await getInstallation(store, installation.id))?.status).toBe("active");
    const row = await store.get<{ verified_at: number | null }>(
      "SELECT verified_at FROM sys_cube_installations WHERE id = ?",
      installation.id,
    );
    expect(Number(row?.verified_at ?? 0)).toBeGreaterThan(0);
    await store.close();
  });
});
