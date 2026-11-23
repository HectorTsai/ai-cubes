import type { CubeVersionRecord, PageModel, SessionUser } from "@aicubes/shared";
import type {
  ApiKeyView,
  AuditRow,
  InstallationView,
  RecentRun,
  SkillRecord,
  UsageSummary,
  WorkspaceUsageRow,
} from "@aicubes/kernel";
import type { AuditFilterForm } from "../services/audit-query";
import { badge, esc, flashBlock, layout, pageHeader, pager, statCard, table } from "./layout";
import { auditFilterBar } from "./audit-bar";
import { extensionRack, eyeState, robotSVG, slotState } from "./robot";
import type { SlotStatus } from "../services/bootstrap";

const typeNames: Record<string, string> = {
  "marketplace-cube": "Marketplace",
  "ai-cube": "AI",
  "agent-cube": "Agent",
  "policy-cube": "Policy",
  "db-cube": "Database",
  "store-cube": "Store",
  "auth-cube": "Auth",
  "audit-cube": "Audit",
  "tool-cube": "Tool",
  skill: "Skill",
  assistant: "Assistant",
};

export function developerDashboard(input: {
  user: SessionUser;
  summary: UsageSummary;
  runs: RecentRun[];
  plan: { agent: InstallationView | null; ai: InstallationView | null };
  skills: SkillRecord[];
}): string {
  const { user, summary, runs, plan, skills } = input;
  const runRows = runs.slice(0, 6).map(
    (run) => `<tr>
      <td class="font-mono text-xs">${esc(run.id)}</td>
      <td>${esc(run.model || "—")}</td>
      <td>${badge(run.status, run.status === "completed" ? "success" : run.status === "failed" ? "error" : "warning")}</td>
      <td class="text-right">${esc(run.latency_ms ?? 0)} ms</td>
      <td class="text-right text-xs text-base-content/60">${esc(new Date(run.started_at).toLocaleString("zh-TW"))}</td>
    </tr>`,
  );
  /*
   * 這一頁的資料（給右側助手）：助手看不到畫面，只知道路徑時問「這頁能做什麼」
   * 只能婉拒。把四張數字卡、生效中的 Cube、快速開始的 curl、最近執行表寫成
   * 事實，並帶上這一輪真正的數字。
   */
  const avgLatency = summary.total_runs
    ? `${Math.round(summary.total_latency_ms / summary.total_runs)} ms`
    : "—";
  const pageModel: PageModel = {
    path: "/app",
    title: "開發者總覽",
    summary:
      "工作區的即時狀態：近 30 天的用量數字、目前生效的 Agent／AI／Skills、最近幾筆執行，以及呼叫平台的 curl 範例。",
    facts: [
      `標題是「開發者總覽」，副標是「工作區 ${user.workspaceSlug ?? "（未命名）"} 的即時狀態」；右上角只有一顆按鈕「建立 API Key」，連到 /app/keys。`,
      `四張數字卡是近 30 天統計：請求 ${summary.total_runs} 次、Prompt ${summary.total_prompt_tokens} tokens、Completion ${summary.total_completion_tokens} tokens、平均延遲 ${avgLatency}（沒有任何請求時平均延遲顯示「—」）。`,
      `「目前生效的 Cube」三格：Agent 與 AI 顯示綁定的 Cube 名稱與 cubeId@version（這一輪 Agent＝${plan.agent ? `${plan.agent.version.name} ${plan.agent.version.cubeId}@${plan.agent.version.version}` : "未綁定"}、AI＝${plan.ai ? `${plan.ai.version.name} ${plan.ai.version.cubeId}@${plan.ai.version.version}` : "未綁定"}）；未綁定時寫「未綁定」與下面一行「請設定綁定」。`,
      `第三格是 Skills：目前 ${skills.length} 個啟用，下面列出技能名稱；0 個時寫「未啟用」、下面一行「由平台管理」。`,
      `「調整綁定」連到 /app/bindings，換 Agent／AI 要從那裡改；這一頁只顯示、沒有任何儲存或切換的按鈕。`,
      `「快速開始」卡片是一段 curl 範例（POST /v1/runs、Authorization: Bearer sk_live_…、JSON body 帶 input.messages），下面一顆「打開 Playground」連到 /app/playground。`,
      `「最近執行」表格只列最近 6 筆：Run（id）、Model、狀態、延遲（ms）、時間；狀態 completed 是綠色、failed 紅色、其餘橘色；目前有 ${Math.min(runs.length, 6)} 列。`,
      `沒有任何執行紀錄時，表格位置顯示「還沒有執行紀錄，先到 Playground 試一次。」；逐筆明細、篩選與全平台彙總在 /app/usage。`,
    ],
  };
  return layout({
    title: "開發者總覽",
    user,
    active: "/app",
    pageModel,
    content: `
      ${pageHeader("開發者總覽", `工作區 ${user.workspaceSlug ?? ""} 的即時狀態`, `<a class="btn btn-primary btn-sm" href="/app/keys">建立 API Key</a>`)}
      <div class="grid gap-4 md:grid-cols-4">
        ${statCard("近 30 天請求", summary.total_runs)}
        ${statCard("Prompt tokens", summary.total_prompt_tokens)}
        ${statCard("Completion tokens", summary.total_completion_tokens)}
        ${statCard("平均延遲", summary.total_runs ? `${Math.round(summary.total_latency_ms / summary.total_runs)} ms` : "—")}
      </div>

      <div class="mt-6 grid gap-5 lg:grid-cols-3">
        <div class="card border border-base-300 bg-base-100 lg:col-span-2">
          <div class="card-body">
            <div class="flex items-center justify-between">
              <h2 class="font-semibold">目前生效的 Cube</h2>
              <a class="link text-primary text-sm" href="/app/bindings">調整綁定</a>
            </div>
            <div class="mt-3 grid gap-3 sm:grid-cols-3">
              ${[
                {
                  label: "Agent",
                  value: plan.agent ? plan.agent.version.name : "未綁定",
                  note: plan.agent
                    ? `${plan.agent.version.cubeId}@${plan.agent.version.version}`
                    : "請設定綁定",
                },
                {
                  label: "AI",
                  value: plan.ai ? plan.ai.version.name : "未綁定",
                  note: plan.ai
                    ? `${plan.ai.version.cubeId}@${plan.ai.version.version}`
                    : "請設定綁定",
                },
                {
                  label: "Skills",
                  value: skills.length ? `${skills.length} 個啟用` : "未啟用",
                  note: skills.length ? skills.map((skill) => skill.name).join("、") : "由平台管理",
                },
              ]
                .map(
                  (item) => `<div class="rounded-xl border border-base-300 p-4">
                    <div class="text-xs text-base-content/50">${esc(item.label)}</div>
                    <div class="mt-1 font-medium">${esc(item.value)}</div>
                    <div class="mt-1 text-xs text-base-content/50">${esc(item.note)}</div>
                  </div>`,
                )
                .join("")}
            </div>
          </div>
        </div>
        <div class="card border border-base-300 bg-base-100">
          <div class="card-body">
            <h2 class="font-semibold">快速開始</h2>
            <p class="mt-1 text-sm text-base-content/60">用你的 API Key 呼叫平台。</p>
            <pre class="mt-3 overflow-x-auto rounded-lg bg-base-200 p-3 text-xs">curl -N http://localhost:7000/v1/runs \\
  -H "Authorization: Bearer sk_live_..." \\
  -H "Content-Type: application/json" \\
  -d '{"input":{"messages":[{"role":"user","content":"你好"}]}}'</pre>
            <a class="btn btn-outline btn-sm mt-3" href="/app/playground">打開 Playground</a>
          </div>
        </div>
      </div>

      <div class="mt-6">
        <h2 class="mb-3 font-semibold">最近執行</h2>
        ${table(["Run", "Model", "狀態", "延遲", "時間"], runRows, "還沒有執行紀錄，先到 Playground 試一次。")}
      </div>
    `,
  });
}

