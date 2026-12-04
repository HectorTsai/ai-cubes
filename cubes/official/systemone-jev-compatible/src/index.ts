/**
 * Official Jev-compatible systemone cube（`systemone.decide ^1.0`）。
 *
 * 契約：
 * `decide({ state, questions, model? }) → Answer[]`
 *
 * 四種題型：`noul`（是非→機率）、`choice`（選項→機率分佈＋confidence）、
 * `score`（刻度→分數）、`box`（影像→正規化座標框）。每題帶 `id`，答案依 `id` 對回去。
 *
 * `box` 在官方是**原型**題型：請求要帶影像，而且要比照官方送 `TypeSafe-Danger-Zone-Images: true`。
 * 影像的送法兩邊不一樣（v1.6.0，見下面「影像」一節），這顆會自己換手。
 *
 * 這一層刻意**不解析文字**：決策模型回的是結構化機率，平台拿它做判斷，
 * 所以格式不對就丟錯，不要「猜一個看起來合理的值」。
 *
 * ## 端點的路徑與形狀（v1.5.0：照官方 OpenAPI）
 *
 * 2026-09 起草時猜的是 `POST /decide`、`questions` 是**陣列** —— 那是照 Jev 的
 * 說明寫的猜測，不是任何端點的實作。官方 OpenAPI（`https://api.typesafe.ai/openapi.json`）
 * 只有兩條路徑：`GET /v1/models` 與 `POST /v1/systemone`：
 *
 *   POST <baseUrl>/systemone
 *   { model, state, questions: { "<題號>": { type, instructions, criteria } } }
 *   → { model, answers: { "<題號>": { type, noul | choice + probabilities | score } } }
 *
 * 本機的相容端點（`dui-ai:52626`，`d3:mini`）同一個形狀，另外還列模型
 * （`GET <baseUrl>/systemone/models` → `{object:"list", data:[{id:"d3:mini", api:"systemone", …}]}`），
 * 所以「抓取選項」打得到真正的清單。舊路徑 `/v1/decisions` 是別名、仍然回 200，
 * 但**不是契約**：契約只有 `/systemone`。
 *
 * `questions` 在平台這一側是陣列（一題一個 `id`），端點要的是物件（題號→題目）：
 * 轉換只寫在 `requestOf()`／`answerOf()` 兩個地方，所以「平台看到的題目」與
 * 「端點收到的題目」永遠是同一組，回來的答案也一定對得回原題號。
 *
 * ## 影像（v1.7.0：三種端點、三種送法）
 *
 * 實測於 2026-12-02，三台端點對「圖要怎麼送」的答案都不一樣：
 *
 * - **官方雲端**：`assets: { "<佔位符>": { type:"image", format, data_base64 } }`，佔位符
 *   要出現在 `state`／`instructions`／`criteria` 的字串裡才會被換成圖，另外要送
 *   `TypeSafe-Danger-Zone-Images: true`。
 * - **FastFlowLM 相容端點**（`dui-ai:52626`，`d3:mini`）：`images: ["data:image/…;base64,…"]`
 *   （**一定要 data URL**），看不到佔位符；送 `assets` 回 422「'assets' not understood」，
 *   送純 base64 會回 422「strict mode: images must be given as a data: URL string」。
 * - **ollama 0.40.x**（本機 `d3:4b`）：`images: ["<純 base64>"]`（**data URL 會 400
 *   `illegal base64 data`**），而且 `assets` 會被**默默吃下、完全不用** —— 回 200，
 *   但圖根本沒進去，答案跟「沒給圖」一樣。這是三種裡唯一**不報錯的錯**。
 *
 * 所以光靠「擋不擋」分不出 ollama：它的 200 看起來跟官方一樣。改法是**先問它是誰**：
 * `GET <origin>/api/tags` 的模型列若帶 `capabilities` 且含 `decision`，就是 ollama 形狀
 * （FastFlowLM 的 `/api/tags` 沒有這個欄位，雲端沒有這條路徑），那條路直接送純 base64 的
 * `images`；其餘（官方、FastFlowLM）照 v1.6.0 的順序：先送 `assets`，遇到
 * 「'assets' not understood」才換 `images`（data URL），遇到 base64 的 400 才換純 base64。
 * **只認這幾句**：別的錯誤照原樣丟出去，不然會把真正的問題蓋掉。
 *
 * ## 模型清單（v1.7.0：三種來源、三種問法）
 *
 * 「抓取選項」問的是端點，三台端點把模型清單放在不同地方：
 *
 * - **官方雲端**：只有 `GET /v1/models`（要金鑰；沒帶回 403），`/v1/systemone/models` 404。
 * - **FastFlowLM**：兩套型錄 —— `GET /v1/systemone/models` 是決策模型（只有 `d3:mini`），
 *   `GET /v1/models` 是 FastFlowLM 的 49 顆語言模型（`d3:mini` 不在裡面）。
 *   `/api/tags` 有 49 顆，但**沒有** `capabilities`。
 * - **ollama**：`/v1/systemone/models` 404；`/v1/models` 是全部 4 顆（含嵌入／翻譯模型）；
 *   只有 `GET /api/tags` 的 `capabilities` 說得出誰是 `decision`（`d3:4b` 是
 *   `["decision","vision"]`，其餘是 `completion`／`embedding`）。
 *
 * 所以先問 `<baseUrl>/systemone/models`，404 才退回 `<baseUrl>/models`；退回的那條再問一次
 * `/api/tags`，有 `capabilities` 就只留 `decision` 的那幾顆（ollama 才不會把嵌入模型也列進來）。
 * 「抓取選項」是給人挑的，列錯比列少更糟。
 *
 * v1.8.0 補一條：**有 `capabilities` 但一顆 `decision` 都沒有**時直接回一句「這台沒有決策
 * 模型，名稱直接填」，不要退回全部。那些是嵌入／翻譯／語言模型，選了也只會 400；本機卸載
 * `d3` 之後的 ollama 就是這個狀況（`/models` 3 顆、`decision` 0 顆）。
 *
 * ## 本機 d3 卸載、ollama 分支為什麼還留著（v1.8.0）
 *
 * 2026-12-02 量完速度後，本機 ollama 的 `d3:4b`／`d3:2b` 已卸載：純 CPU 推論，三題
 * 30.2 s／12.2 s，`d3:4b` 兩題就超過這顆宣告的 20 s。實際在用的是 `dui-ai:52626`
 * 的 `d3:mini`（NPU，三題 0.6 s）。
 *
 * 三種端點的判斷**沒有拿掉**：`/api/tags` 有 `capabilities` 就是 ollama 形狀（影像送
 * 純 base64、模型清單只認 `decision`），其餘照官方 `assets` 的階梯。理由是同一個 ollama
 * 端點換到有 GPU 的機器上就快一個數量級，那時它該直接可用，不該再改一次這顆 Cube。
 * 有沒有 GPU 由端點自己說：`GET /api/ps` 的 `size_vram`（0＝純 CPU）；
 * `.run/probe-systemone-source.ts <baseUrl> <model>` 會把「形狀＋速度＋GPU 佔比」一次印出來。
 *
 * `box` 本身還有一個坑：本機端點只實作 choice／noul／score，`type:"box"` 會被擋在
 * 「unsupported question type 'box'」。那不影響請求形狀（官方雲端收），所以照送，
 * 但把端點那句話翻成看得懂的說明（見 `decideProblemOf()`）。
 *
 * ## 為什麼要有 `loadSetting()`／`saveSetting()`（v1.2.0）
 *
 * `baseUrl` 是貼進來的字串，最常錯的不是打錯字，而是多帶了東西：結尾斜線、貼了
 * 完整路徑 `…/systemone`（這顆自己會再接一次 → `/systemone/systemone` → 404）、從
 * 標頭複製的 `Bearer sk-…`（變成 `Bearer Bearer` → 401）。這些 `format: uri`／
 * `password` 全部驗得過，是典型的「schema 說不出來的錯」。
 *
 * 收斂只有一份（`normalizeBaseUrl()`／`normalizeApiKey()`）：畫面顯示的值、資料庫
 * 裡的值、`create()` 送出去的值都經過它，所以「設定頁看到的端點＝實際呼叫的端點」。
 *
 * ## 為什麼要有 `options()`（v1.3.0，v1.5.0 改打 `/systemone/models`）
 *
 * `model` 這一格以前只能用打的。決策模型跟語言模型一樣會換：Jev 的 hosted 端點是
 * `jev-latest`，但把 `baseUrl` 指到自己跑的相容實作（Kev 等）時，有哪些模型是
 * **那個端點**決定的，平台不該認識這條路徑、也不該背一份會過期的清單。
 * 所以跟 `ai`／`embedding` 兩顆同一套：schema 宣告 `x-options-source: "models"`，
 * 設定頁的「抓取選項」按下去，由這顆 Cube 自己解析。
 *
 * v1.4.0 以前打的是 `<baseUrl>/models` —— 在**同時**接了語言模型的端點上（本機
 * `dui-ai:52626` 就是：`/v1/models` 是 FastFlowLM 的 49 顆，`d3:mini` 不在裡面）
 * 拿到的是**另一個後端**的型錄，看起來像「這顆決策模型沒有模型」。v1.5.0 改成
 * 先問決策模型自己的命名空間 `<baseUrl>/systemone/models`，404 才退回 `<baseUrl>/models`
 * （雲端就是這樣：官方只有 `GET /v1/models`，沒有 `/v1/systemone/models`）。
 * v1.7.0 補上第三種：退回 `/models` 之後再問一次 `/api/tags`，有 `capabilities` 就只留
 * `decision` 模型（ollama 的 `/models` 會把嵌入／翻譯模型一起列出來）。
 *
 * 順帶把「金鑰含非 ASCII 字元」的錯在這裡講清楚：`fetch` 會直接拋
 * `Header 'Authorization' has invalid value`，看起來跟模型清單毫無關係（v1.2.0
 * 以前這顆沒有這道防呆，`saveSetting()` 只擋空白與換行）。
 */
