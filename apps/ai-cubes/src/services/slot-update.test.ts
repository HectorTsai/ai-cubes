/**
 * 「綁定中的 Cube 有新版」的偵測與一鍵更新（規劃書 §4.3）。
 *
 * 這裡刻意用真的 store（sqlite）：更新流程會碰 `cube_versions`（比對版本）、
 * `cube_installations`（設定）、`secrets`（金鑰）與 `bindings`，
 * 任何一段接錯都不會只是畫面難看，而是「更新完插槽不能用」。
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  createInstallation,
  ensureDirs,
  getBinding,
  getCubeVersion,
  getInstallation,
  getInstallationSecret,
  installSlot,
  listImmutableSettings,
  openStore,
  recordImmutableSettings,
  resolvePaths,
  setBinding,
  upsertInstallationSecret,
} from "@aicubes/kernel";
import type { PlatformStore } from "@aicubes/kernel";
import type { AppConfig, Deps } from "../config";
import type { SlotDefinition } from "@aicubes/shared";
import { applySlotUpdates, slotStatuses } from "./bootstrap";
import { bindSlot, testDeps } from "./test-support";

const AI_SLOT: SlotDefinition = {
  key: "ai",
  name: "人工智慧插槽",
  hint: "",
  cubeType: "ai-cube",
  core: true,
  place: "platform",
  part: "head",
  capabilities: [{ capability: "ai.provider", version: "^1.0" }],
  extraLinks: [],
};

const DB_SLOT: SlotDefinition = {
  key: "db",
  name: "資料庫插槽",
  hint: "",
  cubeType: "db-cube",
  core: true,
  place: "public",
  capabilities: [{ capability: "db.provider", version: "^1.0" }],
  extraLinks: [],
};

interface VersionInput {
  id: string;
  cubeId: string;
  version: string;
  type?: "ai-cube" | "db-cube";
  /** `provides` 少了插槽要求的 API 時，更新就不該挑它。 */
  provides?: { capability: string; version: string }[];
  defaultConfig?: Record<string, unknown>;
}

async function insertVersion(store: PlatformStore, input: VersionInput): Promise<string> {
  const type = input.type ?? "ai-cube";
  const capability = type === "db-cube" ? "db.provider" : "ai.provider";
  const manifest = {
    schemaVersion: "1.0",
    id: input.cubeId,
    name: input.cubeId,
    nameEn: input.cubeId,
    version: input.version,
    type,
    apiVersion: "^1.0.0",
    runtime: "worker",
    entry: "dist/index.js",
    provides: input.provides ?? [{ capability, version: "1.0" }],
    requires: [],
    requiresSlots: [],
    defaultConfig: input.defaultConfig ?? {},
  };
  await store.run(
    `INSERT INTO cube_versions
      (id, cube_id, version, type, name, manifest_json, zip_path, checksum, size_bytes, status, published_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'published', ?, ?)`,
    input.id,
    input.cubeId,
    input.version,
    type,
    input.cubeId,
    JSON.stringify(manifest),
    join(tmpdir(), `${input.id}.zip`),
    "deadbeef",
    1024,
    Date.now(),
    Date.now(),
  );
  return input.id;
}

