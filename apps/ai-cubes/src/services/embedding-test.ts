/**
 * 嵌入模型的測試：向量維度、語意距離、速度。
 *
 * ## 為什麼不能只「呼叫成功就好」
 *
 * `probe()` 只證明「端點通、金鑰對、模型名沒錯」。嵌入模型真正會騙人的地方是
 * **維度**與**語意**：
 *
 * - 設定裡寫 1024 維、端點回 768 維時，向量索引不會報錯，只會「查不到東西」；
 * - 換了一顆「有回向量、但向量沒有語意」的模型（例如把每一句都壓成同一個方向），
 *   檢索永遠只回同幾筆，而平台看到的只有「建索引成功」。
 *
 * 所以這裡量三件事：
 *
 * | 步驟 | 量什麼 | 為什麼 |
 * | --- | --- | --- |
 * | 暖機 | 送一句 `ping` | 第一次呼叫要載入權重，不列入判定 |
 * | 向量維度 | 一次送 6 句，檢查每筆都是同一個維度、沒有 NaN | 維度不一致＝索引壞掉，不是慢 |
 * | 語意排序 | 「貓」對「貓咪」的相似度要高於「貓」對「汽車」 | 向量要是**有語意**的 |
 *
 * 語意只檢查方向（相近 vs 無關），不檢查絕對數值：不同模型的餘弦值分佈差很多，
 * 拿固定門檻去判「0.8 以上才算像」會把好模型判成壞模型。
 *
 * @module
 */

import { loadCubeModule } from "@aicubes/cube-loader";
import type { CubeModule } from "@aicubes/cube-sdk";
import type { InstallationView } from "@aicubes/kernel";
import type { Deps } from "../config";
import { decodeCubeSettings } from "./cube-runtime";

/** 測試步驟：暖機不算判定，另外兩步各是一組檢查。 */
export const EMBEDDING_TEST_STEPS = ["warmup", "dimension", "quality"] as const;

export type EmbeddingTestStep = (typeof EMBEDDING_TEST_STEPS)[number];

export const EMBEDDING_TEST_STEP_LABELS: Record<EmbeddingTestStep, string> = {
  warmup: "暖機",
  dimension: "向量維度",
  quality: "語意排序",
};

export const EMBEDDING_TEST_STEP_HINTS: Record<EmbeddingTestStep, string> = {
  warmup: "送一句話確認模型載得起來（可能要載入權重），不列入判定",
  dimension: "一次送 6 句，檢查每一筆都是同一個維度、沒有空向量或 NaN",
  quality: "相近詞的相似度要高於無關詞（貓／貓咪 vs 貓／汽車），只比大小、不比絕對值",
};

/** 一次檢查的結果（畫面一列）。 */
export interface EmbeddingCheck {
  id: string;
  label: string;
  ok: boolean;
  /** 給人看的數字或原因（例：「0.91 > 0.23」）。 */
  detail?: string;
}

/** 一步的結果（一步一個回應，前端依序串起來）。 */
export interface EmbeddingTestOutcome {
  ok: boolean;
  step: EmbeddingTestStep;
  label: string;
  ms: number;
  message: string;
  /** 端點回報的維度（`dimension` 那一步量到之後，`quality` 也用同一批向量）。 */
  dim?: number;
  score?: number;
  total?: number;
  checks?: EmbeddingCheck[];
  /** 每秒處理幾句（暖機不算；只有 `dimension` 那一步有值）。 */
  textsPerSecond?: number;
}

/** cube 實例上我們會用到的方法（插槽 API 的方法名＝路由最後一段）。 */
interface EmbeddingInstance {
  embed?: (request: { texts: string[]; signal?: AbortSignal }) => Promise<{
    vectors?: unknown;
    model?: unknown;
    dim?: unknown;
  }>;
  close?: () => unknown;
}

/** 這個安裝提供的 cube 有沒有宣告 `embedding.provider`（畫面決定要不要畫測試）。 */
export function embeddingTestSupported(installation: InstallationView): boolean {
  const provides = installation.version.manifest.provides ?? [];
  return provides.some((item) => item.capability === "embedding.provider");
}

