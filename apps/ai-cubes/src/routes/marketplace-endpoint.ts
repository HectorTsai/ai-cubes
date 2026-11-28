/**
 * 對下線的市集端點（規格 §4〈下線的門〉／〈下線的貨〉）。
 *
 * ## 這幾條路由是「我拿貨給下線」的 HTTP 長相
 *
 * 平台**不認識 HTTP 的內容**：清單與檔案是 `marketplace` 插槽那顆 Cube 給的
 * （`listCubes()`／`fetchCube()`／`fetchCubeVersion?()`／`fetchIcon?()`），門是
 * `downstream` 插槽那顆 Cube 開的（`authorize()`）。這裡只做三件平台才做得動的事：
 *
 * 1. 把 URL 對到契約呼叫（清單、某個版本、圖示）。
 * 2. 驗下線憑據（名冊在平台，`downlines` 表）。
 * 3. 把結果包成下線那顆 `official.upline.http` 看得懂的形狀。
 *
 * 所以「換一顆走 S3 的市集 Cube」不必改這裡；「下線不是機器人、是 curl」也照樣能用。
 *
 * ## 三階段：清單 → 明細 → 檔案
 *
 * 對下線的取貨協定刻意拆三步（v8.29／api 1.2），因為三件事的**頻率差很多**：
 *
 * | 階段 | 路徑 | 回什麼 | 誰在什麼時候用 |
 * | --- | --- | --- | --- |
 * | 清單 | `GET /api/marketplace/list.json` | **只有** `[{id, version}]`，一個 JSON 全給 | 判斷「有沒有新商品／有沒有更新的商品」 |
 * | 明細 | `GET /api/marketplace/detail/<id>.json` | 那一筆的完整資訊（名稱、說明、歷史版本、checksum、檔名） | 真的要逛／要裝某一筆時 |
 * | 檔案 | `GET /api/marketplace/files/<id>@<版本>.zip` | 那個版本的 zip | 按下安裝 |
 *
 * 這樣一來「上線有沒有新貨」是**一份很小的 JSON**，不必把整份目錄連同說明、
 * 歷史版本、checksum 一起搬。**不分頁**：清單本來就只是 id 與版本，幾千筆也還是
 * 一份幾十 KB 的檔案，分成一頁一頁只會讓「有沒有更新」變成 N 次往返。
 *
 * 舊的 `index.json`（整份目錄含全部欄位）**留著**，給還沒升級的下線：它與
 * `list.json` ＋ `detail` 給的是同一份資料，只是擠在一起。
 *
 * ## 同一份清單不重傳（ETag／`If-None-Match`）
 *
 * 清單與明細都帶**強 ETag**（內容的雜湊）：
 *
 * ```
 * GET /api/marketplace/list.json
 *   → 200 { etag: "a1b2…", cache-control: private, no-cache, vary: authorization }
 * GET /api/marketplace/list.json
 *   If-None-Match: "a1b2…"
 *   → 304（沒有 body）
 * ```
 *
 * 「有沒有新貨」本來就該**常常問**，而 ETag 讓「沒變」問一次只花一個來回、不傳
 * 內容。這比把快取 TTL 拉長好：TTL 是拿「多久才看得到新貨」換流量，ETag 兩者都要。
 * 內容雜湊而不是版本號／mtime —— 同一個版本重打包要算「變了」，`touch` 要算「沒變」。
 *
 * 304 一樣先過認證：沒憑據的人不能從「304 還是 401」反推這台有沒有某個 id。
 * 回應是 `private` 且 `vary: authorization`：不同下線看到的貨不同，快取不能跨身分重用。
 *
 * ## 檔案名稱由平台決定，不是 Cube
 *
 * `MarketplaceCubeEntry` 沒有「檔名」這個欄位（契約只管 id／版本），而 HTTP 需要
 * 一個路徑。所以**端點自己**規定 `<id>@<version>.zip` 並寫進 `detail`（以及
 * `index.json`）的 `file`／`versions[].file`；Cube 只負責給位元組。這也是為什麼
 * 「換一顆 Cube 不用管檔名」——檔名是這條路由的實作細節。
 *
 * 副檔名一律 `.zip`：四類資源（cube／slot／skill／assistant）在貨架上都是 zip
 * （`services/shelf.ts`），`official.upline.http` 也照這個假設抓檔。
 *
 * ## 認證
 *
 * `Authorization: Bearer dl_live_…`（下線憑據，`/downline` 頁發）。門核准的
 * `scopes` 必須含 `marketplace:read` 才給貨：「能進來」與「能拿貨」是兩層。
 *
 * ## 路由跟隨 Cube，不是寫死的
 *
 * Hono 的路由是開機時一次註冊的，所以「這條路由存不存在」是在**請求當下**判斷的：
 * 沒有東西可給（`marketplace` 插槽沒綁）或沒門（`downstream` 插槽沒綁）時，
 * `/api/downline/apply` 回 404，跟「這條路由根本不存在」在外面看起來一樣；
 * 自我介紹（`/.well-known/aicubes`）也不會廣告它。所以對外看到的 API 表面
 * 就是**這一台裝了什麼**：換掉／解綁一顆 Cube，能力立刻跟著消失，不必重啟。
 *
 * 判斷用的兩顆插槽：
 *
 * - 收申請要**有貨**：`marketplace` 插槽（出向）綁了才有東西可給。
 * - 收申請也要**有門**：`downstream` 插槽決定「誰能進來」，沒門就沒有人進得來。
 *
 * 查狀態（`/api/downline/status`）不受這兩個閘門限制：那是「已經存在的申請現在
 * 怎麼了」，貨或門後來被解綁，對方仍然要查得到自己被撤銷了。
 *
 * ## 申請制：`/api/downline/apply` 與 `/api/downline/status`
 *
 * 這兩條是**免認證**的（對方的憑據還沒發，不給它開門就永遠進不來），所以它們
 * 自己負責證明身分的方式：
 *
 * - `apply`：對方送**它自己的 RSA 公鑰**（私鑰不出門）。平台只收公鑰、只回申請編號。
 * - `status`：用**對方自己產生的申請編號**（128 bit 隨機）查狀態；狀態裡附的憑據
 *   是用它那把公鑰加密的（`sealed`），別人拿到也解不開。
 *
 * 同意的動作在管理員那一側（`/downline`）：那時才產生憑據，並把同一段密文放進
 * 簽章的 JWT 推回給對方（推不到就靠對方來查，兩條路回的是同一段密文）。
 *
 * ## 免認證的入口要有天花板（而且放對地方）
 *
 * 申請端點是公開的，所以每一層都要講清楚自己擋什麼：
 *
 * | 層 | 擋什麼 | 在哪 |
 * | --- | --- | --- |
 * | 速率 | 打多快 | 這支檔案裡的兩道 `SlidingWindow`（每個 app 一份，重啟即清零） |
 * | 列數 | 表的總量 | kernel 的保留策略（`pruneApplicationsForSource()`，每個 `source` 留 1 筆 pending ＋ 3 筆歷史） |
 * | 核准數 | 發出去幾支有效憑據 | `MAX_AUTO_DOWNLINES`（防呆值，不是容量上限） |
 *
 * 三個都不在「沒開門」之前判斷：先 404（這台不收下線），再 400（請求本身壞了），
 * 然後才是 429——順序反過來的話，外面可以從錯誤碼反推這台開不開放收下線。
 * 而且三個 429 都在**寫入之前**，被擋下的請求不會在 `downline_applications` 留垃圾列。
 *
 * ## 三種「不行」要分開講（下線才修得動）
 *
 * | 情況 | 回應 |
 * | --- | --- |
 * | 這台不是 Ai-Cubes 節點／沒開門 | 403 `downstream.closed`／`.no_marketplace` |
 * | 有門，憑據不對或門不放行 | 401 `downstream.denied` |
 * | 門／市集插槽壞了（載不起來、回了怪東西） | 502 `downstream.*`／`marketplace.*` |
 */
