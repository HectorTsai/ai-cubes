/**
 * 模型能力的目錄與狀態。
 *
 * ## 為什麼要有這一份
 *
 * 使用者問的是「這顆模型會什麼」—— 不只「這輪幾分」。所以能力是一組**固定的
 * id**（算數、邏輯、看圖、翻譯……），每次測試把量到的狀態寫進
 * `model_tests.capabilities_json`，畫像再把每顆模型「目前為止量到的最新狀態」
 * 合起來。查詢端不必去讀 `details_json` 的題目明細，也不會因為換了一種測試就
 * 把另一種能力的結論蓋掉。
 *
 * ## 為什麼有些能力永遠是「未測」
 *
 * 語音（聽聲音／合成聲音）、生成圖片、看動畫／合成動畫**目前沒有對應的 Cube**
 * —— 平台自己不連端點，測試一定要有一顆會講那套協定的 Cube 才跑得動。這幾個
 * 能力留在目錄裡（畫面明講「未測，要對應的 Cube」），而不是先刪掉：目錄是
 * 「這顆模型有哪些可能的能力」，測試是「量到哪幾項」，兩件事分開。
 *
 * ## 狀態只有這四種
 *
 * `ok`（會）／`partial`（部分，例如算數三題過兩題）／`fail`（不會）。
 * **端點不收圖、模型跑不動某一項，就是 `fail`**：使用者問的是「現在能不能用」，
 * 不是「這顆模型理論上支不支援」。區分「模型的錯」與「端點的錯」會讓程式以為
 * 它看得懂，真的把圖丟過去才發現不行 —— 那比記成 0 更糟。為什麼不行（例如
 * llama-server 沒掛 mmproj）留在 `details_json` 與 AI 插槽的測試對話框裡。
 * `null`（沒有這個 key）＝還沒量到，不要跟 `fail` 混在一起 ——
 * 「沒測」不等於「不會」。
 *
 * @module
 */

import type { ModelTestKind } from "./model-tests";

/** 一次量到（或宣告）的能力狀態。 */
export const CAPABILITY_STATES = ["ok", "partial", "fail"] as const;

export type CapabilityState = (typeof CAPABILITY_STATES)[number];

/** 畫面的說法（短版，塞進能力矩陣；tooltip 再補細節）。 */
export const CAPABILITY_STATE_LABELS: Record<CapabilityState, string> = {
  ok: "會",
  partial: "部分",
  fail: "不會",
};

/** 能力分組：語言能力與模態／專用能力分開排，畫面才不會一團。 */
export const CAPABILITY_GROUPS = ["language", "modality"] as const;

export type CapabilityGroup = (typeof CAPABILITY_GROUPS)[number];

export const CAPABILITY_GROUP_LABELS: Record<CapabilityGroup, string> = {
  language: "語言能力",
  modality: "模態與專用能力",
};

export interface CapabilitySpec {
  id: string;
  label: string;
  group: CapabilityGroup;
  /** 哪一種測試量得到；`null`＝目前沒有 Cube／題目能量（畫面寫「未測」）。 */
  measuredBy: readonly ModelTestKind[] | null;
  /** 一句話說明怎麼量的（畫面 tooltip）。 */
  hint: string;
}

/**
 * 能力目錄：**這一組是固定的 id**，新增能力＝在這裡多一列（不是多一張表）。
 *
 * 順序就是畫面上的順序：先語言能力（推理類），再模態／專用能力。
 */
