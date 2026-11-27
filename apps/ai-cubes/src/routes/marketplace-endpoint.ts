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
 * ## 檔案名稱由平台決定，不是 Cube
 *
 * `MarketplaceCubeEntry` 沒有「檔名」這個欄位（契約只管 id／版本），而 HTTP 需要
 * 一個路徑。所以**端點自己**規定 `<id>@<version>.zip` 並寫進 `index.json` 的
 * `file`／`versions[].file`；Cube 只負責給位元組。這也是為什麼「換一顆 Cube 不用
 * 管檔名」——檔名是這條路由的實作細節。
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
  writeAudit,
} from "@aicubes/kernel";
import {
  DOWNSTREAM_MARKET_READ_SCOPE,
  Errors,
} from "@aicubes/shared";
import type { MarketplaceCubeEntry } from "@aicubes/shared";
import type { Deps } from "../config";
import type { AppEnv } from "../middleware/session";
import { entryVersions, loadOutboundMarketplace, MARKETPLACE_SLOT } from "../services/marketplace";
import {
  currentDownlineReview,
  currentDownstream,
  downstreamReady,
  loadDownstreamState,
} from "../services/downstream";
import { currentPlatformSettings } from "../services/platform-settings";
import { SlidingWindow } from "../services/rate-limit";
import { openDownstream } from "../services/downstream";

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

function fileName(id: string, version: string): string {
  return `files/${id}@${version}.zip`;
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
 * 這台有沒有在收申請：**門（`downstream`）＋ 貨（`marketplace`）都綁了**才算。
 *
 * 為什麼要貨：收了申請、同意了、對方卻什麼都拿不到（`downstream.no_marketplace`），
 * 那不是「下線」而是「掛了一個名字」。所以要貨；而沒有門就更明確——沒人進得來。
 */
async function applicationsOpen(deps: Deps): Promise<boolean> {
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
 * 只列**本機解析得到**的那三顆：上線繼承不疊加（B 拿到的是「可安裝」，不是
 * 「可再授權」）。沒綁的那顆就不廣告 —— 對外說的必須等於真的給得出來的。
 */
async function providedSlots(deps: Deps): Promise<string[]> {
  const out: string[] = [];
  for (const slot of UPLINE_SLOTS) {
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
    return c.json(
      {
        service: "ai-cubes",
        api: "1.1",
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
        upline: { provides: await providedSlots(deps) },
        marketplace: {
          open: Boolean(outbound?.installation_id),
          endpoint: MARKETPLACE_ENDPOINT,
          auth: "bearer",
          indexUrl: `${MARKETPLACE_ENDPOINT}/index.json`,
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

  /** 清單。這一步只驗門與憑據，不讀任何內容。 */
  router.get(`${MARKETPLACE_ENDPOINT}/index.json`, async (c) => {
    const opened = await openDownstream(deps, c.req.header("authorization"));
    let loaded: Awaited<ReturnType<typeof loadOutboundMarketplace>> = null;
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
      const entries = await loaded.cube.listCubes();
      const withIcons = typeof loaded.cube.fetchIcon === "function";
      return c.json(entries.map((entry) => wireEntry(entry, withIcons)), 200, {
        "cache-control": "no-store",
      });
    } finally {
      await loaded?.close?.();
      await opened.close();
    }
  });

  /**
   * 一個版本抓一份檔案。
   *
   * 非目前版本一定要那顆 Cube 實作 `fetchCubeVersion`；沒實作就是「這個來源不保留
   * 舊版」—— 不可以偷偷給目前版本（那會讓下線以為裝到的是舊版）。
   */
  router.get(`${MARKETPLACE_ENDPOINT}/files/:file`, async (c) => {
    const match = FILE_PATTERN.exec(c.req.param("file"));
    if (!match) return c.notFound();
    const [, id, version] = match;

    const opened = await openDownstream(deps, c.req.header("authorization"));
    let loaded: Awaited<ReturnType<typeof loadOutboundMarketplace>> = null;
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
      const entries = await loaded.cube.listCubes();
      const entry = entries.find((candidate) => candidate.id === id);
      // 不在清單上就是沒有（含「含授權、不出貨」的貨：那顆 Cube 根本不列它，
      // 這裡就找不到 —— 出貨的門只有一道，不必在平台再過濾一次）。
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
    } finally {
      await loaded?.close?.();
      await opened.close();
    }
  });

  /** 條目自己的圖示。沒有（或那顆 Cube 不提供）就是 404：下線會退回類型圖。 */
  router.get(`${MARKETPLACE_ENDPOINT}/icons/:file`, async (c) => {
    const match = ICON_PATTERN.exec(c.req.param("file"));
    if (!match) return c.notFound();
    const id = match[1];

    const opened = await openDownstream(deps, c.req.header("authorization"));
    let loaded: Awaited<ReturnType<typeof loadOutboundMarketplace>> = null;
    try {
      if (!opened.grant.scopes.includes(DOWNSTREAM_MARKET_READ_SCOPE)) {
        throw Errors.forbidden(
          `這台下線（${opened.peer.label}）的憑據沒有取貨權（${DOWNSTREAM_MARKET_READ_SCOPE}）`,
        );
      }
      loaded = await loadOutboundMarketplace(deps);
      if (!loaded || typeof loaded.cube.fetchIcon !== "function") return c.notFound();
      const entries = await loaded.cube.listCubes();
      if (!entries.some((candidate) => candidate.id === id)) return c.notFound();
      const icon = await loaded.cube.fetchIcon(id);
      if (!icon) return c.notFound();
      return c.body(Buffer.from(icon), 200, {
        "content-type": "image/png",
        "cache-control": "no-store",
      });
    } finally {
      await loaded?.close?.();
      await opened.close();
    }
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
