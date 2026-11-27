/**
 * 申請制：**B 按申請 → A 同意 → B 的「市集」選單出現**（規格 §4〈申請制〉）。
 *
 * 這一組測試走真的 HTTP（`Bun.serve(createApp())` 當另一台），因為要驗的東西
 * 幾乎都在「兩台之間的信任邊界」上：
 *
 * - A 的申請端點**只在有門又有貨時存在**（路由跟隨 Cube，不是寫死）。
 * - 憑據是**同意的那一刻**才產生，而且只用 B 的 RSA 公鑰加密；A 的資料庫裡
 *   從頭到尾沒有明文。
 * - 結論推回來的那張 JWT 一定要驗簽章（`aud`＝申請編號、公鑰是申請時釘住的）。
 * - 推失敗不影響正確性：B 自己來查也拿得到同一段密文。
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  MAX_AUTO_DOWNLINES,
  authenticateDownline,
  createSession,
  createUser,
  decideDownlineApplication,
  deriveSubkey,
  ensureDirs,
  ensureJwtKey,
  generateDeviceKeyPair,
  getActiveJwtKey,
  getCubeVersionByRef,
  getMasterKey,
  listDownlineApplications,
  listDownlines,
  markSetupCompleted,
  openStore,
  openWithPrivateKey,
  publicKeyFingerprint,
  resolvePaths,
  signDownlineDecision,
} from "@aicubes/kernel";
import { saveDownlineReview } from "../services/downstream";
import { configureAuditSink } from "@aicubes/kernel";
import type { AuditSink, PlatformStore } from "@aicubes/kernel";
import { installCubeFromZip, packCubeDir } from "@aicubes/cube-loader";
import { sealToPublicKey } from "@aicubes/kernel";
import type { AppConfig, Deps } from "../config";
import { createApp } from "../app";
import { loadMarketplace } from "../services/marketplace";
import { loadUplineState, marketplaceMenuVisible } from "../services/upline";
import {
  applyForUpline,
  checkUplineApplication,
  hasUplineToken,
  readApplicationKeyFingerprints,
  readUplineApplicationRow,
  resetUplineApplication,
} from "../services/upline-application";
import { installShelfEntries } from "../services/shelf-import";
import { seedShelf } from "../services/shelf";
import { bindSlot, testInstallation, testDeps } from "../services/test-support";

const PROJECT_ROOT = join(import.meta.dir, "../../../..");
const CUBES = join(PROJECT_ROOT, "cubes", "official");

interface Node {
  root: string;
  paths: ReturnType<typeof resolvePaths>;
  masterKey: Buffer;
  store: PlatformStore;
  deps: Deps;
  app: ReturnType<typeof createApp>;
  /** 這次測試裡的 `publicUrl`（推結論的 `iss` 用它簽）。 */
  publicUrl: string;
}

/** 開一台節點：暫存資料目錄、暫存庫、真的 `createApp()`。 */
async function makeNode(prefix: string): Promise<Node> {
  const root = mkdtempSync(join(tmpdir(), prefix));
  const paths = resolvePaths(root);
  ensureDirs(paths);
  const masterKey = getMasterKey(paths.masterKeyFile);
  const store = await openStore(paths.systemDb);
  const publicUrl = "http://localhost:7000";
  const deps = testDeps(store, {
    port: 0,
    hostname: "127.0.0.1",
    publicUrl,
    internalPort: 0,
    nodeId: "test",
    paths,
    masterKey,
    apiKeyPepper: deriveSubkey(masterKey, "api-key-pepper"),
    masterKeyFile: paths.masterKeyFile,
  } as AppConfig);
  const app = createApp(deps);
  await ensureJwtKey(deps.store, masterKey, paths.jwtPublicPem);
  // 插槽定義與貨架：新機開機後的真實狀態（官方插槽、官方貨）。
  seedShelf(deps, { assetsRoot: PROJECT_ROOT });
  await installShelfEntries(deps, { kinds: ["slot"] });
  return { root, paths, masterKey, store, deps, app, publicUrl };
}

