/**
 * HTTP 上線（`marketplace.registry` v1.0 ＋ `marketplace.application` v1.0）——
 * 平台靠這顆從「另一台」拿貨，也靠它**向那台申請**。
 *
 * 平台不認識 HTTP：`upline` 插槽只要求一顆會「列清單＋給檔案」的 Cube，傳輸方式
 * 全在這裡。所以同一顆插槽可以換成 FTP、大量目錄、雲端硬碟、USB 隨身碟——平台
 * 一行都不用改（使用者 2026-11-28：「上線不一定要走 HTTP，或許也可以有走 FTP 的
 * 上線 cube，或其他……無限擴充，這才是 cube 的威力」）。
 *
 * ## 設定的網址是「根網址」，路徑由這顆 Cube 自己接（v1.1）
 *
 * 使用者只要填 `https://upstream.example.com`。這顆 Cube 會先問那台的自我介紹：
 *
 *   GET <baseUrl>/.well-known/aicubes
 *     → { service, marketplace: { endpoint, indexUrl }, downstream: { apply, status },
 *         signingKey: { alg, kid, pem } }
 *
 * 然後：
 *
 *   GET  <baseUrl>/api/marketplace/list.json       （v1.2：庫存清單）
 *   GET  <baseUrl>/api/marketplace/detail/<id>.json（v1.2：一筆的明細）
 *   GET  <baseUrl>/api/marketplace/files/<file>   條目的套件
 *   GET  <baseUrl>/api/marketplace/icons/<id>.png 條目的圖示
 *   GET  <baseUrl>/api/marketplace/index.json     （v1.1 以前的整份目錄）
 *   POST <baseUrl>/api/downline/apply             申請（帶自己的 RSA 公鑰）
 *   GET  <baseUrl>/api/downline/status?id=…       查申請狀態
 *
 * 自我介紹問不到（404／不是 JSON／沒有那些欄位）時**退回 v1.0 的行為**：
 * 把 `baseUrl` 當成「放 index.json 的那個目錄」。所以一台純靜態目錄（nginx、
 * GitHub Pages、USB）照樣可以當上線 —— 只是不能申請，憑據要請對方管理員直接發。
 *
 * ## 為什麼拆三階段（v1.2）
 *
 * 三件事的頻率差很多：
 *
 * | 階段 | 路徑 | 回什麼 | 什麼時候用 |
 * | --- | --- | --- | --- |
 * | 清單 | `list.json` | 全商品，**只有 id 與版本** | 「有沒有新商品／有沒有更新的商品」 |
 * | 明細 | `detail/<id>.json` | 那一筆的完整資訊 | 真的要逛／要裝某一筆 |
 * | 檔案 | `files/…zip` | 那個版本的 zip | 按下安裝 |
 *
 * 一個幾千筆的市集，清單還是幾十 KB，而**不必**把說明、歷史版本、checksum 全部
 * 搬過來。所以這顆 Cube 對外提供三個層級：
 *
 * - `listInventory()` → 只有 `[{ id, version }]`（最便宜，平台靠它比差集）
 * - `describeCube(id)` → 一筆的完整條目（`listCubes()` 的單筆版）
 * - `listCubes()` → 完整目錄（清單 ＋ 每一筆的明細；平台若是「只缺一筆」就會走
 *   `describeCube()`，不會走這裡）
 *
 * 舊上線沒有 `list.json`／`detail` 這兩條路：那時 `listCubes()` 就是讀
 * `index.json`（本來就是完整清單），`listInventory()` 由它推導。
 *
 * ## 它跟誰說話（上線那一端只要會做的事）
 *
 * 一個靜態目錄就夠了，不需要任何伺服器程式（v1.1 格式，仍然支援）：
 *
 *   GET <baseUrl>/index.json
 *     → 市集清單，陣列。欄位與「我的貨架」的 index.json 完全相同（同一套契約）：
 *       [{ id, name, nameEn?, version, type, kind?, description?, icon?,
 *          entitlement?, file, versions?: [{ version, file, sizeBytes?, checksum? }] }]
 *       `file` 是相對路徑（可以指向子目錄，例如 archive/official.x@0.9.0.zip）；
 *       `version`／`file` 指目前版本，`versions` 是含目前的歷史版本（新→舊）。
 *
 * 認證是可選的：`UPLINE_TOKEN` 有值（且 `sendToken` 沒關）就帶
 * `Authorization: Bearer <token>`。上線是被信任的另一台機器人，這顆 Cube
 * **不做**任何簽章驗證 —— 驗證是上線那一端的事；平台這邊照樣走 `installCubeFromZip`
 * 的 manifest 驗證與資源 schema。
 *
 * ## 同一份清單不重傳（ETag／`If-None-Match`）
 *
 * 上線的 `list.json` 帶 ETag（內容雜湊）。這顆 Cube 把「上次那份清單＋它的 ETag」
 * 記在 `data/cache/upline-http/`，下一次比對：
 *
 * ```
 * GET <baseUrl>/api/marketplace/list.json
 *   If-None-Match: "a1b2…"
 *   → 304 Not Modified（沒有 body）→ 用記住的那份
 * ```
 *
 * 這樣「有沒有新貨」可以常常問：沒變就是一個來回、一個位元組的內容都不傳；
 * 變了就是一次正常的 200，順手把新的 ETag 記下來。**記在檔案而不是記憶體**：
 * 平台每天重開、每次開頁面都問一次，只記在記憶體裡等於每次重開都要重傳一份。
 * 暫存壞掉或目錄不能寫都只是「這次沒有 304」，不影響正確性（伺服器會回 200）。
 *
 * 舊上線沒有 ETag 也照樣能用：沒有 `etag` 標頭就不送 `If-None-Match`。
 *
 * ## 為什麼要擋路徑
 *
 * `index.json`／`list.json`／`detail` 都是**上線給的資料**，不是本地設定：
 * `file: "../../etc/passwd"` 或 `http://evil/x.zip` 都是它隨口可以寫的。這顆 Cube
 * 只認 `<baseUrl>` 底下的相對路徑，其餘一律丟錯（連同 `..`、絕對路徑、帶 scheme
 * 的字串）。
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { CubeContext, CubeModule } from "@aicubes/cube-sdk";

// ── 契約形狀 ──────────────────────────────────────────────────────────────

/** 庫存的一筆（v1.2 的 `list.json`）：**只有** id 與版本。 */
export interface InventoryItem {
  id: string;
  version: string;
}

