/**
 * 下線的市集頁：**清單只給 id 與版本，頁面還是畫得出來**。
 *
 * 這條測試走的是完整的一條路（使用者 2026-11-28 的要求）：
 *
 *   上線的出口（`/api/marketplace`）
 *     → 下線的上線 Cube（`official.upline.http`，三階段：清單／明細／檔案）
 *     → 上線清單暫存（`services/upline-cache.ts`，這一份很小）
 *     → `enrichMarketplaceListing()`：只有「新商品／可更新」才去要明細
 *     → `/marketplace?state=new` 頁面
 *
 * 要證的三件事：
 *
 * 1. **畫得出來**：上線只給 `{ id, version }`，畫面上的名稱是從 `detail` 補的。
 * 2. **只為差集付錢**：已經最新的那幾筆**一個 detail 請求都不發**。
 * 3. **舊路還在**：`index.json` 與「整份目錄」的行為沒有被拿掉。
 *
 * 這幾件事各自在別處有單元測試，但「接起來」只有這裡看得到 —— 兩邊都綠、
 * 線路上卻多繞一圈，是這種改動最容易犯的錯。
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zipSync } from "fflate";
import { afterAll, describe, expect, test } from "bun:test";
import {
  createDownline,
  createSession,
  createUser,
  deriveSubkey,
  encryptSecret,
  ensureDirs,
  ensureJwtKey,
  getCubeVersionByRef,
  getMasterKey,
  markSetupCompleted,
  openStore,
  resolvePaths,
  upsertInstallationSecret,
} from "@aicubes/kernel";
import type { PlatformStore } from "@aicubes/kernel";
import { installCubeFromZip, packCubeDir } from "@aicubes/cube-loader";
import type { AppConfig, Deps } from "../config";
import { createApp } from "../app";
import { addToShelf, readShelfIndex, seedShelf } from "../services/shelf";
import { installShelfEntries } from "../services/shelf-import";
import { bindSlot, testInstallation, testDeps } from "../services/test-support";
import { loadUplineState } from "../services/upline";
import { visibleHtml } from "../views/test-helpers";

const PROJECT_ROOT = join(import.meta.dir, "../../../..");
const CUBES = join(PROJECT_ROOT, "cubes", "official");

interface Node {
  root: string;
  paths: ReturnType<typeof resolvePaths>;
  masterKey: Buffer;
  store: PlatformStore;
  deps: Deps;
  app: ReturnType<typeof createApp>;
}

async function makeNode(prefix: string): Promise<Node> {
  const root = mkdtempSync(join(tmpdir(), prefix));
  const paths = resolvePaths(root);
  ensureDirs(paths);
  const masterKey = getMasterKey(paths.masterKeyFile);
  const store = await openStore(paths.systemDb);
  const deps = testDeps(store, {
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
  const app = createApp(deps);
  await ensureJwtKey(deps.store, masterKey, paths.jwtPublicPem);
  seedShelf(deps, { assetsRoot: PROJECT_ROOT });
  await installShelfEntries(deps, { kinds: ["slot"] });
  return { root, paths, masterKey, store, deps, app };
}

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

/** 一台願意出貨的機器人：門（`downstream`）＋ 貨（`marketplace`）。 */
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

const nodes: Node[] = [];
afterAll(async () => {
  for (const node of nodes) {
    await node.store.close();
    rmSync(node.root, { recursive: true, force: true });
  }
});