/** 安裝一顆隨程式附帶的官方 Cube（同一版已裝過就重用）。 */
async function installOfficialCube(node: Node, dirName: string) {
  const manifest = JSON.parse(readFileSync(join(CUBES, dirName, "cube.json"), "utf8")) as {
    id: string;
    version: string;
  };
  const existing = await getCubeVersionByRef(node.store, manifest.id, manifest.version);
  if (existing) return existing;
  return installCubeFromZip(node.store, node.paths, packCubeDir(join(CUBES, dirName)), {
    status: "published",
  });
}

/** 門＋貨：一台「願意收下線」的機器人該有的兩顆插槽。 */
async function bindDoorAndGoods(node: Node) {
  const door = await installOfficialCube(node, "downstream-basic");
  const market = await installOfficialCube(node, "marketplace-local");
  const doorInstall = await testInstallation(node.store, door.id, {});
  const marketInstall = await testInstallation(node.store, market.id, {
    shelfDir: node.paths.shelfDir,
  });
  await bindSlot(node.store, { slot: "downstream", installationId: doorInstall.id });
  await bindSlot(node.store, { slot: "marketplace", installationId: marketInstall.id });
}

/** 上線：把 `upline` 綁到 HTTP 上線，指到 `baseUrl`（根網址）。 */
async function bindHttpUpline(node: Node, baseUrl: string) {
  const cube = await installOfficialCube(node, "upline-http");
  const installation = await testInstallation(node.store, cube.id, { baseUrl });
  await bindSlot(node.store, { slot: "upline", installationId: installation.id });
  // 選單／申請端點讀的是模組快取（正式路徑由 reloadPlatformSlot() 刷新）。
  await loadUplineState(node.deps);
  return installation;
}

const nodes: Node[] = [];
afterAll(async () => {
  for (const node of nodes) {
    await node.store.close();
    rmSync(node.root, { recursive: true, force: true });
  }
});

describe("路由跟隨 Cube：沒有貨就沒有申請端點", () => {
  let node: Node;

  beforeAll(async () => {
    node = await makeNode("aicubes-apply-gate-");
    nodes.push(node);
  });

  test("只有門、沒有市集插槽：申請端點不存在（404），自我介紹也不廣告它", async () => {
    const door = await installOfficialCube(node, "downstream-basic");
    const doorInstall = await testInstallation(node.store, door.id, {});
    await bindSlot(node.store, { slot: "downstream", installationId: doorInstall.id });

    const res = await node.app.request("/api/downline/apply", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: "a".repeat(24), publicKey: "x" }),
    });
    expect(res.status).toBe(404);

    const wellKnown = await (await node.app.request("/.well-known/aicubes")).json();
    expect(wellKnown.downstream.applyOpen).toBe(false);
    expect(wellKnown.downstream.apply).toBeUndefined();
  });

  test("門＋貨都綁了：申請端點才出現，而且受理一筆未決定的申請", async () => {
    const market = await installOfficialCube(node, "marketplace-local");
    const marketInstall = await testInstallation(node.store, market.id, {
      shelfDir: node.paths.shelfDir,
    });
    await bindSlot(node.store, { slot: "marketplace", installationId: marketInstall.id });

    const wellKnown = await (await node.app.request("/.well-known/aicubes")).json();
    expect(wellKnown.downstream.applyOpen).toBe(true);
    expect(wellKnown.downstream.apply).toBe("/api/downline/apply");
    expect(typeof wellKnown.signingKey?.pem).toBe("string");
  });
});