import type {
  CubeContext,
  CubeModule,
  CubeSaveResult,
  CubeSettingContext,
  CubeSettingValues,
  CubeStoredSettings,
} from "@aicubes/cube-sdk";

/** 一題決策（由平台依系統資料庫的題庫組出來）。 */
export interface DecideQuestion {
  id?: unknown;
  type?: unknown;
  [key: string]: unknown;
}

/** `decide()` 的請求。 */
export interface DecideRequest {
  state?: unknown;
  questions?: DecideQuestion[];
  /**
   * 要看圖的題目（`box` 或需要視覺的 `noul`／`choice`）附的影像。
   * 收 `data:image/…;base64,…`、純 base64、或官方 `Asset` 的 `{ format, data_base64 }`。
   */
  images?: unknown;
  model?: string;
  signal?: AbortSignal;
}

/** 一張圖的座標框：邊界都是「佔整張圖的比例」（0–1），不是像素。 */
export interface DecideBox {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

/** 四種題型各自的答案。 */
export type DecideAnswer =
  | { id: unknown; probability: number }
  | { id: unknown; choice: string; probabilities: Record<string, unknown>; confidence?: number }
  | { id: unknown; score: number }
  | { id: unknown; box: DecideBox; confidence?: number };

/** 端點回的答案（格式一律當成未知，逐項驗）。**題號在外面的物件 key 上**。 */
interface RawAnswer {
  type?: unknown;
  noul?: unknown;
  probability?: unknown;
  choice?: unknown;
  probabilities?: unknown;
  confidence?: unknown;
  score?: unknown;
  box?: unknown;
}

/** 送給端點的一題（`questions` 物件的值）。欄位名照官方 OpenAPI：`instructions`。 */
interface EndpointQuestion {
  type: string;
  instructions: string;
  criteria?: Record<string, string> | string[];
}

/** `choice` 的 `options`／`score` 的 `levels` 的一列（平台那一側的形狀）。 */
interface QuestionOption {
  name?: unknown;
  value?: unknown;
  description?: unknown;
}

/** 模型清單回應的殼：三種看過的形狀（見下面 `options`）。 */
interface ModelListBody {
  data?: unknown;
  models?: unknown;
}

/** 模型清單的一列：不同端點用不同欄位放 id。 */
interface ModelRow {
  id?: unknown;
  name?: unknown;
  model?: unknown;
}

/**
 * 「抓取選項」依序問的路徑。**決策模型自己的命名空間優先**：
 * 本機端點（`dui-ai:52626`）的 `/v1/systemone/models` 只列 `d3:mini`，而同一台的
 * `/v1/models` 是 FastFlowLM 的 49 顆語言模型 —— 決策模型不在裡面，看起來就像
 * 「這顆決策模型沒有模型」。雲端（`api.typesafe.ai`）反過來：只有 `GET /v1/models`；
 * ollama 也是只有 `/v1/models`（連 `/api/tags` 的能力標記才認得出 `d3:4b` 是決策模型）。
 */
const MODEL_LIST_PATHS = ["/systemone/models", "/models"];

/**
 * 模型清單的三種形狀 → 去重、排序後的名稱陣列。
 *
 * OpenAI `{data:[{id}]}`、Ollama／雲端 `{models:[{name}]}`、有些代理直接回字串陣列。
 * 空清單回空陣列（由呼叫端決定要不要換下一條路徑），不是 JSON 才丟錯。
 */
function parseModelList(text: string): string[] {
  let body: ModelListBody | unknown[] | null = null;
  try {
    body = JSON.parse(text) as ModelListBody | unknown[] | null;
  } catch {
    throw new Error("端點回應的不是 JSON，無法解析模型清單");
  }
  const list: unknown[] = Array.isArray(body)
    ? body
    : Array.isArray(body?.data)
      ? body.data
      : Array.isArray(body?.models)
        ? body.models
        : [];
  const ids = list
    .map((item: unknown) => {
      if (typeof item === "string") return item.trim();
      const row = item as ModelRow | null;
      return String(row?.id ?? row?.name ?? row?.model ?? "").trim();
    })
    .filter((id) => id.length > 0);
  return [...new Set(ids)].sort((a, b) => a.localeCompare(b)).slice(0, 500);
}

/* ──────────────────────── 設定的收斂（loadSetting／saveSetting 共用） ──────────────────────── */

/**
 * 端點的尾巴：這一顆自己會接上去的路徑。貼進來就收掉，不然會變成
 * `/systemone/systemone`（端點回 404，畫面上完全看不出來）。
 *
 * 收的有五種：`/systemone/models`（抓取選項打的那條）、`/systemone`（決策打的那條）、
 * `/decisions`（舊別名）、`/decide`（草案猜的）、`/models`（雲端的模型清單）。
 */
const ENDPOINT_TAIL = /\/(?:systemone(?:\/models)?|decisions?|decide|models)\/?$/i;

/**
 * 端點收斂：去空白 → 去結尾斜線 → 去掉誤貼的路徑尾巴（見 `ENDPOINT_TAIL`）。
 *
 * 貼進來的最多只會多一段，但 `…/systemone/models` 要拆兩次才乾淨，所以最多收三輪。
 *
 * 空字串**不補預設**（跟 ai／embedding 那兩顆不同）：這顆的 `defaultConfig` 指的
 * 是 Jev 自己的 hosted 端點，使用者可能故意清空來表示「還沒決定」，補一個預設值
 * 反而會在 `decide()` 時打到一個他沒選的地方。
 */
function normalizeBaseUrl(raw: unknown): string {
  let text = (typeof raw === "string" ? raw : "").trim();
  for (let round = 0; round < 3; round += 1) {
    const next = text.replace(/\/+$/, "").replace(ENDPOINT_TAIL, "").replace(/\/+$/, "");
    if (next === text) break;
    text = next;
  }
  return text;
}

/**
 * 金鑰收斂：去前後空白，去掉從 HTTP 標頭複製來的 `Authorization:`／`Bearer ` 前綴。
 *
 * 留著前綴的後果是 `Bearer Bearer sk-...`，端點只會回 401。這顆的 `apiKey` 是
 * **選填**（Jev 的相容實作常常不驗），所以空字串是合法的常態。
 */
function normalizeApiKey(raw: unknown): string {
  return (typeof raw === "string" ? raw : "")
    .trim()
    .replace(/^authorization\s*:\s*/i, "")
    .replace(/^bearer\s+/i, "")
    .trim();
}

/**
 * 存檔時對端點的判斷：回一句「哪裡不對」或 `null`。
 *
 * 「是不是網址、是不是 http(s)」由平台的 schema（`format: uri`）負責 —— 這裡只管
 * 那之後的事：**平台驗得過的值，接上 `/systemone` 仍然可能是錯的**。
 */
function baseUrlProblemOf(raw: string): string | null {
  if (!raw) return null; // 必填由平台的 schema 負責
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return "端點不是合法網址";
  }
  if (url.search || url.hash) {
    return "端點不要帶 ? 查詢字串或 # 片段：這顆 Cube 會在後面接上 /systemone，查詢字串會把路徑吃掉";
  }
  return null;
}

