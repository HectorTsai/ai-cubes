/**
 * 「模型測試」的題組定義與結果彙總：一頁（`views/model-test.ts`）、一支路由
 * （`routes/model-tests.ts`）與綁定頁的 agent 對話框共用這一份。
 *
 * ## 為什麼要有一支共用的彙總
 *
 * 同一批結果要拿來做三件事：畫在每一步那一列、算「適合／普通／不適合」、
 * 寫進 `model_tests` 的 `score`／`total`／`metrics_json`／`details_json`。
 * 如果畫面自己算一次、路由再算一次，兩邊就會漂移（「畫面說 5/6、資料庫存 4/6」
 * 這種錯使用者一眼就看得出來，而且無法判斷哪個才對）。
 *
 * 所以：**步驟結果由伺服器彙總**，畫面只負責顯示回傳的結論。
 *
 * @module
 */

import { AI_AGENT_BASE_QUESTIONS, AI_AGENT_QUESTIONS } from "./ai-agent-quality";
import {
  AI_AGENT_TEST_STEPS,
  AI_CODE_TEST_STEPS,
  AI_TEST_STEPS,
  AI_TEST_STEP_HINTS,
  AI_TEST_STEP_LABELS,
  AI_TRANSLATION_TEST_STEPS,
  type ModelTestStep,
} from "./ai-test";
import {
  EMBEDDING_TEST_STEPS,
  EMBEDDING_TEST_STEP_HINTS,
  EMBEDDING_TEST_STEP_LABELS,
} from "./embedding-test";
import {
  DECISION_TEST_STEPS,
  DECISION_TEST_STEP_HINTS,
  DECISION_TEST_STEP_LABELS,
} from "./decision-test";
import { modelVisionStateOf } from "./model-tests";
import type { ModelTestKind, ModelVisionState } from "./model-tests";
import { capabilitiesFromItems } from "./model-capabilities";
import type { CapabilityState } from "./model-capabilities";

/** 一步在畫面上的樣子（與實際步驟的 union 無關：各種測試共用）。 */
export interface ModelTestStepInfo {
  step: string;
  label: string;
  hint: string;
}

/**
 * 模型測試頁上「一排按鈕」各自測什麼。
 *
 * ## 為什麼一個 suite 不是一個 kind
 *
 * kind 是**落庫的結論單位**（`model_tests.kind`，決定判定門檻與 `fit_*`）；suite 是
 * **使用者按下去的那一項**（「算數測試」「看圖測試」）。兩者常常一對多：算數、邏輯、
 * 推理、看圖都存成 `chat`（它們量的是語言模型的能力），但按鈕與題目不一樣。
 *
 * ## 為什麼把「基本 6 題」拆開
 *
 * 以前一顆鈕跑「品質（基礎）」一題一題在後端跑完才回一句「5/6」。現在按鈕一按就開
 * 進度條，所以一步一個請求：暖機、推理能力、首字延遲、生成速度，再逐題跑算數、邏輯、
 * 指令、JSON、常識、工具呼叫。使用者看得到「現在在測哪一項」，慢模型也不會讓一個
 * 請求撐到分鐘級。
 *
 * ## 深度還沒定案
 *
 * `depthPending: true` 的 suite 現在只跑「基本那一題」。要測多深（更多難題、長上下文、
 * 不同溫度重跑）是下一輪要討論的事 —— 先把按鈕與紀錄做出來，才看得出值不值得付那個時間。
 */
export interface PageTestSuite {
  id: string;
  label: string;
  /** 按鈕下方／視窗裡的一句話：這一項測什麼。 */
  hint: string;
  /** 落庫時用哪一種 kind 算判定（見 `model-tests.ts`）。 */
  kind: ModelTestKind;
  steps: ModelTestStepInfo[];
  /** 深入題還沒定案：現在只跑基本那一份。 */
  depthPending: boolean;
  /** 還沒有可跑的實作：按鈕只開一個「設計說明」視窗。 */
  planned?: boolean;
}