describe("路由跟隨 Cube：沒有上線就沒有收結論的路由", () => {
  test("上線插槽沒綁：`/api/upline/decision` 不存在（404）", async () => {
    const node = await makeNode("aicubes-decision-gate-");
    nodes.push(node);
    const res = await node.app.request("/api/upline/decision", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: "x" }),
    });
    expect(res.status).toBe(404);
  });

  test("上線綁的是不支援申請的 Cube（沒有 marketplace.application）：一樣 404", async () => {
    const node = await makeNode("aicubes-decision-gate2-");
    nodes.push(node);
    // 官方市集 Cube 當上線（型別相容地提供 registry，但沒有申請能力）。
    const market = await installOfficialCube(node, "marketplace-local");
    const installation = await testInstallation(node.store, market.id, {
      shelfDir: node.paths.shelfDir,
    });
    await bindSlot(node.store, { slot: "upline", installationId: installation.id });
    await loadUplineState(node.deps);
    expect((await loadUplineState(node.deps)).canApply).toBe(false);

    const res = await node.app.request("/api/upline/decision", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: "x" }),
    });
    expect(res.status).toBe(404);
  });
});

describe("申請 → 同意 → 憑據可用（整條路真的走 HTTP）", () => {
  let a: Node;
  let b: Node;
  let serverA: ReturnType<typeof Bun.serve>;
  let applicationId = "";

  beforeAll(async () => {
    a = await makeNode("aicubes-apply-a-");
    b = await makeNode("aicubes-apply-b-");
    nodes.push(a, b);
    await bindDoorAndGoods(a);
    serverA = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: a.app.fetch });
    // B 的上線指到 A 的**根網址**：`/api/…` 由那顆上線 Cube 自己接。
    await bindHttpUpline(b, `http://127.0.0.1:${serverA.port}`);
  });

  afterAll(() => {
    serverA?.stop(true);
  });

  test("B 按申請：A 收到一筆未決定，B 拿到申請編號但沒有憑據", async () => {
    const result = await applyForUpline(b.deps);
    applicationId = result.id;
    expect(result.status).toBe("pending");

    const row = await readUplineApplicationRow(b.store);
    expect(row?.id).toBe(applicationId);
    // 金鑰對只留在 B（私鑰加密），公鑰送出去。
    expect(row?.private_key_enc).toContain("v1:");
    expect(row?.upline_public_pem).toContain("BEGIN PUBLIC KEY");

    const pending = await listDownlineApplications(a.store);
    expect(pending.length).toBe(1);
    expect(pending[0].status).toBe("pending");
    expect(pending[0].id).toBe(applicationId);

    // 同意之前：A 不給貨，B 的選單也沒有「市集」。
    const state = await loadUplineState(b.deps);
    expect(marketplaceMenuVisible(state)).toBe(false);
    expect(state.hasToken).toBe(false);
  });

  test("兩端算出來的指紋同一組（唯一能看出「中間人換過金鑰」的方法）", async () => {
    // B 這一端：自己產生的公鑰（送出去的那一把）＋ 釘住的上線簽章公鑰。
    const bSide = await readApplicationKeyFingerprints(b.deps);
    expect(bSide?.ownFingerprint).toMatch(/^[0-9a-f]{4} [0-9a-f]{4} [0-9a-f]{4} [0-9a-f]{4}$/);

    // A 這一端：收到的那把公鑰算出來的指紋要跟 B 自己算的一樣。
    const stored = await a.store.get<{ public_key: string }>(
      "SELECT public_key FROM downline_applications WHERE id = ?",
      applicationId,
    );
    expect(bSide?.ownFingerprint).toBeTruthy();
    expect(publicKeyFingerprint(stored!.public_key)).toBe(bSide!.ownFingerprint!);

    // 「上線簽章金鑰」也要對得上：B 釘住的是 A 現役的那一把（Ed25519）。
    const jwtKey = await getActiveJwtKey(a.deps.store);
    expect(bSide?.uplineFingerprint).toBeTruthy();
    expect(publicKeyFingerprint(jwtKey!.public_pem)).toBe(bSide!.uplineFingerprint!);
    // 證明它不是拿 RSA 公鑰算錯題目：簽章金鑰的指紋跟「我的公鑰」不同。
    expect(bSide!.uplineFingerprint).not.toBe(bSide!.ownFingerprint);
  });

  test("查狀態：未決定、沒有密文（免認證，但只有申請編號才知道怎麼問）", async () => {
    const res = await a.app.request(`/api/downline/status?id=${applicationId}`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.status).toBe("pending");
    expect(body.sealed).toBeUndefined();

    const missing = await a.app.request("/api/downline/status?id=nope");
    expect(missing.status).toBe(404);
  });

  test("A 同意：憑據只用 B 的公鑰封存（A 的資料庫裡沒有明文）", async () => {
    const application = (await listDownlineApplications(a.store))[0];
    const full = await a.store.get<{ public_key: string }>(
      "SELECT public_key FROM downline_applications WHERE id = ?",
      application.id,
    );
    const decided = await decideDownlineApplication(a.store, application.id, "approved", "test", {
      pepper: a.deps.config.apiKeyPepper,
      seal: (plain) => sealToPublicKey(full!.public_key, plain),
    });
    expect(decided?.status).toBe("approved");

    // 名冊多一列（只有 HMAC），申請列只多一段密文。
    const downlines = await a.store.all<{ prefix: string }>("SELECT prefix FROM downlines");
    expect(downlines.length).toBe(1);
    const sealedRow = await a.store.get<{ sealed_secret: string | null }>(
      "SELECT sealed_secret FROM downline_applications WHERE id = ?",
      application.id,
    );
    expect(sealedRow?.sealed_secret?.length).toBeGreaterThan(100);
    // 密文不是明文：資料庫裡看不到任何一段 `dl_live_`。
    expect(sealedRow?.sealed_secret).not.toContain("dl_live_");
    const leak = await a.store.get<{ n: number }>(
      "SELECT COUNT(*) AS n FROM downline_applications WHERE sealed_secret LIKE '%dl_live_%'",
    );
    expect(Number(leak?.n ?? 0)).toBe(0);
  });

  test("上線推結論（簽章的 JWT）：B 解開封存、寫好 UPLINE_TOKEN、選單出現", async () => {
    const row = await readUplineApplicationRow(b.store);
    const sealedRow = await a.store.get<{ sealed_secret: string }>(
      "SELECT sealed_secret FROM downline_applications WHERE id = ?",
      row!.id,
    );
    const jwt = await signDownlineDecision(
      a.deps.store,
      a.masterKey,
      a.publicUrl,
      row!.id,
      { status: "approved", sealed: sealedRow!.sealed_secret },
    );

    const res = await b.app.request("/api/upline/decision", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: jwt }),
    });
    expect(res.status).toBe(200);
    expect((await res.json()).changed).toBe(true);

    const state = await loadUplineState(b.deps);
    expect(state.application?.status).toBe("approved");
    expect(state.hasToken).toBe(true);
    expect(marketplaceMenuVisible(state)).toBe(true);

    // 憑據真的能用：B 從 A 的出口拿到貨（同一套契約、換一個方向）。
    const loaded = await loadMarketplace(b.deps);
    expect(loaded?.source).toBe("upline");
    try {
      const entries = await loaded!.cube.listCubes();
      expect(entries.length).toBeGreaterThanOrEqual(20);
    } finally {
      await loaded?.close?.();
    }
  });

  test("偽造的結論（別人的簽章／別的申請編號）驗不過，狀態不動", async () => {
    const other = await makeNode("aicubes-apply-c-");
    nodes.push(other);
    // 用另一台的金鑰簽一張「同意」：簽章對得上那把公鑰，但不是 A 的。
    const forged = await signDownlineDecision(
      other.deps.store,
      other.masterKey,
      other.publicUrl,
      "whatever",
      { status: "approved" },
    );
    const res = await b.app.request("/api/upline/decision", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: forged }),
    });
    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe("upline.decision_invalid");
  });

  test("A 撤銷之後：B 自己來查就知道，選單收起，**本機的憑據也刪掉**", async () => {
    expect(await hasUplineToken(b.deps)).toBe(true);
    await a.store.run("UPDATE downlines SET revoked_at = ?", Date.now());
    const result = await checkUplineApplication(b.deps, { force: true });
    expect(result.status).toBe("revoked");
    const state = await loadUplineState(b.deps);
    expect(marketplaceMenuVisible(state)).toBe(false);
    // 留著只會在每次載入時拿去撞 401；改網址時還會被送到別台去。
    expect(state.hasToken).toBe(false);
    expect(await hasUplineToken(b.deps)).toBe(false);
  });

  test("對方回滾到撤銷之前：已作廢的憑據不會被裝回來（撤銷是終點）", async () => {
    // 模擬 A 的資料庫被還原到撤銷前：名冊那一列的撤銷時間不見了、申請列回到
    // `approved`，連當初那段密文都還在（同一段密文當然可以再送一次）。
    const sealedRow = await a.store.get<{ sealed_secret: string }>(
      "SELECT sealed_secret FROM downline_applications WHERE id = ?",
      applicationId,
    );
    await a.store.run("UPDATE downlines SET revoked_at = NULL");
    await a.store.run(
      "UPDATE downline_applications SET status = 'approved', decided_at = ? WHERE id = ?",
      Date.now(),
      applicationId,
    );

    // 查詢那條路：B 已經在終點，連問都不問（問到的只可能是回滾後的「同意」）。
    const polled = await checkUplineApplication(b.deps, { force: true });
    expect(polled.status).toBe("revoked");
    expect(polled.changed).toBe(false);

    // 推送那條路才是危險的：簽章是真的、`aud` 是真的，只有「這一筆已經死了」是真的。
    // 用一個假的 sink 攔下稽核（沒有綁 audit 插槽時 `writeAudit` 什麼都不寫）。
    const seen: { action: string; result: string }[] = [];
    const sink: AuditSink = {
      driver: "test",
      describe: async () => ({}),
      append: async (input: { action: string; result: string }) => {
        seen.push({ action: input.action, result: input.result });
        return { id: "au_test", hash: "h" };
      },
      query: async () => ({ rows: [], total: 0 }),
      actions: async () => [],
      purge: async () => ({ deleted: 0, cutoff: null, days: null }),
      close: async () => undefined,
    } as unknown as AuditSink;
    configureAuditSink(sink);
    try {
      const jwt = await signDownlineDecision(
        a.deps.store,
        a.masterKey,
        a.publicUrl,
        applicationId,
        { status: "approved", sealed: sealedRow!.sealed_secret },
      );
      const res = await b.app.request("/api/upline/decision", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: jwt }),
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.changed).toBe(false);
      expect(body.status).toBe("revoked");
    } finally {
      configureAuditSink(null);
    }

    // 憑據沒有被裝回來，選單也不會自己復活。
    expect(await hasUplineToken(b.deps)).toBe(false);
    expect(marketplaceMenuVisible(await loadUplineState(b.deps))).toBe(false);
    // 留一筆「動作了，但拒絕」的稽核。
    expect(seen.map((item) => `${item.action}:${item.result}`)).toContain(
      "upline.decision.refused:deny",
    );
  });
});

