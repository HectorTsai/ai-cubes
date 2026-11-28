/**
 * Official OpenAI-compatible embedding cube（`embedding.provider ^1.0`）。
 *
 * 契約：`embed({ texts, signal? }) → { vectors: number[][], model, dim }`
 *
 * 回傳的 `dim` 一定要跟設定的 `dimensions` 一致：平台拿它當「同一個向量空間」的
 * 判準，兩個不同的值混在一起算餘弦只會得到看起來像分數的垃圾。
 */
import type { CubeContext, CubeModule } from "@aicubes/cube-sdk";

/** `embedding.provider ^1.0` 的請求與回應。 */
export interface EmbedRequest {
  texts?: unknown[];
  signal?: AbortSignal;
}

export interface EmbedResult {
  vectors: number[][];
  model: string;
  dim: number;
}

export interface EmbeddingInstance {
  embed(req: EmbedRequest): Promise<EmbedResult>;
}

/** 端點回的 `data[]` 我們只信這兩個欄位。 */
interface EmbeddingRow {
  index?: unknown;
  embedding?: unknown;
}

export default {
  async create(ctx: CubeContext): Promise<EmbeddingInstance> {
    const baseUrl = String(ctx.config.baseUrl || "https://api.openai.com/v1").replace(/\/+$/, "");
    const model = String(ctx.config.model || "text-embedding-3-small");
    const dimensions = Number(ctx.config.dimensions || 0);
    // `ctx.fetch` 只有 worker 內的呼叫端會給；沒給就退回全局 fetch（不改變原本行為）。
    const doFetch = ctx.fetch ?? fetch;

    return {
      async embed(req) {
        // 金鑰名由這顆 Cube 自己的 `config.schema.json` 宣告（`apiKey`／`writeOnly`）。
        const apiKey = ctx.secrets.apiKey;
        if (!apiKey) throw new Error("API Key 尚未設定：請到「綁定與版本 → 設定」填上");
        const texts = Array.isArray(req?.texts) ? req.texts.map((text) => String(text)) : [];
        if (texts.length === 0) return { vectors: [], model, dim: dimensions };
        const body: { model: string; input: string[]; dimensions?: number } = { model, input: texts };
        if (dimensions > 0) body.dimensions = dimensions;
        const res = await doFetch(`${baseUrl}/embeddings`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
          body: JSON.stringify(body),
          signal: req?.signal,
        });
        if (!res.ok) {
          const detail = await res.text().catch(() => "");
          throw new Error(`embeddings ${res.status}: ${detail.slice(0, 300)}`);
        }
        const json = (await res.json()) as { data?: EmbeddingRow[] };
        const rows = Array.isArray(json?.data) ? json.data : [];
        const vectors = rows
          .slice()
          .sort((left, right) => Number(left.index ?? 0) - Number(right.index ?? 0))
          .map((row) => (Array.isArray(row.embedding) ? row.embedding.map(Number) : []));
        const dim = vectors[0]?.length ?? dimensions;
        if (dimensions > 0 && dim !== dimensions) {
          throw new Error(`嵌入維度不符：設定 ${dimensions}，端點回 ${dim}`);
        }
        return { vectors, model, dim };
      },
    };
  },
} satisfies CubeModule;
