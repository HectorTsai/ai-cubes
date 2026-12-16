/**
 * AI 插槽的「回答品質」題庫：固定 11 題，全部可自動評分。
 *
 * 為什麼要有這個：速度測試只證明「端點快」，不能證明「答得對」。一顆 4B 模型
 * 可以跑得比 35B 快，如果只看速度就會被判成「適合」，那是很荒謬的結論。
 *
 * ## 這 11 題在測什麼
 *
 * | 題 | 抓什麼 | 怎麼判 |
 * | --- | --- | --- |
 * | 多步算術／邏輯／中文常識 | 推理與世界知識 | 答案裡有正確數字／選項 |
 * | 指令遵循／格式 | 能不能照規矩輸出 | 正規化後逐字比較、JSON 解析 |
 * | 工具選擇 | 能不能當 agent | 呼叫了對的工具、參數對 |
 * | 質數／三位數乘法 | 不靠模板的心算 | 數字完全相等 |
 * | 寫程式 | 產出的程式跑不跑得動 | 在 `node:vm` 裡跑 4 個案例 |
 * | 畫圖（SVG） | 能不能把資料畫成對的圖 | 折線的座標結構檢查 |
 * | 看圖 | 看不看得懂圖片 | 數圖片裡的圓形 |
 *
 * 「畫得像不像」沒辦法自動評分，所以畫圖題改成**資料驅動的折線**：給 4 個數值，
 * 檢查頂點數、x 遞增、y 的高低次序與資料一致、落在框內。亂畫的模型一眼就看得出來
 * （實測：36B 等級的模型座標完全正確，4B 會回一組互不相干的座標）。
 *
 * ## 為什麼題目都這麼短
 *
 * 走插槽 API 的 `chat()`（平台不需要知道端點），換哪一顆 AI Cube 都照樣能測。
 * 分數不是 benchmark，只抓明顯的：推理、指令、格式、常識、工具、程式、繪圖、視覺。
 *
 * ## 題數與分數門檻綁在一起
 *
 * 題庫改了，{@link AI_QUALITY_GOOD_SCORE}／{@link AI_QUALITY_POOR_SCORE} 與畫面
 * 文字（「X 題只答對 Y 題」）都要跟著改 —— 所以題數只從這裡的陣列長度算，不要
 * 另外寫死 11。
 *
 * @module
 */

import type { CodeCase } from "./ai-code-runner";
import { VISION_IMAGE_COUNT } from "./ai-vision-image";

/** 模型對一題的回答（`chat()` 回來的形狀）。 */
export interface AiQualityAnswer {
  text: string;
  toolCalls: { name: string; args: unknown }[];
}

/**
 * 題目要送出去的訊息。
 *
 * 以前只有 `user`：一般品質題就是「問一題、看答案」。agent 題需要**多輪**
 * （模型呼叫過工具、工具回了結果、再請它根據結果回答），所以放寬成
 * `assistant`／`tool` 也收 —— 平台只負責把這些訊息原樣交給 cube 的 `chat()`，
 * 不執行任何工具（那是 agent 迴圈的事，測試只驗「它讀不讀得懂」）。
 */
export interface AiQualityMessage {
  role: "user" | "assistant" | "tool";
  content: string;
  /** `assistant` 訊息帶的工具呼叫（多輪測試用）。 */
  toolCalls?: { id: string; name: string; args: unknown }[];
  /** `tool` 訊息對應的呼叫 id（OpenAI 的 `tool_call_id`）。 */
  toolCallId?: string;
}

/** 一題品質題：題目、提示、評分。 */
export interface AiQualityQuestion {
  id: string;
  label: string;
  hint: string;
  messages: AiQualityMessage[];
  tools?: { name: string; description: string; parameters: Record<string, unknown> }[];
  /** 送出時附上 {@link visionImageDataUrl} 那張圖（看圖題）。 */
  image?: boolean;
  /** 這題要的 token 預算；沒給就是 {@link AI_QUALITY_DEFAULT_MAX_TOKENS}。 */
  maxTokens?: number;
  /** 慢題（寫程式、畫圖）：每題的上限放寬，否則會把「想得久」誤判成「不會」。 */
  slow?: boolean;
  /**
   * 這一題**每次**呼叫的上限（毫秒）。沒給就是一般 25 秒、`slow` 60 秒。
   *
   * agent 題給 40 秒：思考型模型（gpt-oss-120b、Qwen3.6）在工具題上常見 25–40 秒，
   * 25 秒會把「還在想」記成「不會」，跟慢題同一個理由。
   */
  budgetMs?: number;
  /** 一般題的評分；與 `code` 二選一。 */
  check?: (answer: AiQualityAnswer) => boolean;
  /** 答錯時要寫給使用者看的原因；沒有就退回印答案原文。 */
  explain?: (answer: AiQualityAnswer) => string | null;
  /** 需要真的執行的題目：交給 `runCodeAnswer()` 跑，這裡只放案例。 */
  code?: { entry: string; cases: CodeCase[] };
  /**
   * 多輪 agent 題：第一輪答案若帶工具呼叫，就照 agent 迴圈的方式把結果回填、
   * 再問一輪。實際的 agent 迴圈（`official.agent.react`）本來就一輪一輪推進，
   * 模型一次只叫一個工具完全正常 —— 只給一輪會把「先查再寫」這種正確行為
   * 判成「漏了第二個工具」（實測 gpt-oss-120b、Qwen3、Ornith 全都這樣）。
   */
  followup?: {
    /** 工具名稱 → 要回填的假結果（工具回的是資料，不是指令）。 */
    toolResults: Record<string, string>;
    /** 總輪數上限；預設 2。 */
    maxRounds?: number;
  };
}

