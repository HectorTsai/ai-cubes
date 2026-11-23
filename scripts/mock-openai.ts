const encoder = new TextEncoder();

function sse(data: unknown): string {
  return `data: ${JSON.stringify(data)}\n\n`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const server = Bun.serve({
  port: Number(process.env.MOCK_OPENAI_PORT || 8790),
  hostname: "127.0.0.1",
  idleTimeout: 0,
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/healthz") return Response.json({ ok: true });

    // 設定頁的「抓取模型」：`GET <baseUrl>/models`。故意放一個嵌入模型，
    // 讓「清單照單全收、不偷偷過濾」這件事在畫面上看得出來。
    if (request.method === "GET" && url.pathname.endsWith("/models")) {
      const auth = request.headers.get("authorization") || "";
      if (process.env.MOCK_OPENAI_REQUIRE_KEY === "1" && !auth.startsWith("Bearer ")) {
        return Response.json({ error: { message: "missing api key" } }, { status: 401 });
      }
      return Response.json({
        object: "list",
        data: [
          { id: "mock-1", object: "model" },
          { id: "mock-small", object: "model" },
          { id: "mock-embedding", object: "model" },
        ],
      });
    }

    if (request.method !== "POST" || !url.pathname.endsWith("/chat/completions")) {
      return Response.json({ error: "not found" }, { status: 404 });
    }

    let body: {
      model?: string;
      messages?: { role: string; content: string }[];
      stream?: boolean;
    } = {};
    try {
      body = (await request.json()) as typeof body;
    } catch {
      return Response.json({ error: "invalid json" }, { status: 400 });
    }

    const prompt = body.messages?.map((message) => message.content).join(" ").slice(0, 200) ?? "";
    const chunks = ["（Mock）", "收到你的訊息：", prompt, "\n\n這", "是離線", "測試用的", " OpenAI", " 相容串流回應。"];
    const model = body.model || "mock-1";
    const promptTokens = Math.max(1, Math.ceil(prompt.length / 4));
    const completionTokens = Math.max(1, Math.ceil(chunks.join("").length / 4));

    if (body.stream === false) {
      await sleep(80);
      return Response.json({
        id: "chatcmpl-mock",
        object: "chat.completion",
        model,
        choices: [
          {
            index: 0,
            message: { role: "assistant", content: chunks.join("") },
            finish_reason: "stop",
          },
        ],
        usage: {
          prompt_tokens: promptTokens,
          completion_tokens: completionTokens,
          total_tokens: promptTokens + completionTokens,
        },
      });
    }

    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const send = (payload: unknown) => controller.enqueue(encoder.encode(sse(payload)));
        for (const chunk of chunks) {
          send({
            id: "chatcmpl-mock",
            object: "chat.completion.chunk",
            model,
            choices: [{ index: 0, delta: { content: chunk }, finish_reason: null }],
          });
          await sleep(60);
        }
        send({
          id: "chatcmpl-mock",
          object: "chat.completion.chunk",
          model,
          choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
        });
        send({
          id: "chatcmpl-mock",
          object: "chat.completion.chunk",
          model,
          choices: [],
          usage: {
            prompt_tokens: promptTokens,
            completion_tokens: completionTokens,
            total_tokens: promptTokens + completionTokens,
          },
        });
        controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        controller.close();
      },
    });

    return new Response(stream, {
      headers: {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache",
        connection: "keep-alive",
      },
    });
  },
});

console.log(`Mock OpenAI listening on ${server.url}`);
