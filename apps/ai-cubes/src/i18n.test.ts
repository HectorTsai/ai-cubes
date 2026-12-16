/**
 * 介面語言層的守門員。
 *
 * 這一份刻意不 mock：直接讀原始碼，抓出所有 `t()`／`__t()` 的 key 與模組層級的
 * 標籤字串，跟三份語言檔比對。多一個、少一個都會紅 —— 漏翻的按鈕在畫面上就是
 * 中文，而「兩千條裡少一條」用手動看是看不出來的。
 */
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { openStore } from "@aicubes/kernel";
import * as ts from "typescript";
import en from "./locales/en.json";
import zhHans from "./locales/zh-Hans.json";
import zhHant from "./locales/zh-Hant.json";
import clientKeys from "./locales/client-keys.json";
import {
  allUiKeys,
  availableUiLocales,
  clientI18nSource,
  currentLocale,
  resolveRequestLocale,
  runWithLocale,
  setMissingUiKeyHandler,
  t,
  uiLocaleName,
} from "./i18n";
import { localeMiddleware } from "./middleware/locale";
import type { AppEnv } from "./middleware/session";
import {
  currentPlatformSettings,
  loadPlatformSettings,
  resetPlatformSettingsForTests,
  savePlatformSettings,
} from "./services/platform-settings";
import {
  configureUiTranslationStore,
  saveAutoUiTranslations,
  saveManualUiTranslation,
  removeManualUiTranslation,
} from "./services/ui-translations";
import { resetUiTranslationRuntimeForTests } from "./services/ui-translation-runtime";
import { layout } from "./views/layout";
import { landingPage } from "./views/public";
import { setupPage } from "./views/setup";

type Catalog = Record<string, string>;
const CJK = /[\u3400-\u9fff\u3000-\u303f\uff00-\uffef]/;
const SRC_ROOT = import.meta.dir;

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...sourceFiles(full));
    else if (name.endsWith(".ts") && !name.endsWith(".test.ts") && name !== "i18n.ts") {
      out.push(full);
    }
  }
  return out;
}

function isTopLevelVarDecl(node: ts.Node): boolean {
  return (
    ts.isVariableDeclaration(node) &&
    node.parent &&
    ts.isVariableDeclarationList(node.parent) &&
    node.parent.parent &&
    ts.isVariableStatement(node.parent.parent) &&
    node.parent.parent.parent &&
    ts.isSourceFile(node.parent.parent.parent)
  );
}

/** 直接寫在模組層級 initializer 裡的字串（例如 `const LABELS = { x: "中文" }`）。 */
function isModuleLoad(node: ts.Node): boolean {
  let current: ts.Node | undefined = node.parent;
  while (current && !ts.isSourceFile(current)) {
    if (ts.isFunctionLike(current)) return false;
    if (isTopLevelVarDecl(current)) return true;
    current = current.parent;
  }
  return false;
}

function clientKeysInText(text: string): { key: string; raw: string }[] {
  const found: { key: string; raw: string }[] = [];
  const re = /__t\("((?:[^"\\]|\\.)*)"\)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text))) {
    try {
      found.push({ key: JSON.parse(`"${match[1]}"`) as string, raw: match[1] });
    } catch {
      // 不是合法的 JSON 字串就不猜；下面的測試會顯示差異。
    }
  }
  return found;
}

/**
 * 從原始碼抓出所有介面字串 key。
 *
 * - 真正的 `t("…")` 呼叫（AST）→ server keys。
 * - 模組層級的 CJK 字串（`t(LABELS[mode])` 的來源）→ 也算 server keys。
 * - 內嵌 script 裡的 `__t("…")`：那是字串內容，AST 看不到；用 TS 編譯後的
 *   cooked 文字再找一次 → client keys。
 */
function keysFromSource(): { server: Set<string>; client: Set<string> } {
  const server = new Set<string>();
  const client = new Set<string>();
  for (const file of sourceFiles(SRC_ROOT)) {
    const source = readFileSync(file, "utf8");
    const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
    const importPaths = sf.statements
      .filter(ts.isImportDeclaration)
      .map((decl) => (decl.moduleSpecifier as ts.StringLiteral).text);
    if (!importPaths.some((p) => p === "../i18n" || p === "./i18n")) continue;

    function visit(node: ts.Node): void {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
        if (node.expression.text === "t") {
          const arg = node.arguments[0];
          if (arg && (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg))) {
            server.add(arg.text);
          }
        }
      }
      if (
        ts.isStringLiteral(node) &&
        CJK.test(node.text) &&
        isModuleLoad(node)
      ) {
        server.add(node.text);
      }
      // 檢查 cooked 字串內容：__t("…") 是內嵌 script 的字串，不是 TS 的呼叫。
      if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
        for (const hit of clientKeysInText(node.text)) client.add(hit.key);
      }
      if (
        node.kind === ts.SyntaxKind.TemplateHead ||
        node.kind === ts.SyntaxKind.TemplateMiddle ||
        node.kind === ts.SyntaxKind.TemplateTail
      ) {
        for (const hit of clientKeysInText((node as unknown as { text: string }).text)) client.add(hit.key);
      }
      ts.forEachChild(node, visit);
    }
    visit(sf);
  }
  return { server, client };
}