/**
 * 金鑰能不能塞進 HTTP 標頭：回一句「哪裡不對」或 `null`。
 *
 * `fetch`（Bun、Node、瀏覽器）只收 Latin-1 的標頭值。金鑰裡只要有一個注音符號
 * 「ㄉ」、一個全形字、一個 emoji 或一個控制字元，請求**在送出去之前**就被丟掉，
 * 拋的是 `Header 'Authorization' has invalid value` —— 一句沒頭沒尾的英文。
 * 使用者看到的是「抓取選項按下去就壞了」，完全猜不到問題在「金鑰打錯一個字」。
 *
 * 所以在每一個會組 `Bearer` 的地方（`create()`／`options()`）與存檔時
 * （`saveSetting()`）都先問一次這支。**不自動刪字元**：金鑰被默默改掉會變成另一種
 * 更難查的錯（打不通、但畫面上看起來很正常）。
 */
function apiKeyProblemOf(raw: string): string | null {
  if (!raw) return null;
  if (/\s/.test(raw)) {
    return "API Key 中間有空白或換行：可能是複製到兩行，或貼到了別的內容";
  }
  const chars = [...raw];
  for (let index = 0; index < chars.length; index += 1) {
    const code = chars[index].codePointAt(0) ?? 0;
    if (code > 0x7e || code < 0x20 || code === 0x7f) {
      const label = code > 0x20 && code !== 0x7f ? `「${chars[index]}」` : "控制字元";
      const hex = code.toString(16).toUpperCase().padStart(4, "0");
      return `API Key 第 ${index + 1} 個字是${label}（U+${hex}），不能放進 HTTP 標頭：多半是輸入法沒切回英文，或貼到了別的內容`;
    }
  }
  return null;
}

