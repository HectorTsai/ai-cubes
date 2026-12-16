/**
 * 嵌入測試的純函式：餘弦相似度與題庫。
 *
 * 餘弦只回 0 的三種情況（空向量、維度不同、零向量）要分清楚：回 0 會被後面的
 * 「相近 vs 無關」判成「分不開」，那是錯的結論 —— 那是**量不到**，不是模型不好。
 * 所以這裡把「維度不同」與「零向量」的行為釘住，避免有人改成回 NaN／丟錯。
 */

import { describe, expect, test } from "bun:test";
import {
  EMBEDDING_TEST_SENTENCES,
  cosineSimilarity,
} from "./embedding-test";

describe("cosineSimilarity", () => {
  test("同一向量＝1，垂直＝0，相反＝-1", () => {
    expect(cosineSimilarity([1, 0], [1, 0])).toBeCloseTo(1, 10);
    expect(cosineSimilarity([1, 0], [0, 1])).toBeCloseTo(0, 10);
    expect(cosineSimilarity([1, 0], [-1, 0])).toBeCloseTo(-1, 10);
  });

  test("量不到就回 0（不丟錯、不回 NaN）", () => {
    // 空向量
    expect(cosineSimilarity([], [])).toBe(0);
    // 維度不同（端點回錯長度）
    expect(cosineSimilarity([1, 2], [1, 2, 3])).toBe(0);
    // 零向量：沒有方向可比
    expect(cosineSimilarity([0, 0], [1, 0])).toBe(0);
  });

  test("等比例放大不影響相似度（端點有沒有正規化都一樣）", () => {
    const a = [1, 2, 3];
    const b = [2, 4, 6];
    expect(cosineSimilarity(a, b)).toBeCloseTo(1, 10);
  });
});

describe("題庫的六句話", () => {
  test("題目就是測試比對用的那六句（索引不能漂）", () => {
    expect([...EMBEDDING_TEST_SENTENCES]).toEqual(["貓", "貓咪", "汽車", "下雨", "天氣", "股票"]);
  });
});
