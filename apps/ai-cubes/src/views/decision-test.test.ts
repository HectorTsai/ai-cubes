/**
 * 決策模型測試對話框的畫面契約。
 *
 * 這裡不跑 JS（Bun 沒有瀏覽器），只釘住「沒有它就等於沒做」的字串：
 * 四步都在、門檻與端點都給了、轉圈與「目前在哪一步」的元素存在、slot 有跳脫。
 */

import { describe, expect, test } from "bun:test";
import { DECISION_TEST_SLOW_MS } from "../services/decision-test";
import {
  DECISION_TEST_BOOT,
  DECISION_TEST_BUTTON_ID,
  DECISION_TEST_DIALOG_ID,
  decisionTestDialog,
} from "./decision-test";

describe("決策模型測試對話框", () => {
  test("四步（暖機＋三種題型）都在，且只有暖機標「不列入速度」", () => {
    const html = decisionTestDialog("systemone");
    for (const step of ["warmup", "noul", "choice", "score"]) {
      expect(html).toContain(`data-step="${step}"`);
    }
    expect(html.match(/data-measured="false"/g)?.length).toBe(1);
    expect(html.match(/data-measured="true"/g)?.length).toBe(3);
    // 題型名稱直接寫給人看，不留在程式碼裡。
    expect(html).toContain("是非題（noul）");
    expect(html).toContain("選項題（choice）");
    expect(html).toContain("評分題（score）");
  });

  test("端點、門檻與會被 JS 抓的元素都在", () => {
    const html = decisionTestDialog("systemone");
    expect(html).toContain(`id="${DECISION_TEST_DIALOG_ID}"`);
    expect(html).toContain('data-endpoint="/bindings/systemone/decision-test"');
    expect(html).toContain(`data-slow-ms="${DECISION_TEST_SLOW_MS}"`);
    // 沒有這三個就看不到「還在跑」：轉圈、目前步驟、已花時間。
    expect(html).toContain("slot-test-spin");
    expect(html).toContain('data-test-current');
    expect(html).toContain('data-test-elapsed');
    expect(html).toContain("data-test-rerun");
    expect(html).toContain("data-test-close");
  });

  test("slot 有跳脫：插槽 key 不能從這裡注進 HTML", () => {
    const html = decisionTestDialog('x"><script>alert(1)</script>');
    expect(html).not.toContain('<script>alert(1)');
    expect(html).toContain("&lt;script&gt;");
  });

  test("啟動腳本找得到按鈕、送 FormData，並在關窗時取消", () => {
    expect(DECISION_TEST_BOOT).toContain(`document.getElementById('${DECISION_TEST_BUTTON_ID}')`);
    expect(DECISION_TEST_BOOT).toContain(`document.getElementById('${DECISION_TEST_DIALOG_ID}')`);
    expect(DECISION_TEST_BOOT).toContain("new FormData(formEl)");
    expect(DECISION_TEST_BOOT).toContain("fd.set('step', step)");
    expect(DECISION_TEST_BOOT).toContain("dialog.showModal()");
    // 關掉視窗要中止還在跑的請求，不然慢模型會繼續跑完。
    expect(DECISION_TEST_BOOT).toContain("abort.abort()");
    // 太慢的結論必須說「不適合」，不是只丟一個數字。
    expect(DECISION_TEST_BOOT).toContain("不適合當決策模型");
  });

  test("啟動腳本語法可解析（否則要到瀏覽器才整段失效）", () => {
    const code = DECISION_TEST_BOOT.replace(/^<script>/, "").replace(/<\/script>$/, "");
    expect(() => new Function(code)).not.toThrow();
  });
});
