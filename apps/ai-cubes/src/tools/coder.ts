/**
 * `ask_coder` —— 把「要一段程式碼」這件事交給**程式碼插槽**（`coder`）。
 *
 * ## 為什麼這是一顆工具，而不是助手自己產
 *
 * 助手用的 AI 模型擅長「對話＋工具呼叫」，但實測它在「只輸出一個 `<svg>`」這種
 * 任務上會失手：多講幾句廢話、把資料值直接當 y 座標填（圖上下顛倒）、或吐一段
 * 被截斷的程式碼。那些錯不是模型笨，是**任務與提示詞不匹配**。程式碼插槽用固定
 * 的「只回程式碼」提示詞與低溫採樣做同一件事，成功率就是不同。
 *
 * 所以這顆工具的職責只有一個：**叫得動插槽，把插槽產出的程式碼原樣帶回來**。
 * 它自己不產生任何程式碼，也不猜插槽回了什麼形狀以外的事。
 *
 * ## 沒綁程式碼插槽時
 *
 * 插槽沒綁定**不算錯誤**，這一顆工具在執行前就被篩掉了（`requiresSlot: "coder"`，
 * 見 `listRunnableToolSpecs()`）—— 模型看不到它，會直接用人工智慧插槽自己畫。
 *
 * 底下那段 `SELF_SERVE_MESSAGE` 是備援：信封是執行開始那一刻簽的，若管理員在這中間
 * 把綁定拿掉（或 cube 檔案不見），工具還是可能被叫到。那時回 `ok: true` 加上一句
 * 「這次你自己完成」，讓模型在**同一輪**接著做，而不是把工具錯誤當成中止訊號。
 */
import type { ToolResult } from "@aicubes/shared";
import type { ToolDefinition } from "./types";

/** 程式碼產出可能很長（整份 SVG／模組），截一半等於壞掉，所以上限放寬。 */
const CODER_RESULT_MAX_BYTES = 32 * 1024;

/**
 * 程式碼插槽的執行上限。
 *
 * 工具預設 15 秒是為「查一次資料庫」設計的；叫另一顆模型寫程式動輒數十秒，
 * 在本機跑的 coder 模型更慢，沿用 15 秒會把「慢但正確」變成「工具逾時」。
 * 這裡給 180 秒，超過就真的是端點卡住了。
 */
const CODER_TIMEOUT_MS = 180_000;

/**
 * 插槽叫不到時回給模型的話。
 *
 * 刻意回 `ok: true`：這不是工具失敗，是「這台沒有這個能力」。寫成錯誤會讓模型
 * 停下來報告，使用者的體感就是「畫一張圖也要出一顆紅字」。
 */
const SELF_SERVE_MESSAGE = [
  "這台平台目前叫不到「程式碼插槽」（coder），所以這次拿不到專門寫程式的模型。",
  "請你自己完成這個任務：直接產出結果（例如自己寫出完整的 SVG），不要停下來等工具。",
].join("");

/**
 * 換過模型時附在結果最後的註記。
 *
 * 為什麼要講：插槽設定了一條「快 → 中等 → 高思考」的模型鏈，失敗會自動換下一個
 * （v1.1.0）。**使用者看到圖的時候完全不知道前面失敗過兩次**，而那正是「這個端點
 * 到底穩不穩」的唯一線索 —— 不講，等於把問題留在黑盒子裡。
 *
 * 為什麼放在 content 而不是別的欄位：`ToolResult` 只有 `ok`／`content` 兩個欄位
 * （`@aicubes/shared`），沒有地方放結構化的備註。所以放在**程式碼之後、用〔〕
 * 包住的一行**，並在工具描述裡明講「那不是程式碼」。放在前面會讓模型誤以為它是
 * 程式碼的第一行；放在後面就算被貼上也只是一行註解，不會破壞前面那段程式碼。
 */
function attemptNote(attempts: { model: string; ok: boolean; reason?: string }[]): string {
  const failed = attempts
    .filter((attempt) => !attempt.ok)
    .map((attempt) => `${attempt.model}（${attempt.reason ?? "失敗"}）`);
  const winner = attempts[attempts.length - 1];
  if (!winner || failed.length === 0) return "";
  return `〔程式碼插槽換過模型：${failed.join(" → ")} → ${winner.model} 成功。這一行是執行註記，不是程式碼。〕`;
}

