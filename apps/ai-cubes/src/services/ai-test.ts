/**
 * AI 插槽的「測試」：暖機、量首字延遲、量生成速度，逐次回報。
 *
 * ## 為什麼不是 `probe()`
 *
 * 「測試連線」是 cube 的 `probe(ctx)`：送 `max_tokens: 1`，只證明「端點通、金鑰對、
 * 模型名沒錯」。那件事很重要，但它**不回答使用者真正的問題**：「這個模型用來聊天，
 * 會不會等到以為當機？」
 *
 * 一般 AI 模型（尤其本機或思考模式）最大的問題不是連不上，而是慢：端點回了 200，
 * 但第一個字要等十幾秒，或一口氣吐出 3 個 token/秒。`probe()` 的 1 個 token 量不到
 * 這件事，所以這裡用**真的串流一次**來量：
 *
 *   warmup（暖機）→ first-token（首字延遲）→ throughput（生成速度）
 *
 * 暖機不列入判定（第一次呼叫可能要載入權重）。跟決策模型測試一樣，切成幾次小請求
 * 由前端依序送出，畫面才能邊跑邊說「現在在測什麼」。
 *
 * ## 平台不碰端點
 *
 * 這三步只呼叫那顆 cube 的 `chat()`／`stream()`（插槽 API：`/api/ai-slot/*`，
 * 見 `packages/shared/src/slot-api.ts`）。端點路徑、金鑰、`extraBody` 全由 cube
 * 自己處理 —— 平台連「模型叫什麼名字」都不必知道。
 *
 * ## 速度怎麼判定
 *
 * 兩個數字各自有門檻（{@link AI_TEST_SLOW_FIRST_TOKEN_MS}、
 * {@link AI_TEST_SLOW_TOKENS_PER_SECOND}），任何一個太慢就判定「不適合」。判定寫在
 * 前端（`views/ai-test.ts`），門檻值由這裡提供，兩邊不會各說各話。
 *
 * @module
 */

import { loadCubeModule } from "@aicubes/cube-loader";
import type { CubeModule } from "@aicubes/cube-sdk";
import type { InstallationView } from "@aicubes/kernel";
import { normalizeReasoningLevel } from "@aicubes/shared";
import type { Deps } from "../config";
import { decodeCubeSettings } from "./cube-runtime";
import { runCodeAnswer } from "./ai-code-runner";
import {
  AI_QUALITY_DEFAULT_MAX_TOKENS,
  aiQualityQuestionsFor,
  type AiQualityAnswer,
  type AiQualityQuestion,
} from "./ai-quality";
import { visionImageDataUrl } from "./ai-vision-image";

/** 測試的步驟順序：暖機不列入速度判定；能力與品質是另外兩塊。 */
export const AI_TEST_STEPS = [
  "warmup",
  "capabilities",
  "first-token",
  "throughput",
  "quality",
  "quality-deep",
] as const;

export type AiTestStep = (typeof AI_TEST_STEPS)[number];

/**
 * 首字延遲超過這個值（毫秒）就判定太慢。
 *
 * 5 秒是「送出訊息後、畫面上什麼都沒有」的上限：再久使用者就會開始懷疑是不是壞了。
 * 思考模式（reasoning）的模型常見 9 秒以上才吐出第一個字 —— 那正是這個測試要抓的。
 */
export const AI_TEST_SLOW_FIRST_TOKEN_MS = 5_000;

/** 偏慢的門檻（首字）：超過這個值就是橘字「可以用，但偏慢」。 */
export const AI_TEST_WARN_FIRST_TOKEN_MS = 2_500;

/** 生成速度低於這個值（token/秒）就判定太慢。 */
export const AI_TEST_SLOW_TOKENS_PER_SECOND = 10;

/** 偏慢的門檻（生成速度）：低於這個值就是橘字。 */
export const AI_TEST_WARN_TOKENS_PER_SECOND = 25;