/**
 * 市集條目：`index.json`、`detail/<id>.json` 與 `listCubes()` 回的是同一種形狀。
 *
 * 欄位一律當成上線給的資料（`unknown`）：這顆 Cube 只挑得出 `id`／`version`／
 * `file`／`icon`／`versions`，其餘**原樣**傳給平台 —— manifest 驗證與資源 schema
 * 是平台那一側的事，這裡不重複解讀，也不偷偷補值。
 */
export type MarketEntry = Record<string, unknown>;

/**
 * 舊格式 `index.json` 的條目：至少要有 id。
 *
 * 沒有 id 的條目在讀取時就被略過（與 v1.0 的行為相同），所以進得了這裡的都保證
 * 有 `id` 這個字串。
 */
type LegacyEntry = MarketEntry & { id: string };

/** `data/cache/upline-http/<root 雜湊>.json` 的內容。 */
interface ListingCache {
  etag: string;
  items: InventoryItem[];
}

/** `/.well-known/aicubes` 的 `signingKey`：平台要**釘住**的簽章公鑰（公開資料）。 */
export interface UplineSigningKey {
  pem: string;
  [key: string]: unknown;
}

/** `/.well-known/aicubes` 廣告的代執行端點（`upline.execution` v1.0）。 */
export interface UplineExecution {
  run: string;
  scope: unknown;
}

/**
 * 自我介紹解析後、這顆 Cube 自己會用到的部分；問不到就是 `null`。
 *
 * `upline` 原樣保留（平台可能還有別的用法），這裡只挑出 `execution.run`／`scope`。
 */
interface Discovery {
  marketBase: string;
  applyUrl: string | null;
  statusUrl: string | null;
  signingKey: UplineSigningKey | null;
  upline: unknown;
  execution: UplineExecution | null;
}

/** `apply()` 的輸入：平台填好的申請表（私鑰**不在**裡面）。 */
export interface ApplyInput {
  id?: unknown;
  label?: unknown;
  note?: unknown;
  source?: unknown;
  publicKey?: unknown;
}

/** 申請端點回的 JSON；只信這幾個欄位，其餘不看。 */
interface ApplyResponse {
  applicationId?: unknown;
  status?: unknown;
  upline?: unknown;
  statusUrl?: unknown;
}

/** `apply()` 的回傳：平台拿它顯示進度，並把 `signingKey` 釘住。 */
export interface ApplicationResult {
  applicationId: string;
  status: string;
  upline: unknown;
  statusUrl: unknown;
  signingKey: UplineSigningKey | null;
}

/** `checkApplication()` 的輸入。 */
export interface CheckApplicationInput {
  id?: unknown;
}

/** 查詢端點回的 JSON；只信這幾個欄位，其餘不看。 */
interface CheckApplicationResponse {
  status?: unknown;
  sealed?: unknown;
  decidedAt?: unknown;
}

/** `checkApplication()` 的回傳；`sealed` 只有同意之後才有。 */
export interface ApplicationStatus {
  status: string;
  sealed?: string;
  decidedAt?: number;
}

