/**
 * 翻譯插槽的執行期：**平台這一側**（界面的「渲染前」與擁有者的 App 都走這裡）。
 *
 * ## 為什麼這不是一顆工具
 *
 * 工具是模型自己決定何時呼叫的東西。但「這個畫面要用哪個語言」不是模型決定的：
 * 一次請求進來、語言就定了，然後每一條字串都要翻 —— 沒有迴圈、沒有判斷、沒有
 * 「下一步做什麼」。這種封閉輸出的東西在平台規劃書 §4.13 的分類裡屬於**前處理
 * 層也拿得到的能力**，跟 `db`／`store` 同一層。做成工具的話，模型不叫它就不翻，
 * 而模型根本不知道這一頁有哪些字串。
 *
 * ## 兩種呼叫端、一條路
 *
 * | 誰 | 走哪條 |
 * | --- | --- |
 * | 介面渲染（`views/*`） | {@link translateForDisplay}：失敗就用原文，不讓一頁因為翻譯掛掉變 500 |
 * | Cube（`requiresSlots: ["translation"]`） | {@link translateTexts}（`ctx.slots.translation`）：失敗就 throw，不假裝翻過了 |
 *
 * v8.66 之後沒有公開的翻譯端點（`POST /v1/translations` 已移除）：前端拿到的是
 * 平台翻好的畫面，不是一把能叫翻譯的鑰匙。
 *
 * ## 快取不是加速，是前提
 *
 * 介面要翻的多是**永遠不會變**的字串（插槽名稱、提示、市集條目）。每頁打一次
 * 翻譯 API 既慢又貴，而且那些字一秒翻十次會得到十個不同答案。所以：資料庫
 * `translations` 表（永久）＋ 行程內 memo（擋同一頁重複）。
 *
 * 快取主鍵含 **`engine`**：換一顆翻譯 Cube 之後，舊譯文不該繼續被端出去（換了
 * 引擎就是換了翻譯），但也不刪 —— 換回來還在。
 *
 * ## 沒綁插槽時
 *
 * 用內建的 Google（`services/google-translate.ts`，需 200+ 語言、實測可用），
 * 這是平台規劃書裡 `policy` 早就有的形狀：選配插槽有內建 fallback。**但只有
 * 「根本沒綁」才 fallback**：綁了卻載不起來一律 throw —— 不然「這顆 Cube 壞了」
 * 會變成「文字被悄悄送到外部服務」。
 *
 * @module
 */

import { createHash } from "node:crypto";
import { getSetting } from "@aicubes/kernel";
import type { PlatformStore } from "@aicubes/kernel";
import {
  PLATFORM_SETTING_KEYS,
  TRANSLATION_SLOT_API_VERSION,
  normalizeLocale,
} from "@aicubes/shared";
import type { Deps } from "../config";
import { translateText } from "./google-translate";
import { loadSlotCube } from "./slot-cube";

/** 插槽 key。跟 `cubes/resources/official/slot.translation.json` 的 `key` 是同一個字。 */
export const TRANSLATION_SLOT = "translation";

/** 一次送進 Cube 的上限。一批字串＝一次往返；太多就是一顆 Cube 要跑很久。 */
const MAX_TEXTS_PER_CALL = 64;

/** 單條字串的上限。超過就是拿翻譯當檔案轉檔，不是這個插槽的事。 */
const MAX_TEXT_LENGTH = 4_000;

/**
 * 一次請求最多幾條。
 *
 * 上限來自「參數個數」而不是「翻譯量」：快取查詢是 `IN (?,?,…)`，SQLite 的
 * 變數上限是 999。超過就在這裡擋下來，不要讓它變成一句 SQL error。
 */
const MAX_TEXTS_PER_REQUEST = 512;

/** 行程內 memo 的上限；超過就整個清掉（比逐筆淘汰便宜，這不是熱路徑）。 */
const MEMO_MAX = 2_048;

/** 沒有綁定時，內建 Google 的識別字。寫進快取的 `engine`，換引擎才會重翻。 */
const BUILTIN_ENGINE = "builtin:google";

/**
 * 翻譯這件事現在不可用（沒綁插槽、而且外部服務被關掉；或綁了但載不起來）。
 *
 * 呼叫端要分得出來「沒有翻譯」與「翻譯失敗」：前者是設定問題（去綁插槽或開
 * 設定），後者是暫時性錯誤（可以重試）。
 */
export class TranslationUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TranslationUnavailableError";
  }
}

