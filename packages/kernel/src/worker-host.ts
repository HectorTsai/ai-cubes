import { pathToFileURL } from "node:url";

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
  skills: { id: string; slug: string; name: string; content: string }[];
  input: { messages: { role: string; content: string }[] };
  limits: { maxTokens: number; timeoutMs: number; maxSteps: number };
}

const g = globalThis as unknown as {
  onmessage: ((event: MessageEvent) => void) | null;
  postMessage: (message: unknown) => void;
};

function post(message: unknown): void {
  g.postMessage(message);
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
  const ai = await aiFactory.create(aiCtx);

  const agentCtx = {
    id: bundle.agent.id,
    config: bundle.agent.config,
    skills: bundle.skills ?? [],
    ai,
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
  const data = event.data as { type?: string; bundle?: WorkerBundle };
  if (data.type !== "init" || !data.bundle) return;
  run(data.bundle)
    .then(() => post({ type: "done" }))
    .catch((error: Error) => {
      post({ type: "error", message: error.message || "cube runtime error" });
    });
};

post({ type: "ready" });