/**
 * 判斷「思考型模型」的最小量體：回報的 token 少於這個數就不判思考。
 *
 * 思考的 token 數是用「回報總數 − 答案大約幾個 token」**估**的（端點不一定回
 * `reasoning_tokens`，cube 的 `done` 只有 `completionTokens`）。二十幾個 token
 * 的短答案，估算誤差就足以翻盤，所以量體不夠大時寧可不判。
 */
export const AI_TEST_THINKING_MIN_TOKENS = 64;

/** 思考 token 佔回報總數的比例門檻：超過一半才算「主要在思考」。 */
export const AI_TEST_THINKING_SHARE = 0.5;

/**
 * 思考型模型的紅色上限：首字超過這個時間，連思考都太久。
 *
 * 思考型模型首字 6 秒是常態（想的比說的多），拿 5 秒門檻判它只會得到「不建議用」
 * ——那是在懲罰模型的設計，不是在測端點。但想到 30 秒還沒開始回答，就真的不能用了。
 */
export const AI_TEST_SLOW_THINKING_FIRST_TOKEN_MS = 30_000;

/** 每一步給人看的名稱（畫面與錯誤訊息共用）。 */
export const AI_TEST_STEP_LABELS: Record<AiTestStep, string> = {
  warmup: "暖機",
  capabilities: "推理能力",
  "first-token": "首字延遲",
  throughput: "生成速度",
  quality: "回答品質（基礎）",
  "quality-deep": "深入測試",
};

/** 每一步的說明：為什麼要測這一步。 */
export const AI_TEST_STEP_HINTS: Record<AiTestStep, string> = {
  warmup: "第一步先把模型叫醒（可能要載入權重），不列入速度判斷",
  capabilities: "判斷是不是推理模型、能不能關、有沒有分級（送 8 個小請求）",
  "first-token": "串流送一題，量「送出到看到第一個字」要多久",
  throughput: "請它數到 40，量每秒產生幾個 token",
  quality: "基礎 6 題：算術、邏輯、指令、JSON、常識、工具呼叫（約 40 秒）",
  "quality-deep":
    "深入 5 題：質數、乘法、寫程式（真的執行）、SVG 繪圖、看圖（約 1.5–2 分鐘，可以不做）",
};

/** 一次測試的結果（一步一個回應，前端依序串起來）。 */
export interface AiTestOutcome {
  ok: boolean;
  step: AiTestStep;
  /** 這一步給人看的名稱（畫面直接顯示，不必再對照一次）。 */
  label: string;
  /** 這一步花了多少毫秒（含端點往返；逾時就是逾時的上限）。 */
  ms: number;
  /** 成功時的一句話；失敗時是原因。 */
  message: string;
  /** 第一個字出現的毫秒數（`first-token`／`throughput`；暖機沒有）。 */
  firstTokenMs?: number;
  /**
   * 生成速度（只有 `throughput`；量不到就不給，畫面才不會拿 0 去判太慢）。
   *
   * 全部都在思考、一個答案字都沒出來時**照樣給**：那量的是思考的 token 速度，
   * 不給會讓畫面說「沒有量到」，但使用者明明在同一列看到秒數。
   */
  tokensPerSecond?: number;
  /** 這次產生了幾個 token（cube 的 `usage`，端點沒給就用估的）。 */
  completionTokens?: number;
  /**
   * 估算出來「不是答案」的 token 數。
   *
   * 思考型模型的回答前面會有一大段推理（`reasoning_content`），cube 只挑
   * `content` 往外丟，所以畫面看到的「首字延遲」其實是「思考跑完的時間」。有這個
   * 數字，畫面才能說「這 6 秒是在想，不是端點慢」。
   */
  thinkingTokens?: number;
  /** 這一步的等待主要來自思考（不是端點慢）。 */
  thinking?: boolean;
  /** 回覆摘要（截短；證明「真的有回答」，不是只通了 TCP）。 */
  answer?: string;
  /** 能力偵測的完整結果（`capabilities` 步驟；由 AI Cube 產生）。 */
  profile?: unknown;
  /** 能力的一句話摘要（畫面直接顯示）。 */
  summary?: string[];
  /** 能力偵測建議的預設推理強度。 */
  recommendedDefault?: string;
  /** 品質結果（`quality` 步驟）。 */
  quality?: {
    score: number;
    total: number;
    items: {
      id: string;
      label: string;
      ok: boolean;
      answer?: string;
      error?: string;
      ms: number;
    }[];
    /**
     * 看圖能力（`quality` 步驟順便量）。
     *
     * `ok`：答對了；`wrong`：端點收圖但答錯（或逾時）；`unsupported`：端點直接
     * 拒絕圖片輸入（純文字模型，例如實測的 GLM-4.7-Flash 回 500 `image input is
     * not supported`）。存檔時會寫進 `_capabilities.platform.vision`，設定畫面才
     * 能顯示「看不看得懂圖片」。
     */
    vision?: {
      state: "ok" | "wrong" | "unsupported";
      answer?: string;
      error?: string;
    };
  };
}

