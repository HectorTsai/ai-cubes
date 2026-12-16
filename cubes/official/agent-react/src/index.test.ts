/**
 * 代理插槽不持有模型與取樣參數（v1.5.0）：
 * 模型、溫度、長度上限都是 AI 插槽的設定；代理只交出這次的訊息與工具。
 *
 * 以前 `ctx.config.model`／`temperature`／`maxTokens` 三行會一起送到 AI 插槽，
 * 但代理的 schema 從來沒有那個欄位 —— 這三個值永遠是 undefined，看起來卻像
 * 「代理可以指定模型」，還讓 AI 插槽的溫度讀起來像備援用途。
 */
import { describe, expect, test } from "bun:test";
import agentCube from "./index";

interface CapturedRequest {
  messages: { role: string; content: unknown }[];
  tools: unknown[];
  [key: string]: unknown;
}

function fixture(): {
  ctx: Record<string, unknown> & {
    id: string;
    config: Record<string, unknown>;
    secrets: Record<string, string>;
    log: (...args: unknown[]) => void;
  };
  requests: CapturedRequest[];
} {
  const requests: CapturedRequest[] = [];
  const ctx = {
    id: "official.agent.react",
    // 就算舊設定裡還留著這些鍵，代理也不該把它們送出去（見升級搬移的說明）。
    config: { model: "stale-model", temperature: 0.9, maxTokens: 1 },
    secrets: {},
    log: () => {},
    ai: {
      async *stream(request: CapturedRequest) {
        requests.push(request);
        yield { type: "done", usage: { promptTokens: 3, completionTokens: 4 } };
      },
    },
    skills: [{ content: "系統提示" }],
    tools: [],
    callTool: async () => ({ ok: true, content: "ok" }),
    limits: { maxSteps: 1 },
  };
  return { ctx, requests };
}

describe("agent-react 的 AI 請求", () => {
  test("不帶 model／temperature／maxTokens（模型與溫度由 AI 插槽決定）", async () => {
    const { ctx, requests } = fixture();
    const instance = (await agentCube.create(ctx)) as {
      run(input: { messages: { role: string; content: unknown }[] }): AsyncGenerator<unknown>;
    };

    for await (const _event of instance.run({
      messages: [{ role: "user", content: "hi" }],
    })) {
      // 事件本身不是這裡要驗的；只要把 generator 跑完。
    }

    expect(requests).toHaveLength(1);
    expect(requests[0]).toEqual({
      messages: [
        { role: "system", content: "系統提示" },
        { role: "user", content: "hi" },
      ],
      tools: [],
    });
    expect(requests[0]).not.toHaveProperty("model");
    expect(requests[0]).not.toHaveProperty("temperature");
    expect(requests[0]).not.toHaveProperty("maxTokens");
  });
});