import { Hono } from "hono";
import type { Context } from "hono";
import { getConnInfo } from "hono/bun";
import {
  MAX_AUTO_DOWNLINES,
  UPLINE_SLOTS,
  applicationState,
  applyDownline,
  countActiveDownlines,
  decideDownlineApplication,
  getActiveJwtKey,
  getBinding,
  getDownlineApplication,
  listDownlines,
  resolveSlotDetail,
  sealToPublicKey,
  sha256Hex,
  stableStringify,
  writeAudit,
} from "@aicubes/kernel";
import {
  DOWNSTREAM_MARKET_READ_SCOPE,
  DOWNSTREAM_RUN_SCOPE,
  Errors,
} from "@aicubes/shared";
import type { MarketplaceCubeEntry } from "@aicubes/shared";
import type { Deps } from "../config";
import type { AppEnv } from "../middleware/session";
import { entryVersions, loadOutboundMarketplace, MARKETPLACE_SLOT } from "../services/marketplace";
import { loadUplineAccess } from "../services/upline-access";
import type { LoadedMarketplace } from "../services/marketplace";
import {
  currentDownlineReview,
  currentDownstream,
  downstreamReady,
  loadDownstreamState,
} from "../services/downstream";
import type { OpenedDownstream } from "../services/downstream";
import { currentPlatformSettings } from "../services/platform-settings";
import { SlidingWindow } from "../services/rate-limit";
import { openDownstream } from "../services/downstream";
import { UPLINE_RUN_ENDPOINT } from "./upline-execution";

/** 市集端點的根路徑（`index.json` 與檔案都在它底下）。 */
export const MARKETPLACE_ENDPOINT = "/api/marketplace";

/** 對方的申請入口（免認證，見檔頭〈申請制〉）。 */
export const DOWNLINE_APPLY_ENDPOINT = "/api/downline/apply";
/** 對方查申請狀態（憑 128 bit 的申請編號，免憑據）。 */
export const DOWNLINE_STATUS_ENDPOINT = "/api/downline/status";