/** 暖機用的請求：最短的一句話，只為了把模型載進來。 */
const WARMUP_REQUEST = {
  messages: [{ role: "user", content: "ping" }],
  maxTokens: 1,
  temperature: 0,
};

/**
 * 量首字延遲的題目。
 *
 * 刻意**短、有明確答案**：測的是「多快開始回」，不是模型多聰明。`maxTokens` 給
 * 1024 是留給思考模式的前置 —— 思考的 token 也算在 `max_tokens` 裡，給 64 會出現
 * 「模型把額度全花在思考、一個字都沒回」，那量到的是「額度太小」，不是「有多慢」。
 */
const FIRST_TOKEN_REQUEST = {
  messages: [{ role: "user", content: "用一句話回答：水的沸點大約是幾度？" }],
  maxTokens: 1024,
  temperature: 0,
};

/**
 * 量生成速度的題目：答案長度固定、格式明確。
 *
 * 「數到 40」大約 80–160 個 token —— 夠長到量得出速度（一兩個 token 的誤差太大），
 * 又短到不會讓慢模型在測試裡跑一分鐘。`maxTokens` 一樣留給思考模式（見上）。
 */
const THROUGHPUT_REQUEST = {
  messages: [{ role: "user", content: "請從 1 數到 40：用阿拉伯數字、以逗號分隔，不要加其他文字。" }],
  maxTokens: 1024,
  temperature: 0,
};

function messageOf(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  const text = String(error ?? "").trim();
  return text || "測試沒有回報原因";
}

/**
 * 品質步驟的總預算（基礎 6 題）。
 *
 * 最壞情況（每題都逾時）也跑得完：25 秒 × 6 = 150 秒。實際快得多
 * （35B 思考模式實測 44 秒）。
 */
export const AI_TEST_QUALITY_TIMEOUT_MS = 180_000;

/**
 * 深入 5 題的總預算。
 *
 * 一般題 25 秒 × 3（質數、乘法、看圖）＋慢題 60 秒 × 2（寫程式、畫圖）＝ 195 秒。
 * 實際 35B 思考模式約 99 秒。
 */
export const AI_TEST_QUALITY_DEEP_TIMEOUT_MS = 240_000;

/**
 * 每一步的上限：跟 cube manifest 宣告的一致，但最多 60 秒。
 *
 * AI 插槽宣告 120 秒；測試請模型只回一小段，真的跑到 60 秒就是「太慢」，
 * 不該讓設定頁的請求跟著卡兩分鐘。
 */
function stepTimeoutMsOf(installation: InstallationView, step: AiTestStep): number {
  // 品質是「整個題庫」的總預算，不是一次呼叫：manifest 的 `timeoutMs`（120 秒）
  // 管的是單次 `chat()`，拿它當 11 題的總預算會讓後半段全部逾時。每一題自己另有
  // 上限（一般 25 秒、寫程式／畫圖 60 秒），這裡只擋「整體跑太久」。
  if (step === "quality") return AI_TEST_QUALITY_TIMEOUT_MS;
  if (step === "quality-deep") return AI_TEST_QUALITY_DEEP_TIMEOUT_MS;
  const declared = Number(installation.version.manifest.limits?.timeoutMs ?? 0);
  if (!Number.isFinite(declared) || declared <= 0) return 30_000;
  // 能力偵測要跑 8 個小請求：上限放寬到 120 秒，其餘仍是 60 秒。
  const cap = step === "capabilities" ? 120_000 : 60_000;
  return Math.min(declared, cap);
}

