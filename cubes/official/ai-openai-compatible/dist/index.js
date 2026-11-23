/**
 * Official OpenAI-compatible AI cube.
 * Runs inside a Bun Worker. The host injects ctx.config, ctx.secrets, ctx.fetch, ctx.log.
 */
export default {
  async create(ctx) {
    const baseUrl = String(ctx.config.baseUrl || "https://api.openai.com/v1").replace(/\/+$/, "");
    const defaultModel = String(ctx.config.model || "gpt-4.1-mini");

    /**
     * 端點特有的額外請求欄位（`config.extraBody`）。
     *
     * 為什麼需要：同一個 OpenAI 相容介面底下，各家模型的「開關」不在規格裡 ——
     * Qwen3 的思考要關得送 `chat_template_kwargs.enable_thinking=false`，
     * OpenAI 的推理要 `reasoning_effort`，vLLM 有 `top_k`／`repetition_penalty`。
     * 平台不認識這些名字，硬寫死等於只支援一種模型，所以原樣轉送。
     *
     * 併在最前面（平台上自己的欄位在後面），讓 `model`／`messages`／`stream`
     * 這類欄位**不可能**被 extraBody 蓋掉：蓋掉就是整條執行路徑壞掉，而那些
     * 值管理員在設定頁都有正式的欄位可以改。
     */
    const extraBody =
      ctx.config.extraBody &&
      typeof ctx.config.extraBody === "object" &&
      !Array.isArray(ctx.config.extraBody)
        ? ctx.config.extraBody
        : {};

    return {
      async *streamChat(req, signal) {
        const apiKey = ctx.secrets.OPENAI_API_KEY;
        if (!apiKey) throw new Error("OPENAI_API_KEY 尚未設定");

        const res = await ctx.fetch(`${baseUrl}/chat/completions`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify({
            ...extraBody,
            model: req.model || defaultModel,
            messages: req.messages,
            temperature: req.temperature ?? ctx.config.temperature ?? 0.7,
            max_tokens: req.maxTokens ?? ctx.config.maxTokens ?? 4096,
            stream: true,
            stream_options: { include_usage: true },
          }),
          signal,
        });

        if (!res.ok) {
          const text = await res.text().catch(() => "");
          throw new Error(`AI provider ${res.status}: ${text.slice(0, 300)}`);
        }
        if (!res.body) throw new Error("AI provider returned no body");

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        let usage = null;
        let sawDone = false;

        const handleLine = (line) => {
          const trimmed = line.trim();
          if (!trimmed.startsWith("data:")) return null;
          const data = trimmed.slice(5).trim();
          if (!data || data === "[DONE]") return null;
          try {
            return JSON.parse(data);
          } catch {
            return null;
          }
        };

        while (!sawDone) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() || "";
          for (const line of lines) {
            const json = handleLine(line);
            if (!json) continue;
            const delta = json.choices?.[0]?.delta?.content;
            if (typeof delta === "string" && delta.length > 0) {
              yield { type: "delta", text: delta };
            }
            if (json.usage) {
              usage = {
                promptTokens: json.usage.prompt_tokens ?? 0,
                completionTokens: json.usage.completion_tokens ?? 0,
              };
            }
            if (json.choices?.[0]?.finish_reason) sawDone = true;
          }
        }

        if (buffer) {
          const json = handleLine(buffer);
          const delta = json?.choices?.[0]?.delta?.content;
          if (typeof delta === "string" && delta.length > 0) yield { type: "delta", text: delta };
        }

        if (!usage) {
          const promptApprox = req.messages.reduce((n, m) => n + Math.ceil(String(m.content).length / 4), 0);
          usage = { promptTokens: promptApprox, completionTokens: 0 };
        }
        yield { type: "done", usage };
      },
    };
  },
};
