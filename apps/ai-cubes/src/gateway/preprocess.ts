/**
 * 前處理（`preprocess` 層）：agent 之前那一段，平台自己的固定管線。
 *
 * ## 這一層能做什麼、不能做什麼
 *
 * 它是「**選**」與「**轉**」，不是第二個引擎：
 *
 * | | 前處理 | agent |
 * | --- | --- | --- |
 * | 模型呼叫 | 0 或 1 次 | 反覆，到 `maxSteps` |
 * | 誰決定下一步 | 平台（管線寫死） | 模型 |
 * | 能用的能力 | 封閉輸出（決策、嵌入、查詢） | 全部 |
 *
 * 所以這裡沒有迴圈、沒有「再想一次」，而且只拿得到 `plan.preprocessTools`
 * 那幾顆工具（`ask_coder` 這種會再叫一顆模型的工具**不在**裡面，見
 * `packages/kernel/src/cubes.ts` 的 `SLOT_AUDIENCE`）。
 *
 * ## 目前的一步：裁工具
 *
 * 助手勾了 `decide`（＝這個助手准用決策模型）時，用決策模型問「這一輪需要哪幾顆
 * 工具」，只把需要的交給 agent —— 這是「最小權限」落在實作上的位置，也讓 prompt
 * 變短（工具規格是每次請求都送出去的）。
 *
 * 三個保守的地方，都是刻意的：
 *
 * 1. **沒勾 `decide` 就完全不跑**：既有助手不會因為這個功能改變行為。
 * 2. **候選少於兩顆就不問**：一顆工具的「裁」沒有意義，只是多花一次模型呼叫。
 * 3. **任何異常都退回全部**：插槽叫不到、端點壞掉、回空答案、答案對不上題號 ——
 *    一律當「沒有判斷」而不是「都不要」。少一顆工具是能力損失，而且**安靜**；
 *    多一顆只是 prompt 長一點。
 *
 * ## 為什麼不把題目文字寫進稽核
 *
 * 題目包含使用者的請求。稽核只收結構化欄位（`packages/kernel/src/audit.ts` 的
 * whitelist），所以這裡只記「問了幾顆、留了幾顆、花多久」。
 */
import { writeAudit } from "@aicubes/kernel";
import type { ExecutionPlan, ToolSpec } from "@aicubes/shared";
import type { Deps } from "../config";
import { loadSlotCube } from "../services/slot-cube";
import type { SlotCubeHandle } from "../services/slot-cube";

/** 前處理跑完留下的紀錄（給稽核與 log 用；不進執行計畫）。 */
export interface PreprocessStep {
  step: "trim_tools";
  ok: boolean;
  /** 問了決策模型幾顆工具。 */
  asked: number;
  /** 最後交給 agent 幾顆（含 `decide` 本身）。 */
  kept: number;
  latencyMs: number;
  /** 沒有真的判斷時的原因（給 log 與稽核的 `errorCode` 用）。 */
  note?: string;
}

/** 驅動這一步的工具名。它必須在前處理的允許清單裡，否則整步不跑。 */
const DECIDE_TOOL = "decide";

/** 決策題的兩個選項（`choice` 的 key 就是它可能回的答案）。 */
const NEED = "需要";
const UNNEEDED = "不需要";

/** 候選少於兩顆就不值得問：一顆的「裁」只會多花一次模型呼叫。 */
const MIN_CANDIDATES = 2;

/** 決策模型的等待上限；超過就當「沒有判斷」，不能讓前處理拖住整場執行。 */
const DECIDE_TIMEOUT_MS = 30_000;

/** 題目裡放使用者請求的上限（決策模型不需要全文）。 */
const QUESTION_MAX_CHARS = 1500;

export interface PreprocessInput {
  plan: ExecutionPlan;
  /** 使用者的請求（最後一則 user 訊息）；沒有就退回空字串。 */
  question: string;
  /**
   * 插槽載入器（給測試注入用）。省略＝真的去載目前綁定的 `systemone`。
   */
  loadSlot?: (slot: string) => Promise<SlotCubeHandle | null>;
}

/**
 * 跑前處理，**就地改寫** `plan.tools`（裁完的工具清單）。
 *
 * 呼叫時機要緊：必須在 `planHash`／簽信封**之前**。簽完之後才改計畫，等於簽了
 * 一份和實際執行不一樣的授權。
 */
