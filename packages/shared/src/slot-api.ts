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

/**
 * 翻譯插槽的 API。
 *
 * **封閉輸出**（原文進、譯文出，長度與順序固定），所以前處理層與 agent 層都能用
 * ——這正是它跟 `ai` 分開的理由：一個翻 UI 字串的地方不該為了翻一句話去叫一顆
 * 會自己決定下一步的模型。
 *
 * 兩條的差別是「要不要問有哪些語言」：`translate` 是必要能力，`languages` 是
 * 選配（`optionalCapabilities`）。有實作的 Cube 可以讓語言選單只列它真的翻得動
 * 的語言，沒有的照舊。
 *
 * ## 為什麼是 `texts` 陣列而不是一個字串
 *
 * 一個畫面要翻的通常是十幾條短字串。逐條呼叫等於十幾次往返、十幾次快取查詢；
 * 一次送一批讓 Cube 有機會合併請求（Google 一次送多段就是這樣做的）。平台這一
 * 側仍然逐條比對快取，所以「只送沒翻過的」是呼叫端（`services/translation.ts`）
 * 的事，不是 Cube 的事。
 */
export const TRANSLATION_SLOT_API = {
  translate: {
    path: "/api/translation-slot/translate",
    method: "translate",
    streaming: false,
    summary: "送一批文字，拿回同一批的譯文（順序與長度對應，不做摘要、不加解釋）",
  },
  languages: {
    path: "/api/translation-slot/languages",
    method: "languages",
    streaming: false,
    summary: "問這顆 Cube 翻得動哪些語言（選配；語言選單用）",
  },
} as const satisfies Record<string, SlotApiRoute>;

/** `translation.text` 的版本；`provides[].version` 要跟這裡對得上。 */
export const TRANSLATION_SLOT_API_VERSION = "1.0";

/** 送進翻譯插槽的要求。 */
export interface TranslationSlotRequest {
  /** 要翻的文字。空字串照原樣回空字串，不算失敗。 */
  texts: string[];
  /** 目標語言（BCP-47，例如 `en`、`ja`、`zh-Hant`）。 */
  to: string;
  /** 來源語言；不給就讓 Cube 自己判斷。 */
  from?: string;
}

/** 翻譯插槽的回應。`translations` 與要求裡的 `texts` **同長度、同順序**。 */
export interface TranslationSlotResponse {
  translations: string[];
}

/**
 * 語言插槽的 API：站台的預設語言與支援清單，**由綁定的 Cube 提供**。
 *
 * ## 為什麼語言是插槽，不是平台設定
 *
 * 使用者定案的形狀（2026-12-08）：「有語言插槽 → 表示有 API 可以得到預設語言、
 * 支援哪些語言，設定預設語言、增加／刪除語言；沒安裝插槽 → 沒有相關 API；沒綁定
 * Cube → API 調用會失敗；綁定 Cube → API 調用會得到對應的結果。」
 *
 * 所以「這個站台有哪些介面語言」不是平台自己的一張表：它是一顆 Cube 的**狀態**
 * （官方那顆存在 `data/locale/config.json`）。平台保留一份快照給同步渲染用
 * （`<html lang>`、翻譯與介面語言的協商），但快照只是快取 —— 沒安裝就沒有
 * 語言 API、沒綁定時呼叫會失敗，介面退回平台內建三語（預設 `zh-Hant`）。
 *
 * ## 一次回完整設定，不是回「剛改的那一項」
 *
 * 四個方法都回 `{ default, supported }`：預設語言一定在支援清單裡，只回
 * `{ ok: true }` 會讓呼叫端自己拼下一個狀態，兩邊就有機會不一致。增刪也一樣 ——
 * 管理員看到的是「改完之後的樣子」，不是「我按了什麼」。
 *
 * ## 方法名＝路徑最後一段
 *
 * 多字的方法名（`setDefault`）因此讓路徑也是 camelCase，而不是 kebab-case：
 * 兩者不一致的話「方法名＝路徑最後一段」就只剩文件上的裝飾。
 */
export const LOCALE_SLOT_API = {
  config: {
    path: "/api/locale-slot/config",
    method: "config",
    streaming: false,
    summary: "讀目前的預設語言與支援清單",
  },
  setDefault: {
    path: "/api/locale-slot/setDefault",
    method: "setDefault",
    streaming: false,
    summary: "把某個語言設為預設（它必須已經在支援清單裡）",
  },
  addLocale: {
    path: "/api/locale-slot/addLocale",
    method: "addLocale",
    streaming: false,
    summary: "把一個語言加進支援清單（已經在裡面就原樣回）",
  },
  removeLocale: {
    path: "/api/locale-slot/removeLocale",
    method: "removeLocale",
    streaming: false,
    summary: "從支援清單移除一個語言（不能移除預設語言）",
  },
} as const satisfies Record<string, SlotApiRoute>;

/** `locale.provider` 的版本；`provides[].version` 要跟這裡對得上。 */
export const LOCALE_SLOT_API_VERSION = "1.0";

/** 語言插槽的設定。`default` 一定在 `supported` 裡（Cube 負責維持這個不變量）。 */
export interface LocaleSlotConfig {
  default: string;
  supported: string[];
}

