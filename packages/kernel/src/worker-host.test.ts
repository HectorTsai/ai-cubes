/**
 * `worker-host` 把「這次執行的推理強度」附進每個 AI 插槽請求。
 *
 * 為什麼用真的 Worker 而不是 mock：這一段的重點就是「跨執行緒傳遞的 bundle 有沒有
 * 被正確讀出來、有沒有附在請求上」—— 把 Worker mock 掉，等於什麼都沒驗。
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";

const AGENT_CUBE = `export default {
  async create(ctx) {
    return {
      async *run(input) {
        // 把 AI 插槽回的事件原樣往外丟；reasoning 有附上去才看得到。
        for await (const event of ctx.ai.stream({ messages: input.messages })) yield event;
      },
    };
  },
};`;

const AI_CUBE = `export default {
  async create() {
    return {
      async chat(req) {
        return { text: String(req.reasoning), toolCalls: [], usage: { promptTokens: 1, completionTokens: 1 }, finishReason: "stop" };
      },
      async *stream(req) {
        yield { type: "echo", reasoning: req.reasoning };
        yield { type: "done", usage: { promptTokens: 1, completionTokens: 1 }, finishReason: "stop" };
      },
    };
  },
};`;

function writeCube(root: string, name: string, body: string): string {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "index.js");
  writeFileSync(file, body, "utf8");
  return file;
}

async function runBundle(reasoning?: "none" | "medium"): Promise<{ events: Record<string, unknown>[]; error?: string }> {
  const root = mkdtempSync(join(tmpdir(), "aicubes-worker-"));
  try {
    const agentEntry = writeCube(root, "agent", AGENT_CUBE);
    const aiEntry = writeCube(root, "ai", AI_CUBE);
    const worker = new Worker(new URL("./worker-host.ts", import.meta.url).href, { type: "module" });
    const events: Record<string, unknown>[] = [];
    const finished = new Promise<{ events: Record<string, unknown>[]; error?: string }>((resolve) => {
      worker.onmessage = (event: MessageEvent) => {
        const data = event.data as { type?: string; event?: Record<string, unknown>; message?: string };
        if (data.type === "event" && data.event) events.push(data.event);
        if (data.type === "done") resolve({ events });
        if (data.type === "error") resolve({ events, error: data.message });
      };
    });
    worker.postMessage({
      type: "init",
      bundle: {
        runId: "run_test",
        tenantId: "local",
        ...(reasoning ? { reasoning } : {}),
        agent: { id: "test.agent", entry: agentEntry, config: {} },
        ai: { id: "test.ai", entry: aiEntry, config: {}, secrets: {} },
        skills: [],
        tools: [],
        input: { messages: [{ role: "user", content: "hi" }] },
        limits: { maxSteps: 3, maxTokens: 128, timeoutMs: 5_000 },
      },
    });
    const result = await finished;
    worker.terminate();
    return result;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe("worker-host 的推理強度", () => {
  test("bundle.reasoning=none：AI 插槽請求看得到 reasoning=none", async () => {
    const { events, error } = await runBundle("none");
    expect(error).toBeUndefined();
    expect(events.find((row) => row.type === "echo")?.reasoning).toBe("none");
  });

  test("bundle 沒帶 reasoning：請求是 medium，不是 undefined", async () => {
    const { events, error } = await runBundle();
    expect(error).toBeUndefined();
    expect(events.find((row) => row.type === "echo")?.reasoning).toBe("medium");
  });
});