describe("推不到就自己查：輪詢也拿得到同一段密文", () => {
  test("A 同意但沒有推（模擬 NAT）：B 的 checkUplineApplication 一樣核准", async () => {
    const a = await makeNode("aicubes-apply-poll-a-");
    const b = await makeNode("aicubes-apply-poll-b-");
    nodes.push(a, b);
    await bindDoorAndGoods(a);
    const serverA = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: a.app.fetch });
    try {
      await bindHttpUpline(b, `http://127.0.0.1:${serverA.port}`);
      const applied = await applyForUpline(b.deps);

      const full = await a.store.get<{ public_key: string }>(
        "SELECT public_key FROM downline_applications WHERE id = ?",
        applied.id,
      );
      await decideDownlineApplication(a.store, applied.id, "approved", "test", {
        pepper: a.deps.config.apiKeyPepper,
        seal: (plain) => sealToPublicKey(full!.public_key, plain),
      });

      // 沒有推、沒有頁面：只有那一支定時呼叫的函式。
      const result = await checkUplineApplication(b.deps, { force: true });
      expect(result.status).toBe("approved");
      expect(result.error).toBeNull();
      expect((await loadUplineState(b.deps)).hasToken).toBe(true);
    } finally {
      serverA.stop(true);
    }
  });

  test("A 拒絕：B 查到 rejected，選單不出現，可以重新申請", async () => {
    const a = await makeNode("aicubes-apply-reject-a-");
    const b = await makeNode("aicubes-apply-reject-b-");
    nodes.push(a, b);
    await bindDoorAndGoods(a);
    const serverA = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: a.app.fetch });
    try {
      await bindHttpUpline(b, `http://127.0.0.1:${serverA.port}`);
      const applied = await applyForUpline(b.deps);
      await decideDownlineApplication(a.store, applied.id, "rejected", "test", {
        pepper: a.deps.config.apiKeyPepper,
        seal: () => {
          throw new Error("拒絕不該封存");
        },
      });
      const result = await checkUplineApplication(b.deps, { force: true });
      expect(result.status).toBe("rejected");
      expect(marketplaceMenuVisible(await loadUplineState(b.deps))).toBe(false);

      // 重新申請：換一把金鑰對、換一個申請編號（舊的作廢）。
      const again = await applyForUpline(b.deps);
      expect(again.id).not.toBe(applied.id);
      expect((await readUplineApplicationRow(b.store))?.status).toBe("pending");
    } finally {
      serverA.stop(true);
    }
  });
});