/** `files/<id>@<version>.zip`。兩邊都只收安全字元（與貨架的檔名規則一致）。 */
const FILE_PATTERN = /^([A-Za-z0-9][A-Za-z0-9._-]*)@([0-9A-Za-z][0-9A-Za-z.+-]*)\.zip$/;
/** `icons/<id>.png`。 */
const ICON_PATTERN = /^([A-Za-z0-9][A-Za-z0-9._-]*)\.png$/;
/** `detail/<id>.json`。id 本來就允許 `.`（`official.slot.agent`），所以尾巴才算副檔名。 */
const DETAIL_PATTERN = /^([A-Za-z0-9][A-Za-z0-9._-]*)\.json$/;

function fileName(id: string, version: string): string {
  return `files/${id}@${version}.zip`;
}

/**
 * 清單階段的那一筆：**只有 id 與版本**。
 *
 * 刻意不帶名稱與說明 —— 這是「有沒有新貨／有沒有新版」用的，不是給人逛的。
 * 幾千筆也還是幾十 KB，所以不分頁。
 */
function wireInventory(entry: MarketplaceCubeEntry): { id: string; version: string } {
  return { id: entry.id, version: entry.version };
}

/**
 * 一個條目在 HTTP 上的形狀。
 *
 * 欄位刻意**幾乎等於貨架的 `index.json`**：下線那顆 `official.upline.http` 就是
 * 照那個格式解析的（同一套契約，換一個來源不用改 parser）。
 */
function wireEntry(entry: MarketplaceCubeEntry, withIcons: boolean): Record<string, unknown> {
  const versions = entryVersions(entry).map((item) => ({
    version: item.version,
    file: fileName(entry.id, item.version),
    ...(item.sizeBytes === undefined ? {} : { sizeBytes: item.sizeBytes }),
    ...(item.checksum ? { checksum: item.checksum } : {}),
  }));
  return {
    id: entry.id,
    name: entry.name,
    ...(entry.nameEn ? { nameEn: entry.nameEn } : {}),
    version: entry.version,
    type: entry.type,
    kind: entry.kind ?? "cube",
    ...(entry.description ? { description: entry.description } : {}),
    ...(entry.entitlement ? { entitlement: entry.entitlement } : {}),
    ...(entry.sizeBytes === undefined ? {} : { sizeBytes: entry.sizeBytes }),
    ...(entry.checksum ? { checksum: entry.checksum } : {}),
    // 圖示是「按需要才拿」的二進位，清單裡只放路徑（與貨架同一個做法）。
    ...(withIcons ? { icon: `icons/${entry.id}.png` } : {}),
    file: fileName(entry.id, entry.version),
    versions,
  };
}

/**
 * 內容的 ETag：**強驗證**，值是內容的雜湊。
 *
 * 為什麼不拿「檔案修改時間」或「版本號」當 ETag：那兩者都不代表**內容**。
 * 一個目錄的 mtime 會因為 `touch` 而變（明明沒變也重傳），版本號會因為
 * 「同一版重打包」而說謊（變了卻回 304）。雜湊是唯一「內容一樣就是一樣」的
 * 識別，而且跨機器、跨重開機都相同（同一份貨在兩台上線給同一個 ETag）。
 */
function etagOf(payload: unknown): string {
  return `"${sha256Hex(stableStringify(payload))}"`;
}

/** `If-None-Match` 裡有沒有這一個（支援 `*`、`W/` 弱比較與逗號清單）。 */
function etagMatches(header: string | undefined, etag: string): boolean {
  if (!header) return false;
  return header.split(",").some((part) => {
    const token = part.trim();
    return token === "*" || token === etag || token === `W/${etag}`;
  });
}

/**
 * 帶 ETag 的 JSON 回應：內容沒變就回 **304**（沒有 body）。
 *
 * 兩個標頭都不能省：
 *
 * - `cache-control: private, no-cache` —— `private` 是因為「不同下線看到的貨不同」
 *   （不能進共享快取）；`no-cache` 是「可以存，但每次都要回來問」。用 `no-store`
 *   的話用戶端根本不會存，ETag 也就永遠沒人拿來比對。
 * - `vary: authorization` —— 同一個網址換一組憑據就是另一份內容，快取要認得。
 *
 * 304 一樣要**先過認證**（呼叫端都在 `withOutbound()` 裡算這一份）：沒憑據的人
 * 不能從「304 還是 401」反推這台有沒有這個 id。
 */
function respondJson(
  c: Context<AppEnv>,
  payload: unknown,
  extraHeaders: Record<string, string> = {},
): Response {
  const etag = etagOf(payload);
  const headers = {
    etag,
    "cache-control": "private, no-cache",
    vary: "authorization",
    ...extraHeaders,
  };
  if (etagMatches(c.req.header("if-none-match"), etag)) {
    // 304 不帶 body（RFC 9110 §15.4.5）：帶了只是讓「省下來的」又傳一次。
    return c.body(null, 304, headers);
  }
  return c.json(payload, 200, headers);
}

