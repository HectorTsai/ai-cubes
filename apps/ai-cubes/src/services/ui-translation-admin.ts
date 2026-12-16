/**
 * 系統設定「翻譯」分頁的資料。
 *
 * 後台的人工覆寫是 `data/locales/overrides/<locale>.json`；這一支把「出廠／
 * 自動／人工／缺少」四種狀態攤平成表格資料，給 view 畫。它不寫檔 —— 寫入在
 * `routes/admin.ts` 的 `POST /admin/settings/translations`。
 *
 * 為什麼不在 view 裡自己算：key 清單、出廠字典、補丁與搜尋都在這裡，畫面只
 * 負責把列畫出來；這樣 view 的測試可以直接餵一份資料，不用先鋪一整個資料目錄。
 *
 * @module
 */

import { normalizeLocale } from "@aicubes/shared";
import type { Deps } from "../config";
import {
  SOURCE_UI_LOCALE,
  allUiKeys,
  availableUiLocales,
  baseUiCatalog,
  uiLocaleName,
} from "../i18n";
import {
  ensureUiTranslationStore,
  getAutoUiTranslation,
  getManualUiTranslation,
} from "./ui-translations";
import { uiTranslationDataDir } from "./ui-translations";

export type UiTranslationAdminSource = "manual" | "base" | "auto" | "missing";

export interface UiTranslationAdminRow {
  key: string;
  source: UiTranslationAdminSource;
  /** 目前生效的譯文；缺少時是 `null`。空字串是合法譯文。 */
  value: string | null;
  base: string | null;
  auto: string | null;
  manual: string | null;
  /** 缺少時畫面會顯示的原文（繁體中文出廠值，沒有就是 key 本身）。 */
  fallback: string;
}

export interface UiTranslationAdminEdit extends UiTranslationAdminRow {
  /** 編輯框的起點：有人工改過就用人工，否則帶目前的譯文（方便直接改）；缺少＝空。 */
  input: string;
}

export interface UiTranslationAdminData {
  /** 目前選的目標語言；沒有可編輯的目標語言時是 `null`。 */
  locale: string | null;
  languages: { tag: string; name: string }[];
  q: string;
  status: "all" | UiTranslationAdminSource;
  page: number;
  pageCount: number;
  perPage: number;
  total: number;
  counts: Record<"all" | UiTranslationAdminSource, number>;
  rows: UiTranslationAdminRow[];
  edit: UiTranslationAdminEdit | null;
  dataDir: string | null;
}

const STATUSES = new Set(["all", "base", "auto", "manual", "missing"]);
const PER_PAGE = 40;

const SOURCE_CATALOG = baseUiCatalog(SOURCE_UI_LOCALE);

function fallbackOf(key: string): string {
  return SOURCE_CATALOG && Object.prototype.hasOwnProperty.call(SOURCE_CATALOG, key)
    ? SOURCE_CATALOG[key]
    : key;
}

function sourceOf(
  key: string,
  base: Record<string, string> | null,
  locale: string,
): UiTranslationAdminSource {
  if (getManualUiTranslation(locale, key) !== undefined) return "manual";
  if (base && Object.prototype.hasOwnProperty.call(base, key)) return "base";
  if (getAutoUiTranslation(locale, key) !== undefined) return "auto";
  return "missing";
}

/**
 * 取一個分頁的翻譯管理資料。
 *
 * `edit` 是管理頁「編輯」連結帶的 key；找不到就回 `null`（不猜）。搜尋與狀態
 * 篩選套在「目前這一頁」之前，分頁以篩選後的總數算。
 */
export function buildUiTranslationAdminData(
  deps: Deps,
  input: {
    locale?: string | null;
    q?: string | null;
    status?: string | null;
    page?: string | number | null;
    edit?: string | null;
  },
): UiTranslationAdminData {
  ensureUiTranslationStore(deps.config.paths?.dataDir ?? null);

  const available = availableUiLocales();
  const targetTags = available.filter((tag) => tag !== SOURCE_UI_LOCALE);
  const languages = targetTags.map((tag) => ({ tag, name: uiLocaleName(tag) }));

  const wanted = normalizeLocale(input.locale ?? "");
  const locale = wanted && targetTags.includes(wanted) ? wanted : (targetTags[0] ?? null);
  const q = String(input.q ?? "").trim();
  const requestedStatus = String(input.status ?? "all");
  const status = STATUSES.has(requestedStatus)
    ? (requestedStatus as "all" | UiTranslationAdminSource)
    : "all";

  if (!locale) {
    return {
      locale: null,
      languages,
      q,
      status,
      page: 1,
      pageCount: 1,
      perPage: PER_PAGE,
      total: 0,
      counts: { all: 0, base: 0, auto: 0, manual: 0, missing: 0 },
      rows: [],
      edit: null,
      dataDir: uiTranslationDataDir(),
    };
  }

  const base = baseUiCatalog(locale);
  const counts: Record<"all" | UiTranslationAdminSource, number> = {
    all: 0,
    base: 0,
    auto: 0,
    manual: 0,
    missing: 0,
  };
  const needle = q.toLowerCase();
  const filtered: UiTranslationAdminRow[] = [];
  let edit: UiTranslationAdminEdit | null = null;

  for (const key of allUiKeys()) {
    const source = sourceOf(key, base, locale);
    const baseValue = base && Object.prototype.hasOwnProperty.call(base, key) ? base[key] : null;
    const auto = getAutoUiTranslation(locale, key) ?? null;
    const manual = getManualUiTranslation(locale, key) ?? null;
    const value =
      source === "manual"
        ? (manual as string)
        : source === "base"
          ? (baseValue as string)
          : source === "auto"
            ? (auto as string)
            : null;
    const row: UiTranslationAdminRow = {
      key,
      source,
      value,
      base: baseValue,
      auto,
      manual,
      fallback: fallbackOf(key),
    };
    counts[source]++;
    counts.all++;

    if (input.edit && key === input.edit && !edit) {
      edit = {
        ...row,
        input: source === "manual" ? (manual as string) : (value ?? ""),
      };
    }

    if (status !== "all" && source !== status) continue;
    if (needle) {
      const haystack = [key, baseValue ?? "", auto ?? "", manual ?? "", value ?? ""]
        .join("\u0000")
        .toLowerCase();
      if (!haystack.includes(needle)) continue;
    }
    filtered.push(row);
  }

  const total = filtered.length;
  const pageCount = Math.max(1, Math.ceil(total / PER_PAGE));
  const requestedPage = Number(input.page ?? 1);
  const page = Number.isFinite(requestedPage)
    ? Math.min(pageCount, Math.max(1, Math.trunc(requestedPage)))
    : 1;
  const start = (page - 1) * PER_PAGE;

  return {
    locale,
    languages,
    q,
    status,
    page,
    pageCount,
    perPage: PER_PAGE,
    total,
    counts,
    rows: filtered.slice(start, start + PER_PAGE),
    edit,
    dataDir: uiTranslationDataDir(),
  };
}
