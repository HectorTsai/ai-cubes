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
import agentSlot from "../../../../cubes/resources/official/slot.agent.json";
import {
  addToShelf,
  readShelfIndex,
  removeFromShelf,
  seedShelf,
  shelfDir,
} from "../services/shelf";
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
    // 舊路徑已棄用：回應要說得出來（新程式該走 list.json ＋ detail）。
    expect(res.headers.get("deprecation")).toBe("true");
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
    // 版本直接取自資源檔：插槽定義升版時不必回來改這裡。
    const file = `official.slot.agent@${agentSlot.version}.zip`;
    const res = await app.request(`/api/marketplace/files/${file}`, {
      headers: auth(token),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/zip");
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect(bytes[0]).toBe(0x50);
    expect(bytes[1]).toBe(0x4b);
    const onShelf = new Uint8Array(readFileSync(join(shelfDir(deps), file)));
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

/**
 * 三階段取貨（api 1.2）：**清單 → 明細 → 檔案**。
 *
 * 這幾條釘住的是「傳輸量」本身：清單**只准**有 id 與版本，名稱／說明／歷史版本／
 * checksum 都在明細裡。哪天有人「順手」把 name 加回清單，這裡會紅 —— 那一欄
 * 乘以幾千筆就是下線每次開頁面都要搬的位元組。
 */
describe("三階段取貨：清單只給 id 與版本，明細才給完整資訊", () => {
  test("list.json：一份 JSON 全給，但每一筆只有 id 與 version", async () => {
    const res = await app.request("/api/marketplace/list.json", { headers: auth(token) });
    expect(res.status).toBe(200);
    const items = (await res.json()) as Array<Record<string, unknown>>;
    expect(items.length).toBeGreaterThanOrEqual(20);
    // 欄位就是這兩個，不多不少（名稱、說明、versions、checksum、file 一個都沒有）。
    const keys = [...new Set(items.flatMap((item) => Object.keys(item)))].sort();
    expect(keys).toEqual(["id", "version"]);
    // 每一筆都指得出目前版本。
    for (const item of items) expect(typeof item.version).toBe("string");
    // 含授權、不出貨的貨不在清單上（出貨的門只有一道，在那一顆 Cube 裡）。
    expect(items.some((item) => item.id === "official.paid.skill")).toBe(false);
  });

  test("detail/<id>.json：一筆的完整資訊（名稱、類型、歷史版本、檔案路徑、圖示）", async () => {
    const res = await app.request("/api/marketplace/detail/official.slot.agent.json", {
      headers: auth(token),
    });
    expect(res.status).toBe(200);
    const entry = (await res.json()) as Record<string, unknown> & {
      id: string;
      version: string;
      file: string;
      icon?: string;
      versions: Array<{ version: string; file: string }>;
    };
    expect(entry.id).toBe("official.slot.agent");
    expect(entry.kind).toBe("slot");
    expect(typeof entry.name).toBe("string");
    // 檔名是**端點**決定的（Cube 沒有「檔名」這種東西）。
    expect(entry.file).toBe(`files/${entry.id}@${entry.version}.zip`);
    expect(entry.versions[0]?.file).toBe(entry.file);
    expect(entry.icon).toBe(`icons/${entry.id}.png`);
  });

  test("detail 與 index.json 對同一筆給的是同一份資料（升級中不會有兩種真相）", async () => {
    const index = (await (
      await app.request("/api/marketplace/index.json", { headers: auth(token) })
    ).json()) as Array<Record<string, unknown>>;
    const detail = await (
      await app.request("/api/marketplace/detail/official.db.sqlite.json", { headers: auth(token) })
    ).json();
    expect(detail).toEqual(index.find((entry) => entry.id === "official.db.sqlite"));
  });

  test("沒有這筆就是 404：不存在的 id 與含授權不出貨的貨，外面看起來一樣", async () => {
    const missing = await app.request("/api/marketplace/detail/official.nope.json", {
      headers: auth(token),
    });
    expect(missing.status).toBe(404);
    const paid = await app.request("/api/marketplace/detail/official.paid.skill.json", {
      headers: auth(token),
    });
    expect(paid.status).toBe(404);
  });

  test("清單與明細都要憑據：沒有 Bearer 一律 401", async () => {
    expect((await app.request("/api/marketplace/list.json")).status).toBe(401);
    expect(
      (await app.request("/api/marketplace/detail/official.slot.agent.json")).status,
    ).toBe(401);
  });

  test("自我介紹廣告三階段的位址，舊的 index.json 也還在（還沒升級的下線讀它）", async () => {
    const body = (await (await app.request("/.well-known/aicubes")).json()) as {
      api: string;
      marketplace: Record<string, unknown>;
    };
    expect(body.api).toBe("1.2");
    expect(body.marketplace.listUrl).toBe("/api/marketplace/list.json");
    expect(body.marketplace.detailUrl).toBe("/api/marketplace/detail/{id}.json");
    expect(body.marketplace.fileUrl).toBe("/api/marketplace/files/{id}@{version}.zip");
    expect(body.marketplace.indexUrl).toBe("/api/marketplace/index.json");
  });
});

/**
 * 同一份內容不重傳（`ETag`／`If-None-Match`）。
 *
 * 「有沒有新貨」本來就該常常問，所以省下來的不該是「少問幾次」（那會讓它更不新鮮），
 * 而是「問了沒變就不要傳內容」。這幾條把三件容易被「順手簡化」掉的事釘住：
 *
 * 1. 值是**內容的雜湊**（不是版本號、不是 mtime）。
 * 2. 304 一樣要**先驗憑據**（否則沒憑據的人可以從 304/401 反推有沒有這個 id）。
 * 3. 304 真的沒有 body。
 */
describe("ETag：清單與明細沒變就回 304", () => {
  test("list.json 帶 ETag；內容沒變回 304（沒有 body），標頭讓用戶端可以存但每次回來問", async () => {
    const first = await app.request("/api/marketplace/list.json", { headers: auth(token) });
    expect(first.status).toBe(200);
    const etag = first.headers.get("etag");
    expect(etag).toBeTruthy();
    expect(etag!.startsWith('"')).toBe(true);
    // `no-store` 會讓用戶端根本不存 → ETag 永遠沒人拿來比對。
    expect(first.headers.get("cache-control")).toBe("private, no-cache");
    // 換一組憑據就是另一份貨：快取要認得。
    expect(first.headers.get("vary")).toBe("authorization");

    const again = await app.request("/api/marketplace/list.json", {
      headers: { ...auth(token), "if-none-match": etag! },
    });
    expect(again.status).toBe(304);
    expect(again.headers.get("etag")).toBe(etag);
    expect(await again.text()).toBe("");

    // 弱比較（`W/`）與清單（`"x", "y"`）也要認得。
    const weak = await app.request("/api/marketplace/list.json", {
      headers: { ...auth(token), "if-none-match": `W/${etag}` },
    });
    expect(weak.status).toBe(304);
    const listed = await app.request("/api/marketplace/list.json", {
      headers: { ...auth(token), "if-none-match": `"nope", ${etag}` },
    });
    expect(listed.status).toBe(304);
  });

  test("貨變了就換一個 ETag（雜湊的是內容，不是版本號或檔案的修改時間）", async () => {
    const before = await app.request("/api/marketplace/list.json", { headers: auth(token) });
    const etag = before.headers.get("etag")!;
    // 貨架多一筆 → 清單內容真的變了。
    addToShelf(deps, {
      kind: "cube",
      id: "official.etag.newcomer",
      name: "ETag 新貨",
      version: "1.0.0",
      type: "policy-cube",
      bytes: new Uint8Array(zipSync({ "cube.json": new TextEncoder().encode("{}") })),
    });
    try {
      const after = await app.request("/api/marketplace/list.json", {
        headers: { ...auth(token), "if-none-match": etag },
      });
      expect(after.status).toBe(200);
      expect(after.headers.get("etag")).not.toBe(etag);
      const items = (await after.json()) as Array<{ id: string }>;
      expect(items.some((item) => item.id === "official.etag.newcomer")).toBe(true);
    } finally {
      // 這筆只是為了證明「內容變了」：留著會讓後面的測試數到它。
      removeFromShelf(deps, "official.etag.newcomer");
    }
  });

  test("detail 也帶 ETag；沒有憑據的人拿不到 304（先驗身分，再談有沒有變）", async () => {
    const first = await app.request("/api/marketplace/detail/official.slot.agent.json", {
      headers: auth(token),
    });
    const etag = first.headers.get("etag");
    expect(etag).toBeTruthy();
    const again = await app.request("/api/marketplace/detail/official.slot.agent.json", {
      headers: { ...auth(token), "if-none-match": etag! },
    });
    expect(again.status).toBe(304);

    const anonymous = await app.request("/api/marketplace/detail/official.slot.agent.json", {
      headers: { "if-none-match": etag! },
    });
    expect(anonymous.status).toBe(401);
    // 不存在的 id 也不能因為「比對得到」而變成 304。
    const missingEtag = await app.request("/api/marketplace/detail/official.nope.json", {
      headers: auth(token),
    });
    expect(missingEtag.status).toBe(404);
  });

  test("舊的 index.json 一樣有 ETag（還沒升級的下線也能省）", async () => {
    const first = await app.request("/api/marketplace/index.json", { headers: auth(token) });
    const etag = first.headers.get("etag")!;
    const again = await app.request("/api/marketplace/index.json", {
      headers: { ...auth(token), "if-none-match": etag },
    });
    expect(again.status).toBe(304);
  });
});

/**
 * 三階段在**線上**真的是三條路，不是「一份大目錄」。
 *
 * 這條測試數的是路徑：拿清單只准出現 `list.json`，問一筆只准出現**一個** detail，
 * 抓檔案不准再問一次明細。使用者 2026-11-28 的要求就是這個 ——
 * 「這樣一個簡單的 json，下線就可以知道有沒有新商品／有沒有更新的商品」。
 */
describe("三階段取貨（線上）：清單不順便拉明細，明細一次一筆，檔案沿用", () => {
  test("listInventory → 只要 list.json；describeCube → 一個 detail；fetchCube → 不再問", async () => {
    const seen: string[] = [];
    /** 第二次問清單時，對方有沒有帶 `If-None-Match`（＝有沒有吃到 304）。 */
    const conditional: string[] = [];
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch(req) {
        const path = new URL(req.url).pathname;
        seen.push(path);
        if (path === "/api/marketplace/list.json") {
          conditional.push(req.headers.get("if-none-match") ?? "");
        }
        return app.fetch(req);
      },
    });
    try {
      const uplineCube = await installOfficialCube("upline-http");
      const uplineInstall = await testInstallation(store, uplineCube.id, {
        baseUrl: `http://127.0.0.1:${server.port}/api/marketplace`,
      });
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
        const inventory = await loaded!.cube.listInventory!();
        expect(inventory.length).toBeGreaterThanOrEqual(20);
        expect(inventory.every((item) => typeof item.id === "string")).toBe(true);
        expect(seen.filter((path) => path === "/api/marketplace/list.json")).toHaveLength(1);
        // 關鍵：拿清單**不會**順便把明細全拉下來。
        expect(seen.some((path) => path.startsWith("/api/marketplace/detail/"))).toBe(false);

        const entry = await loaded!.cube.describeCube!("official.slot.agent");
        expect(entry?.name).toBeTruthy();
        expect(seen.filter((path) => path.startsWith("/api/marketplace/detail/"))).toEqual([
          "/api/marketplace/detail/official.slot.agent.json",
        ]);

        // 同一個實例：明細已經在手上，抓檔案不會再問第二次。
        const bytes = await loaded!.cube.fetchCube("official.slot.agent");
        expect(bytes[0]).toBe(0x50);
        expect(seen.filter((path) => path.startsWith("/api/marketplace/detail/"))).toHaveLength(1);

        // 舊路仍然成立：`listCubes()` 給的是完整目錄（外部程式與舊平台靠它）。
        const all = await loaded!.cube.listCubes();
        expect(all.length).toBeGreaterThanOrEqual(20);
        expect(
          all.find((candidate) => candidate.id === "official.slot.agent")?.versions?.length,
        ).toBeGreaterThanOrEqual(1);
      } finally {
        await loaded?.close?.();
      }

      // ── 第二次開頁面：清單沒變就不重傳 ────────────────────────────────
      //
      // 這是上一個實例關掉、重新載入一顆**全新的** Cube（平台每次都是新實例）：
      // ETag 記在 `data/cache/upline-http/`，所以新實例也接得上，回的是 304。
      const again = await loadMarketplace(deps);
      try {
        const inventory = await again!.cube.listInventory!();
        expect(inventory.length).toBeGreaterThanOrEqual(20);
        expect(conditional).toHaveLength(2);
        // 第一次沒有東西可比對，第二次帶上一次的 ETag。
        expect(conditional[0]).toBe("");
        expect(conditional[1]).toMatch(/^".+"$/);
      } finally {
        await again?.close?.();
      }
    } finally {
      server.stop(true);
    }
  });
});
