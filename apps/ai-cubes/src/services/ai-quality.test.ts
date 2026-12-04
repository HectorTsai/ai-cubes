/**
 * 品質題庫的契約：題數、評分方式、門檻，以及「畫圖題怎麼判定」。
 *
 * 這幾件事錯掉的方式很安靜（題庫少一題、門檻跟題數對不上、SVG 檢查永遠回 true），
 * 畫面上只會看到分數怪怪的，所以釘在這裡。
 */

import { describe, expect, test } from "bun:test";
import {
  AI_QUALITY_GOOD_SCORE,
  AI_QUALITY_POOR_SCORE,
  AI_QUALITY_QUESTIONS,
  svgChartIssue,
  svgChartOk,
} from "./ai-quality";

describe("品質題庫", () => {
  test("11 題、id 不重複，每一題都有評分方式", () => {
    expect(AI_QUALITY_QUESTIONS).toHaveLength(11);
    const ids = AI_QUALITY_QUESTIONS.map((question) => question.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const question of AI_QUALITY_QUESTIONS) {
      expect(Boolean(question.check || question.code)).toBe(true);
    }
  });

  test("看圖題有圖片、程式題有案例、慢題標了 slow", () => {
    const vision = AI_QUALITY_QUESTIONS.find((question) => question.id === "vision");
    expect(vision?.image).toBe(true);
    const code = AI_QUALITY_QUESTIONS.find((question) => question.id === "code");
    expect(code?.code?.entry).toBe("reverseWords");
    expect(code?.code?.cases.length).toBeGreaterThanOrEqual(4);
    expect(code?.slow).toBe(true);
    expect(AI_QUALITY_QUESTIONS.find((question) => question.id === "svg")?.slow).toBe(true);
  });

  test("門檻跟題數對得上：良好要比一半高、不建議要比基礎題低", () => {
    const total = AI_QUALITY_QUESTIONS.length;
    expect(AI_QUALITY_GOOD_SCORE).toBeGreaterThan(total / 2);
    expect(AI_QUALITY_GOOD_SCORE).toBeLessThanOrEqual(total);
    // 前 6 題是基礎題（任何能對話的模型都該拿到），所以「不建議」不能訂得比它高。
    expect(AI_QUALITY_POOR_SCORE).toBeLessThan(AI_QUALITY_GOOD_SCORE);
  });
});

describe("畫圖（SVG）題的判定", () => {
  // 實測：35B 與 Gemma-4 的答案長這樣（座標完全正確）——必須判過。
  test("真的照資料畫：兩種實測答案都算對", () => {
    expect(
      svgChartOk(
        '<svg viewBox="0 0 200 200"><polyline points="0,190 66.67,110 133.33,170 200,130" fill="none" stroke="black"/></svg>',
      ),
    ).toBe(true);
    expect(
      svgChartOk(
        '<svg viewBox="0 0 200 200"><polyline points="0,200 67,0 133,150 200,50" /></svg>',
      ),
    ).toBe(true);
  });

  test("亂畫（實測 MiniCPM 的答案）：座標互不相干就判錯", () => {
    expect(svgChartOk('<svg><polyline points="0,10 200,30 0,70 100,90" /></svg>')).toBe(false);
  });

  test("上下顛倒（y 跟著資料變大）：圖是錯的，判錯", () => {
    expect(
      svgChartOk('<svg><polyline points="0,10 67,90 133,30 200,70" /></svg>'),
    ).toBe(false);
  });

  test("缺項：沒有 svg／沒有 polyline／點數不對都不算對", () => {
    expect(svgChartOk("我不會畫圖")).toBe(false);
    expect(svgChartOk('<svg><path d="M0,200 L67,0" /></svg>')).toBe(false);
    expect(svgChartOk('<svg><polyline points="0,200 100,0 200,100" /></svg>')).toBe(false);
  });

  test("全部擠在中間（沒有橫跨版面）：不算照資料平均分布", () => {
    expect(
      svgChartOk('<svg><polyline points="60,200 90,0 120,150 150,50" /></svg>'),
    ).toBe(false);
  });

  test("原因要說得出「哪裡不對」：畫面只印這句，不印整段 SVG", () => {
    // 實測 Qwen3.6-35B（medium）的錯法：資料值直接填進 y，圖上下顛倒。
    expect(svgChartIssue('<svg><polyline points="0,10 67,90 133,30 200,70" /></svg>')).toContain("上下顛倒");
    expect(svgChartIssue("我不會畫圖")).toContain("<svg>");
    expect(svgChartIssue('<svg><path d="M0,200 L67,0" /></svg>')).toContain("<polyline>");
    expect(svgChartIssue('<svg><polyline points="0,200 100,0 200,100" /></svg>')).toContain("3 個頂點");
    expect(svgChartIssue('<svg><polyline points="60,200 90,0 120,150 150,50" /></svg>')).toContain("橫跨");
    expect(svgChartIssue('<svg><polyline points="0,200 67,0 133,150 200,50" /></svg>')).toBeNull();
  });

  test("夾帶 script：不只看圖，也順便擋掉不安全內容", () => {
    expect(
      svgChartOk(
        '<svg><script>alert(1)</script><polyline points="0,200 67,0 133,150 200,50" /></svg>',
      ),
    ).toBe(false);
  });
});