describe("換上線／改網址：舊憑據一起清掉（不能把 A 的鑰匙送給別台）", () => {
  test("核准後 resetUplineApplication：申請列與 UPLINE_TOKEN 都不留", async () => {
    const a = await makeNode("aicubes-apply-reset-a-");
    const b = await makeNode("aicubes-apply-reset-b-");
    nodes.push(a, b);
    await bindDoorAndGoods(a);
    const serverA = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: a.app.fetch });
    try {
      await bindHttpUpline(b, `http://127.0.0.1:${serverA.port}`);
      const applied = await applyForUpline(b.deps);
      const full = await a.store.get<{ public_key: string }>(
        "SELECT public_key FROM downline_applications WHERE id = ?",
        applied.id,
      );
      await decideDownlineApplication(a.store, applied.id, "approved", "test", {
        pepper: a.deps.config.apiKeyPepper,
        seal: (plain) => sealToPublicKey(full!.public_key, plain),
      });
      expect((await checkUplineApplication(b.deps, { force: true })).status).toBe("approved");
      expect(await hasUplineToken(b.deps)).toBe(true);

      await resetUplineApplication(b.deps);

      expect(await readUplineApplicationRow(b.store)).toBeNull();
      expect(await hasUplineToken(b.deps)).toBe(false);
      // 密鑰列整個不見：上線 Cube 載入時拿不到東西，就不會把舊 token 送出去。
      const left = await b.store.get<{ n: number }>(
        "SELECT COUNT(*) AS n FROM secrets WHERE owner_type = 'installation' AND `key` = 'UPLINE_TOKEN'",
      );
      expect(Number(left?.n ?? 0)).toBe(0);
      // 「市集」跟著消失，不會還擺著一個進不去的入口。
      expect(marketplaceMenuVisible(await loadUplineState(b.deps))).toBe(false);
    } finally {
      serverA.stop(true);
    }
  });
});

