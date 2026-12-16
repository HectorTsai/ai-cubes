/**
 * 步驟結果 → 分數／metrics 的彙總契約（`summarizeRun()`）。
 *
 * 這支是所有「這顆模型幾分」的來源：畫面顯示、資料庫的 `score`／`total`、
 * 以及後面的判定都吃它。錯的地方通常很安靜：少加一段深入題、看圖沒計入、
 * 決策的中位數算成平均 —— 每一個都會讓結論偏一邊，而不會有任何錯誤訊息。
 */

import { describe, expect, test } from "bun:test";
import { PAGE_TEST_SUITES, summarizeRun } from "./model-test-suites";
import type { RunStepResult } from "./model-test-suites";
import { AI_QUALITY_BASE_QUESTIONS } from "./ai-quality";

function bank(step: string, score: number, total: number, ids: string[]): RunStepResult {
  return {
    step,
    ok: true,
    ms: 1_000,
    quality: {
      score,
      total,
      items: ids.map((id) => ({ id, label: id, ok: true })),
    },
  };
}

describe("summarizeRun", () => {
  test("chat：只跑基礎題就是 5/6；跑完深入要相加（9/11）", () => {
    const base = summarizeRun("chat", [
      { step: "first-token", ok: true, firstTokenMs: 6_200, thinking: true, thinkingTokens: 88 },
      { step: "throughput", ok: true, tokensPerSecond: 57.5, completionTokens: 376 },
      bank("quality", 5, 6, ["a", "b", "c", "d", "e"]),
    ]);
    expect(base.score).toBe(5);
    expect(base.total).toBe(6);
    expect(base.metrics.firstTokenMs).toBe(6_200);
    expect(base.metrics.thinking).toBe(true);
    expect(base.metrics.thinkingTokens).toBe(88);
    expect(base.metrics.tokensPerSecond).toBe(57.5);
    expect(base.metrics.completionTokens).toBe(376);

    const full = summarizeRun("chat", [
      bank("quality", 5, 6, []),
      bank("quality-deep", 4, 5, []),
    ]);
    expect(full.score).toBe(9);
    expect(full.total).toBe(11);
  });

  test("agent：4 題與 6 題都靠同一支加總（不另寫一份）", () => {
    expect(summarizeRun("agent", [bank("agent", 3, 4, [])])).toMatchObject({ score: 3, total: 4 });
    expect(
      summarizeRun("agent", [bank("agent", 3, 4, []), bank("agent-deep", 2, 2, [])]),
    ).toMatchObject({ score: 5, total: 6 });
  });

  test("翻譯：分數就是題庫那一段", () => {
    expect(summarizeRun("translation", [bank("translation", 4, 6, [])])).toMatchObject({
      score: 4,
      total: 6,
    });
  });

  test("嵌入：維度檢查 ＋ 語意檢查一起算（不是只看語意）", () => {
    const summary = summarizeRun("embedding", [
      {
        step: "dimension",
        ok: true,
        dim: 1024,
        textsPerSecond: 1.5,
        checks: [
          { id: "dim-consistent", label: "維度", ok: true },
          { id: "dim-finite", label: "NaN", ok: true },
          { id: "dim-nonzero", label: "零向量", ok: true },
        ],
      },
      {
        step: "quality",
        ok: true,
        checks: [
          { id: "pair-0", label: "貓", ok: true },
          { id: "pair-1", label: "下雨", ok: true },
          { id: "pair-2", label: "貓咪", ok: false },
        ],
      },
    ]);
    expect(summary).toMatchObject({ score: 5, total: 6 });
    expect(summary.metrics.dim).toBe(1024);
    expect(summary.metrics.textsPerSecond).toBe(1.5);
    expect(Array.isArray((summary.details as { checks?: unknown }).checks)).toBe(true);
  });

  test("決策：中位數用三題的耗時（不是平均），有一題失敗就少一分", () => {
    const summary = summarizeRun("decision", [
      { step: "warmup", ok: true, ms: 9_000 },
      { step: "noul", ok: true, ms: 1_000, answer: "機率 0.97" },
      { step: "choice", ok: true, ms: 3_000, answer: "蘋果（機率 0.91）" },
      { step: "score", ok: false, ms: 2_000, message: "端點回 500" },
    ]);
    expect(summary).toMatchObject({ score: 2, total: 3 });
    // 三題（含失敗那一題）的耗時中位數：1000、2000、3000 → 2000。
    expect(summary.metrics.medianMs).toBe(2_000);
    // 暖機不算（9000 ms 不能混進來）。
    expect(summary.metrics.medianMs).toBeLessThan(9_000);
  });

  test("看圖：狀態單獨留一欄（不是分數的一部分），沒量到是 null 不是 false", () => {
    const withVision = (state: string) =>
      summarizeRun("chat", [
        {
          step: "quality",
          ok: true,
          quality: {
            score: 3,
            total: 3,
            items: [{ id: "vision", label: "看圖", ok: state === "ok" }],
            vision: { state },
          },
        },
      ]);

    // 答對：看得懂。
    expect(withVision("ok").vision).toBe("ok");
    // 看得到、答錯。
    expect(withVision("wrong").vision).toBe("wrong");
    // 端點不收圖（舊資料的第三種狀態）：對使用者就是不會，記成 wrong。
    expect(withVision("unsupported").vision).toBe("wrong");
    // 不認得的值不進 DB（收成 null）。
    expect(withVision("maybe").vision).toBeNull();
    // 沒跑看圖題＝沒量到，不是「不適合」。
    expect(summarizeRun("chat", [bank("quality", 5, 6, [])]).vision).toBeNull();
    // agent 題庫沒有看圖題：不該從別的地方借一個結論來填。
    expect(summarizeRun("agent", [bank("agent", 3, 4, [])]).vision).toBeNull();
  });

  test("看圖的細節留在 details 裡（答案與錯誤原因都查得到）", () => {
    const summary = summarizeRun("chat", [
      {
        step: "quality",
        ok: true,
        quality: {
          score: 4,
          total: 5,
          items: [{ id: "vision", label: "看圖", ok: false, error: "HTTP 500 image input is not supported" }],
          vision: { state: "unsupported", error: "HTTP 500 image input is not supported" },
        },
      },
    ]);
    const vision = (summary.details as { vision?: { state?: string; error?: string } }).vision;
    expect(vision?.state).toBe("unsupported");
    expect(vision?.error).toContain("image input is not supported");
  });

  test("能力：題目換算成一項一項（算數三題全過才是會、兩題過是部分）", () => {
    const summary = summarizeRun("chat", [
      {
        step: "quality",
        ok: true,
        quality: {
          score: 5,
          total: 8,
          items: [
            { id: "math", label: "多步算術", ok: true },
            { id: "prime", label: "質數計數", ok: true },
            { id: "multiply", label: "三位數乘法", ok: true },
            { id: "logic", label: "邏輯", ok: false },
            { id: "tool", label: "工具選擇", ok: true },
            { id: "svg", label: "畫圖（SVG）", ok: true },
            { id: "code", label: "寫程式", ok: false },
          ],
          vision: { state: "unsupported" },
        },
      },
    ]);
    expect(summary.capabilities.math).toBe("ok");
    expect(summary.capabilities.logic).toBe("fail");
    expect(summary.capabilities.draw).toBe("ok");
    expect(summary.capabilities.vision).toBe("fail");
    // 沒量到的不會變成 fail —— 沒測不是不會。
    expect(summary.capabilities.embedding).toBeUndefined();
    expect(summary.capabilities["audio-in"]).toBeUndefined();
  });

  test("能力：算數只過一題是「部分」，不是「會」", () => {
    const summary = summarizeRun("chat", [
      {
        step: "quality",
        ok: true,
        quality: {
          score: 1,
          total: 3,
          items: [
            { id: "math", label: "多步算術", ok: true },
            { id: "prime", label: "質數計數", ok: false },
            { id: "multiply", label: "三位數乘法", ok: false },
          ],
        },
      },
    ]);
    expect(summary.capabilities.math).toBe("partial");
  });

  test("能力：agent 題庫換成工具／格式／指令", () => {
    const summary = summarizeRun("agent", [
      {
        step: "agent",
        ok: true,
        quality: {
          score: 2,
          total: 4,
          items: [
            { id: "agent-tool-args", label: "工具參數", ok: true },
            { id: "agent-tool-chain", label: "多步串接", ok: false },
            { id: "agent-structured", label: "結構化輸出", ok: true },
            { id: "agent-instruction", label: "嚴格格式", ok: false },
          ],
        },
      },
    ]);
    expect(summary.capabilities.tools).toBe("partial");
    expect(summary.capabilities.format).toBe("ok");
    expect(summary.capabilities.instruction).toBe("fail");
  });

  test("什麼都沒跑完：分數是 null（不是 0），判定才會是 unknown", () => {
    const summary = summarizeRun("chat", [
      { step: "warmup", ok: true, ms: 500 },
      { step: "capabilities", ok: true, ms: 900 },
    ]);
    expect(summary.score).toBeNull();
    expect(summary.total).toBeNull();
  });
});

