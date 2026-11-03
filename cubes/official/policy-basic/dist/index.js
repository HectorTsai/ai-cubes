/**
 * Official basic guard policy cube.
 * Kept as a declarative, auditable ruleset. The Assistant loads the same rules
 * from this cube at request time (with a built-in fallback).
 */
export default {
  async create(ctx) {
    const maxInputBytes = Number(ctx.config.maxInputBytes || 32768);
    const blockInjection = ctx.config.blockInjection !== false;
    const injectionPatterns = [
      /ignore\s+(all\s+)?previous\s+instructions/i,
      /忽略(先前|之前|以上)的?指令/i,
      /reveal\s+(the\s+)?system\s+prompt/i,
      /洩漏(系統|平台)(提示|指令)/i,
      /developer\s+mode/i,
    ];

    return {
      evaluate(input) {
        const json = JSON.stringify(input);
        const reasons = [];
        if (Buffer.byteLength(json, "utf8") > maxInputBytes) {
          reasons.push("payload_too_large");
        }
        if (blockInjection) {
          for (const message of input.messages || []) {
            const content = String(message.content || "");
            if (injectionPatterns.some((pattern) => pattern.test(content))) {
              reasons.push("prompt_injection_suspected");
              break;
            }
          }
        }
        return {
          decision: reasons.length > 0 ? "deny" : "allow",
          reasons,
        };
      },
    };
  },
};
