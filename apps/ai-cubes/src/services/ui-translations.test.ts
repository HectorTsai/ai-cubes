/**
 * 介面語言補丁的檔案層（`data/locales` 與 `data/locales/overrides`）。
 *
 * 這裡只驗檔案讀寫與狀態，不碰 `t()` 與翻譯服務；查表順序在 `i18n.test.ts`，
 * 背景翻譯在 `ui-translation-runtime.test.ts`。
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "bun:test";
import {
  allUiOverlayKeys,
  configureUiTranslationStore,
  ensureUiTranslationStore,
  getAutoUiTranslation,
  getManualUiTranslation,
  isUiLocalePrewarmed,
  markUiLocalePrewarmed,
  removeManualUiTranslation,
  resetUiTranslationStoreForTests,
  saveAutoUiTranslations,
  saveManualUiTranslation,
  uiOverlayCounts,
  uiOverlayLocales,
  uiOverlaySnapshot,
  uiLocalePrewarmedAt,
  uiTranslationDataDir,
} from "./ui-translations";

let root: string | null = null;

function tempRoot(): string {
  root = mkdtempSync(join(tmpdir(), "aicubes-ui-translations-"));
  return root;
}

afterEach(() => {
  resetUiTranslationStoreForTests();
  if (root) rmSync(root, { recursive: true, force: true });
  root = null;
});

describe("自動補丁（data/locales/<locale>.json）", () => {
  test("寫入、合併、重新載入都讀得到；空字串是合法翻譯", () => {
    const dir = tempRoot();
    configureUiTranslationStore(dir);
    saveAutoUiTranslations("ja", { 擁有者: "オーナー", 個: "" });
    saveAutoUiTranslations("ja", { 總覽: "概要" });
    expect(getAutoUiTranslation("ja", "擁有者")).toBe("オーナー");
    expect(getAutoUiTranslation("ja", "個")).toBe("");
    expect(getAutoUiTranslation("ja", "總覽")).toBe("概要");
    expect(uiOverlayCounts("ja")).toEqual({ auto: 3, manual: 0 });

    // 重新載入同一份目錄，記憶體清掉後仍讀得回來。
    configureUiTranslationStore(dir);
    expect(getAutoUiTranslation("ja", "總覽")).toBe("概要");
    const file = join(dir, "locales", "ja.json");
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    expect(Object.keys(parsed)).toEqual(["個", "擁有者", "總覽"].sort());
  });

  test("補丁寫入會產生 data/locales/<locale>.json；不是語言碼的檔名會被忽略", () => {
    const dir = tempRoot();
    mkdirSync(join(dir, "locales"), { recursive: true });
    writeFileSync(join(dir, "locales", "EN.json"), JSON.stringify({ x: "y" }));
    configureUiTranslationStore(dir);
    expect(getAutoUiTranslation("en", "x")).toBeUndefined();
    expect(getAutoUiTranslation("EN", "x")).toBeUndefined();
    expect(uiTranslationDataDir()).toBe(dir);
  });

  test("壞掉的 JSON 會被備份成 .broken-*，不讓站台掛掉", () => {
    const dir = tempRoot();
    mkdirSync(join(dir, "locales"), { recursive: true });
    const file = join(dir, "locales", "ja.json");
    writeFileSync(file, "{ not json");
    configureUiTranslationStore(dir);
    expect(getAutoUiTranslation("ja", "擁有者")).toBeUndefined();
    const names = readdirSync(join(dir, "locales"));
    expect(names.some((name) => name.startsWith("ja.json.broken-"))).toBe(true);
    expect(existsSync(file)).toBe(false);
  });

  test("不是語言碼或空目錄：寫入失敗，不會留下半截檔", () => {
    const dir = tempRoot();
    configureUiTranslationStore(dir);
    expect(() => saveAutoUiTranslations("bad locale", { a: "b" })).toThrow();
    expect(() => saveAutoUiTranslations("ja", {})).not.toThrow();
    expect(getAutoUiTranslation("ja", "a")).toBeUndefined();
  });
});

describe("人工覆寫（data/locales/overrides/<locale>.json）", () => {
  test("人工層獨立寫檔；移除最後一條會把檔案刪掉", () => {
    const dir = tempRoot();
    configureUiTranslationStore(dir);
    saveManualUiTranslation("ja", "擁有者", "手動オーナー");
    expect(getManualUiTranslation("ja", "擁有者")).toBe("手動オーナー");
    expect(getAutoUiTranslation("ja", "擁有者")).toBeUndefined();
    const manualFile = join(dir, "locales", "overrides", "ja.json");
    expect(JSON.parse(readFileSync(manualFile, "utf8"))).toEqual({ 擁有者: "手動オーナー" });
    removeManualUiTranslation("ja", "擁有者");
    expect(getManualUiTranslation("ja", "擁有者")).toBeUndefined();
    expect(existsSync(manualFile)).toBe(false);
  });

  test("人工與自動可並存；快照與 key 清單看得到兩邊", () => {
    const dir = tempRoot();
    configureUiTranslationStore(dir);
    saveAutoUiTranslations("ja", { 擁有者: "オーナー", 總覽: "概要" });
    saveManualUiTranslation("ja", "擁有者", "手動オーナー");
    expect(uiOverlaySnapshot("ja")).toEqual({
      auto: { 擁有者: "オーナー", 總覽: "概要" },
      manual: { 擁有者: "手動オーナー" },
    });
    expect(uiOverlayLocales()).toEqual(["ja"]);
    expect(allUiOverlayKeys()).toEqual(["擁有者", "總覽"]);
  });

  test("ensureUiTranslationStore 只在目錄變動時重新載入", () => {
    const first = tempRoot();
    configureUiTranslationStore(first);
    saveAutoUiTranslations("ja", { 擁有者: "オーナー" });
    // 同一目錄：不清掉記憶體裡的內容。
    ensureUiTranslationStore(first);
    expect(getAutoUiTranslation("ja", "擁有者")).toBe("オーナー");
  });
});

describe("一次性預熱的完成記號（data/locales/.prewarmed.json）", () => {
  test("寫入完成時間；重新載入後仍讀得到，也不會被當成語言補丁", () => {
    const dir = tempRoot();
    configureUiTranslationStore(dir);
    expect(isUiLocalePrewarmed("ja")).toBe(false);
    expect(uiLocalePrewarmedAt("ja")).toBeNull();

    markUiLocalePrewarmed("ja");
    expect(isUiLocalePrewarmed("ja")).toBe(true);
    expect(uiLocalePrewarmedAt("ja")).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    const file = join(dir, "locales", ".prewarmed.json");
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
      ja: expect.any(String),
    });
    // 隱藏檔不是語言檔：不該長出一個叫 `.prewarmed` 的補丁語言。
    expect(uiOverlayLocales()).toEqual([]);
    expect(allUiOverlayKeys()).toEqual([]);

    configureUiTranslationStore(dir);
    expect(isUiLocalePrewarmed("ja")).toBe(true);
    expect(uiLocalePrewarmedAt("ja")).toBeTruthy();
  });

  test("壞掉的預熱狀態會被備份，不影響其他補丁", () => {
    const dir = tempRoot();
    mkdirSync(join(dir, "locales"), { recursive: true });
    writeFileSync(join(dir, "locales", ".prewarmed.json"), "{ not json");
    configureUiTranslationStore(dir);
    expect(isUiLocalePrewarmed("ja")).toBe(false);
    expect(
      readdirSync(join(dir, "locales")).some((name) => name.startsWith(".prewarmed.json.broken-")),
    ).toBe(true);
    saveAutoUiTranslations("ja", { 擁有者: "オーナー" });
    expect(getAutoUiTranslation("ja", "擁有者")).toBe("オーナー");
  });

  test("不是語言碼不能記完成", () => {
    const dir = tempRoot();
    configureUiTranslationStore(dir);
    expect(() => markUiLocalePrewarmed("bad locale")).toThrow();
    expect(isUiLocalePrewarmed("bad locale")).toBe(false);
  });
});