/**
 * 這次要跑哪些步驟。
 *
 * 能力偵測只有實作了 `capabilities()` 的 AI Cube 才有；其他 Cube 少那一列，
 * 儲存也不該被「先測試」擋住。
 */
export function aiTestStepsFor(hasCapabilities: boolean): AiTestStep[] {
  return AI_TEST_STEPS.filter((step) => step !== "capabilities" || hasCapabilities);
}

/** cube 實例上我們會用到的兩個方法（插槽 API 的方法名＝路由最後一段）。 */
interface AiInstance {
  chat?: (request: unknown, signal?: AbortSignal) => Promise<unknown>;
  stream?: (request: unknown, signal?: AbortSignal) => AsyncGenerator<unknown>;
  close?: () => unknown;
}

/** 這個安裝提供的 cube 有沒有宣告 `ai.provider`（AI 插槽要求的 API）。 */
export function aiTestSupported(installation: InstallationView): boolean {
  const provides = installation.version.manifest.provides ?? [];
  return provides.some((item) => item.capability === "ai.provider");
}

/** 逾時要說的那句話：慢模型與卡住的端點在畫面上是同一件事。 */
function timeoutMessage(timeoutMs: number): string {
  return `超過 ${(timeoutMs / 1000).toFixed(0)} 秒還沒有回應：這個模型太慢（或端點卡住）`;
}

/**
 * 限時等一個 promise：時間到就中止（`onTimeout`）並回一句人話。
 *
 * cube 是外部程式碼：它可能不理 `signal`、永遠不 resolve，所以不能只靠
 * `AbortSignal.timeout`（那只是通知，不是取消）。
 */
async function raceWithTimeout<T>(
  work: Promise<T>,
  timeoutMs: number,
  onTimeout?: () => void,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  // 逾時之後 `work` 才 reject 是常態：先接住，避免變成 unhandled rejection。
  work.catch(() => {});
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      onTimeout?.();
      reject(new Error(timeoutMessage(timeoutMs)));
    }, timeoutMs);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * 串流一次，量「第一個字」與「總共花多久」，順便收集回覆。
 *
 * `usage` 由串流最後的 `done` 事件帶回來（OpenAI 的
 * `stream_options.include_usage`）；端點沒給就用字數估。
 */
async function sampleStream(
  instance: AiInstance,
  request: unknown,
  timeoutMs: number,
): Promise<{ firstTokenMs: number | null; totalMs: number; text: string; completionTokens: number }> {
  const startedAt = Date.now();
  const controller = new AbortController();
  const consume = (async () => {
    let firstTokenMs: number | null = null;
    let text = "";
    let completionTokens = 0;
    const stream = instance.stream?.(request, controller.signal);
    if (!stream) throw new Error("這顆 Cube 沒有實作串流（stream），量不到首字延遲");
    for await (const event of stream) {
      const row = (event ?? {}) as {
        type?: string;
        text?: string;
        usage?: { completionTokens?: number };
      };
      if (row.type === "delta" && typeof row.text === "string" && row.text.length > 0) {
        if (firstTokenMs === null) firstTokenMs = Date.now() - startedAt;
        text += row.text;
        continue;
      }
      if (row.type === "done") {
        completionTokens = Number(row.usage?.completionTokens ?? 0) || 0;
        break;
      }
    }
    return { firstTokenMs, totalMs: Date.now() - startedAt, text, completionTokens };
  })();
  return await raceWithTimeout(consume, timeoutMs, () => controller.abort());
}