/** 要翻的東西。`texts` 的順序與長度就是回應的順序與長度。 */
export interface TranslateTextsInput {
  texts: readonly string[];
  /** 目標語言（BCP-47）。 */
  to: string;
  /** 來源語言；不給就讓引擎自己判斷。 */
  from?: string;
}

/** 翻譯結果。`translations` 與 `texts` 一一對應（空白原樣回空白）。 */
export interface TranslateTextsResult {
  translations: string[];
  /** 這次是誰翻的：`slot:<cubeId>@<version>` 或 `builtin:google`。 */
  engine: string;
  /** 從資料庫快取拿到幾條（0 代表這次全部都是新翻的）。 */
  cached: number;
}

// ---------------------------------------------------------------------------
// 語言碼
// ---------------------------------------------------------------------------

// 實作搬到 `@aicubes/shared/locale`（站台設定、Cube manifest 的 `locales` 與這裡
// 都要用同一套判斷）。留在這個模組的是**對外名字**：`services/translation` 一直
// 是翻譯這件事的入口，呼叫端不必知道語言碼的程式碼住在哪個套件。
export { DEFAULT_LOCALE, normalizeLocale, negotiateLocale } from "@aicubes/shared";

// ---------------------------------------------------------------------------
// 引擎
// ---------------------------------------------------------------------------

/** 一次「把這批字串翻成這個語言」的動作；不管後面是哪一顆 Cube。 */
interface TranslationEngine {
  /** 寫進快取 `engine` 欄的識別字；換引擎＝換一組快取。 */
  id: string;
  translate(input: { texts: string[]; to: string; from?: string }): Promise<string[]>;
}

/** 外部服務開關（預設開，見 `PLATFORM_SETTING_KEYS.translationExternal`）。 */
export async function isExternalTranslationEnabled(store: PlatformStore): Promise<boolean> {
  return getSetting<boolean>(store, PLATFORM_SETTING_KEYS.translationExternal, true);
}

/**
 * 找出這次要用哪個引擎。
 *
 * **只有「沒有綁定」才走內建**。綁了但載不起來（版本壞掉、設定沒填完、契約
 * 不符）一律 throw：那顆 Cube 壞了是設定問題，把它當成「沒有翻譯」然後偷偷
 * 把使用者的文字送去 Google，是兩個錯誤疊在一起。
 */
async function resolveEngine(deps: Deps): Promise<TranslationEngine> {
  const handle = await loadSlotCube(deps, TRANSLATION_SLOT);
  if (handle) {
    const id = `slot:${handle.cubeId}@${handle.version}`;
    return {
      id,
      async translate(input) {
        const instance = handle.instance;
        if (typeof instance.translate !== "function") {
          throw new TranslationUnavailableError(
            `${handle.cubeId}@${handle.version} 沒有實作翻譯插槽 API：translate`,
          );
        }
        const raw = await instance.translate({
          texts: input.texts,
          to: input.to,
          ...(input.from ? { from: input.from } : {}),
        });
        return readTranslations(raw, input.texts.length);
      },
    };
  }

  return {
    id: BUILTIN_ENGINE,
    async translate(input) {
      // 開關擺在這裡而不是 `resolveEngine()`：**關掉的是「送出去」，不是「用快取」**。
      // 之前翻過的字已經在資料庫裡，端出去不讓任何資料離開這台機器；連快取都不給
      // 等於使用者一關開關，畫面就從譯文退回原文。
      if (!(await isExternalTranslationEnabled(deps.store))) {
        throw new TranslationUnavailableError(
          "沒有綁定翻譯插槽，而且設定頁的外部翻譯服務是關的。綁一顆翻譯插槽，或到 設定 → 站台 打開外部翻譯。",
        );
      }
      const out: string[] = [];
      // 內建這支一次只收一句（端點就是這樣），所以逐句排隊；它自己的併發上限
      // 與重試都在 `google-translate.ts` 裡，這裡不要再排一層。
      for (const text of input.texts) {
        const result = await translateText({
          text,
          target: input.to,
          ...(input.from ? { source: input.from } : {}),
        });
        out.push(result.text);
      }
      return out;
    },
  };
}

