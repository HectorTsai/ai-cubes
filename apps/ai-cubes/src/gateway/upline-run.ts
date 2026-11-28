/**
 * 上線**代執行**（本機沒有 `ai`／`agent` 時，整場 run 交給上線跑）。
 *
 * ## 這補的是哪個洞
 *
 * P5 讓 `ai`／`agent`／`systemone` 可以「解析到上線」（`source: "upline"`）：
 * 眼睛會綠、`isPlatformReady()` 會過 —— 但 `/v1/runs` 還是要求本機綁定，所以
 * 一台只有 `policy` ＋ `db` 的節點會是「**眼睛綠、跑不動**」。這裡把那條路接起來：
 * 解析到上線，就把整個請求轉給上線，它用自己的模型與 agent 跑，串流原樣傳回來。
 *
 * ## 誰的助手、誰的政策
 *
 * **上線的**。代執行是「借用上線的整顆 agent」，不是「本機編排 ＋ 上線的模型」：
 * 信封（`EnvelopeClaims`）綁著那顆 agent 的 checksum，跨機器簽不出來；助手與技能
 * 也是本機資源（slug 只在自己的庫裡有意義）。所以轉過去之前會**拔掉** `assistant`
 * 與 `skill`：帶著本機 slug 去上線問，只會換到一句 `assistant.unresolved`。
 * 頁面（`page`）與頁面資料（`pageModel`）留著 —— 那描述的是「使用者眼前這一頁」，
 * 對上線的助手一樣有用。
 *
 * **本機的 policy 先擋一次**（`evaluatePolicy()`）：policy 是「這台自己的決定」，
 * 代執行不代表可以把本機的規矩跳過。它與模型呼叫無關（政策 cube 在本行程內跑），
 * 所以這道檢查很便宜。**只擋不改寫**：`rewrite` 要動請求內容，而本機看不到上線的
 * 助手設定與系統提示，照著一半的資訊改寫反而危險 —— `rewrite` 記進稽核，改寫留給
 * 上線那一側的 policy。上線的 policy 照樣會套：它才是呼叫模型的那一台。
 *
 * ## 記帳仍然在本機
 *
 * 代執行不是「本機什麼都不管」：`runs`／`usage`／稽核都寫**本機**那一份
 * （`agentCube: "upline"`），稽核另外記 `proxied: true` 與上線是哪一顆 —— 出事時
 * 「這一場是誰跑的」要答得出來。上線那一側也會記一筆 `downstream.run`。
 */
import { AppError, Errors, newId } from "@aicubes/shared";
import type { RunRequest } from "@aicubes/shared";
import { finishRun, recordUsage, startRun, writeAudit } from "@aicubes/kernel";
import type { Deps } from "../config";
import { loadSlotCube } from "../services/slot-cube";
import { evaluatePolicy } from "./policy";
import { loadUplineState, UPLINE_SLOT } from "../services/upline";
import type { UplineState } from "../services/upline";
import { resolveSlotDetail } from "@aicubes/kernel";
import type { ExecuteResult } from "./execute";

/** 本機「哪幾顆核心插槽要由上線提供」。空陣列＝不必代執行。 */
export async function uplineProvidedSlots(deps: Deps): Promise<
  { upline: UplineState; slots: string[] } | null
> {
  // 最常見的情況（兩顆都在本機）：連上線狀態都不必讀。
  const [aiOwn, agentOwn] = await Promise.all([
    resolveSlotDetail(deps.store, "ai"),
    resolveSlotDetail(deps.store, "agent"),
  ]);
  if (aiOwn.installation && agentOwn.installation) return null;

  const upline = await loadUplineState(deps);
  if (!upline.cubeId) return null;
  const slots: string[] = [];
  for (const slot of ["ai", "agent"]) {
    const detail = await resolveSlotDetail(deps.store, slot, {
      upline: { provides: upline.provides },
    });
    // **明確留白（`binding_mode = none`）＝不要上線代打。** 那句話是管理員說的
    // 「我不要」，不是「我沒有」：硬把整場轉給上線，等於把他關掉的東西又打開了。
    // 至於 `none`（沒綁、上線也沒提供）就不必管 —— 它本來就會落到「還沒就緒」。
    if (detail.source === "blocked") return null;
    if (detail.source === "upline") slots.push(slot);
  }
  return slots.length > 0 ? { upline, slots } : null;
}

/** 代執行時要送出去的請求：拔掉只在本機有意義的欄位（見檔頭）。 */
export function uplineRequestOf(
  request: RunRequest,
  options: { allowPageModel: boolean },
): RunRequest {
  const out: RunRequest = { ...request };
  // 本機資源：上線那一台沒有這些 slug。
  delete out.assistant;
  delete out.skill;
  if (!options.allowPageModel) delete out.pageModel;
  return out;
}