/**
 * 連不到端點時的一句話。
 *
 * `fetch` 對「連不上」丟的是 `ECONNREFUSED: Unable to connect. Is the computer able
 * to access the url?` —— 英文、而且把「這個埠沒有服務在聽」說得像使用者的錯。
 * 設定頁按「抓取選項」遇到沒開的端點（例如換機器後位址還沒搬）是很正常的事，
 * 訊息要能直接告訴人下一步：埠沒開、主機名打錯，還是單純太慢。
 */
function networkProblemOf(baseUrl: string, error: unknown): string {
  const reason = error instanceof Error ? error.message : String(error);
  const name = error instanceof Error ? error.name : "";
  if (name === "TimeoutError" || /timed?\s?out|timeout/i.test(reason)) {
    return `連不到端點（${baseUrl}）：10 秒內沒有回應，端點可能沒開，或這台機器連不到它`;
  }
  if (/ECONNREFUSED|connection refused/i.test(reason)) {
    return `連不到端點（${baseUrl}）：連線被拒絕，那個位址上沒有服務在聽這個埠`;
  }
  if (/ENOTFOUND|getaddrinfo|EAI_AGAIN/i.test(reason)) {
    return `連不到端點（${baseUrl}）：找不到這台主機，位址可能打錯`;
  }
  return `連不到端點（${baseUrl}）：${reason}`;
}

/* ──────────────────────── 兩邊形狀的轉換（平台陣列 ⇄ 端點物件） ──────────────────────── */

