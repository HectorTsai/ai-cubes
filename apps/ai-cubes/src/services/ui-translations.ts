/**
 * 介面語言的執行期補丁（v2.11.26；預熱完成記號 v2.11.27）。
 *
 * ## 為什麼有這一層
 *
 * 內建三語（`zh-Hant`／`en`／`zh-Hans`）的出廠語言檔是靜態、版控的；但語言
 * 插槽可以新增語言，平台也會在版本升級後多出新 key。這些「當下還沒有譯文」的
 * 字串要能在使用時被翻譯，然後留下來 —— 這就是這裡管的兩份補丁，以及一次性
 * 預熱的完成記號：
 *
 * | 檔案 | 誰寫的 | 用途 |
 * | --- | --- | --- |
 * | `data/locales/<locale>.json` | 自動翻譯（背景） | 缺 key 時補進來，語言檔因此成長 |
 * | `data/locales/overrides/<locale>.json` | 後台管理員 | 人工覆寫，永遠優先、不被自動翻譯蓋掉 |
 * | `data/locales/.prewarmed.json` | 背景預熱 | 語言 → 完成時間（ISO）；有記錄就不再重跑一次性預熱 |
 *
 * **出廠語系檔不動、也不從這裡讀**。出廠檔是程式的一部分；補丁是「這台機器
 * 的狀態」，跟著資料目錄備份與升級。後台要改的是這一層，不是 repo 裡的 JSON。
 *
 * ## 讀不到檔案時
 *
 * 壞掉的補丁不該讓整個站台起不來：解析失敗就把原檔改名成 `.broken-<時間>`
 * 保留起來、記一行 log，然後當成空的。寫入是「先寫暫存檔、再 rename」的
 * 原子替換，避免寫到一半斷電留下半截 JSON。
 *
 * 這一層只做檔案與查表，不呼叫翻譯服務、不知道 `t()`；翻譯的排程在
 * `services/ui-translation-runtime.ts`，介面語言的查表順序在 `i18n.ts`。
 *
 * @module
 */

import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { normalizeLocale } from "@aicubes/shared";

type Catalog = Record<string, string>;

/**
 * 一次性預熱的完成記號。放在 `data/locales` 的隱藏檔，跟語言補丁一起備份，
 * 但不會被 `loadDir()` 當成一個語言檔（檔名開頭是點）。
 *
 * 值用完成時間的 ISO 字串：管理頁／log 要看「什麼時候預熱完的」不必再猜；沒有
 * 這個語言就代表還沒預熱過（或上次失敗，下次啟動再試）。
 */
const PREWARM_STATE_FILE = ".prewarmed.json";

let dataDir: string | null = null;
const autoCatalogs = new Map<string, Catalog>();
const manualCatalogs = new Map<string, Catalog>();
const prewarmed = new Map<string, string>();

function localesDir(): string | null {
  return dataDir ? join(dataDir, "locales") : null;
}

function manualDir(): string | null {
  return dataDir ? join(dataDir, "locales", "overrides") : null;
}

function canonicalLocale(tag: string): string | null {
  const normalized = normalizeLocale(tag);
  // 檔名只用正規寫法（`en.json`、`zh-Hans.json`），不收 `EN.json` —— 否則
  // `en` 與 `EN` 會是兩份目錄、兩個 key，查表時只能挑一份，另一份永遠不會生效。
  return normalized === tag ? normalized : null;
}

/** 讀一份「字串 → 字串」的 JSON；不是物件、或 JSON 壞掉時保留原檔並回空的。 */
function readStringMap(file: string, label: string): Catalog {
  if (!existsSync(file)) return {};
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("not a JSON object");
    }
    const out: Catalog = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      // 只收字串：空字串是合法的翻譯，所以不能用 `||` 過濾。
      if (typeof value === "string") out[key] = value;
    }
    return out;
  } catch (error) {
    const backup = `${file}.broken-${Date.now()}`;
    try {
      renameSync(file, backup);
    } catch {
      // 備份失敗（權限、檔案被佔用）也不該讓整個站台掛掉；原本的檔還在。
    }
    console.warn(
      `[i18n] ${label}壞掉，已忽略：${file}（${(error as Error).message}）` +
        (existsSync(backup) ? `；原檔備份為 ${backup}` : ""),
    );
    return {};
  }
}

function readCatalog(file: string): Catalog {
  return readStringMap(file, "介面語系補丁");
}