/** 產生速度的估法：中日韓一字約一個 token，其餘約四個字一個 token。 */
function estimateTokens(text: string): number {
  let cjk = 0;
  for (const char of text) {
    if (/[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/u.test(char)) cjk += 1;
  }
  return cjk + Math.ceil(Math.max(0, text.length - cjk) / 4);
}

/** 回覆摘要：截短到一行，換行壓成空白。 */
function answerSummary(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > 40 ? `${flat.slice(0, 40)}…` : flat;
}

/**
 * 這次回覆有多少 token 花在「思考」。
 *
 * 端點不一定回 `reasoning_tokens`，cube 的 `done` 只帶 `completionTokens`：用
 * 「回報的總數 − 答案本身大約幾個 token」推。估法就是 {@link estimateTokens}
 * （中文一字一 token、其餘四字一 token），所以誤差難免 —— 判定要求「量體夠大」
 * 與「佔比過半」兩個條件都成立才算，二十幾個 token 的短答案不會被誤判。
 */
function thinkingOf(completionTokens: number, text: string): { thinking: boolean; thinkingTokens: number } {
  const answered = estimateTokens(text);
  const reported = completionTokens > 0 ? completionTokens : answered;
  const thinkingTokens = Math.max(0, reported - answered);
  const thinking = reported >= AI_TEST_THINKING_MIN_TOKENS && thinkingTokens >= reported * AI_TEST_THINKING_SHARE;
  return { thinking, thinkingTokens };
}

/** 首字延遲（毫秒）→ 一句人話。 */
function firstTokenMessage(firstTokenMs: number): string {
  return `第一個字 ${(firstTokenMs / 1000).toFixed(1)} 秒後出現`;
}

/**
 * 跑 11 題品質題：每題一次 `chat()`，逐題評分，失敗的題目照樣算錯（不中斷）。
 *
 * ## 每題的上限不再除以題數
 *
 * 以前是「總預算 ÷ 題數，夾在 5–25 秒」——那對短題剛好，但寫程式與畫圖實測要
 * 32–36 秒（Qwen3.6-35B，思考模式），除以 11 之後只給 25 秒，會被判成逾時，
 * 量到的是「上限太小」而不是「不會」。所以一般題 25 秒、慢題（`question.slow`）
 * 60 秒，總預算 {@link AI_TEST_QUALITY_TIMEOUT_MS} 只擋「整體跑太久」。
 *
 * ## 看圖題順便量能力
 *
 * 端點拒收圖片時（純文字模型）會回錯誤，這裡把它記成 `unsupported`，回傳給畫面
 * 寫進 `_capabilities`，之後就查得到「這顆模型看不看得懂圖片」。
 */
async function runQuality(
  instance: AiInstance,
  reasoning: string,
  timeoutMs: number,
  questions: readonly AiQualityQuestion[],
): Promise<NonNullable<AiTestOutcome["quality"]>> {
  const deadline = Date.now() + timeoutMs;
  const items: NonNullable<AiTestOutcome["quality"]>["items"] = [];
  let vision: NonNullable<AiTestOutcome["quality"]>["vision"];

  for (const question of questions) {
    const itemStarted = Date.now();
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      items.push({
        id: question.id,
        label: question.label,
        ok: false,
        error: "品質測試超過總時間，這一題沒有跑",
        ms: 0,
      });
      continue;
    }
    const budget = Math.min(
      question.slow ? QUALITY_SLOW_QUESTION_MS : QUALITY_QUESTION_MS,
      Math.max(QUALITY_MIN_QUESTION_MS, remaining),
    );
    const controller = new AbortController();
    try {
      if (typeof instance.chat !== "function") {
        throw new Error("這顆 Cube 沒有實作 chat，量不到品質");
      }
      const raw = await raceWithTimeout(
        Promise.resolve(
          instance.chat(
            {
              messages: messagesOf(question),
              maxTokens: question.maxTokens ?? AI_QUALITY_DEFAULT_MAX_TOKENS,
              temperature: 0,
              reasoning,
              ...(question.tools ? { tools: question.tools } : {}),
            },
            controller.signal,
          ),
        ),
        budget,
        () => controller.abort(),
      );
      const value = (raw ?? {}) as { text?: unknown; toolCalls?: unknown };
      const answer = answerOf(value);
      const graded = gradeOf(question, answer);
      items.push({
        id: question.id,
        label: question.label,
        ok: graded.ok,
        answer: graded.summary ?? answerSummary(answer.text),
        ms: Date.now() - itemStarted,
      });
      if (question.id === "vision") {
        vision = { state: graded.ok ? "ok" : "wrong", answer: answerSummary(answer.text) };
      }
    } catch (error) {
      const reason = messageOf(error);
      items.push({
        id: question.id,
        label: question.label,
        ok: false,
        error: reason,
        ms: Date.now() - itemStarted,
      });
      if (question.id === "vision") {
        vision = {
          state: imageUnsupported(reason) ? "unsupported" : "wrong",
          error: reason,
        };
      }
    }
  }
  // 端點拒收圖片＝這一項「沒量到」，不是「答錯」：算進分母會讓純文字模型看起來
  // 少對一題（實測 gpt-oss-120b：畫面寫「10/11（答錯：看圖）」，但它根本沒看到
  // 圖 —— llama-server 沒掛 mmproj）。`items` 仍然保留這一筆，畫面才知道要說
  // 「端點不收圖」；只有分數不算它。
  const counted = items.filter(
    (item) => !(item.id === "vision" && item.error && imageUnsupported(item.error)),
  );
  return {
    score: counted.filter((item) => item.ok).length,
    total: counted.length,
    items,
    ...(vision ? { vision } : {}),
  };
}

