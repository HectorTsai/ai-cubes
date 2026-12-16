/**
 * `POST /v1/slots/:slot/:method`（公開插槽的統一公開入口）。
 *
 * 這一條守的是使用者定案的形狀（2026-12-08）：「dev 都是
 * `/v1/slots/:slot/:method`」；平台插槽不在這條入口上。
 *
 * 走真的 HTTP 路徑（`createApp()` ＋ `app.request()`），因為要驗的東西都在路由與
 * 插槽解析：誰擋在前面、哪種插槽不能打、沒綁定時說什麼。只測 service 會漏掉
 * 「scope 沒設好卻照樣打得到」。
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  deriveSubkey,
  ensureDirs,
  ensureJwtKey,
  getMasterKey,
  installSlot,
  openStore,
  resolvePaths,
  setBinding,
} from "@aicubes/kernel";
import type { PlatformStore } from "@aicubes/kernel";
import { installCubeFromDir } from "@aicubes/cube-loader";
import type { AppConfig, Deps } from "../config";
import { createApp } from "../app";
import { ensureSystemInstallation } from "../services/bootstrap";
import { loadSlotCube } from "../services/slot-cube";
import type { SlotCubeHandle } from "../services/slot-cube";
import { pairTestDevice, testDeps } from "../services/test-support";
import slotAi from "../../../../cubes/resources/official/slot.ai.json";
import slotDb from "../../../../cubes/resources/official/slot.db.json";
import slotLocale from "../../../../cubes/resources/official/slot.locale.json";
import slotTranslation from "../../../../cubes/resources/official/slot.translation.json";

const PROJECT_ROOT = join(import.meta.dir, "../../../..");
const DB_CUBE = join(PROJECT_ROOT, "cubes", "official", "db-sqlite");
const LOCALE_CUBE = join(PROJECT_ROOT, "cubes", "official", "locale-basic");

let root: string;
let store: PlatformStore;
let deps: Deps;
let app: ReturnType<typeof createApp>;
let fullKey = "";
let runKey = "";
let dbInstallationId = "";
let localeInstallationId = "";

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "aicubes-slot-api-"));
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

  // `locale` 是公開插槽（會走這條入口）；`ai`／`db`／`translation` 是平台插槽（要擋）。
  await installSlot(store, {
    resourceId: slotDb.id,
    version: slotDb.version,
    definition: slotDb.payload as never,
  });
  await installSlot(store, {
    resourceId: slotLocale.id,
    version: slotLocale.version,
    definition: slotLocale.payload as never,
  });
  await installSlot(store, {
    resourceId: slotAi.id,
    version: slotAi.version,
    definition: slotAi.payload as never,
  });
  await installSlot(store, {
    resourceId: slotTranslation.id,
    version: slotTranslation.version,
    definition: slotTranslation.payload as never,
  });

  const localeVersion = await installCubeFromDir(store, paths, LOCALE_CUBE, {
    status: "published",
  });
  localeInstallationId = await ensureSystemInstallation(deps, localeVersion, {});
  await setBinding(store, {
    slot: "locale",
    installationId: localeInstallationId,
    bindingMode: "bound",
  });

  const dbVersion = await installCubeFromDir(store, paths, DB_CUBE, { status: "published" });
  dbInstallationId = await ensureSystemInstallation(deps, dbVersion, {
    path: join(root, "app-data.db"),
  });
  await setBinding(store, { slot: "db", installationId: dbInstallationId, bindingMode: "bound" });

  await ensureJwtKey(store, masterKey, paths.jwtPublicPem);
  // v8.63：`/v1/*` 只認配對時拿到的裝置憑證（api key 連進都進不來）。
  fullKey = (
    await pairTestDevice(store, deps, {
      name: "插槽",
      scopes: ["slots:invoke"],
    })
  ).token;
  runKey = (
    await pairTestDevice(store, deps, {
      name: "只能跑",
      scopes: ["runs:create"],
    })
  ).token;
});

afterAll(async () => {
  await store.close();
  rmSync(root, { recursive: true, force: true });
});

function post(slot: string, method: string, body?: unknown, key?: string, headers: Record<string, string> = {}) {
  return app.request(`/v1/slots/${slot}/${method}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...headers,
      ...(key ? { authorization: `Bearer ${key}` } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

describe("/v1/slots/:slot/:method", () => {
  test("沒有 API Key → 401", async () => {
    const response = await post("locale", "config", {});
    expect(response.status).toBe(401);
  });

  test("有 Key 但沒有 slots:invoke → 403", async () => {
    const response = await post("locale", "config", {}, runKey);
    expect(response.status).toBe(403);
    const json = (await response.json()) as { error: { code: string } };
    expect(json.error.code).toBe("auth.forbidden");
  });

  test("翻譯插槽已收進平台（v8.66）→ 403，不再是對外入口", async () => {
    const response = await post("translation", "translate", { texts: ["hi"], to: "en" }, fullKey);
    expect(response.status).toBe(403);
    const json = (await response.json()) as { error: { message: string } };
    expect(json.error.message).toContain("place: platform");
    expect(json.error.message).toContain('requiresSlots: ["translation"]');
  });

  test("沒有這個插槽 → 404", async () => {
    const response = await post("nope", "anything", {}, fullKey);
    expect(response.status).toBe(404);
  });

  test("頭的兩顆（ai／agent）不對外 → 403，訊息指向 /v1/runs", async () => {
    const response = await post("ai", "chat", {}, fullKey);
    expect(response.status).toBe(403);
    const json = (await response.json()) as { error: { message: string } };
    expect(json.error.message).toContain("place: platform");
    expect(json.error.message).toContain("機器人的大腦");
    expect(json.error.message).toContain("/v1/runs");
  });

  test("內部插槽（place: platform）不對外 → 403，訊息指向一顆 Cube", async () => {
    const response = await post("db", "collections", {}, fullKey);
    expect(response.status).toBe(403);
    const json = (await response.json()) as { error: { message: string } };
    expect(json.error.message).toContain("place: platform");
    expect(json.error.message).toContain('requiresSlots: ["db"]');
  });

  test("公開插槽沒有的方法 → 400，並列出可用的方法", async () => {
    const response = await post("locale", "nope", {}, fullKey);
    expect(response.status).toBe(400);
    const json = (await response.json()) as { error: { message: string } };
    expect(json.error.message).toContain("config");
  });

  test("沒綁定 Cube → 503，訊息指向綁定頁", async () => {
    await store.run("DELETE FROM bindings WHERE `slot` = 'locale'");
    try {
      const response = await post("locale", "config", {}, fullKey);
      expect(response.status).toBe(503);
      const json = (await response.json()) as { error: { message: string } };
      expect(json.error.message).toContain("/bindings/locale");
    } finally {
      // 後面的測試還要這個綁定；把那一列裝回去（安裝與設定都還在）。
      await setBinding(store, {
        slot: "locale",
        installationId: localeInstallationId,
        bindingMode: "bound",
      });
    }
  });

  test("locale.config 走同一條入口", async () => {
    const response = await post("locale", "config", {}, fullKey);
    expect(response.status).toBe(200);
    const json = (await response.json()) as { default: string; supported: string[] };
    expect(json.default).toBe("zh-Hant");
    expect(json.supported).toEqual(["zh-Hant", "en", "zh-Hans"]);
  });
}); 

/**
 * 內部插槽（`place: "platform"`）：沒有對外入口，只有平台與需要它的 Cube 打得到。
 *
 * 這幾條以前走 `/v1/slots/db/*`；v8.64 把 `db` 收進 platform 之後入口不存在了，
 * 但**契約還是在**（`DB_SLOT_API`）—— 所以改用平台自己叫插槽的方法
 * （`loadSlotCube()`），那跟一顆宣告 `requiresSlots: ["db"]` 的 Cube 拿到的是同一份把手。
 *
 * 保留的理由：db 的 `put`／`get`／`find`／`collections`／`delete` 是市集上每一顆
 * Cube 的資料底層，入口換了不代表可以沒有回歸測試。
 */
