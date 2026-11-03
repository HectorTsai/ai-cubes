/**
 * Official OpenAI-compatible AI cube.
 * Runs inside a Bun Worker. The host injects ctx.config, ctx.secrets, ctx.fetch, ctx.log.
 */
export default {
  async create(ctx) {
    const baseUrl = String(ctx.config.baseUrl || "https://api.openai.com/v1").replace(/\/+$/, "");
    const defaultModel = String(ctx.config.model || "gpt-4.1-mini");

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
