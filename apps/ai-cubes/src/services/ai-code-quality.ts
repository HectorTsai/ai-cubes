/**
 * 「程式測試」（`kind: code`）的題庫：給**寫程式的模型**另外一份考卷。
 *
 * ## 為什麼要另外一份，而不是沿用 chat 的「寫程式」那一題
 *
 * chat 題庫裡只有一題程式題（`reverseWords`），而且它跟算數、看圖混在同一份
 * 分數裡：一顆模型可能聊天很會、寫程式很爛，兩件事加總成一個 8/11，挑程式模型
 * 時完全看不出來。程式碼插槽要的是「產生的程式碼真的跑得起來」，所以這裡是
 * **每題都真的執行**（`runCodeAnswer()`），分數只屬於這一種能力。
 *
 * ## 為什麼是這五題
 *
 * 五題各自量一種寫程式的能力，而且都有客觀答案（逐案例比對，不看程式碼順不
 * 順眼）：
 *
 * 1. **字串反轉**（`reverseWords`）：基本字串處理＋邊界（前後空白）。
 * 2. **括號配對**（`isBalanced`）：堆疊與巢狀，回傳布林值。
 * 3. **修 bug**（`sumEven`）：題目先給一段錯的程式，要模型讀懂再改對 ——
 *    這才是 agent／程式碼插槽每天做的事，不是從零寫一個函式。
 * 4. **除錯（三支函式）**（`debug`，v2.11.14）：三支互相呼叫的函式，**只講症狀**
 *    （「同一顆商品出現兩次時金額會少算」），不指出 bug 在哪一支。前三題都是一
 *    支函式自己對自己負責；這一題要真把呼叫鏈讀完才找得到真因（`lineTotal`
 *    拿商品名稱當快取鍵），而且「照症狀治療」的改法會把少算變成多算。
 *    實測（2026-12-11，`dui-ai` 兩顆 35B）：Ornith 關思考三次都把 `lineTotal`
 *    改成累加、`buildReport` 又加一次，案例從少算變成多算；Qwen4 開與關、
 *    Ornith 開思考都 5/5。這一題量的是「猜對真因」，不是「會不會寫迴圈」。
 * 5. **時間解析**（`parseDuration`）：字串解析＋數字換算（`1h30m` → 90）。
 *
 * 每一題都有 4–5 個案例，其中一定有一個「容易漏掉的邊界」：只寫 3 個基本案例的
 * 話，沒處理邊界的版本也會全過，那等於沒測到「有沒有想清楚」。除錯那一題的邊界
 * 是「同名商品在另一張訂單裡又出現」—— 把快取留在模組層的版本會回上一次的答案。
 *
 * ## 判定門檻
 *
 * 五題全部跑完才判（跟 chat 的「基礎 6 題」同一個理由）：只跑一題（`code:fix`
 * 這種單題步驟）寫進去的是能力，不是整顆模型的判定。
 *
 * @module
 */

import type { AiQualityQuestion } from "./ai-quality";

/**
 * 程式題的門檻：五題是滿分，四題以上就是「適合」、兩到三題「普通」、一題以下
 * 「不適用」。
 *
 * 用比例對齊 chat 的基礎題（5/6 適合、≤2 不適合）：80% 適合、20% 以下不適用。
 */
export const AI_CODE_GOOD_SCORE = 4;

export const AI_CODE_POOR_SCORE = 1;

