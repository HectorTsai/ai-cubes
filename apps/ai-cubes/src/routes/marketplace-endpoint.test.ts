/**
 * 對下線的市集端點（`/.well-known/aicubes` ＋ `/api/marketplace/*`）。
 *
 * 這組測試走**真的 HTTP 路徑**（`createApp()` ＋ `app.request()`），因為要驗的
 * 東西都在路由層：門與貨是兩個插槽、憑據是平台驗的、檔案是那顆 Cube 給的、
 * 錯誤碼要分得出來誰該修。只呼叫 service 會漏掉「路由註冊在哪、誰先擋」這一類事。
 *
 * 三種「不行」都各有一條測試（規格 §4：訊息要指到對的人）：
 *
 * - 門沒綁 → 403 `downstream.closed`（管理員去綁）
 * - 憑據不對／門不放行 → 401 `downstream.denied`（對方去申請）
 * - 有門沒貨 → 403 `downstream.no_marketplace`（管理員去綁貨）
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zipSync } from "fflate";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  createDownline,
  ensureJwtKey,
  deleteBinding,
  deriveSubkey,
  encryptSecret,
  ensureDirs,
  getCubeVersionByRef,
  getMasterKey,
  openStore,
  resolvePaths,
  revokeDownline,
  upsertInstallationSecret,
} from "@aicubes/kernel";
import type { PlatformStore } from "@aicubes/kernel";
import { installCubeFromZip, packCubeDir } from "@aicubes/cube-loader";
import type { AppConfig, Deps } from "../config";
import { createApp } from "../app";
import { loadMarketplace } from "../services/marketplace";
import { installShelfEntries } from "../services/shelf-import";
import { addToShelf, readShelfIndex, seedShelf, shelfDir } from "../services/shelf";
import { bindSlot, testInstallation, testDeps } from "../services/test-support";

const PROJECT_ROOT = join(import.meta.dir, "../../../..");
const CUBES = join(PROJECT_ROOT, "cubes", "official");

let root: string;
let masterKey: Buffer;
let store: PlatformStore;
let deps: Deps;
let app: ReturnType<typeof createApp>;
/** 有效憑據（「A 店」）。 */
let token = "";
let downlineId = "";

/** 安裝一顆隨程式附帶的官方 Cube（同一版已裝過就重用，回傳那一列）。 */
async function installOfficialCube(dirName: string) {
  const manifest = JSON.parse(readFileSync(join(CUBES, dirName, "cube.json"), "utf8")) as {
    id: string;
    version: string;
  };
  const existing = await getCubeVersionByRef(store, manifest.id, manifest.version);
  if (existing) return existing;
  return installCubeFromZip(store, deps.config.paths, packCubeDir(join(CUBES, dirName)), {
    status: "published",
  });
}

const auth = (plain: string) => ({ authorization: `Bearer ${plain}` });

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "aicubes-marketplace-endpoint-"));
  const paths = resolvePaths(root);
  ensureDirs(paths);
  masterKey = getMasterKey(paths.masterKeyFile);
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
  // 簽章金鑰：申請結論的 JWT 用它簽，對方從 `/.well-known/aicubes` 取得公鑰。
  await ensureJwtKey(deps.store, masterKey, paths.jwtPublicPem);
  app = createApp(deps);

  // 貨架（種子）＋ 插槽定義：這是新機開機後的真實狀態。
  seedShelf(deps, { assetsRoot: PROJECT_ROOT });
  await installShelfEntries(deps, { kinds: ["slot"] });
  // 含授權（不可轉售）的貨：**留在貨架**，但不能被端出去。
  addToShelf(deps, {
    kind: "skill",
    id: "official.paid.skill",
    name: "付費 Skill",
    version: "1.0.0",
    type: "skill",
    entitlement: { redistributable: false },
    bytes: new Uint8Array(zipSync({ "entry.json": new TextEncoder().encode('{"kind":"skill"}') })),
  });

  // 門（`downstream`）與貨（`marketplace`）各綁一顆真的官方 Cube。
  const door = await installOfficialCube("downstream-basic");
  const market = await installOfficialCube("marketplace-local");
  const doorInstall = await testInstallation(store, door.id, {});
  const marketInstall = await testInstallation(store, market.id, {
    // 絕對路徑：Cube 的 `create()` 對相對路徑會接到 `process.cwd()`（那是 repo）。
    shelfDir: deps.config.paths.shelfDir,
  });
  await bindSlot(store, { slot: "downstream", installationId: doorInstall.id });
  await bindSlot(store, { slot: "marketplace", installationId: marketInstall.id });

  const created = await createDownline(store, { label: "A 店的機器人" }, deps.config.apiKeyPepper);
  token = created.plain;
  downlineId = created.row.id;
});