function loadDir(dir: string, target: Map<string, Catalog>): void {
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir)) {
    // `.prewarmed.json` 之類的控制檔不是語言檔。
    if (name.startsWith(".")) continue;
    if (!name.endsWith(".json")) continue;
    const tag = canonicalLocale(name.slice(0, -".json".length));
    if (!tag) {
      console.warn(`[i18n] 忽略不是語言碼的補丁檔名：${join(dir, name)}`);
      continue;
    }
    target.set(tag, readCatalog(join(dir, name)));
  }
}

function loadPrewarmed(): void {
  prewarmed.clear();
  const dir = localesDir();
  if (!dir) return;
  const file = join(dir, PREWARM_STATE_FILE);
  for (const [rawTag, at] of Object.entries(readStringMap(file, "介面語言預熱狀態"))) {
    const tag = canonicalLocale(rawTag);
    if (tag) prewarmed.set(tag, at);
  }
}

function writeCatalog(file: string, catalog: Catalog): void {
  const keys = Object.keys(catalog).sort();
  if (keys.length === 0) {
    if (existsSync(file)) rmSync(file, { force: true });
    return;
  }
  mkdirSync(dirname(file), { recursive: true });
  const sorted: Catalog = {};
  for (const key of keys) sorted[key] = catalog[key];
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    writeFileSync(temp, `${JSON.stringify(sorted, null, 2)}\n`, "utf8");
    renameSync(temp, file);
  } catch (error) {
    if (existsSync(temp)) {
      try {
        rmSync(temp, { force: true });
      } catch {
        // 清暫存失敗就留著；真正的錯是下面的寫入失敗。
      }
    }
    throw error;
  }
}

function setCatalog(
  catalogs: Map<string, Catalog>,
  targetDir: () => string | null,
  locale: string,
  key: string,
  value: string,
): void {
  const tag = canonicalLocale(locale);
  const dir = targetDir();
  if (!tag) throw new Error(`不是有效的介面語言：${locale}`);
  if (!dir || !dataDir) throw new Error("介面語系補丁目錄尚未設定");
  const catalog = { ...(catalogs.get(tag) ?? {}), [key]: value };
  writeCatalog(join(dir, `${tag}.json`), catalog);
  catalogs.set(tag, catalog);
}

function removeKey(
  catalogs: Map<string, Catalog>,
  targetDir: () => string | null,
  locale: string,
  key: string,
): void {
  const tag = canonicalLocale(locale);
  const dir = targetDir();
  if (!tag || !dir || !dataDir) return;
  const current = catalogs.get(tag);
  if (!current || !Object.prototype.hasOwnProperty.call(current, key)) return;
  const next = { ...current };
  delete next[key];
  writeCatalog(join(dir, `${tag}.json`), next);
  if (Object.keys(next).length === 0) catalogs.delete(tag);
  else catalogs.set(tag, next);
}

/**
 * 設定（或重新載入）補丁目錄。
 *
 * `createApp()` 與測試都會呼叫這支；傳 `null` 代表這個執行環境沒有資料目錄，
 * 補丁一律視為空。同一個目錄重複呼叫也要重新載入，否則刪掉的檔案還留在記憶體裡。
 */
export function configureUiTranslationStore(nextDataDir: string | null | undefined): void {
  dataDir = nextDataDir ? nextDataDir : null;
  autoCatalogs.clear();
  manualCatalogs.clear();
  prewarmed.clear();
  if (!dataDir) return;
  const autoDir = localesDir();
  const manualRoot = manualDir();
  if (autoDir) loadDir(autoDir, autoCatalogs);
  if (manualRoot) loadDir(manualRoot, manualCatalogs);
  loadPrewarmed();
}

/** `createApp()` 之外（測試、直接呼叫 route）也能確保補丁目錄已載入。 */
export function ensureUiTranslationStore(nextDataDir: string | null | undefined): void {
  if ((nextDataDir ? nextDataDir : null) !== dataDir) configureUiTranslationStore(nextDataDir);
}

/** 自動補丁（`data/locales/<locale>.json`）的一條；沒有就回 `undefined`。 */
export function getAutoUiTranslation(locale: string, key: string): string | undefined {
  const catalog = autoCatalogs.get(locale);
  return catalog && Object.prototype.hasOwnProperty.call(catalog, key) ? catalog[key] : undefined;
}

/** 人工覆寫（`data/locales/overrides/<locale>.json`）的一條；沒有就回 `undefined`。 */
export function getManualUiTranslation(locale: string, key: string): string | undefined {
  const catalog = manualCatalogs.get(locale);
  return catalog && Object.prototype.hasOwnProperty.call(catalog, key) ? catalog[key] : undefined;
}