function expectSameKeys(actual: Catalog, expected: Set<string>, label: string) {
  const missing = [...expected].filter((key) => !(key in actual)).sort();
  const extra = Object.keys(actual).filter((key) => !expected.has(key)).sort();
  if (missing.length || extra.length) {
    throw new Error(
      `${label} 不一致：缺少 ${missing.length} 個 ${JSON.stringify(missing.slice(0, 5))}，` +
        `多出 ${extra.length} 個 ${JSON.stringify(extra.slice(0, 5))}`,
    );
  }
}

afterEach(() => {
  resetUiTranslationRuntimeForTests();
  resetPlatformSettingsForTests();
});

describe("語系檔與原始碼", () => {
  const extracted = keysFromSource();
  const all = new Set([...extracted.server, ...extracted.client]);

  test("原始碼抓到的 key 與三份語言檔完全一致（不漏翻、也不留死 key）", () => {
    expectSameKeys(zhHant, all, "zh-Hant");
    expectSameKeys(en, all, "en");
    expectSameKeys(zhHans, all, "zh-Hans");
  });

  test("瀏覽器字典清單與 script 裡實際的 __t() 一致", () => {
    expect([...extracted.client].sort()).toEqual([...(clientKeys as string[])].sort());
  });

  test("三份語言檔的 key 完全相同", () => {
    expect(Object.keys(en).sort()).toEqual(Object.keys(zhHant).sort());
    expect(Object.keys(zhHans).sort()).toEqual(Object.keys(zhHant).sort());
  });

  test("每個 key 都有繁體中文原文（值可以刻意是空字串，例如英文量詞）", () => {
    for (const [key, value] of Object.entries(zhHant)) {
      expect(typeof value).toBe("string");
      expect(key.length).toBeGreaterThan(0);
    }
  });

  test("三語保留 key 的外層空白（片段拼接才不會黏在一起）", () => {
    const leading = (s: string) => (s.match(/^\s*/) ?? [""])[0];
    const trailing = (s: string) => (s.match(/\s*$/) ?? [""])[0];
    for (const key of Object.keys(zhHant)) {
      for (const [locale, catalog] of [
        ["zh-Hant", zhHant as Catalog],
        ["en", en as Catalog],
        ["zh-Hans", zhHans as Catalog],
      ] as const) {
        const value = catalog[key];
        expect({ locale, key: key.slice(0, 60), leading: leading(value) }).toEqual({
          locale,
          key: key.slice(0, 60),
          leading: leading(key),
        });
        expect({ locale, key: key.slice(0, 60), trailing: trailing(value) }).toEqual({
          locale,
          key: key.slice(0, 60),
          trailing: trailing(key),
        });
      }
    }
  });

  test("英文與簡體保留 {placeholder} 與 HTML 標籤（翻譯可以重排，但不能弄丟）", () => {
    const placeholders = (s: string) => [...s.matchAll(/\{[A-Za-z0-9_]+\}/g)].map((m) => m[0]).sort();
    // 只把真正的 HTML 標籤當成「標籤」。`<版本>`（會翻成 `<version>`）與 `<slot>` 這種
    // 角括號文字不是 HTML；前者是會翻的內容，後者原文就該保留（下面另外檢查）。
    const htmlTags =
      /<\/?(?:a|b|br|code|del|div|em|h[1-6]|hr|i|img|li|ol|p|pre|span|strong|table|tbody|td|th|thead|tr|ul|blockquote|input|label|select|option|button|form)(?=[\s/>])[^>]*>/gi;
    const tags = (s: string) =>
      [...s.matchAll(htmlTags)].map((m) => m[0].replace(/\s+/g, " ").trim()).sort();
    const HTML_TAG_NAMES = new Set([
      "a", "b", "br", "code", "del", "div", "em", "h1", "h2", "h3", "h4", "h5", "h6", "hr", "i",
      "img", "li", "ol", "p", "pre", "span", "strong", "table", "tbody", "td", "th", "thead", "tr",
      "ul", "blockquote", "input", "label", "select", "option", "button", "form",
    ]);
    const literalAngles = (s: string) =>
      [...s.matchAll(/<([A-Za-z][A-Za-z0-9_-]*)>/g)]
        .map((m) => m[0])
        .filter((token) => !HTML_TAG_NAMES.has(token.slice(1, -1).toLowerCase()))
        .sort();
    for (const key of Object.keys(zhHant)) {
      for (const [locale, catalog] of [
        ["en", en as Catalog],
        ["zh-Hans", zhHans as Catalog],
      ] as const) {
        const label = `${locale} ${JSON.stringify(key).slice(0, 80)}`;
        expect({ label, placeholders: placeholders(catalog[key]) }).toEqual({
          label,
          placeholders: placeholders(key),
        });
        expect({ label, tags: tags(catalog[key]) }).toEqual({ label, tags: tags(key) });
        for (const token of literalAngles(key)) {
          expect({ label, token, present: catalog[key].includes(token) }).toEqual({
            label,
            token,
            present: true,
          });
        }
      }
    }
  });
});