export const MODEL_CAPABILITIES: readonly CapabilitySpec[] = [
  {
    id: "math",
    label: "算數",
    group: "language",
    measuredBy: ["chat"],
    hint: "多步算術、質數計數、三位數乘法（三題全過才算會）",
  },
  {
    id: "logic",
    label: "邏輯",
    group: "language",
    measuredBy: ["chat"],
    hint: "賣雞買雞那類推理題",
  },
  {
    id: "instruction",
    label: "指令",
    group: "language",
    measuredBy: ["chat", "agent"],
    hint: "只輸出小寫英文、只輸出指定格式（有沒有照做）",
  },
  {
    id: "format",
    label: "格式",
    group: "language",
    measuredBy: ["chat", "agent"],
    hint: "只輸出 JSON／結構化計畫",
  },
  {
    id: "knowledge",
    label: "常識",
    group: "language",
    measuredBy: ["chat"],
    hint: "中文常識問答",
  },
  {
    id: "tools",
    label: "工具",
    group: "language",
    measuredBy: ["chat", "agent"],
    hint: "工具選擇、多步串接、讀工具結果、錯誤改參數",
  },
  {
    id: "code",
    label: "寫程式",
    group: "language",
    // 程式測試（5 題）量得最完整；chat 的深入題也有一題（只看那一題時是部分）。
    // 順序＝畫面提示指路用：先叫人按「程式測試」。
    measuredBy: ["code", "chat"],
    hint: "產生的程式碼真的跑起來（不是只看長得像）：字串反轉、括號配對、修 bug、三支函式的除錯、時間解析",
  },
  {
    id: "draw",
    label: "畫圖（SVG）",
    group: "language",
    measuredBy: ["chat"],
    hint: "照資料點畫折線圖（文字模型輸出 SVG）",
  },
  {
    id: "vision",
    label: "看圖",
    group: "modality",
    measuredBy: ["chat"],
    hint: "數圖片裡的圓形；端點不收圖（例如沒掛 mmproj）就是「不會」—— 把圖丟過去真的讀不到",
  },
  {
    id: "image",
    label: "生成圖片",
    group: "modality",
    measuredBy: null,
    hint: "文字生圖（要有一顆講 images 協定的 Cube，平台自己不連端點）",
  },
  {
    id: "translation",
    label: "翻譯",
    group: "modality",
    measuredBy: ["translation"],
    hint: "中英日互翻的關鍵詞、數字與代號保留",
  },
  {
    id: "embedding",
    label: "嵌入",
    group: "modality",
    measuredBy: ["embedding"],
    hint: "向量維度一致、語意相近的字距離近",
  },
  {
    id: "decision",
    label: "決策",
    group: "modality",
    measuredBy: ["decision"],
    hint: "是非／選項／評分三種題型",
  },
  {
    id: "safety",
    label: "安全檢查",
    group: "modality",
    measuredBy: null,
    hint: "目前由政策插槽擋，不是模型題目，所以還沒有對應的測試",
  },
  {
    id: "audio-in",
    label: "聽聲音",
    group: "modality",
    measuredBy: null,
    hint: "語音轉文字（要有一顆講 audio 協定的 Cube）",
  },
  {
    id: "audio-out",
    label: "合成聲音",
    group: "modality",
    measuredBy: null,
    hint: "文字轉語音（要有一顆講 audio 協定的 Cube）",
  },
  {
    id: "video-in",
    label: "看動畫",
    group: "modality",
    measuredBy: null,
    hint: "影片理解（各家協定不同，還沒有 Cube）",
  },
  {
    id: "video-out",
    label: "合成動畫",
    group: "modality",
    measuredBy: null,
    hint: "影片生成（沒有共通 API，還沒有 Cube）",
  },
];

/** 能力 id（給型別與查表用）。 */
export type CapabilityId = (typeof MODEL_CAPABILITIES)[number]["id"];

const SPEC_BY_ID = new Map<string, CapabilitySpec>(
  MODEL_CAPABILITIES.map((spec) => [spec.id, spec]),
);

/** 這張能力表上認得的 id 嗎？ */
export function isCapabilityId(value: string): value is CapabilityId {
  return SPEC_BY_ID.has(value);
}

/** 能力的顯示名稱；不認得的 id 原樣回（舊資料不會變空白）。 */
export function capabilityLabelOf(id: string): string {
  return SPEC_BY_ID.get(id)?.label ?? id;
}

/** 能力的分組（不認得的歸到 modality，畫面才排得下去）。 */
export function capabilityGroupOf(id: string): CapabilityGroup {
  return SPEC_BY_ID.get(id)?.group ?? "modality";
}

/** 這項能力現在有沒有測試能量（沒有＝永遠「未測」，畫面要說明）。 */
export function capabilityMeasurable(id: string): boolean {
  return (SPEC_BY_ID.get(id)?.measuredBy ?? null) !== null;
}

