/**
 * 模型測試的紀錄與查詢（`model_tests` 表）。
 *
 * ## 為什麼是一張表而不是五張
 *
 * 使用者問的是同一個問題：「這顆模型好不好、適合做什麼」。對話（`chat`）、
 * agent、嵌入（`embedding`）、決策（`decision`）、翻譯（`translation`）的差別是
 * **測什麼**，不是資料形狀。分表之後「有哪些模型測過」「這顆模型的完整畫像」
 * 都要 JOIN 五次，而跨類型比較（同樣是通過率）就沒有共同語言。所以一列＝
 * 一次跑完的測試，`kind` 說這次測的是哪一種能力、`model_type` 說這顆模型本身
 * 屬於哪一類（同一顆 chat 模型可以有 chat／agent／translation 三種紀錄）。
 *
 * ## 判定只有這一份
 *
 * 畫面的綠／橘／紅、其他頁面的「適不適合」查詢都讀這裡算好的 `verdict` 與
 * `fit_*`，不要各自在畫面重算門檻 —— 兩份門檻一定會漂移，而使用者看到的
 * 是「同一顆模型在兩頁結論不一樣」。
 *
 * ## 金鑰
 *
 * `base_url`＋`model` 是這顆模型的身分，比對時用正規化過的值（去尾斜線、
 * 主機小寫）。金鑰加密後存 `api_key_enc`（`encryptSecret()`），**永不回顯**；
 * 留著只是為了「同一顆模型再測一次」不必重打。
 *
 * @module
 */

import { encryptSecret, decryptSecret } from "@aicubes/kernel";
import type { PlatformStore } from "@aicubes/kernel";
import { newId, normalizeReasoningLevel } from "@aicubes/shared";
import type { ReasoningLevel } from "@aicubes/shared";
import {
  AI_QUALITY_BASE_GOOD_SCORE,
  AI_QUALITY_BASE_POOR_SCORE,
  AI_QUALITY_GOOD_SCORE,
  AI_QUALITY_POOR_SCORE,
  AI_QUALITY_BASE_QUESTIONS,
} from "./ai-quality";
import { AI_AGENT_BASE_QUESTIONS, agentScoreVerdict } from "./ai-agent-quality";
import { AI_CODE_GOOD_SCORE, AI_CODE_POOR_SCORE, AI_CODE_QUESTIONS } from "./ai-code-quality";
import { translationVerdict } from "./ai-translation-quality";
import {
  capabilityStateOfVerdict,
  normalizeCapabilities,
} from "./model-capabilities";
import type { CapabilityState } from "./model-capabilities";

/** 測的是哪一種能力。新增評測＝多一個 kind，不是多一張表。 */
export const MODEL_TEST_KINDS = [
  "chat",
  "agent",
  "embedding",
  "decision",
  "translation",
  "code",
] as const;

export type ModelTestKind = (typeof MODEL_TEST_KINDS)[number];

/** 這顆模型**本身**屬於哪一類（與「這次測什麼」分開）。 */
export const MODEL_TYPES = ["chat", "embedding", "decision", "translation"] as const;

export type ModelType = (typeof MODEL_TYPES)[number];

export type ModelTestVerdict = "good" | "fair" | "poor" | "unknown";

/**
 * 這顆模型看不看得懂圖片。**只有會／不會兩種**。
 *
 * 端點不收圖（llama-server 沒掛 mmproj、Ollama 沒開多模態）也算「不會」：使用者的
 * 問題是「現在能不能把圖丟給它」，答案就是不能。把「端點不收圖」記成第三種
 * 狀態，程式遲早會當成「它看得懂」而把圖送過去 —— 那比記成 0 更糟。為什麼收不了
 * 圖留在 `details_json.vision.state`（`unsupported`）與 AI 插槽的測試對話框裡。
 * `null`（空字串）＝這一輪沒量到（沒跑看圖題）。
 */
export const MODEL_VISION_STATES = ["ok", "wrong"] as const;

export type ModelVisionState = (typeof MODEL_VISION_STATES)[number];

/** 畫面的說法。 */
export const MODEL_VISION_LABELS: Record<ModelVisionState, string> = {
  ok: "看得懂圖片",
  wrong: "看不懂圖片（含端點不收圖）",
};

/**
 * 把任意輸入收成兩種狀態之一；不認得的一律 `null`（＝沒量到）。
 *
 * `unsupported` 是舊資料（v2.01.2 以前把「端點不收圖」記成第三種狀態），
 * 讀到時收成 `wrong`：照實記錄成「不會」，不替它找理由。
 */
export function modelVisionStateOf(value: unknown): ModelVisionState | null {
  const text = String(value ?? "");
  if (text === "unsupported") return "wrong";
  return (MODEL_VISION_STATES as readonly string[]).includes(text)
    ? (text as ModelVisionState)
    : null;
}

/** 畫面用的名稱（中文主名＋英文副名，平台 §2.1）。 */
export const MODEL_TEST_KIND_LABELS: Record<ModelTestKind, string> = {
  chat: "對話模型",
  agent: "Agent 能力",
  embedding: "嵌入模型",
  decision: "決策模型",
  translation: "翻譯模型",
  code: "程式模型",
};

/** 每一種 kind 一句話說明「測什麼」，說明放在服務層才不會兩頁各寫一份。 */
export const MODEL_TEST_KIND_HINTS: Record<ModelTestKind, string> = {
  chat: "全面性：推理能力、首字延遲、生成速度、11 題品質（算術、程式、繪圖、看圖）",
  agent: "當 agent 的能力：工具參數、多步串接、讀工具結果、JSON 計畫、錯誤恢復、嚴格格式",
  embedding: "向量維度一致、語意相近的字距離近（中文語意排序）、速度",
  decision: "是非／選項／評分三種題型通不通，以及每題中位數耗時",
  translation: "中英日互翻的關鍵詞、數字與代號保留、只輸出譯文",
  code: "寫程式：5 題產生的程式碼真的執行、逐案例比對（字串反轉、括號配對、修 bug、三支函式的除錯、時間解析）",
};

/**
 * 判定的一句話（給畫面直接印）。
 *
 * 三級是「**不適用 → 普通 → 適合**」，第四級是畫在畫像上的「冠軍」（v2.01.13）：
 * 冠軍不是存進 DB 的判定，而是**每次看資料時算出來的**（同一個端點、同一種測試裡
 * 速度最快的那一顆，見 {@link championKeysOf}）——所以有更快的新模型出現時，舊的
 * 冠軍自動回到它本來的那一級，資料庫不必改任何一列。
 */
export const MODEL_VERDICT_LABELS: Record<ModelTestVerdict, string> = {
  good: "適合",
  fair: "普通",
  poor: "不適用",
  unknown: "沒判定",
};

/**
 * 分數＝品質 70% ＋ 速度 30%（0–100）。
 *
 * 為什麼不是只看通過率：六題全過的模型分不出高下，而 agent 每一輪都在等它 ——
 * 首字 3 秒與 15 秒對「綁一顆來用」是兩件事。速度用首字延遲算（2 秒滿分、30 秒 0 分），
 * 沒量到速度的那一輪就只算品質，不亂給 0 拖低。
 *
 * 判定（`verdict`）仍然是資料庫裡的一欄，只留給 `fit_agent` 與「該不該列出」用；
 * 畫面上使用者看到的是這個分數。
 */
export const MODEL_SCORE_QUALITY_WEIGHT = 0.7;
export const MODEL_SPEED_FULL_MS = 2_000;
export const MODEL_SPEED_ZERO_MS = 30_000;

/**
 * 一輪測試的分數（0–100）；沒有分數就是 `null`。
 *
 * 速度優先用**每一題的平均耗時**（`details.items[].ms`）：agent 的等待是「這一輪
 * 多久回完」，不是首字多快——思考型模型首字 1.7 秒就出現（那是思考 token），但工具
 * 呼叫要 29 秒才吐完。沒有逐題秒數才退回首字延遲。
 */
export function modelScoreOf(input: {
  score: number | null;
  total: number | null;
  metrics: Record<string, unknown>;
  /** 每一題的中位耗時（毫秒）；沒有就退回 `metrics.firstTokenMs`。 */
  latencyMs?: number | null;
}): number | null {
  if (input.score === null || input.total === null || input.total <= 0) return null;
  const quality = Math.max(0, Math.min(1, input.score / input.total));
  const latency =
    typeof input.latencyMs === "number" && Number.isFinite(input.latencyMs) && input.latencyMs > 0
      ? input.latencyMs
      : Number(input.metrics.firstTokenMs);
  if (!Number.isFinite(latency) || latency <= 0) return Math.round(quality * 100);
  const span = MODEL_SPEED_ZERO_MS - MODEL_SPEED_FULL_MS;
  const speed = Math.max(0, Math.min(1, (MODEL_SPEED_ZERO_MS - latency) / span));
  return Math.round((quality * MODEL_SCORE_QUALITY_WEIGHT + speed * (1 - MODEL_SCORE_QUALITY_WEIGHT)) * 100);
}

/**
 * 每一題的**平均**耗時：`details.items[].ms` 有數字才算（單題／決策／翻譯沒有）。
 *
 * 用平均而不是中位數：agent 的等待是「這一輪多久回完」，一次 29 秒就會讓整段
 * 對話卡住；中位數會把它藏起來（六題裡四題快、一題 29 秒，中位數還是兩秒）。
 */
export function averageItemMsOf(details: Record<string, unknown>): number | null {
  const items = Array.isArray(details.items) ? details.items : [];
  const times = items
    .map((item) => (item && typeof item === "object" ? Number((item as Record<string, unknown>).ms) : NaN))
    .filter((ms) => Number.isFinite(ms) && ms > 0);
  if (times.length === 0) return null;
  return times.reduce((sum, ms) => sum + ms, 0) / times.length;
}

