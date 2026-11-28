import type { Deps } from "../config";
import { resolveSlot } from "@aicubes/kernel";
import { resolveCubeRuntime } from "../services/cube-runtime";

interface PolicyResult {
  decision: "allow" | "rewrite" | "deny";
  reasons: string[];
}

const cache = new Map<string, { evaluate(input: unknown): PolicyResult }>();

function fallbackEvaluate(input: { messages?: { content?: string }[] }): PolicyResult {
  const reasons: string[] = [];
  const encoded = JSON.stringify(input);
  if (Buffer.byteLength(encoded, "utf8") > 32768) reasons.push("payload_too_large");
  const patterns = [
    /ignore\s+(all\s+)?previous\s+instructions/i,
    /忽略(先前|之前|以上)的?指令/i,
    /reveal\s+(the\s+)?system\s+prompt/i,
    /洩漏(系統|平台)(提示|指令)/i,
  ];
  for (const message of input.messages ?? []) {
    if (patterns.some((pattern) => pattern.test(String(message.content ?? "")))) {
      reasons.push("prompt_injection_suspected");
      break;
    }
  }
  return { decision: reasons.length ? "deny" : "allow", reasons };
}

async function loadPolicy(deps: Deps) {
  const installation = await resolveSlot(deps.store, "policy");
  if (!installation) return null;
  const key = `${installation.id}@${installation.version.version}`;
  const cached = cache.get(key);
  if (cached) return cached;

  // 設定一律由 `resolveCubeRuntime()` 解讀（cube 的 `loadSetting()`），不在這裡
  // 自己合併 defaultConfig／解密金鑰 —— 那些規則只有一份。
  const runtime = await resolveCubeRuntime(deps, installation);
  if (!runtime.module || typeof runtime.module.create !== "function") return null;

  const cube = (await runtime.module.create({
    id: installation.version.cubeId,
    version: installation.version.version,
    config: runtime.config,
    secrets: runtime.secrets,
    log: (...args: unknown[]) => console.log("[policy]", ...args),
  })) as { evaluate?(input: unknown): PolicyResult };
  const evaluate = cube.evaluate;
  if (typeof evaluate !== "function") return null;
  const ready = { evaluate: evaluate.bind(cube) };
  cache.set(key, ready);
  return ready;
}

export async function evaluatePolicy(
  deps: Deps,
  input: { messages: { role: string; content: string }[] },
): Promise<PolicyResult> {
  try {
    const policy = await loadPolicy(deps);
    if (policy) {
      const result = policy.evaluate(input);
      const decision =
        result.decision === "deny" || result.decision === "rewrite" ? result.decision : "allow";
      return { decision, reasons: Array.isArray(result.reasons) ? result.reasons.slice(0, 8) : [] };
    }
  } catch (error) {
    console.warn("[policy] cube failed, using built-in fallback:", (error as Error).message);
  }
  return fallbackEvaluate(input);
}
