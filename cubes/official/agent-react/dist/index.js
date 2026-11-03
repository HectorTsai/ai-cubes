/**
 * Official ReAct agent cube (MVP).
 * ctx.ai is the host-wired AI cube instance.
 * ctx.skill contains the selected SKILL.md content.
 */
export default {
  async create(ctx) {
    return {
      async *run(input) {
        const messages = [];
        if (ctx.skill && ctx.skill.content) {
          messages.push({ role: "system", content: ctx.skill.content });
        }
        for (const message of input.messages || []) {
          messages.push({ role: message.role, content: message.content });
        }

        let promptTokens = 0;
        let completionTokens = 0;

        for await (const event of ctx.ai.streamChat({
          messages,
          model: ctx.config.model,
          temperature: ctx.config.temperature,
          maxTokens: ctx.config.maxTokens,
        })) {
          if (event.type === "delta") {
            yield { type: "message.delta", delta: event.text };
          } else if (event.type === "done") {
            promptTokens = event.usage?.promptTokens ?? 0;
            completionTokens = event.usage?.completionTokens ?? 0;
          }
        }

        yield { type: "usage", promptTokens, completionTokens };
      },
    };
  },
};