export function keysPage(input: {
  user: SessionUser;
  keys: ApiKeyView[];
  newPlain?: string | null;
  error?: string | null;
}): string {
  const { user, keys, newPlain, error } = input;
  const rows = keys.map(
    (key) => `<tr>
      <td class="font-medium">${esc(key.name)}</td>
      <td class="font-mono text-xs">${esc(key.prefix)}…</td>
      <td class="text-xs">${esc(key.scopes)}</td>
      <td>${key.revoked_at ? badge("已撤銷", "error") : key.expires_at ? badge("有期限", "warning") : badge("啟用中", "success")}</td>
      <td class="text-xs text-base-content/60">${esc(new Date(key.created_at).toLocaleString("zh-TW"))}</td>
      <td class="text-right">
        ${
          key.revoked_at
            ? ""
            : `<form method="post" action="/app/keys/${esc(key.id)}/revoke" onsubmit="return confirm('確定撤銷這個 Key？')">
                 <button class="btn btn-ghost btn-xs text-error" type="submit">撤銷</button>
               </form>`
        }
      </td>
    </tr>`,
  );
  const revoked = keys.filter((key) => Boolean(key.revoked_at)).length;
  /*
   * 這一頁的資料（給右側助手）：說明建立表單有哪些欄位、撤銷按下去會怎樣、
   * 金鑰為什麼只看到一次，以及目前有幾把 Key（已撤銷幾把）。
   */
  const pageModel: PageModel = {
    path: "/app/keys",
    title: "API Keys",
    summary:
      "建立與撤銷這個工作區的 API Key；Key 只在建立當下顯示一次，平台只存 hash。",
    facts: [
      "標題旁說明「Key 只在建立時顯示一次，平台只儲存 hash」：新 Key 建立成功後，頁面上方用綠色 alert 完整顯示一次（附一句「請立即複製，關閉後不會再顯示」），離開或重新整理就看不到；建立失敗則是紅色 alert 顯示錯誤。",
      "左邊「建立 Key」表單：名稱（必填、最多 60 字）、Scopes 三個勾選框（runs:create 與 runs:read 預設已勾、models:list 預設不勾）、有效天數（0 = 永久，上限 3650），下方一顆「建立」送出 POST /app/keys。",
      "右邊表格欄位是 名稱、前綴、Scopes、狀態、建立時間、操作；前綴只顯示金鑰開頭（例如 sk_live_ab…），完整金鑰只在建立那一刻出現。",
      "狀態徽章三種：綠色「啟用中」、橘色「有期限」（建立時填了有效天數）、紅色「已撤銷」。",
      "每一列未撤銷的 Key 才有「撤銷」按鈕：按下先跳確認視窗「確定撤銷這個 Key？」，確定後 POST /app/keys/<id>/revoke，撤銷後那一把就不能再用、也不能復原。",
      `目前有 ${keys.length} 把 Key（已撤銷 ${revoked} 把、未撤銷 ${keys.length - revoked} 把）；一把都沒有時表格顯示「還沒有 API Key。」`,
      "這一頁只能建立與撤銷，沒有改名或改 Scopes 的功能（要換就建新的、撤銷舊的）；API Key 屬於工作區，管理員與開發者共用同一套頁面。",
    ],
  };
  return layout({
    title: "API Keys",
    user,
    active: "/app/keys",
    pageModel,
    content: `
      ${pageHeader("API Keys", "Key 只在建立時顯示一次，平台只儲存 hash。")}
      ${
        newPlain
          ? `<div class="alert alert-success mb-5 items-start">
               <div>
                 <div class="font-semibold">新的 API Key 已建立</div>
                 <p class="mt-1 text-sm">請立即複製，關閉後不會再顯示。</p>
                 <code class="mt-2 block overflow-x-auto rounded-lg bg-base-100 p-3 text-xs">${esc(newPlain)}</code>
               </div>
             </div>`
          : ""
      }
      ${error ? `<div class="alert alert-error mb-4"><span>${esc(error)}</span></div>` : ""}
      <div class="grid gap-5 lg:grid-cols-3">
        <form method="post" action="/app/keys" class="card h-fit border border-base-300 bg-base-100">
          <div class="card-body gap-3">
            <h2 class="font-semibold">建立 Key</h2>
            <label class="form-control"><span class="label-text">名稱</span>
              <input class="input input-bordered input-sm" name="name" required maxlength="60" placeholder="production" />
            </label>
            <label class="form-control"><span class="label-text">Scopes</span>
              <label class="label cursor-pointer justify-start gap-2"><input class="checkbox checkbox-sm checkbox-primary" type="checkbox" name="scopes" value="runs:create" checked /> <span class="label-text">runs:create</span></label>
              <label class="label cursor-pointer justify-start gap-2"><input class="checkbox checkbox-sm checkbox-primary" type="checkbox" name="scopes" value="runs:read" checked /> <span class="label-text">runs:read</span></label>
              <label class="label cursor-pointer justify-start gap-2"><input class="checkbox checkbox-sm checkbox-primary" type="checkbox" name="scopes" value="models:list" /> <span class="label-text">models:list</span></label>
            </label>
            <label class="form-control"><span class="label-text">有效天數（0 = 永久）</span>
              <input class="input input-bordered input-sm" type="number" name="expiresInDays" min="0" max="3650" value="0" />
            </label>
            <button class="btn btn-primary btn-sm" type="submit">建立</button>
          </div>
        </form>
        <div class="lg:col-span-2">
          ${table(["名稱", "前綴", "Scopes", "狀態", "建立時間", ""], rows, "還沒有 API Key。")}
        </div>
      </div>
    `,
  });
}

