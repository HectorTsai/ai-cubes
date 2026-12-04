/**
 * `decide` —— 把「在幾個已經講好的選項裡挑一個」交給**決策插槽**（`systemone`）。
 *
 * ## 為什麼這是一顆工具
 *
 * 決策模型（System One）的輸出是**封閉的**：給它幾個帶說明的候選，它回每個候選的
 * 機率，不生成任何文字。這正好是「模型可以幫你選，但不會替你寫東西」的能力，所以
 * 它兩層都能用（`layers` 由插槽的 `SLOT_AUDIENCE` 推導，見 `packages/kernel/src/cubes.ts`）：
 *
 * - agent 層：把 `decide` 當工具，由模型決定什麼時候要問。（先用便宜的判斷做分類或
 *   挑候選，省一次大模型的推理。）
 * - 前處理層：平台管線自己叫（`gateway/preprocess.ts` 的「裁工具」），不需要調度模型。
 *
 * ## 候選項從哪裡來
 *
 * **只能來自呼叫者**（這個工具的 `options` 參數、或前處理從平台狀態組出來的清單）。
 * 絕不由決策模型自己生成 —— 它只回「給定選項中哪一個」，不回答「下一步做什麼」。
 * 這一條是分層的底線：能自己長出候選項的東西，就是調度器（agent），不是決策模型。
 *
 * ## 為什麼要自己寫一筆稽核
 *
 * 每一次決策都要留紀錄（誰問的、題型、幾個候選、選了第幾個、信心多少）。通用的
 * `tool.call` 稽核只記名字與耗時，看不出「選了什麼」，所以這一顆自己補一筆
 * `decision.decide`。**題目文字與候選項的文字不進稽核**（稽核只收結構化欄位，
 * 自由文字一律不寫）。
 */
import { writeAudit } from "@aicubes/kernel";
import type { ToolResult } from "@aicubes/shared";
import type { ToolContext, ToolDefinition } from "./types";

/**
 * 決策模型的速度上限。
 *
 * 工具預設 15 秒是為「查一次資料庫」設計的；決策模型在本機跑（`d3:2b` 實測 3.7–4.2
 * 秒／題）或走雲端（0.6–0.7 秒），多問幾題時 15 秒會誤殺「慢但正確」的那一種。
 */
const DECIDE_TIMEOUT_MS = 30_000;

/** 一題決策最多幾個候選：端點對 `choice` 的上限是 255，但人類看得懂的是十個以內。 */
const MAX_OPTIONS = 10;

/** 決策插槽回的答案（只宣告我們用得到的欄位，其餘照原樣忽略）。 */
interface DecideAnswer {
  choice?: unknown;
  probabilities?: unknown;
  confidence?: unknown;
}