function stepsOf(
  steps: readonly string[],
  labels: Record<string, string>,
  hints: Record<string, string>,
): ModelTestStepInfo[] {
  return steps.map((step) => {
    const info: ModelTestStepInfo = {
      step,
      label: labels[step] ?? step,
      hint: hints[step] ?? "",
    };
    return info;
  });
}

/** 每一種 kind 的完整步驟（畫面只照這裡的清單跑，邊跑邊顯示）。 */
export const MODEL_TEST_SUITE_STEPS: Record<ModelTestKind, ModelTestStepInfo[]> = {
  chat: stepsOf(AI_TEST_STEPS, AI_TEST_STEP_LABELS, AI_TEST_STEP_HINTS),
  agent: stepsOf(AI_AGENT_TEST_STEPS, AI_TEST_STEP_LABELS, AI_TEST_STEP_HINTS),
  translation: stepsOf(AI_TRANSLATION_TEST_STEPS, AI_TEST_STEP_LABELS, AI_TEST_STEP_HINTS),
  code: stepsOf(AI_CODE_TEST_STEPS, AI_TEST_STEP_LABELS, AI_TEST_STEP_HINTS),
  embedding: stepsOf(
    EMBEDDING_TEST_STEPS,
    EMBEDDING_TEST_STEP_LABELS,
    EMBEDDING_TEST_STEP_HINTS,
  ),
  decision: stepsOf(DECISION_TEST_STEPS, DECISION_TEST_STEP_LABELS, DECISION_TEST_STEP_HINTS),
};

/** 這一種測試的完整步驟清單（`decision` 的標籤來自決策測試那一份）。 */
export function suiteStepsFor(kind: ModelTestKind): ModelTestStepInfo[] {
  return MODEL_TEST_SUITE_STEPS[kind] ?? [];
}

/** 單題步驟的說明：直接沿用題庫那一份 label／hint。 */
function qualityStep(step: keyof typeof AI_TEST_STEP_LABELS & `quality:${string}`): ModelTestStepInfo {
  return {
    step,
    label: AI_TEST_STEP_LABELS[step],
    hint: AI_TEST_STEP_HINTS[step],
  };
}

/**
 * 頁面上的一排測試鈕（順序就是畫面上的順序）。
 *
 * ## 為什麼「基本測試」只量推理能力（v2.01.29）
 *
 * 推理能力偵測（會不會思考、關不關得掉、四級各自送什麼參數）量的是**端點＋模型
 * 的屬性**，跟表單選哪一級思考**無關**。以前它跟 6 題綁在同一顆鈕裡，於是「切到
 * 高、想重測一次」就得連偵測一起重跑（實測 3.8–105.7 秒，中位 35.9 秒），而真正
 * 要重跑的 6 題合計中位只要 1.4 秒。
 *
 * 所以拆成兩顆：**基本測試＝暖機＋推理能力**（一顆模型量一次就夠），
 * **進階測試＝暖機＋首字＋速度＋6 題**（換等級按這顆）。進階測試不需要偵測那一步：
 * 路由的 `capabilityForRun()` 會從 DB 找上一次量到的對照表，端點／模型對得上就注入。
 *
 * 代理測試＝同一組速度步驟＋整份 agent 題庫；它名單上仍有 `capabilities` 步驟，
 * 但畫面在「這顆模型已經有可用的對照表」時會跳過那一步（少了 12–105 秒）。
 */