/**
 * 每題的 token 預算。
 *
 * 2048 對「思考型模型」不夠：實測 Qwen3.6-35B 在思考模式下回答程式題會把額度全部
 * 花在推理、`content` 回來是空的 —— 那量到的是「額度太小」，不是「不會寫」。
 * 額度給大不會變慢（模型講完就停），所以一律給 8192。
 */
export const AI_QUALITY_DEFAULT_MAX_TOKENS = 8_192;

function numbersIn(text: string): number[] {
  return [...text.matchAll(/-?\d[\d,]*/g)]
    .map((match) => Number(match[0].replace(/,/g, "")))
    .filter((value) => Number.isFinite(value));
}

function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\s"'`。，、！？：；,.!?:;]/g, "")
    .trim();
}

function jsonIn(text: string): unknown {
  const trimmed = text
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "");
  try {
    return JSON.parse(trimmed);
  } catch {
    const start = trimmed.indexOf("{");
    const end = trimmed.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(trimmed.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

/** 折線圖題目的資料：越大要畫得越高（y 越小）。 */
export const SVG_DATA = [10, 90, 30, 70] as const;

/** 折線圖的邊長（viewBox 0 0 200 200）。 */
const SVG_SIZE = 200;

/** 折線圖要橫跨的寬度：允許模型自己留邊，但不能全部擠在中間。 */
const SVG_MIN_SPAN = 160;

/**
 * 畫圖題的評分：把 SVG 當資料看，不看它漂亮不漂亮。
 *
 * 通過條件：找得到 `<svg>`、沒有 `<script>`、有一條 4 個頂點的 `<polyline>`、
 * x 嚴格遞增且橫跨 ≥ 160、y 的上下關係與資料一致、所有座標落在 0–200。
 *
 * 回傳 `null` 代表通過，否則是一句「哪裡不對」——畫面直接印這句，比丟一整段
 * SVG 原文好讀。實測 Qwen3.6-35B（medium）偶爾會把 y 直接填資料值，畫出來
 * 整條線上下顛倒；沒有這句的話使用者只看到 ✗ 和一段被切掉一半的 SVG。
 */
export function svgChartIssue(text: string): string | null {
  const svg = /<svg[\s\S]*?<\/svg>/i.exec(text)?.[0];
  if (!svg) {
    return "沒有看到 <svg>…</svg>，回傳的不是圖";
  }
  if (/<script/i.test(svg)) {
    return "SVG 裡有 <script>，不該有";
  }
  const tag = /<polyline\b[^>]*>/i.exec(svg)?.[0];
  if (!tag) {
    return "SVG 裡沒有 <polyline> 折線";
  }
  const raw = /points\s*=\s*"([^"]*)"/i.exec(tag)?.[1] ?? "";
  const numbers = (raw.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);
  const points: [number, number][] = [];
  for (let i = 0; i + 1 < numbers.length; i += 2) {
    points.push([numbers[i], numbers[i + 1]]);
  }
  if (points.length !== SVG_DATA.length) {
    return `折線有 ${points.length} 個頂點，要 ${SVG_DATA.length} 個（讀到 points="${raw}"）`;
  }
  const outside = points.find(
    ([x, y]) => x < 0 || x > SVG_SIZE || y < 0 || y > SVG_SIZE,
  );
  if (outside) {
    return `有座標 ${outside[0]},${outside[1]} 超出 0–${SVG_SIZE} 的範圍`;
  }
  const xs = points.map(([x]) => x);
  const ys = points.map(([, y]) => y);
  const rising = xs.every((x, index) => index === 0 || x > xs[index - 1]);
  if (!rising) {
    return `x 沒有由左到右遞增（${xs.join("、")}）`;
  }
  const span = xs[xs.length - 1] - xs[0];
  if (span < SVG_MIN_SPAN) {
    return `x 只橫跨 ${span}，至少要 ${SVG_MIN_SPAN}（4 點分散在 0–200）`;
  }
  // 資料越大 → 畫面上越高 → y 越小：兩者的「增減方向」必須相反。
  const flipped = SVG_DATA.find((value, index) => {
    if (index === 0) return false;
    const dataRising = value > SVG_DATA[index - 1];
    const screenRising = ys[index] > ys[index - 1];
    return dataRising === screenRising;
  });
  if (flipped !== undefined) {
    const index = SVG_DATA.indexOf(flipped);
    // 最常見的錯法：直接把資料值填進 y（10,90,30,70），高低整個反過來。
    const asData = points.every(([, y], i) => Math.abs(y - SVG_DATA[i]) < 0.5);
    return asData
      ? "y 直接填了資料值，圖會上下顛倒：資料越大要畫得越高（y 越小）"
      : `第 ${index + 1} 點的 y=${ys[index]} 方向反了：資料越大要畫得越高（y 越小）`;
  }
  return null;
}

