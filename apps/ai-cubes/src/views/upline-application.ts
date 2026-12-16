/**
 * 「上線申請」卡（插在上線插槽的**設定**頁籤下方）。
 *
 * 使用者的動線就是這樣：綁上線 Cube → 設定頁籤填網址 → 按申請 → 等上線同意
 * → 「市集」選單自己出現。所以這張卡只回答四件事：
 *
 * 1. 這顆上線 Cube 會不會申請（不支援就講清楚要改用「對方發憑據」那條路）。
 * 2. 網址填了沒（沒填就不要給一顆按了會失敗的按鈕）。
 * 3. 現在是什麼狀態（未決定／同意／拒絕／被撤銷），帶時間與申請編號。
 * 4. 下一步按哪裡（申請／立即檢查）。
 *
 * 憑據本身**永遠不顯示**：同意時上線用這台的公鑰封存送過來，平台解開就寫進
 * 安裝金鑰 `UPLINE_TOKEN`（加密），沒有任何一頁把它印出來 —— 這也是申請制
 * 比「管理員複製貼上憑據」安全的地方。
 */
import { esc } from "./layout";
import type { ApplicationKeyFingerprints } from "../services/upline-application";
import type { UplineApplicationSummary } from "../services/upline";
import { t } from "../i18n";

/** 狀態 → 中文與顏色（與 `/downline` 申請表同一套字）。 */
export function uplineApplicationStatusLabel(status: string): { text: string; badge: string } {
  switch (status) {
    case "pending":
      return { text: t("未決定（等上線同意）"), badge: "badge-warning" };
    case "approved":
      return { text: t("已同意"), badge: "badge-success" };
    case "rejected":
      return { text: t("已拒絕"), badge: "badge-error" };
    case "revoked":
      return { text: t("已被撤銷"), badge: "badge-error" };
    case "superseded":
      return { text: t("已被新申請取代"), badge: "badge-ghost" };
    default:
      return { text: status, badge: "badge-ghost" };
  }
}

function when(ms: number | null): string {
  return ms ? new Date(ms).toLocaleString("zh-TW", { hour12: false }) : "—";
}

/**
 * 兩把公鑰的指紋（只在有申請時畫）。
 *
 * 為什麼要有這兩行：申請制的信任錨只有 TLS（第一次接觸就是相信）。中間人若換掉
 * 這台送出去的 RSA 公鑰，上線會把憑據加密給攻擊者，而**兩邊的畫面都完全正常**。
 * 唯一看得出來的方法是把兩台的數字對一次：這兩組在上線那一台的「下線」頁也都
 * 看得到。
 */
function fingerprintRows(fingerprints: ApplicationKeyFingerprints | null | undefined): string {
  if (!fingerprints) return "";
  const { ownFingerprint, uplineFingerprint } = fingerprints;
  if (!ownFingerprint && !uplineFingerprint) return "";
  return `<div class="mt-1 border-t border-base-300/60 pt-1">
    ${ownFingerprint ? `<div>${esc(t("我的公鑰指紋："))}<span class="font-mono">${esc(ownFingerprint)}</span></div>` : ""}
    ${uplineFingerprint ? `<div>${esc(t("上線簽章金鑰指紋："))}<span class="font-mono">${esc(uplineFingerprint)}</span></div>` : ""}
    <div class="text-[10px] text-base-content/50">
      ${esc(t("請跟上線那一台的管理員用講的對一次（它的「下線」頁顯示同一組）。對不上＝中間有人換過金鑰，別讓憑據走這條路。"))}
    </div>
  </div>`;
}

