/**
 * setup 精靈的畫面契約。
 *
 * 這一頁是**唯一**在使用者還沒有帳號時就能看到的頁面，而且一貼錯誤訊息、一改文案，
 * 就會有人以為功能壞了（第 0 步會自己送出表單，光是多看兩眼就會重新初始化一次）。
 * 這裡把「不可以默默改掉」的四件事釘住：
 *
 * 1. 紅色警語（平台規劃書 §1.3 的硬要求，文字不可改）：setup 完成前誰連得上，
 *    誰就能設下擁有者帳號。
 * 2. 五個步驟都在，而且**只有一格**是 `aria-current="step"`；走過的幾格標 `is-done`。
 * 3. 卡片抬頭的標題跟著 `step` 走 —— 以前標題是寫在每一步的表單第一行，改版時
 *    很容易只改到步驟列、忘了抬頭那一個。
 * 4. 當前那格的底色是**實色 token**（`--c-setup-current`），而且淺色、深色各有一組。
 *    深色漏掉的話，那格會沿用淺色的近白色，藍字直接看不見（§4.7 的成對定義）。
 */

import { describe, expect, test } from "bun:test";
import { unoCssFor } from "../services/uno";
import { setupPage } from "./setup";
import type { SetupViewState } from "./setup";

const STATE: Omit<SetupViewState, "step"> = {
  siteName: "我的機器人",
  ownerEmail: "owner@example.com",
  baseUrl: "https://www.aicubes.net",
};

const page = (step: number, error?: string): string => setupPage({ step, ...STATE }, error);

describe("setup 精靈：紅色警語", () => {
  test("每一步都有，且用的是 error 色而不是 warning", () => {
    for (let step = 0; step < 5; step += 1) {
      const html = page(step);
      expect(html).toContain("⚠️ 請確保此服務尚未對公網暴露");
      expect(html).toMatch(/class="alert alert-error[^"]*" role="alert"/);
      expect(html).not.toContain("alert-warning");
    }
  });

  test("帶著錯誤訊息時也還在（錯誤不會把警語擠掉）", () => {
    const html = page(2, "密碼至少 8 個字元");
    expect(html).toContain("⚠️ 請確保此服務尚未對公網暴露");
    expect(html).toContain("密碼至少 8 個字元");
  });
});

describe("setup 精靈：步驟列", () => {
  test("五格，當前那格唯一且是 aria-current=\"step\"", () => {
    for (let step = 0; step < 5; step += 1) {
      const html = page(step);
      expect(html.match(/<li class="setup-step/g) ?? []).toHaveLength(5);
      expect(html.match(/aria-current="step"/g) ?? []).toHaveLength(1);
      expect(html.match(/class="setup-step is-current"/g) ?? []).toHaveLength(1);
      // 走過的標 is-done，還沒到的不帶狀態 class。
      expect(html.match(/class="setup-step is-done"/g) ?? []).toHaveLength(step);
      expect(html.match(/class="setup-step"/g) ?? []).toHaveLength(5 - step - 1);
    }
  });

  test("走過的步驟有給讀螢幕的「已完成」", () => {
    const html = page(3);
    expect(html.match(/class="setup-step-flag"/g) ?? []).toHaveLength(3);
    expect(page(0)).not.toContain("setup-step-flag");
  });

  test("每一步的標題在卡片抬頭，不只剩步驟列上有", () => {
    for (const [step, title] of ["初始化", "歡迎", "擁有者", "上線", "完成"].entries()) {
      const html = page(step);
      expect(html).toMatch(new RegExp(`<h1[^>]*>${title}</h1>`));
      expect(html).toContain(`第 ${step + 1} 步，共 5 步`);
    }
  });

  test("表單動作與步驟對得上", () => {
    expect(page(0)).toContain('action="/setup/init"');
    expect(page(1)).toContain('action="/setup/step/1"');
    expect(page(2)).toContain('action="/setup/step/2"');
    expect(page(3)).toContain('action="/setup/step/3"');
    expect(page(4)).toContain('action="/setup/complete"');
  });

  test("第 2 步有必填的確認密碼，兩次不一致時在送出前就擋下", () => {
    const html = page(2);
    expect(html).toContain('name="passwordConfirm"');
    expect(html).toContain("確認密碼");
    expect(html).toContain("請再輸入一次，兩次必須相同");
    expect(html).toContain("兩次輸入的密碼不相同");
    // 瀏覽器端只是即早提示；真正的否決在 `routes/setup.ts`。
    expect(html).toContain('confirm.setCustomValidity');
  });
});

describe("setup 精靈：樣式", () => {
  test("當前那格的底色是實色 token，淺色與深色成對", async () => {
    const css = await unoCssFor(page(2));
    // 規則本身（不是只有 class 名字）：底色來自變數，狀態靠 .is-current 提高特異性。
    expect(css).toContain(".setup-step.is-current{color:var(--c-primary-strong);background:var(--c-setup-current)}");
    // 實色理由：右側箭頭要跟格子同色，半透明疊兩層會加倍（見 SETUP_CSS 的註解）。
    expect(css).toContain("--c-setup-current:#eaf1fe");
    expect(css).toContain("--c-setup-current:#1b2b45");
    expect(css).not.toContain("--c-setup-current:rgb");
  });

  test("站台名稱會跳脫", () => {
    const html = setupPage({ step: 1, ...STATE, siteName: '<img src=x onerror="alert(1)">' });
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;img src=x");
  });
});