describe("下線的市集頁走三階段", () => {
  test("上線只給 id 與版本，頁面照樣畫得出來；已經最好的那幾筆一個 detail 都不問", async () => {
    // ── A 店：出貨口 ────────────────────────────────────────────────────
    const a = await makeNode("aicubes-page-a-");
    nodes.push(a);
    await bindDoorAndGoods(a);
    // 一筆 B 沒有的貨（「新商品」那一張卡）：名稱只有 A 的 detail 知道。
    // 真的做成一個合法的 Cube 套件 —— 這樣下面的「下載」也走得完整條路。
    addToShelf(a.deps, {
      kind: "cube",
      id: "official.brand.new",
      name: "全新技能",
      version: "2.0.0",
      type: "policy-cube",
      description: "只有上線才有的說明",
      bytes: new Uint8Array(
        zipSync({
          "cube.json": new TextEncoder().encode(
            JSON.stringify({
              schemaVersion: "1.0",
              id: "official.brand.new",
              name: "全新技能",
              version: "2.0.0",
              type: "policy-cube",
              apiVersion: "^1.0",
              runtime: "inline",
              provides: [],
              requires: [],
              permissions: [],
              secrets: [],
              limits: { timeoutMs: 1000, maxConcurrency: 1, memoryMb: 16 },
              description: "只有上線才有的說明",
            }),
          ),
          "dist/index.js": new TextEncoder().encode("export default {};"),
        }),
      ),
    });
    const created = await createDownline(a.store, { label: "B 店" }, a.deps.config.apiKeyPepper);

    // 記下 A 被問了哪些路徑（這條測試的重點就是「問了幾次」）。
    const seen: string[] = [];
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch(req) {
        seen.push(new URL(req.url).pathname);
        return a.app.fetch(req);
      },
    });

    try {
      // ── B 店：只有貨架上的官方基本貨（版本與 A 相同） ────────────────
      const b = await makeNode("aicubes-page-b-");
      nodes.push(b);
      const uplineCube = await installOfficialCube(b, "upline-http");
      const uplineInstall = await testInstallation(b.store, uplineCube.id, {
        baseUrl: `http://127.0.0.1:${server.port}`,
      });
      await upsertInstallationSecret(
        b.store,
        uplineInstall.id,
        "UPLINE_TOKEN",
        encryptSecret(created.plain, b.masterKey),
      );
      await bindSlot(b.store, { slot: "upline", installationId: uplineInstall.id });
      await loadUplineState(b.deps);

      const admin = await createUser(b.store, {
        email: "admin@example.com",
        displayName: "管理員",
        passwordHash: "x",
        role: "owner",
      });
      const cookie = `cf_session=${(await createSession(b.store, { userId: admin.id }, {})).token}`;
      await markSetupCompleted(b.store);

      // ── 新商品：只有一筆，所以只該問一個明細 ────────────────────────
      const fresh = await b.app.request("/marketplace?state=new", { headers: { cookie } });
      expect(fresh.status).toBe(200);
      // 去掉 `page-model`（給助手看的頁面事實會列出所有條目的名字，不算畫面）。
      const freshHtml = visibleHtml(await fresh.text());
      // 名稱與說明來自 A 的 detail（清單裡沒有這兩個欄位）。
      expect(freshHtml).toContain("全新技能");
      expect(freshHtml).toContain("只有上線才有的說明");
      // 已經最新的那幾筆不在這一頁（＝不必為它們要明細）。
      expect(freshHtml).not.toContain("代理插槽");
      const detailsForFresh = seen.filter((path) => path.startsWith("/api/marketplace/detail/"));
      expect(detailsForFresh).toEqual(["/api/marketplace/detail/official.brand.new.json"]);
      // 清單只抓一次，而且的確認的是很小的那一份。
      expect(seen.filter((path) => path === "/api/marketplace/list.json")).toHaveLength(1);
      expect(seen.filter((path) => path === "/api/marketplace/index.json")).toHaveLength(0);

      // ── 已最新：名稱來自 B 自己的貨架，**一個 detail 都不再問** ─────
      //
      // 這一趟完全不出門：清單在暫存裡（五分鐘），剛剛問到的明細也併回暫存了。
      // 這就是「一個簡單的 JSON 就知道有沒有新貨」之後該有的樣子 —— 沒有新東西
      // 的頁面不該再產生任何上線流量。
      seen.length = 0;
      const same = await b.app.request("/marketplace?state=same", { headers: { cookie } });
      expect(same.status).toBe(200);
      const sameHtml = visibleHtml(await same.text());
      expect(sameHtml).toContain("代理插槽");
      // 唯一的請求是自我介紹（`/.well-known/aicubes`，每顆 Cube 實例問一次）：
      // 沒有 list.json、沒有 index.json、沒有 detail。
      expect(seen.filter((path) => !path.startsWith("/.well-known/"))).toEqual([]);

      // ── 第三階段：按下安裝才去抓檔案（而且只抓那一份） ──────────────
      seen.length = 0;
      const download = await b.app.request("/marketplace/official.brand.new/download", {
        method: "POST",
        headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
        body: "version=2.0.0",
      });
      expect(download.status).toBe(302);
      // 進貨走完三個階段：明細（清單已在暫存裡）→ 檔案。沒有再搬整份目錄。
      expect(seen).toContain("/api/marketplace/detail/official.brand.new.json");
      expect(seen).toContain("/api/marketplace/files/official.brand.new@2.0.0.zip");
      expect(seen).not.toContain("/api/marketplace/index.json");
      // 落地：B 的貨架多一筆（下載完就上架，這是「進貨三條路都落在貨架」的規則）。
      expect(readShelfIndex(b.deps).some((item) => item.id === "official.brand.new")).toBe(true);

      // ── 詳細頁：點名稱進去看那一筆（不是第二個 /marketplace） ────────
      //
      // 三階段裡「明細」本來就備好了，詳細頁只是把它畫完整：一筆一個請求，
      // 不會因為「要看完整說明」就把整份目錄拉下來。
      seen.length = 0;
      const detail = await b.app.request("/marketplace/official.brand.new", {
        headers: { cookie },
      });
      expect(detail.status).toBe(200);
      const detailHtml = visibleHtml(await detail.text());
      expect(detailHtml).toContain("全新技能");
      expect(detailHtml).toContain("只有上線才有的說明");
      expect(detailHtml).toContain("official.brand.new");
      expect(seen.filter((path) => path.startsWith("/api/marketplace/detail/"))).toEqual([
        "/api/marketplace/detail/official.brand.new.json",
      ]);
      expect(seen).not.toContain("/api/marketplace/index.json");
      // 上一段按過下載：貨在貨架上（不等於裝起來），詳細頁要把這兩件事分開講。
      expect(detailHtml).toContain("貨架上有 v2.0.0");
      expect(detailHtml).toContain("未安裝");

      // 上線沒有這一筆：404 而不是 200 配一句話（書籤要能誠實地說它不在了）。
      seen.length = 0;
      const missing = await b.app.request("/marketplace/official.brand.missing", {
        headers: { cookie },
      });
      expect(missing.status).toBe(404);
      expect(visibleHtml(await missing.text())).toContain("下架");
    } finally {
      server.stop(true);
    }
  }, 30_000);
});