describe("管理員在 /downline 按下同意（真的走 session 與表單）", () => {
  test("頁面看得到申請；按同意之後名冊多一列、留一筆稽核", async () => {
    const a = await makeNode("aicubes-apply-admin-");
    nodes.push(a);
    await bindDoorAndGoods(a);

    const admin = await createUser(a.store, {
      email: "admin@example.com",
      displayName: "管理員",
      passwordHash: "x",
      role: "owner",
    });
    const cookie = `cf_session=${
      (await createSession(a.store, { userId: admin.id }, {})).token
    }`;
    await markSetupCompleted(a.store);

    // 一筆待決定的申請（模擬對方按了申請）。
    const { generateDeviceKeyPair } = await import("@aicubes/kernel");
    const keys = generateDeviceKeyPair();
    const applied = await a.app.request("/api/downline/apply", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        id: "applyform0000000001",
        label: "B 店",
        source: "http://b.example",
        publicKey: keys.publicPem,
      }),
    });
    expect(applied.status).toBe(202);

    const page = await a.app.request("/downline", { headers: { cookie } });
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain("B 店");
    // 申請列印出「對方送來的公鑰」指紋，同一頁也印出自己的簽章金鑰指紋：
    // 這兩組就是兩台管理員要互相用講的對一次的數字。
    expect(html).toContain(publicKeyFingerprint(keys.publicPem));
    const ownKey = await getActiveJwtKey(a.deps.store);
    expect(html).toContain(publicKeyFingerprint(ownKey!.public_pem));

    const approved = await a.app.request("/downline/applications/applyform0000000001/approve", {
      method: "POST",
      headers: { cookie },
    });
    expect(approved.status).toBe(302);
    const rows = await a.store.all<{ label: string }>("SELECT label FROM downlines");
    expect(rows.map((row) => row.label)).toEqual(["B 店"]);
    // 再按一次不會多發一支（同一筆申請只能決定一次）。
    const again = await a.app.request("/downline/applications/applyform0000000001/approve", {
      method: "POST",
      headers: { cookie },
    });
    expect(again.status).toBe(302);
    expect((await a.store.all("SELECT id FROM downlines")).length).toBe(1);
  });
});