/** 把 Cube 的回應收成「長度對得上的字串陣列」；對不上就是那顆 Cube 壞了。 */
function readTranslations(raw: unknown, expected: number): string[] {
  const payload = raw as { translations?: unknown } | null;
  const list = payload?.translations;
  if (!Array.isArray(list) || list.some((item) => typeof item !== "string")) {
    throw new TranslationUnavailableError("翻譯插槽回傳的形狀不對（要有 translations: string[]）");
  }
  if (list.length !== expected) {
    throw new TranslationUnavailableError(
      `翻譯插槽回傳 ${list.length} 條，要求 ${expected} 條（要一一對應，不能漏、不能摘要）`,
    );
  }
  return list as string[];
}

// ---------------------------------------------------------------------------
// 快取
// ---------------------------------------------------------------------------

interface CachedRow {
  source_hash: string;
  translated_text: string;
}

const memo = new Map<string, string>();

function memoKey(engine: string, target: string, hash: string): string {
  return `${engine}\u0000${target}\u0000${hash}`;
}

function hashOf(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

async function readCache(
  store: PlatformStore,
  engine: string,
  target: string,
  hashes: string[],
): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  const missing: string[] = [];
  for (const hash of hashes) {
    const hit = memo.get(memoKey(engine, target, hash));
    if (hit !== undefined) found.set(hash, hit);
    else missing.push(hash);
  }
  if (missing.length === 0) return found;

  const placeholders = missing.map(() => "?").join(",");
  const rows = await store.all<CachedRow>(
    `SELECT source_hash, translated_text FROM translations
      WHERE engine = ? AND target = ? AND source_hash IN (${placeholders})`,
    engine,
    target,
    ...missing,
  );
  for (const row of rows) {
    found.set(row.source_hash, row.translated_text);
    if (memo.size >= MEMO_MAX) memo.clear();
    memo.set(memoKey(engine, target, row.source_hash), row.translated_text);
  }
  if (rows.length > 0) {
    await store.run(
      `UPDATE translations SET last_used_at = ?, hits = hits + 1
        WHERE engine = ? AND target = ? AND source_hash IN (${placeholders})`,
      Date.now(),
      engine,
      target,
      ...rows.map((row) => row.source_hash),
    );
  }
  return found;
}

async function writeCache(
  store: PlatformStore,
  engine: string,
  target: string,
  entries: { hash: string; source: string; translated: string }[],
): Promise<void> {
  const now = Date.now();
  for (const entry of entries) {
    // DELETE + INSERT 而不用 `ON CONFLICT`：理由跟 `setSetting()` 一樣 —— 那是
    // SQLite／PostgreSQL 語法，MariaDB 要寫另一種。系統庫目前是 SQLite，但
    // 「這張表只在某一種 driver 上寫得進去」不值得。
    await store.run(
      "DELETE FROM translations WHERE source_hash = ? AND target = ? AND engine = ?",
      entry.hash,
      target,
      engine,
    );
    await store.run(
      `INSERT INTO translations
         (source_hash, target, engine, source_text, translated_text, created_at, last_used_at, hits)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0)`,
      entry.hash,
      target,
      engine,
      entry.source,
      entry.translated,
      now,
      now,
    );
    if (memo.size >= MEMO_MAX) memo.clear();
    memo.set(memoKey(engine, target, entry.hash), entry.translated);
  }
}

/** 測試與「換引擎」用：把行程內 memo 清空（資料庫快取不動）。 */
export function clearTranslationMemo(): void {
  memo.clear();
}

// ---------------------------------------------------------------------------
// 對外
// ---------------------------------------------------------------------------

/**
 * 翻一批文字。
 *
 * 1. 空白字串原樣回空白（不算失敗，也不要浪費一次請求）。
 * 2. 同一次呼叫裡重複的字串只翻一次。
 * 3. 先查快取，只把沒翻過的送出去。
 * 4. 譯文寫回快取。
 *
 * **失敗就 throw**（`TranslationUnavailableError` 或 `TranslationError`）。
 * 界面要的是「翻不了就用原文」，那是 {@link translateForDisplay} 的事；這一支
 * 是給「翻譯本身就是這支服務的職責」的呼叫端（`translateForDisplay()` 與
 * `ctx.slots.translation`）用的 —— 回原文會讓呼叫端以為翻好了。v8.66 之後沒有
 * 公開的 `/v1/translations`，翻譯不對外。
 */