export const PAGE_TEST_SUITES: readonly PageTestSuite[] = [
  {
    id: "basic",
    label: "基本測試",
    hint: "量推理能力：會不會思考、關不關得掉、四級各自送什麼參數（對照表）。這是端點＋模型的屬性，跟選哪一級思考無關 —— 一顆量一次就好，慢模型 1–2 分鐘。",
    kind: "chat",
    steps: [
      { step: "warmup", label: AI_TEST_STEP_LABELS.warmup, hint: AI_TEST_STEP_HINTS.warmup },
      {
        step: "capabilities",
        label: AI_TEST_STEP_LABELS.capabilities,
        hint: AI_TEST_STEP_HINTS.capabilities,
      },
    ],
    depthPending: false,
  },
  {
    id: "advanced",
    label: "進階測試",
    hint: "暖機、首字延遲、生成速度，再逐題測算數、邏輯、指令、JSON、常識、工具呼叫（秒級）。換思考等級按這一顆就好：對照表上次量過，不會再等 1–2 分鐘。",
    kind: "chat",
    steps: [
      { step: "warmup", label: AI_TEST_STEP_LABELS.warmup, hint: AI_TEST_STEP_HINTS.warmup },
      {
        step: "first-token",
        label: AI_TEST_STEP_LABELS["first-token"],
        hint: AI_TEST_STEP_HINTS["first-token"],
      },
      {
        step: "throughput",
        label: AI_TEST_STEP_LABELS.throughput,
        hint: AI_TEST_STEP_HINTS.throughput,
      },
      qualityStep("quality:math"),
      qualityStep("quality:logic"),
      qualityStep("quality:instruction"),
      qualityStep("quality:format"),
      qualityStep("quality:knowledge"),
      qualityStep("quality:tool"),
    ],
    depthPending: false,
  },
  {
    id: "agent",
    label: "代理測試",
    hint: `代理 AI 每天用到的部分：把使用者的話填進工具參數、多步串接、讀懂工具回傳、從陣列裡挑對那一筆再彙總、這條路不通時換工具、工具報錯後修好參數、只吐可解析的 JSON、守住嚴格格式；順便量速度與推理能力（基礎 ${AI_AGENT_BASE_QUESTIONS.length} 題＋深入 ${AI_AGENT_QUESTIONS.length - AI_AGENT_BASE_QUESTIONS.length} 題，約 3–5 分鐘）。`,
    kind: "agent",
    // 深入題已經有題目了，所以不是「深入題還沒定案」的那幾顆鈕：
    // 一次跑完完整題庫，存成 kind agent，綁定 agent 插槽時直接挑得到。
    steps: suiteStepsFor("agent"),
    depthPending: false,
  },
  {
    id: "math",
    label: "算數測試",
    hint: "多步算術一題（17×23+29×7）。深入題（質數、三位數乘法）還沒定案。",
    kind: "chat",
    steps: [qualityStep("quality:math")],
    depthPending: true,
  },
  {
    id: "logic",
    label: "邏輯測試",
    hint: "農場買賣雞一題（賣 5 隻又買 12 隻）。",
    kind: "chat",
    steps: [qualityStep("quality:logic")],
    depthPending: true,
  },
  {
    id: "translation",
    label: "翻譯測試",
    hint: "現有 6 題固定語料：中英日互翻，檢查關鍵詞、數字與「只輸出譯文」。",
    kind: "translation",
    steps: suiteStepsFor("translation"),
    depthPending: true,
  },
  {
    id: "code",
    label: "程式測試",
    hint: "程式碼插槽挑模型的考卷：暖機、首字延遲、生成速度，再逐題跑 4 題程式題（字串反轉、括號配對、修 bug、時間解析）。每一題都**真的執行**模型寫的程式碼、逐案例比對（不是看它順不順眼）；四題都跑完才判「適不適合寫程式」。約 3–5 分鐘。",
    kind: "code",
    steps: suiteStepsFor("code"),
    depthPending: false,
  },
  {
    id: "embedding",
    label: "嵌入測試",
    hint: "向量維度一致、語意相近的字距離近、每秒能嵌入幾段文字。",
    kind: "embedding",
    steps: suiteStepsFor("embedding"),
    depthPending: false,
  },
  {
    id: "decision",
    label: "決策測試",
    hint: "是非／選項／評分三種題型通不通，以及每題中位數耗時。",
    kind: "decision",
    steps: suiteStepsFor("decision"),
    depthPending: false,
  },
  {
    id: "vision",
    label: "看圖測試",
    hint: "丟一張圖問「裡面有幾個黑色圓形」；端點不收圖會照實記成不會。",
    kind: "chat",
    steps: [qualityStep("quality:vision")],
    depthPending: true,
  },
  {
    id: "context",
    label: "上下文測試",
    hint: "量兩件事：端點收得下的最長輸入（硬上限），以及真的讀得到內容的最長輸入（有效上限），順便看上下文一長、首字延遲與生成速度掉多少。",
    kind: "chat",
    steps: [],
    depthPending: false,
    planned: true,
  },
];

