import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { cubeDirFor } from "@aicubes/cube-loader";
import type { Deps } from "../config";
import { resolveSlot } from "@aicubes/kernel";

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

async function loadPolicy(deps: Deps, workspaceId: string) {
  const installation = await resolveSlot(deps.store, workspaceId, "policy");
  if (!installation) return null;
  const key = `${installation.id}@${installation.version.version}`;
  const cached = cache.get(key);
  if (cached) return cached;

  const entry = installation.version.manifest.entry;
  if (!entry) return null;
  const dir = cubeDirFor(deps.config.paths, installation.version.cubeId, installation.version.version);
  const entryPath = join(dir, entry);
  if (!existsSync(entryPath)) return null;

  const mod = await import(pathToFileURL(entryPath).href);
  const factory = mod.default ?? mod;
  const cube = await factory.create({
    id: installation.version.cubeId,
    config: { ...(installation.version.manifest.defaultConfig ?? {}), ...installation.config },
    log: (...args: unknown[]) => console.log("[policy]", ...args),
  });
  if (typeof cube.evaluate !== "function") return null;
  cache.set(key, cube);
  return cube;
}

export async function evaluatePolicy(
  deps: Deps,
  workspaceId: string,
  input: { messages: { role: string; content: string }[] },
): Promise<PolicyResult> {
  try {
    const policy = await loadPolicy(deps, workspaceId);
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