/** 所有補丁（含人工）出現過的 key；管理頁用它補上「只有補丁才有」的 key。 */
export function allUiOverlayKeys(): string[] {
  const keys = new Set<string>();
  for (const catalog of [...autoCatalogs.values(), ...manualCatalogs.values()]) {
    for (const key of Object.keys(catalog)) keys.add(key);
  }
  return [...keys].sort();
}

/** 這個語言的補丁目前各幾條（管理頁用）。 */
export function uiOverlayCounts(locale: string): { auto: number; manual: number } {
  return {
    auto: Object.keys(autoCatalogs.get(locale) ?? {}).length,
    manual: Object.keys(manualCatalogs.get(locale) ?? {}).length,
  };
}

/** 有補丁的語言（含只有人工覆寫、沒有自動補丁的語言）。 */
export function uiOverlayLocales(): string[] {
  return [...new Set([...autoCatalogs.keys(), ...manualCatalogs.keys()])].sort();
}

/** 這個語言的完整補丁快照（測試與管理頁用；回傳複本）。 */
export function uiOverlaySnapshot(locale: string): { auto: Catalog; manual: Catalog } {
  return {
    auto: { ...(autoCatalogs.get(locale) ?? {}) },
    manual: { ...(manualCatalogs.get(locale) ?? {}) },
  };
}

/** 這個語言做過一次性預熱了嗎？有完成時間就是做過。 */
export function isUiLocalePrewarmed(locale: string): boolean {
  const tag = canonicalLocale(locale);
  return tag ? prewarmed.has(tag) : false;
}

/** 這個語言的預熱完成時間（ISO 字串）；沒做過回 `null`。 */
export function uiLocalePrewarmedAt(locale: string): string | null {
  const tag = canonicalLocale(locale);
  return tag ? (prewarmed.get(tag) ?? null) : null;
}

/**
 * 記下這個語言已完成一次性預熱。
 *
 * 只有真的把當下缺的 key 都送過一遍才呼叫；翻譯服務當下不可用時不要呼叫，
 * 否則下次啟動就不會再試，永遠補不起來。寫檔失敗會把記憶體狀態還原並 throw，
 * 讓呼叫端決定要不要記 log。
 */
export function markUiLocalePrewarmed(locale: string): void {
  const tag = canonicalLocale(locale);
  const dir = localesDir();
  if (!tag) throw new Error(`不是有效的介面語言：${locale}`);
  if (!dir || !dataDir) throw new Error("介面語系補丁目錄尚未設定");
  const previous = prewarmed.get(tag);
  prewarmed.set(tag, new Date().toISOString());
  try {
    writeCatalog(join(dir, PREWARM_STATE_FILE), Object.fromEntries(prewarmed));
  } catch (error) {
    if (previous === undefined) prewarmed.delete(tag);
    else prewarmed.set(tag, previous);
    throw error;
  }
}

/** 寫入一批自動翻譯。`entries` 會合併進既有補丁；空字串是合法譯文。 */
export function saveAutoUiTranslations(locale: string, entries: Catalog): void {
  const tag = canonicalLocale(locale);
  const dir = localesDir();
  if (!tag) throw new Error(`不是有效的介面語言：${locale}`);
  if (!dir || !dataDir) throw new Error("介面語系補丁目錄尚未設定");
  const incoming = Object.entries(entries).filter(([, value]) => typeof value === "string");
  if (incoming.length === 0) return;
  const next = { ...(autoCatalogs.get(tag) ?? {}), ...Object.fromEntries(incoming) };
  writeCatalog(join(dir, `${tag}.json`), next);
  autoCatalogs.set(tag, next);
}

/** 寫一筆人工覆寫（永遠優先於出廠與自動）。 */
export function saveManualUiTranslation(locale: string, key: string, value: string): void {
  if (!key) throw new Error("翻譯的 key 不能是空的");
  setCatalog(manualCatalogs, manualDir, locale, key, value);
}

/** 拿掉一筆人工覆寫；下面露出原來的出廠／自動譯文（或原文）。 */
export function removeManualUiTranslation(locale: string, key: string): void {
  if (!key) return;
  removeKey(manualCatalogs, manualDir, locale, key);
}

/** 現在補丁根目錄（管理頁顯示用）；沒有設定時回 `null`。 */
export function uiTranslationDataDir(): string | null {
  return dataDir;
}

/** 測試用：清空記憶體狀態，不刪磁碟上的檔案。 */
export function resetUiTranslationStoreForTests(): void {
  dataDir = null;
  autoCatalogs.clear();
  manualCatalogs.clear();
  prewarmed.clear();
}
