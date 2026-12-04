/**
 * 「寫程式」題目的評分器：模型給的程式碼真的被執行，逐案例回報。
 *
 * 這裡刻意測「失敗的樣子」——沙箱不是安全邊界（詳見模組註解），所以擋不擋得住
 * 危險構造、逾時有沒有生效，比「正常答案會過」更重要。
 */

import { describe, expect, test } from "bun:test";
import { runCodeAnswer, stripCodeFence } from "./ai-code-runner";

const SPEC = {
  entry: "reverseWords",
  cases: [
    { args: ["a b c"], expect: "c b a" },
    { args: ["single"], expect: "single" },
  ],
};

describe("程式碼評分器", () => {
  test("正常答案：每個案例都過才算過", () => {
    const result = runCodeAnswer(
      "function reverseWords(s) { return s.trim().split(/\\s+/).reverse().join(' '); }",
      SPEC,
    );
    expect(result.ok).toBe(true);
    expect(result.cases).toHaveLength(2);
    expect(result.cases.every((item) => item.ok)).toBe(true);
  });

  test("包了 markdown 圍籬也照樣評分（那是格式偏好，不是能力問題）", () => {
    const result = runCodeAnswer(
      "```js\nfunction reverseWords(s) { return s.trim().split(/\\s+/).reverse().join(' '); }\n```",
      SPEC,
    );
    expect(result.ok).toBe(true);
  });

  test("答案錯：回報哪個案例、實際得到什麼", () => {
    const result = runCodeAnswer("function reverseWords(s) { return s; }", SPEC);
    expect(result.ok).toBe(false);
    expect(result.cases[0]).toEqual({ ok: false, input: '["a b c"]', got: '"a b c"' });
  });

  test("沒有定義題目要求的函式：直接說沒有，不是默默算錯", () => {
    const result = runCodeAnswer("const reverseWords = 1;", SPEC);
    expect(result.ok).toBe(false);
    expect(result.error).toContain("沒有定義 reverseWords");
  });

  test("語法錯誤：回一句人話，不讓例外冒出去", () => {
    const result = runCodeAnswer("function reverseWords( {", SPEC);
    expect(result.ok).toBe(false);
    expect(result.error).toContain("載入失敗");
  });

  test("無窮迴圈會被逾時攔下來（不拖垮整個品質測試）", () => {
    const started = Date.now();
    const result = runCodeAnswer("function reverseWords() { while (true) {} }", SPEC, 50);
    expect(result.ok).toBe(false);
    expect(result.cases.every((item) => item.got.includes("timed out"))).toBe(true);
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  test("含危險構造的答案不執行：vm 擋不住 constructor 跳脫，要靠這一層", () => {
    const result = runCodeAnswer(
      "function reverseWords(s) { return this.constructor.constructor('return process')().pid; }",
      SPEC,
    );
    expect(result.ok).toBe(false);
    expect(result.error).toContain("constructor");
    expect(result.cases).toHaveLength(0);
  });

  test("空答案：說模型沒有回程式碼", () => {
    expect(runCodeAnswer("   ", SPEC).error).toContain("沒有回任何程式碼");
  });

  test("stripCodeFence 只拿圍籬裡的內容", () => {
    expect(stripCodeFence("```js\nconst a = 1;\n```")).toBe("const a = 1;");
    expect(stripCodeFence("const a = 1;")).toBe("const a = 1;");
  });
});
