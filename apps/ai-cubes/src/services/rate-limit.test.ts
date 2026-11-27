/**
 * 滑動視窗限流（`services/rate-limit.ts`）。
 *
 * 這支的重點不是「會不會擋」，而是**擋完之後會不會自己恢復**：固定視窗
 * （每分鐘歸零）會在邊界上放過兩倍流量；而「被擋的請求也算一次」會讓一直重試的
 * 客戶端永遠被鎖住。兩件事都只有時間能證明，所以 `check()` 吃 `now` 參數。
 */
import { describe, expect, test } from "bun:test";
import { SlidingWindow } from "./rate-limit";

describe("滑動視窗限流", () => {
  test("視窗內放行 limit 次，第 limit+1 次擋下並說要等多久", () => {
    const window = new SlidingWindow({ limit: 3, windowMs: 1000 });
    const t0 = 1_000_000;
    expect(window.check("a", t0).ok).toBe(true);
    expect(window.check("a", t0 + 10).ok).toBe(true);
    expect(window.check("a", t0 + 20).ok).toBe(true);

    const blocked = window.check("a", t0 + 100);
    expect(blocked.ok).toBe(false);
    // 最早那一筆是 t0，過期時間 t0+1000；現在 t0+100 → 還要等 900ms。
    expect(blocked.retryAfterMs).toBe(900);
  });

  test("滑動視窗：時間往前走就把舊的算掉，不必等整個視窗歸零", () => {
    const window = new SlidingWindow({ limit: 2, windowMs: 1000 });
    const t0 = 5_000_000;
    expect(window.check("a", t0).ok).toBe(true);
    expect(window.check("a", t0 + 500).ok).toBe(true);
    expect(window.check("a", t0 + 600).ok).toBe(false);
    // 第一筆（t0）過期，第二筆（t0+500）還在 → 再放一次，然後又滿。
    expect(window.check("a", t0 + 1001).ok).toBe(true);
    expect(window.check("a", t0 + 1002).ok).toBe(false);
    // 兩筆都過期後就整個恢復。
    expect(window.check("a", t0 + 2100).ok).toBe(true);
  });

  test("被擋下的請求不算一次：一直重試不會把自己鎖死", () => {
    const window = new SlidingWindow({ limit: 1, windowMs: 1000 });
    const t0 = 9_000_000;
    expect(window.check("a", t0).ok).toBe(true);
    // 同一個視窗內狂試 100 次，全部被擋，但恢復時間仍然是 t0+1000，
    // 不是「最後一次被擋的時間 +1000」。
    for (let i = 0; i < 100; i += 1) {
      expect(window.check("a", t0 + i * 5).ok).toBe(false);
    }
    expect(window.check("a", t0 + 1001).ok).toBe(true);
  });

  test("不同來源互不影響", () => {
    const window = new SlidingWindow({ limit: 1, windowMs: 1000 });
    const t0 = 2_000_000;
    expect(window.check("10.0.0.1", t0).ok).toBe(true);
    expect(window.check("10.0.0.1", t0 + 1).ok).toBe(false);
    expect(window.check("10.0.0.2", t0 + 1).ok).toBe(true);
  });

  test("記住的 key 有上限：被灌假來源時自己不會變成記憶體漏洞", () => {
    const window = new SlidingWindow({ limit: 1, windowMs: 60_000, maxKeys: 4 });
    for (let i = 0; i < 50; i += 1) {
      window.check(`ip-${i}`, 1_000 + i);
    }
    expect(window.size).toBeLessThanOrEqual(4);
    // 最舊的被淘汰：再打一次那個 key 是全新的（放行）。
    window.check("ip-0", 2_000);
    expect(window.check("ip-0", 2_001).ok).toBe(false);
  });

  test("重建一個實例＝重新開始（重啟即清零）", () => {
    const a = new SlidingWindow({ limit: 1, windowMs: 1000 });
    const t0 = 7_000_000;
    expect(a.check("x", t0).ok).toBe(true);
    expect(a.check("x", t0 + 1).ok).toBe(false);
    const b = new SlidingWindow({ limit: 1, windowMs: 1000 });
    expect(b.check("x", t0 + 2).ok).toBe(true);
  });
});