export const decideTool: ToolDefinition = {
  requiresSlot: "systemone",
  timeoutMs: DECIDE_TIMEOUT_MS,
  spec: {
    name: "decide",
    description:
      "請「決策模型」在你**已經列好的選項**裡挑一個，並回傳每個選項的機率。" +
      "它只會選、不會寫字：適合分類、挑候選、二選一判斷；不適合要它產生內容。" +
      "候選項必須由你提供（它看不到這段對話）。拿不到答案時自己判斷，不要停下來。",
    parameters: {
      type: "object",
      properties: {
        question: {
          type: "string",
          maxLength: 1000,
          description: "要它判斷的問題，例如「使用者的請求屬於哪一類？」",
        },
        options: {
          type: "array",
          maxItems: MAX_OPTIONS,
          items: { type: "string", maxLength: 120 },
          description: "候選項（2–10 個），每一項就是它可能回的答案；不要放重複的。",
        },
        context: {
          type: "string",
          maxLength: 4000,
          description: "判斷依據：把相關的資料、使用者的請求整理成一段文字（它只看得到這裡）。",
        },
      },
      required: ["question", "options"],
      additionalProperties: false,
    },
  },

  async run(ctx, args): Promise<ToolResult> {
    const question = typeof args.question === "string" ? args.question.trim() : "";
    if (!question) return { ok: false, content: "decide 需要 question：要它判斷什麼。" };

    const rawOptions = Array.isArray(args.options) ? args.options : [];
    const options: string[] = [];
    for (const raw of rawOptions) {
      const option = typeof raw === "string" ? raw.trim() : "";
      if (!option) continue;
      if (options.includes(option)) {
        return { ok: false, content: `候選項重複了：「${option}」。每一項都要不一樣，它才有得挑。` };
      }
      options.push(option);
    }
    if (options.length < 2) {
      return { ok: false, content: "decide 至少要兩個候選項：只有一個選項時不需要問決策模型。" };
    }
    if (options.length > MAX_OPTIONS) {
      return { ok: false, content: `候選項最多 ${MAX_OPTIONS} 個（收到 ${options.length} 個）。` };
    }

    if (!ctx.loadSlot) {
      return {
        ok: false,
        content: "這次執行沒有插槽載入器，叫不到決策插槽（這是平台的執行環境問題，不是插槽沒綁）。",
      };
    }

    const handle = await ctx.loadSlot("systemone");
    if (!handle) {
      // 不當成錯誤：信封是執行開始時簽的，中間可能被解綁。回 `ok: true` 讓模型
      // 在同一輪自己判斷，而不是把「這台沒有這個能力」變成中止訊號。
      return {
        ok: true,
        content: [
          "這台平台目前叫不到「決策插槽」（systemone）。",
          "請你自己依現有資訊判斷，不要停下來等工具。",
        ].join(""),
      };
    }

    const startedAt = Date.now();
    const state = typeof args.context === "string" ? args.context.trim() : "";
    const criteria: Record<string, string> = {};
    for (const option of options) criteria[option] = "";

    try {
      if (typeof handle.instance.decide !== "function") {
        return {
          ok: false,
          content: `綁定的 ${handle.cubeId}@${handle.version} 沒有實作 decide()，所以不能做決策。請換一顆 systemone-cube。`,
        };
      }
      const raw = await handle.instance.decide({
        state,
        questions: [{ id: "decide-1", type: "choice", instructions: question, criteria }],
      });

      const answer = (Array.isArray(raw) ? raw[0] : null) as DecideAnswer | null;
      const chosen = typeof answer?.choice === "string" ? answer.choice.trim() : "";
      if (!chosen) {
        const message = `${handle.cubeId}@${handle.version} 回了空的答案：端點可能出錯、被內容政策擋掉，或這一題它挑不出來。`;
        await recordDecision(ctx, {
          handle,
          options,
          chosenIndex: null,
          confidence: null,
          latencyMs: Date.now() - startedAt,
          ok: false,
        });
        return { ok: false, content: message };
      }

      const probabilities =
        answer?.probabilities && typeof answer.probabilities === "object"
          ? (answer.probabilities as Record<string, unknown>)
          : {};
      const confidence = Number(probabilities[chosen]);
      const chosenIndex = options.indexOf(chosen);
      await recordDecision(ctx, {
        handle,
        options,
        chosenIndex: chosenIndex >= 0 ? chosenIndex : null,
        confidence: Number.isFinite(confidence) ? confidence : null,
        latencyMs: Date.now() - startedAt,
        ok: true,
      });

      const lines = [`決策結果：${chosen}`];
      if (Number.isFinite(confidence)) lines.push(`（機率 ${confidence.toFixed(3)}）`);
      const others = options
        .filter((option) => option !== chosen)
        .map((option) => {
          const value = Number(probabilities[option]);
          return Number.isFinite(value) ? `${option} ${value.toFixed(3)}` : option;
        });
      if (others.length > 0) lines.push(`\n其他候選：${others.join("、")}`);
      // 決策模型**只回「選了哪一個」**，不保證那個答案一定對：提醒模型這是判斷
      // 依據的一部分，不是結論本身。
      lines.push("\n（這是選項之間的相對偏好，不是事實查核。）");
      return { ok: true, content: lines.join("") };
    } catch (error) {
      await recordDecision(ctx, {
        handle,
        options,
        chosenIndex: null,
        confidence: null,
        latencyMs: Date.now() - startedAt,
        ok: false,
      });
      return {
        ok: false,
        content: `${handle.cubeId}@${handle.version} 決策失敗：${(error as Error).message}`,
      };
    } finally {
      // 關掉 cube 不該蓋掉真正的結果：關失敗只記一行，工具照樣回它的答案。
      try {
        await handle.close();
      } catch (error) {
        console.warn(`[tool:decide] 關閉 ${handle.cubeId} 失敗：${(error as Error).message}`);
      }
    }
  },
};

/**
 * 每一次決策都留一筆稽核。
 *
 * 只寫結構化欄位（題型、候選數、選了第幾個、信心、耗時）—— 題目與選項的文字
 * **不進稽核**，理由跟 `packages/kernel/src/audit.ts` 的 whitelist 一樣：稽核要能
 * 長期保存，自由文字會把別人的資料留在裡面。
 */
async function recordDecision(
  ctx: Pick<ToolContext, "store" | "runId">,
  input: {
    handle: { cubeId: string; version: string };
    options: string[];
    chosenIndex: number | null;
    confidence: number | null;
    latencyMs: number;
    ok: boolean;
  },
): Promise<void> {
  await writeAudit(ctx.store, {
    actorType: "agent",
    action: "decision.decide",
    resource: input.handle.cubeId,
    result: input.ok ? "allow" : "error",
    detail: {
      runId: ctx.runId,
      slot: "systemone",
      cubeId: input.handle.cubeId,
      cubeVersion: input.handle.version,
      step: "choice",
      count: input.options.length,
      ...(input.chosenIndex === null ? {} : { chosenIndex: input.chosenIndex }),
      ...(input.confidence === null ? {} : { confidence: input.confidence }),
      latencyMs: input.latencyMs,
      ...(input.ok ? {} : { errorCode: "decision.failed" }),
    },
  });
}