describe("PAGE_TEST_SUITES（模型測試頁的一排按鈕）", () => {
  test("基本測試只量推理能力（暖機＋偵測 2 項）：對照表是端點＋模型的屬性，量一次就夠", () => {
    const basic = PAGE_TEST_SUITES.find((suite) => suite.id === "basic");
    expect(basic).toBeDefined();
    expect(basic?.label).toBe("基本測試");
    expect(basic?.steps.map((step) => step.step)).toEqual(["warmup", "capabilities"]);
    // 6 題搬去進階測試：換思考等級重測時不必再等一次偵測（實測中位 35.9 秒）。
    expect(basic?.steps.map((step) => step.step)).not.toContain("quality:math");
  });

  test("進階測試＝暖機＋首字延遲＋生成速度＋基礎 6 題逐題（9 項、不重複、不偵測）", () => {
    const advanced = PAGE_TEST_SUITES.find((suite) => suite.id === "advanced");
    expect(advanced).toBeDefined();
    expect(advanced?.label).toBe("進階測試");
    expect(advanced?.kind).toBe("chat");
    expect(advanced?.steps.map((step) => step.step)).toEqual([
      "warmup",
      "first-token",
      "throughput",
      "quality:math",
      "quality:logic",
      "quality:instruction",
      "quality:format",
      "quality:knowledge",
      "quality:tool",
    ]);
    expect(new Set(advanced?.steps.map((step) => step.step)).size).toBe(9);
    // 不偵測：那一份由「基本測試」量、存在 DB，路由的 capabilityForRun() 會注入。
    expect(advanced?.steps.map((step) => step.step)).not.toContain("capabilities");
  });

  test("「推理測試」併進基本測試了：不再有一顆按鈕跑同一件事", () => {
    expect(PAGE_TEST_SUITES.find((suite) => suite.id === "reasoning")).toBeUndefined();
  });

  test("每一顆鈕都有步驟（上下文測試除外：它只是設計說明）", () => {
    for (const suite of PAGE_TEST_SUITES) {
      expect(suite.label.length).toBeGreaterThan(0);
      expect(suite.hint.length).toBeGreaterThan(0);
      if (suite.planned) {
        expect(suite.steps).toHaveLength(0);
      } else {
        expect(suite.steps.length).toBeGreaterThan(0);
      }
    }
    expect(PAGE_TEST_SUITES.find((suite) => suite.id === "context")?.planned).toBe(true);
  });

  test("程式測試：8 項（暖機＋速度＋5 題程式題），存成 kind code（程式碼插槽挑得到）", () => {
    const code = PAGE_TEST_SUITES.find((suite) => suite.id === "code");
    expect(code).toBeDefined();
    expect(code?.label).toBe("程式測試");
    // 存成 kind code 才進得了「程式碼插槽的模型清單」（modelTestKindOfSlot）。
    expect(code?.kind).toBe("code");
    expect(code?.steps.map((step) => step.step)).toEqual([
      "warmup",
      "first-token",
      "throughput",
      "code:reverse",
      "code:balanced",
      "code:fix",
      "code:debug",
      "code:duration",
    ]);
    // 五題都有題目：不是「深入題還沒定案」的那幾顆鈕。
    expect(code?.depthPending).toBe(false);
    expect(code?.planned).toBeUndefined();
  });

  test("程式測試的分數：五題逐題加總，能力換算成「寫程式」", () => {
    const summary = summarizeRun("code", [
      bank("code:reverse", 1, 1, ["reverse"]),
      bank("code:balanced", 1, 1, ["balanced"]),
      bank("code:fix", 1, 1, ["fix"]),
      {
        step: "code:debug",
        ok: false,
        ms: 1_500,
        quality: {
          score: 0,
          total: 1,
          items: [{ id: "debug", label: "除錯（三支函式）", ok: false }],
        },
      },
      {
        step: "code:duration",
        ok: true,
        ms: 1_200,
        quality: {
          score: 1,
          total: 1,
          items: [{ id: "duration", label: "時間解析", ok: true }],
        },
      },
    ]);
    expect(summary.score).toBe(4);
    expect(summary.total).toBe(5);
    // 五題有兩題以上、沒全過：能力是「部分」，不是「不會」。
    expect(summary.capabilities.code).toBe("partial");
    // 程式題不假造別的能力（算數、看圖是 chat 才量的）。
    expect(summary.capabilities.math).toBeUndefined();
    expect(summary.capabilities.vision).toBeUndefined();
  });

  test("代理測試：速度與能力 + agent 題庫 6 題，存成 kind agent（綁定 agent 插槽時挑得到）", () => {
    const agent = PAGE_TEST_SUITES.find((suite) => suite.id === "agent");
    expect(agent).toBeDefined();
    expect(agent?.label).toBe("代理測試");
    // 存成 kind agent 才進得了「agent 插槽的模型清單」（modelTestKindOfSlot）。
    expect(agent?.kind).toBe("agent");
    expect(agent?.steps.map((step) => step.step)).toEqual([
      "warmup",
      "capabilities",
      "first-token",
      "throughput",
      "agent",
      "agent-deep",
    ]);
    // 深入題已經有題目：不是「深入題還沒定案」的那幾顆鈕，
    // 視窗不可以印那句話，也不可以只跑基礎 4 題（6 題才算完整判定）。
    expect(agent?.depthPending).toBe(false);
    expect(agent?.planned).toBeUndefined();
    expect(agent?.steps.map((step) => step.step)).toContain("agent-deep");
  });

  test("代理測試的題目換算成能力：工具、格式、指令（畫像上就是這三格）", () => {
    const summary = summarizeRun("agent", [
      bank("agent", 4, 4, ["agent-tool-args", "agent-tool-multi", "agent-tool-result", "agent-structured"]),
      bank("agent-deep", 2, 2, ["agent-tool-error", "agent-instruction"]),
    ]);
    expect(summary.score).toBe(6);
    expect(summary.total).toBe(6);
    // 工具三題（參數／多步串接／讀回傳）＋錯誤恢復一題：四題全過才是「會」。
    expect(summary.capabilities.tools).toBe("ok");
    expect(summary.capabilities.format).toBe("ok");
    expect(summary.capabilities.instruction).toBe("ok");
    // 代理題不會假造看圖或算數（那是對話題才量的）。
    expect(summary.capabilities.vision).toBeUndefined();
    expect(summary.capabilities.math).toBeUndefined();
  });

  test("拆成單題跑，加總與一次跑完一樣：5/6、能力逐一換算", () => {
    const steps: RunStepResult[] = AI_QUALITY_BASE_QUESTIONS.map((question) => ({
      step: `quality:${question.id}`,
      ok: true,
      quality: {
        score: question.id === "tool" ? 0 : 1,
        total: 1,
        items: [{ id: question.id, label: question.label, ok: question.id !== "tool" }],
      },
    }));
    const summary = summarizeRun("chat", steps);
    expect(summary.score).toBe(5);
    expect(summary.total).toBe(6);
    expect(summary.capabilities.math).toBe("ok");
    expect(summary.capabilities.tools).toBe("fail");
  });
});