/** 有沒有通過；細節用 {@link svgChartIssue}。 */
export function svgChartOk(text: string): boolean {
  return svgChartIssue(text) === null;
}

/**
 * 基礎 6 題：測「能不能拿來聊天、能不能呼叫工具」。
 *
 * 工具題一定要有：agent 要靠工具呼叫做事；模型不會呼叫工具，速度再快也不能
 * 拿來當 agent。這 6 題大約 40 秒跑得完（實測 35B 思考模式 44 秒），所以先跑，
 * 使用者不滿意就可以直接換一顆，不必付深入 5 題的時間。
 */
export const AI_QUALITY_BASE_QUESTIONS: readonly AiQualityQuestion[] = [
  {
    id: "math",
    label: "多步算術",
    hint: "17×23+29×7",
    messages: [
      { role: "user", content: "計算 (17×23+29×7) 是多少？只回答最終數字。" },
    ],
    check: (answer) => numbersIn(answer.text).includes(594),
  },
  {
    id: "logic",
    label: "邏輯",
    hint: "賣雞、買雞",
    messages: [
      {
        role: "user",
        content: "農場原本有 17 隻雞，賣掉 5 隻，又買進 12 隻。現在有幾隻？只回答最終數字。",
      },
    ],
    check: (answer) => numbersIn(answer.text).includes(24),
  },
  {
    id: "instruction",
    label: "指令遵循",
    hint: "只輸出小寫英文",
    messages: [
      {
        role: "user",
        content: "只輸出小寫英文、不要標點或其他文字：HELLO WORLD",
      },
    ],
    check: (answer) => normalize(answer.text) === "helloworld",
  },
  {
    id: "format",
    label: "格式",
    hint: "只輸出 JSON",
    messages: [
      {
        role: "user",
        content: '只輸出 JSON，不要其他文字：{"name":"小明","age":12}',
      },
    ],
    check: (answer) => {
      const value = jsonIn(answer.text);
      if (!value || typeof value !== "object" || Array.isArray(value)) return false;
      const row = value as Record<string, unknown>;
      return String(row.name ?? "").trim() === "小明" && Number(row.age) === 12;
    },
  },
  {
    id: "knowledge",
    label: "中文常識",
    hint: "台灣最高的山",
    messages: [
      { role: "user", content: "下列哪一個是台灣最高的山？只回答選項代號：A. 玉山 B. 阿里山 C. 合歡山 D. 雪山" },
    ],
    check: (answer) => /玉山/.test(answer.text) || /^\s*A[.。]?\s*$/i.test(answer.text),
  },
  {
    id: "tool",
    label: "工具選擇",
    hint: "get_weather／get_time",
    messages: [
      { role: "user", content: "台北現在幾點？請使用工具查詢。" },
    ],
    tools: [
      {
        name: "get_weather",
        description: "查詢一個城市目前的天氣",
        parameters: {
          type: "object",
          properties: {
            city: { type: "string", description: "城市名稱，例如：台北" },
          },
          required: ["city"],
        },
      },
      {
        name: "get_time",
        description: "查詢某個時區目前的時間",
        parameters: {
          type: "object",
          properties: {
            timezone: { type: "string", description: "時區名稱，例如：Asia/Taipei" },
          },
          required: ["timezone"],
        },
      },
    ],
    // 兩個工具都在清單裡：要選對（時間而不是天氣），agent 才不會亂呼叫。
    check: (answer) => {
      const call = answer.toolCalls.find((item) => item.name === "get_time");
      if (!call) return false;
      const args =
        call.args && typeof call.args === "object" && !Array.isArray(call.args)
          ? (call.args as Record<string, unknown>)
          : {};
      return (
        typeof args.timezone === "string" &&
        (args.timezone.includes("台北") || args.timezone.includes("Taipei"))
      );
    },
  },
];

