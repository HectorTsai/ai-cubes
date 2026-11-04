import { AppError, Errors, newId } from "@cubeforge/shared";
import type { EnvelopeClaims, ExecutionPlan, RunRequest, SessionUser } from "@cubeforge/shared";
import {
  authenticateApiKey,
  finishRun,
  getInstallationSecret,
  getPlatformBinding,
  recordUsage,
  resolveExecutionPlan,
  resolveSlot,
  sha256Hex,
  signEnvelope,
  stableStringify,
  startRun,
  writeAudit,
} from "@cubeforge/kernel";
import type { Deps } from "../config";
import { evaluatePolicy } from "./policy";

export interface ExecuteInput {
  apiKey?: string;
  user?: SessionUser;
  request: RunRequest;
}

export interface ExecuteResult {
  runId: string;
  response: Response;
}

interface Actor {
  workspaceId: string;
  apiKeyId: string | null;
  actorType: "api_key" | "user";
  actorId: string;
}

function resolveActor(deps: Deps, input: ExecuteInput): Actor {
  if (input.apiKey) {
    const auth = authenticateApiKey(deps.store, input.apiKey, deps.config.apiKeyPepper);
    if (!auth) throw Errors.invalidKey();
    return {
      workspaceId: auth.workspace.id,
      apiKeyId: auth.key.id,
      actorType: "api_key",
      actorId: auth.key.id,
    };
  }
  if (input.user?.workspaceId) {
    return {
      workspaceId: input.user.workspaceId,
      apiKeyId: null,
      actorType: "user",
      actorId: input.user.id,
    };
  }
  throw Errors.unauthorized();
}

function clampTimeout(value: number): number {
  return Math.max(10_000, Math.min(value, 300_000));
}

interface StreamState {
  promptTokens: number;
  completionTokens: number;
  status: "completed" | "failed" | "cancelled" | null;
  errorCode: string | null;
}

function createFinalizer(
  deps: Deps,
  ctx: { runId: string; workspaceId: string; model: string; startedAt: number; actor: Actor; auditId: string },
  state: StreamState,
) {
  let done = false;
  return () => {
    if (done) return;
    done = true;
    const latencyMs = Date.now() - ctx.startedAt;
    const status = state.status ?? "failed";
    const runStatus = status === "completed" ? "completed" : "failed";
    finishRun(deps.store, ctx.runId, {
      status: runStatus,
      errorCode: state.errorCode,
      promptTokens: state.promptTokens,
      completionTokens: state.completionTokens,
      latencyMs,
    });
    recordUsage(deps.store, {
      id: newId("usg"),
      workspaceId: ctx.workspaceId,
      runId: ctx.runId,
      model: ctx.model,
      promptTokens: state.promptTokens,
      completionTokens: state.completionTokens,
      latencyMs,
      status: runStatus,
    });
    writeAudit(deps.store, {
      actorType: ctx.actor.actorType,
      actorId: ctx.actor.actorId,
      workspaceId: ctx.workspaceId,
      action: "run.execute",
      resource: ctx.runId,
      result: status === "completed" ? "allow" : "error",
      detail: {
        model: ctx.model,
        status,
        errorCode: state.errorCode,
        promptTokens: state.promptTokens,
        completionTokens: state.completionTokens,
        latencyMs,
        auditId: ctx.auditId,
      },
    });
  };
}

function readSseFrame(frame: string, state: StreamState): void {
  for (const line of frame.split("\n")) {
    if (!line.startsWith("data:")) continue;
    const raw = line.slice(5).trim();
    if (!raw) continue;
    let event: { type?: string; promptTokens?: number; completionTokens?: number; code?: string };
    try {
      event = JSON.parse(raw);
    } catch {
      continue;
    }
    if (event.type === "usage") {
      state.promptTokens = Number(event.promptTokens ?? 0);
      state.completionTokens = Number(event.completionTokens ?? 0);
    } else if (event.type === "run.completed") {
      state.status = "completed";
    } else if (event.type === "run.failed") {
      state.status = "failed";
      state.errorCode = String(event.code ?? "run.failed");
    }
  }
}

