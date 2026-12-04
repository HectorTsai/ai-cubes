import { pathToFileURL } from "node:url";
import { normalizeReasoningLevel, slotApiMethods } from "@aicubes/shared";
import type { ReasoningLevel, ToolResult, ToolSpec } from "@aicubes/shared";

export interface CubeRuntimeSpec {
  id: string;
  entry: string;
  config: Record<string, unknown>;
  secrets?: Record<string, string>;
}

export interface WorkerBundle {
  runId: string;
  tenantId: string;
  agent: CubeRuntimeSpec;
  ai: CubeRuntimeSpec;
  /**
   * 這次執行的推理強度（來自 Assistant，見 `ExecutionPlan.reasoning`）。
   *
   * 由**平台**填進每個 AI 插槽請求 —— agent cube 不必知道 assistant 的設定，
   * AI Cube 也不必知道呼叫者是誰。少一個欄位＝`medium`。
   */
  reasoning?: ReasoningLevel;
  skills: { id: string; slug: string; name: string; content: string }[];
  /**
   * 這次執行可用的工具規格。實際執行在**宿主**（那裡才有 store、權限與稽核），
   * Worker 只能透過 `callTool()` 發意圖。
   */
  tools?: ToolSpec[];
  input: { messages: ToolMessage[] };
  limits: { maxTokens: number; timeoutMs: number; maxSteps: number };
}

/**
 * 送給模型的訊息。除了 `role`／`content`，工具迴圈還會用到
 * `tool_calls`（assistant 要求呼叫）與 `tool_call_id`（回填結果）。
 */
export interface ToolMessage {
  role: string;
  content: string;
  tool_calls?: { id: string; type: "function"; function: { name: string; arguments: string } }[];
  tool_call_id?: string;
}

const g = globalThis as unknown as {
  onmessage: ((event: MessageEvent) => void) | null;
  postMessage: (message: unknown) => void;
};

function post(message: unknown): void {
  g.postMessage(message);
}

/** 在插槽請求上補 `reasoning`（物件才補；不是物件就原樣傳給 Cube 自己判）。 */
function withReasoning(request: unknown, reasoning: ReasoningLevel): unknown {
  if (!request || typeof request !== "object") return request;
  return { ...(request as Record<string, unknown>), reasoning };
}

function makeLogger(scope: string) {
  return (...args: unknown[]) => {
    console.log(`[cube:${scope}]`, ...args);
  };
}

function allowedOrigin(baseUrl: unknown): string | null {
  if (typeof baseUrl !== "string") return null;
  try {
    return new URL(baseUrl).origin;
  } catch {
    return null;
  }
}

function makeGuardedFetch(baseUrl: unknown) {
  const origin = allowedOrigin(baseUrl);
  return async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (!origin) throw new Error("net:https denied: no allowed origin configured");
    let target: URL;
    try {
      target = new URL(url);
    } catch {
      throw new Error("net:https denied: invalid URL");
    }
    if (target.origin !== origin) {
      throw new Error(`net:https denied: ${target.origin} is not allowed`);
    }
    return fetch(input as never, init);
  };
}

/**
 * Worker → 宿主的工具呼叫橋。
 *
 * 為什麼要橋：工具一定要在宿主執行（`store`、權限、稽核都在那邊），而 Worker
 * 只有單向的 `postMessage`。所以這裡開一張 pending 表，把「送出去」與
 * 「等回音」黏成一個 Promise。
 *
 * 逾時比宿主端（15 秒）寬 5 秒：正常情況下宿主會先回 `ok: false`，
 * 這裡只是防「宿主整個沒回應」時 Worker 卡死到 run 逾時。
 */
const TOOL_WAIT_MS = 20_000;
const pendingTools = new Map<
  string,
  { resolve: (result: ToolResult) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }
>();
let toolSeq = 0;

function callHostTool(name: string, args: unknown): Promise<ToolResult> {
  const id = `tool-${Date.now()}-${++toolSeq}`;
  return new Promise<ToolResult>((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingTools.delete(id);
      reject(new Error(`工具「${name}」沒有在時限內回應`));
    }, TOOL_WAIT_MS);
    pendingTools.set(id, { resolve, reject, timer });
    post({ type: "tool.exec", id, name, args });
  });
}

