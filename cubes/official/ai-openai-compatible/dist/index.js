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

        /**
         * 工具規格 → OpenAI 的 `tools` 陣列。
         *
         * 平台送進來的是 `ToolSpec`（`name`／`description`／`parameters`），
         * 這裡只做形狀轉換，不改內容：參數 schema 是平台寫的，這一層不該有
         * 自己的意見。空陣列時**不送** `tools`（有些端點看到空陣列會回 400）。
         */
        const toolSpecs = Array.isArray(req.tools) ? req.tools : [];
        const toolsPayload =
          toolSpecs.length > 0
            ? {
                tools: toolSpecs.map((tool) => ({
                  type: "function",
                  function: {
                    name: tool.name,
                    description: tool.description,
                    parameters: tool.parameters || { type: "object", properties: {} },
                  },
                })),
                tool_choice: "auto",
              }
            : {};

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
            ...toolsPayload,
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
        let finishReason = null;

        /**
         * 串流裡的工具呼叫是**碎片**：`id`、`function.name` 只在第一塊出現，
         * `function.arguments` 是一段一段的 JSON 字串（可能被切成兩半）。
         * 所以依 `index` 累積，最後才組合成完整的一次呼叫。
         */
        const toolCalls = new Map();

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

        const absorbToolDeltas = (delta) => {
          if (!Array.isArray(delta?.tool_calls)) return;
          for (const piece of delta.tool_calls) {
            const index = Number(piece.index ?? toolCalls.size);
            const current = toolCalls.get(index) ?? { id: "", name: "", arguments: "" };
            if (piece.id) current.id = piece.id;
            if (piece.function?.name) current.name += piece.function.name;
            if (typeof piece.function?.arguments === "string") {
              current.arguments += piece.function.arguments;
            }
            toolCalls.set(index, current);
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
            const choice = json.choices?.[0];
            const delta = choice?.delta?.content;
            if (typeof delta === "string" && delta.length > 0) {
              yield { type: "delta", text: delta };
            }
            absorbToolDeltas(choice?.delta);
            if (json.usage) {
              usage = {
                promptTokens: json.usage.prompt_tokens ?? 0,
                completionTokens: json.usage.completion_tokens ?? 0,
              };
            }
            if (choice?.finish_reason) {
              finishReason = choice.finish_reason;
              sawDone = true;
            }
          }
        }

        if (buffer) {
          const json = handleLine(buffer);
          const choice = json?.choices?.[0];
          const delta = choice?.delta?.content;
          if (typeof delta === "string" && delta.length > 0) yield { type: "delta", text: delta };
          absorbToolDeltas(choice?.delta);
        }

        // 工具呼叫要排在 `done` 之前：agent 得先拿到「要呼叫什麼」才能決定下一步。
        for (const [index, call] of [...toolCalls.entries()].sort((a, b) => a[0] - b[0])) {
          let args = {};
          if (call.arguments) {
            try {
              args = JSON.parse(call.arguments);
            } catch {
              // 模型吐了不完整的 JSON：原樣留著，讓平台端的 schema 驗證去報錯，
              // 比在這裡默默吞掉好除錯。
              args = { __raw: call.arguments };
            }
          }
          yield {
            type: "tool_call",
            id: call.id || `call-${index}`,
            name: call.name,
            args,
          };
        }

        if (!usage) {
          const promptApprox = req.messages.reduce((n, m) => n + Math.ceil(String(m.content).length / 4), 0);
          usage = { promptTokens: promptApprox, completionTokens: 0 };
        }
        yield { type: "done", usage, finishReason: finishReason || "stop" };
      },
    };
  },
};