/** 餘弦相似度（兩向量都非空、同維度時才算得出來；其餘回 0）。 */
export function cosineSimilarity(left: readonly number[], right: readonly number[]): number {
  if (left.length === 0 || left.length !== right.length) return 0;
  let dot = 0;
  let leftNorm = 0;
  let rightNorm = 0;
  for (let index = 0; index < left.length; index += 1) {
    const a = left[index] ?? 0;
    const b = right[index] ?? 0;
    dot += a * b;
    leftNorm += a * a;
    rightNorm += b * b;
  }
  if (leftNorm === 0 || rightNorm === 0) return 0;
  return dot / (Math.sqrt(leftNorm) * Math.sqrt(rightNorm));
}

/**
 * 語意檢查用的六句話。
 *
 * `dimension` 與 `quality` 各送一次（畫面要一步一步回報），但送的是同一組字：
 * 比對用自己那一批向量，不同步驟之間的數值才不會互相干擾。
 */
const SENTENCES = ["貓", "貓咪", "汽車", "下雨", "天氣", "股票"] as const;

/**
 * 三組「相近 vs 無關」。
 *
 * 這三組刻意選不同領域（動物、天氣、財經）：只靠一組很容易被「模型剛好把
 * 這幾個字放在同一區」騙過去。
 */
const SIMILARITY_PAIRS = [
  { close: [0, 1], far: [0, 2], label: "貓↔貓咪 要比 貓↔汽車 近" },
  { close: [3, 4], far: [3, 5], label: "下雨↔天氣 要比 下雨↔股票 近" },
  { close: [1, 2], far: [1, 5], label: "貓咪↔汽車 要比 貓咪↔股票 近" },
] as const;

function timeoutOf(installation: InstallationView): number {
  const declared = Number(installation.version.manifest.limits?.timeoutMs ?? 0);
  if (!Number.isFinite(declared) || declared <= 0) return 30_000;
  return Math.min(declared, 30_000);
}

function messageOf(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  const text = String(error ?? "").trim();
  return text || "測試沒有回報原因";
}

function vectorsOf(value: unknown): number[][] {
  if (!Array.isArray(value)) return [];
  return value.map((vector) =>
    Array.isArray(vector) ? vector.map((item) => Number(item)) : [],
  );
}

/**
 * 兩向量「距離」是否真的分得開：相近的相似度必須**嚴格大於**無關的。
 *
 * 相等（模型把兩個字壓成同一方向）不算通過：那代表向量沒有分辨能力，而不是
 * 「這兩個詞很像」。
 */
function compareClose(simClose: number, simFar: number): boolean {
  return simClose > simFar;
}