/** 冠軍在畫面上的字（判定之外的那一級）。 */
export const MODEL_CHAMPION_LABEL = "冠軍";

/** 四級思考在畫面上的字（卡片下拉、對照表共用）。 */
export const MODEL_REASONING_LABELS: Record<ReasoningLevel, string> = {
  none: "關",
  low: "低",
  medium: "中",
  high: "高",
};

/**
 * 題組指紋：這一輪測了哪幾題（`details.items[].id` 排序後接起來）。
 *
 * 為什麼需要它：題目會改（v2.01.21 就把「多工具」換成更難的「多步串接」）。
 * 改完之後，新題組的 99 分跟舊題組的 100 分**不是同一個考試**，不能拿來決定
 * 冠軍、也不能在綁定清單裡直接排序 —— 指紋不同就是兩套題，只能各自比。
 *
 * 沒有逐題紀錄（單題測試、決策／翻譯題）就是空字串：那幾種沒有「換題目」的問題，
 * 空字串們自然會歸成同一組。
 */
export function suiteIdOfDetails(details: Record<string, unknown>): string {
  const items = Array.isArray(details.items) ? details.items : [];
  const ids = items
    .map((item) => (item && typeof item === "object" ? String((item as Record<string, unknown>).id ?? "") : ""))
    .filter(Boolean);
  return [...new Set(ids)].sort().join(",");
}

/** 寫入用的輸入：測完之後由呼叫端（路由）整理好的結果。 */
export interface ModelTestInput {
  kind: ModelTestKind;
  /** 這顆模型本身是哪一類；省略時由 kind 推（embedding→embedding，其餘 chat）。 */
  modelType?: ModelType;
  slot?: string;
  cubeId?: string;
  cubeVersion?: string;
  baseUrl?: string;
  /** 明文金鑰（只在此刻用得到；寫進 DB 前加密）。 */
  apiKey?: string;
  model: string;
  source?: "manual" | "binding";
  /**
   * 這一輪用哪一級思考跑（`none`／`low`／`medium`／`high`）。
   *
   * 同一個模型可以跑四輪、四份結果：思考等級會同時改變分數與速度，混在一起
   * 比就等於拿兩份不同的考卷排名（見 {@link ModelLevelProfile}）。
   */
  reasoning?: ReasoningLevel;
  score?: number | null;
  total?: number | null;
  /** 看圖能力（由對話測試的看圖題量到）；沒量到就省略。 */
  vision?: ModelVisionState | null;
  /** 這一輪量到的能力（`services/model-capabilities.ts` 的 id）；沒量到就省略。 */
  capabilities?: Record<string, CapabilityState>;
  metrics?: Record<string, unknown>;
  details?: Record<string, unknown>;
  actorId?: string;
  note?: string;
  startedAt?: number;
  finishedAt?: number;
}

/** 讀出來的一列（JSON 欄位已解析）。 */
export interface ModelTestRecord {
  id: string;
  kind: ModelTestKind;
  modelType: ModelType;
  slot: string;
  cubeId: string;
  cubeVersion: string;
  baseUrl: string;
  /** 有沒有存金鑰（不回傳金鑰本身）。 */
  hasApiKey: boolean;
  model: string;
  source: string;
  /** 這一輪用哪一級思考跑的（舊紀錄沒有這一欄＝那時的預設 `medium`）。 */
  reasoning: ReasoningLevel;
  score: number | null;
  total: number | null;
  verdict: ModelTestVerdict;
  /** 這一輪的分數（0–100，品質＋速度）；畫面上顯示的是這個，不是判定字。 */
  points: number | null;
  /** 看不看得懂圖片（`null`＝沒量到）。 */
  vision: ModelVisionState | null;
  /** 這一輪量到的能力（沒有 key＝這一輪沒量到）。 */
  capabilities: Record<string, CapabilityState>;
  fit: {
    agent: boolean | null;
    chat: boolean | null;
    embedding: boolean | null;
    translation: boolean | null;
    decision: boolean | null;
    code: boolean | null;
  };
  startedAt: number;
  finishedAt: number | null;
  durationMs: number | null;
  metrics: Record<string, unknown>;
  details: Record<string, unknown>;
  actorId: string;
  note: string;
}

interface ModelTestRow {
  id: string;
  kind: string;
  model_type: string;
  slot: string;
  cube_id: string;
  cube_version: string;
  base_url: string;
  api_key_enc: string;
  model: string;
  source: string;
  reasoning: string;
  score: number | null;
  total: number | null;
  verdict: string;
  vision: string;
  capabilities_json: string;
  fit_agent: number | null;
  fit_chat: number | null;
  fit_embedding: number | null;
  fit_translation: number | null;
  fit_decision: number | null;
  fit_code: number | null;
  started_at: number;
  finished_at: number | null;
  duration_ms: number | null;
  metrics_json: string;
  details_json: string;
  actor_id: string;
  note: string;
}

/**
 * 端點正規化：去前後空白、去結尾斜線、主機轉小寫。
 *
 * 同一個端點貼成 `http://dui-ai:13305/v1` 或 `http://DUI-AI:13305/v1/` 不該變成
 * 兩顆模型 —— 身分比對靠這個，畫面顯示的也用它。
 */