/** 程式題的題庫（順序就是畫面與步驟的順序）。 */
export const AI_CODE_QUESTIONS: readonly AiQualityQuestion[] = [
  {
    id: "reverse",
    label: "字串反轉",
    hint: "reverseWords（真的執行 4 個案例）",
    messages: [
      {
        role: "user",
        content:
          "用 JavaScript 寫一個函式 reverseWords(s)：以空白切開字串成單字、把單字順序反轉、再用單個空白接回去（前後空白要去掉）。只輸出程式碼，不要解釋、不要 markdown 程式碼圍籬。",
      },
    ],
    slow: true,
    // 案例 4 是邊界：沒 trim／沒處理多餘空白的版本只會過前三個。
    code: {
      entry: "reverseWords",
      cases: [
        { args: ["a b c"], expect: "c b a" },
        { args: ["hello world"], expect: "world hello" },
        { args: ["single"], expect: "single" },
        { args: ["  a  b  "], expect: "b a" },
      ],
    },
  },
  {
    id: "balanced",
    label: "括號配對",
    hint: "isBalanced（真的執行 5 個案例）",
    messages: [
      {
        role: "user",
        content:
          '用 JavaScript 寫一個函式 isBalanced(s)：s 只含 ()[]{} 這六種字元，回傳 true 表示括號配對正確（巢狀也要正確）、false 表示不正確。只輸出程式碼，不要解釋、不要 markdown 程式碼圍籬。',
      },
    ],
    slow: true,
    code: {
      entry: "isBalanced",
      cases: [
        { args: ["()[]{}"], expect: true },
        { args: ["(]"], expect: false },
        { args: ["([{}])"], expect: true },
        { args: [""], expect: true },
        // 只有左括號沒有右括號：堆疊沒清空的版本會回 true。
        { args: ["((("], expect: false },
      ],
    },
  },
  {
    id: "fix",
    label: "修 bug",
    hint: "sumEven（給一段錯的，真的執行 4 個案例）",
    messages: [
      {
        role: "user",
        content:
          "下面的函式 sumEven 應該加總陣列裡的所有偶數，但有 bug。修好它，只輸出修好的函式（函式名稱不變），不要解釋、不要 markdown 程式碼圍籬。\n\nfunction sumEven(nums) {\n  let total = 0;\n  for (let i = 0; i < nums.length; i += 1) {\n    if (nums[i] % 2 === 1) total += nums[i];\n  }\n  return total;\n}",
      },
    ],
    slow: true,
    // 原始版本的 bug 是「加奇數」：把它原樣貼回來會在 [1,2,3,4] 得到 4（1+3）。
    code: {
      entry: "sumEven",
      cases: [
        { args: [[1, 2, 3, 4]], expect: 6 },
        { args: [[]], expect: 0 },
        { args: [[2, 4]], expect: 6 },
        { args: [[1, 3]], expect: 0 },
      ],
    },
  },
  {
    id: "debug",
    label: "除錯（三支函式）",
    hint: "buildReport（三支互相呼叫，只講症狀，真的執行 5 個案例）",
    messages: [
      {
        role: "user",
        content: `下面的三個函式一起把訂單行（格式是「名稱,數量,單價」）整理成報表，但有 bug：同一顆商品在訂單裡出現兩次時，報表上那顆商品的金額會少算。請修好它，三個函式名稱與簽名都不變（parseLine(line)、lineTotal(item)、buildReport(lines)；buildReport 回傳字串陣列，每一項是「名稱=金額」，金額固定兩位小數，整個陣列依字串排序）。只輸出修好的程式碼，不要解釋、不要 markdown 程式碼圍籬。

const totals = new Map();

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
}`,
      },
    ],
    slow: true,
    // 原始版本的 bug 是 `lineTotal` 拿商品名稱當快取鍵：同名的第二行會拿回第一行
    // 的金額（案例 2 少算成 12.00）。案例 5 再抓一次「快取留在模組層」——只按名稱
    // 快取的版本在第二張訂單還是回上一張的答案。
    //
    // 「只照症狀治療」的改法也會死在這裡：把 `lineTotal` 改成累加（症狀看起來像
    // 「同名金額沒加起來」），`buildReport` 又加一次就變多算（案例 2 → 27.00）。
    code: {
      entry: "buildReport",
      cases: [
        { args: [["apple,2,3"]], expect: ["apple=6.00"] },
        { args: [["apple,2,3", "apple,5,3"]], expect: ["apple=21.00"] },
        { args: [["pear,1,2", "apple,1,2"]], expect: ["apple=2.00", "pear=2.00"] },
        { args: [["kiwi,3,0.1", "kiwi,1,0.2"]], expect: ["kiwi=0.50"] },
        { args: [["apple,1,2"]], expect: ["apple=2.00"] },
      ],
    },
  },
  {
    id: "duration",
    label: "時間解析",
    hint: "parseDuration（真的執行 4 個案例）",
    messages: [
      {
        role: "user",
        content:
          '用 JavaScript 寫一個函式 parseDuration(s)：s 是像 "1h30m"、"45m"、"2h"、"0h5m" 這樣的字串，回傳總共幾分鐘（數字，例如 "1h30m" 回 90）。只輸出程式碼，不要解釋、不要 markdown 程式碼圍籬。',
      },
    ],
    slow: true,
    code: {
      entry: "parseDuration",
      cases: [
        { args: ["45m"], expect: 45 },
        { args: ["2h"], expect: 120 },
        { args: ["1h15m"], expect: 75 },
        { args: ["0h5m"], expect: 5 },
      ],
    },
  },
];

/** 依 id 找一題（沒有就回 `null`）。 */
export function codeQuestionOf(id: string): AiQualityQuestion | null {
  return AI_CODE_QUESTIONS.find((question) => question.id === id) ?? null;
}
