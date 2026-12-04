import { existsSync, readFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { Hono } from "hono";
import { cubeDirFor, verifyCubeChecksum } from "@aicubes/cube-loader";
import {
  decryptSecret,
  sha256Hex,
  stableStringify,
  verifyEnvelope,
  writeAudit,
} from "@aicubes/kernel";
import type { EnvelopeClaims, ExecutionPlan } from "@aicubes/shared";
import type { Deps } from "../config";
import { runToolCall } from "../tools";
import { loadSlotCube } from "../services/slot-cube";

/** 內部區信封的固定 audience；公開區簽發與內部區驗證都使用此值。 */
export const INTERNAL_AUDIENCE = "ai-cubes:internal";

/** 訊息形狀與 `WorkerBundle` 一致：工具迴圈會用到 `tool_calls`／`tool_call_id`。 */
export interface InternalMessage {
  role: string;
  content: string;
  tool_calls?: { id: string; type: "function"; function: { name: string; arguments: string } }[];
  tool_call_id?: string;
}

export interface InternalRunRequest {
  token: string;
  plan?: ExecutionPlan;
  /**
   * 要交給那顆 Cube 的「寫得進去、讀不出來」設定值（加密信封裡的密文）：**名字來自那顆
   * Cube 自己的 `config.schema.json`**（`writeOnly` 欄位），平台只負責把值解開
   * 放進 `ctx.secrets`。以前這裡寫死 `OPENAI_API_KEY`，等於平台偷偷規定
   * 「AI 插槽的金鑰一定叫這個名字」。
   */
  sealed?: { secrets?: Record<string, string> };
  /**
   * 已經解讀好的設定（**行程內專用**，不會被序列化到任何地方）。
   *
   * 為什麼要有它：cube 的 `loadSetting()` 決定它看到的形狀（把 host/port 組成
   * DSN、把 `UPLINE_TOKEN` 對上 `uplineToken`⋯⋯）。那件事只能做一次，而且要和
   * 設定頁、測試連線用同一支（`services/cube-runtime.ts`），否則就又出現
   * 「測得過、跑起來不對」。`sealed` 留著是給「真的走 HTTP 的呼叫端」用的
   * 舊格式：沒有 `settings` 時照樣解密 `sealed.secrets`。
   */
  settings?: { config: Record<string, unknown>; secrets: Record<string, string> };
  input?: { messages: InternalMessage[] };
}

const usedJti = new Map<string, number>();
const verifiedCubes = new Map<string, boolean>();
const activeRuns = {
  count: 0,
  max: Number(process.env.AICUBES_INTERNAL_MAX_CONCURRENCY || 32),
};

function jsonError(status: number, code: string, message: string): Response {
  return new Response(JSON.stringify({ error: { code, message } }), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

function formatSse(event: unknown): string {
  const type =
    typeof (event as { type?: unknown })?.type === "string"
      ? (event as { type: string }).type
      : "message";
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

/** 內部區 app：/internal/v1/*，只由 index.ts 綁定在 127.0.0.1。 */
export function internalApiRoutes(deps: Deps) {
  const router = new Hono();

  router.get("/healthz", (c) =>
    c.json({ ok: true, node: deps.config.nodeId, activeRuns: activeRuns.count }),
  );

  router.post("/internal/v1/runs", async (c) => {
    const auth = c.req.header("authorization") || "";
    if (!auth.startsWith("Bearer ")) {
      return jsonError(401, "internal.missing_token", "missing bearer token");
    }
    const token = auth.slice(7).trim();
    let body: Omit<InternalRunRequest, "token">;
    try {
      body = (await c.req.json()) as Omit<InternalRunRequest, "token">;
    } catch {
      return jsonError(400, "internal.bad_request", "invalid JSON body");
    }
    return handleInternalRun(deps, { token, ...body });
  });

  router.notFound((c) => jsonError(404, "internal.not_found", "not found"));

  return router;
}

/**
 * 執行信封與計畫。公開區以程序內呼叫此函式（不再走 HTTP），
 * 但仍會完整驗證簽章、租戶、planHash 與 checksum。
 */
export async function handleInternalRun(
  deps: Deps,
  req: InternalRunRequest,
): Promise<Response> {
  const { config } = deps;
  const { token, plan, sealed, input } = req;

  if (!existsSync(config.paths.jwtPublicPem)) {
    return jsonError(503, "internal.key_missing", "Ai-Cubes public key is not available");
  }
  const publicPem = readFileSync(config.paths.jwtPublicPem, "utf8");

  let claims: EnvelopeClaims;
  try {
    claims = await verifyEnvelope(token, publicPem, config.publicUrl, INTERNAL_AUDIENCE);
  } catch (error) {
    return jsonError(401, "internal.invalid_token", (error as Error).message);
  }

  if (claims.exp - claims.iat > 120 || claims.exp - claims.iat <= 0) {
    return jsonError(401, "internal.invalid_token", "token lifetime is outside policy");
  }
  purgeJti();
  if (usedJti.has(claims.jti)) {
    return jsonError(409, "internal.replay", "token already used");
  }

  if (!plan || !input?.messages?.length) {
    return jsonError(400, "internal.bad_request", "plan and input.messages are required");
  }

  if (plan.tenantId !== claims.tenant) {
    return jsonError(403, "internal.tenant_mismatch", "tenant does not match envelope");
  }
  const planHash = sha256Hex(stableStringify(plan));
  if (planHash !== claims.policy.planHash) {
    return jsonError(403, "internal.plan_tampered", "plan hash does not match envelope");
  }

  // 計畫裡准許的 cube：三顆核心 ＋（有綁的）決策插槽。決策插槽是**選配**，
  // `null` 就不列 —— 它有沒有被簽進信封，在 `execute.ts` 簽章時就決定了，
  // 這裡只驗「計畫沒有多帶一顆信封沒准的」。
  const planCubes = [plan.agent, plan.ai, plan.policy, ...(plan.systemone ? [plan.systemone] : [])];
  const refs = planCubes.map((cube) => `${cube.id}@${cube.version}#${cube.checksum}`);
  if (!refs.every((ref) => claims.allow.cubes.includes(ref))) {
    return jsonError(403, "internal.cube_not_allowed", "plan contains a cube outside the envelope");
  }

  // 工具的放行也分兩層：`allow.tools` 給 agent、`allow.preprocessTools` 給前處理。
  // 舊信封（v2.00 之前簽的，存活 60 秒）沒有這個欄位，當成空清單。
  const preprocessAllowed = claims.allow.preprocessTools ?? [];
  const preprocessNames = plan.preprocessTools ?? [];
  if (!preprocessNames.every((tool) => preprocessAllowed.includes(tool.name))) {
    return jsonError(403, "internal.tool_not_allowed", "plan contains a tool outside the preprocess envelope");
  }

  for (const cube of planCubes) {
    const cacheKey = `${cube.id}@${cube.version}#${cube.checksum}`;
    if (!verifiedCubes.has(cacheKey)) {
      if (!verifyCubeChecksum(config.paths, cube.id, cube.version, cube.checksum)) {
        return jsonError(403, "internal.cube_checksum", `cube checksum mismatch: ${cube.id}`);
      }
      verifiedCubes.set(cacheKey, true);
    }
  }

  if (activeRuns.count >= activeRuns.max) {
    return jsonError(429, "internal.busy", "internal concurrency limit reached");
  }

  const aiSecrets: Record<string, string> = { ...(req.settings?.secrets ?? {}) };
  if (!req.settings) {
    for (const [key, encrypted] of Object.entries(sealed?.secrets ?? {})) {
      try {
        aiSecrets[key] = decryptSecret(encrypted, config.masterKey);
      } catch {
        return jsonError(500, "internal.secret_error", `cannot decrypt AI secret: ${key}`);
      }
    }
  }
  // `ctx.config` 同理：呼叫端若已經過 `loadSetting()`，就用那一份（見 `settings`）。
  const aiConfig = req.settings?.config ?? plan.ai.config;

  const agentDir = cubeDirFor(config.paths, plan.agent.id, plan.agent.version);
  const aiDir = cubeDirFor(config.paths, plan.ai.id, plan.ai.version);
  if (!existsSync(agentDir) || !existsSync(aiDir)) {
    return jsonError(503, "internal.cube_missing", "cube package is not present");
  }
  if (!plan.agent.entry || !plan.ai.entry) {
    return jsonError(500, "internal.cube_missing", "cube entry is missing");
  }
  const agentEntry = join(agentDir, plan.agent.entry);
  const aiEntry = join(aiDir, plan.ai.entry);
  try {
    assertInside(agentDir, agentEntry);
    assertInside(aiDir, aiEntry);
  } catch (error) {
    return jsonError(403, "internal.cube_path", (error as Error).message);
  }
  if (!existsSync(agentEntry) || !existsSync(aiEntry)) {
    return jsonError(503, "internal.cube_missing", "cube entry file is not present");
  }

  // 工具在宿主執行，讀的就是平台自己的庫（單節點只有一個庫）。
  const tenantStore = deps.store;

  usedJti.set(claims.jti, claims.exp * 1000);
  activeRuns.count += 1;

  const workerUrl = new URL("../../../../packages/kernel/src/worker-host.ts", import.meta.url);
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

      emit({ type: "run.started", runId: plan.runId, agent: plan.agent.id, model });

      timer = setTimeout(() => {
        emit({ type: "run.failed", code: "run.timeout", message: "執行逾時" });
        try {
          worker.terminate();
        } catch {
          // ignore
        }
        closeOnce();
      }, Math.min(plan.limits.timeoutMs, 300_000));

      /**
       * Worker 要求執行一顆工具。
       *
       * 這裡是**唯一**的執行入口，三關都在 `runToolCall()` 裡：
       * 名字要簽進 `allow.tools`、參數要過 schema、逾時與結果大小都在那裡收斂。
       * 不論成敗都回一筆 `tool.result`，讓模型看得到「工具說了什麼」。
       */
      const executeTool = async (request: {
        id?: string;
        name?: string;
        args?: unknown;
      }): Promise<void> => {
        const id = String(request.id ?? "");
        const name = String(request.name ?? "");
        if (!id || !name) return;
        const outcome = await runToolCall(
          {
            store: tenantStore,
            runId: plan.runId,
            // 插槽動作的入口：工具只說「我要 coder」，綁定解析、契約驗證、金鑰解密
            // 與關閉都由載入器負責（`services/slot-cube.ts`）。沒綁定回 null。
            loadSlot: (slot) => loadSlotCube(deps, slot),
          },
          { name, args: request.args, allowed: claims.allow.tools },
        );
        await writeAudit(tenantStore, {
          actorType: "agent",
          actorId: plan.agent.id,
          action: "tool.call",
          resource: name,
          result: outcome.ok ? "allow" : "error",
          detail: {
            runId: plan.runId,
            toolName: name,
            errorCode: outcome.errorCode,
            latencyMs: outcome.latencyMs,
            sizeBytes: outcome.sizeBytes,
          },
        });
        try {
          worker.postMessage({ type: "tool.result", id, ok: outcome.ok, content: outcome.content });
        } catch {
          // worker 已經結束（run 逾時被 terminate）：呼叫端拿不到結果，但也沒人等了。
        }
      };

      worker.onmessage = (message: MessageEvent) => {
        const data = message.data as {
          type?: string;
          event?: { type?: string };
          message?: string;
          id?: string;
          name?: string;
          args?: unknown;
        };
        if (data.type === "ready") return;
        if (data.type === "tool.exec") {
          void executeTool(data);
          return;
        }
        if (data.type === "event" && data.event) {
          emit(data.event);
          return;
        }
        if (data.type === "error") {
          emit({
            type: "run.failed",
            code: "cube.runtime_error",
            message: data.message || "cube error",
          });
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
        emit({
          type: "run.failed",
          code: "cube.worker_error",
          message: String(event.message || "worker error"),
        });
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
          // 推理強度走 run 計畫（助手設定的），worker 會把它附在每個 AI 插槽請求上。
          reasoning: plan.reasoning,
          ai: {
            id: plan.ai.id,
            entry: aiEntry,
            config: aiConfig,
            secrets: aiSecrets,
          },
          // Assistant 的 system prompt 放在所有 system 訊息最前面（領域守門優先）。
          skills: [
            ...(plan.assistant
              ? [
                  {
                    id: `assistant:${plan.assistant.slug}`,
                    slug: plan.assistant.slug,
                    name: plan.assistant.name,
                    content: plan.assistant.systemPrompt,
                  },
                ]
              : []),
            ...plan.skills.map((skill) => ({
              id: skill.id,
              slug: skill.slug,
              name: skill.name,
              content: skill.content,
            })),
          ],
          tools: plan.tools ?? [],
          input,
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
}
