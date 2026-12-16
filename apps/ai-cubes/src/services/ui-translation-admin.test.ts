/**
 * 系統設定「翻譯」分頁的資料：來源判定、搜尋、篩選、分頁與編輯起點。
 *
 * 真正的畫面在 `views/admin-settings.test.ts`，寫檔在路由測試；這裡只保證
 * 「表格看到的狀態」跟補丁／出廠字典一致。
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { openStore } from "@aicubes/kernel";
import type { PlatformStore } from "@aicubes/kernel";
import type { Deps } from "../config";
import {
  currentPlatformSettings,
  loadPlatformSettings,
  resetPlatformSettingsForTests,
  savePlatformSettings,
} from "./platform-settings";
import { buildUiTranslationAdminData } from "./ui-translation-admin";
import {
  configureUiTranslationStore,
  resetUiTranslationStoreForTests,
  saveAutoUiTranslations,
  saveManualUiTranslation,
} from "./ui-translations";

let store: PlatformStore;
let root: string;
let deps: Deps;

beforeEach(async () => {
  resetPlatformSettingsForTests();
  resetUiTranslationStoreForTests();
  root = mkdtempSync(join(tmpdir(), "aicubes-ui-admin-"));
  configureUiTranslationStore(root);
  store = await openStore(":memory:");
  await loadPlatformSettings(store);
  await savePlatformSettings(store, {
    ...currentPlatformSettings(),
    supportedLocales: ["zh-Hant", "en", "zh-Hans", "ja"],
  });
  deps = {
    store,
    config: { paths: { dataDir: root } },
  } as unknown as Deps;
});

afterEach(async () => {
  resetUiTranslationStoreForTests();
  resetPlatformSettingsForTests();
  await store.close();
  rmSync(root, { recursive: true, force: true });
});

function seed(): void {
  // ja 沒有出廠字典：這三條的來源分別是人工、自動、缺少。
  saveAutoUiTranslations("ja", { 總覽: "概要", 擁有者: "オーナー" });
  saveManualUiTranslation("ja", "擁有者", "手動オーナー");
}

describe("翻譯管理資料", () => {
  test("四種來源的判定與計數", () => {
    seed();
    const data = buildUiTranslationAdminData(deps, { locale: "ja" });
    expect(data.locale).toBe("ja");
    expect(data.languages.map((entry) => entry.tag)).toContain("ja");
    expect(data.status).toBe("all");
    expect(data.counts.manual).toBe(1);
    expect(data.counts.auto).toBe(1);
    expect(data.counts.base).toBe(0);
    expect(data.counts.missing).toBe(data.counts.all - 2);
    const owner = buildUiTranslationAdminData(deps, { locale: "ja", status: "manual" }).rows.find(
      (row) => row.key === "擁有者",
    );
    expect(owner?.source).toBe("manual");
    expect(owner?.value).toBe("手動オーナー");
    expect(owner?.auto).toBe("オーナー");
    expect(owner?.fallback).toBe("擁有者");
    const overview = buildUiTranslationAdminData(deps, { locale: "ja", q: "概要" }).rows.find(
      (row) => row.key === "總覽",
    );
    expect(overview?.source).toBe("auto");
    expect(overview?.value).toBe("概要");
  });

  test("搜尋會找原文、出廠、自動與人工譯文；狀態可篩選", () => {
    seed();
    const manual = buildUiTranslationAdminData(deps, { locale: "ja", status: "manual" });
    expect(manual.rows.map((row) => row.key)).toEqual(["擁有者"]);
    expect(manual.total).toBe(1);

    const search = buildUiTranslationAdminData(deps, { locale: "ja", q: "手動オーナー" });
    expect(search.rows.map((row) => row.key)).toEqual(["擁有者"]);
    const bySource = buildUiTranslationAdminData(deps, { locale: "ja", q: "概要" });
    expect(bySource.rows.map((row) => row.key)).toEqual(["總覽"]);
  });

  test("編輯起點：人工優先，其次目前譯文，缺少則是空字串", () => {
    seed();
    const manual = buildUiTranslationAdminData(deps, { locale: "ja", edit: "擁有者" });
    expect(manual.edit?.input).toBe("手動オーナー");
    const auto = buildUiTranslationAdminData(deps, { locale: "ja", edit: "總覽" });
    expect(auto.edit?.input).toBe("概要");
    const missing = buildUiTranslationAdminData(deps, { locale: "ja", edit: "登入" });
    expect(missing.edit?.source).toBe("missing");
    expect(missing.edit?.input).toBe("");
  });

  test("分頁以篩選後總數算，超出範圍會夾回最後一頁", () => {
    const data = buildUiTranslationAdminData(deps, { locale: "ja", page: 99999 });
    expect(data.rows.length).toBeLessThanOrEqual(data.perPage);
    expect(data.page).toBe(data.pageCount);
  });

  test("沒有可編輯的目標語言時回 locale=null，不亂挑繁體中文", async () => {
    await savePlatformSettings(store, {
      ...currentPlatformSettings(),
      supportedLocales: ["zh-Hant"],
    });
    const data = buildUiTranslationAdminData(deps, { locale: "ja" });
    expect(data.locale).toBeNull();
    expect(data.languages).toEqual([]);
    expect(data.rows).toEqual([]);
  });

  test("不認得的狀態退回全部；不認得的語言退回第一個目標語言", () => {
    const data = buildUiTranslationAdminData(deps, { locale: "xx", status: "bogus" });
    expect(data.locale).toBe("en");
    expect(data.status).toBe("all");
  });
});
