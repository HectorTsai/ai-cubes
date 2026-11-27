/**
 * 上線清單的暫存：`data/cache/upline/`（規格 §4〈存放〉的第四個位置）。
 *
 * ## 為什麼要這個
 *
 * `/marketplace` 每一開就問上線一次「你有什麼」。上線在同一個區網、是一台正常
 * 機器時，那只是一次 HTTP；但上線本來就是**會斷的東西**（§5.5「上線斷線＝降級，
 * 不是停機」），而「我上次看到過什麼」應該比「現在連不連得上」還有用。所以清單
 * 落地成檔案：斷線時還逛得到上次的清單，只是畫面必須講清楚它不是新的。
 *
 * ## 三個決定
 *
 * 1. **檔案，不是記憶體**：重開機就沒了的暫存，撐不過「上線昨天倒了」這種事。
 *    刪掉整個目錄只是變慢（下一次重新抓），不影響任何資料 —— 它不在備份的
 *    清單上，也不該在。
 * 2. **TTL 五分鐘，且只在頁面請求時更新**：不做背景輪詢（§4：預設官方不要因為
 *    預設值就掌握所有節點的清單）。五分鐘是「按了一次下載、回頭看列表」與
 *    「上線剛發布，我馬上想看」之間的折衷。
 * 3. **鍵是 `cubeId@version`**：上線換一顆 Cube（或同一顆換版）＝換了一個來源，
 *    舊的快取不能拿來充數。與圖示快取（`marketplace.ts` 的 `iconCache`）用同一個
 *    形狀，理由是同一件事：暫存要認得「這是誰給的」。
 *
 * ## 什麼時候不連上線
 *
 * - 五分鐘內抓過 → 直接用暫存（`source: "cache"`，沒有 warning，這是正常行為）。
 * - 上線連不上 → 用暫存並帶 `warning`（畫面要顯示「這是幾分鐘前的清單」）。
 * - `fresh: true`（下載前）→ 一定連上線，失敗直接丟：點下去要裝的那一版必須真的
 *   還在，不能拿舊清單假裝它還在。
 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { MarketplaceCubeContract, MarketplaceCubeEntry } from "@aicubes/shared";
import type { Deps } from "../config";
import type { LoadedMarketplace } from "./marketplace";

/** 五分鐘內不重抓。改這個值等於改「上線發布到我看見」的最長延遲。 */
export const UPLINE_CACHE_TTL_MS = 5 * 60_000;

/**
 * 清單上的一筆：**可能是完整的條目，也可能只有 id 與版本**。
 *
 * 走 HTTP 的上線（`official.upline.http` 1.2.0）只給庫存（`listInventory()`）：
 * 「有沒有新商品／有沒有更新的商品」只需要版本。要畫卡片之前先過
 * `enrichMarketplaceListing()` 把缺的欄位補起來。
 */
export type UplineListingEntry = Partial<MarketplaceCubeEntry> & { id: string; version: string };

export interface UplineListing {
  entries: UplineListingEntry[];
  /** 這份清單是什麼時候從上線抓到的（epoch ms）。 */
  fetchedAt: number;
  /** `upline`＝這次真的連了上線；`cache`＝用暫存。 */
  source: "upline" | "cache";
  /** 用暫存的原因（只有「連不上、退回舊的」才有；TTL 內的新鮮暫存沒有）。 */
  warning?: string;
}

interface CacheFile {
  key: string;
  savedAt: number;
  entries: UplineListingEntry[];
}

/** 條目至少要像個條目；壞掉的清單寧可當作沒有暫存，也不要拿半份去畫頁面。 */
function usableEntries(value: unknown): UplineListingEntry[] | null {
  if (!Array.isArray(value)) return null;
  const entries = value.filter(
    (item): item is UplineListingEntry =>
      Boolean(item) &&
      typeof item === "object" &&
      typeof (item as UplineListingEntry).id === "string" &&
      typeof (item as UplineListingEntry).version === "string",
  );
  return entries.length === value.length ? entries : null;
}

function cachePath(deps: Deps, key: string): string {
  // `cubeId@version` 是平台自己組合的，但不是不能有第三方的字元：這一段只負責
  // 讓它變成一個檔名，碰撞機率低到不用處理（撞到也只是換一份清單）。
  const safe = key.replace(/[^A-Za-z0-9._@-]/g, "_");
  return join(deps.config.paths.uplineCacheDir, `${safe}.json`);
}

