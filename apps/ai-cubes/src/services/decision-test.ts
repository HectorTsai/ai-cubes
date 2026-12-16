/**
 * 決策模型插槽的「測試」：三種基本題型各一題，外加一次暖機，逐次回報耗時。
 *
 * ## 為什麼不是 `probe()`
 *
 * 平台設定頁的「測試連線」是 cube 的 `probe(ctx)`：一次呼叫、一個結果。決策模型的
 * 測試要**邊跑邊說現在在測什麼**（三題在純 CPU 上可能各要十幾秒，畫面只轉圈圈會被
 * 當成當機），所以這裡把測試切成四次小請求，每次只做一件事：
 *
 *   warmup → noul（是非）→ choice（選項）→ score（評分）
 *
 * 前端每送一次就把目前步驟畫在對話框上，回來後接著送下一次。這四步都只呼叫
 * 插槽綁定那顆 cube 的 `decide()`（能力 `systemone.decide`），**平台不碰端點路徑、
 * 金鑰或請求形狀** —— 那些仍由 cube 自己處理。
 *
 * ## 為什麼不叫 `probe()` 就好
 *
 * `probe()` 的契約是「一次測試、一個結果」。把它改成需要 `step` 參數會讓所有
 * 實作 `probe()` 的 cube 多一個它們不認得的欄位；而這個測試是給「決策模型」這個
 * 能力用的，放在能力這一層更誠實。
 *
 * ## 速度怎麼判定
 *
 * 只看三題（暖機不算）：中位數超過 {@link DECISION_TEST_SLOW_MS} 就當「太慢」。
 * 使用者要的是一句話「這個模型不適合」，所以畫面只分三級（快／偏慢／太慢）；
 * 判定由伺服器算（`modelTestVerdict()`，同一份門檻），畫面只顯示結論。
 * v2.11.9 起設定頁不再擺這顆對話框：測試統一在「模型測試」頁跑，結果寫進
 * `model_tests` 之後由插槽設定頁「從測過的模型挑一顆」直接挑。
 *
 * @module
 */

import { loadCubeModule } from "@aicubes/cube-loader";
import type { CubeModule } from "@aicubes/cube-sdk";
import type { InstallationView } from "@aicubes/kernel";
import type { Deps } from "../config";
import { decodeCubeSettings } from "./cube-runtime";

/** 測試的步驟順序：暖機不列入速度判定，後三步一種題型一題。 */
export const DECISION_TEST_STEPS = ["warmup", "noul", "choice", "score"] as const;

export type DecisionTestStep = (typeof DECISION_TEST_STEPS)[number];

/** 三題中位數超過這個值（毫秒）就判定太慢、不適合當決策模型。 */
export const DECISION_TEST_SLOW_MS = 3_000;

/** 每一步給人看的名稱（畫面與錯誤訊息共用）。 */
export const DECISION_TEST_STEP_LABELS: Record<DecisionTestStep, string> = {
  warmup: "暖機",
  noul: "是非題（noul）",
  choice: "選項題（choice）",
  score: "評分題（score）",
};

/** 每一步的說明：為什麼要測這一題。 */
export const DECISION_TEST_STEP_HINTS: Record<DecisionTestStep, string> = {
  warmup: "第一次呼叫可能要載入模型，不列入速度判斷",
  noul: "一句陳述 → 0–1 的機率",
  choice: "幾個選項 → 挑一個並回機率",
  score: "1–5 的刻度 → 回一個分數",
};

/** 一次測試的結果（一步一個回應，前端依序串起來）。 */
export interface DecisionTestOutcome {
  ok: boolean;
  step: DecisionTestStep;
  /** 這一步給人看的名稱（畫面直接顯示，不必再對照一次）。 */
  label: string;
  /** 這一步花了多少毫秒（含端點往返；逾時就是逾時的上限）。 */
  ms: number;
  /** 成功時的一句話；失敗時是原因。 */
  message: string;
  /** 成功時的答案摘要（例：`機率 0.973`、`蘋果（機率 0.91）`、`分數 4`）。 */
  answer?: string;
}

/**
 * 三題測試題目。
 *
 * 刻意用**固定、簡短、答案明確**的題目：測的是「這個端點收不收這一種題型」與
 * 「回一題要多久」，不是模型多聰明。`state` 一律空字串（題目自己就說完了），
 * 端點要求必填時 cube 會自己補。
 */
const TEST_QUESTIONS: Record<Exclude<DecisionTestStep, "warmup">, Record<string, unknown>> = {
  noul: {
    id: "noul",
    type: "noul",
    statement: "水的沸點在海平面上大約是 100°C。",
  },
  choice: {
    id: "choice",
    type: "choice",
    question: "下面哪一個是水果？",
    options: [
      { name: "蘋果", description: "一種可以吃的水果" },
      { name: "螺絲起子", description: "一種五金工具" },
    ],
  },
  score: {
    id: "score",
    type: "score",
    question: "「今天收到朋友的禮物，心情很好。」這句話有多正面？",
    levels: [
      { value: 1, description: "非常負面" },
      { value: 2, description: "負面" },
      { value: 3, description: "中性" },
      { value: 4, description: "正面" },
      { value: 5, description: "非常正面" },
    ],
  },
};

/** 暖機用的題目：最簡單的是非題，只為了把模型載進來。 */
const WARMUP_QUESTION: Record<string, unknown> = {
  id: "warmup",
  type: "noul",
  statement: "1 加 1 等於 2。",
};