/** 一般題每次 `chat()` 的上限。 */
const QUALITY_QUESTION_MS = 25_000;

/** 慢題（寫程式、畫圖）的上限：實測 35B 思考模式要 32–36 秒。 */
const QUALITY_SLOW_QUESTION_MS = 60_000;

/** 就算總預算快用完，也要給每題一個「有跑過」的下限，不然後面的題目會全部 0 秒失敗。 */
const QUALITY_MIN_QUESTION_MS = 5_000;

/** 端點的錯誤訊息長怎樣才叫「不收圖片」。 */
function imageUnsupported(reason: string): boolean {
  return /image input is not supported|does not support image|mmproj|invalid image|image_url|多模態|不支援圖片/i.test(
    reason,
  );
}

/** 這一題要送出去的 messages：看圖題把文字換成「文字＋圖片」的 content 陣列。 */
function messagesOf(question: AiQualityQuestion): unknown {
  if (!question.image) return question.messages;
  const url = visionImageDataUrl();
  return question.messages.map((message) => ({
    role: message.role,
    content: [
      { type: "text", text: message.content },
      { type: "image_url", image_url: { url } },
    ],
  }));
}

/** 把 `chat()` 回來的東西收斂成題庫看得懂的形狀。 */
function answerOf(value: { text?: unknown; toolCalls?: unknown }): AiQualityAnswer {
  return {
    text: typeof value.text === "string" ? value.text : "",
    toolCalls: Array.isArray(value.toolCalls)
      ? value.toolCalls.map((call) => {
          const row = (call ?? {}) as { name?: unknown; args?: unknown };
          return { name: String(row.name ?? ""), args: row.args };
        })
      : [],
  };
}

/**
 * 一題的評分。
 *
 * 程式題不是「看程式碼順不順眼」，是真的跑：`runCodeAnswer()` 逐案例執行，全部
 * 通過才算對，失敗時把第一個錯的案例寫進摘要（畫面才說得出「為什麼不算對」）。
 */
function gradeOf(
  question: AiQualityQuestion,
  answer: AiQualityAnswer,
): { ok: boolean; summary?: string } {
  if (question.code) {
    const run = runCodeAnswer(answer.text, question.code);
    if (run.error) return { ok: false, summary: run.error };
    const passed = run.cases.filter((item) => item.ok).length;
    const failed = run.cases.find((item) => !item.ok);
    return {
      ok: run.ok,
      summary: failed
        ? `${passed}/${run.cases.length} 個案例通過（${failed.input} 得到 ${failed.got}）`
        : `${passed}/${run.cases.length} 個案例通過`,
    };
  }
  const ok = question.check ? question.check(answer) : false;
  // 畫圖題答錯時給「哪裡不對」：只印一行原因，不把整段 SVG 原文倒進畫面。
  if (!ok && question.explain) {
    return { ok, summary: question.explain(answer) ?? undefined };
  }
  return { ok };
}