export async function executeRun(deps: Deps, input: ExecuteInput): Promise<ExecuteResult> {
  const actor = resolveActor(deps, input);
  const workspaceId = actor.workspaceId;

  const policy = await evaluatePolicy(deps, workspaceId, input.request.input);
  if (policy.decision === "deny") {
    writeAudit(deps.store, {
      actorType: actor.actorType,
      actorId: actor.actorId,
      workspaceId,
      action: "run.policy_denied",
      result: "deny",
      detail: { reasons: policy.reasons },
    });
    throw Errors.policy("請求未通過內容政策檢查", policy.reasons);
  }

  let plan: ExecutionPlan;
  try {
    plan = resolveExecutionPlan(
      deps.store,
      workspaceId,
      newId("run"),
      policy.decision,
      input.request.skill,
    );
  } catch (error) {
    const message = (error as Error).message;
    if (message.startsWith("skill unavailable")) {
      throw Errors.badRequest("指定的 skill 不存在或未啟用");
    }
    throw new AppError("platform.not_ready", 503, message);
  }

  const aiInstallation = resolveSlot(deps.store, workspaceId, "ai");
  if (!aiInstallation) throw new AppError("platform.not_ready", 503, "工作區尚未綁定 AI Cube");
  let aiSecret = getInstallationSecret(deps.store, aiInstallation.id, "OPENAI_API_KEY");
  if (!aiSecret && aiInstallation.workspaceId) {
    const platformAi = getPlatformBinding(deps.store, "ai");
    if (platformAi) {
      aiSecret = getInstallationSecret(deps.store, platformAi.installation_id, "OPENAI_API_KEY");
    }
  }
  if (!aiSecret) {
    throw new AppError("ai.secret_missing", 503, "AI Cube 尚未設定 API Key，請聯絡平台管理員");
  }

  const runId = plan.runId;
  const model = String(plan.ai.config.model ?? "unknown");
  const planHash = sha256Hex(stableStringify(plan));
  const auditId = writeAudit(deps.store, {
    actorType: actor.actorType,
    actorId: actor.actorId,
    workspaceId,
    action: "run.request",
    resource: runId,
    result: "allow",
    detail: {
      agent: plan.agent.id,
      ai: plan.ai.id,
      model,
      policyDecision: policy.decision,
      policyReasons: policy.reasons,
      apiKeyId: actor.apiKeyId,
    },
  });

  const nowSeconds = Math.floor(Date.now() / 1000);
  const claims: EnvelopeClaims = {
    iss: deps.config.publicUrl,
    aud: `agent:${deps.config.nodeId}`,
    sub: workspaceId,
    jti: newId("jti"),
    iat: nowSeconds,
    nbf: nowSeconds,
    exp: nowSeconds + 60,
    tenant: workspaceId,
    keyId: actor.apiKeyId,
    allow: {
      cubes: [plan.agent, plan.ai, plan.policy].map(
        (cube) => `${cube.id}@${cube.version}#${cube.checksum}`,
      ),
      models: [model],
      tools: [],
    },
    limits: plan.limits,
    policy: {
      decision: policy.decision,
      reasons: policy.reasons,
      auditId,
      planHash,
    },
  };
  const token = await signEnvelope(deps.store, deps.config.masterKey, claims);

  startRun(deps.store, {
    id: runId,
    workspaceId,
    apiKeyId: actor.apiKeyId,
    agentCube: plan.agent.id,
    aiCube: plan.ai.id,
    model,
  });

  const startedAt = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(),
    clampTimeout(plan.limits.timeoutMs) + 5_000,
  );

  let agentResponse: Response;
  try {
    agentResponse = await fetch(`${deps.config.agentUrl}/internal/v1/runs`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        accept: "text/event-stream",
      },
      body: JSON.stringify({
        plan,
        sealed: { aiApiKey: aiSecret.valueEnc },
        input: input.request.input,
      }),
      signal: controller.signal,
    });
  } catch (error) {
    clearTimeout(timer);
    finishRun(deps.store, runId, {
      status: "failed",
      errorCode: "agent.unreachable",
      latencyMs: Date.now() - startedAt,
    });
    writeAudit(deps.store, {
      actorType: actor.actorType,
      actorId: actor.actorId,
      workspaceId,
      action: "run.execute",
      resource: runId,
      result: "error",
      detail: { error: (error as Error).message, auditId },
    });
    throw Errors.agentUnavailable();
  }

  if (!agentResponse.ok || !agentResponse.body) {
    clearTimeout(timer);
    const text = await agentResponse.text().catch(() => "");
    finishRun(deps.store, runId, {
      status: "failed",
      errorCode: `agent.http_${agentResponse.status}`,
      latencyMs: Date.now() - startedAt,
    });
    writeAudit(deps.store, {
      actorType: actor.actorType,
      actorId: actor.actorId,
      workspaceId,
      action: "run.execute",
      resource: runId,
      result: "error",
      detail: { status: agentResponse.status, body: text.slice(0, 500), auditId },
    });
    throw new AppError("agent.unavailable", 502, `Agent 回應 ${agentResponse.status}`);
  }

  const state: StreamState = {
    promptTokens: 0,
    completionTokens: 0,
    status: null,
    errorCode: null,
  };
  const finalize = createFinalizer(
    deps,
    { runId, workspaceId, model, startedAt, actor, auditId },
    state,
  );

  if (input.request.stream === false) {
    const text = await agentResponse.text();
    clearTimeout(timer);
    for (const frame of text.split("\n\n")) readSseFrame(frame, state);
    finalize();
    const output = text
      .split("\n")
      .filter((line) => line.startsWith("data:"))
      .map((line) => {
        try {
          return JSON.parse(line.slice(5).trim()) as { type?: string; delta?: string };
        } catch {
          return null;
        }
      })
      .filter((event): event is { type?: string; delta?: string } => Boolean(event))
      .filter((event) => event.type === "message.delta")
      .map((event) => event.delta ?? "")
      .join("");
    return {
      runId,
      response: Response.json({
        id: runId,
        object: "run",
        status: state.status ?? "failed",
        model,
        output,
        usage: {
          promptTokens: state.promptTokens,
          completionTokens: state.completionTokens,
        },
        error: state.errorCode,
      }),
    };
  }

  const decoder = new TextDecoder();
  let buffer = "";
  let finalized = false;

  const consume = (chunkText: string): void => {
    buffer += chunkText;
    const frames = buffer.split("\n\n");
    buffer = frames.pop() ?? "";
    for (const frame of frames) readSseFrame(frame, state);
  };

  const stream = new ReadableStream<Uint8Array>({
    async start(streamController) {
      const reader = agentResponse.body!.getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          consume(decoder.decode(value, { stream: true }));
          streamController.enqueue(value);
        }
        consume(decoder.decode());
        if (buffer) readSseFrame(buffer, state);
        finalized = true;
        finalize();
        streamController.close();
      } catch (error) {
        if (!finalized) {
          finalized = true;
          state.status = state.status ?? "failed";
          state.errorCode = state.errorCode ?? "stream.error";
          finalize();
        }
        streamController.error(error);
      } finally {
        clearTimeout(timer);
        reader.releaseLock();
      }
    },
    cancel() {
      if (!finalized) {
        finalized = true;
        state.status = state.status ?? "cancelled";
        state.errorCode = state.errorCode ?? "run.cancelled";
        finalize();
      }
      clearTimeout(timer);
      controller.abort();
    },
  });

  return {
    runId,
    response: new Response(stream, {
      status: 200,
      headers: {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache, no-transform",
        connection: "keep-alive",
        "x-accel-buffering": "no",
      },
    }),
  };
}
