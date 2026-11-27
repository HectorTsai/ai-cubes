/**
 * 記憶體裡的滑動視窗限流。
 *
 * 為什麼不是資料表：限流要的是「最近 N 秒打了幾次」，這是一段**幾分鐘就過期**
 * 的東西；寫進資料庫等於讓一個防護措施自己變成要清掃的垃圾，而且每一筆免認證
 * 請求都會多一次寫入（本來想擋的就是寫入）。
 *
 * 代價講清楚：**重啟就清零，多程序不共享**。單節點（一台 Bun）是這一版的前提，
 * 所以可以接受；真的要多程序時，這層要換成共享的計數器（那時才值得進資料庫）。
 *
 * 為什麼有 `maxKeys`：限流器自己不能變成記憶體漏洞。被灌一堆假 IP 時，
 * 表會一直長——所以超過上限就丟最舊的那個 key（Map 的插入順序，重新 set
 * 會把 key 移到尾端）。
 */

export interface SlidingWindowOptions {
  /** 視窗內最多幾次。 */
  limit: number;
  /** 視窗長度（毫秒）。 */
  windowMs: number;
  /** 最多記住幾個 key；預設 4096。 */
  maxKeys?: number;
}

export interface RateLimitResult {
  ok: boolean;
  /** 還要等幾毫秒才輪得到（只有 `ok: false` 有意義）。 */
  retryAfterMs: number;
}

export class SlidingWindow {
  private readonly hits = new Map<string, number[]>();

  constructor(private readonly options: SlidingWindowOptions) {
    if (options.limit <= 0) throw new Error("limit 必須大於 0");
    if (options.windowMs <= 0) throw new Error("windowMs 必須大於 0");
  }

  /** 記一次。`now` 是參數而不是 `Date.now()`：測試要能造時間，不必等十分鐘。 */
  check(key: string, now: number = Date.now()): RateLimitResult {
    const { limit, windowMs, maxKeys = 4096 } = this.options;
    const from = now - windowMs;
    const previous = this.hits.get(key) ?? [];
    // 只留視窗內的：滑動視窗的意思就是「舊账不算」，不是「每秒歸零」。
    const alive = previous.filter((stamp) => stamp > from);
    if (alive.length >= limit) {
      // 擋下來時仍然把清乾淨的陣列放回去，否則這個 key 會一直帶著過期的時間戳長大。
      this.hits.set(key, alive);
      return { ok: false, retryAfterMs: Math.max(0, alive[0] + windowMs - now) };
    }
    alive.push(now);
    // 先刪再 set：讓 Map 的插入順序等於「最近用過」，淘汰最舊的 key 才有意義。
    this.hits.delete(key);
    this.hits.set(key, alive);
    if (this.hits.size > maxKeys) {
      const oldest = this.hits.keys().next();
      if (!oldest.done) this.hits.delete(oldest.value);
    }
    return { ok: true, retryAfterMs: 0 };
  }

  /** 測試與「換一輪」用。 */
  reset(): void {
    this.hits.clear();
  }

  /** 給測試與診斷看：目前記住幾個 key。 */
  get size(): number {
    return this.hits.size;
  }
}
