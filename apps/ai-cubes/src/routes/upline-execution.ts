/**
 * 上線**代執行**的入口：`POST /api/upline/run`（下線憑據）。
 *
 * 為什麼是平台路由而不是那顆 Cube 的事：代執行＝「用我的 agent 跑一段對話」，
 * 那些東西（助手、政策、信封、用量、稽核）全部在平台裡；Cube 只負責**傳輸**
 * （下線那顆 `official.upline.http` 的 `relayRun()` 把請求送過來、把串流帶回去）。
 * 所以「換一顆走別的傳輸方式的上線 Cube」不必動這裡，而「換一個跑模型的方式」
 * 也不必動那顆 Cube。
 *
 * ## 兩層，跟拿貨一樣
 *
 * | 層 | 擋什麼 | 在哪 |
 * | --- | --- | --- |
 * | 門 | 這台能不能進來 | `downstream` 插槽（名冊＋政策） |
 * | 範圍 | 能不能叫我跑模型 | 憑據的 `run:execute`（門只會再收窄） |
 * | 借不借 | 我願不願意把 `ai`／`agent` 借出去 | `upline.access`（v8.31） |
 *
 * **「借不借」也要在這一端擋**（v8.31）：下線那一台的 `provides` 是**快照**
 * （開機、逛市集、開綁定頁才刷新），所以我把 `ai` 改成「不給」之後，它手上的舊
 * 清單還會繼續把整場 run 送進來。只靠自我介紹不廣告是不夠的 —— 那是通知，不是門。
 *
 * `run:execute` 與 `marketplace:read` **刻意分開**：拿一份檔案跟燒我的模型額度
 * 不是同一件事，發憑據的人要能只給其中一種。
 *
 * ## 請求形狀
 *
 * ```json
 * POST /api/upline/run
 * Authorization: Bearer dl_live_…
 * { "request": { "input": { "messages": [...] }, "page": "/", "stream": true } }
 * ```
 *
 * 回應就是本機跑的那一份：`stream: true` 是 SSE，`false` 是 JSON。所以下線那一端
 * 只是「換一台在跑」，格式完全一樣。
 */
import { Hono } from "hono";
import { DOWNSTREAM_RUN_SCOPE, Errors, runRequestSchema } from "@aicubes/shared";
import { writeAudit } from "@aicubes/kernel";
import type { Deps } from "../config";
import { executeRun } from "../gateway/execute";
import type { AppEnv } from "../middleware/session";
import { openDownstream } from "../services/downstream";
import { loadUplineAccess } from "../services/upline-access";

/** 代執行的路徑。自我介紹會廣告它（沒有的話下線那顆 Cube 會給一個看得懂的錯）。 */
export const UPLINE_RUN_ENDPOINT = "/api/upline/run";

export function uplineExecutionRoutes(deps: Deps) {
  const router = new Hono<AppEnv>();

  router.post(UPLINE_RUN_ENDPOINT, async (c) => {
    // 門：誰能進來（憑據在平台驗，政策在那顆 Cube）。
    const opened = await openDownstream(deps, c.req.header("authorization"));
    try {
      // 插槽借不借：代執行**必然**用到這一台的 ai ＋ agent（整場 run 在這一台跑），
      // 所以兩顆有一顆是「不給」就不能跑。少了這道，下線手上的舊快照會讓它繼續送。
      const access = await loadUplineAccess(deps.store);
      if (access.ai === "off" || access.agent === "off") {
        const closed = access.ai === "off" ? "ai" : "agent";
        throw Errors.forbidden(
          `這台沒有把 ${closed} 插槽借給下線（「給下線用」＝不給），所以代執行不能用：請上線的管理員在 /bindings/${closed} 的設定頁把它改回「給」`,
        );
      }
      if (!opened.grant.scopes.includes(DOWNSTREAM_RUN_SCOPE)) {
        throw Errors.forbidden(
          `這台下線（${opened.peer.label}）的憑據沒有代執行權（${DOWNSTREAM_RUN_SCOPE}）：請上線的管理員在「下線」頁換發一支含這個範圍的憑據，並在門的設定裡把它列進 scopes`,
        );
      }
      let body: unknown;
      try {
        body = await c.req.json();
      } catch {
        throw Errors.badRequest("要送 JSON（{ request }；content-type: application/json）");
      }
      const raw = (body as { request?: unknown })?.request;
      const parsed = runRequestSchema.safeParse(raw);
      if (!parsed.success) {
        throw Errors.badRequest("request 格式錯誤", parsed.error.flatten());
      }
      try {
        const result = await executeRun(deps, {
          request: parsed.data,
          // 稽核的 actorType 會是 `downstream`：出問題時一眼看得出這一場是別台跑掉的。
          downline: { id: opened.peer.id, label: opened.peer.label },
        });
        await writeAudit(deps.store, {
          actorType: "downstream",
          actorId: opened.peer.id,
          action: "downstream.run",
          resource: result.runId,
          result: "ok",
          detail: {
            label: opened.peer.label,
            scopes: opened.grant.scopes.join(","),
            page: parsed.data.page ?? null,
            stream: parsed.data.stream !== false,
          },
        });
        return result.response;
      } catch (error) {
        await writeAudit(deps.store, {
          actorType: "downstream",
          actorId: opened.peer.id,
          action: "downstream.run",
          resource: opened.peer.id,
          result: "error",
          detail: {
            label: opened.peer.label,
            // 代執行失敗的碼原樣記下來（`platform.not_ready`、`policy.denied`……）。
            errorCode: (error as { code?: string }).code ?? "run.failed",
          },
        });
        throw error;
      }
    } finally {
      await opened.close();
    }
  });

  return router;
}