/**
 * 這台有沒有在收申請：**門（`downstream`）＋ 貨（`marketplace`）都綁了**才算。
 *
 * 為什麼要貨：收了申請、同意了、對方卻什麼都拿不到（`downstream.no_marketplace`），
 * 那不是「下線」而是「掛了一個名字」。所以要貨；而沒有門就更明確——沒人進得來。
 */async function applicationsOpen(deps: Deps): Promise<boolean> {
  const downstream = await loadDownstreamState(deps);
  if (!downstreamReady(downstream)) return false;
  const market = await getBinding(deps.store, MARKETPLACE_SLOT);
  return Boolean(market?.installation_id);
}

/** 環境變數裡的正整數，讀不到就用預設（照 `AICUBES_INTERNAL_MAX_CONCURRENCY` 的慣例）。 */
function envNumber(name: string, fallback: number): number {
  const raw = Number(process.env[name]);
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : fallback;
}

/**
 * 誰在打（給限流用）。
 *
 * 順序刻意是「標頭 → 真 socket」：跑在反向代理後面時，socket 那一端每一台都是
 * 代理自己（127.0.0.1），用 socket 會讓所有下線共用一個桶。標頭可以被偽造，
 * 所以**不是**靠它當牆——真正的天花板是那道全域視窗。
 *
 * 三種都沒有時回 `"unknown"`（`app.request()` 的測試就是這一種）：那是刻意留的
 * 共用桶，寧可一起被限，也不要變成「沒有 IP 就完全沒有限制」。
 */
function clientIp(c: Context<AppEnv>): string {
  const forwarded = c.req.header("x-forwarded-for")?.split(",")[0]?.trim();
  if (forwarded) return forwarded;
  const real = c.req.header("x-real-ip")?.trim();
  if (real) return real;
  try {
    const address = getConnInfo(c).remote.address;
    if (address) return address;
  } catch {
    // 沒有真的 socket（`app.request()`、或換了 adapter）：當成同一個來源。
  }
  return "unknown";
}

