import { Hono } from "hono";
import {
  PENDING_DEVICE_LIMIT,
  getApprovedDevice,
  getDeviceByApiKey,
  hashPairingCode,
  markDeviceTokenIssued,
  normalizePairingCode,
  pairingWindow,
  pendingDeviceCount,
  prunePendingDevices,
  registerDevice,
  resolveSlot,
  signAccessToken,
  signDeviceToken,
  writeAudit,
} from "@aicubes/kernel";
import { Errors, accessTokenRequestSchema, runRequestSchema } from "@aicubes/shared";
import type { Deps } from "../config";
import { executeRun } from "../gateway/execute";
import {
  assertScopesWithin,
  defaultTokenScopes,
  findApiKey,
  findDeviceCredential,
  findPairingKey,
  isRealAccessToken,
} from "../services/api-key-auth";
import { invokePublicSlotApi } from "../services/slot-api";
import type { AppEnv } from "../middleware/session";

function bearer(c: { req: { header: (name: string) => string | undefined } }): string {
  const header = c.req.header("authorization") ?? "";
  if (!header.startsWith("Bearer ")) throw Errors.invalidKey();
  const token = header.slice(7).trim();
  if (!token) throw Errors.invalidKey();
  return token;
}

/** 公開 API：`/v1/*`，以 API Key 驗證。 */
export function publicApiRoutes(deps: Deps) {
  const router = new Hono<AppEnv>();

  /**
   * **沒有配對的裝置＝這台機器人的 API 還不存在**（v8.62）。
   *
   * 這是狀態，不是權限：一台機器人在配對之前，`/v1/*` 連 401 都不給 ——
   * 對外看起來就是一支不存在的 API。只有 `/v1/device/*`（註冊與查狀態）例外，
   * 因為那是「還沒有 API」時唯一需要能動的東西。
   *
   * 放在認證之前是刻意的：先回答「這裡有沒有 API」，再回答「你是誰」。
   * 已撤銷的金鑰仍然走 401（`auth.invalid_key`），因為那時裝置還在、API 存在。
   */
  router.use("/v1/*", async (c, next) => {
    if (c.req.path.startsWith("/v1/device/")) return next();
    if (!(await getApprovedDevice(deps.store))) {
      throw Errors.notFound(
        "這台機器人還沒有配對任何裝置：請先到「API Key」頁產生金鑰並配對",
      );
    }
    await next();
  });

  /**
   * 裝置配對（v8.63）：App 送出 `{ api_key, name, code }`。
   *
   * ## 為什麼這條**用** api key，而其他地方都不行
   *
   * 配對是 api key 唯一還能做的事 —— 它的用途就是「告訴平台我在申請哪一把
   * 金鑰」。真正的門是**核准**：擁有者要把他自己 App log 上那 6 位數打進
   * 瀏覽器，而小偷沒有那個 session。所以洩漏的 api key 只換得到一筆 pending。
   *
   * ## 一次呼叫、三種結果
   *
   * - `202 { status: "pending" }`：申請收到了（或同一組碼又問了一次）。App 隔兩秒再問。
   * - `200 { status: "approved", token }`：擁有者核准了，這是**唯一一次**拿到簽章
   *   （`token_issued_at` 記著；弄丟了就得解除配對重來，不開後門）。
   * - `403/409/429`：窗口沒開、已經配對過、待核准滿了。
   *
   * 沒有第二條端點：輪詢就是重送同一組 `{ api_key, name, code }`。
   */
  router.post("/v1/device/pair", async (c) => {
    let json: unknown;
    try {
      json = await c.req.json();
    } catch {
      throw Errors.badRequest("請求必須是 JSON");
    }
    const body = (json ?? {}) as { api_key?: unknown; name?: unknown; code?: unknown };
    const plain = typeof body.api_key === "string" ? body.api_key.trim() : "";
    if (!plain) throw Errors.badRequest("缺少 api_key（App 後端設定裡的那把）");
    const found = await findPairingKey(deps, plain);
    if (!found) throw Errors.invalidKey();

    const code = normalizePairingCode(body.code);
    if (!code) throw Errors.badRequest("code 必須是 6 位數字（App 啟動時印在 log 上的那組）");
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (name.length < 1 || name.length > 60) {
      throw Errors.badRequest("name 必須是 1–60 個字的機器名稱（擁有者要靠它認出是哪一台）");
    }

    const existing = await getDeviceByApiKey(deps.store, found.key.id);

    // 已核准：把簽章發出去，然後永遠關上這扇門。
    if (existing?.status === "approved") {
      if (existing.token_issued_at) throw Errors.deviceTokenIssued();
      const issued = await signDeviceToken(deps.store, deps.config.masterKey, {
        apiKeyId: found.key.id,
        deviceId: existing.id,
        name: existing.name,
        scopes: found.scopes,
      });
      await markDeviceTokenIssued(deps.store, existing.id);
      await writeAudit(deps.store, {
        actorType: "api_key",
        actorId: found.key.id,
        action: "device.token.issue",
        resource: existing.id,
        result: "ok",
        detail: { name: existing.name, scopes: found.scopes },
      });
      return c.json(
        {
          status: "approved",
          device: existing.name,
          token: issued.token,
          token_type: "Bearer",
          expires_at: issued.expiresAt,
        },
        200,
        { "cache-control": "no-store" },
      );
    }

    // 還在等：同一組碼再問一次就是輪詢，不必重寫資料庫。
    if (existing?.status === "pending" && existing.code_hash === hashPairingCode(code)) {
      return c.json(
        { status: "pending", device: existing.name, retry_after: 2 },
        202,
        { "cache-control": "no-store" },
      );
    }

    // 新申請（或 App 重開換了配對碼）：窗口必須開著。
    const window = await pairingWindow(deps.store);
    if (!window.open) throw Errors.pairingClosed();
    // 先清過期／過量，再數一次：不然「清完剛好滿」會被下一筆撞過去。
    await prunePendingDevices(deps.store);
    if ((await pendingDeviceCount(deps.store)) >= PENDING_DEVICE_LIMIT) {
      throw Errors.pairingTooMany(PENDING_DEVICE_LIMIT);
    }
    const result = await registerDevice(deps.store, {
      name,
      apiKeyId: found.key.id,
      code,
    });
    await writeAudit(deps.store, {
      actorType: "api_key",
      actorId: found.key.id,
      action: "device.request",
      resource: result.row.id,
      result: "ok",
      detail: { name: result.row.name },
    });
    return c.json(
      { status: "pending", device: result.row.name, retry_after: 2 },
      202,
      { "cache-control": "no-store" },
    );
  });

  /**
   * 換票：**裝置憑證 → 短期存取權杖**（v8.61）。
   *
   * ## 為什麼要做這件事
   *
   * 裝置憑證是長期憑證（App 後端存著它）。App 若把它交給前端／手機／網頁，
   * 等於把後端身分送出去。換票讓**只存在後端的那張**留在後端，前端拿到的是
   * 15 分鐘就爛掉、而且可以收窄範圍的票。
   *
   * ## 規則
   *
   * - **只有裝置憑證能換**：拿權杖來換權杖一律 403（不然 15 分鐘的票可以無限續命）。
   *   api key 也不行 —— 它連 `/v1/*` 都進不來。
   * - `scopes` 必須是裝置憑證權限的子集；不給＝全部（前端最省事，收窄是呼叫端的事）。
   * - `ttl` 收進 60–3600 秒（沒給＝900）。**壽命就是撤銷機制**：無狀態 JWT 不能
   *   個別撤銷，所以票很短；裝置一被解除配對，先前發出的票也立刻失效
   *   （`findApiKey()` 每張票都會回頭查裝置與金鑰）。
   * - 簽發本身寫稽核（`api_token.issue`）：誰、換了什麼範圍、多長。
   */
  router.post("/v1/token", async (c) => {
    const plain = bearer(c);
    const found = await findDeviceCredential(deps, plain);
    if (!found) {
      // 拿**真的**權杖來換權杖要講清楚，不然呼叫端會以為自己的金鑰壞了；
      // 只是長得像 JWT 的垃圾一樣是 401。
      if (await isRealAccessToken(deps, plain)) throw Errors.tokenExchangeForbidden();
      throw Errors.invalidKey();
    }
    // 沒有 body 視為「全部權限、預設時長」——換一張票不該逼人先讀文件。
    let json: unknown = {};
    const body = await c.req.text();
    if (body.trim()) {
      try {
        json = JSON.parse(body);
      } catch {
        throw Errors.badRequest("請求必須是 JSON");
      }
    }
    const parsed = accessTokenRequestSchema.safeParse(json);
    if (!parsed.success) throw Errors.badRequest("請求格式錯誤", parsed.error.flatten());
    // 沒指定＝裝置憑證的全部**減掉插槽**（權杖永遠碰不到資料門，見 `TOKEN_FORBIDDEN_SCOPES`）。
    const scopes = parsed.data.scopes ?? defaultTokenScopes(found.scopes);
    assertScopesWithin(found.scopes, scopes);
    const issued = await signAccessToken(deps.store, deps.config.masterKey, {
      apiKeyId: found.key.id,
      scopes,
      ttlSeconds: parsed.data.ttl ?? null,
    });
    await writeAudit(deps.store, {
      actorType: "api_key",
      actorId: found.key.id,
      action: "api_token.issue",
      resource: found.key.id,
      result: "ok",
      detail: { scopes, ttlSeconds: issued.ttlSeconds, jti: issued.jti },
    });
    return c.json(
      {
        access_token: issued.token,
        token_type: "Bearer",
        expires_in: issued.ttlSeconds,
        scope: scopes.join(" "),
        jti: issued.jti,
      },
      200,
      // 票不進任何快取：反向代理或瀏覽器快取到一張票，等於多複製了好幾份。
      { "cache-control": "no-store" },
    );
  });

  router.post("/v1/runs", async (c) => {
    const apiKey = bearer(c);
    // Key 屬於哪一個工作區由 `executeRun()` 自己找（它才知道要開哪個庫），
    // 這裡只先擋「根本不是我們的 key」的請求，免得白跑一次 JSON 解析。
    if (!apiKey) throw Errors.invalidKey();
    let json: unknown;
    try {
      json = await c.req.json();
    } catch {
      throw Errors.badRequest("請求必須是 JSON");
    }
    const parsed = runRequestSchema.safeParse(json);
    if (!parsed.success) throw Errors.badRequest("請求格式錯誤", parsed.error.flatten());
    const result = await executeRun(deps, { apiKey, request: parsed.data });
    return result.response;
  });

  router.get("/v1/models", async (c) => {
    const apiKey = bearer(c);
    const found = await findApiKey(deps, apiKey);
    if (!found) throw Errors.invalidKey();
    if (!found.scopes.includes("models:list")) {
      throw Errors.forbidden("此 API Key 沒有 models:list 權限");
    }
    const ai = await resolveSlot(deps.store, "ai");
    if (!ai) throw Errors.agentUnavailable();
    const model = String(ai.config.model ?? "unknown");
    return c.json({
      object: "list",
      data: [{ id: model, object: "model", owned_by: "ai-cubes" }],
    });
  });

  /**
   * 對外插槽的公開入口：**所有** `place: "public"` 的插槽都走這一條。
   *
   * 形狀是使用者定案的（2026-12-08）：「公開入口當然是統一的
   * `/v1/slots/:slot/:method`；如果沒裝 db-slot 就直接錯誤了。」所以這裡不為
   * 每個插槽各開一條路徑，而是照插槽的 API 表（`SLOT_APIS`）找方法名。
   *
   * **只開 `place: "public"`**：`ai`／`agent`（機器人的大腦）與 `platform`
   * （`policy`／`schedule`／`db`／`store`…，內部原料）都不在這條入口上，只有平台
   * 與 `requiresSlots` 注入它的 Cube 打得到（v8.64；App 要資料就裝一顆 Cube，
   * 不要平台開後門）。
   * 判斷放在 `invokePublicSlotApi()` 裡，因為那是插槽定義（市集資源）的 `place`，
   * 不是這裡寫死的名字。
   *
   * scope 是**一條粗的** `slots:invoke`：細分（`db:read`／`db:write`…）等真的有
   * 需要再說，現在多加只會讓擁有者搞不清楚該勾哪一個。
   */
  router.post("/v1/slots/:slot/:method", async (c) => {
    const apiKey = bearer(c);
    const found = await findApiKey(deps, apiKey);
    if (!found) throw Errors.invalidKey();
    // 插槽是資料門：只認留在後端的裝置憑證。權杖是發給瀏覽器／手機的短期憑證，
    // 讓它也能碰資料，等於那張 15 分鐘的票就是一份全資料授權。
    if (found.via === "token") throw Errors.tokenCannotInvokeSlots();
    const slot = c.req.param("slot");
    const method = c.req.param("method");
    if (!found.scopes.includes("slots:invoke")) {
      throw Errors.forbidden("此 API Key 沒有 slots:invoke 權限");
    }
    // 沒有 body 視為 `{}`（`collections` 這種不需要參數的方法不必硬送一個空物件）。
    let payload: unknown = {};
    const body = await c.req.text();
    if (body.trim()) {
      try {
        payload = JSON.parse(body);
      } catch {
        throw Errors.badRequest("請求必須是 JSON");
      }
    }
    const result = await invokePublicSlotApi(deps, { slot, method, payload });
    return c.json(result ?? null);
  });

  return router;
}