export function catalogPage(input: {
  user: SessionUser;
  versions: CubeVersionRecord[];
  installed: InstallationView[];
}): string {
  const { user, versions, installed } = input;
  const cards = versions.map((version) => {
    const isInstalled = installed.some((inst) => inst.cubeVersionId === version.id);
    return `<div class="card border border-base-300 bg-base-100">
      <div class="card-body gap-2 p-5">
        <div class="flex items-start justify-between gap-2">
          <div>
            <div class="text-xs text-base-content/50">${esc(typeNames[version.type] ?? version.type)}</div>
            <h3 class="font-semibold">${esc(version.name)}</h3>
          </div>
          ${badge(version.status === "published" ? "已發布" : version.status, version.status === "published" ? "success" : "warning")}
        </div>
        <p class="text-sm text-base-content/60">${esc(version.manifest.description ?? "")}</p>
        <div class="mt-1 font-mono text-xs text-base-content/50">${esc(version.cubeId)}@${esc(version.version)}</div>
        <div class="mt-2 flex items-center justify-between">
          <span class="text-xs text-base-content/50">${esc((version.sizeBytes / 1024).toFixed(1))} KB</span>
          ${
            isInstalled
              ? badge("已安裝到工作區", "success")
              : `<form method="post" action="/app/catalog/${esc(version.id)}/install">
                   <button class="btn btn-sm btn-outline" type="submit">安裝到工作區</button>
                 </form>`
          }
        </div>
      </div>
    </div>`;
  });
  /*
   * 這一頁的資料（給右側助手）：卡片上有什麼、安裝按下去發生什麼事、
   * 「已安裝」怎麼判定，以及目前目錄幾個版本、這個工作區裝了幾個。
   */
  const pageModel: PageModel = {
    path: "/app/catalog",
    title: "Cube 目錄",
    summary:
      "平台已發布的第一方 Cube 清單；可以把版本安裝到目前的工作區，之後到綁定頁啟用。",
    facts: [
      "標題說明「平台已發布的第一方 Cube；安裝後可在綁定頁啟用」——這裡只列狀態為 published 的版本。",
      "每個 Cube 一張卡片：類型（AI／Agent／Database／Store／Auth…）、名稱、狀態徽章（published 是綠色「已發布」、其他橘色）、manifest 的描述、cubeId@version，以及檔案大小（KB）。",
      "還沒裝到這個工作區的 Cube，卡片右下角是「安裝到工作區」按鈕（POST /app/catalog/<versionId>/install）；按下去會建立這個工作區的 installation，然後把頁面導到 /app/bindings。",
      "裝過的卡片右下角換成綠色徽章「已安裝到工作區」，沒有按鈕；判定看的是這個工作區自己的 installation，不是平台綁定 —— 繼承平台預設不算已安裝。",
      "下方「已安裝 Cube」表格：已安裝 Cube、類型、版本、狀態（active 綠色、其他橘色）。",
      "平台一個都沒發布時顯示「平台尚未發布任何 Cube。請管理員先到 Cube 資源庫匯入。」；工作區還沒安裝任何 Cube 時顯示「尚未安裝任何 Cube。」",
      `目前目錄有 ${versions.length} 個已發布版本、這個工作區已安裝 ${installed.length} 個；安裝只是把 Cube 放進工作區，還要到 /app/bindings 綁到插槽才會生效。`,
    ],
  };
  return layout({
    title: "Cube 目錄",
    user,
    active: "/app/catalog",
    pageModel,
    content: `
      ${pageHeader("Cube 目錄", "平台已發布的第一方 Cube；安裝後可在綁定頁啟用。")}
      ${
        cards.length
          ? `<div class="grid gap-4 md:grid-cols-3">${cards.join("")}</div>`
          : `<div class="rounded-xl border border-dashed border-base-300 bg-base-100 p-10 text-center text-sm text-base-content/50">平台尚未發布任何 Cube。請管理員先到 Cube 資源庫匯入。</div>`
      }
      <div class="mt-6">
        ${table(
          ["已安裝 Cube", "類型", "版本", "狀態"],
          installed.map(
            (inst) => `<tr>
              <td class="font-medium">${esc(inst.version.name)}</td>
              <td>${esc(typeNames[inst.version.type] ?? inst.version.type)}</td>
              <td class="font-mono text-xs">${esc(inst.version.version)}</td>
              <td>${badge(inst.status, inst.status === "active" ? "success" : "warning")}</td>
            </tr>`,
          ),
          "尚未安裝任何 Cube。",
        )}
      </div>
    `,
  });
}