/** 用 id 找 suite（找不到回 null）。 */
export function pageSuiteOf(id: string): PageTestSuite | null {
  return PAGE_TEST_SUITES.find((suite) => suite.id === id) ?? null;
}

export interface RunStepResult {
  step: string;
  ok: boolean;
  label?: string;
  ms?: number;
  message?: string;
  firstTokenMs?: number;
  tokensPerSecond?: number;
  completionTokens?: number;
  thinking?: boolean;
  thinkingTokens?: number;
  quality?: {
    score: number;
    total: number;
    items: { id: string; label: string; ok: boolean; answer?: string; error?: string; failure?: string; ms?: number }[];
    vision?: { state: string; answer?: string; error?: string };
  };
  score?: number;
  total?: number;
  checks?: { id: string; label: string; ok: boolean; detail?: string }[];
  dim?: number;
  textsPerSecond?: number;
  answer?: string;
  profile?: unknown;
}

export interface RunSummary {
  score: number | null;
  total: number | null;
  /** 看圖能力（只有對話/agent 題庫量得到）；沒量到就是 `null`，不是 `false`。 */
  vision: ModelVisionState | null;
  /** 這一輪量到的能力（題目換算的；翻譯／嵌入／決策由判定在存檔時補）。 */
  capabilities: Record<string, CapabilityState>;
  metrics: Record<string, unknown>;
  details: Record<string, unknown>;
}

function metricNumber(source: Record<string, unknown>): number | undefined {
  return undefined;
}

/**
 * 這一輪量到的能力 profile（`capabilities` 步驟的原始結果）。
 *
 * 為什麼要另外收：`summarizeRun()` 只留分數與數字，但綁定 AI 插槽需要的
 * `_capabilities` 是**那顆 Cube 產生的整份 JSON**（推理能力、思考能不能關、有沒有
 * 分級）。以前它只存在瀏覽器的表單裡 —— 測試跑完、視窗關掉就沒了，於是每次綁定
 * 都得在設定頁再測一次（v2.01.18 改成存進 `model_tests.details_json`）。
 *
 * 沒有這一步（單題測試、翻譯／嵌入／決策）就回 `null`，不是假造一份。
 */
export function capabilityProfileFromSteps(
  steps: readonly RunStepResult[],
): Record<string, unknown> | null {
  const step = steps.find((item) => item.step === "capabilities");
  const profile = step?.profile;
  if (!profile || typeof profile !== "object" || Array.isArray(profile)) return null;
  return profile as Record<string, unknown>;
}

/**
 * 把「一步步的結果」收斂成可落庫的分數與數字。
 *
 * 判定**不在這裡算**：`model-tests.ts` 依 kind 的門檻算（只有一份），這裡只負責
 * 「分數是幾分之幾、量到哪些數字」。兩件事分開，門檻調整時不必動彙總。
 */