interface ProxyState {
  model: string;
  promptTokens: number;
  completionTokens: number;
  status: "completed" | "failed" | "cancelled" | null;
  errorCode: string | null;
}

/** 一條 SSE 框（上線的格式與本機相同：`event: …` ＋ `data: {…}`）。 */
function readFrame(frame: string, state: ProxyState): void {
  for (const line of frame.split("\n")) {
    if (!line.startsWith("data:")) continue;
    const raw = line.slice(5).trim();
    if (!raw) continue;
    let event: {
      type?: string;
      model?: string;
      promptTokens?: number;
      completionTokens?: number;
      code?: string;
    };
    try {
      event = JSON.parse(raw) as typeof event;
    } catch {
      continue;
    }
    if (event.type === "run.started" && typeof event.model === "string") {
      state.model = event.model;
    } else if (event.type === "usage") {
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
 * 把整個 run 轉給上線。
 *
 * 呼叫端（`executeRun()`）已經驗過本機的 API Key／擁有者；這裡只負責：
 * 開一次 `runs`、轉發、把上線的串流原樣傳回去、結束時收帳。
 */
export async function executeOnUpline(
  deps: Deps,
  input: { request: RunRequest; allowPageModel?: boolean },
  actor: { apiKeyId: string | null; actorType: "api_key" | "user" | "downstream"; actorId: string },
  target: { upline: UplineState; slots: string[] },
): Promise<ExecuteResult> {
  const workspaceId = "local";

  // **本機 policy 先擋一次**：代執行不是「換一台機器就不必守本機的規矩」。政策
  // cube 載入與判斷都在本行程內（不是模型呼叫），所以這道檢查很便宜。
  //
  // 只擋不改寫：`rewrite` 要動的是**請求內容**，而本機看不到上線的助手設定與
  // 系統提示（那些在上線那一側），照著只看到一半的資訊改寫反而危險。`rewrite`
  // 記進稽核，改寫留給上線的 policy 做。
  const localPolicy = await evaluatePolicy(deps, input.request.input);
  if (localPolicy.decision === "deny") {
    await writeAudit(deps.store, {
      actorType: actor.actorType,
      actorId: actor.actorId,
      workspaceId,
      action: "run.policy_denied",
      result: "deny",
      detail: {
        decision: "deny",
        reasonCount: localPolicy.reasons.length,
        // 這一場本來要交給上線：稽核要分得出是「上線擋的」還是「本機擋的」。
        proxied: true,
        upline: `${target.upline.cubeId}@${target.upline.version}`,
        providedSlots: target.slots.join(","),
      },
    });
    throw Errors.policy("請求未通過內容政策檢查", localPolicy.reasons);
  }

  const handle = await loadSlotCube(deps, UPLINE_SLOT);
  const relay = handle?.instance?.relayRun;
  if (!handle || typeof relay !== "function") {
    await handle?.close?.();
    throw Errors.uplineNoExecution(
      `這台的 ${target.slots.join("、")} 由上線提供（${target.upline.cubeId} v${target.upline.version}），但上線插槽綁的 Cube 沒有代執行（relayRun）—— 換一顆支援 \`upline.execution\` 的上線 Cube（官方 HTTP 上線 1.4 以上）`,
    );
  }

  const runId = newId("run");
  const startedAt = Date.now();
  const request = uplineRequestOf(input.request, {
    allowPageModel: Boolean(input.allowPageModel),
  });

  await startRun(deps.store, {
    id: runId,
    apiKeyId: actor.apiKeyId,
    // 跑的是上線的 agent／ai：本機的 `runs` 只記「這一場交給了誰」。版本不知道
    // （上線可能隨時換版），所以記 `upline`，真正的識別碼在上線那一側的稽核裡。
    agentCube: "upline",
    aiCube: "upline",
    model: "upline",
  });
  const auditId = await writeAudit(deps.store, {
    actorType: actor.actorType,
    actorId: actor.actorId,
    workspaceId,
    action: "run.request",
    resource: runId,
    result: "allow",
    detail: {
      proxied: true,
      upline: `${target.upline.cubeId}@${target.upline.version}`,
      providedSlots: target.slots.join(","),
      apiKeyId: actor.apiKeyId,
      // 本機 policy 看過這一場（`allow`／`rewrite`）；`deny` 在上面就回頭了。
      localPolicy: localPolicy.decision,
    },
  });

  const state: ProxyState = {
    model: "upline",
    promptTokens: 0,
    completionTokens: 0,
    status: null,
    errorCode: null,
  };
  let done = false;
  const finalize = async (): Promise<void> => {
    if (done) return;
    done = true;
    const status = state.status ?? "failed";
    const runStatus = status === "completed" ? "completed" : "failed";
    const latencyMs = Date.now() - startedAt;
    await finishRun(deps.store, runId, {
      status: runStatus,
      errorCode: state.errorCode ?? undefined,
      promptTokens: state.promptTokens,
      completionTokens: state.completionTokens,
      latencyMs,
    });
    await recordUsage(deps.store, {
      id: newId("usg"),
      runId,
      model: state.model,
      promptTokens: state.promptTokens,
      completionTokens: state.completionTokens,
      latencyMs,
      status: runStatus,
    });
    await writeAudit(deps.store, {
      actorType: actor.actorType,
      actorId: actor.actorId,
      workspaceId,
      action: "run.execute",
      resource: runId,
      result: status === "completed" ? "allow" : "error",
      detail: {
        proxied: true,
        upline: `${target.upline.cubeId}@${target.upline.version}`,
        model: state.model,
        status,
        errorCode: state.errorCode,
        promptTokens: state.promptTokens,
        completionTokens: state.completionTokens,
        latencyMs,
        auditId,
      },
    });
    await handle.close();
  };

  let response: Response;
  try {
    response = await (relay as (request: RunRequest) => Promise<Response>).call(handle.instance, request);
  } catch (error) {
    state.status = "failed";
    state.errorCode = "upline.unreachable";
    await finalize();
    // 上線連不上／它自己回錯：這是「這台現在跑不動」，不是請求本身的錯。
    throw new AppError(
      "upline.unreachable",
      502,
      `代執行失敗：上線（${target.upline.cubeId}）現在跑不動 —— ${(error as Error).message}`,
    );
  }

  if (!response.ok || !response.body) {
    const text = await response.text().catch(() => "");
    state.status = "failed";
    state.errorCode = `upline.http_${response.status}`;
    await finalize();
    throw new AppError(
      "upline.run_failed",
      502,
      `代執行被上線拒絕（HTTP ${response.status}）：${
        text.trim().slice(0, 300) || "上線沒有說明原因（可能憑據沒有 run:execute，或它沒有綁 ai／agent）"
      }`,
    );
  }

  // 非串流：上線回的是 JSON（同一個 `executeRun()` 的兩條路），原樣轉出去，
  // 只把 `id` 換成本機這一場 —— 呼叫端拿到的是**它問的那一場**。
  if (input.request.stream === false) {
    const body = (await response.json().catch(() => null)) as
      | {
          status?: string;
          model?: string;
          output?: string;
          usage?: { promptTokens?: number; completionTokens?: number };
          error?: string | null;
        }
      | null;
    if (body) {
      state.status = body.status === "completed" ? "completed" : "failed";
      state.errorCode = body.error ?? null;
      if (typeof body.model === "string" && body.model) state.model = body.model;
      state.promptTokens = Number(body.usage?.promptTokens ?? 0);
      state.completionTokens = Number(body.usage?.completionTokens ?? 0);
    } else {
      state.status = "failed";
      state.errorCode = "upline.bad_response";
    }
    await finalize();
    return {
      runId,
      response: Response.json({
        id: runId,
        object: "run",
        status: state.status,
        model: state.model,
        output: body?.output ?? "",
        usage: { promptTokens: state.promptTokens, completionTokens: state.completionTokens },
        error: state.errorCode,
      }),
    };
  }

  const decoder = new TextDecoder();
  let buffer = "";
  let finalized = false;
  let upstream: ReadableStreamDefaultReader<Uint8Array> | null = null;

  const consume = (chunkText: string): void => {
    buffer += chunkText;
    const frames = buffer.split("\n\n");
    buffer = frames.pop() ?? "";
    for (const frame of frames) readFrame(frame, state);
  };

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const reader = response.body!.getReader();
      upstream = reader;
      try {
        for (;;) {
          const { done: finished, value } = await reader.read();
          if (finished) break;
          consume(decoder.decode(value, { stream: true }));
          controller.enqueue(value);
        }
        consume(decoder.decode());
        if (buffer) readFrame(buffer, state);
        finalized = true;
        await finalize();
        controller.close();
      } catch (error) {
        if (!finalized) {
          finalized = true;
          state.status = state.status ?? "failed";
          state.errorCode = state.errorCode ?? "stream.error";
          await finalize();
        }
        controller.error(error);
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
      upstream?.cancel().catch(() => {});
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