/**
 * 自動審查（`settings.downline.review = 'auto'`）＋ 兩道上限。
 *
 * 這一組之前**完全沒有測試**：`auto` 是 P6 加的功能，卻只有文件在描述它。
 * 三件事在這裡釘住——
 *
 * 1. `auto` ＝受理那一次就是結論（`200 {status:'approved', sealed}`），而且那支
 *    密文解得開、能拿去拿貨（否則「核准」只是畫面上的一句話）。
 * 2. 申請端點免認證，所以**入口要有速率**：同一來源一直打會被 429，而且那個 429
 *    不能順手把 `downline_applications` 灌長。
 * 3. 名冊滿了（`MAX_AUTO_DOWNLINES`）就不再寫申請列，直接 429——不是靜默改回人工，
 *    也不是先寫一列垃圾再說「滿了」。
 */
describe("自動審查：受理即核准，而且有兩道上限", () => {
  test("auto：同一次回應就 approved，密文解得開、憑據真的能拿貨", async () => {
    const a = await makeNode("aicubes-auto-approve-");
    nodes.push(a);
    await bindDoorAndGoods(a);
    await saveDownlineReview(a.deps, "auto");

    const keys = generateDeviceKeyPair();
    const res = await a.app.request("/api/downline/apply", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        id: "autoapprove000000001",
        label: "直接進來的 B 店",
        source: "http://auto.example",
        publicKey: keys.publicPem,
      }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { status: string; sealed: string };
    expect(body.status).toBe("approved");
    expect(typeof body.sealed).toBe("string");

    // 憑據只在對方那一端解得開：本機用自己的私鑰解回明文。
    const plain = openWithPrivateKey(keys.privatePem, body.sealed);
    expect(plain.startsWith("dl_live_")).toBe(true);

    // 名冊真的多了一台，而且那支憑據是有效的那一支（不是只寫了 label）。
    const rows = await listDownlines(a.deps.store);
    expect(rows.map((row) => row.label)).toEqual(["直接進來的 B 店"]);
    const authenticated = await authenticateDownline(a.deps.store, plain, a.deps.config.apiKeyPepper);
    expect(authenticated?.id).toBe(rows[0].id);

    // 稽核留下「這筆沒有人按過」的記號。
    const decidedBy = await a.store.get<{ decided_by: string }>(
      "SELECT decided_by FROM downline_applications WHERE id = 'autoapprove000000001'",
    );
    expect(decidedBy?.decided_by).toBe("auto");
  });

  test("同一來源狂送：第 7 次起 429，而且被擋下的那些沒有寫進申請表", async () => {
    const a = await makeNode("aicubes-apply-ratelimit-");
    nodes.push(a);
    await bindDoorAndGoods(a);

    const keys = generateDeviceKeyPair();
    const send = (n: number) =>
      a.app.request("/api/downline/apply", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          id: `ratelimit${String(n).padStart(15, "0")}`,
          label: `第 ${n} 次`,
          source: "http://flood.example",
          publicKey: keys.publicPem,
        }),
      });

    // 視窗內 6 次（`AICUBES_DOWNLINE_APPLY_PER_IP` 的預設）。
    for (let i = 1; i <= 6; i += 1) {
      expect((await send(i)).status).toBe(202);
    }
    const blocked = await send(7);
    expect(blocked.status).toBe(429);
    const error = (await blocked.json()) as { error: { code: string } };
    expect(error.error.code).toBe("quota.exceeded");

    // 被擋的那次沒有留下任何一列（限流在 applyDownline 之前）。
    const rows = await a.store.all<{ id: string }>("SELECT id FROM downline_applications");
    expect(rows.map((row) => row.id)).not.toContain("ratelimit0000000000007");
    // 而且那 6 次也沒有把表灌成 6 列：同一台的歷史被保留策略壓在 3 筆＋1 筆待決定。
    expect(rows).toHaveLength(4);
  });

  test("名冊滿了：429，而且不會先寫一筆申請列", async () => {
    const a = await makeNode("aicubes-auto-rosterfull-");
    nodes.push(a);
    await bindDoorAndGoods(a);
    await saveDownlineReview(a.deps, "auto");

    // 直接把名冊塞到上限（真的發 5000 支太慢；這裡要驗的是「滿了會怎樣」）。
    await a.store.run(
      `INSERT INTO downlines (id, label, note, prefix, token_hash, scopes, created_at)
       SELECT 'dl_bulk_' || n, 'bulk', '', 'dl_live_dl_bulk_' || n, printf('%064x', n), 'marketplace:read', 0
         FROM (WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM seq WHERE n < ?) SELECT n FROM seq)`,
      MAX_AUTO_DOWNLINES,
    );

    const keys = generateDeviceKeyPair();
    const res = await a.app.request("/api/downline/apply", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        id: "rosterfull0000000001",
        label: "第一千零一台",
        source: "http://late.example",
        publicKey: keys.publicPem,
      }),
    });
    expect(res.status).toBe(429);
    const error = (await res.json()) as { error: { code: string; message: string } };
    expect(error.error.code).toBe("quota.exceeded");
    // 訊息要指到對的人：擁有者去撤銷憑據，不是叫對方重試。
    expect(error.error.message).toContain("撤銷");

    const rows = await a.store.all<{ id: string }>(
      "SELECT id FROM downline_applications WHERE id = 'rosterfull0000000001'",
    );
    expect(rows).toHaveLength(0);
    expect((await listDownlines(a.deps.store)).length).toBe(MAX_AUTO_DOWNLINES);
  });
});
