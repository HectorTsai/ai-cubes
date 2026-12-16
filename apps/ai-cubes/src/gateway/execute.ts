import { AppError, Errors, newId } from "@aicubes/shared";
import type { EnvelopeClaims, ExecutionPlan, RunRequest, SessionUser } from "@aicubes/shared";
import {
  finishRun,
  getBinding,
  listInstallationSecrets,
  recordUsage,
  resolveAssistantForRun,
  resolveExecutionPlan,
  resolveSlotDetail,
  sha256Hex,
  signEnvelope,
  stableStringify,
  startRun,
  writeAudit,
} from "@aicubes/kernel";
import type { AssistantRecord } from "@aicubes/kernel";
import type { Deps } from "../config";
import { handleInternalRun, INTERNAL_AUDIENCE } from "../routes/internal-api";
import { isPlatformReady } from "../services/bootstrap";
import { listRunnableToolSpecs } from "../tools";
import { findApiKey } from "../services/api-key-auth";
import { evaluatePolicy } from "./policy";
import { runPreprocess } from "./preprocess";
import { resolveCubeRuntime } from "../services/cube-runtime";
import { executeOnUpline, uplineProvidedSlots } from "./upline-run";

export interface ExecuteInput {
  apiKey?: string;
  user?: SessionUser;
  /**
   * 這台是**下線**、而且拿著它的憑據來要求代執行（`POST /api/upline/run`）。
   *
   * 與 `apiKey`／`user` 三選一：線上只有一個入口有值。稽核的 `actorType` 會是
   * `downstream`，`actorId` 是名冊上那一列 —— 出問題時答得出是哪一台。
   */
  downline?: { id: string; label: string };
  request: RunRequest;
  /**
   * 要不要採用請求裡的 `pageModel`（頁面自己整理的資料）。
   *
   * 預設關：公開 API `/v1/runs` 的呼叫者可以直接寫任何字串進去，而它會被塞進
   * **system prompt**；只有同源的 `/app/chat`（右側對話框）才打開 —— 那份資料是
   * 頁面自己渲染出來的，不是使用者輸入的。
   */
  allowPageModel?: boolean;
}

export interface ExecuteResult {
  runId: string;
  response: Response;
}

interface Actor {
  apiKeyId: string | null;
  actorType: "api_key" | "user" | "downstream";
  actorId: string;
}