export function normalizeBaseUrl(value: unknown): string {
  const text = String(value ?? "").trim();
  if (!text) return "";
  // 只有 http(s) 才交給 URL 解析：`dui-ai:13305/v1` 這種字串 `new URL()` 會把
  // `dui-ai:` 當成協議、變成 `dui-ai://…` —— 那是一個不存在的端點，而且在清單裡
  // 看起來像另一個地方。不是 http(s) 就只去尾斜線。
  if (/^https?:\/\//i.test(text)) {
    try {
      const url = new URL(text);
      return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, "")}`;
    } catch {
      // 壞掉的網址：原樣去尾斜線，讓後面的驗證去講「這不是 http(s) 網址」。
    }
  }
  return text.replace(/\/+$/, "");
}

/** 模型名稱正規化：只去前後空白（名稱大小寫在端點上是不同的）。 */
export function normalizeModelName(value: unknown): string {
  return String(value ?? "").trim();
}

function jsonObjectOf(text: string): Record<string, unknown> {
  try {
    const value = JSON.parse(text);
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function kindOf(value: string): ModelTestKind {
  return (MODEL_TEST_KINDS as readonly string[]).includes(value) ? (value as ModelTestKind) : "chat";
}

function modelTypeOf(value: string, kind: ModelTestKind): ModelType {
  if ((MODEL_TYPES as readonly string[]).includes(value)) return value as ModelType;
  // 沒有指定時用 kind 推：嵌入就是嵌入模型，其餘（chat／agent／翻譯／決策）預設是
  // 「語言模型」——決策模型由決策那一頁自己標成 decision。
  return kind === "embedding" ? "embedding" : kind === "decision" ? "decision" : "chat";
}

function verdictOf(value: string): ModelTestVerdict {
  return value === "good" || value === "fair" || value === "poor" ? value : "unknown";
}

/**
 * 依 kind 的門檻算判定：**只有這一支**。
 *
 * 門檻來源各自那一份（品質題、agent 題、翻譯題的常數），這裡只負責挑。
 */
export function modelTestVerdict(
  kind: ModelTestKind,
  score: number | null | undefined,
  total: number | null | undefined,
  metrics: Record<string, unknown> = {},
): ModelTestVerdict {
  const points = typeof score === "number" ? score : null;
  const outOf = typeof total === "number" ? total : null;
  if (points === null || outOf === null || outOf <= 0) return "unknown";
  if (kind === "chat") {
    // 不到基礎題數（單題測試、或跑到一半失敗）：題目太少，不足以判「這顆模型行不行」。
    // 單題的分數仍然寫進 `capabilities_json`（「算數：會」），但不該翻掉整顆模型的判定
    // —— 否則跑一次算數測試就會把上次「9/11 適合」蓋成「1/1 不適合」。
    if (outOf < AI_QUALITY_BASE_QUESTIONS.length) return "unknown";
    // 兩套門檻（基礎 6 題／完整 11 題），跟畫面上的結論同一套。
    const full = outOf >= AI_QUALITY_GOOD_SCORE;
    if (full) {
      if (points >= AI_QUALITY_GOOD_SCORE) return "good";
      if (points <= AI_QUALITY_POOR_SCORE) return "poor";
      return "fair";
    }
    if (points >= AI_QUALITY_BASE_GOOD_SCORE) return "good";
    if (points <= AI_QUALITY_BASE_POOR_SCORE) return "poor";
    return "fair";
  }
  if (kind === "agent") {
    // 超過基礎題數就是跑過深入題：這時要拿完整門檻判，不能拿基礎那一組
    // （5/8 用基礎門檻會變「適合」，那是把「深入題只過一半」說成沒問題）。
    return agentScoreVerdict(outOf > AI_AGENT_BASE_QUESTIONS.length ? "deep" : "base", points);
  }
  if (kind === "code") {
    // 跟 chat 的基礎題同一個規則：只跑一題（`code:fix`）不足以判整顆模型，
    // 那一輪寫的是「能力」而不是「適不適合寫程式」。
    if (outOf < AI_CODE_QUESTIONS.length) return "unknown";
    if (points >= AI_CODE_GOOD_SCORE) return "good";
    if (points <= AI_CODE_POOR_SCORE) return "poor";
    return "fair";
  }
  if (kind === "translation") return translationVerdict(points);
  if (kind === "embedding") {
    // 全部檢查都過＝好；只差一項＝普通；差兩項以上＝不適合。
    if (points === outOf) return "good";
    if (points >= outOf - 1) return "fair";
    return "poor";
  }
  // 決策：題目沒有「答對」可言，判的是「通不通」＋中位數耗時。
  const median = Number(metrics.medianMs ?? Number.NaN);
  if (points < outOf) return "poor";
  if (!Number.isFinite(median)) return "fair";
  if (median <= 3_000) return "good";
  if (median <= 10_000) return "fair";
  return "poor";
}

/**
 * 「為什麼沒判定」的一句話（只有真的沒判定時才給）。
 *
 * 畫面上的「沒判定」有兩種完全不同的原因，混成一句會誤導：
 * - **單題測試**（算數／邏輯／看圖）：不是壞掉、也不是沒跑完，是題目太少，
 *   不足以判整顆模型。按「算數測試」其實分數與能力都寫進去了（「算數：不會」），
 *   只是整顆模型的判定不動 —— 畫面要說這件事，不能說「有步驟沒跑完」。
 * - **沒有分數**（分數是 null）：能力偵測（「推理測試」只量是不是推理模型）本來就沒有
 *   分數，真的有步驟失敗時也一樣是 null。這種情況只說「沒有分數」，不要自己編一個
 *   「有步驟沒跑完」—— 推理測試跑完了、也寫進紀錄了。
 *
 * 「題目太少」的條件只寫在 {@link modelTestVerdict} 那一行，這裡刻意用同一個
 * 判斷式（同一個常數）翻成人話 —— 門檻只有一份，說法不能自己長出第二套。
 */
export function modelTestVerdictNote(
  kind: ModelTestKind,
  score: number | null | undefined,
  total: number | null | undefined,
): string {
  if (typeof score !== "number" || typeof total !== "number" || total <= 0) {
    return "這一輪沒有分數可以判定（不是每一種測試都有分數），整顆模型維持上一次的判定。";
  }
  if (kind === "chat" && total < AI_QUALITY_BASE_QUESTIONS.length) {
    return `只測了 ${total} 題（判整顆模型要 ${AI_QUALITY_BASE_QUESTIONS.length} 題），所以整顆模型維持上一次的判定；這一輪的結果記在「能力」上。`;
  }
  if (kind === "code" && total < AI_CODE_QUESTIONS.length) {
    return `只測了 ${total} 題程式題（判「適不適合寫程式」要 ${AI_CODE_QUESTIONS.length} 題），所以整顆模型維持上一次的判定；這一輪的結果記在「寫程式」這項能力上。`;
  }
  return "";
}

/** 結論 → 五個 `fit_*` 欄位。`unknown` 一律 NULL（沒判定，不是「不適合」）。 */
function fitOf(
  kind: ModelTestKind,
  verdict: ModelTestVerdict,
): Record<string, number | null> {
  const fit = verdict === "unknown" ? null : verdict === "poor" ? 0 : 1;
  return {
    fit_agent: kind === "agent" ? fit : null,
    fit_chat: kind === "chat" ? fit : null,
    fit_embedding: kind === "embedding" ? fit : null,
    fit_translation: kind === "translation" ? fit : null,
    fit_decision: kind === "decision" ? fit : null,
    fit_code: kind === "code" ? fit : null,
  };
}

function mapRow(row: ModelTestRow): ModelTestRecord {
  return {
    id: row.id,
    kind: kindOf(row.kind),
    modelType: modelTypeOf(row.model_type, kindOf(row.kind)),
    slot: row.slot,
    cubeId: row.cube_id,
    cubeVersion: row.cube_version,
    baseUrl: row.base_url,
    hasApiKey: row.api_key_enc.length > 0,
    model: row.model,
    source: row.source,
    reasoning: normalizeReasoningLevel(row.reasoning),
    score: row.score,
    total: row.total,
    verdict: verdictOf(row.verdict),
    points: modelScoreOf({
      score: row.score,
      total: row.total,
      metrics: jsonObjectOf(row.metrics_json),
      latencyMs: averageItemMsOf(jsonObjectOf(row.details_json)),
    }),
    vision: modelVisionStateOf(row.vision),
    capabilities: normalizeCapabilities(jsonObjectOf(row.capabilities_json)),
    fit: {
      agent: row.fit_agent === null ? null : row.fit_agent === 1,
      chat: row.fit_chat === null ? null : row.fit_chat === 1,
      embedding: row.fit_embedding === null ? null : row.fit_embedding === 1,
      translation: row.fit_translation === null ? null : row.fit_translation === 1,
      decision: row.fit_decision === null ? null : row.fit_decision === 1,
      code: row.fit_code === null ? null : row.fit_code === 1,
    },
    startedAt: Number(row.started_at),
    finishedAt: row.finished_at === null ? null : Number(row.finished_at),
    durationMs: row.duration_ms === null ? null : Number(row.duration_ms),
    metrics: jsonObjectOf(row.metrics_json),
    details: jsonObjectOf(row.details_json),
    actorId: row.actor_id,
    note: row.note,
  };
}

/**
 * 寫入一列測試結果。
 *
 * 判定與 `fit_*` 在這裡算（呼叫端只給分數與 metrics），呼叫端就算忘了算，資料也
 * 不會是「有分數、沒結論」。
 */
export async function saveModelTest(
  store: PlatformStore,
  masterKey: Buffer | Uint8Array,
  input: ModelTestInput,
): Promise<ModelTestRecord> {
  const kind = kindOf(input.kind);
  const model = normalizeModelName(input.model);
  if (!model) throw new Error("模型測試要記錄模型名稱（model 不可空白）");
  const baseUrl = normalizeBaseUrl(input.baseUrl);
  const metrics = input.metrics ?? {};
  const verdict = modelTestVerdict(kind, input.score, input.total, metrics);
  const fit = fitOf(kind, verdict);
  // 能力：這一輪量到的 ＋ 由判定換算的那一項（翻譯／嵌入／決策）。
  // 判定是唯一一份，所以這裡不重算門檻；`unknown` 不寫（沒判定≠不會）。
  const capabilities = normalizeCapabilities(input.capabilities);
  const kindCapability = capabilityStateOfVerdict(kind, verdict);
  if (kindCapability) capabilities[kindCapability.id] = kindCapability.state;
  const startedAt = input.startedAt ?? Date.now();
  const finishedAt = input.finishedAt ?? Date.now();
  const id = newId("mt");
  const apiKeyEnc = input.apiKey ? encryptSecret(input.apiKey, Buffer.from(masterKey)) : "";
  await store.run(
    `INSERT INTO model_tests (
       id, kind, model_type, slot, cube_id, cube_version, base_url, api_key_enc, model,
       source, reasoning, score, total, verdict, vision, capabilities_json, fit_agent, fit_chat,
       fit_embedding, fit_translation, fit_decision, fit_code, started_at, finished_at, duration_ms,
       metrics_json, details_json, actor_id, note
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    kind,
    input.modelType ?? modelTypeOf("", kind),
    input.slot ?? "",
    input.cubeId ?? "",
    input.cubeVersion ?? "",
    baseUrl,
    apiKeyEnc,
    model,
    input.source ?? "manual",
    normalizeReasoningLevel(input.reasoning),
    input.score ?? null,
    input.total ?? null,
    verdict,
    modelVisionStateOf(input.vision) ?? "",
    JSON.stringify(capabilities),
    fit.fit_agent,
    fit.fit_chat,
    fit.fit_embedding,
    fit.fit_translation,
    fit.fit_decision,
    fit.fit_code,
    startedAt,
    finishedAt,
    Math.max(0, finishedAt - startedAt),
    JSON.stringify(metrics),
    JSON.stringify(input.details ?? {}),
    input.actorId ?? "",
    (input.note ?? "").slice(0, 500),
  );
  const row = await store.get<ModelTestRow>("SELECT * FROM model_tests WHERE id = ?", id);
  if (!row) throw new Error("模型測試寫入後查不到那一列");
  return mapRow(row);
}

/** 查詢用的條件（全部可省略）。 */
export interface ModelTestQuery {
  kind?: ModelTestKind;
  model?: string;
  baseUrl?: string;
  /** 只要「結論是適合」的那幾列（`fit_agent=1` 這種查法）。 */
  fit?: ModelTestKind;
  /** 只要某一種看圖結果（`vision: "ok"`＝找看得懂圖的模型）。 */
  vision?: ModelVisionState;
  since?: number;
  limit?: number;
}

/** 歷史紀錄（新到舊）。 */
export async function listModelTests(
  store: PlatformStore,
  query: ModelTestQuery = {},
): Promise<ModelTestRecord[]> {
  const where: string[] = [];
  // `SqlParam` 是 kernel 的參數型別：`...params` 給 `store.all()` 時不能再是 unknown。
  const params: (string | number)[] = [];
  if (query.kind) {
    where.push("kind = ?");
    params.push(query.kind);
  }
  if (query.model) {
    where.push("model = ?");
    params.push(normalizeModelName(query.model));
  }
  if (query.baseUrl) {
    where.push("base_url = ?");
    params.push(normalizeBaseUrl(query.baseUrl));
  }
  if (query.fit) {
    const column = `fit_${query.fit}`;
    where.push(`${column} = 1`);
  }
  if (query.vision) {
    where.push("vision = ?");
    params.push(query.vision);
  }
  if (typeof query.since === "number") {
    where.push("started_at >= ?");
    params.push(query.since);
  }
  const limit = Math.min(Math.max(Number(query.limit ?? 100), 1), 500);
  const rows = await store.all<ModelTestRow>(
    `SELECT * FROM model_tests ${where.length > 0 ? `WHERE ${where.join(" AND ")}` : ""}
     ORDER BY started_at DESC, rowid DESC LIMIT ?`,
    ...params,
    limit,
  );
  return rows.map(mapRow);
}

