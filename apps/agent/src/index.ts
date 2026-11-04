import { existsSync, readFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { Hono } from "hono";
import { decryptSecret, getMasterKey, sha256Hex, stableStringify, verifyEnvelope } from "@cubeforge/kernel";
import { cubeDirFor, verifyCubeChecksum } from "@cubeforge/cube-loader";
import type { EnvelopeClaims, ExecutionPlan } from "@cubeforge/shared";
import { loadAgentConfig } from "./config";

const config = loadAgentConfig();
const usedJti = new Map<string, number>();
const verifiedCubes = new Map<string, boolean>();
const activeRuns = { count: 0, max: Number(process.env.CUBEFORGE_AGENT_MAX_CONCURRENCY || 32) };

function jsonError(status: number, code: string, message: string): Response {
  return new Response(JSON.stringify({ error: { code, message } }), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

function formatSse(event: unknown): string {
  const type = typeof (event as { type?: unknown })?.type === "string" ? (event as { type: string }).type : "message";
  return `event: ${type}\ndata: ${JSON.stringify(event)}\n\n`;
}

function purgeJti(): void {
  const now = Date.now();
  for (const [jti, expiresAt] of usedJti) {
    if (expiresAt <= now) usedJti.delete(jti);
  }
}

function assertInside(base: string, target: string): void {
  const baseResolved = resolve(base);
  const targetResolved = resolve(target);
  if (targetResolved !== baseResolved && !targetResolved.startsWith(baseResolved + sep)) {
    throw new Error("cube entry escapes its directory");
  }
}

const app = new Hono();

app.get("/healthz", (c) => c.json({ ok: true, node: config.nodeId, activeRuns: activeRuns.count }));

app.post("/internal/v1/runs", async (c) => {
  const auth = c.req.header("authorization") || "";
  if (!auth.startsWith("Bearer ")) return jsonError(401, "agent.missing_token", "missing bearer token");
  const token = auth.slice(7).trim();

  if (!existsSync(config.paths.jwtPublicPem)) {
    return jsonError(503, "agent.key_missing", "assistant public key is not available");
  }
  const publicPem = readFileSync(config.paths.jwtPublicPem, "utf8");

  let claims: EnvelopeClaims;
  try {
    claims = await verifyEnvelope(token, publicPem, config.issuer, config.audience);
  } catch (error) {
    return jsonError(401, "agent.invalid_token", (error as Error).message);
  }

  if (claims.exp - claims.iat > 120 || claims.exp - claims.iat <= 0) {
    return jsonError(401, "agent.invalid_token", "token lifetime is outside policy");
  }
  purgeJti();
  if (usedJti.has(claims.jti)) {
    return jsonError(409, "agent.replay", "token already used");
  }

  let body: { plan?: ExecutionPlan; sealed?: { aiApiKey?: string }; input?: { messages: { role: string; content: string }[] } };
  try {
    body = await c.req.json();
  } catch {
    return jsonError(400, "agent.bad_request", "invalid JSON body");
  }
  if (!body.plan || !body.input?.messages?.length) {
    return jsonError(400, "agent.bad_request", "plan and input.messages are required");
  }
  const plan = body.plan;

  if (plan.tenantId !== claims.tenant) {
    return jsonError(403, "agent.tenant_mismatch", "tenant does not match envelope");
  }
  const planHash = sha256Hex(stableStringify(plan));
  if (planHash !== claims.policy.planHash) {
    return jsonError(403, "agent.plan_tampered", "plan hash does not match envelope");
  }

  const refs = [plan.agent, plan.ai, plan.policy].map((cube) => `${cube.id}@${cube.version}#${cube.checksum}`);
  if (!refs.every((ref) => claims.allow.cubes.includes(ref))) {
    return jsonError(403, "agent.cube_not_allowed", "plan contains a cube outside the envelope");
  }

  for (const cube of [plan.agent, plan.ai, plan.policy]) {
    const cacheKey = `${cube.id}@${cube.version}#${cube.checksum}`;
    if (!verifiedCubes.has(cacheKey)) {
      if (!verifyCubeChecksum(config.paths, cube.id, cube.version, cube.checksum)) {
        return jsonError(403, "agent.cube_checksum", `cube checksum mismatch: ${cube.id}`);
      }
      verifiedCubes.set(cacheKey, true);
    }
  }

  if (activeRuns.count >= activeRuns.max) {
    return jsonError(429, "agent.busy", "agent concurrency limit reached");
  }

  let aiApiKey = "";
  if (body.sealed?.aiApiKey) {
    try {
      aiApiKey = decryptSecret(body.sealed.aiApiKey, getMasterKey(config.masterKeyFile));
    } catch {
      return jsonError(500, "agent.secret_error", "cannot decrypt AI secret");
    }
  }

  const agentDir = cubeDirFor(config.paths, plan.agent.id, plan.agent.version);
  const aiDir = cubeDirFor(config.paths, plan.ai.id, plan.ai.version);
  if (!existsSync(agentDir) || !existsSync(aiDir)) {
    return jsonError(503, "agent.cube_missing", "cube package is not present on agent");
  }
  if (!plan.agent.entry || !plan.ai.entry) {
    return jsonError(500, "agent.cube_missing", "cube entry is missing");
  }
  const agentEntry = join(agentDir, plan.agent.entry);
  const aiEntry = join(aiDir, plan.ai.entry);
  try {
    assertInside(agentDir, agentEntry);
    assertInside(aiDir, aiEntry);
  } catch (error) {
    return jsonError(403, "agent.cube_path", (error as Error).message);
  }
  if (!existsSync(agentEntry) || !existsSync(aiEntry)) {
    return jsonError(503, "agent.cube_missing", "cube entry file is not present");
  }

  usedJti.set(claims.jti, claims.exp * 1000);
  activeRuns.count += 1;

  const workerUrl = new URL("../../../packages/kernel/src/worker-host.ts", import.meta.url);
  const encoder = new TextEncoder();
  const startedAt = Date.now();
  const model = String(plan.ai.config.model || "unknown");
  let closed = false;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const worker = new Worker(workerUrl.href, { type: "module" });

      let timer: ReturnType<typeof setTimeout> | null = null;

      const closeOnce = () => {
        if (closed) return;
        closed = true;
        activeRuns.count = Math.max(0, activeRuns.count - 1);
        if (timer) clearTimeout(timer);
        try {
          controller.close();
        } catch {
          // already closed
        }
      };
      const emit = (event: unknown) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(formatSse(event)));
        } catch {
          closeOnce();
        }
      };

      emit({
        type: "run.started",
        runId: plan.runId,
        agent: plan.agent.id,
        model,
      });

      timer = setTimeout(() => {
        emit({ type: "run.failed", code: "run.timeout", message: "執行逾時" });
        try {
          worker.terminate();
        } catch {
          // ignore
        }
        closeOnce();
      }, Math.min(plan.limits.timeoutMs, 300_000));

      worker.onmessage = (message: MessageEvent) => {
        const data = message.data as { type?: string; event?: { type?: string }; message?: string };
        if (data.type === "ready") return;
        if (data.type === "event" && data.event) {
          emit(data.event);
          return;
        }
        if (data.type === "error") {
          emit({ type: "run.failed", code: "cube.runtime_error", message: data.message || "cube error" });
          try {
            worker.terminate();
          } catch {
            // ignore
          }
          closeOnce();
          return;
        }
        if (data.type === "done") {
          emit({ type: "run.completed", finishReason: "stop", latencyMs: Date.now() - startedAt });
          try {
            worker.terminate();
          } catch {
            // ignore
          }
          closeOnce();
        }
      };

      worker.onerror = (event) => {
        emit({ type: "run.failed", code: "cube.worker_error", message: String(event.message || "worker error") });
        try {
          worker.terminate();
        } catch {
          // ignore
        }
        closeOnce();
      };

      worker.postMessage({
        type: "init",
        bundle: {
          runId: plan.runId,
          tenantId: plan.tenantId,
          agent: {
            id: plan.agent.id,
            entry: agentEntry,
            config: plan.agent.config,
            secrets: {},
          },
          ai: {
            id: plan.ai.id,
            entry: aiEntry,
            config: plan.ai.config,
            secrets: { OPENAI_API_KEY: aiApiKey },
          },
          skills: plan.skills.map((skill) => ({
            id: skill.id,
            slug: skill.slug,
            name: skill.name,
            content: skill.content,
          })),
          input: body.input,
          limits: plan.limits,
        },
      });
    },
    cancel() {
      if (closed) return;
      closed = true;
      activeRuns.count = Math.max(0, activeRuns.count - 1);
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    },
  });
});

app.notFound((c) => jsonError(404, "agent.not_found", "not found"));

export default {
  port: config.port,
  hostname: process.env.CUBEFORGE_AGENT_HOST || "127.0.0.1",
  fetch: app.fetch,
  idleTimeout: 0,
};