/**
 * 跑一步測試。
 *
 * 用**表單上的候選值**（`config`／`secrets`），與存檔後執行時走同一支
 * `decodeCubeSettings()`；不寫資料庫、不改綁定。失敗一律回 `ok: false`，不丟例外
 * ——「端點太慢」是這個功能預期會遇到的結果，不是 500。
 */
export async function runAiTestStep(
  deps: Deps,
  installation: InstallationView,
  input: {
    config: Record<string, unknown>;
    secrets: Record<string, string>;
    step: AiTestStep;
  },
): Promise<AiTestOutcome> {
  const step = input.step;
  const label = AI_TEST_STEP_LABELS[step];
  const timeoutMs = stepTimeoutMsOf(installation, step);
  const startedAt = Date.now();
  let instance: AiInstance | null = null;
  try {
    const module: CubeModule = await loadCubeModule(deps.config.paths, installation.version);
    if (typeof module.create !== "function") {
      throw new Error("這顆 Cube 沒有匯出 create(ctx)，沒辦法執行 AI 測試");
    }
    const decoded = await decodeCubeSettings(deps, installation, module, {
      data: input.config,
      secrets: input.secrets,
    });

    // 能力偵測不必 create()：它只探測端點，不跑插槽 API。
    if (step === "capabilities") {
      if (typeof module.capabilities !== "function") {
        throw new Error("這顆 Cube 沒有提供推理能力偵測");
      }
      const result = await raceWithTimeout(
        Promise.resolve(
          module.capabilities({
            id: installation.version.cubeId,
            version: installation.version.version,
            config: decoded.config,
            secrets: decoded.secrets,
            log: (...args: unknown[]) => console.log("[ai-capabilities]", ...args),
          }),
        ),
        timeoutMs,
      );
      const value = (result ?? {}) as {
        ok?: boolean;
        reason?: string;
        profile?: Record<string, unknown>;
      };
      if (value.ok !== true || !value.profile) {
        throw new Error(value.reason || "能力偵測沒有回結果");
      }
      const profile = value.profile;
      return {
        ok: true,
        step,
        label,
        ms: Date.now() - startedAt,
        profile,
        summary: Array.isArray(profile.summary) ? profile.summary.map(String) : [],
        recommendedDefault:
          typeof profile.recommendedDefault === "string" ? profile.recommendedDefault : undefined,
        message: "能力偵測完成",
      };
    }

    instance = (await module.create({
      id: installation.version.cubeId,
      version: installation.version.version,
      config: decoded.config,
      secrets: decoded.secrets,
      log: (...args: unknown[]) => console.log(`[ai-test:${step}]`, ...args),
    })) as AiInstance;

    if (step === "warmup") {
      if (typeof instance.chat !== "function") {
        throw new Error("這顆 Cube 沒有實作 chat，沒辦法暖機");
      }
      const controller = new AbortController();
      await raceWithTimeout(
        Promise.resolve(instance.chat(WARMUP_REQUEST, controller.signal)),
        timeoutMs,
        () => controller.abort(),
      );
      const ms = Date.now() - startedAt;
      return { ok: true, step, label, ms, message: `暖機完成：模型有回應（${(ms / 1000).toFixed(1)} 秒，不列入判定）` };
    }

    // 品質分兩段：先基礎 6 題（快速淘汰不適合的模型），使用者要深入才跑另外 5 題。
    if (step === "quality" || step === "quality-deep") {
      const quality = await runQuality(
        instance,
        normalizeReasoningLevel(input.config.defaultReasoning),
        timeoutMs,
        aiQualityQuestionsFor(step === "quality" ? "base" : "deep"),
      );
      const failed = quality.items.filter((item) => item.error);
      if (quality.items.length > 0 && failed.length === quality.items.length) {
        throw new Error(failed[0]?.error || "品質測試全部失敗");
      }
      return {
        ok: true,
        step,
        label,
        ms: Date.now() - startedAt,
        quality,
        message: `答對 ${quality.score}/${quality.total} 題`,
      };
    }

    const request = step === "first-token" ? FIRST_TOKEN_REQUEST : THROUGHPUT_REQUEST;
    const sample = await sampleStream(instance, request, timeoutMs);
    // 額度被思考吃光、一個答案字都沒出來：這是思考型模型的另一種結局，不是
    // 「端點壞了」。這裡回 `ok: true` 讓畫面判「思考型模型」，而不是丟一句
    // 「測試沒有完成」—— 那會把一顆想得比較久的模型說成壞掉的模型。
    if (sample.firstTokenMs === null) {
      if (sample.completionTokens > 0) {
        // 一個答案字都沒出現，但 token 一直在產出：那是思考的速度，量得到。
        // 之前這裡不給 `tokensPerSecond`，畫面同一列印「18 秒」（看起來量到了），
        // 結論卻說「生成速度沒有量到」——兩句話互相打臉。吞吐量本來就只算
        // 「token ÷ 整段時間」，思考的 token 也是 token，所以照算。
        const thoughtSecs = Math.max(0.05, sample.totalMs / 1000);
        const thoughtTps = sample.completionTokens / thoughtSecs;
        return {
          ok: true,
          step,
          label,
          ms: sample.totalMs,
          completionTokens: sample.completionTokens,
          // 首字那步不帶速度：那一列說的是「多久看到第一個字」，帶了會被畫面
          // 誤顯示成「每秒幾個 token」。
          ...(step === "throughput" ? { tokensPerSecond: thoughtTps } : {}),
          thinking: true,
          thinkingTokens: sample.completionTokens,
          message: `${(sample.totalMs / 1000).toFixed(1)} 秒內都在思考（${sample.completionTokens} 個 token，每秒 ${thoughtTps.toFixed(1)} 個），還沒開始回答`,
        };
      }
      throw new Error(`${(sample.totalMs / 1000).toFixed(0)} 秒內沒有收到任何文字（端點可能不支援串流）`);
    }
    if (step === "first-token") {
      const thinking = thinkingOf(sample.completionTokens, sample.text);
      return {
        ok: true,
        step,
        label,
        ms: sample.totalMs,
        firstTokenMs: sample.firstTokenMs,
        completionTokens: sample.completionTokens,
        ...(thinking.thinking ? { thinking: true, thinkingTokens: thinking.thinkingTokens } : {}),
        answer: answerSummary(sample.text),
        message: firstTokenMessage(sample.firstTokenMs),
      };
    }

    // 分母用**整段請求**，不是「第一個字之後」：端點回報的 `completion_tokens`
    // 包含思考的 token（思考模式的模型會先想 9 秒再吐答案），只拿串流那一段去除，
    // 會算出 300 token/秒這種好看的假數字。整段時間除以總 token 才是這個模型真正
    // 的產出速度；「要等多久才看到字」由首字延遲那一步負責。
    const tokens = sample.completionTokens > 0 ? sample.completionTokens : estimateTokens(sample.text);
    if (tokens <= 0) {
      throw new Error("模型沒有產生任何內容，量不到生成速度");
    }
    const seconds = Math.max(0.05, sample.totalMs / 1000);
    const tokensPerSecond = tokens / seconds;
    return {
      ok: true,
      step,
      label,
      ms: sample.totalMs,
      firstTokenMs: sample.firstTokenMs,
      tokensPerSecond,
      completionTokens: tokens,
      answer: answerSummary(sample.text),
      message: `產生 ${tokens} 個 token，每秒 ${tokensPerSecond.toFixed(1)} 個`,
    };
  } catch (error) {
    return {
      ok: false,
      step,
      label,
      ms: Date.now() - startedAt,
      message: messageOf(error),
    };
  } finally {
    try {
      await instance?.close?.();
    } catch {
      // 關不掉不影響測試結果：cube 的資源回收失敗不該蓋掉真正的答案。
    }
  }
}