describe("t()：查表、插值與空翻譯", () => {
  test("用請求語言查表；沒有請求環境時退回站台預設", () => {
    expect(runWithLocale("en", () => t("擁有者"))).toBe("Owner");
    expect(runWithLocale("zh-Hans", () => t("擁有者"))).toBe("拥有者");
    expect(runWithLocale("zh-Hant", () => t("擁有者"))).toBe("擁有者");
    expect(currentLocale()).toBe("zh-Hant");
  });

  test("插值不影響沒有傳 vars 的字串", () => {
    expect(runWithLocale("zh-Hant", () => t("刪除 {name}？", { name: "a" }))).not.toContain("{name}");
    expect(runWithLocale("zh-Hant", () => t("刪除 {name}？"))).toBe("刪除 {name}？");
  });

  test("明確的空字串是翻譯，不是缺 key", () => {
    expect(runWithLocale("en", () => t("個"))).toBe("");
  });

  test("zh-Hant 可以用不同的顯示值（時間的「分」）", () => {
    expect(runWithLocale("zh-Hant", () => t("分鐘"))).toBe("分");
    expect(runWithLocale("en", () => t("分鐘"))).toBe("min");
  });


describe("view 真的接上請求語言", () => {
  test("layout 的頁首／頁尾／語言選單用英文", () => {
    const html = runWithLocale("en", () =>
      layout({ title: "Overview", user: null, content: "<p>content</p>" }),
    );
    expect(html).toContain('<html lang="en">');
    expect(html).toContain((en as Catalog)["登入"]);
    expect(html).toContain((en as Catalog)["介面語言"]);
    expect(html).not.toContain(">登入<");
    expect(html).not.toContain(">註冊<");
    expect(html).not.toContain('href="/register"');
  });

  test("landing 與 setup 的固定文案也跟著語言", () => {
    const landing = runWithLocale("en", () => landingPage());
    expect(landing).toContain('<html lang="en">');
    expect(landing).toContain((en as Catalog)["登入"]);
    expect(landing).toContain((en as Catalog)["登入控制台"]);
    expect(landing).not.toContain('href="/register"');
    // 首頁要告訴想用的人去哪裡下載；這是唯二的外部連結（首屏按鈕與下方區塊）。
    expect(landing).toContain('href="https://github.com/HectorTsai/ai-cubes"');
    expect(landing).not.toContain("免費註冊");

    const setup = runWithLocale("en", () =>
      setupPage({ step: 1, siteName: "Ai-Cubes", ownerEmail: "", baseUrl: "" }),
    );
    expect(setup).toContain('<html lang="en">');
    expect(setup).toContain((en as Catalog)["歡迎"]);
    expect(setup).toContain((en as Catalog)["下一步：擁有者"]);
  });
});
});

