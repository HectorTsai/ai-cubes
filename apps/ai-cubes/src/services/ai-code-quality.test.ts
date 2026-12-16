/**
 * 程式題庫的「答案真的對」：每一題都用一份參考實作跑過所有案例。
 *
 * 這一份不是測模型，是測**題目本身**。案例寫錯（期望值錯、參數錯）不會有任何
 * 錯誤訊息，只會讓每一顆模型都被判「不會寫程式」—— 那種錯最難發現，也最傷。
 *
 * @module
 */

import { describe, expect, test } from "bun:test";
import { runCodeAnswer } from "./ai-code-runner";
import { AI_CODE_QUESTIONS, codeQuestionOf } from "./ai-code-quality";

const REFERENCE: Record<string, string> = {
  reverse:
    "function reverseWords(s) { return s.trim().split(/\\s+/).filter(Boolean).reverse().join(' '); }",
  balanced:
    "function isBalanced(s) { const pairs = { ')': '(', ']': '[', '}': '{' }; const stack = []; for (const ch of s) { if ('([{'.includes(ch)) stack.push(ch); else if (pairs[ch] !== stack.pop()) return false; } return stack.length === 0; }",
  fix:
    "function sumEven(nums) { let total = 0; for (let i = 0; i < nums.length; i += 1) { if (nums[i] % 2 === 0) total += nums[i]; } return total; }",
  debug: `function parseLine(line) {
  const [name, qty, price] = line.split(",");
  return { name, qty: Number(qty), price: Number(price) };
}
function lineTotal(item) {
  return item.qty * item.price;
}
function buildReport(lines) {
  const sum = new Map();
  for (const line of lines) {
    const item = parseLine(line);
    sum.set(item.name, (sum.get(item.name) ?? 0) + lineTotal(item));
  }
  return [...sum.entries()].map(([name, total]) => name + "=" + total.toFixed(2)).sort();
}`,
  duration:
    "function parseDuration(s) { const hours = /(\\d+)h/.exec(s); const minutes = /(\\d+)m/.exec(s); return (hours ? Number(hours[1]) * 60 : 0) + (minutes ? Number(minutes[1]) : 0); }",
};

describe("程式題庫", () => {
  test("每一題都有可執行的案例，而且參考實作全部通過", () => {
    for (const question of AI_CODE_QUESTIONS) {
      expect(question.code).toBeDefined();
      expect(question.code?.cases.length).toBeGreaterThanOrEqual(4);
      const reference = REFERENCE[question.id];
      expect(reference).toBeDefined();
      const run = runCodeAnswer(reference, question.code ?? { entry: "", cases: [] });
      expect({ id: question.id, ok: run.ok, error: run.error }).toEqual({
        id: question.id,
        ok: true,
        error: undefined,
      });
      // 每個案例都要真的比對到（不是「全部跳過」也算過）。
      expect(run.cases.filter((item) => item.ok).length).toBe(question.code?.cases.length ?? 0);
    }
  });

  test("修 bug 那一題：原始（錯的）版本會被判失敗", () => {
    const question = codeQuestionOf("fix");
    expect(question?.code).toBeDefined();
    const buggy =
      "function sumEven(nums) { let total = 0; for (let i = 0; i < nums.length; i += 1) { if (nums[i] % 2 === 1) total += nums[i]; } return total; }";
    const run = runCodeAnswer(buggy, question?.code ?? { entry: "", cases: [] });
    expect(run.ok).toBe(false);
    // 錯的版本在 [1,2,3,4] 得到 4：失敗案例要說得出「拿到什麼」。
    expect(run.cases[0]?.ok).toBe(false);
    expect(run.cases[0]?.got).toBe("4");
  });

  test("除錯那一題：原版本與「只照症狀治療」的版本都會失敗", () => {
    const question = codeQuestionOf("debug");
    expect(question?.code).toBeDefined();
    const spec = question?.code ?? { entry: "", cases: [] };
    const original = `const totals = new Map();

function parseLine(line) {
  const [name, qty, price] = line.split(",");
  return { name, qty: Number(qty), price: Number(price) };
}

function lineTotal(item) {
  if (!totals.has(item.name)) totals.set(item.name, item.qty * item.price);
  return totals.get(item.name);
}

function buildReport(lines) {
  const sum = new Map();
  for (const line of lines) {
    const item = parseLine(line);
    sum.set(item.name, (sum.get(item.name) ?? 0) + lineTotal(item));
  }
  return [...sum.entries()].map(([name, total]) => name + "=" + total.toFixed(2)).sort();
}`;
    // 原版本：案例 1（單行）是對的，症狀只在「同名商品出現兩次」時冒出來。
    const bad = runCodeAnswer(original, spec);
    expect(bad.ok).toBe(false);
    expect(bad.cases[0]?.ok).toBe(true);
    expect(bad.cases[1]?.ok).toBe(false);
    expect(bad.cases[1]?.got).toBe('["apple=12.00"]');

    // 只照症狀治療（`lineTotal` 改成累加，`buildReport` 又加一次）→ 從少算變多算。
    // 這是實測會出現的錯法（Ornith 關思考），把它鎖在測試裡：改壞了要看得出來。
    const treated = original
      .replace(
        "if (!totals.has(item.name)) totals.set(item.name, item.qty * item.price);",
        "if (!totals.has(item.name)) totals.set(item.name, 0);\n  totals.set(item.name, totals.get(item.name) + item.qty * item.price);",
      )
      .replace("function buildReport(lines) {", "function buildReport(lines) {\n  totals.clear();");
    const wrong = runCodeAnswer(treated, spec);
    expect(wrong.ok).toBe(false);
    expect(wrong.cases[1]?.ok).toBe(false);
    expect(wrong.cases[1]?.got).toBe('["apple=27.00"]');
  });

  test("每題都是慢題（真的產程式碼要時間），而且要模型只輸出程式碼", () => {
    for (const question of AI_CODE_QUESTIONS) {
      expect(question.slow).toBe(true);
      const prompt = question.messages.map((message) => message.content).join("\n");
      expect(prompt).toContain("只輸出");
      expect(prompt).toContain("不要 markdown");
    }
  });

  test("題目 id 不重複；找不到的 id 回 null", () => {
    const ids = AI_CODE_QUESTIONS.map((question) => question.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(codeQuestionOf("nope")).toBeNull();
  });
});
