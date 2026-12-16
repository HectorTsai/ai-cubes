/**
 * 系統設定「翻譯」分頁的畫面（v2.11.26）。
 *
 * 自動翻譯是背景、不待審；這一頁只給管理員在「覺得翻得不好」時有地方改。
 * 因此預設就是一個可搜尋的清單：原文、目前譯文、來源（出廠／自動／人工／缺少），
 * 點「編輯」才展開 textarea。人工改的寫進 `data/locales/overrides/`，比出廠與
 * 自動譯文都優先，儲存後下一個請求就生效。
 *
 * 這裡不寫檔、不查翻譯服務；資料由 `services/ui-translation-admin.ts` 算好。
 *
 * @module
 */

import type {
  UiTranslationAdminData,
  UiTranslationAdminSource,
} from "../services/ui-translation-admin";
import { t } from "../i18n";
import { badge, confirmAttr, esc, pager, table } from "./layout";

const SOURCE_KIND: Record<UiTranslationAdminSource, "success" | "warning" | "neutral" | "primary"> = {
  manual: "primary",
  base: "success",
  auto: "warning",
  missing: "neutral",
};

function sourceLabel(source: UiTranslationAdminSource): string {
  if (source === "manual") return t("人工");
  if (source === "base") return t("出廠");
  if (source === "auto") return t("自動");
  return t("缺少");
}

function translationHref(input: {
  locale?: string | null;
  q?: string;
  status?: string;
  page?: number;
  edit?: string;
}): string {
  const params = new URLSearchParams();
  params.set("tab", "translations");
  if (input.locale) params.set("locale", input.locale);
  if (input.q) params.set("q", input.q);
  if (input.status && input.status !== "all") params.set("status", input.status);
  if (input.page && input.page > 1) params.set("page", String(input.page));
  if (input.edit) params.set("edit", input.edit);
  return `/admin/settings?${params.toString()}`;
}

function valueCell(row: UiTranslationAdminData["rows"][number]): string {
  if (row.source === "missing") {
    return `<span class="text-base-content/50">—</span>
      <div class="mt-1 text-xs text-base-content/40">${esc(t("缺少"))}：${esc(row.fallback)}</div>`;
  }
  if (row.value === "") {
    return `<span class="badge badge-ghost badge-sm">${esc(t("空字串"))}</span>`;
  }
  return `<div class="max-w-md whitespace-pre-wrap break-words">${esc(row.value)}</div>`;
}

function asData(data: UiTranslationAdminData | null | undefined): UiTranslationAdminData {
  return (
    data ?? {
      locale: null,
      languages: [],
      q: "",
      status: "all",
      page: 1,
      pageCount: 1,
      perPage: 40,
      total: 0,
      counts: { all: 0, base: 0, auto: 0, manual: 0, missing: 0 },
      rows: [],
      edit: null,
      dataDir: null,
    }
  );
}

