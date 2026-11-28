/**
 * Official basic guard policy cube.
 *
 * Kept as a declarative, auditable ruleset. The platform loads the same rules
 * from this cube at request time (with a built-in fallback).
 *
 * 型別只在 `import type` 裡：cube 是 zip 散布物，裝到別台機器上沒有
 * `node_modules` 可解析，所以執行期不能 import 這個套件。
 */
import type { CubeContext, CubeModule } from "@aicubes/cube-sdk";

/** 進來的請求信封（平台只保證 `messages[].content` 是字串）。 */
interface GuardInput {
  messages?: { content?: unknown }[];
}

/** 給 `gateway/policy.ts` 的判定結果。 */
export interface GuardDecision {
  decision: "allow" | "deny";
  reasons: string[];
}

export default {
  async create(ctx: CubeContext) {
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
      evaluate(input: GuardInput): GuardDecision {
        const json = JSON.stringify(input);
        const reasons: string[] = [];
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
} satisfies CubeModule;