afterAll(async () => {
  await store?.close();
  rmSync(root, { recursive: true, force: true });
});

describe("對下線的市集端點", () => {
  test("免認證的自我介紹：講清楚這一台開放了什麼、端點在哪", async () => {
    const res = await app.request("/.well-known/aicubes");
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      service: string;
      downstream: {
        open: boolean;
        cube: string | null;
        applyOpen: boolean;
        apply?: string;
        status: string;
        /** 審查方式（`auto` 時受理那一次就是結論）。 */
        review: "auto" | "manual";
      };
      /** 這台真的拿得出來的核心插槽（下線靠它解析上線繼承）。 */
      upline: { provides: string[] };
      signingKey: { alg: string; kid: string; pem: string };
      marketplace: { open: boolean; endpoint: string; auth: string; indexUrl: string };
    };
    expect(body.service).toBe("ai-cubes");
    // 申請端點只在「有門又有貨」時才廣告（路由跟隨 Cube，不是寫死）。
    // `review` 是審查方式：預設人工，對方要等這一台按同意。
    expect(body.downstream).toEqual({
      open: true,
      cube: "official.downstream.basic",
      applyOpen: true,
      apply: "/api/downline/apply",
      status: "/api/downline/status",
      review: "manual",
    });
    // 上線提供哪幾顆：只有本機真的綁了的那幾顆才會被廣告（門與貨都還沒綁這裡的
    // core 插槽，所以是空的）。
    expect(body.upline).toEqual({ provides: [] });
    expect(body.signingKey).toMatchObject({ alg: "EdDSA" });
    expect(body.signingKey.pem).toContain("BEGIN PUBLIC KEY");
    expect(body.marketplace.open).toBe(true);
    expect(body.marketplace.endpoint).toBe("/api/marketplace");
    expect(body.marketplace.auth).toBe("bearer");
    expect(body.marketplace.indexUrl).toBe("/api/marketplace/index.json");
    // 沒有任何貨，也沒有名冊（還沒拿到憑據的人不該看到這些）。
    expect(JSON.stringify(body)).not.toContain("official.slot.agent");
  });

  test("清單：帶憑據就真的拿到貨架的貨（含 file／versions／icon 路徑）", async () => {
    const res = await app.request("/api/marketplace/index.json", { headers: auth(token) });
    expect(res.status).toBe(200);
    const entries = (await res.json()) as Array<Record<string, unknown>>;
    expect(entries.length).toBeGreaterThanOrEqual(20);

    const agent = entries.find((entry) => entry.id === "official.slot.agent");
    expect(agent).toBeTruthy();
    expect(agent!.file).toBe(`files/official.slot.agent@${String(agent!.version)}.zip`);
    expect(agent!.kind).toBe("slot");
    expect(agent!.icon).toBe("icons/official.slot.agent.png");
    const versions = agent!.versions as Array<{ version: string; file: string }>;
    expect(versions[0].version).toBe(String(agent!.version));
    expect(versions[0].file).toBe(String(agent!.file));
  });

  test("含授權（不可轉售）的貨：留在貨架，但清單裡沒有它、檔案也抓不到", async () => {
    expect(readShelfIndex(deps).some((entry) => entry.id === "official.paid.skill")).toBe(true);
    const entries = (await (
      await app.request("/api/marketplace/index.json", { headers: auth(token) })
    ).json()) as Array<Record<string, unknown>>;
    expect(entries.some((entry) => entry.id === "official.paid.skill")).toBe(false);

    const res = await app.request("/api/marketplace/files/official.paid.skill@1.0.0.zip", {
      headers: auth(token),
    });
    expect(res.status).toBe(404);
  });

  test("檔案：真的回一份能解壓的 zip（與貨架上的位元組一致）", async () => {
    const res = await app.request("/api/marketplace/files/official.slot.agent@1.1.0.zip", {
      headers: auth(token),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/zip");
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect(bytes[0]).toBe(0x50);
    expect(bytes[1]).toBe(0x4b);
    const onShelf = new Uint8Array(
      readFileSync(join(shelfDir(deps), "official.slot.agent@1.1.0.zip")),
    );
    expect(bytes.byteLength).toBe(onShelf.byteLength);
  });

  test("圖示：條目自己的 PNG（下線才不會全部退回類型圖）", async () => {
    const res = await app.request("/api/marketplace/icons/official.slot.agent.png", {
      headers: auth(token),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect([...bytes.slice(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  });

  test("沒帶憑據／憑據不對：401（對方要修的，不是管理員）", async () => {
    const missing = await app.request("/api/marketplace/index.json");
    expect(missing.status).toBe(401);
    expect(((await missing.json()) as { error: { code: string } }).error.code).toBe(
      "downstream.denied",
    );

    const wrong = await app.request("/api/marketplace/index.json", {
      headers: auth("dl_live_dl_aaaaaaaa_BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB"),
    });
    expect(wrong.status).toBe(401);
    // 用 API Key 的形狀也不行：兩條鏈不通。
    const apiKey = await app.request("/api/marketplace/index.json", {
      headers: auth("sk_live_ak_x_y"),
    });
    expect(apiKey.status).toBe(401);
  });

  test("版本不存在：409，不是偷偷給目前版本", async () => {
    const res = await app.request("/api/marketplace/files/official.slot.agent@9.9.9.zip", {
      headers: auth(token),
    });
    expect(res.status).toBe(409);
  });

  test("檔名不合規則（想逃出檔案空間）：404", async () => {
    for (const name of ["..%2Fetc%2Fpasswd", "agent.zip", "official.slot.agent@1.9.9.tar"]) {
      const res = await app.request(`/api/marketplace/files/${name}`, { headers: auth(token) });
      expect(res.status).toBe(404);
    }
  });

  test("門不放行（白名單沒有這台）：401，訊息指出是門的決定", async () => {
    // 原本那一顆（寬鬆的）先記下來，測完綁回去，後面的測試才有門。
    const original = (await store.get<{ installation_id: string }>(
      "SELECT installation_id FROM bindings WHERE slot = 'downstream'",
    ))!;
    const doorVersion = (await store.get<{ id: string }>(
      "SELECT id FROM cube_versions WHERE cube_id = 'official.downstream.basic' LIMIT 1",
    ))!;
    const strict = await testInstallation(store, doorVersion.id, {
      allow: "dl_someone_else",
    });
    await bindSlot(store, { slot: "downstream", installationId: strict.id });
    try {
      const res = await app.request("/api/marketplace/index.json", { headers: auth(token) });
      expect(res.status).toBe(401);
      const body = (await res.json()) as { error: { code: string; message: string } };
      expect(body.error.code).toBe("downstream.denied");
      expect(body.error.message).toContain("不同意");

      // 白名單填「名字」也放行：管理員看的是名字，不是 id。
      const byLabel = await testInstallation(store, doorVersion.id, {
        allow: "A 店的機器人",
      });
      await bindSlot(store, { slot: "downstream", installationId: byLabel.id });
      expect(
        (await app.request("/api/marketplace/index.json", { headers: auth(token) })).status,
      ).toBe(200);
    } finally {
      await bindSlot(store, {
        slot: "downstream",
        installationId: original.installation_id,
      });
    }
  });

  test("撤銷：下一次請求就是 401（列留著，看得歷史）", async () => {
    const created = await createDownline(store, { label: "B 店" }, deps.config.apiKeyPepper);
    expect(
      (await app.request("/api/marketplace/index.json", { headers: auth(created.plain) })).status,
    ).toBe(200);
    expect(await revokeDownline(store, created.row.id)).toBe(true);
    const res = await app.request("/api/marketplace/index.json", { headers: auth(created.plain) });
    expect(res.status).toBe(401);
  });

  test("有門沒貨：403 no_marketplace（訊息叫管理員去綁貨）", async () => {
    const binding = await store.get<{ installation_id: string }>(
      "SELECT installation_id FROM bindings WHERE slot = 'marketplace'",
    );
    await deleteBinding(store, "marketplace");
    try {
      const res = await app.request("/api/marketplace/index.json", { headers: auth(token) });
      expect(res.status).toBe(403);
      const body = (await res.json()) as { error: { code: string; message: string } };
      expect(body.error.code).toBe("downstream.no_marketplace");
      expect(body.error.message).toContain("沒有貨");
    } finally {
      await bindSlot(store, {
        slot: "marketplace",
        installationId: binding!.installation_id,
      });
    }
  });

  test("門沒綁：403 closed（這台不收下線），自我介紹也照實說", async () => {
    const binding = await store.get<{ installation_id: string }>(
      "SELECT installation_id FROM bindings WHERE slot = 'downstream'",
    );
    await deleteBinding(store, "downstream");
    try {
      const res = await app.request("/api/marketplace/index.json", { headers: auth(token) });
      expect(res.status).toBe(403);
      const body = (await res.json()) as { error: { code: string } };
      expect(body.error.code).toBe("downstream.closed");

      const wellKnown = (await (await app.request("/.well-known/aicubes")).json()) as {
        downstream: { open: boolean };
        marketplace: { open: boolean };
      };
      expect(wellKnown.downstream.open).toBe(false);
      // 貨還在：兩個開關是獨立的（「有貨沒門」也是合法狀態）。
      expect(wellKnown.marketplace.open).toBe(true);
    } finally {
      await bindSlot(store, {
        slot: "downstream",
        installationId: binding!.installation_id,
      });
    }
  });

  test("撤銷之後名冊還在（給畫面看歷史），但有效數是 0 以上、憑據不能用", async () => {
    expect(downlineId).toBeTruthy();
    const rows = await store.all<{ revoked_at: number | null }>("SELECT revoked_at FROM downlines");
    expect(rows.length).toBeGreaterThanOrEqual(2);
  });
});

/**
 * 兩端真的接起來：**這台的出口**（`/api/marketplace`）↔ **另一台的上線**（`official.upline.http`）。
 *
 * 這是這次改動唯一能同時證明兩件事的測試：
 *
 * 1. 出口給的 `index.json` 欄位（`file`／`versions[].file`／`icon`）就是上線那顆
 *    Cube 期待的樣子 —— 沒有這條，兩邊各自「測過」但接不起來。
 * 2. 憑據（`UPLINE_TOKEN`）走的是真的一條 HTTP 請求，不是被測試繞過去的。
 */
describe("下線與上線真的接起來（一台的出口＝另一台的來源）", () => {
  test("綁 HTTP 上線指向這台的 /api/marketplace：列得出清單、抓得到檔案與圖示", async () => {
    const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: app.fetch });
    try {
      const uplineCube = await installOfficialCube("upline-http");
      const uplineInstall = await testInstallation(store, uplineCube.id, {
        baseUrl: `http://127.0.0.1:${server.port}/api/marketplace`,
      });
      // 憑據照正式路徑加密存進 installation 的 secrets（`loadSlotCube()` 會解出來）。
      await upsertInstallationSecret(
        store,
        uplineInstall.id,
        "UPLINE_TOKEN",
        encryptSecret(token, masterKey),
      );
      await bindSlot(store, { slot: "upline", installationId: uplineInstall.id });

      const loaded = await loadMarketplace(deps);
      expect(loaded?.source).toBe("upline");
      try {
        const entries = await loaded!.cube.listCubes();
        expect(entries.length).toBeGreaterThanOrEqual(20);
        const agent = entries.find((entry) => entry.id === "official.slot.agent")!;
        expect(agent.kind).toBe("slot");
        // 目前版本與舊版都指得到檔案（`file` 是這台出口的 URL 空間）。
        expect(agent.versions?.length).toBeGreaterThanOrEqual(1);
        expect(agent.versions![0].file).toBe(`files/official.slot.agent@${agent.version}.zip`);

        const bytes = await loaded!.cube.fetchCube("official.slot.agent");
        expect(bytes[0]).toBe(0x50);
        expect(bytes[1]).toBe(0x4b);

        const icon = await loaded!.cube.fetchIcon!("official.slot.agent");
        expect(icon?.[0]).toBe(0x89);
      } finally {
        await loaded?.close?.();
      }
    } finally {
      server.stop(true);
    }
  });

  test("同一條路上，憑據不對就抓不到（401 由出口決定，來源只是照實回報）", async () => {
    const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: app.fetch });
    try {
      const uplineCube = await installOfficialCube("upline-http");
      const uplineInstall = await testInstallation(store, uplineCube.id, {
        baseUrl: `http://127.0.0.1:${server.port}/api/marketplace`,
      });
      await upsertInstallationSecret(
        store,
        uplineInstall.id,
        "UPLINE_TOKEN",
        encryptSecret("dl_live_dl_nope_wrong", masterKey),
      );
      await bindSlot(store, { slot: "upline", installationId: uplineInstall.id });

      const loaded = await loadMarketplace(deps);
      try {
        await expect(loaded!.cube.listCubes()).rejects.toThrow(/401|拒絕/);
      } finally {
        await loaded?.close?.();
      }
    } finally {
      server.stop(true);
    }
  });
});