/**
 * 工作區的機器人：跟 `/admin/bindings` 是**同一顆**（同一支 `robotSVG`／`extensionRack`），
 * 只是狀態來源換成工作區範圍（`slotStatuses(store, { workspaceId })`）。
 *
 * 眼睛回答的是「**這個工作區現在能不能執行**」，跟平台上那顆眼睛同一個語意：
 * 灰＝還沒開始綁、橘＝綁了但有插槽沒完成、紅＝綁的東西壞了、綠＝可以執行。
 * 插槽只要在這個工作區解析不到安裝（自己沒綁、又不可繼承），就是「還缺」。
 *
 * 部位的連結是頁內錨點，不是 `/admin/bindings/<slot>` —— 開發者沒有那一頁，
 * 每個插槽的綁定表單就在下方同一頁。
 */
function workspaceRobotBlock(statuses: SlotStatus[]): string {
  const body = statuses.filter((slot) => slot.place !== "rack");
  const missing = body.filter((slot) => !slot.bound);
  const eye = eyeState(body.map((slot) => slotState(slot)));
  // 三種狀態各自寫死 class：UnoCSS 是掃原始碼的，`text-${tone}` 這種動態組字串
  // 產不出樣式（會變成沒有顏色的文字）。
  const summary =
    eye === "ok"
      ? `<span class="inline-flex items-center gap-1.5 text-success"><span class="h-1.5 w-1.5 rounded-full bg-success"></span>八個核心插槽都已就緒，這個工作區可以執行</span>`
      : eye === "error"
        ? `<span class="inline-flex items-center gap-1.5 text-error"><span class="h-1.5 w-1.5 rounded-full bg-error"></span>綁定的插槽有異常，修好之前不能執行</span>`
        : `<span class="inline-flex items-center gap-1.5 text-warning"><span class="h-1.5 w-1.5 rounded-full bg-warning"></span>還缺 ${esc(String(missing.length))} 個插槽，眼睛沒綠之前不能執行</span>`;
  const missingLinks =
    missing.length === 0
      ? ""
      : `<div class="mt-1.5 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-[11px]">${missing
          .map(
            (slot) =>
              `<a class="link text-warning" href="#slot-${esc(slot.slot)}">${esc(slot.name)}</a>`,
          )
          .join("")}</div>`;
  const hrefOf = (status: SlotStatus): string => `#slot-${status.slot}`;
  return `<div class="mb-7">
    <div class="mb-2 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-xs">${summary}</div>
    ${missingLinks}
    <div class="mx-auto w-full max-w-2xl">${robotSVG(body, { hrefOf })}</div>
    <div class="mt-3">${extensionRack(statuses, { hrefOf })}</div>
  </div>`;
}