async function embedTexts(
  instance: EmbeddingInstance,
  texts: string[],
  timeoutMs: number,
  label: string,
): Promise<{ vectors: number[][]; dim: number; ms: number }> {
  if (typeof instance.embed !== "function") {
    throw new Error("這顆 Cube 的實例沒有 embed()，不支援嵌入測試");
  }
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | null = null;
  const startedAt = Date.now();
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error(`超過 ${(timeoutMs / 1000).toFixed(0)} 秒沒有回應：${label} 太慢（或端點卡住）`));
    }, timeoutMs);
  });
  try {
    const raw = await Promise.race([
      instance.embed({ texts, signal: controller.signal }),
      timeout,
    ]);
    const vectors = vectorsOf(raw?.vectors);
    const dim = vectors[0]?.length ?? 0;
    return { vectors, dim, ms: Date.now() - startedAt };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * 跑一步嵌入測試。
 *
 * 與 AI／決策測試同一組原則：用**表單上的候選值**（`config`／`secrets`）、
 * 不寫資料庫、不改綁定；失敗一律回 `ok: false`，不丟例外。
 *
 * `dimension` 與 `quality` 分兩次請求是刻意的：畫面要一步一步說「現在在測什麼」，
 * 而且維度錯了要停在那裡（不用再花一次往返算語意）。
 */
export async function runEmbeddingTestStep(
  deps: Deps,
  installation: InstallationView,
  input: {
    config: Record<string, unknown>;
    secrets: Record<string, string>;
    step: EmbeddingTestStep;
  },
): Promise<EmbeddingTestOutcome> {
  const step = input.step;
  const label = EMBEDDING_TEST_STEP_LABELS[step];
  const timeoutMs = timeoutOf(installation);
  const startedAt = Date.now();
  let instance: EmbeddingInstance | null = null;
  try {
    const module: CubeModule = await loadCubeModule(deps.config.paths, installation.version);
    if (typeof module.create !== "function") {
      throw new Error("這顆 Cube 沒有匯出 create(ctx)，沒辦法執行嵌入測試");
    }
    const decoded = await decodeCubeSettings(deps, installation, module, {
      data: input.config,
      secrets: input.secrets,
    });
    instance = (await module.create({
      id: installation.version.cubeId,
      version: installation.version.version,
      config: decoded.config,
      secrets: decoded.secrets,
      log: (...args: unknown[]) => console.log(`[embedding-test:${step}]`, ...args),
    })) as EmbeddingInstance;

    if (step === "warmup") {
      const { ms } = await embedTexts(instance, ["ping"], timeoutMs, "暖機");
      return {
        ok: true,
        step,
        label,
        ms,
        message: `暖機完成：模型有回應（${(ms / 1000).toFixed(1)} 秒，不列入判定）`,
      };
    }

    const { vectors, dim, ms } = await embedTexts(instance, [...SENTENCES], timeoutMs, label);

    if (step === "dimension") {
      const checks: EmbeddingCheck[] = [];
      const sizes = vectors.map((vector) => vector.length);
      const consistent = sizes.length === SENTENCES.length && sizes.every((size) => size === dim) && dim > 0;
      const finite = vectors.every((vector) => vector.every((value) => Number.isFinite(value)));
      const nonZero = vectors.every((vector) => vector.some((value) => value !== 0));
      checks.push({
        id: "dim-consistent",
        label: `6 句都是同一個維度（${dim}）`,
        ok: consistent,
        detail: `回 ${sizes.length} 筆、維度 ${sizes.join("／") || "0"}`,
      });
      checks.push({
        id: "dim-finite",
        label: "沒有 NaN／Infinity",
        ok: finite,
      });
      checks.push({
        id: "dim-nonzero",
        label: "每一筆都不是零向量",
        ok: nonZero,
        detail: nonZero ? undefined : "零向量＝這個模型沒有真的算，索引會全部一樣",
      });
      const score = checks.filter((check) => check.ok).length;
      const seconds = Math.max(0.05, ms / 1000);
      return {
        ok: true,
        step,
        label,
        ms,
        dim,
        score,
        total: checks.length,
        checks,
        textsPerSecond: Number((SENTENCES.length / seconds).toFixed(2)),
        message:
          score === checks.length
            ? `維度 ${dim}、6 句 ${(ms / 1000).toFixed(2)} 秒（每秒 ${(SENTENCES.length / seconds).toFixed(2)} 句）`
            : `維度檢查有 ${checks.length - score} 項沒過（見明細）`,
      };
    }

    // quality：把這一步拿到的 6 個向量算餘弦，只看「相近有沒有比無關更近」。
    if (dim === 0) throw new Error("端點沒有回傳向量，無法比較語意");
    const checks: EmbeddingCheck[] = SIMILARITY_PAIRS.map((pair, index) => {
      const close = cosineSimilarity(vectors[pair.close[0]] ?? [], vectors[pair.close[1]] ?? []);
      const far = cosineSimilarity(vectors[pair.far[0]] ?? [], vectors[pair.far[1]] ?? []);
      return {
        id: `pair-${index}`,
        label: pair.label,
        ok: compareClose(close, far),
        detail: `相近 ${close.toFixed(3)} vs 無關 ${far.toFixed(3)}`,
      };
    });
    const score = checks.filter((check) => check.ok).length;
    return {
      ok: true,
      step,
      label,
      ms,
      dim,
      score,
      total: checks.length,
      checks,
      message:
        score === checks.length
          ? "語意分得開：相近詞的相似度都高於無關詞"
          : `有 ${checks.length - score} 組分不開：向量可能沒有語意，或模型不適合中文`,
    };
  } catch (error) {
    return { ok: false, step, label, ms: Date.now() - startedAt, message: messageOf(error) };
  } finally {
    try {
      await instance?.close?.();
    } catch {
      // 關不掉不影響結果。
    }
  }
}

/** 題庫的六句話（測試用：確認索引指到預期的字）。 */
export const EMBEDDING_TEST_SENTENCES = SENTENCES;