/** 字串欄位：非字串或空白一律當成「沒有」。 */
function textOf(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** `options`／`levels` 的一列陣列（形狀不對就當成空的，讓下面的訊息來說）。 */
function optionsOf(raw: unknown): QuestionOption[] {
  return Array.isArray(raw) ? (raw as QuestionOption[]) : [];
}

/** 一個影像資產：佔位符給官方的 `assets`，bytes 給自架端點的 `images`。 */
interface ImageAsset {
  placeholder: string;
  format: string;
  dataBase64: string;
}

/**
 * 請求帶的影像 → 正規化的資產清單。
 *
 * 收三種寫法：`data:image/png;base64,…`、純 base64、官方 `Asset` 的
 * `{ type:"image", format, data_base64 }`。認不出的一律丟錯 —— 圖壞掉時端點只會說
 * 「找不到圖」，看不出是第幾張、也看不出是格式還是內容的問題。
 */
function imagesOf(raw: unknown): ImageAsset[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new Error("images 要是陣列：一張圖一個元素");
  return raw.map((item, index) => {
    const label = `第 ${index + 1} 張圖`;
    const placeholder = `{{image_${index + 1}}}`;
    if (typeof item === "string") {
      const text = item.trim();
      const match = /^data:([a-z0-9.+/-]+);base64,(.*)$/i.exec(text);
      const dataBase64 = (match ? match[2] : text).replace(/\s+/g, "");
      if (!dataBase64) throw new Error(`${label}是空的`);
      return { placeholder, format: imageFormatOf(match ? match[1] : ""), dataBase64 };
    }
    const row = (item && typeof item === "object" ? item : {}) as { format?: unknown; data_base64?: unknown };
    const dataBase64 = textOf(row.data_base64).replace(/\s+/g, "");
    if (!dataBase64) throw new Error(`${label}沒有 data_base64（物件寫法要帶 { format, data_base64 }）`);
    return { placeholder, format: imageFormatOf(textOf(row.format)), dataBase64 };
  });
}

/**
 * 影像格式：官方只認 `png`／`jpg`／`jpeg`，其他一律當 `png`。
 *
 * 官方明講「實際格式由 bytes 判斷」，這個值只是給端點一個提示，
 * 沒必要為了猜 `webp` 這種它不收的格式而擋下請求。
 */
function imageFormatOf(raw: string): string {
  const format = raw.toLowerCase().replace(/^image\//, "");
  return format === "jpg" || format === "jpeg" ? format : "png";
}

/**
 * 官方形狀的 `state`：把佔位符接在後面（官方只換「字串裡出現的佔位符」，
 * 圖沒被引用就等於沒送）。`state` 不是字串就先序列化成字串。
 */
function stateWithPlaceholders(state: unknown, placeholders: string[]): string {
  const body = typeof state === "string" ? state : state === null || state === undefined ? "" : JSON.stringify(state);
  return [body, ...placeholders].filter((part) => part.length > 0).join("\n");
}

/* ─────────────────── 影像送法：三種端點、三種形狀（v1.7.0） ─────────────────── */

/**
 * 有影像時，一次請求的「送法」。
 *
 * - `assets`：官方形狀（`assets` ＋ 佔位符 ＋ `TypeSafe-Danger-Zone-Images: true`）。
 * - `images-datauri`：FastFlowLM 形狀（`images: ["data:image/…;base64,…"]`）。
 * - `images-raw`：ollama 形狀（`images: ["<純 base64>"]`；`data:` 前綴會 400）。
 *
 * 三種都是**實測**的結果，不是猜的（見檔頭「影像」一節）。
 */
type ImageMode = "assets" | "images-datauri" | "images-raw";

/**
 * 失敗之後要不要換一種送法？只認端點自己講出來的那幾句。
 *
 * - `'assets' not understood` → 換 `images`（FastFlowLM）。
 * - `illegal base64 data`（或任何提到 base64 的 400／422）→ 換純 base64（ollama）。
 * - `must be given as a data: URL` → 換 data URL（有端點只吃後者）。
 *
 * 其餘（題目不合、圖壞掉、金鑰被拒）回 `null`：原樣丟出去，不要拿第二種送法把真正的錯蓋掉。
 */
function nextImageMode(mode: ImageMode, status: number, text: string): ImageMode | null {
  if (status !== 400 && status !== 422) return null;
  if (mode === "assets") return assetsNotUnderstood(text) ? "images-datauri" : null;
  if (mode === "images-datauri") {
    if (assetsNotUnderstood(text)) return "assets";
    // ollama：`{"error":"illegal base64 data at input byte 4"}`（不吃 `data:` 前綴）。
    if (/base64/i.test(text)) return "images-raw";
    return null;
  }
  // 反過來：只收 data URL 的端點被純 base64 餵到時，說法會是 strict mode／data: URL。
  if (/strict mode|data:\s*url|data url/i.test(text)) return "images-datauri";
  return null;
}

/**
 * 這個端點把哪些模型標成「決策模型」？只有 ollama 形狀的 `/api/tags` 說得出來。
 *
 * `GET <origin>/api/tags` 的每個模型若帶 `capabilities` 陣列，就回傳裡面有 `decision`
 * 的模型名稱；完全沒有 `capabilities` 的（FastFlowLM）或沒有這條路徑的（官方雲端）
 * 回 `null` —— `null` 是「這個端點不提供能力資訊」，不是「沒有決策模型」。
 *
 * 為什麼需要這一問：ollama 收到官方的 `assets` 會**默默吃下、完全不用**，回 200 卻沒看圖
 * （答案與沒給圖一樣）；只靠錯誤碼分不出它跟官方雲端。`/api/tags` 是唯一可靠的身分線索。
 *
 * 這一問失敗（連不上、不是 JSON、逾時）一律當 `null`：它只是加分項，不該讓決策跟著失敗。
 */
async function decisionCapableModels(
  http: typeof fetch,
  baseUrl: string,
  headers: Record<string, string>,
): Promise<string[] | null> {
  let origin = "";
  try {
    origin = new URL(baseUrl).origin;
  } catch {
    return null;
  }
  try {
    const res = await http(`${origin}/api/tags`, { headers, signal: AbortSignal.timeout(5000) });
    if (!res.ok) return null;
    const body = (await res.json()) as { models?: unknown };
    const rows = Array.isArray(body?.models) ? body.models : [];
    let sawCapabilities = false;
    const decision: string[] = [];
    for (const row of rows) {
      const capabilities = (row as { capabilities?: unknown } | null)?.capabilities;
      if (!Array.isArray(capabilities)) continue;
      sawCapabilities = true;
      if (!capabilities.includes("decision")) continue;
      const name =
        textOf((row as { name?: unknown }).name) || textOf((row as { model?: unknown }).model);
      if (name && !decision.includes(name)) decision.push(name);
    }
    return sawCapabilities ? decision : null;
  } catch {
    return null;
  }
}

/**
 * 平台的一題 → 端點要的一題。
 *
 * 平台這一側用「人看得懂」的欄位名（`statement`／`question`／`options`／`levels`），
 * 端點那一側照官方 OpenAPI 叫 `instructions` 與 `criteria`（選項是 `{key: 說明}`、
 * 刻度是 1–10 個說明字串，位置就是分數）。已經長成端點形狀的（`instructions` +
 * `criteria`）直接放行，所以換一個相容實作不用改平台。
 */
function requestOf(question: DecideQuestion): EndpointQuestion {
  const id = String(question.id ?? "");
  const type = textOf(question.type);
  const text =
    textOf(question.instructions) || textOf(question.text) || textOf(question.statement) || textOf(question.question);
  if (type === "noul") {
    if (!text) throw new Error(`noul 題 ${id || "（沒有題號）"} 沒有 statement：是非題要有一句陳述`);
    return { type, instructions: text };
  }
  if (type === "choice") {
    const criteria: Record<string, string> = {};
    const raw = question.criteria;
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
      for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
        const name = textOf(key);
        if (name) criteria[name] = textOf(value);
      }
    } else {
      for (const option of optionsOf(question.options)) {
        const name = textOf(option.name);
        if (name) criteria[name] = textOf(option.description);
      }
    }
    if (Object.keys(criteria).length === 0) {
      throw new Error(`choice 題 ${id || "（沒有題號）"} 沒有 options（或 criteria）：端點要靠選項說明才挑得出來`);
    }
    return { type, instructions: text, criteria };
  }
  if (type === "score") {
    const raw = question.criteria;
    const criteria: string[] = Array.isArray(raw)
      ? raw.map(textOf).filter((item) => item.length > 0)
      : optionsOf(question.levels)
          .slice()
          .sort((left, right) => Number(left.value ?? 0) - Number(right.value ?? 0))
          .map((level) => textOf(level.description))
          .filter((item) => item.length > 0);
    if (criteria.length < 2) {
      throw new Error(`score 題 ${id || "（沒有題號）"} 的 levels 少於 2 級：端點要 2–10 級才排得出分數`);
    }
    return { type, instructions: text, criteria };
  }
  if (type === "box") {
    // 框選題沒有 criteria：只有「要找什麼」這一句，圖在請求的 `images` 上。
    if (!text) throw new Error(`box 題 ${id || "（沒有題號）"} 沒有 instructions：框選題要說出要找什麼`);
    return { type, instructions: text };
  }
  throw new Error(`題型「${type || "（空白）"}」不認得：只有 noul／choice／score／box 四種`);
}

