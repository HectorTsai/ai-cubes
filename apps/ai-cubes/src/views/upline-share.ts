/**
 * 「給下線用」卡（插在上線那一台的可繼承插槽設定頁籤下方）。
 *
 * 這個設定是**出向**的：它不改變這台自己用哪一顆（那是「綁定與版本」頁籤），
 * 只決定對外廣告的 `upline.provides` 裡面有沒有這顆。
 *
 * 兩種態度（見 `services/upline-access.ts` 的檔頭，`only` 刻意不做）：
 *
 * - `fallback`：給。下線沒綁這顆時用我的；它自己綁了就用它自己的。
 * - `off`：不給。下線沒綁就是未就緒，它得自己綁。
 *
 * 卡片要講清楚兩件最容易誤會的事：
 *
 * 1. **這是對下線的**，不是這一台自己的開關 —— 選「不給」不會讓自己的機器人停擺。
 * 2. **`ai`／`agent` 不給，連代執行都不通**：下線把整場 run 轉過來時用的是這兩顆，
 *    所以那兩顆選「不給」等於「別台跑不動」，比「拿不到貨」嚴重。
 */
import { esc } from "./layout";
import { UPLINE_ACCESS_VALUES } from "../services/upline-access";
import type { UplineAccess } from "../services/upline-access";
import { t } from "../i18n";

const LABELS: Record<UplineAccess, { title: string; hint: string }> = {
  fallback: {
    title: "給",
    hint: "下線沒綁這一顆時，用我這一顆；它自己綁了，就用它自己的。",
  },
  off: {
    title: "不給",
    hint: "下線必須自己綁，否則那個插槽對它就是未就緒。",
  },
};

export function uplineShareCard(input: {
  /** 插槽 key（`ai`／`agent`／`systemone`）。 */
  slot: string;
  mode: UplineAccess;
  /** 這一台現在有沒有綁這顆（沒綁＝沒有東西可以給）。 */
  bound: boolean;
  /** 這台有沒有「門」（`downstream`）與「貨」（`marketplace`）：沒有就沒有下線。 */
  serving: boolean;
}): string {
  const { slot, mode, bound, serving } = input;
  const label = { title: t(LABELS[mode].title), hint: t(LABELS[mode].hint) };

  const radios = UPLINE_ACCESS_VALUES.map(
    (value) => `<label class="flex items-start gap-2 text-xs">
        <input class="radio radio-sm mt-0.5" type="radio" name="mode" value="${esc(value)}" ${
          value === mode ? "checked" : ""
        } />
        <span>
          <span class="font-semibold">${esc(t(LABELS[value].title))}</span>
          <span class="text-base-content/60">—— ${esc(t(LABELS[value].hint))}</span>
        </span>
      </label>`,
  ).join("");

  // 「代執行」只在 ai／agent 上有：沒給那兩顆，下線連一場 run 都送不進來。
  const executionNote =
    slot === "ai" || slot === "agent"
      ? `<p class="text-[11px] text-base-content/50">
          ${esc(t("這一顆也決定下線能不能把整場 run 交過來跑（代執行）："))}<span class="font-mono">ai</span> ${esc(t("或"))}
          <span class="font-mono">agent</span> ${esc(t("任一顆選「不給」，代執行就不會出現在自我介紹裡。"))}
        </p>`
      : "";

  return `<div class="card mt-3 max-w-2xl border border-base-300 bg-base-100">
    <div class="card-body gap-3 p-4">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <h3 class="font-semibold">${esc(t("給下線用"))}</h3>
        <span class="badge badge-sm ${mode === "off" ? "badge-ghost" : "badge-success"}">${esc(
          label.title,
        )}</span>
      </div>
      <p class="text-xs text-base-content/60">
        ${esc(t("這一頁是"))}<span class="font-semibold">${esc(t("出向"))}</span>${esc(t("的設定：它只決定別台端點能不能用我這一顆，"))}
        <span class="font-semibold">${esc(t("不影響這一台自己"))}</span>${esc(t("（自己照樣用綁定的版本）。"))}
      </p>
      ${
        bound
          ? ""
          : `<div class="alert alert-warning items-start py-2"><div class="text-xs">
              ${esc(t("這個插槽現在"))}<span class="font-semibold">${esc(t("沒有綁定"))}</span>${esc(t("，所以沒有東西可以給 —— 選什麼都不會出現在對外的清單裡。"))}
            </div></div>`
      }
      ${
        serving
          ? ""
          : `<div class="alert alert-info items-start py-2"><div class="text-xs">
              ${esc(t("這台還沒有「下線」（"))}<span class="font-mono">downstream</span> ${esc(t("門或"))}
              <span class="font-mono">marketplace</span> ${esc(t("貨沒綁），所以這個設定現在不會被任何人看到；\n              綁好之後它才會生效。"))}
            </div></div>`
      }
      <form method="post" action="/bindings/${esc(slot)}/upline-access" class="rounded-lg border border-base-300 p-3">
        <div class="flex flex-col gap-2">${radios}</div>
        <div class="mt-3 flex items-center gap-2">
          <button class="btn btn-primary btn-sm" type="submit">${esc(t("儲存"))}</button>
          <span class="text-[11px] text-base-content/50">${esc(t("存在這台的系統庫，重開機不會忘。"))}</span>
        </div>
      </form>
      ${executionNote}
    </div>
  </div>`;
}