describe("locale middleware：cookie → Accept-Language → 預設", () => {
  function app() {
    const hono = new Hono<AppEnv>();
    hono.use("*", localeMiddleware());
    hono.get("/", (c) => c.text(`${c.get("locale")}|${t("擁有者")}`));
    return hono;
  }

  test("繁體／簡體使用不同的 script，zh-CN 不會先撞到 zh-Hant", async () => {
    const res = await app().request("/", { headers: { "accept-language": "zh-CN,en;q=0.8" } });
    expect(await res.text()).toBe("zh-Hans|拥有者");
    const tw = await app().request("/", { headers: { "accept-language": "zh-TW,en;q=0.8" } });
    expect(await tw.text()).toBe("zh-Hant|擁有者");
  });

  test("英文瀏覽器拿英文；cookie 可以蓋過 Accept-Language", async () => {
    const en = await app().request("/", { headers: { "accept-language": "en-US,en;q=0.9" } });
    expect(await en.text()).toBe("en|Owner");
    const cookie = await app().request("/", {
      headers: { "accept-language": "en-US", cookie: "cf_locale=zh-Hans" },
    });
    expect(await cookie.text()).toBe("zh-Hans|拥有者");
  });

  test("不認得的語言退回預設", async () => {
    const res = await app().request("/", { headers: { "accept-language": "de-DE,de;q=0.9" } });
    expect(await res.text()).toBe("zh-Hant|擁有者");
    expect(resolveRequestLocale({ acceptLanguage: "de" })).toBe("zh-Hant");
  });
});

describe("瀏覽器字典", () => {
  test("只送 client keys，不把整份介面字典塞進每一頁", () => {
    const source = clientI18nSource("en");
    const window = {} as { __I18N__?: Catalog; __t?: (key: string) => string };
    new Function("window", `${source}; return window;`)(window);
    expect(Object.keys(window.__I18N__ ?? {}).sort()).toEqual([...(clientKeys as string[])].sort());
    expect(source).not.toContain("系統設定");
  });
});

describe("執行期補丁與動態語言（v2.11.26）", () => {
  test("語言插槽說有 ja，就算沒有出廠檔也能選、也會被協商到", async () => {
    const store = await openStore(":memory:");
    try {
      resetPlatformSettingsForTests();
      await loadPlatformSettings(store);
      await savePlatformSettings(store, {
        ...currentPlatformSettings(),
        supportedLocales: ["zh-Hant", "en", "zh-Hans", "ja"],
      });
      expect(availableUiLocales()).toContain("ja");
      expect(resolveRequestLocale({ acceptLanguage: "ja-JP" })).toBe("ja");
      // 沒有 ja 的出廠／補丁檔：先回繁體中文原文，不是 undefined。
      expect(runWithLocale("ja", () => t("擁有者"))).toBe("擁有者");
    } finally {
      await store.close();
    }
  });

  test("補丁查表順序：人工 > 出廠 > 自動；新語言只有自動與人工", () => {
    const root = mkdtempSync(join(tmpdir(), "aicubes-i18n-"));
    try {
      configureUiTranslationStore(root);
      saveAutoUiTranslations("en", { 擁有者: "Auto Owner" });
      // 出廠英文字典有「擁有者」：出廠贏過自動。
      expect(runWithLocale("en", () => t("擁有者"))).toBe("Owner");
      saveManualUiTranslation("en", "擁有者", "Manual Owner");
      expect(runWithLocale("en", () => t("擁有者"))).toBe("Manual Owner");
      removeManualUiTranslation("en", "擁有者");
      expect(runWithLocale("en", () => t("擁有者"))).toBe("Owner");

      saveAutoUiTranslations("ja", { 擁有者: "Auto Ja" });
      expect(runWithLocale("ja", () => t("擁有者"))).toBe("Auto Ja");
      saveManualUiTranslation("ja", "擁有者", "Manual Ja");
      expect(runWithLocale("ja", () => t("擁有者"))).toBe("Manual Ja");
      removeManualUiTranslation("ja", "擁有者");
      expect(runWithLocale("ja", () => t("擁有者"))).toBe("Auto Ja");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("缺 key 會回報給背景翻譯；原文語言不回報", () => {
    const seen: string[] = [];
    setMissingUiKeyHandler((locale, key) => seen.push(`${locale}:${key}`));
    expect(runWithLocale("ja", () => t("擁有者"))).toBe("擁有者");
    expect(seen).toEqual(["ja:擁有者"]);
    seen.length = 0;
    expect(runWithLocale("zh-Hant", () => t("擁有者"))).toBe("擁有者");
    expect(seen).toEqual([]);
  });

  test("瀏覽器字典也吃得到補丁；補丁獨有的 key 會出現在管理頁的清單", () => {
    const root = mkdtempSync(join(tmpdir(), "aicubes-i18n-"));
    try {
      configureUiTranslationStore(root);
      saveAutoUiTranslations("ja", { " 分": " 分ja", 新的按鈕: "新しいボタン" });
      expect(clientI18nSource("ja")).toContain(" 分ja");
      expect(allUiKeys()).toContain("新的按鈕");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("新語言的名字用它自己的語言顯示", () => {
    expect(uiLocaleName("ja")).toBe("日本語");
    expect(uiLocaleName("en")).toBe("English");
  });
});