export async function translateTexts(
  deps: Deps,
  input: TranslateTextsInput,
): Promise<TranslateTextsResult> {
  const target = normalizeLocale(input.to);
  if (!target) throw new TranslationUnavailableError(`不是有效的語言碼：${input.to}`);

  const texts = input.texts.map((text) => String(text ?? ""));
  if (texts.length === 0) return { translations: [], engine: BUILTIN_ENGINE, cached: 0 };
  if (texts.length > MAX_TEXTS_PER_REQUEST) {
    throw new TranslationUnavailableError(
      `一次最多 ${MAX_TEXTS_PER_REQUEST} 條文字（收到 ${texts.length} 條），分批呼叫`,
    );
  }
  const tooLong = texts.find((text) => text.length > MAX_TEXT_LENGTH);
  if (tooLong) {
    throw new TranslationUnavailableError(`單條文字超過 ${MAX_TEXT_LENGTH} 字，這不是翻譯插槽的用途`);
  }

  const engine = await resolveEngine(deps);

  // 去重：同一次呼叫裡同一句只算一次（畫面上「確定」「取消」這種標籤會重複）。
  const unique: string[] = [];
  const indexOf = new Map<string, number>();
  for (const text of texts) {
    if (!text.trim() || indexOf.has(text)) continue;
    indexOf.set(text, unique.length);
    unique.push(text);
  }

  const hashes = unique.map(hashOf);
  const cachedRows = await readCache(deps.store, engine.id, target, hashes);

  const pending: { text: string; hash: string }[] = [];
  unique.forEach((text, index) => {
    if (!cachedRows.has(hashes[index])) pending.push({ text, hash: hashes[index] });
  });

  for (let start = 0; start < pending.length; start += MAX_TEXTS_PER_CALL) {
    const chunk = pending.slice(start, start + MAX_TEXTS_PER_CALL);
    const translated = await engine.translate({
      texts: chunk.map((entry) => entry.text),
      to: target,
      ...(input.from ? { from: input.from } : {}),
    });
    await writeCache(
      deps.store,
      engine.id,
      target,
      chunk.map((entry, index) => ({
        hash: entry.hash,
        source: entry.text,
        translated: translated[index],
      })),
    );
    chunk.forEach((entry, index) => cachedRows.set(entry.hash, translated[index]));
  }

  const result = texts.map((text) => {
    if (!text.trim()) return text;
    const index = indexOf.get(text);
    return index === undefined ? text : (cachedRows.get(hashes[index]) ?? text);
  });

  return {
    translations: result,
    engine: engine.id,
    cached: unique.length - pending.length,
  };
}

/**
 * 界面用的版本：**翻不了就把原文端出去**。
 *
 * 一頁不該因為翻譯服務掛掉變成 500 —— 使用者看到中文的按鈕比看到整個錯誤頁好。
 * 但這件事只能發生在「顯示」這一層：呼叫端拿到的東西不保證是譯文，所以資料
 * 不能靠它寫回（要寫回請用 {@link translateTexts}）。
 */
export async function translateForDisplay(
  deps: Deps,
  texts: readonly string[],
  to: string,
): Promise<string[]> {
  try {
    return (await translateTexts(deps, { texts, to })).translations;
  } catch (error) {
    console.warn("[translation] 翻譯失敗，顯示原文：", (error as Error).message);
    return texts.map((text) => String(text ?? ""));
  }
}

/**
 * 問目前的引擎翻得動哪些語言（語言選單用）。
 *
 * 內建 Google 這一側**不提供清單**：那 249 種語言的清單不在這支端點的回應裡，
 * 寫死一份就等於每隔一陣子要手動補。綁了有實作 `languages()` 的 Cube 就問它；
 * 沒有的話回 `null`，呼叫端要自己決定「不給選單」還是「自己準備一份」。
 */
export async function supportedTargets(deps: Deps): Promise<string[] | null> {
  const handle = await loadSlotCube(deps, TRANSLATION_SLOT);
  if (!handle || typeof handle.instance.languages !== "function") return null;
  try {
    const raw = (await handle.instance.languages({})) as { languages?: unknown } | null;
    const list = raw?.languages;
    if (!Array.isArray(list)) return null;
    const codes = list
      .map((item) => {
        if (typeof item === "string") return normalizeLocale(item);
        const code = (item as { code?: unknown })?.code;
        return typeof code === "string" ? normalizeLocale(code) : null;
      })
      .filter((code): code is string => Boolean(code));
    return codes.length > 0 ? codes : null;
  } catch (error) {
    console.warn("[translation] languages() 失敗：", (error as Error).message);
    return null;
  }
}

/** 插槽要求的 API 版本（畫設定頁、寫文件用）。 */
export const TRANSLATION_API_VERSION = TRANSLATION_SLOT_API_VERSION;
