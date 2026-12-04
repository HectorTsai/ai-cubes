/**
 * 「寫程式」題目的評分：**真的把模型寫的程式跑起來**。
 *
 * ## 為什麼要執行，而不是看程式碼順不順眼
 *
 * 「這段程式看起來很像對的」是最沒有價值的判定 —— 小模型最典型的失敗就是
 * 回一段結構漂亮、但執行起來答案錯（或多打一個空格）的程式。品質題庫裡每一題都
 * 要有客觀答案，所以這一題的答案就是「4 個案例跑過幾個」。
 *
 * ## 沙箱到什麼程度（誠實說明）
 *
 * 用 `node:vm` 開一個空 context：沒有 `require`、沒有 `process`、沒有網路，關掉
 * `codeGeneration` 的 `strings`／`wasm`，每個案例另外加 1 秒上限（擋掉無窮迴圈）。
 *
 * **實測（Bun 1.4.4）這裡擋不住 `Function` 的間接取得**：
 * `this.constructor.constructor('return process')()` 仍然拿得到 `process` ——
 * 這是 `node:vm` 不是安全邊界的老問題。所以另外加一層**原始碼檢查**：出現
 * `constructor`／`Function`／`eval`／`import(`／`require`／`process`／`globalThis`
 * 就直接判失敗（正常的字串／陣列運算完全不需要這些）。這是「盡量擋」不是保證；
 * 要真正的隔離得開子行程，這裡沒有做。
 *
 * 風險評估：執行的程式碼來自使用者自己安裝的模型，不是網路上不認識的人。
 *
 * @module
 */

import vm from "node:vm";

/** 一個測試案例：叫什麼、給什麼參數、應該回什麼。 */
export interface CodeCase {
  args: unknown[];
  expect: unknown;
}

/** 一個案例的結果（`input`／`got` 都已經是 JSON 字串，直接畫在畫面上）。 */
export interface CodeCaseResult {
  ok: boolean;
  input: string;
  got: string;
}

/** 整題的結果。 */
export interface CodeRunResult {
  /** 全部案例都過才算過。 */
  ok: boolean;
  /** 每個案例的結果（順序同題目定義）。 */
  cases: CodeCaseResult[];
  /** 沒跑起來的原因（語法錯誤、沒定義函式、跑太久…）。 */
  error?: string;
}

/** 一個案例的執行上限：正常的字串／陣列運算連 1 毫秒都用不到。 */
const CASE_TIMEOUT_MS = 1_000;

/**
 * 出現在答案裡就**不執行**的構造。
 *
 * `vm` 不是安全邊界（見檔頭），所以這幾個字當成硬拒絕：正常的字串／陣列運算一個
 * 都不需要，會用到它們的答案本來就不是在解這題。
 */
const FORBIDDEN = [
  "constructor",
  "Function",
  "eval(",
  "import(",
  "require(",
  "process",
  "globalThis",
  "WebAssembly",
];

/** 找到第一個禁止的構造（沒有就回 null）。 */
function forbiddenIn(source: string): string | null {
  return FORBIDDEN.find((word) => source.includes(word)) ?? null;
}

/**
 * 去掉 markdown 程式碼圍籬。
 *
 * 題目已經寫「只輸出程式碼」，但模型還是常常包一層 ```js —— 那是格式偏好，不是
 * 能力問題，不該因為多三個反引號就判它不會寫程式。
 */
export function stripCodeFence(text: string): string {
  const fence = /```(?:js|javascript|ts|typescript)?\s*\n?([\s\S]*?)```/i.exec(text);
  return (fence ? fence[1] : text).trim();
}

function show(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

/**
 * 跑一段模型給的程式碼，逐案例回報。
 *
 * 呼叫端只在意 `ok`；`cases` 是給人看的（哪一個案例錯、錯成什麼）。
 */
export function runCodeAnswer(
  text: string,
  spec: { entry: string; cases: CodeCase[] },
  timeoutMs = CASE_TIMEOUT_MS,
): CodeRunResult {
  const source = stripCodeFence(text);
  const results: CodeCaseResult[] = [];
  if (!source) {
    return { ok: false, cases: results, error: "模型沒有回任何程式碼" };
  }
  const forbidden = forbiddenIn(source);
  if (forbidden) {
    return { ok: false, cases: results, error: `程式碼含不該出現的構造（${forbidden}），沒有執行` };
  }

  const context = vm.createContext(
    {},
    { codeGeneration: { strings: false, wasm: false } },
  );
  try {
    // 只做「載入」；不給 1 秒上限是因為載入本身可能有迴圈 —— 一樣要擋。
    new vm.Script(source, { filename: "answer.js" }).runInContext(context, {
      timeout: timeoutMs,
    });
  } catch (error) {
    return { ok: false, cases: results, error: `程式碼載入失敗：${messageOf(error)}` };
  }

  // 只接受「有定義題目要求的函式」的答案：回一段 IIFE 或 console.log 不算。
  let defined = false;
  try {
    defined =
      new vm.Script(`typeof ${spec.entry} === "function"`).runInContext(context) === true;
  } catch {
    defined = false;
  }
  if (!defined) {
    return { ok: false, cases: results, error: `沒有定義 ${spec.entry} 函式` };
  }

  // 案例用「在 context 裡執行一行呼叫」的方式跑，逾時才有意義：直接從外面呼叫
  // 取回的函式，`timeout` 攔不到它裡面的無窮迴圈。
  const call = new vm.Script(`__result = ${spec.entry}(...__args)`);
  const sandbox = context as unknown as { __args: unknown[]; __result: unknown };
  for (const testCase of spec.cases) {
    const input = show(testCase.args);
    let got: unknown;
    try {
      sandbox.__args = testCase.args;
      sandbox.__result = undefined;
      call.runInContext(context, { timeout: timeoutMs });
      got = sandbox.__result;
    } catch (error) {
      results.push({ ok: false, input, got: `丟出例外：${messageOf(error)}` });
      continue;
    }
    results.push({ ok: show(got) === show(testCase.expect), input, got: show(got) });
  }
  return { ok: results.every((item) => item.ok), cases: results };
}

function messageOf(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  const text = String(error ?? "").trim();
  return text || "沒有回報原因";
}
