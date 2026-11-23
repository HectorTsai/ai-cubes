/**
 * 稽核頁的篩選列（管理員 `/admin/audit` 與開發者 `/app/audit` 共用）。
 *
 * 純 GET 表單：篩選條件留在網址上，重新整理、分享連結、上一頁都不會掉。
 * 每頁筆數**不在這裡改** —— 那是 audit 插槽那顆 cube 的設定
 * （`/admin/bindings/audit` 的 `pageSize`），平台只讀 `describe()` 的回報。
 */
import type { AuditResult } from "@aicubes/kernel";
import type { AuditFilterForm } from "../services/audit-query";
import { esc } from "./layout";

const resultOptions: { value: AuditResult; label: string }[] = [
  { value: "allow", label: "允許（allow）" },
  { value: "ok", label: "完成（ok）" },
  { value: "deny", label: "拒絕（deny）" },
  { value: "error", label: "錯誤（error）" },
];

export interface AuditFilterBarInput {
  basePath: string;
  form: AuditFilterForm;
  /** 目前資料出現過的動作名稱（提示用，不限制輸入）。 */
  actions?: string[];
}

export function auditFilterBar(input: AuditFilterBarInput): string {
  const { basePath, form, actions = [] } = input;
  const options = resultOptions
    .map(
      (option) =>
        `<option value="${esc(option.value)}"${form.result === option.value ? " selected" : ""}>${esc(option.label)}</option>`,
    )
    .join("");
  const datalist =
    actions.length > 0
      ? `<datalist id="audit-action-options">${actions
          .map((action) => `<option value="${esc(action)}"></option>`)
          .join("")}</datalist>`
      : "";
  return `<form method="get" action="${esc(basePath)}" class="card border border-base-300 bg-base-100">
    <div class="card-body gap-3">
      <div class="flex flex-wrap items-end gap-3">
        <label class="form-control w-56">
          <span class="label-text">動作</span>
          <input class="input input-bordered input-sm font-mono" name="action" list="audit-action-options"
            value="${esc(form.action ?? "")}" placeholder="run.execute" autocomplete="off" />
        </label>
        <label class="form-control w-44">
          <span class="label-text">結果</span>
          <select class="select select-bordered select-sm" name="result">
            <option value="">全部</option>${options}
          </select>
        </label>
        <label class="form-control w-40">
          <span class="label-text">從（含當天）</span>
          <input class="input input-bordered input-sm" type="date" name="from" value="${esc(form.from ?? "")}" />
        </label>
        <label class="form-control w-40">
          <span class="label-text">到（含當天）</span>
          <input class="input input-bordered input-sm" type="date" name="to" value="${esc(form.to ?? "")}" />
        </label>
        <div class="flex items-center gap-2">
          <button class="btn btn-primary btn-sm" type="submit">套用</button>
          <a class="btn btn-ghost btn-sm" href="${esc(basePath)}">清除</a>
        </div>
      </div>
      ${datalist}
      <p class="text-xs text-base-content/50">
        動作是<strong>前綴</strong>比對：填 <code class="font-mono">run</code> 會同時找到
        <code class="font-mono">run.request</code> 與 <code class="font-mono">run.execute</code>。
        每頁筆數在「系統設定」調整。
      </p>
    </div>
  </form>`;
}