describe("綁定版本更新", () => {
  let root: string;
  let store: PlatformStore;
  let deps: Deps;

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), "aicubes-slot-update-"));
    const paths = resolvePaths(root);
    ensureDirs(paths);
    store = await openStore(paths.systemDb);
    deps = testDeps(store, { paths } as unknown as AppConfig);
    for (const definition of [AI_SLOT, DB_SLOT]) {
      await installSlot(store, {
        resourceId: `official.slot.${definition.key}`,
        version: "1.0.0",
        definition,
      });
    }
  });

  afterEach(async () => {
    await store.close();
    rmSync(root, { recursive: true, force: true });
  });

  /** 綁一顆 ai-cube 到 `ai` 插槽，回傳 installation id。 */
  async function bindAi(
    versionId: string,
    config: Record<string, unknown> = {},
  ): Promise<string> {
    const installation = await createInstallation(store, { versionId, config });
    await bindSlot(store, { slot: "ai", installationId: installation.id });
    return installation.id;
  }

  test("偵測到同一個 Cube 有更新的已發佈版本", async () => {
    await insertVersion(store, { id: "cv_ai_100", cubeId: "official.ai.demo", version: "1.0.0" });
    await insertVersion(store, { id: "cv_ai_110", cubeId: "official.ai.demo", version: "1.1.0" });
    await bindAi("cv_ai_100", { baseUrl: "https://mine.example", model: "mine" });

    const [ai] = await slotStatuses(store, deps.config.paths);
    expect(ai.update).toEqual({
      slot: "ai",
      name: "人工智慧插槽",
      cubeId: "official.ai.demo",
      fromVersion: "1.0.0",
      toVersion: "1.1.0",
      toVersionId: "cv_ai_110",
      blockedReason: null,
    });
  });

  test("已經是最新版就不提示", async () => {
    await insertVersion(store, { id: "cv_ai_100", cubeId: "official.ai.demo", version: "1.0.0" });
    await bindAi("cv_ai_100");
    const [ai] = await slotStatuses(store, deps.config.paths);
    expect(ai.update).toBeNull();
  });

  test("新版本沒有提供插槽要求的 API 時往下一版找", async () => {
    await insertVersion(store, { id: "cv_ai_100", cubeId: "official.ai.demo", version: "1.0.0" });
    // 1.2.0 是「更新」但拿掉了 ai.provider：不能用就不該推薦。
    await insertVersion(store, {
      id: "cv_ai_120",
      cubeId: "official.ai.demo",
      version: "1.2.0",
      provides: [],
    });
    await insertVersion(store, { id: "cv_ai_110", cubeId: "official.ai.demo", version: "1.1.0" });
    await bindAi("cv_ai_100");

    const [ai] = await slotStatuses(store, deps.config.paths);
    expect(ai.update?.toVersion).toBe("1.1.0");
  });

  test("一鍵更新：換版本但保留設定與金鑰", async () => {
    await insertVersion(store, {
      id: "cv_ai_100",
      cubeId: "official.ai.demo",
      version: "1.0.0",
      defaultConfig: { baseUrl: "", model: "", temperature: 0.7 },
    });
    await insertVersion(store, {
      id: "cv_ai_110",
      cubeId: "official.ai.demo",
      version: "1.1.0",
      defaultConfig: { baseUrl: "https://default.example", model: "default", temperature: 0.2 },
    });
    const oldInstallation = await bindAi("cv_ai_100", {
      baseUrl: "https://mine.example",
      model: "mine",
    });
    await upsertInstallationSecret(store, oldInstallation, "apiKey", "enc-secret");

    const results = await applySlotUpdates(deps);
    expect(results).toEqual([
      {
        slot: "ai",
        name: "人工智慧插槽",
        ok: true,
        from: "1.0.0",
        to: "1.1.0",
        reason: null,
      },
    ]);

    const binding = await getBinding(store, "ai");
    const installation = await getInstallation(store, binding!.installation_id!);
    expect(installation!.version.version).toBe("1.1.0");
    // 舊設定蓋在預設值上：使用者填的不丟、新版本新增的欄位有預設。
    expect(installation!.config).toEqual({
      baseUrl: "https://mine.example",
      model: "mine",
      temperature: 0.2,
    });
    // 金鑰跟著 installation 走，搬不過去就等於把 AI 插槽弄成「待設定」。
    expect(
      (await getInstallationSecret(store, installation!.id, "apiKey"))?.valueEnc,
    ).toBe("enc-secret");
    // 更新後就沒有「有新版」了。
    expect(
      (await slotStatuses(store, deps.config.paths)).find((status) => status.slot === "ai")!
        .update,
    ).toBeNull();
  });

  test("一鍵更新：`x-immutable` 的鎖跟著搬（不是默默拆掉保護）", async () => {
    await insertVersion(store, { id: "cv_lock_100", cubeId: "official.ai.demo", version: "1.0.0" });
    await insertVersion(store, { id: "cv_lock_110", cubeId: "official.ai.demo", version: "1.1.0" });
    const installation = await createInstallation(store, {
      versionId: "cv_lock_100",
      config: { model: "nomic-embed-text", dimensions: 768 },
    });
    await bindSlot(store, { slot: "ai", installationId: installation.id });
    await recordImmutableSettings(store, installation.id, ["model", "dimensions"], {
      model: "nomic-embed-text",
      dimensions: 768,
    });

    const results = await applySlotUpdates(deps);
    expect(results).toHaveLength(1);
    expect(results[0].ok).toBe(true);

    const binding = await getBinding(store, "ai");
    const next = await getInstallation(store, binding!.installation_id!);
    // 鎖是「記在 installation 上」的，而更新換的就是 installation。
    // 不搬的話，換一次版本就等於免費解鎖：改模型不報錯，但既有向量全部對不上。
    expect(next!.id).not.toBe(installation.id);
    const locks = await listImmutableSettings(store, next!.id);
    expect([...locks.keys()].sort()).toEqual(["dimensions", "model"]);
    expect(locks.get("model")?.value).toBe("nomic-embed-text");
    expect(locks.get("dimensions")?.value).toBe(768);
  });

  test("db 插槽偵測得到，但不會被一鍵更新（換版本等於換掉 App 的資料庫）", async () => {
    await insertVersion(store, {
      id: "cv_db_100",
      cubeId: "official.db.demo",
      version: "1.0.0",
      type: "db-cube",
    });
    await insertVersion(store, {
      id: "cv_db_110",
      cubeId: "official.db.demo",
      version: "1.1.0",
      type: "db-cube",
    });
    // 單節點之後 `db` 就是一條普通綁定（`bindings` ＋ `cube_installations`），
    // 沒有「系統庫指標」那種合成安裝。
    const installation = await createInstallation(store, { versionId: "cv_db_100" });
    await bindSlot(store, { slot: "db", installationId: installation.id });

    const db = (await slotStatuses(store, deps.config.paths)).find((status) => status.slot === "db")!;
    expect(db.update?.toVersion).toBe("1.1.0");
    expect(db.update?.blockedReason).toContain("資料庫插槽");

    const results = await applySlotUpdates(deps);
    expect(results).toHaveLength(1);
    expect(results[0].ok).toBe(false);
    expect(results[0].reason).toContain("資料庫插槽");
    // 被擋下就不能偷偷改綁：db 還停在 1.0.0。
    const binding = await getBinding(store, "db");
    expect((await getInstallation(store, binding!.installation_id!))!.version.version).toBe(
      "1.0.0",
    );
  });

  test("只更新指定插槽（單一插槽按鈕）", async () => {
    await insertVersion(store, { id: "cv_ai_100", cubeId: "official.ai.demo", version: "1.0.0" });
    await insertVersion(store, { id: "cv_ai_110", cubeId: "official.ai.demo", version: "1.1.0" });
    await bindAi("cv_ai_100");

    expect(await applySlotUpdates(deps, { slots: ["db"] })).toEqual([]);
    const binding = await getBinding(store, "ai");
    const before = await getInstallation(store, binding!.installation_id!);
    expect(before!.version.version).toBe("1.0.0");

    const results = await applySlotUpdates(deps, { slots: ["ai"] });
    expect(results[0]?.ok).toBe(true);
  });
});