export function summarizeRun(kind: ModelTestKind, steps: readonly RunStepResult[]): RunSummary {
  const byStep = new Map(steps.map((step) => [step.step, step]));
  const metrics: Record<string, unknown> = {};
  const details: Record<string, unknown> = {
    steps: steps.map((step) => ({
      step: step.step,
      label: step.label ?? step.step,
      ok: step.ok,
      ms: step.ms ?? null,
      message: step.message ?? "",
    })),
  };

  const firstToken = byStep.get("first-token");
  if (firstToken && typeof firstToken.firstTokenMs === "number") {
    metrics.firstTokenMs = firstToken.firstTokenMs;
    metrics.thinking = Boolean(firstToken.thinking);
    // 思考用了幾個 token：畫像上寫「思考：會（88 token）」比只寫「會」有用。
    if (typeof firstToken.thinkingTokens === "number" && firstToken.thinkingTokens > 0) {
      metrics.thinkingTokens = firstToken.thinkingTokens;
    }
  }
  const throughput = byStep.get("throughput");
  if (throughput && typeof throughput.tokensPerSecond === "number") {
    metrics.tokensPerSecond = Number(throughput.tokensPerSecond.toFixed(2));
  }
  if (throughput && typeof throughput.completionTokens === "number") {
    metrics.completionTokens = throughput.completionTokens;
  }

  /**
   * 題庫式的幾步（品質／agent／翻譯／單題）：把各段分數加起來，明細合併。
   *
   * 不再列固定名字：進階測試把 6 題拆成 `quality:math`…一步一題，若只認
   * `quality`／`quality-deep`，拆開跑的分數會被當成「沒量到」。凡是帶 `quality`
   * 結果的步驟都算，加總方式與一次跑完整題庫完全相同。
   */
  const banks = steps.filter((step): step is RunStepResult => Boolean(step.quality));

  if (kind === "embedding") {
    const dimension = byStep.get("dimension");
    const quality = byStep.get("quality");
    const checks = [
      ...(Array.isArray(dimension?.checks) ? (dimension?.checks ?? []) : []),
      ...(Array.isArray(quality?.checks) ? (quality?.checks ?? []) : []),
    ];
    if (checks.length > 0) {
      metrics.dim = dimension?.dim ?? quality?.dim ?? null;
      metrics.textsPerSecond = dimension?.textsPerSecond ?? null;
      details.checks = checks;
      return {
        score: checks.filter((check) => check.ok).length,
        total: checks.length,
        vision: null,
        capabilities: {},
        metrics,
        details,
      };
    }
    return { score: null, total: null, vision: null, capabilities: {}, metrics, details };
  }

  if (kind === "decision") {
    const answered = ["noul", "choice", "score"]
      .map((name) => byStep.get(name))
      .filter((step): step is RunStepResult => Boolean(step));
    const times = answered.map((step) => Number(step.ms ?? 0)).sort((a, b) => a - b);
    if (answered.length === 0) {
      return { score: null, total: null, vision: null, capabilities: {}, metrics, details };
    }
    const median =
      times.length % 2 === 1
        ? (times[(times.length - 1) / 2] ?? 0)
        : ((times[times.length / 2 - 1] ?? 0) + (times[times.length / 2] ?? 0)) / 2;
    metrics.medianMs = Math.round(median);
    details.answers = answered.map((step) => ({
      step: step.step,
      ok: step.ok,
      ms: step.ms ?? null,
      answer: step.answer ?? step.message ?? "",
    }));
    return {
      score: answered.filter((step) => step.ok).length,
      total: 3,
      vision: null,
      capabilities: {},
      metrics,
      details,
    };
  }

  if (banks.length === 0) {
    return { score: null, total: null, vision: null, capabilities: {}, metrics, details };
  }
  const items = banks.flatMap((step) => step.quality?.items ?? []);
  const vision = banks.map((step) => step.quality?.vision).find(Boolean);
  details.items = items;
  if (vision) details.vision = vision;
  // 看圖那題的分數不算進總分（端點不收圖＝沒量到），但狀態要單獨留一欄：
  // 「哪顆模型看得懂圖」是使用者會直接問的問題，不該只能翻 details_json。
  const visionState = modelVisionStateOf(vision?.state);
  return {
    score: banks.reduce((sum, step) => sum + Number(step.quality?.score ?? 0), 0),
    total: banks.reduce((sum, step) => sum + Number(step.quality?.total ?? 0), 0),
    vision: visionState,
    // 能力：每項能力可能有 1–4 題，全過／全錯／中間分別是 會／不會／部分。
    capabilities: capabilitiesFromItems(items, vision),
    metrics,
    details,
  };
}