export function bindingsPage(input: {
  user: SessionUser;
  /**
   * 插槽狀態（工作區範圍）：給機器人用。
   *
   * 跟 `/admin/bindings` 是**同一支** `slotStatuses()`，只是帶了 `workspaceId`
   * —— 所以眼睛講的是「這個工作區現在能不能執行」，不是平台的狀態。
   */
  statuses: SlotStatus[];
  slots: {
    slot: string;
    /** 插槽中文主名（來自 `sys_slots`，不再由這一頁自己對照）。 */
    name: string;
    /** 英文副名（`ai-slot`），畫在中文名下面那一行小字。 */
    nameEn: string;
    hint: string;
    mode: "inherit" | "bound" | "none";
    installation: InstallationView | null;
    versions: CubeVersionRecord[];
    inheritable: boolean;
  }[];
  ok?: string | null;
  error?: string | null;
}): string {
  const { user, statuses, slots, ok, error } = input;
  const cards = slots
    .map(({ slot, name, nameEn, hint, mode, installation, versions, inheritable }) => {
      const options = versions
        .map(
          (version) =>
            `<option value="${esc(version.id)}" ${
              mode === "bound" && installation?.cubeVersionId === version.id ? "selected" : ""
            }>${esc(version.name)} · ${esc(version.version)}</option>`,
        )
        .join("");
      const statusBadge =
        mode === "none"
          ? badge("拒絕繼承", "warning")
          : mode === "bound"
            ? installation
              ? installation.status === "active"
                ? badge("已驗證", "success")
                : badge("未驗證", "warning")
              : badge("綁定異常", "error")
            : badge("繼承平台", "neutral");
      const currentText =
        mode === "none"
          ? "不使用平台預設（已阻斷 fallback）"
          : mode === "bound"
            ? installation
              ? `${installation.version.name} ${installation.version.version}`
              : "綁定資料異常"
            : "未綁定，使用平台預設";
      return `<form id="slot-${esc(slot)}" method="post" action="/app/bindings/${esc(slot)}" class="card scroll-mt-24 border border-base-300 bg-base-100">
        <div class="card-body gap-3">
          <div class="flex items-center justify-between">
            <div>
              <h3 class="font-semibold">${esc(name)}</h3>
              <div class="font-mono text-[11px] text-base-content/50">${esc(nameEn)}</div>
            </div>
            ${statusBadge}
          </div>
          <p class="text-xs text-base-content/50">${esc(hint)}</p>
          <div class="text-xs text-base-content/50">目前：${esc(currentText)}</div>
          <select class="select select-bordered select-sm" name="versionId">
            <option value="" ${mode === "inherit" ? "selected" : ""}>— 繼承平台預設 —</option>
            ${
              inheritable
                ? `<option value="__none__" ${mode === "none" ? "selected" : ""}>— 拒絕繼承（不使用）—</option>`
                : ""
            }
            ${options}
          </select>
          <textarea class="textarea textarea-bordered textarea-sm font-mono text-xs" name="config" rows="4">${esc(JSON.stringify(installation?.config ?? {}, null, 2))}</textarea>
          <button class="btn btn-sm btn-primary" type="submit">儲存綁定</button>
        </div>
      </form>`;
    })
    .join("");
  const boundCount = slots.filter((item) => item.mode === "bound").length;
  const inheritCount = slots.filter((item) => item.mode === "inherit").length;
  const noneCount = slots.filter((item) => item.mode === "none").length;
  const bodyStatuses = statuses.filter((status) => status.place !== "rack");
  const missingCount = bodyStatuses.filter((status) => !status.bound).length;
  const eye = eyeState(bodyStatuses.map((status) => slotState(status)));
  const eyeText =
    eye === "ok"
      ? "綠色（八個核心插槽都就緒）"
      : eye === "error"
        ? "紅色（有插槽綁了但異常）"
        : eye === "unset"
          ? "灰色（八個核心插槽都還沒綁）"
          : `橘色（有插槽尚未完成，目前 ${missingCount} 個）`;
  /*
   * 這一頁的資料（給右側助手）：機器人怎麼看、每張卡片的徽章與下拉各是什麼意思、
   * 儲存後會發生什麼，以及這一輪的插槽數與眼睛狀態。
   */
  const pageModel: PageModel = {
    path: "/app/bindings",
    title: "我的綁定",
    summary:
      "設定這個工作區自己的插槽綁定：沒有設定的插槽會繼承平台預設，也可以對可繼承的插槽明確拒絕繼承。",
    facts: [
      "標題是「工作區綁定」，說明寫「未設定的插槽會繼承平台預設；哪些插槽可以拒絕繼承，由插槽定義決定（開發者必須自備的 db／store／auth 永遠不行）」。",
      "上方是工作區機器人：身上每個部位就是一個插槽，點部位或下方卡片是頁內錨點（#slot-<slot>），跳到同一頁的那一張表單，不是換頁。",
      `機器人上方的眼睛是八個核心插槽的總狀態：灰＝都還沒綁、橘＝有插槽未完成（會寫出有幾個並列出那幾張卡片的連結）、紅＝綁了但異常、綠＝全部就緒。這一輪眼睛是${eyeText}。`,
      "每張插槽卡片：中文名與英文副名、狀態徽章（灰「繼承平台」、綠「已驗證」、橘「未驗證」、紅「綁定異常」、橘「拒絕繼承」）、「目前：」一行寫出現在生效的是誰（未綁定時寫「未綁定，使用平台預設」），以及插槽自己的說明。",
      "卡片的下拉：第一項「— 繼承平台預設 —」＝把這條綁定刪掉、回到繼承；可繼承的插槽才有「— 拒絕繼承（不使用）—」（選它就等於擋掉平台預設）；再往下是這個插槽可選的 Cube 版本（名稱 · 版本）。",
      "下拉下面的 JSON 文字框是那個安裝目前的設定（沒有綁定時是 {}），可以直接改；按「儲存綁定」送出 POST /app/bindings/<slot>，存檔結果會顯示在機器人上方（綠色成功、紅色錯誤，錯誤時保留原本的綁定）。",
      `目前有 ${slots.length} 個插槽可以設定：已綁定 ${boundCount}、繼承平台 ${inheritCount}、拒絕繼承 ${noneCount}；擴充插槽也列在機器人下方的擴充排，點它一樣會跳到那張卡片。`,
    ],
  };
  return layout({
    title: "我的綁定",
    user,
    active: "/app/bindings",
    pageModel,
    content: `
      ${pageHeader("工作區綁定", "未設定的插槽會繼承平台預設；哪些插槽可以拒絕繼承，由插槽定義決定（開發者必須自備的 db／store／auth 永遠不行）。")}
      ${flashBlock({ ok: ok ?? undefined, error: error ?? undefined })}
      ${workspaceRobotBlock(statuses)}
      <div class="grid gap-4 md:grid-cols-2">${cards}</div>
    `,
  });
}