export function uplineApplicationCard(input: {
  /** 這顆上線 Cube 的 id（訊息用）。 */
  cubeRef: string;
  /** 設定裡的上線網址（根目錄）。 */
  baseUrl: string;
  /** 那顆 Cube 有沒有宣告 `marketplace.application`。 */
  canApply: boolean;
  application: UplineApplicationSummary | null;
  /** 是否已經有 `UPLINE_TOKEN`（申請核准後平台寫的，或使用者自己貼的）。 */
  hasToken: boolean;
  /**
   * 兩把公鑰的指紋（`readApplicationKeyFingerprints()`）。
   *
   * 放在畫面上是為了**用講的對一次**：這是整條申請制裡唯一能驗「中間沒有人換
   * 過金鑰」的地方。算不出來時是 `null`，那就少那兩行。
   */
  fingerprints?: ApplicationKeyFingerprints | null;
}): string {
  const { cubeRef, baseUrl, canApply, application, hasToken, fingerprints } = input;
  const hasUrl = baseUrl.trim().length > 0;

  const header = `<div class="flex flex-wrap items-center justify-between gap-2">
      <h3 class="font-semibold">${esc(t("向上線申請"))}</h3>
      ${
        application
          ? `<span class="badge badge-sm ${uplineApplicationStatusLabel(application.status).badge}">${esc(
              uplineApplicationStatusLabel(application.status).text,
            )}</span>`
          : hasToken
            ? `<span class="badge badge-success badge-sm">${esc(t("已設定憑據"))}</span>`
            : `<span class="badge badge-ghost badge-sm">${esc(t("還沒申請"))}</span>`
      }
    </div>`;

  // 不支援申請：講清楚替代方案（對方管理員直接發一支，貼在 UPLINE_TOKEN）。
  if (!canApply) {
    return `<div class="card mt-3 max-w-2xl border border-base-300 bg-base-100">
      <div class="card-body gap-2 p-4">
        ${header}
        <p class="text-xs text-base-content/60">
          <span class="font-mono">${esc(cubeRef)}</span> ${esc(t("沒有宣告申請能力（"))}<span class="font-mono">marketplace.application</span>${esc(t("），\n          所以沒有「按申請」這種事：請上線那一台的管理員在它的「下線」頁發一支憑據，複製到下面的"))}
          <span class="font-mono">UPLINE_TOKEN</span> ${esc(t("再存檔。"))}
        </p>
        ${hasToken ? `<p class="text-[11px] text-success">${esc(t("目前已經有憑據（UPLINE_TOKEN 已設定）。"))}</p>` : `<p class="text-[11px] text-warning">${esc(t("目前還沒有憑據：沒有它，對方會回 401。"))}</p>`}
      </div>
    </div>`;
  }

  const detail = application
    ? `<div class="rounded bg-base-300/40 p-2 text-[11px] leading-relaxed">
         <div>${esc(t("申請編號："))}<span class="font-mono">${esc(application.id)}</span></div>
         <div>${esc(t("送出："))}${esc(when(application.createdAt))}　${esc(t("最後查詢："))}${esc(when(application.checkedAt))}</div>
         ${application.decidedAt ? `<div>${esc(t("決定："))}${esc(when(application.decidedAt))}</div>` : ""}
         ${fingerprintRows(fingerprints)}
       </div>`
    : "";

  const applyForm = `<form method="post" action="/bindings/upline/application" class="inline">
      <button class="btn btn-primary btn-sm" type="submit" ${hasUrl ? "" : "disabled"}>${esc(t("送出申請"))}</button>
    </form>`;
  const checkForm = `<form method="post" action="/bindings/upline/application/check" class="inline">
      <button class="btn btn-outline btn-sm" type="submit">${esc(t("立即檢查"))}</button>
    </form>`;

  const actions =
    !application
      ? hasUrl
        ? `${applyForm}<span class="ml-2 text-[11px] text-base-content/50">${esc(t("送出後要等上線那一台按下「同意」。"))}</span>`
        : `<span class="text-[11px] text-warning">${esc(t("先把上面的「上線的網址（根目錄）」填好並按「儲存設定」，再回來按申請。"))}</span>`
      : application.status === "pending"
        ? `${checkForm}<span class="ml-2 text-[11px] text-base-content/50">${esc(t("每分鐘會自動查一次，不必一直重整。"))}</span>`
        : application.status === "approved"
          ? `${checkForm}<span class="ml-2 text-[11px] text-success">${esc(t("上線已同意：憑據已存進 UPLINE_TOKEN，「市集」選單出現了。"))}</span>`
          : `${applyForm}<span class="ml-2 text-[11px] text-base-content/50">${esc(t("重新申請會換一把新金鑰對（舊的作廢）。"))}</span>`;

  return `<div class="card mt-3 max-w-2xl border ${
    application?.status === "approved" ? "border-success/40" : "border-base-300"
  } bg-base-100">
    <div class="card-body gap-2 p-4">
      ${header}
      <p class="text-xs text-base-content/60">
        ${esc(t("上線要同意，這台才拿得到貨：送出後它那邊會出現一筆申請，按了同意，"))}
        <span class="font-semibold">${esc(t("「市集」選單才會出現"))}</span>${esc(t("（未決定、被拒絕、被撤銷都不出現）。\n        送出去的只有這台的公開資料與一把**只有它解得開**的公鑰；憑據是同意之後才產生、\n        用那把公鑰封存送回來的。"))}
      </p>
      ${detail}
      <div class="flex flex-wrap items-center gap-2 pt-1">${actions}</div>
      ${
        application?.status === "rejected" || application?.status === "revoked"
          ? `<p class="text-[11px] text-base-content/50">${esc(t("對方拒絕或撤銷時不會說原因 —— 請直接問上線那一台的管理員（它的「下線」頁看得到申請紀錄）。"))}</p>`
          : ""
      }
    </div>
  </div>`;
}
