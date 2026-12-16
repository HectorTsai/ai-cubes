/**
 * 「下線」頁（`/downline`）：**誰能來我這裡拿貨**（規格 §4〈下線的門〉）。
 *
 * 這一頁只管名冊與那一組「交給對方的三樣東西」；門的政策在那顆 Cube 的設定裡
 * （`/bindings/downstream` 的設定分頁），貨在貨架（`/shelf`）。刻意不把三者混在
 * 一頁：換一顆門的 Cube 不該把名冊也畫進來，反之亦然。
 *
 * 畫面上由上而下回答：
 *
 * 1. **門開了沒、有沒有貨**（兩個插槽各自獨立，缺哪一邊就講哪一邊）。
 * 2. **申請**（對方自己按申請就會出現在這裡；同意＝此刻才發憑據，而且只用它的
 *    公鑰封存 —— 這一頁看不到明文，平台也存不到）。
 * 3. **對方要填什麼**（上線的根網址；`/api/…` 由它的上線 Cube 自己接）。
 * 4. **誰是下線**（名冊；憑據只顯示前綴，撤銷就是撤銷那一列）。
 *
 * 「管理員直接發憑據」留著，給「對方不是 Ai-Cubes、不會按申請」的情況（curl、
 * 另一套系統）。兩條路最後都進同一張名冊。
 */

import type { PageModel, SessionUser } from "@aicubes/shared";
import { DEFAULT_DOWNLINE_SCOPES, MAX_AUTO_DOWNLINES, publicKeyFingerprint } from "@aicubes/kernel";
import type {
  DownlineApplicationState,
  DownlineApplicationView,
  DownlineView,
} from "@aicubes/kernel";
import { confirmAttr, esc, flashBlock, layout, pageHeader, table } from "./layout";
import { listFacts } from "./page-facts";
import { t } from "../i18n";

/** 一列狀態（「門」「貨」兩張卡共用）。 */
function slotCard(input: {
  title: string;
  bound: string | null;
  href: string;
  what: string;
  missing: string;
}): string {
  const ok = Boolean(input.bound);
  return `<div class="card border ${ok ? "border-success/40" : "border-warning/50"} bg-base-100">
    <div class="card-body gap-2 p-4">
      <div class="flex items-center justify-between gap-2">
        <h3 class="font-semibold">${esc(input.title)}</h3>
        ${
          ok
            ? `<span class="badge badge-success badge-sm">${esc(t("已綁定"))}</span>`
            : `<span class="badge badge-warning badge-sm">${esc(t("未綁定"))}</span>`
        }
      </div>
      <p class="text-xs text-base-content/70">${
        ok ? `${esc(t("目前："))}<span class="font-mono">${esc(input.bound ?? "")}</span>` : esc(input.missing)
      }</p>
      <p class="text-[11px] text-base-content/50">${esc(input.what)}</p>
      <div class="pt-1"><a class="link text-xs" href="${esc(input.href)}">${ok ? t("改綁或改設定") : t("去綁定")}</a></div>
    </div>
  </div>`;
}

/** 申請狀態 → 中文與顏色。`revoked` 是「同意過，後來撤銷」（真相在名冊）。 */
export function applicationStateLabel(state: DownlineApplicationState): {
  text: string;
  badge: string;
} {
  switch (state) {
    case "pending":
      return { text: t("未決定"), badge: "badge-warning" };
    case "approved":
      return { text: t("已同意"), badge: "badge-success" };
    case "rejected":
      return { text: t("已拒絕"), badge: "badge-error" };
    case "superseded":
      return { text: t("已被新申請取代"), badge: "badge-ghost" };
    case "revoked":
      return { text: t("已撤銷"), badge: "badge-ghost" };
    default:
      return { text: state, badge: "badge-ghost" };
  }
}

function when(ms: number | null): string {
  if (!ms) return "—";
  return new Date(ms).toLocaleString("zh-TW", { hour12: false });
}

/**
 * 申請方送來的那把公鑰的指紋（壞掉就 `null`，不讓一筆爛申請把整頁弄成 500）。
 *
 * 對方在自己的「上線申請」卡上顯示「我的公鑰指紋」；兩邊拿出來對，對得上就代表
 * 同意時**加密給的真的是它**。對不上＝中間人換掉過那把公鑰，那時按「同意」等於
 * 把憑據交給攻擊者。
 */
