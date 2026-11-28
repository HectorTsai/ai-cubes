import { describe, expect, test } from "bun:test";
import { uplineShareCard } from "./upline-share";

/**
 * 「給下線用」卡的文字。
 *
 * 守的是**最容易誤會的那幾句**：這是對下線的開關（不是自己的）、沒綁就沒東西可給、
 * 沒有下線時設定了也看不到。這幾句掉了，管理員會以為按了沒作用。
 */
describe("uplineShareCard", () => {
  const base = { slot: "ai", bound: true, serving: true } as const;

  test("預設「給」：勾在 fallback，說清楚只管出向", () => {
    const html = uplineShareCard({ ...base, mode: "fallback" });
    expect(html).toContain("給下線用");
    expect(html).toMatch(/name="mode" value="fallback"\s+checked/);
    expect(html).not.toMatch(/name="mode" value="off"\s+checked/);
    // 「不影響這一台自己」是這張卡最該講清楚的一句。
    expect(html).toContain("不影響這一台自己");
    expect(html).toContain('action="/bindings/ai/upline-access"');
  });

  test("「不給」：勾在 off、徽章換掉，而且沒有「沒有綁定」的警告（有綁才能選）", () => {
    const html = uplineShareCard({ ...base, mode: "off" });
    expect(html).toMatch(/name="mode" value="off"\s+checked/);
    expect(html).toContain("不給");
    expect(html).not.toContain("沒有綁定");
  });

  test("沒綁：明說「沒有東西可以給」，選什麼都不會出現在清單裡", () => {
    const html = uplineShareCard({ ...base, mode: "fallback", bound: false });
    expect(html).toContain("沒有綁定");
    expect(html).toContain("沒有東西可以給");
  });

  test("沒有下線（門或貨沒綁）：明說這個設定現在不會被任何人看到", () => {
    const html = uplineShareCard({ ...base, mode: "fallback", serving: false });
    expect(html).toContain("還沒有「下線」");
  });

  test("代執行的提醒只掛在 ai／agent 上", () => {
    expect(uplineShareCard({ ...base, mode: "fallback" })).toContain("代執行");
    expect(
      uplineShareCard({ slot: "systemone", mode: "fallback", bound: true, serving: true }),
    ).not.toContain("代執行");
  });
});