export async function runPreprocess(
  deps: Deps,
  input: PreprocessInput,
): Promise<PreprocessStep[]> {
  const { plan } = input;
  const allowed = plan.preprocessTools;
  if (!allowed.some((tool) => tool.name === DECIDE_TOOL)) return [];
  if (!plan.systemone) return [];

  // `decide` 自己不算候選：它不是「要不要帶的工具」，是這一輪的裁判。
  const candidates: ToolSpec[] = plan.tools.filter((tool) => tool.name !== DECIDE_TOOL);
  if (candidates.length < MIN_CANDIDATES) return [];

  const startedAt = Date.now();
  const loader = input.loadSlot ?? ((slot: string) => loadSlotCube(deps, slot));
  let handle: SlotCubeHandle | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const controller = new AbortController();

  const finish = async (
    step: PreprocessStep,
    keptTools: ToolSpec[],
    detail: { errorCode?: string } = {},
  ): Promise<PreprocessStep[]> => {
    plan.tools = keptTools;
    await writeAudit(deps.store, {
      actorType: "system",
      action: "run.preprocess",
      resource: plan.runId,
      result: step.ok ? "allow" : "error",
      detail: {
        runId: plan.runId,
        step: step.step,
        count: step.asked,
        keptCount: step.kept,
        latencyMs: step.latencyMs,
        ...(detail.errorCode ? { errorCode: detail.errorCode } : {}),
      },
    });
    return [step];
  };

  try {
    handle = await loader("systemone");
    if (!handle) {
      // 插槽叫不到不是錯誤（信封是執行開始時簽的，中間可能被解綁）：工具留全部。
      return finish(
        {
          step: "trim_tools",
          ok: false,
          asked: 0,
          kept: plan.tools.length,
          latencyMs: Date.now() - startedAt,
          note: "決策插槽叫不到，工具全部保留",
        },
        plan.tools,
        { errorCode: "preprocess.slot_unavailable" },
      );
    }
    if (typeof handle.instance.decide !== "function") {
      return finish(
        {
          step: "trim_tools",
          ok: false,
          asked: 0,
          kept: plan.tools.length,
          latencyMs: Date.now() - startedAt,
          note: `${handle.cubeId} 沒有實作 decide()，工具全部保留`,
        },
        plan.tools,
        { errorCode: "preprocess.unsupported" },
      );
    }

    const question = questionTextOf(input.question);
    const questions = candidates.map((tool) => ({
      id: tool.name,
      type: "choice",
      instructions: `${question}這一輪需要動用「${tool.name}」這顆工具嗎？`,
      criteria: {
        [NEED]: tool.description,
        [UNNEEDED]: "這次的請求用不到它，直接回答就好。",
      },
    }));

    const work = Promise.resolve(
      handle.instance.decide({ state: question, questions, signal: controller.signal }),
    );
    // 逾時之後 `work` 才 reject 是常態：先接住，避免變成 unhandled rejection。
    work.catch(() => {});
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error(`決策模型超過 ${Math.round(DECIDE_TIMEOUT_MS / 1000)} 秒沒有回應`));
      }, DECIDE_TIMEOUT_MS);
    });
    const raw = await Promise.race([work, timeout]);

    const chose = choicesOf(raw);
    // **只有明確回「不需要」才拿掉**：答案缺漏、形狀不對、回了別的 key 一律保留。
    const kept = candidates.filter((tool) => chose[tool.name] !== UNNEEDED);
    if (kept.length === 0) {
      return finish(
        {
          step: "trim_tools",
          ok: false,
          asked: candidates.length,
          kept: plan.tools.length,
          latencyMs: Date.now() - startedAt,
          note: "決策模型說一顆都不需要，退回全部（避免安靜地失去能力）",
        },
        plan.tools,
        { errorCode: "preprocess.all_dropped" },
      );
    }

    const keptNames = new Set(kept.map((tool) => tool.name));
    const trimmed = plan.tools.filter(
      (tool) => tool.name === DECIDE_TOOL || keptNames.has(tool.name),
    );
    return finish(
      {
        step: "trim_tools",
        ok: true,
        asked: candidates.length,
        kept: trimmed.length,
        latencyMs: Date.now() - startedAt,
      },
      trimmed,
    );
  } catch (error) {
    // 任何失敗都留全部：前處理壞掉不該讓使用者少能力，只該多一筆紀錄。
    return finish(
      {
        step: "trim_tools",
        ok: false,
        asked: candidates.length,
        kept: plan.tools.length,
        latencyMs: Date.now() - startedAt,
        note: (error as Error).message,
      },
      plan.tools,
      { errorCode: "preprocess.failed" },
    );
  } finally {
    if (timer) clearTimeout(timer);
    try {
      await handle?.close();
    } catch (error) {
      console.warn(`[preprocess] 關閉 ${handle?.cubeId ?? "systemone"} 失敗：${(error as Error).message}`);
    }
  }
}

/** 把使用者請求收成一段可讀的題目文字（太長就截，決策模型不需要全文）。 */
function questionTextOf(question: string): string {
  const text = question.trim();
  if (!text) return "使用者只送出了空白內容。";
  const clipped = text.length > QUESTION_MAX_CHARS ? `${text.slice(0, QUESTION_MAX_CHARS)}…` : text;
  return `使用者的請求：${clipped}\n`;
}

/**
 * 答案 → 「題號 → 選了哪個 key」。
 *
 * 題號在我們送出的 `questions[].id`（＝工具名），決策插槽會原樣帶回來；形狀不對
 * 的項目直接跳過（跳過＝保留，見上面的保守規則）。
 */
function choicesOf(raw: unknown): Record<string, string> {
  const answers = Array.isArray(raw) ? raw : [];
  const chosen: Record<string, string> = {};
  for (const answer of answers) {
    if (!answer || typeof answer !== "object") continue;
    const item = answer as { id?: unknown; choice?: unknown };
    const id = typeof item.id === "string" ? item.id : "";
    const choice = typeof item.choice === "string" ? item.choice : "";
    if (!id || !choice) continue;
    chosen[id] = choice;
  }
  return chosen;
}
