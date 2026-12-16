/**
 * 平台管理 → **API Key**（`/admin/keys`）。
 *
 * ## 一台機器人只有一把金鑰、一個配對的裝置（v8.62）
 *
 * api key 是「這台機器人是誰」的**識別碼**；真正證明身分的是裝置私鑰 ——
 * 它在那台機器上產生、從來沒有交給平台。所以 repo 裡那把 `sk_live_…` 洩漏
 * 之後，小偷拿到的是**一個名字**，不是一把鑰匙。
 *
 * 兩個動作分得很清楚：
 *
 * - **解除配對**：立刻切斷那台機器（不需要它的 api key 也能做）。
 * - **重新產生金鑰**：換一個新的識別碼。**必須先解除配對** —— 一台機器人
 *   只有一把金鑰、一個裝置，「換了金鑰但裝置還核准著」會變成兩件事各自成立、
 *   合起來說不通的狀態。
 *
 * 金鑰在產生時只顯示那一次；這一頁之後能做的只有「重新產生」。
 */
import type { PageModel, SessionUser } from "@aicubes/shared";
import type { ApiKeyView, DeviceView } from "@aicubes/kernel";
import { badge, esc, layout, pageHeader } from "./layout";
import { t } from "../i18n";

const DEVICE_LABEL: Record<DeviceView["status"], string> = {
  pending: "待核准",
  approved: "已配對",
  revoked: "已解除",
};

function when(value: number | null): string {
  return value ? new Date(value).toLocaleString("zh-TW") : "—";
}

/** 把一句話包成 `confirm(...)` 的引數（HTML 屬性內安全）。 */
function confirmCall(message: string): string {
  return `return confirm(${esc(JSON.stringify(message))})`;
}