/** `describe()` 的回傳：這台上線開放了什麼（「申請」面板不必先按申請）。 */
export interface UplineDescription {
  root: string;
  marketBase: string;
  apply: boolean;
  status: boolean;
  upline: unknown;
  signingKey: UplineSigningKey | null;
  execution: UplineExecution | null;
}

/** `relayRun()` 的選項（只有明確 `stream: false` 才套用逾時）。 */
export interface RelayOptions {
  stream?: boolean;
}

/**
 * 這顆 Cube 回傳的物件。
 *
 * 三塊契約：`marketplace.registry`（`listInventory`／`listCubes`／`describeCube`／
 * `fetchCube`／`fetchCubeVersion`／`fetchIcon`）、`marketplace.application`
 * （`describe`／`apply`／`checkApplication`）、`upline.execution`（`relayRun`）。
 */
export interface HttpUplineInstance {
  listInventory(): Promise<InventoryItem[]>;
  listCubes(): Promise<MarketEntry[]>;
  describeCube(id: unknown): Promise<MarketEntry | null>;
  fetchCube(id: unknown): Promise<Uint8Array>;
  fetchCubeVersion(id: unknown, version: unknown): Promise<Uint8Array>;
  fetchIcon(id: unknown): Promise<Uint8Array | null>;
  relayRun(request: unknown, options?: RelayOptions): Promise<Response>;
  describe(): Promise<UplineDescription>;
  apply(input?: ApplyInput): Promise<ApplicationResult>;
  checkApplication(input?: CheckApplicationInput): Promise<ApplicationStatus>;
}

// ── 內部小工具 ────────────────────────────────────────────────────────────

/**
 * 這個值是不是「可以讀欄位的物件」。
 *
 * 與原本的 `value && typeof value === "object"` 同義（`null` 不算）。JSON 裡的
 * 陣列也會通過這一關，但它不會有 `id`，跟原本一樣會在下一行被濾掉。
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** 讀一個「可能不是物件」的值的欄位；不是物件就是 `undefined`（與 `doc.x?.y` 同義）。 */
function field(value: unknown, key: string): unknown {
  return isRecord(value) ? value[key] : undefined;
}

/**
 * 例外的訊息。
 *
 * 與原本的 `${error.message}` 同義：不是 `Error` 的 `throw` 值（`throw "x"`）沒有
 * `.message`，兩邊都會得到 `"undefined"`。
 */
function errorText(error: unknown): string {
  return String((error as Error).message);
}

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** 與平台一致：128×128 的 PNG 約 10–20KB，64KB 已經很寬。 */
const MAX_ICON_BYTES = 64 * 1024;

/** 一次抓幾個明細。與 manifest 宣告的 `maxConcurrency` 一致。 */
const MAX_DETAIL_CONCURRENCY = 4;

/**
 * 一個有上限的 map：同時最多 `limit` 個在飛。
 *
 * `listCubes()` 在 v1.2 是「一份清單 ＋ 每一筆一個明細請求」，一次全部併發會把
 * 上線與自己都打爆（一個幾百筆的市集就是幾百條連線）。
 */
async function mapWithLimit<T, R>(
  items: T[],
  limit: number,
  run: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let cursor = 0;
  const worker = async () => {
    for (;;) {
      const index = cursor++;
      if (index >= items.length) return;
      out[index] = await run(items[index], index);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(limit, Math.max(1, items.length)) }, worker),
  );
  return out;
}