/** 端點的一題答案 → 平台要的答案（形狀不對就丟錯，不猜一個看起來合理的值）。 */
function answerOf(question: DecideQuestion, raw: RawAnswer): DecideAnswer {
  const id = question.id;
  const label = String(id ?? "");
  if (question.type === "noul") {
    // 端點回 `noul`；草案猜的形狀叫 `probability`，兩個都認。
    const probability = Number(raw.noul ?? raw.probability);
    if (!Number.isFinite(probability)) throw new Error(`noul 題 ${label} 沒有回機率`);
    return { id, probability: Math.min(1, Math.max(0, probability)) };
  }
  if (question.type === "choice") {
    const choice = textOf(raw.choice);
    const probabilities =
      raw.probabilities && typeof raw.probabilities === "object" && !Array.isArray(raw.probabilities)
        ? (raw.probabilities as Record<string, unknown>)
        : {};
    if (!choice) throw new Error(`choice 題 ${label} 沒有回 choice`);
    return {
      id,
      choice,
      probabilities,
      confidence: optionalNumber(raw.confidence),
    };
  }
  if (question.type === "box") {
    const box = boxOf(raw.box, label);
    return { id, box, confidence: optionalNumber(raw.confidence) };
  }
  const score = Number(raw.score);
  if (!Number.isFinite(score)) throw new Error(`score 題 ${label} 沒有回 score`);
  return { id, score };
}

/**
 * 選填的數值：沒給或給 `null` 就是「沒有」。
 *
 * 不能直接 `Number(x)`：`Number(null)` 是 0、`Number("")` 也是 0，
 * 官方框選題的 `confidence` 就明講「沒信心值時回 null」—— 直接轉會變成 0（最沒信心），
 * 看起來像模型答得很心虛。
 */
function optionalNumber(raw: unknown): number | undefined {
  if (raw === null || raw === undefined || raw === "") return undefined;
  const value = Number(raw);
  return Number.isFinite(value) ? value : undefined;
}

/**
 * 端點回來的框 → 平台的框。
 *
 * 官方的座標是「佔整張圖的比例」（0–1，官方明講是邊界位置的期望值），四個都要有；
 * 缺一個就丟錯 —— 補 0 會變成「整張圖」，看起來像答對了。
 */
function boxOf(raw: unknown, label: string): DecideBox {
  const row = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const box = {
    top: Number(row.top),
    bottom: Number(row.bottom),
    left: Number(row.left),
    right: Number(row.right),
  };
  const missing = Object.entries(box)
    .filter(([, value]) => !Number.isFinite(value))
    .map(([key]) => key);
  if (missing.length > 0) throw new Error(`box 題 ${label} 的座標缺了 ${missing.join("／")}`);
  return {
    top: clamp01(box.top),
    bottom: clamp01(box.bottom),
    left: clamp01(box.left),
    right: clamp01(box.right),
  };
}

/** 座標比例夾到 0–1（端點偶爾會回 1.0000001）。 */
function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

/**
 * 端點不認官方 `assets` 欄位時說的那一句話（本機實測：
 * `{"detail":"'assets' not understood; a request may carry state, questions, images, videos, model"}`）。
 *
 * 只認這一句：`assets` 拼錯、或端點換了措辭，都不該讓下面的 `images` 重打蓋掉真正的錯誤。
 */