/** 送進 `setDefault`／`addLocale`／`removeLocale` 的要求。 */
export interface LocaleSlotMutationRequest {
  /** BCP-47（`en`、`zh-Hant`）。 */
  locale: string;
}

/**
 * 資料庫插槽的 API：**文件（JSON）**，不是 SQL。
 *
 * ## 為什麼是文件，不是資料表
 *
 * 擁有者的 App 要存的是「一筆一筆的東西」：一篇筆記、一筆訂單、一份設定。用 SQL
 * 當插槽 API 等於要求每一顆 db-cube 都實作同一套 DDL／型別／遷移，而且 App 得
 * 跟著資料庫的方言寫 SQL —— 換一顆 Cube（SQLite → MariaDB）App 就壞了，那就
 * 違背了「換插槽不用改 App」。
 *
 * 文件沒有 DDL、沒有欄位型別、沒有遷移：`doc` 就是一個 JSON 物件，存在哪個
 * 引擎由 Cube 決定。代價是沒有 JOIN 與聚合查詢 —— 需要那些的 App 該用自己的
 * 資料庫，不是這顆共用的插槽。
 *
 * ## 文件屬於誰
 *
 * 一份文件屬於**這台機器人**，不屬於某一把金鑰：一台機器人＝一個 App、一把
 * 根金鑰、一個資料庫（MariaDB 用 `tablePrefix` 分開）。所以同一個
 * `collection`／`id`，不管用哪一把金鑰打，都是同一份文件 —— 換一把金鑰不會
 * 換一份資料。
 *
 * 隔離的邊界在**機器人之間**（各自一個資料庫／前綴），不在金鑰之間。平台也
 * 不會把呼叫端的憑證交給 Cube：Cube 拿到的是設定與密鑰，不是使用者的票。
 *
 * 不管哪一顆 Cube，**App 的呼叫方式都一樣**——這是插槽 API 的意義。
 *
 * ## `collection` 是什麼
 *
 * 文件的分類名稱（`notes`、`orders`）。它只是文件上的一個欄位，不是資料表；
 * 要不要真的開一張表由 Cube 決定。名稱限英數字、底線、減號，1–64 字。
 */
export const DB_SLOT_API = {
  get: {
    path: "/api/db-slot/get",
    method: "get",
    streaming: false,
    summary: "用 id 拿一份文件；沒有就回 doc: null",
  },
  put: {
    path: "/api/db-slot/put",
    method: "put",
    streaming: false,
    summary: "新增或覆寫一份文件（沒給 id 就由 Cube 產生）",
  },
  delete: {
    path: "/api/db-slot/delete",
    method: "delete",
    streaming: false,
    summary: "用 id 刪除一份文件",
  },
  find: {
    path: "/api/db-slot/find",
    method: "find",
    streaming: false,
    summary: "在一個 collection 裡找文件（where 只做頂層欄位的等值比對）",
  },
  collections: {
    path: "/api/db-slot/collections",
    method: "collections",
    streaming: false,
    summary: "列出這個資料庫用過的 collection",
  },
} as const satisfies Record<string, SlotApiRoute>;

/** `db.provider` 的文件 API 版本；`provides[].version` 要跟這裡對得上。 */
export const DB_SLOT_API_VERSION = "1.0";

/** 一份文件：`id` 是呼叫端給的（或 Cube 產生的），`doc` 是任意 JSON 物件。 */
export interface DbSlotDocument {
  id: string;
  doc: Record<string, unknown>;
}

/** `put` 的要求。`id` 省略＝新增，由 Cube 產生一個。 */
export interface DbSlotPutRequest {
  collection: string;
  id?: string;
  doc: Record<string, unknown>;
}

/** `put` 的回應。`created` 區分「新文件」與「覆寫」。 */
export interface DbSlotPutResponse {
  id: string;
  created: boolean;
}

/** `get`／`delete` 的要求。 */
export interface DbSlotIdRequest {
  collection: string;
  id: string;
}

/** `get` 的回應。找不到時 `doc` 是 `null`，不是 404 —— 「沒有」是正常的答案。 */
export interface DbSlotGetResponse {
  id: string;
  doc: Record<string, unknown> | null;
}

/** `delete` 的回應。 */
export interface DbSlotDeleteResponse {
  id: string;
  deleted: boolean;
}

/** `find` 的要求。`where` 的鍵是文件頂層欄位，值做等值比對。 */
export interface DbSlotFindRequest {
  collection: string;
  where?: Record<string, unknown>;
  limit?: number;
  offset?: number;
}

/** `find` 的回應。`truncated` 為真表示後面還有沒回來的文件。 */
export interface DbSlotFindResponse {
  docs: DbSlotDocument[];
  count: number;
  truncated: boolean;
}

/** `collections` 的回應。 */
export interface DbSlotCollectionsResponse {
  collections: string[];
}

/** 插槽 key → 它的 API 表。沒有列出的插槽沒有路由層契約（例：`store`／`auth`）。 */
export const SLOT_APIS: Record<string, Record<string, SlotApiRoute>> = {
  ai: AI_SLOT_API as unknown as Record<string, SlotApiRoute>,
  translation: TRANSLATION_SLOT_API as unknown as Record<string, SlotApiRoute>,
  locale: LOCALE_SLOT_API as unknown as Record<string, SlotApiRoute>,
  db: DB_SLOT_API as unknown as Record<string, SlotApiRoute>,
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