export const coderTool: ToolDefinition = {
  requiresSlot: "coder",
  timeoutMs: CODER_TIMEOUT_MS,
  maxResultBytes: CODER_RESULT_MAX_BYTES,
  spec: {
    name: "ask_coder",
    description:
      "請「程式碼插槽」裡的專門模型寫一段程式碼：SVG 圖表、資料視覺化、較長的程式片段。" +
      "需求裡要把資料、座標、輸出格式講清楚（它看不到這段對話，只看到你寫的 prompt）。" +
      "回來的內容就是程式碼本身，可以直接使用或附給使用者。" +
      "插槽設了備援模型時它會自己換模型重試；換過的話結果最後多一行〔…〕註記，那不是程式碼，貼上時不要包含它。" +
      "簡單的問答或一兩行程式不必叫它，自己回答就好。",
    parameters: {
      type: "object",
      properties: {
        prompt: {
          type: "string",
          maxLength: 8000,
          description:
            "要它寫什麼：包含資料（例如「4 個資料點 10、90、30、70」）、尺寸、輸出格式（例如「只輸出一個 <svg> 標籤」）。它看不到對話，缺的條件要自己補。",
        },
        task: {
          type: "string",
          maxLength: 80,
          description: "簡短標籤，例如「折線圖」「TypeScript 函式」；只是給提示詞一個標題。",
        },
        constraints: {
          type: "array",
          maxItems: 8,
          items: { type: "string", maxLength: 200 },
          description: "一行一條限制，例如「不要用外部字型」「viewBox 固定 0 0 200 200」。",
        },
      },
      required: ["prompt"],
      additionalProperties: false,
    },
  },

  async run(ctx, args): Promise<ToolResult> {
    const prompt = typeof args.prompt === "string" ? args.prompt.trim() : "";
    if (!prompt) return { ok: false, content: "ask_coder 需要 prompt：要寫什麼、條件是什麼。" };

    if (!ctx.loadSlot) {
      return {
        ok: false,
        content: "這次執行沒有插槽載入器，叫不到程式碼插槽（這是平台的執行環境問題，不是插槽沒綁）。",
      };
    }

    const handle = await ctx.loadSlot("coder");
    if (!handle) return { ok: true, content: SELF_SERVE_MESSAGE };

    try {
      if (typeof handle.instance.run !== "function") {
        return {
          ok: false,
          content: `綁定的 ${handle.cubeId}@${handle.version} 沒有實作插槽動作（run），所以不能寫程式碼。請換一顆 coder-cube。`,
        };
      }
      const task = typeof args.task === "string" ? args.task.trim() : "";
      const constraints = Array.isArray(args.constraints)
        ? args.constraints.map((line) => String(line).trim()).filter((line) => line.length > 0)
        : [];

      const result = (await handle.instance.run("generate", {
        prompt,
        ...(task ? { task } : {}),
        ...(constraints.length > 0 ? { constraints } : {}),
      })) as {
        text?: unknown;
        attempts?: { model?: unknown; ok?: unknown; reason?: unknown }[];
      } | null | undefined;

      const text = typeof result?.text === "string" ? result.text.trim() : "";
      if (!text) {
        return {
          ok: false,
          content: `${handle.cubeId}@${handle.version} 回了空的內容：可能是端點出錯、被內容政策擋掉，或回覆長度上限太小被截斷。`,
        };
      }

      /**
       * 換過模型就把過程附在後面（見 `attemptNote`）。
       *
       * cube 沒有回 `attempts` 時（舊版 coder-cube）就當作「一次就過」，
       * 不要因此把結果變成錯誤 —— 這個欄位是**額外的資訊**，不是契約。
       */
      const attempts = Array.isArray(result?.attempts)
        ? result.attempts
            .filter((item) => item && typeof item.model === "string")
            .map((item) => ({
              model: String(item.model),
              ok: item.ok === true,
              reason: typeof item.reason === "string" ? item.reason : "",
            }))
        : [];
      const note = attempts.length > 1 ? attemptNote(attempts) : "";
      return { ok: true, content: note ? `${text}\n\n${note}` : text };
    } finally {
      // 關掉 cube 不該蓋掉真正的結果：關失敗只記一行，工具照樣回它產出的東西。
      try {
        await handle.close();
      } catch (error) {
        console.warn(`[tool:ask_coder] 關閉 ${handle.cubeId} 失敗：${(error as Error).message}`);
      }
    }
  },
};
