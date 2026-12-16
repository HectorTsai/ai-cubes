import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  createInstallation,
  createSession,
  createUser,
  deriveSubkey,
  ensureDirs,
  getBinding,
  getMasterKey,
  installSlot,
  markSetupCompleted,
  openStore,
  resolvePaths,
} from "@aicubes/kernel";
import type { PlatformStore } from "@aicubes/kernel";
import type { SlotDefinition } from "@aicubes/shared";
import type { AppConfig, Deps } from "../config";
import { createApp } from "../app";
import { bindSlot, testDeps } from "../services/test-support";

/**
 * `POST /bindings/:slot` 的「解除綁定」（送空的 `versionId`）。
 *
 * 兩條路徑外觀一樣，語意不同：
 *
 * - `db`：那顆是**擁有者 App 的資料庫**，平台不讀它（平台規劃書 §3），所以解綁
 *   就真的刪列 —— 這個插槽回到「還沒綁」。真的需要庫的 App 會在
 *   `verifyBoundScope()` 亮成「缺插槽」，接回去就好。以前這裡直接拒絕，畫面
 *   選單卻照樣給「不使用任何 Cube」，等於按了沒用。
 * - `audit`：一定要留下「管理員明確不要」的痕跡（`binding_mode = 'none'`）。
 *   只刪列的話，開機與 `reloadPlatformSlot()` 都會經過 `ensureAuditBinding()`
 *   把它補回來，解綁就成了假動作。
 *
 * 這裡走真的 HTTP 路徑，因為被修掉的正是「路由擋住、畫面照給」那個縫。
 */
const DB_SLOT: SlotDefinition = {
  key: "db",
  name: "資料庫插槽",
  nameEn: "db-slot",
  hint: "擁有者 App 的資料庫（選配）。平台自己不讀它。",
  cubeType: "db-cube",
  core: false,
  place: "public",
  capabilities: [{ capability: "db.provider", version: "^1.0" }],
  extraLinks: [],
};

const AUDIT_SLOT: SlotDefinition = {
  key: "audit",
  name: "稽核插槽",
  nameEn: "audit-slot",
  hint: "",
  cubeType: "audit-cube",
  core: false,
  place: "platform",
  capabilities: [{ capability: "audit.entry", version: "^1.0" }],
  extraLinks: [],
};

describe("POST /bindings/:slot：解除綁定", () => {
  let root: string;
  let store: PlatformStore;
  let deps: Deps;
  let app: ReturnType<typeof createApp>;
  let ownerCookie: string;

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "aicubes-unbind-"));
    const paths = resolvePaths(root);
    ensureDirs(paths);
    const masterKey = getMasterKey(paths.masterKeyFile);
    store = await openStore(paths.systemDb);
    deps = testDeps(store, {
      port: 0,
      hostname: "127.0.0.1",
      publicUrl: "http://localhost:7000",
      internalPort: 0,
      nodeId: "test",
      paths,
      masterKey,
      apiKeyPepper: deriveSubkey(masterKey, "api-key-pepper"),
      masterKeyFile: paths.masterKeyFile,
    } as AppConfig);
    app = createApp(deps);

    const owner = await createUser(store, {
      email: "owner@example.com",
      displayName: "擁有者",
      passwordHash: "x",
      role: "owner",
    });
    ownerCookie = `cf_session=${(await createSession(store, { userId: owner.id }, {})).token}`;
    await markSetupCompleted(store);

    await installSlot(store, {
      resourceId: "official.slot.db",
      version: "1.1.0",
      definition: DB_SLOT,
    });
    await installSlot(store, {
      resourceId: "official.slot.audit",
      version: "1.0.0",
      definition: AUDIT_SLOT,
    });
  });

  afterAll(async () => {
    await store?.close();
    rmSync(root, { recursive: true, force: true });
  });

  const unbind = (slot: string) =>
    app.request(`/bindings/${slot}`, {
      method: "POST",
      headers: {
        cookie: ownerCookie,
        "content-type": "application/x-www-form-urlencoded",
      },
      // 選「— 不使用任何 Cube（解除綁定）—」時送出來的就是空字串。
      body: "versionId=",
    });

  /** 一顆已發佈的 db-cube 版本（解綁只需要 references 指得到，不需要真的檔案）。 */
  async function insertDbVersion(): Promise<string> {
    const now = Date.now();
    const manifest = {
      schemaVersion: "1.0",
      id: "official.db.sqlite",
      name: "SQLite",
      version: "1.4.0",
      type: "db-cube",
      apiVersion: "^1.0.0",
      runtime: "worker",
      entry: "dist/index.js",
      provides: [{ capability: "db.provider", version: "1.0" }],
      requires: [],
      permissions: [],
      limits: { timeoutMs: 1000, maxConcurrency: 1, memoryMb: 64 },
      owner: "test",
      license: "internal",
    };
    await store.run(
      `INSERT INTO cube_versions
        (id, cube_id, version, type, name, manifest_json, zip_path, checksum, size_bytes, status, published_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'published', ?, ?)`,
      "cv_db_140",
      "official.db.sqlite",
      "1.4.0",
      "db-cube",
      manifest.name,
      JSON.stringify(manifest),
      join(tmpdir(), "cv_db_140.zip"),
      "deadbeef",
      1024,
      now,
      now,
    );
    return "cv_db_140";
  }

  test("db：真的刪掉綁定（不是回一句「不能解」），並導回已解除綁定", async () => {
    const versionId = await insertDbVersion();
    const installation = await createInstallation(store, { versionId, status: "active" });
    await bindSlot(store, { slot: "db", installationId: installation.id });
    expect((await getBinding(store, "db"))?.installation_id).toBe(installation.id);

    const res = await unbind("db");
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toContain("/bindings/db?tab=bind&ok=");
    expect(decodeURIComponent(res.headers.get("location") ?? "")).toContain("已解除綁定");
    // 刪列，不是寫 `binding_mode = 'none'`：這個插槽回到「還沒綁」。
    expect(await getBinding(store, "db")).toBeNull();
  });

  test("audit：留下 binding_mode = 'none'，開機不會被 ensureAuditBinding() 補回來", async () => {
    const res = await unbind("audit");
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toContain("/bindings/audit?tab=bind&ok=");
    const row = await getBinding(store, "audit");
    expect(row?.binding_mode).toBe("none");
    expect(row?.installation_id).toBeNull();
  });
});