function resolveHostTool(data: { id?: string; ok?: boolean; content?: string; error?: string }): void {
  if (!data.id) return;
  const entry = pendingTools.get(data.id);
  if (!entry) return;
  pendingTools.delete(data.id);
  clearTimeout(entry.timer);
  if (typeof data.content === "string") {
    // 失敗也是「結果」：模型要看得到「工具說參數錯了」才有機會自己修。
    // 只有連內容都沒有（協定層錯誤）才 reject。
    entry.resolve({ ok: Boolean(data.ok), content: data.content });
    return;
  }
  entry.reject(new Error(String(data.error ?? "工具執行失敗")));
}

async function run(bundle: WorkerBundle): Promise<void> {
  const agentModule = await import(pathToFileURL(bundle.agent.entry).href);
  const aiModule = await import(pathToFileURL(bundle.ai.entry).href);

  const aiCtx = {
    id: bundle.ai.id,
    config: bundle.ai.config,
    secrets: bundle.ai.secrets ?? {},
    fetch: makeGuardedFetch(bundle.ai.config.baseUrl),
    log: makeLogger(bundle.ai.id),
    tenantId: bundle.tenantId,
  };

  const aiFactory = aiModule.default ?? aiModule;
  if (typeof aiFactory.create !== "function") {
    throw new Error("ai cube must export create(ctx)");
  }
  const aiInstance = await aiFactory.create(aiCtx);
  // 插槽 API 由 `packages/shared/src/slot-api.ts` 定義：方法名就是路由最後一段。
  // 這裡只交出那幾個方法 —— agent cube 拿到的 `ctx.ai` 因此**就是**
  // `/api/ai-slot/*` 這組 API，而不是「恰好叫 streamChat 的某個函式」。
  const reasoning = normalizeReasoningLevel(bundle.reasoning);
  const ai: Record<string, unknown> = {};
  for (const method of slotApiMethods("ai")) {
    const handler = (aiInstance as Record<string, unknown> | null)?.[method];
    if (typeof handler !== "function") {
      throw new Error(`ai cube 沒有實作插槽 API：${method}（見 slot-api.ts）`);
    }
    // 把「這次執行的推理強度」附在請求上；`signal` 之類的後續參數原樣傳下去。
    ai[method] = (request: unknown, ...rest: unknown[]) =>
      handler.call(aiInstance, withReasoning(request, reasoning), ...rest);
  }

  const agentCtx = {
    id: bundle.agent.id,
    config: bundle.agent.config,
    skills: bundle.skills ?? [],
    ai,
    /** 可用工具的規格；空陣列＝這次執行不帶工具。 */
    tools: bundle.tools ?? [],
    /** 要求宿主執行一顆工具（名字必須在信封的 allow.tools 裡，否則宿主會拒絕）。 */
    callTool: callHostTool,
    log: makeLogger(bundle.agent.id),
    tenantId: bundle.tenantId,
    limits: bundle.limits,
  };

  const agentFactory = agentModule.default ?? agentModule;
  if (typeof agentFactory.create !== "function") {
    throw new Error("agent cube must export create(ctx)");
  }
  const agent = await agentFactory.create(agentCtx);

  if (typeof agent.run !== "function") {
    throw new Error("agent cube must implement run(input)");
  }

  const result = agent.run(bundle.input);
  if (result && typeof result[Symbol.asyncIterator] === "function") {
    for await (const event of result) {
      post({ type: "event", event });
    }
  } else if (result !== undefined) {
    post({ type: "event", event: result });
  }
}

g.onmessage = (event: MessageEvent) => {
  const data = event.data as {
    type?: string;
    bundle?: WorkerBundle;
    id?: string;
    ok?: boolean;
    content?: string;
    error?: string;
  };
  if (data.type === "tool.result") {
    resolveHostTool(data);
    return;
  }
  if (data.type !== "init" || !data.bundle) return;
  run(data.bundle)
    .then(() => post({ type: "done" }))
    .catch((error: Error) => {
      post({ type: "error", message: error.message || "cube runtime error" });
    });
};

post({ type: "ready" });