describe("內部插槽的把手（db）", () => {
  type DbMethods = Record<string, (args: unknown) => Promise<unknown>>;

  async function withDb<T>(fn: (db: DbMethods) => Promise<T>): Promise<T> {
    const handle = await loadSlotCube(deps, "db");
    if (!handle) throw new Error("db 插槽沒有綁定");
    try {
      return await fn(handle.instance as unknown as DbMethods);
    } finally {
      await handle.close();
    }
  }

  test("資料不掛在憑證上：同一個 collection／id 就是同一份", async () => {
    const put = await withDb((db) => db.put({ collection: "notes", id: "n1", doc: { title: "hello" } }));
    expect(put).toEqual({ id: "n1", created: true });

    const got = await withDb((db) => db.get({ collection: "notes", id: "n1" }));
    expect(got).toEqual({ id: "n1", doc: { title: "hello" } });

    const found = await withDb((db) => db.find({ collection: "notes" }));
    expect(found).toEqual({
      docs: [{ id: "n1", doc: { title: "hello" } }],
      count: 1,
      truncated: false,
    });
  });

  test("find 的 where 只看頂層欄位、put 覆寫回 created: false", async () => {
    const first = await withDb((db) =>
      db.put({ collection: "orders", id: "o1", doc: { status: "paid", total: 120 } }),
    );
    expect(first).toEqual({ id: "o1", created: true });
    const second = await withDb((db) =>
      db.put({ collection: "orders", id: "o1", doc: { status: "shipped", total: 120 } }),
    );
    expect(second).toEqual({ id: "o1", created: false });

    const found = await withDb((db) => db.find({ collection: "orders", where: { status: "shipped" } }));
    const json = found as { docs: { id: string; doc: Record<string, unknown> }[]; count: number };
    expect(json.count).toBe(1);
    expect(json.docs[0]?.doc.status).toBe("shipped");

    const none = await withDb((db) => db.find({ collection: "orders", where: { status: "paid" } }));
    expect(none).toEqual({ docs: [], count: 0, truncated: false });

    const collections = await withDb((db) => db.collections(undefined));
    expect(collections).toEqual({ collections: ["notes", "orders"] });

    const removed = await withDb((db) => db.delete({ collection: "orders", id: "o1" }));
    expect(removed).toEqual({ id: "o1", deleted: true });
    const again = await withDb((db) => db.delete({ collection: "orders", id: "o1" }));
    expect(again).toEqual({ id: "o1", deleted: false });
  });
});