export default {
  async create(ctx: CubeContext): Promise<HttpUplineInstance> {
    // v1.0 的使用者填的是「放 index.json 的目錄」，而平台自己的市集端點就在
    // `/api/marketplace`。把尾巴剝掉還原成根網址，兩代設定都接得住。
    const rawBase = String(ctx.config.baseUrl ?? "").trim().replace(/\/+$/, "");
    if (!rawBase) {
      throw new Error("上線位址是空的：請到「上線插槽」的設定填上線的根網址（baseUrl），例如 https://upstream.example.com");
    }
    const root = rawBase.replace(/\/api\/marketplace$/, "");
    const timeoutMs = Math.min(
      60_000,
      Math.max(1_000, Number(ctx.config.timeoutMs) || 15_000),
    );
    // `ctx.fetch` 是宿主給的（worker 執行時會檢查 net:https 白名單）；
    // 在 same-process 載入時沒有它，就用全域 fetch —— 兩條路行為一樣。
    const http = ctx.fetch ?? fetch;
    // 憑據有兩個來源：管理員自己貼（`uplineToken`，這顆 Cube 的 schema 欄位），
    // 或上線同意後由平台寫入。舊安裝留下的是 `UPLINE_TOKEN` 這個鍵，照樣讀。
    const rawToken = ctx.secrets?.uplineToken ?? ctx.secrets?.UPLINE_TOKEN;
    const token = typeof rawToken === "string" ? rawToken : "";
    const sendToken = ctx.config.sendToken !== false && token.length > 0;

    /** 上線給的相對路徑 → 完整位址；不合法就丟錯（不讓它逃出 baseUrl）。 */
    function resolveRelative(base: string, value: unknown, what: string): string {
      const raw = String(value ?? "").trim();
      if (!raw) throw new Error(`上線的 index.json 少了${what}`);
      if (raw.startsWith("/") || raw.includes("://") || raw.split("/").includes("..")) {
        throw new Error(`上線的${what}不是 ${base} 底下的相對路徑：${raw}`);
      }
      return `${base}/${raw}`;
    }

    /** `request()` 的兩個開關。 */
    interface RequestOptions {
      /** 404 當「沒有這條路」，回 `null` 而不是丟錯。 */
      notFoundOk?: boolean;
      /** 304 原樣回傳（條件式抓取用）。 */
      allow304?: boolean;
    }

    /**
     * `request()` 會用到的 `fetch` 選項。
     *
     * 刻意不直接用 `RequestInit`：`headers` 在那裡是 `HeadersInit`（可能是
     * `Headers` 實例），而這裡要把它攤平成物件再塞 `authorization`。
     */
    interface HttpRequestInit {
      method?: string;
      headers?: Record<string, string>;
      body?: string;
      signal?: AbortSignal;
    }

    /**
     * 一次請求。`notFoundOk` 時 404 回 `null`；`allow304` 時 304 原樣回傳（條件式抓取用）。
     *
     * 兩個 overload 只是把「有沒有 `notFoundOk`」對到回傳型別：沒開這個開關時一定
     * 拿得到 `Response`，呼叫端不必為一個不可能發生的 `null` 多寫一次判斷。
     */
    function request(url: string, accept: string, init?: HttpRequestInit): Promise<Response>;
    function request(
      url: string,
      accept: string,
      init: HttpRequestInit | undefined,
      options: RequestOptions & { notFoundOk: true },
    ): Promise<Response | null>;
    async function request(
      url: string,
      accept: string,
      init: HttpRequestInit = {},
      options: RequestOptions = {},
    ): Promise<Response | null> {
      const headers: Record<string, string> = { accept, ...(init.headers ?? {}) };
      if (sendToken) headers.authorization = `Bearer ${token}`;
      let res: Response;
      try {
        res = await http(url, { ...init, headers, signal: AbortSignal.timeout(timeoutMs) });
      } catch (error) {
        throw new Error(`連不上上線 ${root}（${errorText(error)}）`);
      }
      if (options.notFoundOk && res.status === 404) return null;
      if (options.allow304 && res.status === 304) return res;
      if (!res.ok) {
        const hint =
          res.status === 401 || res.status === 403
            ? "（上線拒絕了這台機器人：金鑰不對，或它還沒同意這台下線）"
            : res.status === 404
              ? "（上線沒有這個路徑；baseUrl 要填根網址，或指到放 index.json 的那個目錄）"
              : "";
        throw new Error(`上線回 HTTP ${res.status}${hint}：${url}`);
      }
      return res;
    }

    async function readJson(res: Response, what: string): Promise<unknown> {
      try {
        return JSON.parse(await res.text());
      } catch (error) {
        throw new Error(`上線的${what}不是合法 JSON：${errorText(error)}`);
      }
    }

    /**
     * 自我介紹（`/.well-known/aicubes`）。問不到就回 `null`，退回 v1.0 的行為。
     *
     * 只有一次請求，而且實例內快取：同一次呼叫裡 list → fetch 不會多問一趟。
     * 失敗不黏住（下次重新問）—— 對方重開機後不該永遠是「純靜態目錄」。
     */
    let discoveryPromise: Promise<Discovery | null> | null = null;
    function discover(): Promise<Discovery | null> {
      discoveryPromise ??= (async () => {
        const url = `${root}/.well-known/aicubes`;
        try {
          const res = await http(url, {
            headers: { accept: "application/json" },
            signal: AbortSignal.timeout(timeoutMs),
          });
          if (!res.ok) return null;
          const doc: unknown = await res.json();
          if (!doc || typeof doc !== "object" || field(doc, "service") !== "ai-cubes") return null;
          const marketplace = field(doc, "marketplace");
          const endpoint = field(marketplace, "endpoint");
          const marketEndpoint = typeof endpoint === "string" ? endpoint : "/api/marketplace";
          const downstream = field(doc, "downstream");
          const applyEndpoint = field(downstream, "apply");
          const statusEndpoint = field(downstream, "status");
          const signing = field(doc, "signingKey");
          const upline = field(doc, "upline") ?? null;
          const execution = field(upline, "execution");
          const runEndpoint = field(execution, "run");
          return {
            marketBase: `${root}${marketEndpoint.replace(/\/+$/, "")}`,
            applyUrl: typeof applyEndpoint === "string" ? `${root}${applyEndpoint}` : null,
            statusUrl: typeof statusEndpoint === "string" ? `${root}${statusEndpoint}` : null,
            // 申請的對方要拿它驗上線推過來的結論（JWT）。公開資料。
            signingKey:
              typeof field(signing, "pem") === "string" ? (signing as UplineSigningKey) : null,
            upline,
            // 代執行（`upline.execution`）：上線自己跑得動才會廣告這一塊。
            execution:
              upline && typeof runEndpoint === "string"
                ? { run: runEndpoint, scope: field(execution, "scope") ?? null }
                : null,
          };
        } catch {
          return null;
        }
      })();
      discoveryPromise.catch(() => {
        discoveryPromise = null;
      });
      return discoveryPromise;
    }

    /** 貨在哪：問到自我介紹就照它說的，問不到就把 baseUrl 當目錄。 */
    async function marketBase(): Promise<string> {
      const found = await discover();
      return found ? found.marketBase : rawBase;
    }

    // ── 第一階段：清單（v1.2） ────────────────────────────────────────────

    /**
     * 上一次拿到的清單與它的 ETag（`data/cache/upline-http/<root 雜湊>.json`）。
     *
     * 檔名用**根網址的雜湊**：同一個安裝換了上線（改 `baseUrl`）就是另一個來源，
     * 舊的 ETag 不能拿來比對（比對了也只會拿到 200，但那份暫存的內容是別台的貨）。
     * 暫存只是加速，讀寫失敗一律當成「沒有暫存」。
     */
    const cacheFile = ctx.paths?.dataDir
      ? join(
          ctx.paths.dataDir,
          "cache",
          "upline-http",
          `${createHash("sha256").update(root).digest("hex").slice(0, 16)}.json`,
        )
      : null;

    /** `{ etag, items }`；沒有、壞掉、或目錄不能寫都回 `null`。 */
    function readListingCache(): ListingCache | null {
      if (!cacheFile) return null;
      try {
        const parsed: unknown = JSON.parse(readFileSync(cacheFile, "utf8"));
        if (!isRecord(parsed) || typeof parsed.etag !== "string" || !Array.isArray(parsed.items))
          return null;
        const items = parsed.items.filter(
          (item): item is InventoryItem =>
            isRecord(item) && typeof item.id === "string" && typeof item.version === "string",
        );
        if (items.length !== parsed.items.length) return null;
        return { etag: parsed.etag, items };
      } catch {
        return null;
      }
    }

    function writeListingCache(etag: string, items: InventoryItem[]): void {
      if (!cacheFile) return;
      try {
        mkdirSync(dirname(cacheFile), { recursive: true });
        // 先寫 `.tmp` 再 rename：中途斷電不會留下半份 JSON 被下次讀成「壞檔」。
        writeFileSync(`${cacheFile}.tmp`, JSON.stringify({ etag, items }));
        renameSync(`${cacheFile}.tmp`, cacheFile);
      } catch (error) {
        ctx.log(`清單暫存寫入失敗（${errorText(error)}）；下次還是會重傳一份`);
      }
    }

    /**
     * `list.json`：全商品，只有 `{ id, version }`。
     *
     * 帶上上次的 ETag：沒變就是 304（沒有 body），直接用記住的那一份。舊上線沒有
     * 這條路（404）→ 回 `null`，呼叫端改走 `index.json`。
     * 失敗不要黏住（`promise.catch`）：上線重開機後不該永遠是壞的。
     */
    let listingPromise: Promise<InventoryItem[] | null> | null = null;
    function readListing(): Promise<InventoryItem[] | null> {
      listingPromise ??= (async () => {
        const base = await marketBase();
        const cached = readListingCache();
        const res = await request(
          `${base}/list.json`,
          "application/json",
          cached ? { headers: { "if-none-match": cached.etag } } : {},
          { notFoundOk: true, allow304: true },
        );
        if (!res) return null;
        if (res.status === 304) {
          // 我們送得出 `If-None-Match` 就代表有那份內容；真的沒有（暫存剛被刪）
          // 就是一個不該發生的狀態，別讓它安靜地變成「上線沒有貨」。
          if (!cached) throw new Error("上線回 304，但本機沒有可以比對的清單（暫存被刪？）");
          return cached.items;
        }
        const parsed = await readJson(res, "list.json");
        if (!Array.isArray(parsed)) {
          throw new Error("上線的 list.json 必須是陣列（[{ id, version }]）");
        }
        const items = parsed
          .filter(
            (item): item is InventoryItem =>
              isRecord(item) && typeof item.id === "string" && typeof item.version === "string",
          )
          .map((item) => ({ id: item.id, version: item.version }));
        if (items.length !== parsed.length) {
          ctx.log(`上線清單有 ${parsed.length - items.length} 筆缺 id 或 version，已略過`);
        }
        // 上線沒給 ETag（舊版、或中間的快取把它拿掉）就不記：沒有 ETag 的暫存
        // 只會讓下一次白白多送一份 `If-None-Match`。
        const etag = res.headers.get("etag");
        if (etag) writeListingCache(etag, items);
        return items;
      })();
      listingPromise.catch(() => {
        listingPromise = null;
      });
      return listingPromise;
    }

    // ── 舊格式：整份 index.json（v1.0／v1.1 的上線） ───────────────────────

    let indexPromise: Promise<LegacyEntry[]> | null = null;
    function readLegacyIndex(): Promise<LegacyEntry[]> {
      indexPromise ??= (async () => {
        const base = await marketBase();
        const res = await request(
          resolveRelative(base, "index.json", "清單路徑"),
          "application/json",
          {},
          { notFoundOk: true },
        );
        if (!res) return [];
        const parsed = await readJson(res, "index.json");
        if (!Array.isArray(parsed)) throw new Error("上線的 index.json 必須是陣列（市集條目清單）");
        const entries = parsed.filter(
          (entry): entry is LegacyEntry => isRecord(entry) && typeof entry.id === "string",
        );
        if (entries.length !== parsed.length) {
          ctx.log(`上線清單有 ${parsed.length - entries.length} 筆沒有 id，已略過`);
        }
        return entries;
      })();
      // 失敗不要黏住：下一次呼叫重新試一次（上線重開機後不該永遠是壞的）。
      indexPromise.catch(() => {
        indexPromise = null;
      });
      return indexPromise;
    }

    // ── 第二階段：明細（v1.2） ────────────────────────────────────────────

    /** 已經拿到的明細（同一實例內共用：`describeCube` 之後 `fetchCube` 不必再問）。 */
    const detailCache = new Map<string, MarketEntry>();

    /**
     * 一筆的完整條目，沒有這一筆回 `null`。
     *
     * 先試 `detail/<id>.json`（v1.2：一個請求就夠）。404 時兩種可能：舊上線
     * 沒有這條路，或這台真的沒有這個 id —— 兩種都退回整份目錄自己找，
     * 找得到就是前者，找不到就是後者。
     */
    async function describe(id: unknown): Promise<MarketEntry | null> {
      const key = String(id);
      const cached = detailCache.get(key);
      if (cached !== undefined) return cached;
      const base = await marketBase();
      const res = await request(
        `${base}/detail/${encodeURIComponent(key)}.json`,
        "application/json",
        {},
        { notFoundOk: true },
      );
      if (res) {
        const parsed = await readJson(res, `detail/${key}.json`);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          throw new Error(`上線的 detail/${key}.json 不是物件（單一條目）`);
        }
        const entry = parsed as MarketEntry;
        detailCache.set(key, entry);
        return entry;
      }
      // 沒有 detail 這條路（舊上線）：清單本身就是完整條目。
      const entries = await readLegacyIndex();
      const found = entries.find((entry) => entry.id === key) ?? null;
      if (found) detailCache.set(key, found);
      return found;
    }

    // ── 給平台的兩個層級 ────────────────────────────────────────────────

    /**
     * 完整目錄。**呼叫端如果不是真的需要每一筆的細節，請走 `listInventory()`。**
     *
     * v1.2 的上線：一份清單 ＋ 每一筆一個明細（併發 4）。舊上線：`index.json`
     * 本來就是完整清單。兩條路都回同一種形狀，平台的其餘程式不必知道線路上
     * 拆成了幾段。
     */
    let entriesPromise: Promise<MarketEntry[]> | null = null;
    function readEntries(): Promise<MarketEntry[]> {
      entriesPromise ??= (async (): Promise<MarketEntry[]> => {
        const listing = await readListing();
        if (!listing) return readLegacyIndex();
        return mapWithLimit(listing, MAX_DETAIL_CONCURRENCY, async (item) => {
          const detail = await describe(item.id).catch((error) => {
            ctx.log(`${item.id} 的明細讀不到（${error.message}），清單上只有 v${item.version}`);
            return null;
          });
          if (detail) {
            return { ...detail, version: typeof detail.version === "string" ? detail.version : item.version };
          }
          // 明細拿不到時**不編一個名字**：留 id 與版本，平台會退回類型圖與 id 標題。
          return {
            id: item.id,
            name: item.id,
            version: item.version,
            type: "cube",
            kind: "cube",
            versions: [{ version: item.version }],
          };
        });
      })();
      entriesPromise.catch(() => {
        entriesPromise = null;
      });
      return entriesPromise;
    }

    function fileOf(entry: MarketEntry, version: unknown): unknown {
      const versions = Array.isArray(entry.versions) ? entry.versions : [];
      if (version === entry.version || version === undefined) {
        const current = versions.find((item) => isRecord(item) && item.version === entry.version);
        return entry.file ?? (isRecord(current) ? current.file : undefined);
      }
      const match = versions.find((item) => isRecord(item) && item.version === version);
      return isRecord(match) ? match.file : undefined;
    }

    async function download(entry: MarketEntry, version: unknown): Promise<Uint8Array> {
      const file = fileOf(entry, version);
      if (!file) {
        throw new Error(
          `上線沒有 ${entry.id} v${version ?? entry.version} 的檔案（清單的 versions 沒列到這一版）`,
        );
      }
      const base = await marketBase();
      const res = await request(
        resolveRelative(base, file, "套件路徑"),
        "application/zip, application/octet-stream",
      );
      return new Uint8Array(await res.arrayBuffer());
    }

    return {
      /**
       * **庫存**：`[{ id, version }]`。平台靠它比「有沒有新商品／有沒有更新的商品」。
       *
       * v1.2 的上線就是一份 `list.json`；舊上線由 `index.json` 推導。
       */
      async listInventory(): Promise<InventoryItem[]> {
        const listing = await readListing();
        if (listing) return listing;
        return (await readLegacyIndex()).map((entry) => ({
          id: entry.id,
          version: String(entry.version ?? ""),
        }));
      },

      async listCubes(): Promise<MarketEntry[]> {
        return readEntries();
      },

      async describeCube(id: unknown): Promise<MarketEntry | null> {
        return describe(id);
      },

      async fetchCube(id: unknown): Promise<Uint8Array> {
        const entry = await describe(id);
        if (!entry) throw new Error(`上線沒有這個項目：${id}`);
        return download(entry, entry.version);
      },

      async fetchCubeVersion(id: unknown, version: unknown): Promise<Uint8Array> {
        const entry = await describe(id);
        if (!entry) throw new Error(`上線沒有這個項目：${id}`);
        return download(entry, version);
      },

      async fetchIcon(id: unknown): Promise<Uint8Array | null> {
        const entry = await describe(id);
        if (!entry || !entry.icon) return null;
        const base = await marketBase();
        const res = await request(resolveRelative(base, entry.icon, "圖示路徑"), "image/png");
        const bytes = new Uint8Array(await res.arrayBuffer());
        const isPng =
          bytes.byteLength > 0 &&
          bytes.byteLength <= MAX_ICON_BYTES &&
          PNG_MAGIC.every((byte, index) => bytes[index] === byte);
        if (!isPng) {
          ctx.log(`${id} 的圖示不是合法 PNG（或超過 64KB），平台會退回類型圖`);
          return null;
        }
        return bytes;
      },

      /**
       * **代執行**（`upline.execution` v1.0）：把一次 run 交給上線跑。
       *
       * 平台在本機沒有 `ai`／`agent`（解析到上線）時走這條；回傳的是上線那一份
       * 原始 `Response`（SSE 或 JSON），平台只加上自己的記帳與稽核。
       *
       * 兩個地方跟其他請求不一樣：
       *
       * - **串流不設逾時**：`AbortSignal.timeout()` 會在長時間生成中途把連線切斷，
       *   那正是「代執行跑到一半被自己人殺掉」。要停由平台那一側中止（取消串流）。
       * - **非 2xx 直接丟帶訊息的錯**：上線的錯誤碼（`platform.not_ready`、
       *   `policy.denied`、`downstream.denied`……）比「HTTP 500」有用得多。
       */
      async relayRun(request: unknown, options: RelayOptions = {}): Promise<Response> {
        const found = await discover();
        const execution = found?.execution ?? null;
        if (!execution) {
          throw new Error(
            `這台上線（${root}）沒有代執行（upline.execution）：它可能不是 Ai-Cubes 節點、版本太舊（1.3 以前），或它自己的 ai／agent 沒綁好`,
          );
        }
        const streaming = !(options && options.stream === false);
        const headers: Record<string, string> = {
          accept: "text/event-stream, application/json",
          "content-type": "application/json",
        };
        if (sendToken) headers.authorization = `Bearer ${token}`;
        let res: Response;
        try {
          res = await http(`${root}${execution.run}`, {
            method: "POST",
            headers,
            body: JSON.stringify({ request }),
            // 串流交給平台中止（見上面）；非串流仍然套用設定的逾時。
            ...(streaming ? {} : { signal: AbortSignal.timeout(timeoutMs) }),
          });
        } catch (error) {
          throw new Error(`連不上上線 ${root} 的代執行端點（${errorText(error)}）`);
        }
        if (!res.ok) {
          let message = `上線的代執行端點回 HTTP ${res.status}`;
          let code = "";
          try {
            const body = (await res.json()) as { error?: { message?: unknown; code?: unknown } } | null;
            if (body?.error?.message) message = String(body.error.message);
            if (body?.error?.code) code = String(body.error.code);
          } catch {
            // 不是 JSON（或串流已經開始）就用上面的預設句子。
          }
          const error = new Error(message) as Error & { code?: string };
          error.code = code || "upline.run_failed";
          throw error;
        }
        return res;
      },

      /**
       * 這台上線開放了什麼（給平台的「申請」面板用，不必先按申請）。
       *
       * 問不到（純靜態目錄）就回 `{ apply: false }`：那不是錯誤，是「這台上線
       * 不支援申請，請它的管理員直接發一支憑據給你」。
       */
      async describe(): Promise<UplineDescription> {
        const found = await discover();
        return {
          root,
          marketBase: found ? found.marketBase : rawBase,
          apply: Boolean(found && found.applyUrl),
          status: Boolean(found && found.statusUrl),
          upline: found?.upline ?? null,
          signingKey: found?.signingKey ?? null,
          // 代執行有沒有（平台可以拿它提前在畫面上說「這台上線不能代跑」）。
          execution: found?.execution ?? null,
        };
      },


      /**
       * 送出申請（規格 §4〈申請制〉）。
       *
       * 平台把「這台是誰」與**這台自己的 RSA 公鑰**交進來；私鑰留在平台那一側
       * （加密存放），從頭到尾沒有離開過。這顆 Cube 只負責把 JSON POST 過去。
       */
      async apply(input: ApplyInput = {}): Promise<ApplicationResult> {
        const found = await discover();
        if (!found || !found.applyUrl) {
          throw new Error(
            `這台上線沒有申請端點（${root}）：它可能不是 Ai-Cubes 節點，或版本太舊 —— 請它的管理員在「下線」頁直接發一支憑據給你`,
          );
        }
        let res: Response;
        try {
          res = await http(found.applyUrl, {
            method: "POST",
            headers: { accept: "application/json", "content-type": "application/json" },
            body: JSON.stringify({
              id: String(input.id ?? ""),
              label: String(input.label ?? ""),
              note: String(input.note ?? ""),
              source: String(input.source ?? ""),
              publicKey: String(input.publicKey ?? ""),
            }),
            signal: AbortSignal.timeout(timeoutMs),
          });
        } catch (error) {
          throw new Error(`連不上上線 ${root} 的申請端點（${errorText(error)}）`);
        }
        if (!res.ok) {
          // 上線的錯誤碼要原樣帶回平台（`downstream.closed` / `downline.quota` …），
          // 畫面才講得出「是它沒開門」還是「這裡填錯」。
          let message = `上線的申請端點回 HTTP ${res.status}`;
          let code = "";
          try {
            const body = (await res.json()) as { error?: { message?: unknown; code?: unknown } } | null;
            if (body?.error?.message) message = String(body.error.message);
            if (body?.error?.code) code = String(body.error.code);
          } catch {
            // 不是 JSON 就用上面的預設句子。
          }
          const error = new Error(message) as Error & { code?: string };
          error.code = code || "upline.apply_failed";
          throw error;
        }
        const body = (await res.json()) as ApplyResponse;
        return {
          applicationId: String(body.applicationId ?? input.id ?? ""),
          status: String(body.status ?? "pending"),
          upline: body.upline ?? null,
          statusUrl: body.statusUrl ?? null,
          // 簽章公鑰：平台要把它**釘住**，之後才驗得動上線推過來的結論 JWT。
          signingKey: found.signingKey,
        };
      },

      /** 查申請狀態。回 `{ status, sealed? }`；`sealed` 只有同意之後才有。 */
      async checkApplication(input: CheckApplicationInput = {}): Promise<ApplicationStatus> {
        const found = await discover();
        if (!found || !found.statusUrl) {
          throw new Error(
            `這台上線沒有查詢端點（${root}）：它不支援申請，憑據請它的管理員直接發`,
          );
        }
        const id = encodeURIComponent(String(input.id ?? ""));
        let res: Response;
        try {
          res = await http(`${found.statusUrl}?id=${id}`, {
            headers: { accept: "application/json" },
            signal: AbortSignal.timeout(timeoutMs),
          });
        } catch (error) {
          throw new Error(`連不上上線 ${root} 的查詢端點（${errorText(error)}）`);
        }
        if (res.status === 404) return { status: "unknown" };
        if (!res.ok) throw new Error(`上線的查詢端點回 HTTP ${res.status}`);
        const body = (await res.json()) as CheckApplicationResponse;
        return {
          status: String(body.status ?? "unknown"),
          ...(typeof body.sealed === "string" ? { sealed: body.sealed } : {}),
          ...(typeof body.decidedAt === "number" ? { decidedAt: body.decidedAt } : {}),
        };
      },
    };
  },
} satisfies CubeModule;