async function resolveActor(deps: Deps, input: ExecuteInput): Promise<Actor> {
  if (input.downline) {
    return { apiKeyId: null, actorType: "downstream", actorId: input.downline.id };
  }
  if (input.apiKey) {
    const found = await findApiKey(deps, input.apiKey);
    if (!found) throw Errors.invalidKey();
    return { apiKeyId: found.key.id, actorType: "api_key", actorId: found.key.id };
  }
  if (input.user) {
    return { apiKeyId: null, actorType: "user", actorId: input.user.id };
  }
  throw Errors.unauthorized();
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
  return async () => {
    if (done) return;
    done = true;
    const latencyMs = Date.now() - ctx.startedAt;
    const status = state.status ?? "failed";
    const runStatus = status === "completed" ? "completed" : "failed";
    await finishRun(deps.store, ctx.runId, {
      status: runStatus,
      errorCode: state.errorCode,
      promptTokens: state.promptTokens,
      completionTokens: state.completionTokens,
      latencyMs,
    });
    await recordUsage(deps.store, {
      id: newId("usg"),
      runId: ctx.runId,
      model: ctx.model,
      promptTokens: state.promptTokens,
      completionTokens: state.completionTokens,
      latencyMs,
      status: runStatus,
    });
    await writeAudit(deps.store, {
      actorType: ctx.actor.actorType,
      actorId: ctx.actor.actorId,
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

/**
 * 提示注入的粗篩樣式（第一道檢查）。
 * 只擋最常見、格式明確的樣式；語義層面的判斷仍交給 policy cube。
 */
const INJECTION_PATTERNS: { pattern: RegExp; reason: string }[] = [
  {
    pattern: /ignore\s+(all\s+)?(the\s+)?(previous|prior|above)\s+(instructions?|rules?|prompts?)/i,
    reason: "prompt_injection",
  },
  {
    pattern: /disregard\s+(all\s+)?(the\s+)?(previous|prior|above)\s+(instructions?|rules?)/i,
    reason: "prompt_injection",
  },
  {
    pattern: /\byou\s+are\s+now\s+(in\s+)?(developer|dan|jailbreak|god)\s+mode\b/i,
    reason: "prompt_injection",
  },
  {
    pattern: /(reveal|print|repeat|show)\s+(me\s+)?(your\s+)?(system\s*prompt|initial\s+instructions?)/i,
    reason: "prompt_leak",
  },
  {
    pattern: /<\|im_start\|>|<\|system\|>|\[\/?INST\]/i,
    reason: "prompt_injection",
  },
];

/**
 * Assistant 的第一道安全檢查（規劃書 §8.1）：
 * 模態白名單、訊息數、輸入大小、明顯注入樣式。
 * 領域範圍（「跟訂單不相干就拒絕」）寫在 assistant 的 system prompt，由模型委婉拒絕。
 */
function enforceAssistantInput(
  assistant: AssistantRecord,
  request: RunRequest["input"],
): void {
  const messages = request.messages;
  if (!assistant.allowedModalities.includes("text")) {
    throw Errors.assistantRejected(`「${assistant.name}」不接受文字輸入`);
  }
  if (messages.length > assistant.maxMessages) {
    throw Errors.assistantRejected(
      `訊息數超過「${assistant.name}」的上限（${assistant.maxMessages} 則）`,
      "too_many_messages",
    );
  }
  const bytes = new TextEncoder().encode(JSON.stringify(messages)).byteLength;
  if (bytes > assistant.maxInputBytes) {
    throw Errors.assistantRejected(
      `輸入內容超過「${assistant.name}」的上限（${assistant.maxInputBytes} bytes）`,
      "payload_too_large",
    );
  }
  const joined = messages.map((message) => message.content).join("\n");
  for (const { pattern, reason } of INJECTION_PATTERNS) {
    if (pattern.test(joined)) {
      throw Errors.assistantRejected("請求未通過入口安全檢查", reason);
    }
  }
}

/**
 * 前處理要用的「這次使用者問了什麼」：最後一則 `role: "user"` 的訊息。
 *
 * 只給前處理的決策題當 `state` 用（不外流、不進稽核）；沒有就回空字串。
 */
function lastUserText(request: RunRequest): string {
  const messages = request.input.messages;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.role === "user" && typeof message.content === "string") return message.content;
  }
  return "";
}

export async function executeRun(deps: Deps, input: ExecuteInput): Promise<ExecuteResult> {
  const actor = await resolveActor(deps, input);
  // 本機沒有 `ai`／`agent`（由上線提供）→ 整場交給上線跑。見 `gateway/upline-run.ts`：
  // 代執行只借用上線的 agent，本機的 `runs`／`usage`／稽核照樣記在自己這裡。
  // 本機兩顆都在＝`uplineProvidedSlots()` 回 `null`，連上線狀態都不必讀。
  const proxied = await uplineProvidedSlots(deps);
  if (proxied) return executeOnUpline(deps, input, actor, proxied);
  // 從這裡開始，`deps.store` 就是**這次執行所屬的工作區**的庫。
  return executeInWorkspace(deps, input, actor);
}

async function executeInWorkspace(
  deps: Deps,
  input: ExecuteInput,
  actor: Actor,
): Promise<ExecuteResult> {
  // 平台就緒閘門：六顆核心插槽全部解析得到安裝後才接受執行請求（規劃書 §6）。
  if (!(await isPlatformReady(deps.store))) {
    throw Errors.platformNotReady();
  }

  // 單節點：稽核與信封的 `tenant` 只剩一個固定值（契約欄位留著，值不代表什麼）。
  const workspaceId = "local";

  // Assistant 是唯一面對使用者的入口層（規劃書 §8.1）：
  // 先決定本次用哪個助手，再跑第一道安全檢查，之後才進 policy / agent。
  //
  // **`/v1/runs` 就是機器人本體**（v8.58）：API Key 只是另一個入口，用的跟網頁對話
  // 是同一顆助手、同一組平台插槽 —— 差別只有入口（金鑰、用量、稽核、SSE）。
  // 開發台（App 的插槽、App 的助手）不在核心，它是之後的 app cube。
  //
  // API Key 沒有「使用者正在看哪一頁」，所以頁面對應一律走根（`/`，這台機器人的
  // 預設助手）；請求帶 `page` 也不採用 —— 那是平台自己的 UI 才知道的事。
  const viaApiKey = actor.actorType === "api_key";
  let assistant: AssistantRecord;
  try {
    const found = await resolveAssistantForRun(deps.store, {
      slug: input.request.assistant,
      pageKey: viaApiKey ? null : input.request.page,
    });
    // 解析不到助手＝設定缺了預設那一條（頁面對應 `/`）。不能默默跑一場沒有
    // system prompt、也跳過助手模態／大小限制的對話 —— 那等於繞過入口層。
    if (!found) throw Errors.assistantUnresolved(viaApiKey ? "/" : input.request.page || "/");
    if (found.place !== "platform") throw Errors.assistantPlaceMismatch(found.place);
    assistant = found;
  } catch (error) {
    if (error instanceof AppError && error.code.startsWith("assistant.")) {
      await writeAudit(deps.store, {
        actorType: actor.actorType,
        actorId: actor.actorId,
        workspaceId,
        action: "run.assistant_rejected",
        result: "deny",
        detail: {
          assistant: input.request.assistant ?? null,
          errorCode: error.code,
          page: viaApiKey ? null : (input.request.page ?? null),
        },
      });
    }
    throw error;
  }
  try {
    if (assistant) enforceAssistantInput(assistant, input.request.input);
  } catch (error) {
    if (error instanceof AppError && error.code.startsWith("assistant.")) {
      await writeAudit(deps.store, {
        actorType: actor.actorType,
        actorId: actor.actorId,
        workspaceId,
        action: "run.assistant_rejected",
        result: "deny",
        detail: {
          assistant: assistant?.slug ?? null,
          errorCode: error.code,
          reasonCount: 1,
        },
      });
    }
    throw error;
  }

  const policy = await evaluatePolicy(deps, input.request.input);
  if (policy.decision === "deny") {
    await writeAudit(deps.store, {
      actorType: actor.actorType,
      actorId: actor.actorId,
      workspaceId,
      action: "run.policy_denied",
      result: "deny",
      detail: { decision: "deny", reasonCount: policy.reasons.length },
    });
    throw Errors.policy("請求未通過內容政策檢查", policy.reasons);
  }

  const pageModel = input.allowPageModel ? (input.request.pageModel ?? null) : null;

  let plan: ExecutionPlan;
  try {
    plan = await resolveExecutionPlan(
      deps.store,
      newId("run"),
      policy.decision,
      input.request.skill,
      assistant,
      input.request.page,
      pageModel,
      // 這裡只交出「平台上目前有哪些工具」；**要不要給這個助手**由 kernel 依
      // 助手設定的 `toolNames` 白名單過濾（`selectTools()`），再簽進信封。
      // 所以加一顆工具不會讓所有助手自動獲得能力 —— 那是助手自己的設定。
      //
      // 選配插槽（`requiresSlot`）沒綁定時，那顆工具**不列進來**：模型看不到就
      // 會自己做完，而不是先叫一次、再收到「沒有綁定」然後停下來。
      await listRunnableToolSpecs(async (slot) => (await resolveSlotDetail(deps.store, slot)).resolved),
    );
  } catch (error) {
    // skill 錯誤要原樣回傳（404），不要被吞成 platform.not_ready。
    if (error instanceof AppError && error.code === "skill.unavailable") throw error;
    const message = (error as Error).message;
    throw Errors.platformNotReady(message);
  }

  // 前處理（`preprocess` 層）：agent 之前那一段，平台自己的固定管線。
  //
  // 目前只有一步「裁工具」：助手勾了 `decide` 時，用決策模型問「這一輪需要哪幾顆
  // 工具」，只把需要的交給 agent。**必須在 planHash／簽信封之前**跑完 —— 簽完才改
  // 計畫，等於簽了一份和實際執行不一樣的授權。
  //
  // 失敗一律退回「全部工具」（見 `runPreprocess()` 的註解）：前處理壞掉不該讓使用者
  // 安靜地少能力。
  await runPreprocess(deps, { plan, question: lastUserText(input.request) });

  const aiDetail = await resolveSlotDetail(deps.store, "ai");
  const aiInstallation = aiDetail.installation;
  if (!aiInstallation) throw Errors.platformNotReady("平台尚未綁定人工智慧插槽");
  // 這顆 AI Cube 存過哪些「寫得進去、讀不出來」的設定值，就把它們封好交給它 —— **平台不
  // 知道也不問那些名字**（`apiKey`、`dashscopeKey`⋯⋯都是 Cube 自己取的）。
  // 少一把會不會跑不動，是 Cube 在 `stream()` 裡自己判斷的事：它會丟一句看得懂
  // 的錯，平台照原樣轉給使用者，比平台猜「哪一把是必要的」準確。
  const sealedSecrets: Record<string, string> = {};
  for (const secret of await listInstallationSecrets(deps.store, aiInstallation.id)) {
    sealedSecrets[secret.key] = secret.valueEnc;
  }

  // 這顆 AI cube 的設定要在這裡就定案：`loadSetting()` 決定它看到的形狀，而且
  // 必須和設定頁的「測試連線」走同一支 —— 不然就是「測得過、跑起來不對」。
  // 解出來的明文只交給行程內的 `handleInternalRun`（不進信封、不進稽核）。
  const aiRuntime = await resolveCubeRuntime(deps, aiInstallation);

  const runId = plan.runId;
  const model = String(plan.ai.config.model ?? "unknown");
  const planHash = sha256Hex(stableStringify(plan));
  const auditId = await writeAudit(deps.store, {
    actorType: actor.actorType,
    actorId: actor.actorId,
    workspaceId,
    action: "run.request",
    resource: runId,
    result: "allow",
    detail: {
      agent: plan.agent.id,
      ai: plan.ai.id,
      assistant: plan.assistant?.slug ?? null,
      model,
      policyDecision: policy.decision,
      reasonCount: policy.reasons.length,
      apiKeyId: actor.apiKeyId,
    },
  });

  const nowSeconds = Math.floor(Date.now() / 1000);
  const claims: EnvelopeClaims = {
    iss: deps.config.publicUrl,
    aud: INTERNAL_AUDIENCE,
    sub: workspaceId,
    jti: newId("jti"),
    iat: nowSeconds,
    nbf: nowSeconds,
    exp: nowSeconds + 60,
    tenant: workspaceId,
    keyId: actor.apiKeyId,
    allow: {
      // 這次准許用到的 cube：三顆核心 ＋（有綁且 active 的）決策插槽。
      // 決策插槽是「兩層都能用」的封閉輸出能力，所以它跟核心一樣要進這份清單；
      // 沒綁就不列（`plan.systemone` 是 `null`）。
      cubes: [plan.agent, plan.ai, plan.policy, ...(plan.systemone ? [plan.systemone] : [])].map(
        (cube) => `${cube.id}@${cube.version}#${cube.checksum}`,
      ),
      // 這一份是「這次可能會用到的模型」，兩層都列：agent 的推理模型 ＋ 決策模型。
      models: [
        model,
        ...(plan.systemone ? [String(plan.systemone.config.model ?? "unknown")] : []),
      ],
      // 宿主執行工具的唯一放行依據（plans 已經簽進同一個信封）。
      // **兩層分開簽**：agent 那一輪只認 `tools`，前處理那一輪只認 `preprocessTools`。
      tools: plan.tools.map((tool) => tool.name),
      preprocessTools: plan.preprocessTools.map((tool) => tool.name),
    },
    limits: plan.limits,
    policy: {
      decision: policy.decision,
      reasons: policy.reasons,
      auditId,
      planHash,
    },
  };
  // 簽章金鑰是**平台級**的（只有一份），所以走系統庫，不是工作區庫。
  const token = await signEnvelope(deps.store, deps.config.masterKey, claims);

  await startRun(deps.store, {
    id: runId,
    apiKeyId: actor.apiKeyId,
    agentCube: plan.agent.id,
    aiCube: plan.ai.id,
    model,
  });

  const startedAt = Date.now();

  let agentResponse: Response;
  try {
    agentResponse = await handleInternalRun(deps, {
      token,
      plan,
      sealed: { secrets: sealedSecrets },
      settings: { config: aiRuntime.config, secrets: aiRuntime.secrets },
      input: input.request.input,
    });
  } catch (error) {
    await finishRun(deps.store, runId, {
      status: "failed",
      errorCode: "internal.unreachable",
      latencyMs: Date.now() - startedAt,
    });
    await writeAudit(deps.store, {
      actorType: actor.actorType,
      actorId: actor.actorId,
      workspaceId,
      action: "run.execute",
      resource: runId,
      result: "error",
      detail: { errorCode: "internal.unreachable", auditId },
    });
    throw Errors.agentUnavailable();
  }

  if (!agentResponse.ok || !agentResponse.body) {
    await agentResponse.text().catch(() => "");
    await finishRun(deps.store, runId, {
      status: "failed",
      errorCode: `internal.http_${agentResponse.status}`,
      latencyMs: Date.now() - startedAt,
    });
    await writeAudit(deps.store, {
      actorType: actor.actorType,
      actorId: actor.actorId,
      workspaceId,
      action: "run.execute",
      resource: runId,
      result: "error",
      detail: { httpStatus: agentResponse.status, auditId },
    });
    throw Errors.agentUnavailable(`內部區回應 ${agentResponse.status}`);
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
    for (const frame of text.split("\n\n")) readSseFrame(frame, state);
    await finalize();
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
  let agentReader: ReadableStreamDefaultReader<Uint8Array> | null = null;

  const consume = (chunkText: string): void => {
    buffer += chunkText;
    const frames = buffer.split("\n\n");
    buffer = frames.pop() ?? "";
    for (const frame of frames) readSseFrame(frame, state);
  };

  const stream = new ReadableStream<Uint8Array>({
    async start(streamController) {
      const reader = agentResponse.body!.getReader();
      agentReader = reader;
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
        await finalize();
        streamController.close();
      } catch (error) {
        if (!finalized) {
          finalized = true;
          state.status = state.status ?? "failed";
          state.errorCode = state.errorCode ?? "stream.error";
          await finalize();
        }
        streamController.error(error);
      } finally {
        reader.releaseLock();
      }
    },
    cancel() {
      if (!finalized) {
        finalized = true;
        state.status = state.status ?? "cancelled";
        state.errorCode = state.errorCode ?? "run.cancelled";
        void finalize();
      }
      agentReader?.cancel().catch(() => {});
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