export function apiKeyPage(input: {
  user: SessionUser;
  /** 這台機器人現在那把金鑰；沒有＝還沒產生。 */
  key: ApiKeyView | null;
  /** 剛產生：只顯示這一次。 */
  newPlain?: string | null;
  /** 裝置紀錄（approved／pending／revoked 都在裡面）。 */
  devices?: DeviceView[];
  /** 配對窗口（開著才能收新的申請）。 */
  pairing?: { open: boolean; until: number | null };
  /** 待核准的筆數。 */
  pending?: number;
  notice?: string | null;
  error?: string | null;
}): string {
  const { user, key, newPlain } = input;
  const devices = input.devices ?? [];
  const pairing = input.pairing ?? { open: false, until: null };
  const notice = input.notice ?? null;
  const error = input.error ?? null;

  const approved = devices.find((device) => device.status === "approved") ?? null;
  const pendingDevices = devices.filter((device) => device.status === "pending");
  const lastRevoked = devices.find((device) => device.status === "revoked") ?? null;

  const status = key
    ? key.revoked_at
      ? badge(t("已撤銷"), "error")
      : key.expires_at
        ? badge(t("有期限"), "warning")
        : badge(t("啟用中"), "success")
    : badge(t("尚未產生"), "warning");

  const facts = key
    ? [
        `${t("這台機器人目前的金鑰前綴是")} ${key.prefix}${t("…（完整金鑰只在產生當下顯示一次，平台只存 hash）。")}`,
        `${t("Scopes：")}${key.scopes}${t("；建立於")} ${when(key.created_at)}${
          key.last_used_at ? `${t("，最後使用")} ${when(key.last_used_at)}` : t("，還沒被用過")
        }${t("。")}`,
        approved
          ? `${t("目前已配對的裝置是「")}${approved.name}${t("」")}${
              approved.tokenIssuedAt ? t("（簽章已發出）") : t("（核准了，但 App 還沒拿到簽章）")
            }${t("。要換裝置必須先解除配對。")}`
          : t("目前沒有配對的裝置。在配對之前，這把金鑰只是一串識別碼 —— 什麼都打不開。"),
        t("這把金鑰是**識別碼**，不是憑證：它唯一能做的是送一筆配對申請。真正證明身分的是配對時平台簽給 App 的那張票。repo 裡出現它不等於別人能用它。"),
        t("重新產生金鑰前必須先解除配對：金鑰一換，原來那台機器就再也無法連上（要重新配對）。"),
      ]
    : [
        t("還沒有金鑰：Setup 不再自動產生。按下面的「產生 API Key」開始 —— 產生之後才會進到配對流程。"),
        t("在產生金鑰之前、或產生之後還沒配對時，外部打 `/v1/*` 都會是 404：這台機器人的 API 還不存在。"),
      ];

  const pageModel: PageModel = {
    path: "/admin/keys",
    title: "API Key",
    summary: t("這台機器人的識別碼與配對裝置；一台機器人一把，Setup 時不再產生。"),
    facts,
  };

  const keyTable = key
    ? `<div class="overflow-x-auto rounded-xl border border-base-300">
         <table class="table bg-base-100">
           <thead><tr><th>${esc(t("名稱"))}</th><th>${esc(t("前綴"))}</th><th>Scopes</th><th>${esc(t("狀態"))}</th><th>${esc(t("建立時間"))}</th><th>${esc(t("最後使用"))}</th></tr></thead>
           <tbody><tr>
             <td class="font-medium">${esc(key.name)}</td>
             <td class="font-mono text-xs">${esc(key.prefix)}…</td>
             <td class="text-xs">${esc(key.scopes)}</td>
             <td>${status}</td>
             <td class="text-xs text-base-content/60">${esc(when(key.created_at))}</td>
             <td class="text-xs text-base-content/60">${key.last_used_at ? esc(when(key.last_used_at)) : "—"}</td>
           </tr></tbody>
         </table>
       </div>`
    : `<div class="rounded-xl border border-dashed border-base-300 bg-base-100 p-8 text-center">
         ${status}
         <p class="mt-2 text-sm text-base-content/50">
           ${esc(t("還沒有 API Key。Setup 不再自動產生 —— 按下面的「產生 API Key」才會開始。"))}
         </p>
       </div>`;

  const approvedBlock = approved
    ? `<div class="rounded-lg border border-success/40 bg-success/5 p-4">
         <div class="flex flex-wrap items-start justify-between gap-3">
           <div>
             <div class="text-sm font-medium">${esc(approved.name)} ${badge(t(DEVICE_LABEL.approved), "success")}</div>
             <div class="mt-1 text-xs text-base-content/60">
                ${esc(t("配對於"))} ${esc(when(approved.approvedAt))}${esc(t("；\n               最近連線"))} ${approved.lastSeenAt ? esc(when(approved.lastSeenAt)) : "—"}${
                 approved.lastSeenIp ? `${t("（")}${esc(approved.lastSeenIp)}${t("）")}` : ""
               }
             </div>
           </div>
           <form method="post" action="/admin/keys/devices/${esc(approved.id)}/revoke"
                 onsubmit="${confirmCall(
                   `${t("解除配對後，「")}${approved.name}${t("」會再也無法連上（所有請求 401）。要恢復必須重新配對。要繼續？")}`,
                 )}">
             <button class="btn btn-error btn-outline btn-sm" type="submit">${esc(t("解除配對"))}</button>
           </form>
         </div>
       </div>`
    : "";

  const pendingBlock =
    pendingDevices.length > 0
      ? `<div class="mt-3 rounded-lg border border-base-300 p-4">
           <div class="text-sm font-medium">${esc(t("待核准的申請"))}</div>
           <p class="mt-1 text-xs text-base-content/60">
             ${esc(t("把 App 啟動時印在 log 上的 6 位數打進來。名字是 App 自己報的、可以重複，"))}
             <b>${esc(t("配對碼才是分辨哪一筆是自己那台的東西"))}</b>${esc(t("。"))}
           </p>
           <ul class="mt-2 space-y-1 text-sm">
             ${pendingDevices
               .map(
                 (device) => `<li class="flex flex-wrap items-center justify-between gap-2">
                   <span>
                     <b>${esc(device.name)}</b>
                     <span class="text-xs text-base-content/50">
                       ${esc(t("提出於"))} ${esc(when(device.createdAt))}${
                         device.lastSeenIp ? `${t("、來自")} ${esc(device.lastSeenIp)}` : ""
                       }
                     </span>
                   </span>
                   <form method="post" action="/admin/keys/devices/${esc(device.id)}/revoke">
                     <button class="btn btn-ghost btn-xs" type="submit">${esc(t("拒絕"))}</button>
                   </form>
                 </li>`,
               )
               .join("")}
           </ul>
           <form method="post" action="/admin/keys/pairing/approve" class="mt-3 flex flex-wrap items-end gap-2">
             <label class="form-control">
               <span class="label-text text-xs">${esc(t("配對碼（App log 上那一組）"))}</span>
               <input class="input input-bordered input-sm w-40 font-mono tracking-widest"
                      name="code" inputmode="numeric" autocomplete="off" maxlength="7"
                      placeholder="123456" required />
             </label>
             <button class="btn btn-primary btn-sm" type="submit">${esc(t("核准配對"))}</button>
           </form>
         </div>`
      : "";

  const windowBlock = approved
    ? ""
    : pairing.open
      ? `<div class="mt-3 rounded-lg border border-info/40 bg-info/5 p-3 text-sm">
           <div class="flex flex-wrap items-center justify-between gap-3">
             <div>
               ${esc(t("配對窗口開到"))} <b>${esc(when(pairing.until))}</b>${esc(t("。啟動 App 後端\n               （它會送"))} <code class="font-mono text-xs">POST /v1/device/pair</code>${esc(t("），\n               再把它 log 上的 6 位數打進來核准。"))}
             </div>
             <form method="post" action="/admin/keys/pairing/close">
               <button class="btn btn-ghost btn-xs" type="submit">${esc(t("關閉窗口"))}</button>
             </form>
           </div>
         </div>`
      : `<div class="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-dashed border-base-300 p-3 text-sm text-base-content/60">
           <div>${esc(t("還沒配對任何裝置。要接上 App 後端，先開一個 10 分鐘的配對窗口。"))}</div>
           <form method="post" action="/admin/keys/pairing/open">
             <button class="btn btn-outline btn-sm" type="submit"${key ? "" : " disabled"}>${esc(t("開始配對"))}</button>
           </form>
         </div>`;

  const pairingCard = `<div class="rounded-xl border border-base-300 bg-base-100 p-5">
      <div class="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 class="font-semibold">${esc(t("配對的裝置"))}</h3>
          <p class="mt-1 max-w-2xl text-sm text-base-content/60">
            ${esc(t("一台機器人只配對一台機器。未核准的申請什麼都打不開；核准只存在於這個頁面（瀏覽器 session）。"))}
          </p>
        </div>
        <div class="text-xs text-base-content/50">${
          pendingDevices.length > 0 ? `${t("待核准")} ${pendingDevices.length} ${t("筆")}` : t("沒有待核准的申請")
        }</div>
      </div>
      ${key ? "" : `<p class="mt-3 rounded-lg bg-warning/10 p-3 text-sm">${esc(t("先產生 API Key，才會有東西可以配對。"))}</p>`}
      ${approvedBlock}
      ${pendingBlock}
      ${windowBlock}
      ${
        lastRevoked
          ? `<p class="mt-3 text-xs text-base-content/50">
               ${esc(t("上一次配對的是「"))}${esc(lastRevoked.name)}${esc(t("」，已於"))} ${esc(when(lastRevoked.revokedAt))} ${esc(t("解除。"))}
             </p>`
          : ""
      }
    </div>`;

  return layout({
    title: "API Key",
    user,
    active: "/admin/keys",
    pageModel,
    content: `
      ${pageHeader("API Key", t("這台機器人的識別碼與配對裝置；一台機器人一把，Setup 時不再產生。"))}
      ${
        notice
          ? `<div class="alert alert-success mb-4"><div>${esc(notice)}</div></div>`
          : ""
      }
      ${error ? `<div class="alert alert-error mb-4"><div>${esc(error)}</div></div>` : ""}
      ${
        newPlain
          ? `<div class="alert alert-success mb-5 items-start">
               <div>
                 <div class="font-semibold">${esc(t("新的 API Key 已產生"))}</div>
                 <p class="mt-1 text-sm">${esc(t("請立即複製，關閉後不會再顯示。接著按「開始配對」把 App 後端接上。"))}</p>
                 <code class="mt-2 block overflow-x-auto rounded-lg bg-base-100 p-3 text-xs">${esc(newPlain)}</code>
               </div>
             </div>`
          : ""
      }
      <div class="grid gap-5">
        ${keyTable}
        ${pairingCard}
        <div class="rounded-xl border border-base-300 bg-base-100 p-5">
          <h3 class="font-semibold">${esc(t("兩張票，各管一件事"))}</h3>
          <div class="mt-3 grid gap-3 md:grid-cols-2">
            <div class="rounded-lg border border-base-300 p-3">
              <div class="text-sm font-medium">${esc(t("API Key（"))}<code class="font-mono text-xs">sk_live_…</code>${esc(t("）"))}</div>
              <p class="mt-1 text-sm text-base-content/60">
                <b>${esc(t("識別碼"))}</b>${esc(t("，不是憑證。它唯一能做的是送一筆配對申請 ——\n                光有它打不開任何入口，所以 commit 進 repo 也不等於洩漏。"))}
              </p>
            </div>
            <div class="rounded-lg border border-base-300 p-3">
              <div class="text-sm font-medium">${esc(t("裝置憑證（配對時 platform 簽的）"))}</div>
              <p class="mt-1 text-sm text-base-content/60">
                <b>${esc(t("憑證"))}</b>${esc(t("。核准後 App 拿到簽章、存在 repo 外，之後每個請求都帶它。\n                解除配對＝它下一個請求就 401。"))}
              </p>
            </div>
          </div>
          <p class="mt-2 text-sm text-base-content/60">
            ${esc(t("短期存取權杖（"))}<code class="font-mono text-xs">POST /v1/token</code>${esc(t("）不在這裡產生：\n            App 後端拿裝置憑證去換，給瀏覽器／手機用（預設 900 秒，"))}<b>${esc(t("只能聊天，碰不到插槽資料"))}</b>${esc(t("）。"))}
          </p>
          <pre class="mt-3 overflow-x-auto rounded-lg bg-base-200 p-3 text-xs">curl -X POST http://localhost:7000/v1/device/pair \
  -H "Content-Type: application/json" \
  -d '{"api_key":"sk_live_…","name":"prod-backend","code":"123456"}'</pre>
        </div>
        <div class="rounded-xl border border-base-300 bg-base-100 p-5">
          <div class="flex flex-wrap items-start justify-between gap-3">
            <div class="max-w-2xl text-sm text-base-content/70">
              <p>${esc(t("要接第二個 App？"))}<b>${esc(t("再部署一台機器人"))}</b>${esc(t("：一台機器人服務一個 App，庫、助手、貨都各管各的。"))}</p>
              <p class="mt-1">${esc(t("下線沒有綁"))} <code class="font-mono">ai</code>${esc(t("／"))}<code class="font-mono">agent</code> ${esc(t("時，執行會交上線代跑（"))}<code class="font-mono">/api/upline/run</code>${esc(t("）—— 模型設定只需要在上線填一次。"))}</p>
              ${
                approved
                  ? `<p class="mt-2 rounded-lg bg-warning/10 p-3">
                       ${esc(t("「"))}${esc(approved.name)}${esc(t("」還在配對中，先解除配對才能重新產生金鑰。"))}
                     </p>`
                  : ""
              }
            </div>
            <form method="post" action="/admin/keys/rotate"
                  onsubmit="${confirmCall(
                    approved
                      ? `${t("「")}${approved.name}${t("」還在配對中，必須先解除配對才能重新產生金鑰。")}`
                      : key
                        ? t("重新產生後，目前這把會立刻失效；已經配對的裝置也必須重新配對。要繼續？")
                        : t("產生這台機器人的 API Key？它只會顯示這一次。"),
                  )}">
              <button class="btn btn-outline btn-sm" type="submit"${approved ? " disabled" : ""}>
                ${key ? t("重新產生") : t("產生 API Key")}
              </button>
            </form>
          </div>
        </div>
      </div>
    `,
  });
}