function questionOf(step: DecisionTestStep): Record<string, unknown> {
  return step === "warmup" ? WARMUP_QUESTION : TEST_QUESTIONS[step];
}

function messageOf(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  const text = String(error ?? "").trim();
  return text || "測試沒有回報原因";
}

/**
 * 每一步的上限：跟 cube manifest 宣告的一致，但最多 30 秒。
 *
 * 決策模型宣告 20 秒；純 CPU 的 4B 模型一題就超過，這種端點本來就該被判太慢，
 * 不該讓設定頁的請求跟著卡更久。
 */
function stepTimeoutMsOf(installation: InstallationView): number {
  const declared = Number(installation.version.manifest.limits?.timeoutMs ?? 0);
  if (!Number.isFinite(declared) || declared <= 0) return 20_000;
  return Math.min(declared, 30_000);
}

/** cube 實例上我們會用到的兩個方法（不 import cube 的私有型別：能力契約才是介面）。 */
interface DecisionInstance {
  decide?: (request: {
    state?: string;
    questions?: unknown[];
    model?: string;
    signal?: AbortSignal;
  }) => unknown;
  close?: () => unknown;
}

/** 這個安裝提供的 cube 有沒有宣告 `systemone.decide`（畫面決定要不要畫測試鈕）。 */
export function decisionTestSupported(installation: InstallationView): boolean {
  const provides = installation.version.manifest.provides ?? [];
  return provides.some((item) => item.capability === "systemone.decide");
}

/** 答案 → 一行摘要。形狀不對就回空字串：測試的結論是「通不通、多快」，不是「答案對不對」。 */
function answerSummary(step: DecisionTestStep, raw: unknown): string {
  const answers = Array.isArray(raw) ? raw : [];
  const first = (answers[0] ?? null) as Record<string, unknown> | null;
  if (!first || typeof first !== "object") return "";
  if (step === "noul" || step === "warmup") {
    const probability = Number(first.probability);
    return Number.isFinite(probability) ? `機率 ${probability.toFixed(3)}` : "";
  }
  if (step === "choice") {
    const choice = String(first.choice ?? "").trim();
    if (!choice) return "";
    const probabilities =
      first.probabilities && typeof first.probabilities === "object"
        ? (first.probabilities as Record<string, unknown>)
        : {};
    const probability = Number(probabilities[choice]);
    return Number.isFinite(probability) ? `${choice}（機率 ${probability.toFixed(3)}）` : choice;
  }
  const score = Number(first.score);
  // 端點回的是連續值（例：3.628924…）：四捨五入到小數兩位，畫面才不會被小數塞滿。
  return Number.isFinite(score) ? `分數 ${score.toFixed(2)}（刻度 1–5）` : "";
}

/**
 * 跑一步測試。
 *
 * 用**表單上的候選值**（`config`／`secrets`），與存檔後執行時走同一支
 * `decodeCubeSettings()`；不寫資料庫、不改綁定。失敗一律回 `ok: false`，不丟例外
 * ——「端點連不上」是這個功能預期會遇到的結果，不是 500。
 */
export async function runDecisionTestStep(
  deps: Deps,
  installation: InstallationView,
  input: {
    config: Record<string, unknown>;
    secrets: Record<string, string>;
    step: DecisionTestStep;
  },
): Promise<DecisionTestOutcome> {
  const step = input.step;
  const label = DECISION_TEST_STEP_LABELS[step];
  const startedAt = Date.now();
  const timeoutMs = stepTimeoutMsOf(installation);
  let instance: DecisionInstance | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let controller: AbortController | null = null;
  try {
    const module: CubeModule = await loadCubeModule(deps.config.paths, installation.version);
    if (typeof module.create !== "function") {
      throw new Error("這顆 Cube 沒有匯出 create(ctx)，沒辦法執行決策測試");
    }
    const decoded = await decodeCubeSettings(deps, installation, module, {
      data: input.config,
      secrets: input.secrets,
    });
    instance = (await module.create({
      id: installation.version.cubeId,
      version: installation.version.version,
      config: decoded.config,
      secrets: decoded.secrets,
      log: (...args: unknown[]) => console.log(`[decision-test:${step}]`, ...args),
    })) as DecisionInstance;
    if (typeof instance?.decide !== "function") {
      throw new Error("這顆 Cube 的實例沒有 decide()，不支援決策測試");
    }

    controller = new AbortController();
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        // 先中止真的請求，再回一句人話；不然底層 fetch 會一直掛著。
        controller?.abort();
        reject(
          new Error(
            `超過 ${(timeoutMs / 1000).toFixed(0)} 秒沒有回應：這個模型太慢（或端點卡住），不適合當決策模型`,
          ),
        );
      }, timeoutMs);
    });
    const work = Promise.resolve(
      instance.decide({
        state: "",
        questions: [questionOf(step)],
        signal: controller.signal,
      }),
    );
    // 逾時後 work 才 reject 是常態：先接住，避免變成 unhandled rejection。
    work.catch(() => {});

    const raw = await Promise.race([work, timeout]);
    const ms = Date.now() - startedAt;
    return {
      ok: true,
      step,
      label,
      ms,
      message: `${label}通過`,
      answer: answerSummary(step, raw),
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
    if (timer) clearTimeout(timer);
    try {
      await instance?.close?.();
    } catch {
      // 關不掉不影響測試結果：cube 的資源回收失敗不該蓋掉真正的答案。
    }
  }
}
