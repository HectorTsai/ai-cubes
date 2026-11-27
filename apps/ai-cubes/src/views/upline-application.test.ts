/**
 * 「上線申請」卡的兩行指紋（規格 §4〈申請制的信任邊界〉）。
 *
 * 這兩行是整條申請制裡**唯一**能看出「中間人換過金鑰」的地方：申請端點免認證、
 * 信任錨只有第一次接觸的 TLS，中間人換掉任一把公鑰時，兩邊的畫面都不會壞 ——
 * 只有數字會不一樣。所以「畫面上真的印得出來」值得一條測試。
 */

import { describe, expect, test } from "bun:test";
import type { UplineApplicationSummary } from "../services/upline";
import { uplineApplicationCard, uplineApplicationStatusLabel } from "./upline-application";

const APPLICATION: UplineApplicationSummary = {
  id: "app-4f2a1c9e8b7d6a5f",
  status: "pending",
  label: "A 店",
  createdAt: Date.UTC(2026, 0, 2, 3, 4, 5),
  checkedAt: null,
  decidedAt: null,
};

function render(fingerprints?: { ownFingerprint: string | null; uplineFingerprint: string | null } | null) {
  return uplineApplicationCard({
    cubeRef: "official.upline.http@1.2.0",
    baseUrl: "https://upstream.example.com",
    canApply: true,
    application: APPLICATION,
    hasToken: false,
    fingerprints,
  });
}

describe("上線申請卡：金鑰指紋", () => {
  test("兩把公鑰的指紋都印得出來，而且明白寫出要跟誰對", () => {
    const html = render({
      ownFingerprint: "a1b2 c3d4 e5f6 7a8b",
      uplineFingerprint: "0f1e 2d3c 4b5a 6978",
    });
    expect(html).toContain("我的公鑰指紋");
    expect(html).toContain("a1b2 c3d4 e5f6 7a8b");
    expect(html).toContain("上線簽章金鑰指紋");
    expect(html).toContain("0f1e 2d3c 4b5a 6978");
    // 對不上要看得懂下一步：不是「重試」，是「別讓憑據走這條路」。
    expect(html).toContain("對不上");
  });

  test("算不出來（金鑰壞了、master key 換過）就少那幾行，不是讓整頁爆掉", () => {
    const none = render(null);
    expect(none).toContain("申請編號");
    expect(none).not.toContain("指紋");

    const half = render({ ownFingerprint: null, uplineFingerprint: "0f1e 2d3c 4b5a 6978" });
    expect(half).not.toContain("我的公鑰指紋");
    expect(half).toContain("上線簽章金鑰指紋");
  });

  test("沒有申請時沒有那一格（指紋是「這一筆」的東西）", () => {
    const html = uplineApplicationCard({
      cubeRef: "official.upline.http@1.2.0",
      baseUrl: "",
      canApply: true,
      application: null,
      hasToken: false,
      fingerprints: null,
    });
    expect(html).not.toContain("指紋");
  });
});

describe("上線申請卡：狀態字", () => {
  test("撤銷不是「拒絕」：它有自己的字", () => {
    expect(uplineApplicationStatusLabel("revoked").text).toContain("撤銷");
    expect(uplineApplicationStatusLabel("rejected").text).toContain("拒絕");
  });
});