export function playgroundPage(user: SessionUser, current: { agent: InstallationView | null; ai: InstallationView | null }): string {
  /*
   * 這一頁的資料（給右側助手）：這場試跑用的是哪個 Agent／AI／model、
   * 送出後怎麼串流、錯誤長什麼樣子。
   */
  const pageModel: PageModel = {
    path: "/app/playground",
    title: "Playground",
    summary:
      "用目前工作區的綁定直接跑一次 Agent（會即時串流輸出），不需要 API Key；用來確認綁定與模型能不能正常回答。",
    facts: [
      "標題「Playground」＋說明「用目前工作區的綁定直接測試 Agent」；用的是你登入的 session，不需要貼 API Key。",
      `表單上方三個徽章先告訴你這次用什麼：Agent 名稱、AI 名稱（沒綁定顯示「未綁定」）、AI 設定的 model（沒設定顯示「—」）；這一輪 Agent＝${current.agent?.version.name ?? "未綁定"}、AI＝${current.ai?.version.name ?? "未綁定"}、Model＝${String(current.ai?.config.model ?? "—")}。`,
      "「你的訊息」是多行輸入框，已預填一段範例（用 TypeScript 寫一個 LRU cache，並解釋時間複雜度）；表單下方寫「會經過第一道稽核、JWT 信封與 Worker 執行」。",
      "按「送出」會 POST /app/playground/run 並即時串流回覆；右邊「輸出」區邊跑邊長出文字，下方 meta 先顯示「連線中…」，收到 usage 後變成「tokens：prompt / completion」，跑完追加「· 完成」。",
      "輸入框是空的就不會送出；請求本身失敗時輸出區寫「錯誤：…」，串流中途失敗則追加一行「[錯誤] …」並在 meta 顯示錯誤代碼。",
      "送出跟正式呼叫走同一條路（第一道稽核、JWT 信封、Worker 執行），所以會計入用量與稽核；這一頁不選 Assistant、不留對話歷史，也不會改任何綁定。",
    ],
  };
  return layout({
    title: "Playground",
    user,
    active: "/app/playground",
    pageModel,
    content: `
      ${pageHeader("Playground", "用目前工作區的綁定直接測試 Agent。")}
      <div class="grid gap-5 lg:grid-cols-3">
        <form class="card border border-base-300 bg-base-100 lg:col-span-2" id="playground-form">
          <div class="card-body gap-3">
            <div class="flex flex-wrap gap-2 text-xs">
              <span class="badge badge-ghost">Agent：${esc(current.agent?.version.name ?? "未綁定")}</span>
              <span class="badge badge-ghost">AI：${esc(current.ai?.version.name ?? "未綁定")}</span>
              <span class="badge badge-ghost">Model：${esc(String(current.ai?.config.model ?? "—"))}</span>
            </div>
            <label class="form-control"><span class="label-text">你的訊息</span>
              <textarea id="prompt" class="textarea textarea-bordered h-32" placeholder="例如：用 TypeScript 寫一個 LRU cache，並解釋時間複雜度。">用 TypeScript 寫一個 LRU cache，並解釋時間複雜度。</textarea>
            </label>
            <div class="flex items-center justify-between">
              <span class="text-xs text-base-content/50">會經過第一道稽核、JWT 信封與 Worker 執行。</span>
              <button class="btn btn-primary btn-sm" type="submit">送出</button>
            </div>
          </div>
        </form>
        <div class="card border border-base-300 bg-base-100">
          <div class="card-body">
            <h3 class="font-semibold">輸出</h3>
            <pre id="output" class="mt-2 min-h-40 whitespace-pre-wrap rounded-lg bg-base-200 p-3 text-sm"></pre>
            <div id="meta" class="mt-2 text-xs text-base-content/50"></div>
          </div>
        </div>
      </div>
      <script>
        const form = document.getElementById('playground-form');
        const output = document.getElementById('output');
        const meta = document.getElementById('meta');
        form.addEventListener('submit', async (event) => {
          event.preventDefault();
          output.textContent = '';
          meta.textContent = '連線中…';
          const prompt = document.getElementById('prompt').value.trim();
          if (!prompt) return;
          const res = await fetch('/app/playground/run', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ input: { messages: [{ role: 'user', content: prompt }] } })
          });
          if (!res.ok) {
            const text = await res.text();
            output.textContent = '錯誤：' + text;
            meta.textContent = '';
            return;
          }
          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';
          let usage = null;
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const parts = buffer.split('\\n\\n');
            buffer = parts.pop();
            for (const part of parts) {
              const lines = part.split('\\n');
              const typeLine = lines.find((line) => line.startsWith('event:'));
              const dataLine = lines.find((line) => line.startsWith('data:'));
              if (!dataLine) continue;
              const type = typeLine ? typeLine.slice(6).trim() : 'message';
              let data;
              try { data = JSON.parse(dataLine.slice(5).trim()); } catch { continue; }
              if (type === 'message.delta') output.textContent += data.delta;
              else if (type === 'usage') { usage = data; meta.textContent = 'tokens：' + data.promptTokens + ' / ' + data.completionTokens; }
              else if (type === 'run.failed') { output.textContent += '\\n[錯誤] ' + data.message; meta.textContent = data.code; }
              else if (type === 'run.completed') { meta.textContent = (meta.textContent || '') + ' · 完成'; }
            }
          }
        });
      </script>
    `,
  });
}