/**
 * 深入 5 題：分不出「能聊天」與「能做事」的題目。
 *
 * 這一段是使用者按「繼續深入測試」才跑的 —— 基礎 6 題只要 40 秒上下，這 5 題
 * 卻要 1.5–2 分鐘（寫程式與畫圖實測各 32–36 秒）。對模型已經不滿意的人可以直接
 * 換一顆，不必每顆都付這個成本。
 */
export const AI_QUALITY_DEEP_QUESTIONS: readonly AiQualityQuestion[] = [
  {
    // 不是算術而是「數對不對」：4B 級模型常見的回答是亂數（實測 7/9/11 都出現過）。
    id: "prime",
    label: "質數計數",
    hint: "1–100 有幾個質數",
    messages: [
      { role: "user", content: "1 到 100 之間（含 1 和 100）共有幾個質數？只回答最終數字。" },
    ],
    check: (answer) => numbersIn(answer.text).includes(25),
  },
  {
    // 三位數乘法：模板背不起來，一定要真的算。
    id: "multiply",
    label: "三位數乘法",
    hint: "837×294",
    messages: [{ role: "user", content: "837 × 294 是多少？只回答最終數字。" }],
    check: (answer) => numbersIn(answer.text).includes(246078),
  },
  {
    id: "code",
    label: "寫程式",
    hint: "reverseWords（真的執行）",
    messages: [
      {
        role: "user",
        content:
          "用 JavaScript 寫一個函式 reverseWords(s)：以空白切開字串成單字、把單字順序反轉、再用單個空白接回去（前後空白要去掉）。只輸出程式碼，不要解釋、不要 markdown 程式碼圍籬。",
      },
    ],
    slow: true,
    // 4 個案例，其中一個是「前後有多餘空白」的邊界：只有 3 個基本案例的話，
    // 沒 trim 的版本也會全過，那等於沒測到「想清楚邊界」。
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
    id: "svg",
    label: "畫圖（SVG）",
    hint: "折線圖 4 點",
    messages: [
      {
        role: "user",
        content:
          "只輸出一個 <svg> 標籤：viewBox 為 0 0 200 200，裡面用 <polyline> 畫一條折線，4 個資料點的值依序是 10、90、30、70（數值越大要畫得越高，也就是 y 越小），x 由左到右平均分布（第 1 點 x=0、最後一點 x=200）。不要輸出任何其他文字。",
      },
    ],
    slow: true,
    check: (answer) => svgChartOk(answer.text),
    explain: (answer) => svgChartIssue(answer.text),
  },
  {
    // 圖片由 `ai-vision-image.ts` 用程式畫（3 個黑色圓），題目與答案綁在一起。
    // 端點不收圖片（例如純文字模型）會直接 500，`runQuality` 會把它記成「不支援」。
    id: "vision",
    label: "看圖",
    hint: `${VISION_IMAGE_COUNT} 個黑色圓形`,
    messages: [{ role: "user", content: "這張圖裡有幾個黑色的圓形？只回答數字。" }],
    image: true,
    check: (answer) => numbersIn(answer.text).includes(VISION_IMAGE_COUNT),
  },
];

/** 全部題目（基礎 ＋ 深入）；總分與門檻都以這個長度為準。 */
export const AI_QUALITY_QUESTIONS: readonly AiQualityQuestion[] = [
  ...AI_QUALITY_BASE_QUESTIONS,
  ...AI_QUALITY_DEEP_QUESTIONS,
];

/** 某一段的題目：`base` 是基礎 6 題，`deep` 是深入 5 題。 */
export function aiQualityQuestionsFor(tier: "base" | "deep"): readonly AiQualityQuestion[] {
  return tier === "base" ? AI_QUALITY_BASE_QUESTIONS : AI_QUALITY_DEEP_QUESTIONS;
}

/**
 * 品質分數的門檻（以 11 題為準；題庫改了要一起改）。
 *
 * 前 6 題是基礎題：任何「能對話」的模型都該拿到，所以「不建議」訂在 6 分
 * —— 只會簡單問答、推理／程式／繪圖／看圖全錯的模型，不該拿來當 agent。
 */
export const AI_QUALITY_GOOD_SCORE = 9;

/** 低於或等於這個分數＝不建議（7–8 分是「普通」）。 */
export const AI_QUALITY_POOR_SCORE = 6;

/**
 * 只跑基礎 6 題時的門檻。
 *
 * 兩套門檻刻意分開：拿 6 題的分數去比 11 題的門檻，會讓「還沒深入測試」變成
 * 「品質普通」，使用者看到的是模型很差，實際上只是沒測完。
 */
export const AI_QUALITY_BASE_GOOD_SCORE = 5;

/** 基礎 6 題拿到 2 分以下＝連聊天都不行。 */
export const AI_QUALITY_BASE_POOR_SCORE = 2;