/** `adminSettingsPage` 的第五個分頁（`?tab=translations`）。 */
export function adminTranslationsTab(input: UiTranslationAdminData | null | undefined): string {
  const data = asData(input);
  if (!data.locale) {
    return `<div class="card max-w-3xl border border-base-300 bg-base-100">
      <div class="card-body gap-2">
        <h2 class="font-semibold">${esc(t("翻譯"))}</h2>
        <p class="text-sm text-base-content/60">${esc(t("沒有可編輯的目標語言；介面語言目前只有繁體中文。"))}</p>
      </div>
    </div>`;
  }

  const locale = data.locale;
  const listParams: Record<string, string> = { tab: "translations", locale };
  if (data.q) listParams.q = data.q;
  if (data.status !== "all") listParams.status = data.status;
  const listHref = translationHref({
    locale,
    q: data.q,
    status: data.status,
    page: data.page,
  });
  const words = data.dataDir ?? "—";

  const edit = data.edit;
  const editBlock = edit
    ? `<div class="card max-w-5xl border border-primary/40 bg-base-100">
        <div class="card-body gap-3">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <h3 class="font-semibold">${esc(t("編輯翻譯"))}</h3>
            ${badge(sourceLabel(edit.source), SOURCE_KIND[edit.source])}
          </div>
          <div>
            <div class="text-xs text-base-content/60">${esc(t("原文"))}</div>
            <pre class="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-base-200 p-3 font-mono text-xs">${esc(edit.key)}</pre>
          </div>
          <form method="post" action="/admin/settings/translations" class="space-y-2">
            <input type="hidden" name="action" value="save" />
            <input type="hidden" name="locale" value="${esc(locale)}" />
            <input type="hidden" name="key" value="${esc(edit.key)}" />
            <input type="hidden" name="q" value="${esc(data.q)}" />
            <input type="hidden" name="status" value="${esc(data.status)}" />
            <input type="hidden" name="page" value="${esc(data.page)}" />
            <label class="form-control">
              <span class="label-text">${esc(t("譯文"))}</span>
              <textarea class="textarea textarea-bordered min-h-28 w-full" name="text" rows="5">${esc(edit.input)}</textarea>
            </label>
            <p class="text-xs text-base-content/50">${esc(t("留空會存成空字串（是合法翻譯）；要恢復出廠或自動值，請按重設。"))}</p>
            <div class="flex flex-wrap gap-2">
              <button class="btn btn-primary btn-sm" type="submit">${esc(t("儲存"))}</button>
              <a class="btn btn-ghost btn-sm" href="${esc(listHref)}">${esc(t("取消"))}</a>
            </div>
          </form>
          ${
            edit.manual !== null
              ? `<form method="post" action="/admin/settings/translations" class="inline"
                   ${confirmAttr(t("要重設這筆人工覆寫嗎？"))}>
                  <input type="hidden" name="action" value="reset" />
                  <input type="hidden" name="locale" value="${esc(locale)}" />
                  <input type="hidden" name="key" value="${esc(edit.key)}" />
                  <input type="hidden" name="q" value="${esc(data.q)}" />
                  <input type="hidden" name="status" value="${esc(data.status)}" />
                  <input type="hidden" name="page" value="${esc(data.page)}" />
                  <button class="btn btn-ghost btn-sm text-error" type="submit">${esc(t("重設"))}</button>
                </form>`
              : ""
          }
        </div>
      </div>`
    : "";

  const languageOptions = data.languages
    .map(
      (entry) =>
        `<option value="${esc(entry.tag)}"${entry.tag === locale ? " selected" : ""}>${esc(entry.name)}</option>`,
    )
    .join("");
  const statusOption = (value: string, label: string): string =>
    `<option value="${esc(value)}"${data.status === value ? " selected" : ""}>${esc(label)}</option>`;

  const filterForm = `<form method="get" action="/admin/settings" class="flex flex-wrap items-end gap-2">
    <input type="hidden" name="tab" value="translations" />
    <label class="form-control">
      <span class="label-text">${esc(t("目標語言"))}</span>
      <select class="select select-bordered select-sm" name="locale" onchange="this.form.submit()">${languageOptions}</select>
    </label>
    <label class="form-control">
      <span class="label-text">${esc(t("搜尋"))}</span>
      <input class="input input-bordered input-sm w-56" name="q" value="${esc(data.q)}" />
    </label>
    <label class="form-control">
      <span class="label-text">${esc(t("來源"))}</span>
      <select class="select select-bordered select-sm" name="status">
        ${statusOption("all", t("全部"))}
        ${statusOption("base", t("出廠"))}
        ${statusOption("auto", t("自動"))}
        ${statusOption("manual", t("人工"))}
        ${statusOption("missing", t("缺少"))}
      </select>
    </label>
    <button class="btn btn-sm" type="submit">${esc(t("篩選"))}</button>
  </form>`;

  const rows = data.rows.map(
    (row) => `<tr>
      <td><div class="max-w-md whitespace-pre-wrap break-words font-mono text-xs">${esc(row.key)}</div></td>
      <td>${valueCell(row)}</td>
      <td>${badge(sourceLabel(row.source), SOURCE_KIND[row.source])}</td>
      <td class="text-right">
        <a class="link text-primary text-xs" href="${esc(
          translationHref({
            locale,
            q: data.q,
            status: data.status,
            page: data.page,
            edit: row.key,
          }),
        )}">${esc(t("編輯"))}</a>
      </td>
    </tr>`,
  );

  return `<div class="flex flex-col gap-4">
    <div class="card max-w-5xl border border-base-300 bg-base-100">
      <div class="card-body gap-2">
        <h2 class="font-semibold">${esc(t("翻譯"))}</h2>
        <p class="text-xs text-base-content/70">
          ${esc(t("翻譯順序：人工覆寫 > 出廠 > 自動補丁 > 繁中原文。"))}
        </p>
        <p class="text-xs text-base-content/60">
          ${esc(
            t(
              "缺的 key 會在該語言被使用時背景翻譯，寫進 data/locales/{locale}.json；人工覆寫寫進 data/locales/overrides/{locale}.json，不會被自動翻譯蓋掉。",
              { locale },
            ),
          )}
        </p>
        <p class="text-xs text-base-content/60">
          ${esc(t("新語言第一次出現時會一次性預熱全部 key；之後缺的 key 才在使用時補上。"))}
        </p>
        <p class="text-xs text-base-content/60">
          ${esc(t("沒綁 translation 插槽時使用內建 Google；關閉外部翻譯就只保留原文。"))}
        </p>
        <p class="text-xs text-base-content/60">
          ${esc(t("繁體中文是原文 key，不能在這裡改；要改原文是改程式。"))}
        </p>
        <div class="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-base-content/50">
          <span>${esc(t("自動補丁"))}：<code class="font-mono">${esc(words)}/locales/${esc(locale)}.json</code></span>
          <span>${esc(t("人工覆寫"))}：<code class="font-mono">${esc(words)}/locales/overrides/${esc(locale)}.json</code></span>
        </div>
      </div>
    </div>
    ${editBlock}
    ${filterForm}
    <p class="text-xs text-base-content/60">
      ${esc(
        t("目前共 {total} 條：出廠 {base}、自動 {auto}、人工 {manual}、缺少 {missing}。", {
          total: data.counts.all,
          base: data.counts.base,
          auto: data.counts.auto,
          manual: data.counts.manual,
          missing: data.counts.missing,
        }),
      )}
    </p>
    ${table([t("原文"), t("目前譯文"), t("來源"), t("操作")], rows)}
    ${pager({
      basePath: "/admin/settings",
      page: data.page,
      pageCount: data.pageCount,
      total: data.total,
      perPage: data.perPage,
      params: listParams,
    })}
  </div>`;
}