export function usagePage(
  user: SessionUser,
  summary: UsageSummary,
  runs: RecentRun[],
  platform?: { summary: UsageSummary; workspaces: WorkspaceUsageRow[] } | null,
): string {
  const platformBlock = platform
    ? `
      <div class="card mt-6 border border-base-300 bg-base-100">
        <div class="card-body">
          <div class="flex items-center justify-between">
            <h2 class="font-semibold">全平台彙總</h2>
            ${badge("僅系統管理員可見", "primary")}
          </div>
          <p class="text-xs text-base-content/50">近 30 天所有 Workspace 的加總；只含數字統計，不含任何訊息內容。</p>
          <div class="mt-4 grid gap-4 md:grid-cols-4">
            ${statCard("請求數", platform.summary.total_runs)}
            ${statCard("Prompt tokens", platform.summary.total_prompt_tokens)}
            ${statCard("Completion tokens", platform.summary.total_completion_tokens)}
            ${statCard(
              "平均延遲",
              platform.summary.total_runs
                ? `${Math.round(platform.summary.total_latency_ms / platform.summary.total_runs)} ms`
                : "—",
            )}
          </div>
          <div class="mt-5">
            ${table(
              ["Workspace", "名稱", "請求數", "Prompt", "Completion", "平均延遲"],
              platform.workspaces.map(
                (row) => `<tr>
                  <td class="font-mono text-xs">${esc(row.workspace_slug ?? row.workspace_id)}</td>
                  <td>${esc(row.workspace_name ?? "—")}</td>
                  <td class="text-right">${esc(row.total_runs)}</td>
                  <td class="text-right">${esc(row.total_prompt_tokens)}</td>
                  <td class="text-right">${esc(row.total_completion_tokens)}</td>
                  <td class="text-right">${
                    row.total_runs ? `${Math.round(row.total_latency_ms / row.total_runs)} ms` : "—"
                  }</td>
                </tr>`,
              ),
              "全平台還沒有用量紀錄。",
            )}
          </div>
        </div>
      </div>`
    : "";
  const avgLatency = summary.total_runs
    ? `${Math.round(summary.total_latency_ms / summary.total_runs)} ms`
    : "—";
  /*
   * 這一頁的資料（給右側助手）：四張卡片各是什麼、表格欄位、管理員才有的
   * 全平台彙總、以及「這裡什麼都不能改」。
   */
  const pageModel: PageModel = {
    path: "/app/usage",
    title: "用量",
    summary:
      "近 30 天的請求與 token 統計（資料來自 System SQLite），下方逐筆列出最近的執行；系統管理員多一段全平台彙總。",
    facts: [
      `四張數字卡是近 30 天統計：請求數 ${summary.total_runs}、Prompt ${summary.total_prompt_tokens} tokens、Completion ${summary.total_completion_tokens} tokens、平均延遲 ${avgLatency}（沒有任何請求時平均延遲顯示「—」）。`,
      "下方「用量」表格逐筆列最近的執行，欄位是 Run、Model、狀態、Prompt、Completion、延遲、時間；狀態 completed 顯示綠色「完成」、其他橘色並原樣顯示狀態字串；沒有紀錄時顯示「還沒有用量紀錄。」",
      platform
        ? `系統管理員會多看到一段「全平台彙總」（右上藍色徽章「僅系統管理員可見」）：四張同樣的數字卡，加上每個 Workspace 一列（slug、名稱、請求數、Prompt、Completion、平均延遲）。這一輪全平台 ${platform.summary.total_runs} 次請求、${platform.workspaces.length} 個 Workspace 有紀錄。`
        : "這一頁是開發者視角，所以沒有「全平台彙總」那一段（只有系統管理員看得到）。",
      "全平台彙總只含數字統計，不含任何訊息內容；卡片說明也寫著「近 30 天所有 Workspace 的加總」。",
      "這一頁唯讀：沒有任何按鈕能修改數字，也沒有日期範圍、匯出或搜尋。",
      `表格沒有篩選與分頁，只列最近的執行（這一輪 ${runs.length} 列）；更細的稽核紀錄在 /app/audit。`,
      "用量不分角色：管理員與開發者共用同一頁，差別只在管理員多那段全平台彙總。",
    ],
  };
  return layout({
    title: "用量",
    user,
    active: "/app/usage",
    pageModel,
    content: `
      ${pageHeader(
        "用量",
        platform
          ? "近 30 天統計，資料來自 System SQLite。上方是本工作區，下方是全平台彙總。"
          : "近 30 天統計，資料來自 System SQLite。",
      )}
      <div class="grid gap-4 md:grid-cols-4">
        ${statCard("請求數", summary.total_runs)}
        ${statCard("Prompt tokens", summary.total_prompt_tokens)}
        ${statCard("Completion tokens", summary.total_completion_tokens)}
        ${statCard("平均延遲", summary.total_runs ? `${Math.round(summary.total_latency_ms / summary.total_runs)} ms` : "—")}
      </div>
      ${platformBlock}
      <div class="mt-6">
        ${table(
          ["Run", "Model", "狀態", "Prompt", "Completion", "延遲", "時間"],
          runs.map(
            (run) => `<tr>
              <td class="font-mono text-xs">${esc(run.id)}</td>
              <td>${esc(run.model || "—")}</td>
              <td>${badge(run.status === "completed" ? "完成" : run.status, run.status === "completed" ? "success" : "warning")}</td>
              <td class="text-right">${esc(run.prompt_tokens)}</td>
              <td class="text-right">${esc(run.completion_tokens)}</td>
              <td class="text-right">${esc(run.latency_ms ?? 0)} ms</td>
              <td class="text-xs text-base-content/60">${esc(new Date(run.started_at).toLocaleString("zh-TW"))}</td>
            </tr>`,
          ),
          "還沒有用量紀錄。",
        )}
      </div>
    `,
  });
}

