/**
 * 讀取端點支援的模型清單（`GET <baseUrl>/models`）：設定頁「抓取模型」那顆按鈕。
 *
 * 為什麼要問端點而不是讓使用者手打：模型名稱打錯的訊息（`model_not_found`）
 * 是執行期才會爆的，而且常常在別人用你的 Assistant 時才爆。清單就在端點上，
 * 問一次就能把名稱變成下拉選單，打錯字的空間當場消失。
 *
 * 各家的形狀不一樣，這裡照上一版（`data/aicubes` 的 ai-openai-compatible cube）
 * 的處理方式收斂：
 * - OpenAI 標準：`{ data: [{ id }] }`（含 vLLM、LM Studio、llama.cpp 的 /v1）
 * - Ollama `/api/tags`：`{ models: [{ name }] }`
 * - 少數代理直接回陣列
 *
 * 只讀不寫：這支不存任何東西，抓到的清單只活在使用者那次點擊裡。
 */

export interface AiModelsResult {
  ok: boolean;
  /** 成功時排好序、去重過的模型 id。 */
  models: string[];
  /** 失敗時給人看的一句話（成功時是 null）。 */
  message: string | null;
}

/** 從 `/models` 的回應挖出模型 id；認不得的形狀回空陣列。 */
export function parseAiModels(body: unknown): string[] {
  const list = Array.isArray(body)
    ? body
    : Array.isArray((body as { data?: unknown })?.data)
      ? ((body as { data: unknown[] }).data)
      : Array.isArray((body as { models?: unknown })?.models)
        ? ((body as { models: unknown[] }).models)
        : [];
  const ids = list
    .map((item) => {
      if (typeof item === "string") return item.trim();
      const entry = item as { id?: unknown; name?: unknown; model?: unknown } | null;
      return String(entry?.id ?? entry?.name ?? entry?.model ?? "").trim();
    })
    .filter((id) => id.length > 0);
  return [...new Set(ids)].sort((a, b) => a.localeCompare(b));
}

export async function listAiModels(input: {
  baseUrl: string;
  apiKey: string;
  timeoutMs?: number;
}): Promise<AiModelsResult> {
  const baseUrl = input.baseUrl.trim().replace(/\/+$/, "");
  const headers: Record<string, string> = { accept: "application/json" };
  if (input.apiKey) headers.authorization = `Bearer ${input.apiKey}`;
  try {
    const res = await fetch(`${baseUrl}/models`, {
      headers,
      signal: AbortSignal.timeout(input.timeoutMs ?? 10000),
    });
    const text = await res.text().catch(() => "");
    if (!res.ok) {
      const hint =
        res.status === 401 || res.status === 403
          ? "（金鑰被拒絕）"
          : res.status === 404
            ? "（這個端點沒有 /models；API 端點通常要指到 .../v1 這一層）"
            : "";
      return {
        ok: false,
        models: [],
        message: `讀取模型清單失敗：HTTP ${res.status}${hint} ${text.slice(0, 200).trim()}`.trim(),
      };
    }
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      return { ok: false, models: [], message: "端點回應的不是 JSON，無法解析模型清單" };
    }
    const models = parseAiModels(body).slice(0, 500);
    if (models.length === 0) {
      return { ok: false, models: [], message: "端點沒有回報任何模型" };
    }
    return { ok: true, models, message: null };
  } catch (cause) {
    const error = cause as Error;
    const reason = error.name === "TimeoutError" ? "請求逾時（10 秒）" : error.message;
    return { ok: false, models: [], message: `連不到端點：${reason}` };
  }
}

/**
 * 「測試設定」：拿使用者填在表單上的端點、模型、金鑰真的打一次請求。
 *
 * 為什麼不是只檢查格式：`https://api.openai.com/v1` 這類字串十個有九個是對的，
 * 真正會讓人卡住的是「金鑰過期」「模型名稱打錯」「代理要求特別的 header」——
 * 這些只有真的打一次才知道。所以這裡用最小的請求（`max_tokens: 1`）驗證整條路徑，
 * 不寫入任何資料，測試完表單上的值也不會被改動。
 *
 * 平台這一層刻意直接 call，而不是透過 worker 的 `probe()`：這一版只有官方
 * openai-compatible AI cube，沒有 probe 介面；等 cube 介面有了再換掉這支。
 */

export interface AiProbeResult {
  ok: boolean;
  message: string;
}

export async function probeAiEndpoint(input: {
  baseUrl: string;
  model: string;
  apiKey: string;
  /**
   * 插槽設定裡的「額外請求參數」（`config.extraBody`），原樣併進請求內容。
   *
   * 要一起送的理由：這一格常常是**端點才認得的開關**（`chat_template_kwargs`、
   * `reasoning_effort`…），認不得就是 400。測試的價值就在「這樣存下去會不會
   * 通」，少送它就等於測了一個跟實際執行無關的請求。
   *
   * 併在最前面，跟官方 AI cube 的合併順序一致：`model`／`messages`／`stream`
   * 一律由平台蓋回自己的值。
   */
  extraBody?: Record<string, unknown>;
  timeoutMs?: number;
}): Promise<AiProbeResult> {
  const baseUrl = input.baseUrl.trim().replace(/\/+$/, "");
  const started = Date.now();
  try {
    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${input.apiKey}`,
      },
      body: JSON.stringify({
        ...(input.extraBody ?? {}),
        model: input.model,
        messages: [{ role: "user", content: "ping" }],
        max_tokens: 1,
        stream: false,
      }),
      signal: AbortSignal.timeout(input.timeoutMs ?? 15000),
    });
    const elapsed = Date.now() - started;
    const text = await res.text().catch(() => "");
    if (!res.ok) {
      return {
        ok: false,
        message: `端點回應 ${res.status}：${text.slice(0, 300).trim() || "（沒有內容）"}`,
      };
    }
    let detail = "";
    try {
      const json = JSON.parse(text) as { choices?: { message?: { content?: unknown } }[] };
      const reply = json.choices?.[0]?.message?.content;
      if (typeof reply === "string" && reply.trim()) {
        detail = `，回應「${reply.trim().slice(0, 40)}」`;
      }
    } catch {
      // 回的不是 JSON —— 對「連得上、認證過」這件事來說仍然算成功。
    }
    return { ok: true, message: `連線成功（${elapsed} ms）：${input.model} 可以正常回應${detail}` };
  } catch (cause) {
    const error = cause as Error;
    const reason = error.name === "TimeoutError" ? "請求逾時（15 秒）" : error.message;
    return { ok: false, message: `連不到端點：${reason}` };
  }
}