/**
 * 每一顆模型、每一種 kind 的最新一列（＝「現在的畫像」）。
 *
 * 視窗函式取每個 (base_url, model, kind, reasoning) 的最新一列；SQLite 3.25+ 都有。
 */
export async function latestModelTests(store: PlatformStore): Promise<ModelTestRecord[]> {
  const rows = await store.all<ModelTestRow>(
    `SELECT * FROM model_tests WHERE id IN (
       SELECT id FROM (
         SELECT id, ROW_NUMBER() OVER (
           PARTITION BY base_url, model, kind, reasoning ORDER BY started_at DESC, rowid DESC
         ) AS rn
         FROM model_tests
       ) WHERE rn = 1
     )
     ORDER BY started_at DESC`,
  );
  return rows.map(mapRow);
}

/**
 * 一顆模型「目前為止」的畫像：能力、思考、速度、測過哪幾種。
 *
 * 為什麼要合併多列：一次測試只量得到一部分能力（對話量語言能力、翻譯量翻譯、
 * 嵌入量嵌入）。只取最新一列會讓「上週測過翻譯、今天測過對話」的翻譯結論消失；
 * 全部合併又不分新舊會讓舊結論蓋掉新的。所以**每一項能力各取最新的一次**，
 * 速度與思考也各自找最近一次量到的那一列。
 */
export interface ModelCapabilitySnapshot {
  state: CapabilityState;
  /** 量到這一項的那一輪。 */
  at: number;
  kind: ModelTestKind;
  recordId: string;
}

/**
 * 一種 kind 量到的速度。兩種指標各記一份，因為不同的測試量到的東西不一樣：
 * 生成速度（tok/s，越高越好）給對話／agent，決策量的是中位耗時（毫秒，越低越好）。
 */
export interface ModelKindSpeed {
  tokensPerSecond: number | null;
  medianMs: number | null;
}

/** 讀 metrics 裡的一個正數（缺、0、壞字串都是 `null`＝沒量到）。 */
function positiveNumberOf(value: unknown): number | null {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : null;
}

/**
 * 一種 kind 的速度要比哪個數字。
 *
 * 決策模型沒有「每秒幾個 token」可言（它只回機率，不生成文字），量到的是每題
 * 中位耗時 —— 比快就是比**低**。其餘的都看生成速度（越高越好）。
 */
export function kindSpeedOf(kind: ModelTestKind): {
  metric: "tokensPerSecond" | "medianMs";
  lowerIsBetter: boolean;
} {
  return kind === "decision"
    ? { metric: "medianMs", lowerIsBetter: true }
    : { metric: "tokensPerSecond", lowerIsBetter: false };
}

/**
 * 從一列紀錄的 `details_json` 收出「能力 profile」（推理能力的偵測結果）。
 *
 * 這份 JSON 是**那顆 Cube 自己產生的**（`capabilities()` 的回傳值），平台不認識
 * 內容，只負責原樣留著、下次綁定時拿出來用。放在 `details_json` 而不是新開一欄：
 * 它本來就是「這一輪量到什麼」的一部分，而且只有 AI Cube 有這個東西。
 */
export function capabilityProfileOfDetails(
  details: Record<string, unknown>,
): Record<string, unknown> | null {
  const profile = details.capabilityProfile;
  if (!profile || typeof profile !== "object" || Array.isArray(profile)) return null;
  return profile as Record<string, unknown>;
}

/**
 * 這份能力 profile 是不是**現在這一版探測**寫的。
 *
 * 現在的探測一定會留下四級對照表（推理模型的 `mapping`），或每一級各自回了什麼
 * 的證據（`evidence.levels`，非推理模型也有）。更早的量測兩個都沒有 —— 卡片上
 * 「思考模式」那一行畫不出來（沒有分級可畫），可是它對
 * {@link capabilityMatchesConfig} 來說仍然是「有效」的答案，於是換等級重測時
 * 偵測被跳過，卡片就一直空著（Qwen4 在 2026-12-06 15:00 量到的那份就是這樣）。
 *
 * 判舊不判版本號：舊資料沒有版本號可看，只能看它留下了什麼。回 false 的意義
 * 是「當成還沒量過、值得再跑一次」，不是「這份結果不能用」—— 舊 profile 的
 * 開／關能力仍然正確，Cube 照樣吃得下。
 */
export function isCurrentCapabilityProfile(
  profile: Record<string, unknown> | null | undefined,
): boolean {
  if (!profile) return false;
  const mapping = profile.mapping;
  if (mapping && typeof mapping === "object" && !Array.isArray(mapping)) return true;
  const evidence = profile.evidence;
  if (!evidence || typeof evidence !== "object" || Array.isArray(evidence)) return false;
  const levels = (evidence as Record<string, unknown>).levels;
  return Boolean(levels) && typeof levels === "object" && !Array.isArray(levels);
}

/**
 * 這份能力 profile 是不是為「這一組設定」量到的（端點／模型／額外請求參數）。
 *
 * 為什麼要自己比一次：那份 profile 有 `forConfig`，而那顆 Cube 執行時**也會**比一次
 * （對不上就當沒有）。平台先比，是為了在存檔時就說「這份結果不算數」，而不是存進去
 * 之後讓推理強度默默失效 —— 那看起來像「助手不理我的設定」。
 *
 * 只比 profile 裡真的有的欄位：舊的 profile 沒有 `extraBody` 時不能因此判它過期。
 */
export function capabilityMatchesConfig(
  profile: Record<string, unknown>,
  config: { baseUrl?: unknown; model?: unknown; extraBody?: unknown },
): boolean {
  const forConfig = profile.forConfig;
  if (!forConfig || typeof forConfig !== "object" || Array.isArray(forConfig)) return false;
  const saved = forConfig as Record<string, unknown>;
  const text = (value: unknown): string => String(value ?? "").trim();
  // 端點結尾的斜線不算改設定（cube 自己也 normalize，見 normalizeBaseUrl）。
  if (normalizeBaseUrl(saved.baseUrl) !== normalizeBaseUrl(config.baseUrl)) return false;
  if (text(saved.model) !== text(config.model)) return false;
  if (saved.extraBody !== undefined && normalizedExtraBody(saved.extraBody) !== normalizedExtraBody(config.extraBody)) {
    return false;
  }
  return true;
}

/**
 * 「額外請求參數」收成可以比的大小：沒填（undefined／null／空字串）等於 `{}`，
 * 表單重畫時給的是 JSON 字串（上一次輸入的原文），解析後再比。
 *
 * 為什麼不能直接比：`{}` 與「沒有這個欄位」在畫面上是同一件事（等於不帶額外參數），
 * 判成不同會讓一份完全有效的能力結果被說成「設定變了」。
 */
function normalizedExtraBody(value: unknown): string {
  if (value === undefined || value === null) return "{}";
  if (typeof value === "string") {
    const text = value.trim();
    if (!text) return "{}";
    try {
      return stableJsonOf(JSON.parse(text));
    } catch {
      return `"${text}"`;
    }
  }
  return stableJsonOf(value);
}

