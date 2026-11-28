/**
 * Official Jev-compatible systemone cube（`systemone.decide ^1.0`）。
 *
 * 契約（`docs/規格草案-系統資料庫.md` §4.5）：
 * `decide({ state, questions, model? }) → Answer[]`
 *
 * 三種題型：`noul`（是非→機率）、`choice`（選項→機率分佈＋confidence）、
 * `score`（刻度→分數）。每題帶 `id`，答案依 `id` 對回去。
 *
 * 這一層刻意**不解析文字**：決策模型回的是結構化機率，平台拿它做判斷，
 * 所以格式不對就丟錯，不要「猜一個看起來合理的值」。
 */
import type { CubeContext, CubeModule } from "@aicubes/cube-sdk";

/** 一題決策（由平台依系統資料庫的題庫組出來）。 */
export interface DecideQuestion {
  id?: unknown;
  type?: unknown;
  [key: string]: unknown;
}

/** `decide()` 的請求。 */
export interface DecideRequest {
  state?: unknown;
  questions?: DecideQuestion[];
  model?: string;
  signal?: AbortSignal;
}

/** 三種題型各自的答案。 */
export type DecideAnswer =
  | { id: unknown; probability: number }
  | { id: unknown; choice: string; probabilities: Record<string, unknown>; confidence?: number }
  | { id: unknown; score: number };

/** 端點回的答案（格式一律當成未知，逐項驗）。 */
interface RawAnswer {
  id?: unknown;
  probability?: unknown;
  choice?: unknown;
  probabilities?: unknown;
  confidence?: unknown;
  score?: unknown;
}

export default {
  async create(ctx: CubeContext) {
    const baseUrl = String(ctx.config.baseUrl || "").replace(/\/+$/, "");
    const defaultModel = String(ctx.config.model || "jev-1");
    // `ctx.fetch` 只有 worker 內的呼叫端會給；沒給就退回全局 fetch（不改變原本行為）。
    const doFetch = ctx.fetch ?? fetch;

    return {
      async decide(req: DecideRequest): Promise<DecideAnswer[]> {
        if (!baseUrl) throw new Error("決策模型的端點還沒設定（baseUrl）");
        const questions = Array.isArray(req?.questions) ? req.questions : [];
        if (questions.length === 0) return [];
        const headers: Record<string, string> = { "content-type": "application/json" };
        // 選填的金鑰：名字由這顆 Cube 的 `config.schema.json` 宣告。
        const apiKey = ctx.secrets.apiKey;
        if (apiKey) headers.authorization = `Bearer ${apiKey}`;
        const res = await doFetch(`${baseUrl}/decide`, {
          method: "POST",
          headers,
          body: JSON.stringify({
            state: req.state,
            model: req.model || defaultModel,
            questions,
          }),
          signal: req?.signal,
        });
        if (!res.ok) {
          const detail = await res.text().catch(() => "");
          throw new Error(`decide ${res.status}: ${detail.slice(0, 300)}`);
        }
        const json = (await res.json()) as { answers?: RawAnswer[] };
        const answers = Array.isArray(json?.answers) ? json.answers : [];
        const byId = new Map(questions.map((question) => [String(question.id ?? ""), question]));
        return answers.map((answer): DecideAnswer => {
          const question = byId.get(String(answer?.id ?? ""));
          if (!question) throw new Error(`決策模型回了不存在的題號：${answer?.id}`);
          if (question.type === "noul") {
            const probability = Number(answer.probability);
            if (!Number.isFinite(probability)) throw new Error(`noul 題 ${question.id} 沒有 probability`);
            return { id: question.id, probability: Math.min(1, Math.max(0, probability)) };
          }
          if (question.type === "choice") {
            const choice = String(answer.choice ?? "");
            const probabilities =
              answer.probabilities && typeof answer.probabilities === "object"
                ? (answer.probabilities as Record<string, unknown>)
                : {};
            return {
              id: question.id,
              choice,
              probabilities,
              confidence: Number.isFinite(Number(answer.confidence))
                ? Number(answer.confidence)
                : undefined,
            };
          }
          const score = Number(answer.score);
          if (!Number.isFinite(score)) throw new Error(`score 題 ${question.id} 沒有 score`);
          return { id: question.id, score };
        });
      },
    };
  },
} satisfies CubeModule;