function applicationFingerprint(publicKey: string | null | undefined): string | null {
  if (!publicKey) return null;
  try {
    return publicKeyFingerprint(publicKey);
  } catch {
    return null;
  }
}

/**
 * 下線頁。
 *
 * `newPlain` 只在**剛建立**那一次出現：平台只存 HMAC，之後任何一頁都拿不回明文
 * （跟 API Key 同一個做法）。
 */
export function downlinePage(input: {
  user: SessionUser;
  /** 門（`downstream` 插槽）綁的 Cube；`null`＝沒綁。 */
  doorCubeId: string | null;
  /** 貨（`marketplace` 插槽）綁的 Cube；`null`＝沒綁。 */
  marketCubeId: string | null;
  downlines: DownlineView[];
  /** 對方自己送的申請（新→舊）。`state` 已含名冊的撤銷。 */
  applications: (DownlineApplicationView & { state: DownlineApplicationState })[];
  /** 給下線的 `baseUrl`（`publicUrl` ＋ `/api/marketplace`）。 */
  endpointUrl: string;
  /** 這台自己的簽章公鑰指紋（對方釘住的那一把應該一樣；算不出來就是 `null`）。 */
  signingFingerprint?: string | null;
  /** 申請的審查方式（`manual`／`auto`）；卡片就在申請表上方。 */
  review?: "manual" | "auto";
  newPlain?: string | null;
  newLabel?: string | null;
  ok?: string | null;
  error?: string | null;
}): string {
  const { user, doorCubeId, marketCubeId, downlines, applications, endpointUrl, newPlain, newLabel } =
    input;
  const pending = applications.filter((row) => row.state === "pending");
  const review = input.review ?? "manual";
  /** 上線的根網址：對方要填的那一個（`/api/…` 由它的上線 Cube 自己接）。 */
  const rootUrl = input.endpointUrl.replace(/\/api\/marketplace$/, "");
  const live = downlines.filter((row) => !row.revoked_at);
  const doorOpen = Boolean(doorCubeId);
  const hasGoods = Boolean(marketCubeId);

  const rows = downlines.map((row) => {
    const revoked = Boolean(row.revoked_at);
    return `<tr class="${revoked ? "opacity-60" : ""}">
      <td>
        <div class="font-medium">${esc(row.label)}</div>
        ${row.note ? `<div class="text-[11px] text-base-content/50">${esc(row.note)}</div>` : ""}
        <div class="font-mono text-[11px] text-base-content/40">${esc(row.id)}</div>
      </td>
      <td class="whitespace-nowrap font-mono text-xs">${esc(row.prefix)}…</td>
      <td class="whitespace-nowrap text-xs">${esc(row.scopes)}</td>
      <td class="whitespace-nowrap text-xs text-base-content/60">${esc(when(row.created_at))}</td>
      <td class="whitespace-nowrap text-xs text-base-content/60">${esc(when(row.last_used_at))}</td>
      <td class="whitespace-nowrap">
        ${
          revoked
            ? `<span class="badge badge-ghost badge-sm">${esc(t("已撤銷"))}</span>`
            : `<span class="badge badge-success badge-sm">${esc(t("有效"))}</span>`
        }
      </td>
      <td class="whitespace-nowrap">
        ${
          revoked
            ? ""
            : `<form method="post" action="/downline/${encodeURIComponent(row.id)}/revoke" class="inline"
                 ${confirmAttr(t("撤銷「{name}」的憑據？對方下一次請求就會被拒絕（要恢復就重新發一支）。", { name: row.label }))}>
                 <button class="btn btn-ghost btn-xs text-error" type="submit">${esc(t("撤銷"))}</button>
               </form>`
        }
      </td>
    </tr>`;
  });

  /** 申請列：待決定的排前面（畫面一打開就知道要按哪裡）。 */
  const applicationRows = [...applications]
    .sort((a, b) => {
      const rank = (row: typeof a) => (row.state === "pending" ? 0 : 1);
      return rank(a) - rank(b);
    })
    .map((row) => {
      const state = applicationStateLabel(row.state);
      const actionable = row.state === "pending";
      const fingerprint = applicationFingerprint(row.public_key);
      return `<tr class="${actionable ? "" : "opacity-80"}">
      <td>
        <div class="font-medium">${esc(row.label)}</div>
        ${row.source ? `<div class="font-mono text-[11px] text-base-content/50">${esc(row.source)}</div>` : ""}
        <div class="font-mono text-[11px] text-base-content/40">${esc(row.id)}</div>
        ${fingerprint ? `<div class="font-mono text-[11px] text-base-content/50" title="${esc(t("對方公鑰指紋"))}">🔑 ${esc(fingerprint)}</div>` : ""}
      </td>
      <td class="whitespace-nowrap">
        <span class="badge badge-sm ${state.badge}">${esc(state.text)}</span>
        ${row.sealed ? `<div class="mt-1 text-[10px] text-base-content/50">${esc(t("憑據已封存"))}</div>` : ""}
      </td>
      <td class="whitespace-nowrap text-xs text-base-content/60">${esc(when(row.created_at))}</td>
      <td class="whitespace-nowrap text-xs text-base-content/60">
        ${row.decided_at ? esc(when(row.decided_at)) : "—"}
        ${row.decided_by ? `<div class="text-[10px] text-base-content/40">${esc(row.decided_by)}</div>` : ""}
        ${row.notified_at ? `<div class="text-[10px] text-base-content/40">${esc(t("已通知"))} ${esc(when(row.notified_at))}</div>` : ""}
      </td>
      <td class="whitespace-nowrap">
        ${
          actionable
            ? `<div class="flex flex-wrap gap-1">
                 <form method="post" action="/downline/applications/${encodeURIComponent(row.id)}/approve" class="inline">
                   <input class="input input-bordered w-36 font-mono text-[10px]" name="scopes"
                     value="${esc(DEFAULT_DOWNLINE_SCOPES.join(","))}" title="${esc(t("核准的範圍（逗號分隔）：marketplace:read＝拿貨、run:execute＝代執行"))}" aria-label="${esc(t("核准的範圍"))}" />
                   <button class="btn btn-primary btn-xs" type="submit">${esc(t("同意"))}</button>
                 </form>
                 <form method="post" action="/downline/applications/${encodeURIComponent(row.id)}/reject" class="inline"
                   ${confirmAttr(t("拒絕「{name}」的申請？（對方可以重新申請）", { name: row.label }))}>
                   <button class="btn btn-ghost btn-xs text-error" type="submit">${esc(t("不同意"))}</button>
                 </form>
               </div>`
            : ""
        }
      </td>
    </tr>`;
    });

  const applicationCard = `<div class="card mt-4 border border-base-300 bg-base-100">
    <div class="card-body gap-3">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <h2 class="font-semibold">${esc(t("下線申請"))}</h2>
        ${
          pending.length > 0
            ? `<span class="badge badge-warning badge-sm">${esc(pending.length)} ${esc(t("筆未決定"))}</span>`
            : `<span class="badge badge-ghost badge-sm">${esc(t("沒有未決定的申請"))}</span>`
        }
      </div>
      <form method="post" action="/downline/review" class="rounded-lg border border-base-300 p-3">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div class="text-sm font-semibold">${esc(t("審查方式"))}</div>
            <p class="text-xs text-base-content/60">
              <b>${esc(t("人工"))}</b>${esc(t("：每一筆都要你按同意（預設）。"))}<b>${esc(t("自動"))}</b>${esc(t("：受理後當場核准、同一次回應就給憑據，\n              名冊上限"))} ${MAX_AUTO_DOWNLINES} ${esc(t("台（只是防呆值，不是容量上限）；申請端點另有速率上限。\n              切回人工不會撤銷先前自動核准的那幾台。"))}
            </p>
          </div>
          <div class="flex gap-2">
            <label class="flex items-center gap-1 text-xs">
              <input class="radio radio-sm" type="radio" name="review" value="manual" ${review === "manual" ? "checked" : ""} />
              ${esc(t("人工"))}
            </label>
            <label class="flex items-center gap-1 text-xs">
              <input class="radio radio-sm" type="radio" name="review" value="auto" ${review === "auto" ? "checked" : ""} />
              ${esc(t("自動"))}
            </label>
            <button class="btn btn-sm btn-ghost" type="submit">${esc(t("儲存"))}</button>
          </div>
        </div>
      </form>
      <p class="text-xs text-base-content/60">
        ${esc(t("對方在"))}<span class="font-semibold">${esc(t("它自己那一台"))}</span>${esc(t("的「上線插槽 → 設定」填這台的網址、按「申請」，就會出現在下面。\n        按"))}<span class="font-semibold">${esc(t("同意"))}</span>${esc(t("的那一刻才產生憑據，而且只用申請時收到的那把公鑰封存 ——\n        這一頁看不到明文，平台也存不到；只有對方解得開。"))}
      </p>
      ${
        doorOpen
          ? ""
          : `<div class="alert alert-warning items-start"><div class="text-xs">${esc(t("「下線插槽」沒綁時不受理申請（對方會拿到"))} <span class="font-mono">403 downstream.closed</span>${esc(t("）：沒有門就沒有「誰能進來」這件事。"))}</div></div>`
      }
      ${table(
        [t("申請"), t("狀態"), t("申請時間"), t("決定"), ""],
        applicationRows,
        doorOpen
          ? t("還沒有人申請：對方在它的「上線插槽 → 設定」填上這台的網址、按申請，這裡就會出現。")
          : t("「下線插槽」綁好之後，這裡才會收到申請。"),
      )}
    </div>
  </div>`;

  const tokenBlock = newPlain
    ? `<div class="alert alert-success mt-3 items-start">
         <div class="min-w-0">
           <div class="font-semibold">${esc(t("「"))}${esc(newLabel ?? "")}${esc(t("」的憑據（只顯示這一次）"))}</div>
           <p class="mt-1 text-xs">${esc(t("複製下來交給對方，填在它的「上線插槽 → HTTP 上線 → UPLINE_TOKEN」。關掉這一頁就再也拿不回來；掉了就撤銷、重新發一支。"))}</p>
           <pre class="mt-2 overflow-x-auto rounded bg-base-300/60 p-2 font-mono text-[11px]">${esc(newPlain)}</pre>
         </div>
       </div>`
    : "";

  const pageModel: PageModel = {
    path: "/downline",
    title: t("下線"),
    summary:
      t("誰能來我這裡拿貨：門（downstream 插槽）決定放不放行，貨（marketplace 插槽＋我的貨架）決定他拿得到什麼。憑據在這裡發與撤銷。"),
    facts: [
      `${t("門（downstream 插槽）：")}${doorOpen ? `${t("已綁定")} ${doorCubeId}` : t("未綁定（這台不收下線）")}${t("。")}`,
      `${t("貨（marketplace 插槽）：")}${hasGoods ? `${t("已綁定")} ${marketCubeId}` : t("未綁定（沒有貨可以給）")}${t("。")}`,
      `${t("名冊：")}${downlines.length} ${t("筆，其中有效")} ${live.length} ${t("筆。")}`,
      `${t("申請：")}${applications.length} ${t("筆，其中待決定")} ${pending.length} ${t("筆（同意的那一刻才產生憑據）。")}`,
      `${esc(t("給下線的取貨位址："))}${endpointUrl}${esc(t("（清單在 /index.json，檔案在 /files/"))}<id>@${esc(t("\u003c版本>.zip）。"))}`,
      ...listFacts(
        t("下線申請（名字 · 狀態）"),
        applications.map((row) => `${row.label} · ${applicationStateLabel(row.state).text}`),
      ),
      ...listFacts(
        t("下線名冊（名字 · id · 狀態）"),
        downlines.map(
          (row) => `${row.label} · ${row.id}${t("（")}${row.revoked_at ? t("已撤銷") : t("有效")}${t("、")}${row.scopes}${t("）")}`,
        ),
      ),
      t("憑據只在建立的那一次顯示明文（平台只存 HMAC）。撤銷是寫入撤銷時間，對方下一次請求就是 401。"),
      t("四種組合都合法：有門沒貨（只分享 AI，或還沒上架）、有貨沒門（沒人進得來，畫面會提示）、兩者都有（完整上線）、兩者都沒有（純下線，預設）。"),
    ],
  };

  return layout({
    title: t("下線"),
    user,
    active: "/downline",
    pageModel,
    content: `
      ${pageHeader(
        t("下線"),
        t("誰能來這台機器人拿貨：門與貨是兩個插槽，憑據在這裡發。"),
      )}
      ${flashBlock({ ok: input.ok ?? undefined, error: input.error ?? undefined })}

      <div class="grid gap-3 md:grid-cols-2">
        ${slotCard({
          title: t("門 · 下線插槽"),
          bound: doorCubeId,
          href: "/bindings/downstream",
          what: t("政策（開放與否、放行哪幾台、給哪些範圍）在那顆 Cube 的設定裡；名冊在這一頁。"),
          missing: t("沒有門＝沒人進得來（平台照常執行，這台就是純下線）。"),
        })}
        ${slotCard({
          title: t("貨 · 市集插槽"),
          bound: marketCubeId,
          href: "/bindings/marketplace",
          what: t("貨的內容是「我的貨架」：含授權（不可轉售）的商品留在貨架，但不會被端出去。"),
          missing: t("沒有貨＝有門也拿不到東西；對方會看到「有開放收下線，但沒有市集」。"),
        })}
      </div>

      ${
        doorOpen && !hasGoods
          ? `<div class="alert alert-warning mt-3 items-start">
               <div class="text-xs">${esc(t("門已經開了，但沒有綁市集插槽：下線連得進來、卻什麼都拿不到。要嘛綁一顆給它貨，要嘛把門解綁（沒有門＝明確不收下線，對方看到的訊息才不會誤導）。"))}</div>
             </div>`
          : ""
      }

      ${applicationCard}

      <div class="card mt-4 border border-base-300 bg-base-100">
        <div class="card-body gap-3">
          <h2 class="font-semibold">${esc(t("對方要填什麼"))}</h2>
          <p class="text-xs text-base-content/60">
            ${esc(t("在"))}<span class="font-semibold">${esc(t("對方那一台"))}</span>${esc(t("：上線插槽 → 綁「HTTP 上線」→ 設定頁籤 → 填下面這一個網址 → 按「申請」。\n            網址"))}<b>${esc(t("只填到根目錄"))}</b>${esc(t("："))}<span class="font-mono">/api/marketplace</span>${esc(t("、"))}<span class="font-mono">/api/downline/…</span> ${esc(t("那些路徑由它的上線 Cube 自己接（它會先讀"))}
            <span class="font-mono">/.well-known/aicubes</span> ${esc(t("問這一台開放了什麼）。"))}
          </p>
          <div class="grid gap-2 text-xs md:grid-cols-2">
            <div>
              <div class="text-base-content/50">${esc(t("上線網址（根目錄）"))}</div>
              <pre class="mt-1 overflow-x-auto rounded bg-base-300/60 p-2 font-mono text-[11px]">${esc(rootUrl)}</pre>
            </div>
            <div>
              <div class="text-base-content/50">${esc(t("清單端點（對方自己找得到，不用填）"))}</div>
              <pre class="mt-1 overflow-x-auto rounded bg-base-300/60 p-2 font-mono text-[11px]">${esc(endpointUrl)}/index.json</pre>
            </div>
          </div>
          <p class="text-[11px] text-base-content/50">
            ${esc(t("對方按了申請之後，這一頁最上面會多一筆"))}<span class="font-semibold">${esc(t("未決定"))}</span>${esc(t("；\n            同意之後它那邊的「市集」選單才會出現。對方不必是 Ai-Cubes——任何會抓"))}
            <span class="font-mono">index.json</span> ${esc(t("＋ 檔案的東西都行（curl、nginx 目錄、另一套系統），那種情況請往下直接發一支憑據給它。"))}
          </p>
          <p class="text-[11px] text-base-content/50">
            ${esc(t("錯誤對照："))}<span class="font-mono">403 downstream.closed</span>${esc(t("＝這台沒開門（插槽沒綁）；"))}
            <span class="font-mono">401 downstream.denied</span>${esc(t("＝憑據不對或已撤銷、或門不放行；"))}
            <span class="font-mono">403 downstream.no_marketplace</span>${esc(t("＝有門沒貨。\n            先把位址貼到瀏覽器開"))} <span class="font-mono">/.well-known/aicubes</span>${esc(t("，它會告訴你這一台開放了什麼。"))}
          </p>
          <div class="rounded bg-base-300/40 p-2 text-[11px] leading-relaxed">
            <div class="font-semibold text-base-content/70">${esc(t("金鑰指紋（用講的對一次）"))}</div>
            ${input.signingFingerprint ? `<div>${esc(t("這台的簽章金鑰："))}<span class="font-mono">${esc(input.signingFingerprint)}</span></div>` : ""}
            <p class="mt-1 text-base-content/50">
              ${esc(t("申請列上那組是"))}<b>${esc(t("對方送來的公鑰"))}</b>${esc(t("指紋，請跟它畫面的「我的公鑰指紋」對；\n              上面這組是這台的簽章金鑰，請跟它畫面的「上線簽章金鑰指紋」對。兩邊都一樣才按同意 ——\n              申請制只靠第一次接觸（TLS）撐著，中間人換掉公鑰時兩邊畫面都不會壞，只有數字會不一樣。"))}
            </p>
          </div>
        </div>
      </div>

      <form method="post" action="/downline" class="card mt-4 border border-base-300 bg-base-100">
        <div class="card-body gap-3">
          <h2 class="font-semibold">${esc(t("直接發一支憑據（對方不會按申請時）"))}</h2>
          <p class="text-xs text-base-content/60">
            ${esc(t("收下線是"))}<span class="font-semibold">${esc(t("批准制"))}</span>${esc(t("：這是你主動發憑據給某台機器人（curl、另一套系統、或對方連不上申請端點）。\n            憑據建立後只顯示一次，要自己複製給對方。"))}
          </p>
          <div class="grid gap-3 md:grid-cols-2">
            <label class="form-control">
              <span class="label-text">${esc(t("名字"))}</span>
              <input class="input input-bordered input-sm" name="label" maxlength="120" required placeholder="${esc(t("例如：A 店的機器人"))}" />
            </label>
            <label class="form-control">
              <span class="label-text">${esc(t("備註（選填）"))}</span>
              <input class="input input-bordered input-sm" name="note" maxlength="200" placeholder="${esc(t("例如：只給它 skill 與 assistant"))}" />
            </label>
            <label class="form-control md:col-span-2">
              <span class="label-text">${esc(t("範圍（逗號分隔，留空＝只給拿貨）"))}</span>
              <input class="input input-bordered input-sm font-mono text-xs" name="scopes" maxlength="200"
                placeholder="marketplace:read" />
              <span class="mt-1 text-[11px] text-base-content/50">
                <span class="font-mono">marketplace:read</span>${esc(t("＝拿貨；"))}<span class="font-mono">run:execute</span>${esc(t("＝請這台**代執行**（本機沒有 ai／agent 時把整場 run 交給它跑，會用掉這台的模型額度）。\n                門的設定還會再收窄一次，兩邊都有才給。"))}
              </span>
            </label>
          </div>
          <div class="flex items-center justify-end">
            <button class="btn btn-primary btn-sm" type="submit" ${doorOpen ? "" : "disabled"}>${esc(t("建立憑據"))}</button>
          </div>
          ${doorOpen ? "" : `<p class="text-[11px] text-warning">${esc(t("先綁定「下線插槽」才能發憑據：沒有門的話憑據發了也用不了。"))}</p>`}
        </div>
      </form>

      ${tokenBlock}

      <div class="mt-5 flex flex-wrap items-center gap-2">
        <span class="badge badge-ghost badge-sm">${esc(t("共"))} ${esc(downlines.length)} ${esc(t("筆"))}</span>
        <span class="badge badge-success badge-sm">${esc(t("有效"))} ${esc(live.length)}</span>
      </div>

      <div class="mt-3">
        ${table(
          [t("下線"), t("憑據前綴"), t("範圍"), t("建立"), t("最後使用"), t("狀態"), ""],
          rows,
          t("還沒有下線：先綁定「下線插槽」，再在上面建立一組憑據交給對方。"),
        )}
      </div>
    `,
  });
}