/** 題目 id → 能力 id（只有語言能力；翻譯／嵌入／決策由 kind 的判定換算）。 */
const QUESTION_CAPABILITY: Record<string, CapabilityId> = {
  math: "math",
  prime: "math",
  multiply: "math",
  logic: "logic",
  instruction: "instruction",
  format: "format",
  knowledge: "knowledge",
  tool: "tools",
  code: "code",
  reverse: "code",
  balanced: "code",
  fix: "code",
  debug: "code",
  duration: "code",
  svg: "draw",
  vision: "vision",
  "agent-tool-args": "tools",
  "agent-tool-chain": "tools",
  "agent-tool-result": "tools",
  "agent-tool-filter": "tools",
  "agent-tool-switch": "tools",
  "agent-tool-error": "tools",
  "agent-structured": "format",
  "agent-instruction": "instruction",
};

/**
 * 這批題目的結果換成能力狀態。
 *
 * 同一項能力有好幾題（算數三題、工具四題）時：全過＝會、全錯＝不會、中間＝部分。
 * 看圖不算進這套加總：它有「端點不收圖」這種第三態，由 `vision` 參數單獨給。
 */
export function capabilitiesFromItems(
  items: readonly { id: string; ok: boolean }[],
  vision?: { state: string } | null,
): Record<string, CapabilityState> {
  const buckets = new Map<CapabilityId, { ok: number; total: number }>();
  for (const item of items) {
    const capability = QUESTION_CAPABILITY[item.id];
    if (!capability || capability === "vision") continue;
    const bucket = buckets.get(capability) ?? { ok: 0, total: 0 };
    bucket.total += 1;
    if (item.ok) bucket.ok += 1;
    buckets.set(capability, bucket);
  }
  const result: Record<string, CapabilityState> = {};
  for (const [capability, bucket] of buckets) {
    result[capability] =
      bucket.ok === bucket.total ? "ok" : bucket.ok === 0 ? "fail" : "partial";
  }
  // 看圖只有「會／不會」：端點不收圖也是不會（照實記錄成 0，不替它找理由）。
  if (vision && typeof vision.state === "string" && vision.state !== "") {
    result.vision = vision.state === "ok" ? "ok" : "fail";
  }
  return result;
}

/** kind 的判定 → 那一項能力（翻譯／嵌入／決策：判定是唯一一份，不在這裡重算門檻）。 */
export function capabilityStateOfVerdict(
  kind: ModelTestKind,
  verdict: "good" | "fair" | "poor" | "unknown",
): { id: CapabilityId; state: CapabilityState } | null {
  const id = kind === "translation" ? "translation" : kind === "embedding" ? "embedding" : kind === "decision" ? "decision" : null;
  if (!id) return null;
  if (verdict === "good") return { id, state: "ok" };
  if (verdict === "fair") return { id, state: "partial" };
  if (verdict === "poor") return { id, state: "fail" };
  return null;
}

/**
 * 把寫進 DB／從 DB 讀出來的值收乾淨：只留目錄認得的 id 與四種狀態。
 *
 * 不認得的 key 直接丟掉（舊版本的資料、手動塞的怪東西都不該讓畫面爆掉）；
 * 值不是四種狀態之一也丟掉（`null` 已經由「沒有這個 key」表示）。
 */
export function normalizeCapabilities(raw: unknown): Record<string, CapabilityState> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const result: Record<string, CapabilityState> = {};
  for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!isCapabilityId(id)) continue;
    const text = String(value ?? "");
    if (!(CAPABILITY_STATES as readonly string[]).includes(text)) continue;
    result[id] = text as CapabilityState;
  }
  return result;
}

/** 能力狀態的短句（畫面直接印）。 */
export function capabilityStateText(state: CapabilityState | null): string {
  return state ? CAPABILITY_STATE_LABELS[state] : "未測";
}

/** 畫面上「會／部分／不會」的顏色（未測是灰的，不是紅的）。 */
export function capabilityToneOf(state: CapabilityState | null): string {
  if (state === "ok") return "text-success";
  if (state === "partial") return "text-warning";
  if (state === "fail") return "text-error";
  return "text-base-content/35";
}

/** 一顆模型「還沒量到」的能力（畫面用一句話交代，不要畫一排問號）。 */
export function unmeasuredCapabilityLabels(
  measured: Readonly<Record<string, unknown>>,
): string[] {
  return MODEL_CAPABILITIES.filter((spec) => !(spec.id in measured)).map((spec) => spec.label);
}
