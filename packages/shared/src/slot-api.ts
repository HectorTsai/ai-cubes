/**
 * 插槽 API —— **插槽就是幾條路由**，Cube 的工作只是把它們實作出來。
 *
 * 這份檔案是插槽 API 的唯一出處。平台用路徑稱呼一個能力（`POST
 * /api/ai-slot/stream`），Cube 用**路徑最後一段**當方法名（`stream`）。兩邊
 * 靠的只有這張表，沒有第二種叫法，也沒有「能力代號 → 方法名」的對照表。
 *
 * ## 為什麼是路由而不是「能力代號」
 *
 * 以前契約長這樣：manifest 宣告 `provides: [{ capability: "ai.provider" }]`，
 * 平台去猜「提供這個能力的 Cube 應該有 `create(ctx)` 回傳 `{ streamChat }`」。
 * 那個對應關係只存在平台的程式碼裡 —— 看 manifest 的人看不出來，寫 Cube 的人
 * 得讀平台的原始碼才知道要匯出什麼，而且每一種插槽都要各自約定一次。
 *
 * 換成路由之後：**路徑就是介面**。要接一顆新的 AI Cube，看這段就知道實作
 * `chat` 與 `stream` 兩個方法；要換成一個獨立服務，同一個路徑也照樣成立
 * （平台那一側只差在「呼叫本機 worker」或「呼叫 HTTP」）。
 *
 * ## 一顆 Cube 要實作什麼
 *
 * ```js
 * export default {
 *   async create(ctx) {
 *     return {
 *       // POST /api/ai-slot/chat —— 一次回完
 *       async chat(req) { … },
 *       // POST /api/ai-slot/stream —— 串流事件（async generator）
 *       async *stream(req, signal) { … },
 *     };
 *   },
 * };
 * ```
 *
 * `create(ctx)` 不是插槽 API 的一部分，它只是「拿到這次執行的執行環境」
 * （`ctx.config`／`ctx.secrets`／`ctx.fetch`／`ctx.log`）。方法名＝路由名。
 *
 * @module
 */

/** 一條插槽 API：路徑、方法名、有沒有串流。 */
export interface SlotApiRoute {
  /** 平台這一側的路徑；就是這條 API 的名字。 */
  path: string;
  /** Cube 要實作的方法名 —— 固定是 `path` 的最後一段。 */
  method: string;
  /** `true`：回傳一串事件（async generator）。`false`：一次回完的 JSON。 */
  streaming: boolean;
  /** 一句話說明這條 API 做什麼（畫文件、寫錯誤訊息用）。 */
  summary: string;
}

/**
 * 人工智慧插槽的 API。
 *
 * 只有兩條：要串流用 `stream`，要一次回完用 `chat`。刻意**不**把
 * 「embedding／rerank／OCR」塞進來 —— 那些是不同插槽的事（`embedding` 有自己
 * 的插槽），硬塞進 `ai` 只會讓每一顆 AI Cube 都被迫實作自己不用的方法。
 */
export const AI_SLOT_API = {
  chat: {
    path: "/api/ai-slot/chat",
    method: "chat",
    streaming: false,
    summary: "送一段對話，一次拿回完整回覆（含工具呼叫與用量）",
  },
  stream: {
    path: "/api/ai-slot/stream",
    method: "stream",
    streaming: true,
    summary: "送一段對話，逐段拿回回覆（SSE／async generator）",
  },
} as const satisfies Record<string, SlotApiRoute>;

/** `api.provider` 的版本；`provides[].version` 要跟這裡對得上。 */
export const AI_SLOT_API_VERSION = "1.0";

/** 插槽 key → 它的 API 表。沒有列出的插槽沒有路由層契約（例：`db`）。 */
export const SLOT_APIS: Record<string, Record<string, SlotApiRoute>> = {
  ai: AI_SLOT_API as unknown as Record<string, SlotApiRoute>,
};

/** 一個插槽要求 Cube 實作的方法名（`["chat", "stream"]`）；沒有就回空陣列。 */
export function slotApiMethods(slotKey: string): string[] {
  const api = SLOT_APIS[slotKey];
  return api ? Object.values(api).map((route) => route.method) : [];
}

/** 這個方法名是不是那個插槽的 API（錯字要擋下來，不能默默當成「沒實作」）。 */
export function isSlotApiMethod(slotKey: string, method: string): boolean {
  const api = SLOT_APIS[slotKey];
  return Boolean(api && Object.values(api).some((route) => route.method === method));
}