function assetsNotUnderstood(text: string): boolean {
  return /['"]?assets['"]?\s+not understood/i.test(text);
}

/**
 * 端點拒絕請求時的一句話。
 *
 * 端點（FastAPI 形狀）會回三種東西：`{detail: "questions is required: …"}`（整體不合法）、
 * `{detail: {invalid_questions: {q1: "choice criteria must map …"}}}`（單題不合法）、
 * 或一個純文字 404。三種都要翻成「哪裡不對」，不要只丟 HTTP 狀態碼。
 */
function decideProblemOf(status: number, text: string, askedBox = false): string {
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    // 不是 JSON：下面的原文照貼。
  }
  // `box` 是原型題型：自架端點（含本機 jevsys／ollama）只做 choice／noul／score，
  // 端點的說法有兩種：`unsupported question type 'box'`（FastFlowLM）與
  // `"type" must be one of: choice, score, noul`（ollama）—— 兩種都要翻成「這台沒實作」。
  const boxHint =
    askedBox && /unsupported question type ['"]?box|must be one of:.*\bchoice\b/i.test(text)
      ? "（這個端點沒有實作 box：官方標為原型題型，自架端點多半只做 choice／noul／score）"
      : "";
  const detail = (parsed as { detail?: unknown } | null)?.detail;
  if (typeof detail === "string") return `端點拒絕這批題目：${detail}${boxHint}`;
  const invalid = (detail as { invalid_questions?: unknown } | null)?.invalid_questions;
  if (invalid && typeof invalid === "object") {
    const lines = Object.entries(invalid as Record<string, unknown>).map(
      ([id, message]) => `${id}：${String(message)}`,
    );
    return `端點不接受這批題目：${lines.join("；")}${boxHint}`;
  }
  const hint =
    status === 404
      ? "（這個端點沒有 /systemone：端點請填到 /v1 為止，例如 http://dui-ai:52626/v1）"
      : "";
  // 端點回的是 JSON 就拿掉原文（`{"error":"Not Found"}` 對人沒有幫助）；純文字才貼。
  const raw = parsed === null ? ` ${text.slice(0, 200).trim()}` : "";
  return `決策請求失敗：HTTP ${status}${hint}${raw}`.trim();
}

export default {
  async create(ctx: CubeContext) {
    const baseUrl = normalizeBaseUrl(ctx.config.baseUrl);
    const defaultModel = String(ctx.config.model || "jev-1");
    // `ctx.fetch` 只有 worker 內的呼叫端會給；沒給就退回全局 fetch（不改變原本行為）。
    const doFetch = ctx.fetch ?? fetch;

    return {
      async decide(req: DecideRequest): Promise<DecideAnswer[]> {
        if (!baseUrl) throw new Error("決策模型的端點還沒設定（baseUrl）");
        const questions = Array.isArray(req?.questions) ? req.questions : [];
        if (questions.length === 0) return [];
        // 題號是答案對回去的唯一線索：重複的話後一題會蓋掉前一題。
        const ids = questions.map((question) => String(question.id ?? ""));
        if (new Set(ids).size !== ids.length) throw new Error("題號重複：同一批題目裡每一題的 id 都要不一樣");
        const headers: Record<string, string> = { "content-type": "application/json" };
        // 選填的金鑰：名字由這顆 Cube 的 `config.schema.json` 宣告。
        const apiKey = normalizeApiKey(ctx.secrets.apiKey);
        // 非 ASCII 的金鑰會讓 `fetch` 拋一句沒頭沒尾的英文（見 `apiKeyProblemOf()`）。
        if (apiKey) {
          const apiKeyProblem = apiKeyProblemOf(apiKey);
          if (apiKeyProblem) throw new Error(apiKeyProblem);
        }
        if (apiKey) headers.authorization = `Bearer ${apiKey}`;
        // 端點要的是「題號 → 題目」的物件（不是陣列），轉換只發生在這裡。
        // `state`／`model` 在官方 OpenAPI 是必填，`state` 沒給就送空字串（題目自己
        // 也可能帶著判準，不是每顆決策都需要 state）。
        const images = imagesOf(req?.images);
        const questionsBody = Object.fromEntries(ids.map((id, index) => [id, requestOf(questions[index])]));
        // 有圖才需要先問「這個端點是哪一種」：ollama 會默默吃下 `assets` 卻不用，
        // 回 200 的答案跟沒給圖一樣，只有 `/api/tags` 的能力標記分得出來。
        const firstMode: ImageMode | null =
          images.length === 0
            ? null
            : (await decisionCapableModels(doFetch, baseUrl, headers))?.length
              ? "images-raw"
              : "assets";
        /** 每一輪都重建 payload：換送法時不能留著上一輪的 `assets`／佔位符。 */
        const requestBodyOf = (mode: ImageMode | null): Record<string, unknown> => {
          const payload: Record<string, unknown> = {
            model: req.model || defaultModel,
            state: req.state ?? "",
            questions: questionsBody,
          };
          if (!mode) return payload;
          if (mode === "assets") {
            // 官方形狀：佔位符 → 資產，佔位符接在 state 後面（沒被引用就等於沒送）。
            payload.assets = Object.fromEntries(
              images.map((image) => [
                image.placeholder,
                { type: "image", format: image.format, data_base64: image.dataBase64 },
              ]),
            );
            payload.state = stateWithPlaceholders(req.state, images.map((image) => image.placeholder));
            return payload;
          }
          payload.images = images.map((image) =>
            mode === "images-raw" ? image.dataBase64 : `data:image/${image.format};base64,${image.dataBase64}`,
          );
          return payload;
        };
        let mode: ImageMode | null = firstMode;
        const tried = new Set<ImageMode>();
        let res: Response;
        let bodyText = "";
        for (;;) {
          if (mode) tried.add(mode);
          if (mode === "assets") headers["typesafe-danger-zone-images"] = "true";
          else delete headers["typesafe-danger-zone-images"];
          try {
            res = await doFetch(`${baseUrl}/systemone`, {
              method: "POST",
              headers,
              body: JSON.stringify(requestBodyOf(mode)),
              signal: req?.signal,
            });
          } catch (error) {
            throw new Error(networkProblemOf(baseUrl, error));
          }
          bodyText = await res.text().catch(() => "");
          if (res.ok) break;
          // 換送法只在端點「自己說出是哪個欄位不對」時發生（見 `nextImageMode()`）。
          const next: ImageMode | null = mode ? nextImageMode(mode, res.status, bodyText) : null;
          if (!next || tried.has(next)) break;
          mode = next;
        }
        if (!res.ok) {
          throw new Error(decideProblemOf(res.status, bodyText, questions.some((q) => textOf(q.type) === "box")));
        }
        let json: { answers?: unknown };
        try {
          json = JSON.parse(bodyText) as { answers?: unknown };
        } catch {
          throw new Error("端點回應的不是 JSON：決策答案無從解析");
        }
        const answers = json?.answers;
        if (!answers || typeof answers !== "object" || Array.isArray(answers)) {
          throw new Error("端點沒有回 answers：決策模型要回「題號 → 答案」的物件");
        }
        // 逐題驗：少一題就說少哪一題，不要回一個看起來短了一截的陣列。
        return questions.map((question) => {
          const id = String(question.id ?? "");
          const raw = (answers as Record<string, RawAnswer>)[id];
          if (!raw || typeof raw !== "object") throw new Error(`端點沒有回第 ${id} 題的答案`);
          return answerOf(question, raw);
        });
      },
    };
  },

  /**
   * 資料庫那兩包 → 這顆 cube 看的形狀（`CubeModule.loadSetting`）。
   *
   * 只做「合併＋收斂」：端點去結尾斜線與誤貼的 `/decisions`、金鑰去 `Bearer ` 前綴。
   * 設定頁的「目前設定」、`create()` 與每一條決策請求都吃這一份。
   */
  loadSetting(stored: CubeStoredSettings, _ctx: CubeSettingContext): CubeSettingValues {
    const flat: Record<string, unknown> = { ...stored.data, ...stored.secrets };
    return {
      ...flat,
      baseUrl: normalizeBaseUrl(flat.baseUrl),
      apiKey: normalizeApiKey(flat.apiKey),
    };
  },

  /**
   * 「表單上剛填的值」→ 要落庫的兩包（`CubeModule.saveSetting`）。
   *
   * 平台那層已經擋掉型別、必填、`format: uri`；這裡只做**schema 說不出來**的兩件事：
   *
   * 1. **端點**帶了 `?query`／`#hash`（URI 合法，但接上 `/decisions` 之後查詢字串會把
   *    路徑吃掉）。貼了完整路徑 `…/decisions` **不擋**，`normalizeBaseUrl()` 收得掉。
   * 2. **金鑰**中間有空白／換行（複製到兩行）、或整格貼成網址（貼錯欄位）。
   *    金鑰是選填，空字串是合法的常態，所以空的就不放進 `secrets`。
   *
   * 回傳的 `data` 是**完整狀態**（不是差異），`apiKey` 只放 `secrets`。
   */
  saveSetting(values: CubeSettingValues, ctx: CubeSettingContext): CubeSaveResult {
    const errors: { key?: string; message: string }[] = [];

    const rawBaseUrl = typeof values.baseUrl === "string" ? values.baseUrl.trim() : "";
    const baseUrlProblem = baseUrlProblemOf(rawBaseUrl);
    if (baseUrlProblem) errors.push({ key: "baseUrl", message: baseUrlProblem });

    const apiKey = normalizeApiKey(values.apiKey);
    const apiKeyProblem = apiKeyProblemOf(apiKey);
    if (apiKeyProblem) {
      errors.push({ key: "apiKey", message: apiKeyProblem });
    } else if (/^https?:\/\//i.test(apiKey)) {
      errors.push({ key: "apiKey", message: "這一格是 API Key；網址請填在上面的「端點」" });
    }

    // 一次列完所有問題（不是遇到第一個就回）：管理員改一輪就好。
    if (errors.length > 0) return { ok: false, errors };

    if (ENDPOINT_TAIL.test(rawBaseUrl.replace(/\/+$/, ""))) {
      ctx.log(`端點帶著路徑尾巴一起貼進來，已收斂成 ${normalizeBaseUrl(rawBaseUrl)}`);
    }

    const data: Record<string, unknown> = { ...values, baseUrl: normalizeBaseUrl(rawBaseUrl) };
    delete data.apiKey;
    const secrets: Record<string, string> = {};
    if (apiKey) secrets.apiKey = apiKey;
    return { ok: true, data, secrets };
  },

  /**
   * 設定頁的「抓取選項」（`config.schema.json` 的 `x-options-source: "models"`）。
   *
   * 為什麼由 Cube 提供而不是平台：`GET /models` 是 OpenAI 的慣例，不是每個端點都有
   * （Ollama 是 `/api/tags`，有些代理直接回陣列）。平台不該認識這些形狀；換一顆
   * Cube 就換一份實作，平台一行都不用改。
   *
   * v1.5.0：先問 `<baseUrl>/systemone/models`（決策模型自己的命名空間），404 才退回
   * `<baseUrl>/models`（雲端只有這條）。理由見 `MODEL_LIST_PATHS`。
   *
   * 用的是**表單上的值**（`ctx.config`／`ctx.secrets`）：第一次設定時資料庫裡還
   * 沒有東西，只有表單上有。
   */
  async options(ctx: CubeContext, source: string) {
    if (source !== "models") throw new Error(`這個 Cube 沒有「${source}」這種選項來源`);
    const baseUrl = normalizeBaseUrl(ctx.config?.baseUrl);
    if (!baseUrl) throw new Error("先填端點：模型清單是那個端點在列的，不知道端點就沒有東西可問");
    const apiKey = normalizeApiKey(ctx.secrets?.apiKey);
    // 先講清楚，不要讓 `fetch` 拋一句 `Header 'Authorization' has invalid value`。
    const optionsKeyProblem = apiKeyProblemOf(apiKey);
    if (optionsKeyProblem) throw new Error(optionsKeyProblem);
    const headers: Record<string, string> = { accept: "application/json" };
    if (apiKey) headers.authorization = `Bearer ${apiKey}`;
    const http = typeof ctx.fetch === "function" ? ctx.fetch : fetch;
    // 決策模型自己的命名空間優先（本機端點有 `/v1/systemone/models`），雲端只有
    // `GET /v1/models`，才退回通用那條。404 才算「這個端點沒有這條路」，其他錯誤
    // （401／500／連不上）直接講，不要拿第二條路徑把真正的問題蓋掉。
    const tries: string[] = [];
    for (const path of MODEL_LIST_PATHS) {
      const url = `${baseUrl}${path}`;
      let res: Response;
      try {
        res = await http(url, { headers, signal: AbortSignal.timeout(10000) });
      } catch (error) {
        throw new Error(networkProblemOf(baseUrl, error));
      }
      const text = await res.text().catch(() => "");
      if (!res.ok) {
        if (res.status === 404) {
          tries.push(`${path}（404）`);
          continue;
        }
        const hint = res.status === 401 || res.status === 403 ? "（金鑰被拒絕）" : "";
        throw new Error(`讀取模型清單失敗：HTTP ${res.status}${hint} ${text.slice(0, 200).trim()}`.trim());
      }
      const models = parseModelList(text);
      if (models.length > 0) {
        // 退回通用 `/models` 時拿到的是「這台的所有模型」：ollama 會把嵌入／翻譯模型
        // 一起列出來（只有 `capabilities` 分得出誰是 `decision`）。有能力資訊就只留
        // 決策模型；沒有（FastFlowLM／雲端）就照原樣，不亂刪。
        const decision = path === "/models" ? await decisionCapableModels(http, baseUrl, headers) : null;
        if (decision === null) return models.map((id) => ({ value: id, label: id }));
        const filtered = models.filter((id) => decision.includes(id));
        if (filtered.length > 0) return filtered.map((id) => ({ value: id, label: id }));
        // 有 capabilities 但一顆 decision 都沒有（v1.8.0）：**不要退回全部**。
        // 那些是嵌入／翻譯／語言模型，填進 `model` 送 `/systemone` 只會回 400；
        // 列出來等於把「這台沒有決策模型」畫成一份看起來能選的清單（2026-12-02 本機
        // 卸載 `d3` 之後就是這個狀況）。
        throw new Error(
          `這個端點是 ollama 形狀，但沒有任何模型標成 decision（現有：${models.slice(0, 8).join("、")}）：` +
            "決策模型不一定列模型，這一格直接填名稱，例如 d3:mini",
        );
      }
      tries.push(`${path}（空清單）`);
    }
    throw new Error(
      `端點沒有回報任何模型（試過 ${tries.join("、")}）：決策模型不一定列模型，這一格直接填名稱，例如 d3:mini`,
    );
  },
} satisfies CubeModule;