function readCache(deps: Deps, key: string): CacheFile | null {
  try {
    const parsed = JSON.parse(readFileSync(cachePath(deps, key), "utf8")) as Partial<CacheFile>;
    const entries = usableEntries(parsed.entries);
    if (!entries || typeof parsed.savedAt !== "number") return null;
    return { key, savedAt: parsed.savedAt, entries };
  } catch {
    // 檔案不存在、被截斷、手改壞：都一樣是「沒有暫存」。
    return null;
  }
}

/**
 * 寫入暫存。**失敗不影響這次請求**：暫存是加速與離線備援，不是資料。
 * 先寫 `.tmp` 再 rename：中途斷電不會留下半份 JSON 被下次讀成「壞檔」。
 */
function writeCache(deps: Deps, key: string, entries: UplineListingEntry[]): void {
  const path = cachePath(deps, key);
  try {
    mkdirSync(deps.config.paths.uplineCacheDir, { recursive: true });
    const payload: CacheFile = { key, savedAt: Date.now(), entries };
    writeFileSync(`${path}.tmp`, `${JSON.stringify(payload)}\n`);
    renameSync(`${path}.tmp`, path);
  } catch (error) {
    console.warn(`[marketplace] 上線清單暫存寫入失敗（${key}）：${(error as Error).message}`);
  }
}

/** 「3 分鐘前」這種人話；一小時以上改講小時（再久就沒人算得出分鐘數）。 */
function agoText(ms: number): string {
  const minutes = Math.max(0, Math.round(ms / 60_000));
  if (minutes < 1) return "剛剛";
  if (minutes < 60) return `${minutes} 分鐘前`;
  const hours = Math.round(minutes / 60);
  return `${hours} 小時前`;
}

/**
 * 清單要抓哪一種：新上線（有 `listInventory()`）只抓**庫存**（id ＋ 版本）——
 * 「有沒有新商品／有沒有更新的商品」要的就是這個，不必把整份目錄搬過來；
 * 舊上線與貨架只能整份列（`listCubes()`）。
 */
async function fetchListing(cube: MarketplaceCubeContract): Promise<UplineListingEntry[]> {
  if (typeof cube.listInventory === "function") return cube.listInventory();
  return cube.listCubes();
}

/**
 * 把「問到的明細」併回暫存清單。
 *
 * 為什麼要：上線的貨拆成三階段之後，暫存裡一開始只有 id 與版本。卡片要的名稱、
 * 說明是**問過 detail 才知道**的；如果就這樣丟掉，下一次開同一頁要再問一輪
 * （同一個五分鐘視窗裡重複付同一筆傳輸）。存回檔案＝這份暫存會自己長大。
 *
 * 只在 `upline` 來源寫：貨架與出向讀的是本機檔案，沒有「暫存」這回事。
 * 寫失敗不影響這次請求（暫存只是加速）。
 */
export function rememberUplineEntries(
  deps: Deps,
  loaded: LoadedMarketplace,
  entries: UplineListingEntry[],
): void {
  if (loaded.source !== "upline") return;
  writeCache(deps, loaded.key, entries);
}

/**
 * 列出上線的市集清單（必要時走暫存）。
 *
 * 只給 `source: "upline"` 的來源用：貨架與出向的 `marketplace` 讀的是**本機檔案**，
 * 給它們加一層暫存只會讓「剛上架的貨還沒出現」變成 bug。
 */
export async function listUplineEntries(
  deps: Deps,
  loaded: LoadedMarketplace,
  options: { fresh?: boolean } = {},
): Promise<UplineListing> {
  const key = loaded.key;
  // 不是上線（貨架／出向）：沒有「連線」這回事，直接問它。
  if (loaded.source !== "upline") {
    const entries = await fetchListing(loaded.cube);
    return { entries, fetchedAt: Date.now(), source: "upline" };
  }

  const cached = readCache(deps, key);
  if (!options.fresh && cached && Date.now() - cached.savedAt < UPLINE_CACHE_TTL_MS) {
    return { entries: cached.entries, fetchedAt: cached.savedAt, source: "cache" };
  }

  try {
    const entries = await fetchListing(loaded.cube);
    writeCache(deps, key, entries);
    return { entries, fetchedAt: Date.now(), source: "upline" };
  } catch (cause) {
    if (options.fresh || !cached) throw cause;
    const message = (cause as Error).message;
    console.warn(`[marketplace] 上線連不上，改用暫存清單（${key}，${agoText(Date.now() - cached.savedAt)}）：${message}`);
    return {
      entries: cached.entries,
      fetchedAt: cached.savedAt,
      source: "cache",
      warning: `上線現在連不上（${message}）；下面是 ${agoText(Date.now() - cached.savedAt)}抓到的清單，可能已經不是最新的`,
    };
  }
}