export function developerAuditPage(input: {
  user: SessionUser;
  logs: AuditRow[];
  total: number;
  page: number;
  pageCount: number;
  perPage: number;
  form: AuditFilterForm;
  params: Record<string, string>;
  actions: string[];
}): string {
  const { user, logs, total, page, pageCount, perPage, form, params, actions } = input;
  // 篩選條件留在網址上（純 GET），所以路徑要把目前的查詢字串一起寫進去。
  const query = new URLSearchParams(params).toString();
  /*
   * 這一頁的資料（給右側助手）：範圍（只有這個工作區）、篩選欄位與前綴比對的規則、
   * 表格欄位與狀態色、空狀態、分頁，以及這一輪的實際筆數。
   */
  const pageModel: PageModel = {
    path: query ? `/app/audit?${query}` : "/app/audit",
    title: "稽核日誌",
    summary:
      "這個工作區的操作紀錄，可以依動作、結果與日期區間篩選；只顯示此工作區，不含訊息內容。",
    facts: [
      "標題說明「只顯示此工作區的操作紀錄；不含訊息內容」——平台級（不屬於任何工作區）的紀錄不會出現在這一頁。",
      "上方篩選列是 GET 表單，條件留在網址上（重新整理、分享連結都不會掉）：動作（前綴比對，填 run 會同時找到 run.request 與 run.execute，輸入框有 datalist 提示目前出現過的動作）、結果（全部／允許 allow／完成 ok／拒絕 deny／錯誤 error）、從（含當天）、到（含當天）。",
      "篩選列有兩顆按鈕：「套用」送出條件、「清除」連回 /app/audit 不帶任何條件；說明也寫著每頁筆數在「系統設定」調整（這一頁沒有改筆數的欄位）。",
      "表格欄位：時間、動作、角色 / 對象（actor_type · actor_id）、結果、Hash；結果是 deny 或 error 時顯示紅色「失敗」，其餘顯示綠色「成功」；Hash 只顯示前 10 碼再加刪節號。",
      "沒有符合條件的紀錄時表格位置顯示「沒有符合條件的稽核紀錄。」，不是一片空白。",
      "下方分頁列寫「共 N 筆 · 第 x / y 頁（每頁 P 筆）」；只有一頁時不畫導覽按鈕，多頁才有 第一頁／上一頁／下一頁／最後一頁，到邊界時那一顆變灰不給點。",
      `這一輪：共 ${total} 筆符合條件、第 ${page} / ${pageCount} 頁、每頁 ${perPage} 筆，表格顯示 ${logs.length} 列；目前出現過的動作名稱有 ${actions.length} 個。`,
    ],
  };
  return layout({
    title: "稽核日誌",
    user,
    active: "/app/audit",
    pageModel,
    content: `
      ${pageHeader("稽核日誌", "只顯示此工作區的操作紀錄；不含訊息內容。")}
      ${auditFilterBar({ basePath: "/app/audit", form, actions })}
      <div class="mt-4">
        ${table(
          ["時間", "動作", "角色 / 對象", "結果", "Hash"],
          logs.map(
            (log) => `<tr>
              <td class="whitespace-nowrap text-xs text-base-content/60">${esc(new Date(log.ts).toLocaleString("zh-TW"))}</td>
              <td class="font-medium">${esc(log.action)}</td>
              <td class="text-xs">${esc(log.actor_type)}${log.actor_id ? ` · ${esc(log.actor_id)}` : ""}</td>
              <td>${badge(
                log.result === "deny" || log.result === "error" ? "失敗" : "成功",
                log.result === "deny" || log.result === "error" ? "error" : "success",
              )}</td>
              <td class="font-mono text-[10px] text-base-content/50">${esc(log.hash.slice(0, 10))}…</td>
            </tr>`,
          ),
          "沒有符合條件的稽核紀錄。",
        )}
      </div>
      ${pager({ basePath: "/app/audit", page, pageCount, total, perPage, params })}
    `,
  });
}