/** 穩定序列化（比 `extraBody` 用：key 的順序不是設定的一部分）。 */
function stableJsonOf(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJsonOf).join(",")}]`;
  if (value && typeof value === "object") {
    const row = value as Record<string, unknown>;
    return `{${Object.keys(row)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableJsonOf(row[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

/**
 * 一顆模型「在同一級思考下」的各項結果。
 *
 * 為什麼要分等級：思考等級同時改變**答對幾題**與**跑多快**。把「關掉思考」的
 * 100 分跟「高」的 99 分放在同一張榜上，等於拿兩份不同的考卷排名（v2.01.25）。
 * 所以畫像是一顆模型一份、裡面再分四級；卡片上的下拉切換的就是這個。
 */
export interface ModelProfileStats {
  /** 測過哪幾種（新到舊）。 */
  kinds: ModelTestKind[];
  lastAt: number;
  /** 會不會思考（能不能產生 reasoning token）；`null`＝沒量到。 */
  thinking: boolean | null;
  /** 思考用了幾個 token（`thinking` 為 true 時才有意義）。 */
  thinkingTokens: number | null;
  firstTokenMs: number | null;
  tokensPerSecond: number | null;
  /**
   * 每一種 kind 最近一次量到的速度（沒有 key＝那一種沒量到）。
   *
   * 為什麼要**分 kind** 存：綁定插槽時要比的是「這個插槽的題目跑多快」——對話的
   * 89 tok/s 不能拿來證明同一顆模型當決策模型也快（決策比的是中位耗時，不是
   * 生成速度）。冠軍（{@link championKeysOf}）就是照這張表比的。
   */
  kindSpeeds: Record<string, ModelKindSpeed>;
  /** 每一種 kind 最近一次結論換算成的分數（0–100，見 {@link modelScoreOf}）。 */
  kindPoints: Record<string, number>;
  /** 每一種 kind 最近那一次用的題組指紋（見 {@link suiteIdOfDetails}）。 */
  kindSuites: Record<string, string>;
  /**
   * 這一種 kind 最近那一輪是不是用**目前最新題組**跑的（false＝舊題組）。
   *
   * 題目一改，舊題組的分數就不能再跟新題組比：冠軍只從「目前題組」裡挑，
   * 畫面上也照實標「舊題組」，不然使用者會以為 99 分真的輸給 100 分。
   */
  kindStale: Record<string, boolean>;
  /** 每一項能力最新的那一次（沒有 key＝還沒量到）。 */
  capabilities: Record<string, ModelCapabilitySnapshot>;
  /**
   * 每一種 kind 最近一次量到的**能力 profile**（`_capabilities` 的內容，由 Cube 產生）。
   *
   * 跟 {@link capabilities} 的差別：那是「這顆模型會不會算數」這種**題目換算的能力**，
   * 這是「它是推理模型嗎、思考關不關得掉、各級要送哪個參數」—— 綁定 AI 插槽時
   * 存進 `config_json` 的那一份，也是**要不要重測推理能力**的判斷依據（v2.01.18）。
   * 沒有 key＝那一種 kind 沒量到（單題測試、翻譯／嵌入／決策都沒有這一步）。
   */
  capabilityProfiles: Record<string, { profile: Record<string, unknown>; at: number }>;
  /** 每一種測試最新的結論（畫像的「測過」那行用）。 */
  latest: Record<
    string,
    { verdict: ModelTestVerdict; score: number | null; total: number | null; at: number }
  >;
}

/** 一種思考等級下的畫像（關／低／中／高各一份）。 */
export interface ModelLevelProfile extends ModelProfileStats {
  level: ReasoningLevel;
}

/**
 * 一顆模型的畫像：身分、各級思考的結果，以及**全部等級合起來**的摘要。
 *
 * 上層那幾個欄位（`latest`／`kindPoints`…）是給「不在乎等級」的地方用的
 * （頁面事實、其他頁面的摘要）；卡片看的是 {@link levels}。
 */
export interface ModelProfile extends ModelProfileStats {
  baseUrl: string;
  model: string;
  modelType: ModelType;
  /** 各級思考的結果（新到舊）。 */
  levels: ModelLevelProfile[];
  /** 卡片預設顯示哪一級：這顆模型**最近一次**測試用的那一級。 */
  defaultLevel: ReasoningLevel;
}

/** 空的一份統計：`applyRecord()` 只會往上加。 */
function emptyStats(): ModelProfileStats {
  return {
    kinds: [],
    lastAt: 0,
    thinking: null,
    thinkingTokens: null,
    firstTokenMs: null,
    tokensPerSecond: null,
    kindSpeeds: {},
    kindPoints: {},
    kindSuites: {},
    kindStale: {},
    capabilities: {},
    capabilityProfiles: {},
    latest: {},
  };
}

/**
 * 把一列紀錄併進一份畫像（最上層與各級思考共用這一段）。
 *
 * `rows` 是新到舊，所以「第一個看到的」就是最近的那一輪；每一項能力各自找最新。
 */
function applyRecord(stats: ModelProfileStats, record: ModelTestRecord): void {
  if (!stats.kinds.includes(record.kind)) stats.kinds.push(record.kind);
  stats.lastAt = Math.max(stats.lastAt, record.startedAt);
  // 「最近一次結論」只採**有判定**的那一輪：單題測試與跑到一半的紀錄 verdict 是
  // `unknown`，拿它蓋掉上一次「9/11 適合」只會讓畫像看起來像退步。
  if (!stats.latest[record.kind] && record.verdict !== "unknown") {
    stats.latest[record.kind] = {
      verdict: record.verdict,
      score: record.score,
      total: record.total,
      at: record.startedAt,
    };
    const points = modelScoreOf({
      score: record.score,
      total: record.total,
      metrics: record.metrics,
      latencyMs: averageItemMsOf(record.details),
    });
    if (points !== null) stats.kindPoints[record.kind] = points;
    // 一起記下這一輪用的是哪一套題：之後才知道能不能跟別顆的分數比。
    stats.kindSuites[record.kind] = suiteIdOfDetails(record.details);
  }
  // 速度與思考：各找最近一次「量到」的那一列（翻譯／嵌入那幾輪沒有這些數字）。
  if (stats.thinking === null && typeof record.metrics.thinking === "boolean") {
    stats.thinking = record.metrics.thinking;
    const tokens = Number(record.metrics.thinkingTokens);
    stats.thinkingTokens = Number.isFinite(tokens) && tokens > 0 ? tokens : null;
  }
  if (stats.firstTokenMs === null) {
    const firstToken = Number(record.metrics.firstTokenMs);
    if (Number.isFinite(firstToken) && firstToken > 0) stats.firstTokenMs = firstToken;
  }
  if (stats.tokensPerSecond === null) {
    const tps = Number(record.metrics.tokensPerSecond);
    if (Number.isFinite(tps) && tps > 0) stats.tokensPerSecond = tps;
  }
  // 每一種 kind 自己的速度：同一種 kind 各找最近一次量到的那一輪。
  // 別種 kind 的數字不能拿來比 —— 對話很快不代表當決策模型也快（量的東西不同）。
  const tps = positiveNumberOf(record.metrics.tokensPerSecond);
  const medianMs = positiveNumberOf(record.metrics.medianMs);
  if (tps !== null || medianMs !== null) {
    const speed = (stats.kindSpeeds[record.kind] ??= { tokensPerSecond: null, medianMs: null });
    if (speed.tokensPerSecond === null) speed.tokensPerSecond = tps;
    if (speed.medianMs === null) speed.medianMs = medianMs;
  }
  // 能力：新的優先（rows 是新到舊），每一項只留第一次看到的那一輪。
  for (const [id, state] of Object.entries(record.capabilities)) {
    if (stats.capabilities[id]) continue;
    stats.capabilities[id] = {
      state,
      at: record.startedAt,
      kind: record.kind,
      recordId: record.id,
    };
  }
  // 能力 profile（推理能力那一份）：同樣新的優先，每一種 kind 各留最新的那一輪。
  if (!stats.capabilityProfiles[record.kind]) {
    const stored = capabilityProfileOfDetails(record.details);
    if (stored) stats.capabilityProfiles[record.kind] = { profile: stored, at: record.startedAt };
  }
}

/**
 * 標記「這一種 kind 最近那一輪是不是目前題組」。
 *
 * `prefix` 把不同等級分開：同一顆模型的「關」與「高」是兩份不同的考卷，題組
 * 有沒有換要各自判斷（不然兩級交錯測同一組題時，會有一邊被誤標成舊題組）。
 */
function markStale(entries: readonly { stats: ModelProfileStats; prefix: string }[]): void {
  const current = new Map<string, { at: number; suite: string }>();
  const keyOf = (prefix: string, kind: string): string => `${prefix}\u0000${kind}`;
  for (const entry of entries) {
    for (const kind of entry.stats.kinds) {
      const info = entry.stats.latest[kind];
      if (!info) continue;
      const key = keyOf(entry.prefix, kind);
      const seen = current.get(key);
      if (!seen || info.at > seen.at) {
        current.set(key, { at: info.at, suite: entry.stats.kindSuites[kind] ?? "" });
      }
    }
  }
  for (const entry of entries) {
    for (const kind of entry.stats.kinds) {
      if (!(kind in entry.stats.kindSuites)) continue;
      const key = keyOf(entry.prefix, kind);
      entry.stats.kindStale[kind] =
        (entry.stats.kindSuites[kind] ?? "") !== (current.get(key)?.suite ?? "");
    }
  }
}

/**
 * 每顆模型的畫像（新到舊）。資料來源是 `model_tests` 最近 500 列 —— 一次抓完
 * 在記憶體合併，比在 SQL 裡對 JSON 開窗簡單，而且 500 列的上限本來就是清單頁的
 * 上限。
 *
 * 同一顆模型跑過不同思考等級時，會合成**一份畫像、四份等級結果**：卡片預設看
 * 最近那一輪的等級，下拉可以切到其他級（沒跑過的那一級沒有結果，不是空的 0）。
 */
export async function modelProfiles(
  store: PlatformStore,
  limit = 500,
): Promise<ModelProfile[]> {
  const rows = await listModelTests(store, { limit });
  const profiles = new Map<string, ModelProfile>();
  for (const record of rows) {
    const key = `${record.baseUrl}\u0000${record.model}`;
    let profile = profiles.get(key);
    if (!profile) {
      profile = {
        baseUrl: record.baseUrl,
        model: record.model,
        modelType: record.modelType,
        ...emptyStats(),
        levels: [],
        // rows 是新到舊：第一次看到的那一列就是最近的那一輪，卡片預設看它那一級。
        defaultLevel: record.reasoning,
      };
      profiles.set(key, profile);
    }
    applyRecord(profile, record);
    let level = profile.levels.find((item) => item.level === record.reasoning);
    if (!level) {
      level = { level: record.reasoning, ...emptyStats() };
      profile.levels.push(level);
    }
    applyRecord(level, record);
  }
  for (const profile of profiles.values()) {
    profile.levels.sort((left, right) => right.lastAt - left.lastAt);
    // 預設那一級一定有結果（它來自最近那一輪）；資料壞掉時退到最新的那一級。
    if (!profile.levels.some((level) => level.level === profile.defaultLevel)) {
      profile.defaultLevel = profile.levels[0]?.level ?? "medium";
    }
  }
  markStale([
    ...[...profiles.values()].map((profile) => ({ stats: profile, prefix: profile.baseUrl })),
    ...[...profiles.values()].flatMap((profile) =>
      profile.levels.map((level) => ({
        stats: level,
        prefix: `${profile.baseUrl}\u0000${level.level}`,
      })),
    ),
  ]);
  // 新到舊，而且就是卡片上印的「最近」那個時間：剛測完的那顆排第一張，自動重整
  // 回到這一區時第一眼看到的就是它。時間相同（同一秒跑的兩顆）再用名字與端點排，
  // 讓順序固定 —— 不然同一份資料每次查詢的順序都可能不一樣。
  return [...profiles.values()].sort(
    (left, right) =>
      right.lastAt - left.lastAt ||
      left.model.localeCompare(right.model) ||
      left.baseUrl.localeCompare(right.baseUrl),
  );
}

/**
 * 冠軍的身分字串：`(端點, 測試種類, 模型, 思考等級)`。
 *
 * 為什麼端點也算進去：同一台機器上的模型互相比才合理（速度差一半往往是機器在跑
 * 什麼東西，不是模型）；而綁定插槽時，使用者能挑的正是**這個端點**列出來的模型。
 *
 * 為什麼等級也算：關掉思考的 100 分與開著思考的 99 分不是同一份考卷，混在一起
 * 排名只會讓「冠軍」變成「誰測得比較省」—— 冠軍只在同一級之間比（v2.01.25）。
 */
export function championKeyOf(
  baseUrl: string,
  kind: ModelTestKind,
  model: string,
  level: ReasoningLevel = "medium",
): string {
  return `${baseUrl}\u0000${kind}\u0000${model}\u0000${level}`;
}

/**
 * 冠軍分組的身分字串：`(端點, 測試種類, 思考等級)` —— 同一組才是同一份考卷
 * （見 {@link championKeyOf}）。
 */
export function championGroupKeyOf(
  baseUrl: string,
  kind: ModelTestKind,
  level: ReasoningLevel = "medium",
): string {
  return `${baseUrl}\u0000${kind}\u0000${level}`;
}

/**
 * 一組「同一份考卷」的排行榜：端點＋測試種類＋思考等級。
 *
 * `models` 只放**目前題組**量到分數的模型；只有一顆時不是「沒輸」，是「沒得比」——
 * 畫面要分得出來（一顆 100 分掛著卻沒有獎盃，看起來像壞掉）。
 */
export interface ChampionGroup {
  baseUrl: string;
  kind: ModelTestKind;
  level: ReasoningLevel;
  /** 用目前題組量到分數的模型（只有一顆＝沒有比較對象）。 */
  models: string[];
  /** 分數最高的模型（同分並列）。`models` 只有一顆時照算，但不給冠軍。 */
  best: string[];
  /** `best` 的分數。 */
  points: number;
}

/**
 * 畫像上的「冠軍」：**同一個端點、同一種測試、同一個思考等級**裡，用同一套題量到
 * 分數最高的那一顆。
 *
 * 幾個刻意的決定：
 * - **不寫進資料庫**。冠軍是「以現有資料算出來的」，有更高分的新模型測完，舊冠軍就
 *   自動回到它原本的判定 —— 不必（也不會）有一張「歷屆冠軍」表。
 * - **只有一顆有分數就不算**。沒有比較對象的冠軍沒有意義，而且會讓每一種測試都
 *   憑空長出一個冠軍（畫面標「沒得比」，見 {@link ChampionGroup}）。
 * - **同分並列**。分數一模一樣時兩顆都標，不偷偷用名字決定誰贏。
 * - **只比同一套題**（v2.01.24）。題目改版後，舊題組的分數不能拿來決冠軍；目前
 *   題組只有一顆跑過時不給冠軍，等第二顆用新題組測完再比。
 * - **只在同一級之間比**（v2.01.25）。關掉思考與開著思考不是同一份考卷。
 * - 分數＝品質 70% ＋速度 30%（`modelScoreOf()`），決策的速度用中位耗時。
 */
export function championGroupsOf(
  profiles: readonly ModelProfile[],
): Map<string, ChampionGroup> {
  // 群組＝端點＋kind＋思考等級：等級不同就是不同的考卷（見 {@link championKeyOf}）。
  const rowsByGroup = new Map<string, { baseUrl: string; kind: ModelTestKind; level: ReasoningLevel; rows: { profile: ModelProfile; stats: ModelLevelProfile }[] }>();
  for (const profile of profiles) {
    for (const stats of profile.levels) {
      for (const kind of stats.kinds) {
        const key = championGroupKeyOf(profile.baseUrl, kind, stats.level);
        const group = rowsByGroup.get(key);
        if (group) group.rows.push({ profile, stats });
        else
          rowsByGroup.set(key, {
            baseUrl: profile.baseUrl,
            kind,
            level: stats.level,
            rows: [{ profile, stats }],
          });
      }
    }
  }
  const groups = new Map<string, ChampionGroup>();
  for (const [key, group] of rowsByGroup) {
    const { baseUrl, kind, level, rows } = group;
    // 冠軍只跟**同一套題**比（v2.01.24）：題目改過之後，舊題組的 100 分不該壓過
    // 新題組的 99 分 —— 那是兩份不同的考卷。目前題組＝這個群組最近有結論那一輪
    // 用的題組。
    const current = rows.reduce<{ at: number; suite: string } | null>((best, row) => {
      const info = row.stats.latest[kind];
      if (!info) return best;
      if (best && info.at <= best.at) return best;
      return { at: info.at, suite: row.stats.kindSuites[kind] ?? "" };
    }, null);
    const measured = rows
      .map((row) => ({
        model: row.profile.model,
        value: row.stats.kindPoints[kind] ?? null,
        suite: row.stats.kindSuites[kind] ?? "",
      }))
      .filter((row): row is { model: string; value: number; suite: string } => row.value !== null)
      .filter((row) => row.suite === (current?.suite ?? ""));
    if (measured.length === 0) continue;
    // 冠軍＝**分數最高**（品質 70% ＋速度 30%），不是速度最快：使用者要的是
    // 「這台機器上最好的一顆」，快但答錯不是最好。同分並列，不偷偷用名字決勝。
    const points = Math.max(...measured.map((row) => row.value));
    groups.set(key, {
      baseUrl,
      kind,
      level,
      models: measured.map((row) => row.model),
      best: measured.filter((row) => row.value === points).map((row) => row.model),
      points,
    });
  }
  return groups;
}

/** 冠軍的身分字串集合（給畫面直接查「這一顆是不是冠軍」）。 */
export function championKeysOf(profiles: readonly ModelProfile[]): Set<string> {
  const keys = new Set<string>();
  for (const group of championGroupsOf(profiles).values()) {
    // 只有一顆測過目前題組時不給冠軍（沒有比較對象，見 {@link ChampionGroup}）。
    if (group.models.length < 2) continue;
    for (const model of group.best) {
      keys.add(championKeyOf(group.baseUrl, group.kind, model, group.level));
    }
  }
  return keys;
}

/**
 * 這顆模型最近一次量到的能力 profile（端點＋模型是同一個身分）。
 *
 * 只回**最新**的那一份：推理能力不會同時有兩份有效的答案，而舊的那份在新測試之後
 * 就沒有意義了（重新量過就是為了取代它）。額外請求參數由呼叫端用
 * {@link capabilityMatchesConfig} 比 —— 那必須跟「這次要存的設定」對得上才算數。
 */
export async function storedCapabilityProfile(
  store: PlatformStore,
  input: { baseUrl: string; model: string },
): Promise<{
  profile: Record<string, unknown>;
  at: number;
  recordId: string;
  verdict: ModelTestVerdict;
  points: number | null;
  score: number | null;
  total: number | null;
} | null> {
  const baseUrl = normalizeBaseUrl(input.baseUrl);
  const model = normalizeModelName(input.model);
  if (!baseUrl || !model) return null;
  const rows = await store.all<ModelTestRow>(
    `SELECT * FROM model_tests WHERE base_url = ? AND model = ?
      ORDER BY started_at DESC, rowid DESC LIMIT 50`,
    baseUrl,
    model,
  );
  for (const row of rows) {
    const profile = capabilityProfileOfDetails(jsonObjectOf(row.details_json));
    if (profile) {
      return {
        profile,
        at: Number(row.started_at),
        recordId: row.id,
        verdict: verdictOf(row.verdict),
        points: modelScoreOf({
      score: row.score,
      total: row.total,
      metrics: jsonObjectOf(row.metrics_json),
      latencyMs: averageItemMsOf(jsonObjectOf(row.details_json)),
    }),
        score: row.score === null ? null : Number(row.score),
        total: row.total === null ? null : Number(row.total),
      };
    }
  }
  return null;
}

/**
 * 塞進畫面（`data-*` 屬性）的那一份能力 profile。
 *
 * 去掉 `evidence`：那是「每一個探測各自回了什麼」的除錯資料，幾 KB，Cube 讀
 * `_capabilities` 時不看它。其餘原樣留著 —— 平台不認識內容，多刪一個欄位就可能
 * 讓某顆 Cube 的判斷默默失效。
 */
export function compactCapabilityProfile(profile: Record<string, unknown>): Record<string, unknown> {
  const { evidence: _evidence, ...rest } = profile;
  return rest;
}

/**
 * 綁定插槽時可以「直接挑一顆」的模型：**測過這個 kind 的每一顆**。
 *
 * 與 {@link modelHighlights} 的差別：那一個是「端點的清單上，這幾顆測過嗎」（標在
 * 下拉選單的每一行）；這一個是「測過的模型裡，哪幾顆可以拿來用」，所以帶著冠軍、
 * 判定、速度與**那次測試量到的能力 profile** —— 挑了它、存檔時就不必再測一次
 * （v2.01.18）。
 */
export interface BindingModelChoice {
  baseUrl: string;
  model: string;
  /**
   * 這一列是**哪一級思考**的結果（v2.11.8）。
   *
   * 同一顆模型測過幾級就有幾列：分數與速度是那一級自己的，不能混在一起比
   * （冠軍本來就只在同一級之間發）。挑了哪一列，就把那一級填成
   * `defaultReasoning`。
   */
  reasoning: ReasoningLevel;
  verdict: ModelTestVerdict;
  /** 0–100 的分數（綁定清單顯示與排序都用它）。 */
  points: number | null;
  score: number | null;
  total: number | null;
  champion: boolean;
  /** 這一輪是舊題組（題目改過）——分數照顯示，但不要拿來跟目前題組排序。 */
  stale: boolean;
  tokensPerSecond: number | null;
  medianMs: number | null;
  /** 這個 kind 最近一次有結論的那一輪（沒有＝只跑過單題）。 */
  testedAt: number;
  /** 那一輪量到的能力 profile；沒量到就是 `null`（挑它還是要按一次測試）。 */
  capability: Record<string, unknown> | null;
  /** 那一輪用的額外請求參數（挑了它要一起填回表單）；沒有 profile 就 `null`。 */
  extraBody: Record<string, unknown> | null;
  /**
   * 這一列的成績是哪一種測試量到的（v2.11.17）。
   *
   * 平常就是插槽自己的種類；只有 `anyKind`（備援候選）時才會出現別種 —— 那時
   * 畫面要把種類標出來，不然「這顆 96 分」看不出是對話還是程式題的 96 分。
   */
  evidenceKind: ModelTestKind;
}

/**
 * 這一列要用哪一種測試的成績；`null`＝這一級沒有任何可用的成績。
 *
 * - 預設（`anyKind` 為 false）：只認插槽自己的種類 —— 「程式插槽的證據要是程式題」。
 * - `anyKind`（備援候選，v2.11.17）：同一台端點上測過的任何種類都算。備援鏈只記
 *   模型名稱、端點沿用主模型那一個，所以一顆只測過對話的模型排進程式插槽的鏈仍然
 *   有效；差別只在「它沒有程式題的證據」—— 那由畫面標出來（{@link BindingModelChoice.evidenceKind}）。
 */
function evidenceKindOf(
  view: ModelLevelProfile,
  wanted: ModelTestKind,
  anyKind: boolean,
): ModelTestKind | null {
  if (view.kinds.includes(wanted)) return wanted;
  if (!anyKind) return null;
  // `kinds` 是新到舊，第一個就是最近測過的那一種。
  return view.kinds[0] ?? null;
}

/**
 * 「這顆模型的思考對照表」：先看對話測試，再看其他種類。
 *
 * 對照表記的是「四級各自要送什麼參數」，那是**端點＋模型**的屬性，不是哪一張考卷
 * 的一部分：同一顆模型在「基本測試」量到過，程式碼插槽拿去用是同一份東西。
 * 選 `chat` 優先只是因為它最常見（「基本測試」量完就落成 `chat`），其餘種類
 * 照插入順序取第一個有量到的那一刻。
 */
function anyKindCapabilityProfile(
  map: Record<string, { profile: Record<string, unknown>; at: number }>,
): { profile: Record<string, unknown>; at: number } | undefined {
  if (map.chat) return map.chat;
  for (const entry of Object.values(map)) if (entry) return entry;
  return undefined;
}

/** 四級思考的排序（畫面上的「關→低→中→高」）。 */
const BINDING_LEVEL_ORDER: Record<ReasoningLevel, number> = {
  none: 0,
  low: 1,
  medium: 2,
  high: 3,
};

/**
 * 挑模型用的候選清單（冠軍最前面，再來是判定好的、快的）。
 *
 * 排序刻意**不是**照時間：這一頁要回答的是「我現在該用哪一顆」，最近測過的那一顆
 * 不代表最好。冠軍 → 判定（適合→普通→不適用→沒判定）→ 速度 → 名稱，順序固定，
 * 同一份資料怎麼重整都一樣。
 *
 * **一列＝一顆模型的一級思考**（v2.11.8）：同一顆模型測過關／低／中各一輪，就有三
 * 列，各自帶著那一級的分數與速度。四級是四份不同的考卷，混成一顆只顯示「預設那一
 * 級」會讓另外三級的結果看不到；而使用者換思考等級重測，就是為了挑那一級。
 *
 * 排序以**模型**為單位：先比這一顆模型最好那一級的分數（同一顆的幾列才會排在一起，
 * 方便比較關／中／高的差別），再比模型名稱，同一顆裡面分數高的那一級在前。
 * 冠軍仍以「端點＋kind＋等級」為單位（`championKeysOf`），所以冠軍徽章可能出現在
 * 不是最上面的那一列 —— 它是那一級的第一名，不是整顆模型的第一名。
 */
export async function bindingModelChoices(
  store: PlatformStore,
  kind: ModelTestKind,
  /**
   * `anyKind: true` 時連「不是這個插槽的種類」的成績也算（備援候選用，v2.11.17）；
   * 預設只列測過 `kind` 的模型，綁定卡片的「適合嗎」就是照這個說法。
   */
  options: { anyKind?: boolean } = {},
): Promise<BindingModelChoice[]> {
  const anyKind = options.anyKind === true;
  const profiles = await modelProfiles(store);
  const champions = championKeysOf(profiles);
  const { metric, lowerIsBetter } = kindSpeedOf(kind);
  const rank: Record<ModelTestVerdict, number> = { good: 0, fair: 1, poor: 2, unknown: 3 };
  const choices: BindingModelChoice[] = [];
  for (const profile of profiles) {
    // 能力 profile 是「這顆模型」的（裡面不含思考等級）：這一級沒量到時，可以沿用
    // 同一顆模型別的等級量到的那一份。forConfig 只比端點／模型／額外參數，所以
    // 沿用是安全的 —— Cube 執行時也只認那三件。
    //
    // **也不限測試種類**（v2.11.16）：對照表是「端點＋模型」的屬性（四級各自要送
    // 哪個參數），不是某一張考卷的一部分。程式測試的題組沒有量推理能力那一步，
    // 但同一顆模型在「基本測試」量到過就是同一份東西；不跨種類沿用，程式碼插槽
    // 的每一列都會說「還沒量到對照表」，而對話插槽用同一顆模型卻調得動思考。
    const fallback =
      profile.capabilityProfiles[kind] ?? anyKindCapabilityProfile(profile.capabilityProfiles);
    for (const view of profile.levels) {
      // 這一級沒有可用的成績（例如只在「高」測過對話）：不列。
      const evidence = evidenceKindOf(view, kind, anyKind);
      if (evidence === null) continue;
      const info = view.latest[evidence];
      const speed = view.kindSpeeds[evidence];
      const own = view.capabilityProfiles[evidence];
      const stored = own ?? fallback;
      choices.push({
        baseUrl: profile.baseUrl,
        model: profile.model,
        reasoning: view.level,
        verdict: info?.verdict ?? "unknown",
        points: view.kindPoints[evidence] ?? null,
        score: info?.score ?? null,
        total: info?.total ?? null,
        champion: champions.has(
          championKeyOf(profile.baseUrl, evidence, profile.model, view.level),
        ),
        stale: view.kindStale[evidence] === true,
        tokensPerSecond: speed?.tokensPerSecond ?? null,
        medianMs: speed?.medianMs ?? null,
        testedAt: info?.at ?? view.lastAt,
        capability: stored ? compactCapabilityProfile(stored.profile) : null,
        // 那一輪用的額外請求參數：挑了它要一起填回表單，不然 `forConfig` 對不上、
        // 這份能力結果就不算數（Cube 只認一模一樣的 extraBody）。
        extraBody: stored ? extraBodyOf(stored.profile) : null,
        evidenceKind: evidence,
      });
    }
  }
  // 每一顆模型最好那一級的分數：排序時整顆模型用它排，同一顆的幾列才不會被別顆
  // 拆開（`right.points - left.points` 只會在同一個模型內部用到）。
  const bestPoints = new Map<string, number>();
  const groupKey = (choice: BindingModelChoice): string => `${choice.baseUrl}\u0000${choice.model}`;
  for (const choice of choices) {
    const key = groupKey(choice);
    bestPoints.set(key, Math.max(bestPoints.get(key) ?? -1, choice.points ?? -1));
  }
  return choices.sort(
    (left, right) =>
      Number(right.champion) - Number(left.champion) ||
      // 目前題組的結果先排：舊題組分數再高，也不是同一份考卷（v2.01.24）。
      Number(left.stale) - Number(right.stale) ||
      (bestPoints.get(groupKey(right)) ?? -1) - (bestPoints.get(groupKey(left)) ?? -1) ||
      left.model.localeCompare(right.model) ||
      (right.points ?? -1) - (left.points ?? -1) ||
      rank[left.verdict] - rank[right.verdict] ||
      speedOrder(left, right, metric, lowerIsBetter) ||
      BINDING_LEVEL_ORDER[left.reasoning] - BINDING_LEVEL_ORDER[right.reasoning] ||
      left.baseUrl.localeCompare(right.baseUrl),
  );
}

/** 這份能力 profile 裡記的「額外請求參數」（沒有或壞掉就 `null`）。 */
function extraBodyOf(profile: Record<string, unknown> | undefined): Record<string, unknown> | null {
  const forConfig = profile?.forConfig;
  if (!forConfig || typeof forConfig !== "object" || Array.isArray(forConfig)) return null;
  const extraBody = (forConfig as Record<string, unknown>).extraBody;
  if (!extraBody || typeof extraBody !== "object" || Array.isArray(extraBody)) return null;
  return extraBody as Record<string, unknown>;
}

/** 速度排序（沒量到的排最後）；決策比中位耗時（越低越快），其餘比 tok/s。 */
function speedOrder(
  left: BindingModelChoice,
  right: BindingModelChoice,
  metric: "tokensPerSecond" | "medianMs",
  lowerIsBetter: boolean,
): number {
  const leftValue = metric === "medianMs" ? left.medianMs : left.tokensPerSecond;
  const rightValue = metric === "medianMs" ? right.medianMs : right.tokensPerSecond;
  if (leftValue === null && rightValue === null) return 0;
  if (leftValue === null) return 1;
  if (rightValue === null) return -1;
  return lowerIsBetter ? leftValue - rightValue : rightValue - leftValue;
}

/**
 * 綁定插槽時，模型清單上要標的東西（那一顆測過嗎、幾分、多快、是不是冠軍）。
 *
 * 為什麼綁定時要看這個：使用者正在挑「這台機器上最好的那顆」，可是端點列出來
 * 的清單只有名字 —— 名字完全看不出哪一顆跑得動、哪一顆最快。所以清單上的每一行
 * 都補上最近一次的結論，冠軍再標 🏆（v2.01.13）。
 */
export interface ModelHighlight {
  model: string;
  verdict: ModelTestVerdict;
  /** 0–100 的分數（品質＋速度，見 {@link modelScoreOf}）；畫面上顯示這個。 */
  points: number | null;
  score: number | null;
  total: number | null;
  tokensPerSecond: number | null;
  medianMs: number | null;
  champion: boolean;
  /** 這一輪是舊題組（題目改過）；綁定清單照實標，不假裝能跟新題組比。 */
  stale: boolean;
}

/** 這顆模型在「這個端點、這種測試」上的亮點；沒測過就沒有它。 */
export async function modelHighlights(
  store: PlatformStore,
  input: { baseUrl: string; kind: ModelTestKind },
): Promise<Map<string, ModelHighlight>> {
  const baseUrl = normalizeBaseUrl(input.baseUrl);
  const profiles = (await modelProfiles(store)).filter((profile) => profile.baseUrl === baseUrl);
  const champions = championKeysOf(profiles);
  const highlights = new Map<string, ModelHighlight>();
  for (const profile of profiles) {
    // 只認「這個插槽要的那種測試」：在 AI 插槽的模型清單上，只測過翻譯的模型
    // 不該被說成「測過、1/6」。
    if (!profile.kinds.includes(input.kind)) continue;
    const info = profile.latest[input.kind];
    const speed = profile.kindSpeeds[input.kind];
    highlights.set(profile.model, {
      model: profile.model,
      verdict: info?.verdict ?? "unknown",
      points: profile.kindPoints[input.kind] ?? null,
      score: info?.score ?? null,
      total: info?.total ?? null,
      tokensPerSecond: speed?.tokensPerSecond ?? null,
      medianMs: speed?.medianMs ?? null,
      champion: champions.has(championKeyOf(baseUrl, input.kind, profile.model)),
      stale: profile.kindStale[input.kind] === true,
    });
  }
  return highlights;
}

/**
 * 冠軍的數字（畫面／清單上的補充說明）。
 *
 * 決策是秒數（中位耗時），其餘是每秒幾個 token —— 兩種單位不同，不能只印數字。
 */
export function modelSpeedText(kind: ModelTestKind, speed: ModelKindSpeed | null | undefined): string {
  if (!speed) return "";
  const value = speed[kindSpeedOf(kind).metric];
  if (value === null) return "";
  return kindSpeedOf(kind).metric === "medianMs"
    ? `${(value / 1000).toFixed(1)}s/題`
    : `${value.toFixed(1)} tok/s`;
}

/**
 * 模型清單上的一行字（`<select>` 只能是純文字，所以標記只能用符號）。
 *
 * 🏆＝這個端點上這種測試最快、✅＝適合、⚠️＝普通、⛔＝不適用；沒測過就只印名字
 * （不寫「沒測過」：清單一長，每一行都多三個字反而看不到有測過的那些）。
 */
export function modelOptionLabel(
  value: string,
  highlight: ModelHighlight | undefined,
  kind: ModelTestKind,
): string {
  if (!highlight) return value;
  const score =
    highlight.score !== null && highlight.total !== null ? `${highlight.score}/${highlight.total}` : "";
  const mark = highlight.champion
    ? "🏆 "
    : highlight.verdict === "good"
      ? "✅ "
      : highlight.verdict === "fair"
        ? "⚠️ "
        : highlight.verdict === "poor"
          ? "⛔ "
          : "";
  const speed = highlight.champion
    ? modelSpeedText(kind, {
        tokensPerSecond: highlight.tokensPerSecond,
        medianMs: highlight.medianMs,
      })
    : "";
  // 不同題組照實標：這一輪的分數跟目前題組不是同一份考卷，不能拿它排序。
  const stale = highlight.stale ? "不同題組" : "";
  const tail = [score, speed, stale].filter(Boolean).join(" · ");
  return `${mark}${value}${tail ? ` · ${tail}` : ""}`;
}

/**
 * 插槽 → 這一頁挑模型時要比的測試種類（綁定頁的模型清單標記用）。
 *
 * `agent` 插槽的模型是用 agent 題測的（不是對話題）：拿對話的冠軍去標它，等於
 * 用另一套題目的成績推薦模型。
 *
 * 翻譯（`translation`）與程式碼（`coder`）從 v2.11.12 起也在這裡：那兩顆 Cube 的
 * 「模型」欄跟 ai／embedding／systemone 一樣吃 `baseUrl`＋`model`。少了這一條，
 * 那兩頁只給一個空白輸入框 —— 使用者得自己打模型名稱，測過的成績也帶不回來。
 *
 * `coder` 從 v2.11.13 起對到 **`code`**（「程式測試」）：v2.11.12 時還沒有這種
 * 考卷，只能借用 chat 的成績；現在寫程式的模型有自己的五題（真的執行），挑選
 * 清單就不會把「聊天很會、寫程式很爛」的模型排在前面。既有 chat 紀錄仍然留著
 * （AI 插槽照用），只是不再進程式碼插槽的清單。
 *
 * 其餘沒有比模型的插槽回 `null`。
 */
export function modelTestKindOfSlot(slot: string): ModelTestKind | null {
  if (slot === "ai") return "chat";
  if (slot === "agent") return "agent";
  if (slot === "embedding") return "embedding";
  if (slot === "systemone") return "decision";
  if (slot === "translation") return "translation";
  if (slot === "coder") return "code";
  return null;
}

/** 單一模型在每一種 kind 上的最新結果（綁定頁的「上次測試」卡片用）。 */
export async function modelTestSummary(
  store: PlatformStore,
  input: { baseUrl: string; model: string },
): Promise<ModelTestRecord[]> {
  const baseUrl = normalizeBaseUrl(input.baseUrl);
  const model = normalizeModelName(input.model);
  if (!model) return [];
  const rows = await store.all<ModelTestRow>(
    `SELECT * FROM model_tests WHERE id IN (
       SELECT id FROM (
         SELECT id, ROW_NUMBER() OVER (PARTITION BY kind ORDER BY started_at DESC, rowid DESC) AS rn
         FROM model_tests WHERE base_url = ? AND model = ?
       ) WHERE rn = 1
     )`,
    baseUrl,
    model,
  );
  return rows.map(mapRow);
}

/**
 * 同一顆模型上次測試用的金鑰（解密後）。
 *
 * 只給「再測一次」用：頁面留空金鑰時沿用，不會顯示在 HTML 裡。找不到回 `null`。
 */
export async function previousApiKey(
  store: PlatformStore,
  masterKey: Buffer | Uint8Array,
  input: { baseUrl: string; model: string },
): Promise<string | null> {
  const row = await store.get<ModelTestRow>(
    `SELECT * FROM model_tests
      WHERE base_url = ? AND model = ? AND api_key_enc <> ''
      ORDER BY started_at DESC LIMIT 1`,
    normalizeBaseUrl(input.baseUrl),
    normalizeModelName(input.model),
  );
  if (!row) return null;
  try {
    return decryptSecret(row.api_key_enc, Buffer.from(masterKey));
  } catch {
    // 主金鑰換過就解不開：當作沒有，讓使用者重填。
    return null;
  }
}

/** 刪掉一列（整理用；只刪紀錄，不動任何設定）。 */
export async function deleteModelTest(store: PlatformStore, id: string): Promise<void> {
  await store.run("DELETE FROM model_tests WHERE id = ?", id);
}

/**
 * 刪掉畫像上一整張卡片：同一台端點上的同一顆模型的**全部**紀錄。
 *
 * 為什麼不是一列一列刪：畫像的一張卡是「端點＋模型」一組，底下是各思考等級
 * （關／低／中／高）乘上各種測試（chat／agent／embedding／decision）的好幾列。
 * 只刪最近那一列，卡片還在、分數換成下一份，使用者看到的是「按了刪除怎麼沒
 * 反應」—— 而畫面本來就沒有「單獨刪哪一級」的入口。
 *
 * 端點與模型名都先過跟寫入時同一套正規化，否則 `…/v1/` 與 `…/v1` 會被當成
 * 兩顆，刪了「下面那張卡」卻留下同名的另一組。
 *
 * @returns 刪掉幾列（0＝本來就沒有，訊息要講清楚，不要假裝刪了）。
 */
export async function deleteModelTestsFor(
  store: PlatformStore,
  input: { baseUrl: string; model: string },
): Promise<number> {
  const baseUrl = normalizeBaseUrl(input.baseUrl);
  const model = normalizeModelName(input.model);
  if (!model) return 0;
  const row = await store.get<{ n: number | null }>(
    "SELECT COUNT(*) AS n FROM model_tests WHERE base_url = ? AND model = ?",
    baseUrl,
    model,
  );
  await store.run("DELETE FROM model_tests WHERE base_url = ? AND model = ?", baseUrl, model);
  return Number(row?.n ?? 0);
}