export function marketplaceEndpointRoutes(deps: Deps) {
  const router = new Hono<AppEnv>();

  /**
   * 申請端點的兩道視窗。
   *
   * **為什麼需要**：`/api/downline/apply` 是免認證的，所以任何人都能讓
   * `downline_applications` 多一列。名冊有上限（`MAX_AUTO_DOWNLINES`）擋
   * 核准數，`MAX_PENDING_APPLICATIONS` 擋待決定數，但「同一台一直重送」
   * 會走 superseded 那條路繞過 pending 的計數——所以入口自己也要有速率。
   *
   * 分工：
   * - `applyPerIp`：一台狂送。擋的是「一個人把 50 筆待決定佔滿」這種不公平，
   *   不是容量（列數上限在 kernel 的保留策略）。
   * - `applyGlobal`：換 IP 灌水。IP 來自標頭、可以偽造，所以**真正靠得住的是這道**。
   *
   * 兩個都是**每個 app 一份**（不是模組級）：重啟即清零，測試之間也互不干擾。
   */
  const applyPerIpLimit = envNumber("AICUBES_DOWNLINE_APPLY_PER_IP", 6);
  const applyGlobalLimit = envNumber("AICUBES_DOWNLINE_APPLY_PER_HOUR", 120);
  const applyPerIp = new SlidingWindow({ limit: applyPerIpLimit, windowMs: 10 * 60_000 });
  const applyGlobal = new SlidingWindow({ limit: applyGlobalLimit, windowMs: 60 * 60_000 });

  /**
   * 免認證的自我介紹：讓下線分得清「網址填錯」與「對面沒開門」。
   *
   * 這條**必須免認證**：還沒拿到憑據的人就是要先看這個才知道要去申請。
   * 內容只有「這是什麼、開不開放、端點在哪」——沒有任何貨，也沒有名冊。
   */
/**
 * 這台現在真的拿得出哪幾顆核心插槽（給下線的 `upline.provides`）。
 *
 * 兩個條件都要成立才廣告：
 *
 * 1. **本機真的綁了**（`detail.installation`）—— 沒綁就沒有東西可以給。
 * 2. **管理員沒有說不給**（`upline.access.<slot>` ≠ `off`）—— 那是「我有，但我不借」，
 *    對外就當作沒有。這一句同時是代執行的開關（`ai`／`agent` 都給才會廣告
 *    `upline.execution`）：廣告了卻借不到，下線會等到一個「眼睛綠、送出去就失敗」。
 *
 * 上線繼承不疊加：下線拿到的是「可安裝」，不是「可再授權」。
 */
async function providedSlots(deps: Deps): Promise<string[]> {
  const access = await loadUplineAccess(deps.store);
  const out: string[] = [];
  for (const slot of UPLINE_SLOTS) {
    if (access[slot] === "off") continue;
    const detail = await resolveSlotDetail(deps.store, slot);
    if (detail.installation) out.push(slot);
  }
  return out;
}

  router.get("/.well-known/aicubes", async (c) => {
    const downstream = await loadDownstreamState(deps);
    const outbound = await getBinding(deps.store, MARKETPLACE_SLOT);
    // 簽章公鑰：申請的對方要拿它驗「同意／拒絕」那張 JWT。公開資料，不是秘密
    // （私鑰在系統庫、加密存放）。輪替金鑰之後舊公鑰就不在清單上 —— 對方會改用
    // 「自己來查狀態」那條路，或重新申請一次把新公鑰釘住。
    const jwtKey = await getActiveJwtKey(deps.store);
    // 申請端點只在「有門又有貨」時才廣告 —— 對外說的必須等於真的做得到的。
    const applyOpen = await applicationsOpen(deps);
    // 這台「本機有」哪幾顆可繼承的插槽（`provides` 也是代執行的開關）。
    const provides = await providedSlots(deps);
    return c.json(
      {
        service: "ai-cubes",
        api: "1.2",
        // 四種組合的兩個開關，各自獨立（規格 §4：「有門沒貨」「有貨沒門」都合法）。
        downstream: {
          open: downstreamReady(downstream),
          cube: downstream.cubeId,
          // 申請制（規格 §4）：對方不必先拿到憑據就能敲這兩條。
          // `applyOpen`＝這台真的收申請（門＋貨都在）；`apply` 不出現就是不受理。
          applyOpen,
          ...(applyOpen ? { apply: DOWNLINE_APPLY_ENDPOINT } : {}),
          status: DOWNLINE_STATUS_ENDPOINT,
          // 審查方式：`auto` 的對方不必等輪詢，受理那一次回應就是結論（規格 §4）。
          review: await currentDownlineReview(deps),
        },
        ...(jwtKey
          ? { signingKey: { alg: jwtKey.alg, kid: jwtKey.kid, pem: jwtKey.public_pem } }
          : {}),
        // 這台能提供哪幾顆核心插槽給下線（`ai`／`agent`／`systemone`）。
        // 下線靠它把「本機沒綁」的插槽解析成 `source: "upline"`（單節點規格 §3.3）。
        upline: {
          provides,
          // 代執行：只有真的跑得動（ai ＋ agent 都在本機）才廣告 —— 廣告了卻跑不動，
          // 下線會等到一個「眼睛綠但一送出就 500」的狀態。
          ...(provides.includes("ai") && provides.includes("agent")
            ? { execution: { run: UPLINE_RUN_ENDPOINT, scope: DOWNSTREAM_RUN_SCOPE } }
            : {}),
        },
        marketplace: {
          open: Boolean(outbound?.installation_id),
          endpoint: MARKETPLACE_ENDPOINT,
          auth: "bearer",
          // 三階段（api 1.2）：清單只給 id 與版本，明細才給完整資訊，檔案另外抓。
          // 舊的 `indexUrl` **棄用中**（那條回應帶 `Deprecation: true`）：它與
          // 「list ＋ detail」是同一份資料的兩種取法。留著是給還沒升級的下線與
          // 外面自己寫的抓取程式；新程式請用上面的 `listUrl`／`detailUrl`。
          listUrl: `${MARKETPLACE_ENDPOINT}/list.json`,
          detailUrl: `${MARKETPLACE_ENDPOINT}/detail/{id}.json`,
          fileUrl: `${MARKETPLACE_ENDPOINT}/files/{id}@{version}.zip`,
          indexUrl: `${MARKETPLACE_ENDPOINT}/index.json`,
          // 清單與明細都帶強 ETag：送 `If-None-Match`，沒變就回 304。
          conditional: "etag",
        },
      },
      200,
      { "cache-control": "no-store" },
    );
  });

  /**
   * 申請：對方按了「申請」就打到這裡。**免認證** —— 它還沒有任何憑據。
   *
   * 收到的東西只有三樣：它自己產生的申請編號、它自己的名字／網址、以及**它的
   * RSA 公鑰**。平台不發任何憑據（同意的那一刻才產生），所以「送申請」本身
   * 換不到任何東西 —— 換到的只是一筆「未決定」。
   *
   * 門沒綁就不收：沒有門就是明確「這台不收下線」，讓對方在這裡看到
   * `downstream.closed` 比讓它等一個永遠不會被同意的申請好。
   */
  router.post(DOWNLINE_APPLY_ENDPOINT, async (c) => {
    const downstream = await loadDownstreamState(deps);
    if (!downstreamReady(downstream)) {
      // 沒有門＝這條路根本不存在（外面看起來就是 404）。
      throw Errors.notFound(
        "這台沒有開放收下線（`downstream` 插槽沒綁定），所以沒有申請端點",
      );
    }
    const market = await getBinding(deps.store, MARKETPLACE_SLOT);
    if (!market?.installation_id) {
      // 沒有貨＝收了也不知道要給什麼；一樣當成沒有這條路。
      throw Errors.notFound(
        "這台沒有綁定市集插槽（沒有貨可以分享），所以不受理申請",
      );
    }
    let body: Record<string, unknown>;
    try {
      const parsed: unknown = await c.req.json();
      body = parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
    } catch {
      throw Errors.badRequest("申請要送 JSON（content-type: application/json）");
    }
    // 限流放在「有沒有這條路」的判斷之後：沒開門的機器本來就 404，不必也不能
    // 讓外面從「429 還是 404」看出它有沒有在收下線。放在解析之後：解析失敗是
    // 對方程式的錯，重送一百次還是錯，先回 400 比較好修。
    const ip = clientIp(c);
    const ipDecision = applyPerIp.check(ip);
    if (!ipDecision.ok) {
      throw Errors.quota(
        `申請太頻繁（同一來源 10 分鐘內最多 ${applyPerIpLimit} 次）：請 ${Math.ceil(ipDecision.retryAfterMs / 1000)} 秒後再試`,
      );
    }
    const globalDecision = applyGlobal.check("all");
    if (!globalDecision.ok) {
      // 這一台今天收到太多申請了。回「稍後再試」而不是「拒絕」：對下線來說
      // 這不是它的問題，過一小時再按就會過。
      throw Errors.quota(
        `這台目前收到的申請過多（每小時上限 ${applyGlobalLimit} 筆）：請稍後再試`,
      );
    }
    // 名冊滿了就**不要**先寫申請列：429 之後對方一定會重送，多留一列只是垃圾。
    // （只有 `auto` 會遇到：手動審查的名冊是擁有者自己一台一台按出來的。）
    const review = await currentDownlineReview(deps);
    if (review === "auto") {
      const active = countActiveDownlines(await listDownlines(deps.store));
      if (active >= MAX_AUTO_DOWNLINES) {
        // 這是防呆值，不是容量限制（驗憑據是單列查、拿貨不讀名冊）：到這裡代表
        // 這台已經發了 5000 支有效的下線憑據，該有人看一眼名冊了。
        throw Errors.quota(
          `自動核准的名冊已滿（${MAX_AUTO_DOWNLINES} 台）：請在「下線」頁撤銷不再使用的憑據，或把審查方式切回人工`,
        );
      }
    }
    const application = await applyDownline(deps.store, {
      id: String(body.id ?? ""),
      label: String(body.label ?? ""),
      note: String(body.note ?? ""),
      source: String(body.source ?? ""),
      publicKey: String(body.publicKey ?? ""),
    });
    const settings = currentPlatformSettings();
    // 自動審查（規格 §4〈審查方式〉）：受理後**當場**同意，同一次回應就給密文，
    // 不新增端點、也不讓對方多等一輪輪詢。名冊上限已經在上面擋掉了。
    if (review === "auto") {
      let sealed = "";
      const decided = await decideDownlineApplication(deps.store, application.id, "approved", "auto", {
        pepper: deps.config.apiKeyPepper,
        // 封存用的公鑰是申請時收到的那一把；這裡解不開、也不需要解開。
        seal: (plain) => {
          sealed = sealToPublicKey(String(body.publicKey ?? ""), plain);
          return sealed;
        },
      });
      if (decided) {
        await writeAudit(deps.store, {
          actorType: "system",
          action: "downstream.auto_approve",
          resource: application.id,
          result: "ok",
          detail: {
            status: "approved",
            path: c.req.path,
            ip: c.req.header("x-forwarded-for") ?? c.req.header("x-real-ip") ?? undefined,
          },
        });
        return c.json(
          {
            applicationId: application.id,
            status: "approved",
            sealed,
            upline: { name: settings.siteName, url: deps.config.publicUrl },
            statusUrl: DOWNLINE_STATUS_ENDPOINT,
          },
          200,
          { "cache-control": "no-store" },
        );
      }
    }
    // 誰來申請：對方還沒有身分，所以記申請編號與它自報的網址（`source`）。
    await writeAudit(deps.store, {
      actorType: "guest",
      actorId: null,
      action: "downstream.apply",
      resource: application.id,
      result: "ok",
      detail: {
        status: application.status,
        path: c.req.path,
        ip: c.req.header("x-forwarded-for") ?? c.req.header("x-real-ip") ?? undefined,
      },
    });
    return c.json(
      {
        applicationId: application.id,
        status: application.status,
        upline: { name: settings.siteName, url: deps.config.publicUrl },
        statusUrl: DOWNLINE_STATUS_ENDPOINT,
      },
      202,
      { "cache-control": "no-store" },
    );
  });

  /**
   * 查申請狀態：**用對方自己產生的申請編號**，不必再帶一支「查詢用憑據」。
   *
   * 申請編號是 128 bit 隨機（capability URL）。同意的時候會回一段用**對方公鑰**
   * 加密的憑據（`sealed`）：猜得到編號的人也只拿到解不開的密文。
   */
  router.get(DOWNLINE_STATUS_ENDPOINT, async (c) => {
    const id = String(c.req.query("id") ?? "").trim();
    if (!id) throw Errors.badRequest("要帶申請編號：/api/downline/status?id=…");
    const row = await getDownlineApplication(deps.store, id);
    if (!row) {
      // 不區分「不存在」與「不是你的」：兩者對方都只能重新申請一次。
      throw Errors.notFound("沒有這筆申請（編號不對，或這一台不是當初受理的那一台）");
    }
    const state = await applicationState(deps.store, row);
    const settings = currentPlatformSettings();
    return c.json(
      {
        applicationId: row.id,
        label: row.label,
        status: state,
        decidedAt: row.decided_at,
        // 只有同意之後才有密文，而且只有申請人能解開（那是它的公鑰）。
        ...(row.sealed_secret ? { sealed: row.sealed_secret } : {}),
        upline: { name: settings.siteName, url: deps.config.publicUrl },
      },
      200,
      { "cache-control": "no-store" },
    );
  });

  /**
   * 出貨前的共同前置：驗憑據 → 有沒有取貨權 → 有沒有貨 → 用完一定放掉。
   *
   * 四條取貨路由（清單／明細／檔案／圖示）只差在「拿到市集之後做什麼」，前面幾步
   * 一步都不能省，所以只寫一次。`close()` 在 `finally`：插槽 Cube 每次都是新實例。
   */
  async function withOutbound<T>(
    c: Context<AppEnv>,
    run: (loaded: LoadedMarketplace, opened: OpenedDownstream) => Promise<T>,
  ): Promise<T> {
    const opened = await openDownstream(deps, c.req.header("authorization"));
    let loaded: LoadedMarketplace | null = null;
    try {
      if (!opened.grant.scopes.includes(DOWNSTREAM_MARKET_READ_SCOPE)) {
        throw Errors.forbidden(
          `這台下線（${opened.peer.label}）的憑據沒有取貨權（${DOWNSTREAM_MARKET_READ_SCOPE}）`,
        );
      }
      loaded = await loadOutboundMarketplace(deps);
      if (!loaded) {
        throw Errors.downstreamNoMarketplace(
          "這台有開放收下線，但 `marketplace` 插槽還沒綁定：沒有貨可以分享（管理員可在「市集插槽」綁一顆）",
        );
      }
      return await run(loaded, opened);
    } finally {
      await loaded?.close?.();
      await opened.close();
    }
  }

  /**
   * 某個 id 的完整條目，沒有回 `null`。
   *
   * 有 `describeCube()` 就只問那一筆。**不在清單上就是沒有**（含「含授權、不出貨」
   * 的貨：那顆 Cube 根本不列它，這裡就找不到）—— 出貨的門只有一道，不必在平台
   * 再過濾一次。
   */
  async function entryOrNull(
    loaded: LoadedMarketplace,
    id: string,
  ): Promise<MarketplaceCubeEntry | null> {
    if (typeof loaded.cube.describeCube === "function") {
      return loaded.cube.describeCube(id);
    }
    const entries = await loaded.cube.listCubes();
    return entries.find((candidate) => candidate.id === id) ?? null;
  }

  /**
   * 第一階段：**清單**。一份 JSON、全部商品、只有 `id` 與 `version`。
   *
   * 下線拿它跟自己的貨比一下就知道「有沒有新商品／有沒有更新的商品」，不必把整份
   * 目錄（名稱、說明、歷史版本、checksum）搬過去。**不分頁**：這份檔案本來就小，
   * 分頁只會讓「有沒有更新」變成 N 次往返。
   */
  router.get(`${MARKETPLACE_ENDPOINT}/list.json`, async (c) =>
    withOutbound(c, async (loaded) => {
      // 那顆 Cube 有「庫存」這個便宜的方法就用它：對走 HTTP 的來源，`listCubes()`
      // 是「清單 ＋ 每一筆的明細」——一份清單不該為此多發 N 個請求。
      const items =
        typeof loaded.cube.listInventory === "function"
          ? await loaded.cube.listInventory()
          : (await loaded.cube.listCubes()).map(wireInventory);
      // 帶 ETag：同一份清單重抓就是一個 304（沒有 body）。這是「一直回來問
      // 有沒有新貨」真正便宜下來的關鍵，不是把 TTL 拉長（拉長只會更不新鮮）。
      return respondJson(c, items);
    }),
  );

  /**
   * 第二階段：**明細**。一筆一個請求，只給真的要逛、要裝的那一筆。
   *
   * 內容與 `index.json` 裡的某一筆完全相同（`wireEntry()`）—— 所以對下線來說
   * 「`index.json`」與「`detail/<id>.json`」是同一份資料的兩種取法。
   */
  router.get(`${MARKETPLACE_ENDPOINT}/detail/:file`, async (c) => {
    const match = DETAIL_PATTERN.exec(c.req.param("file"));
    if (!match) return c.notFound();
    const id = match[1];
    return withOutbound(c, async (loaded) => {
      const entry = await entryOrNull(loaded, id);
      if (!entry) throw Errors.notFound(`這台上線沒有提供 ${id}`);
      const withIcons = typeof loaded.cube.fetchIcon === "function";
      return respondJson(c, wireEntry(entry, withIcons));
    });
  });

  /**
   * 舊版的整份目錄（`index.json`）——**已標記棄用**（`Deprecation: true`，RFC 9745）。
   *
   * **還沒拆**：`official.upline.http` 1.4 之前的下線（以及外面自己寫的抓取
   * 程式）讀的是這一份，拆掉等於讓沒升級的節點拿不到貨。它與「`list.json` ＋
   * `detail`」給的是同一份資料，只是擠在一起。
   *
   * 拆的條件是「所有下線都 ≥ 1.4」——**這件事這台量不到**（下線不會回報自己的
   * 版本）。所以先做能做的：回應帶棄用標頭，新程式走前三階段。真的拆的那一天，
   * 要接受「還沒升級的下線會拿到 404」（那顆 Cube 會退成空清單，不是崩潰）。
   */
  router.get(`${MARKETPLACE_ENDPOINT}/index.json`, async (c) =>
    withOutbound(c, async (loaded) => {
      const entries = await loaded.cube.listCubes();
      const withIcons = typeof loaded.cube.fetchIcon === "function";
      return respondJson(c, entries.map((entry) => wireEntry(entry, withIcons)), {
        deprecation: "true",
      });
    }),
  );

  /**
   * 第三階段：**一個版本一份檔案**。
   *
   * 非目前版本一定要那顆 Cube 實作 `fetchCubeVersion`；沒實作就是「這個來源不保留
   * 舊版」—— 不可以偷偷給目前版本（那會讓下線以為裝到的是舊版）。
   */
  router.get(`${MARKETPLACE_ENDPOINT}/files/:file`, async (c) => {
    const match = FILE_PATTERN.exec(c.req.param("file"));
    if (!match) return c.notFound();
    const [, id, version] = match;

    return withOutbound(c, async (loaded, opened) => {
      const entry = await entryOrNull(loaded, id);
      if (!entry) throw Errors.notFound(`這台上線沒有提供 ${id}`);
      if (!entryVersions(entry).some((item) => item.version === version)) {
        throw Errors.marketplaceVersionUnavailable(id, version);
      }

      const bytes = await (async (): Promise<Uint8Array> => {
        if (version === entry.version) {
          return new Uint8Array(await loaded.cube.fetchCube(id));
        }
        // 沒有 `fetchCubeVersion` 就是「這個來源不保留舊版」，不可以偷偷給目前版本。
        if (typeof loaded.cube.fetchCubeVersion !== "function") {
          throw Errors.marketplaceVersionUnavailable(id, version);
        }
        return new Uint8Array(await loaded.cube.fetchCubeVersion(id, version));
      })();

      // 誰拿了什麼：這是上線唯一看得到「下線有在用」的地方（規格 §5.4 幽靈下線）。
      await writeAudit(deps.store, {
        actorType: "api_key",
        actorId: opened.peer.id,
        action: "downstream.download",
        resource: `${id}@${version}`,
        result: "ok",
        detail: {
          source: "downstream",
          sizeBytes: bytes.byteLength,
          scopes: opened.grant.scopes.join(","),
          path: c.req.path,
          ip: c.req.header("x-forwarded-for") ?? c.req.header("x-real-ip") ?? undefined,
        },
      });

      return c.body(Buffer.from(bytes), 200, {
        "content-type": "application/zip",
        "content-length": String(bytes.byteLength),
        "cache-control": "no-store",
      });
    });
  });

  /** 條目自己的圖示。沒有（或那顆 Cube 不提供）就是 404：下線會退回類型圖。 */
  router.get(`${MARKETPLACE_ENDPOINT}/icons/:file`, async (c) => {
    const match = ICON_PATTERN.exec(c.req.param("file"));
    if (!match) return c.notFound();
    const id = match[1];

    return withOutbound(c, async (loaded) => {
      if (typeof loaded.cube.fetchIcon !== "function") return c.notFound();
      const entry = await entryOrNull(loaded, id);
      if (!entry) return c.notFound();
      const icon = await loaded.cube.fetchIcon(id);
      if (!icon) return c.notFound();
      return c.body(Buffer.from(icon), 200, {
        "content-type": "image/png",
        "cache-control": "no-store",
      });
    });
  });


  return router;
}

/** 給畫面用：這台下線的端點位址（`publicUrl` ＋ 根路徑）。 */
export function downstreamEndpointUrl(publicUrl: string): string {
  return `${publicUrl.replace(/\/+$/, "")}${MARKETPLACE_ENDPOINT}`;
}

/** 給測試／除錯用：目前門的狀態快照。 */
export function downstreamSnapshot(): { open: boolean; cubeId: string | null } {
  const state = currentDownstream();
  return { open: downstreamReady(state), cubeId: state.cubeId };
}
