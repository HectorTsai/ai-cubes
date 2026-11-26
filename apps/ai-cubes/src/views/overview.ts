/**
 * 總覽頁（`/overview`）：**這顆機器人現在長什麼樣、還缺什麼**。
 *
 * 它取代了兩個舊頁面（`docs/規格草案-工作區資料庫.md` §6）：
 *
 * - `/overview`（平台統計：使用者／工作區／最近 run／健康度／錯誤碼）
 * - `/bindings`（綁定狀態，依角色分流成「平台綁定」與「我的綁定」）
 *
 * 平台統計大部分是「全平台加總」，跨工作區要逐一連線才有答案，而且只有系統管理員
 * 看得到；真正天天要看的是「這一顆機器人能不能跑、還缺哪個插槽」。所以數字只留
 * Cube／Skill／Assistant／近 7 天執行四個（外加系統管理員的工作區數），其餘統計
 * 移除。綁定的寫入入口沒變：每個插槽一頁（`/bindings/<slot>`）。
 *
 * 這一支只管**共用的上緣**（數字、資料庫、插槽列表、最近執行），機器人與各角色的
 * 插槽卡片由呼叫端當 `body` 傳進來 —— 系統管理員看的是平台預設（沒有表單），開發者
 * 看的是自己工作區（每張卡片就是一張表單），兩者的資料與操作本來就不同。
 */
import type { RecentRun } from "@aicubes/kernel";
import type { PageModel, SessionUser } from "@aicubes/shared";
import type { SlotStatus } from "../services/bootstrap";
import { badge, esc, flashBlock, layout, pageHeader, statCard, table } from "./layout";
import { listFacts } from "./page-facts";

/** 總覽要顯示的數字：這一顆機器人的規模，不是全平台的加總。 */
export interface OverviewStats {
  /** 系統管理員＝已發佈的版本數；開發者＝這個工作區已安裝的 Cube 數。 */
  cubes: number;
  /** 啟用中的 Skill。 */
  skills: number;
  /** 這一顆機器人的 Assistant（含頁面對應所用的那些）。 */
  assistants: number;
  /** 近 7 天的執行次數。 */
  runs7d: number;
  /** 系統管理員才有：平台上有幾個工作區。 */
  workspaces?: number;
}

export interface OverviewInput {
  user: SessionUser;
  /** 這頁看的是「平台預設機器人」還是「自己的工作區」。 */
  scope: "platform" | "workspace";
  stats: OverviewStats;
  slots: SlotStatus[];
  runs: RecentRun[];
  /** 角色各自的機器人與插槽卡片（系統管理員沒有表單，開發者每張卡片是表單）。 */
  body: string;
  /** 角色各自的補充內容（開發者：快速開始的 curl）。 */
  extra?: string;
  /** 系統庫的實體檔案（只有系統管理員看得到；工作區頁不該提到這個路徑）。 */
  systemDbPath?: string;
  /** 角色自己的 facts（插槽卡片怎麼用、頁籤是什麼）。 */
  facts: string[];
  ok?: string | null;
  error?: string | null;
}

/** 插槽狀態的中文說法（平台只看綁不綁；工作區還要分專屬／繼承／拒絕繼承）。 */
export function slotStateLabel(status: SlotStatus, scope: "platform" | "workspace"): string {
  if (status.error) return "異常";
  if (scope === "platform") return status.bound ? "已綁定" : "未綁定";
  if (status.source === "blocked") return "拒絕繼承";
  if (status.source === "inherited") return "繼承平台";
  if (status.source === "own") return "專屬";
  // 沒有 `source` 的替身（測試）至少要知道「有沒有綁」。
  return status.bound ? "專屬" : "未綁定";
}

function slotStateBadge(status: SlotStatus, scope: "platform" | "workspace"): string {
  if (status.error) return badge("異常", "error");
  if (status.configured === false) return badge("待設定", "warning");
  if (status.bound) return badge(slotStateLabel(status, scope), "success");
  if (status.source === "blocked") return badge("拒絕繼承", "warning");
  return badge("未綁定", "neutral");
}

/**
 * 八個插槽一列一個，右邊直接跳去那一插槽的設定頁。
 *
 * 平台範圍的連結是 `/bindings/<slot>`（換 Cube、填設定都在那一頁）；工作區範圍沒有
 * 那一頁，連結是頁內錨點 —— 開發者的表單就在下面同一頁。
 */
function slotTableHtml(statuses: SlotStatus[], scope: "platform" | "workspace"): string {
  if (statuses.length === 0) return "";
  const rows = statuses.map((status) => {
    const label = slotStateLabel(status, scope);
    const cube = status.cubeName
      ? `${esc(status.cubeName)} <span class="font-mono text-xs text-base-content/60">v${esc(status.version ?? "?")}</span>`
      : `<span class="text-base-content/50">—</span>`;
    const href =
      scope === "platform" ? `/bindings/${esc(status.slot)}` : `#slot-${esc(status.slot)}`;
    const action =
      status.update && scope === "platform"
        ? `${badge(`可更新 v${status.update.toVersion}`, "primary")} <a class="link text-primary text-xs" href="${href}?tab=bind">更新</a>`
        : `<a class="link text-primary text-xs" href="${href}">${status.bound ? "設定" : "去綁定"}</a>`;
    return `<tr>
      <td>
        <div class="font-medium">${esc(status.name)}</div>
        <div class="font-mono text-[11px] text-base-content/50">${esc(status.nameEn)}</div>
      </td>
      <td>${slotStateBadge(status, scope)}</td>
      <td>${cube}</td>
      <td class="text-xs text-base-content/60">${esc(status.error ?? status.hint)}</td>
      <td class="text-right">${action}</td>
    </tr>`;
  });
  return `<div class="mt-6">
    <h2 class="mb-3 font-semibold">插槽狀態</h2>
    ${table(["插槽", "狀態", "綁定的 Cube", "說明", ""], rows)}
    <p class="mt-2 text-[11px] text-base-content/50">
      狀態看的是解析後「實際生效」的那一份安裝：
      ${
        scope === "platform"
          ? "平台預設綁哪一顆，所有工作區就繼承那一顆（可繼承的插槽）。"
          : "工作區自己綁的優先；沒綁的插槽會落回平台預設，拒絕繼承的插槽則一律不使用。"
      }
    </p>
  </div>`;
}

/** 資料庫狀態：平台看的是「系統工作區的工作區庫 ＋ 固定路徑的系統庫」。 */
function databaseCard(input: {
  slots: SlotStatus[];
  scope: "platform" | "workspace";
  systemDbPath?: string;
}): string {
  const db = input.slots.find((slot) => slot.slot === "db");
  const bound = Boolean(db?.bound);
  const target = bound
    ? `${esc(db?.cubeName ?? "資料庫")} <span class="font-mono text-xs text-base-content/60">v${esc(db?.version ?? "?")}</span>`
    : "未綁定";
  const tone = db?.error ? "border-error" : bound ? "border-base-300" : "border-warning";
  const systemLine =
    input.scope === "platform" && input.systemDbPath
      ? `<div class="mt-2 flex flex-wrap items-baseline gap-2 text-sm">
          <span class="text-base-content/50">系統庫</span>
          <span class="font-mono text-xs">${esc(input.systemDbPath)}</span>
          ${badge("固定路徑，不可改綁", "neutral")}
        </div>`
      : "";
  // 平台範圍進 `/bindings/db` 那一頁改綁；工作區範圍沒有那一頁（開發者不換別人的庫），
  // 連結是同一頁的 db 卡片錨點。
  const href = input.scope === "platform" ? "/bindings/db?tab=bind" : "#slot-db";
  const action = bound
    ? `<a class="btn btn-outline btn-xs" href="${href}">改綁／換庫</a>`
    : `<a class="btn btn-primary btn-xs" href="${href}">去綁定資料庫</a>`;
  return `<div class="card mt-5 border ${tone} bg-base-100">
    <div class="card-body gap-1 py-4">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div class="flex flex-wrap items-baseline gap-2 text-sm">
          <h2 class="font-semibold">資料庫</h2>
          <span class="text-base-content/50">工作區庫（db 插槽）</span>
          ${db?.error ? badge("異常", "error") : bound ? badge("已綁定", "success") : badge("未綁定", "warning")}
          <span>${target}</span>
        </div>
        ${action}
      </div>
      <p class="text-xs text-base-content/60">
        ${
          bound
            ? "這顆機器人的會員、綁定、Cube 安裝、Skill、Assistant、金鑰、run 與用量都在這個庫裡。"
            : "這個工作區的資料還沒有地方存：先綁一個資料庫（可自備 MariaDB／SQLite），平台才能建立資料表。"
        }
      </p>
      ${systemLine}
    </div>
  </div>`;
}

function runsTable(runs: RecentRun[], limit: number): string {
  return table(
    ["Run", "Model", "狀態", "延遲", "時間"],
    runs.slice(0, limit).map(
      (run) => `<tr>
        <td class="font-mono text-xs">${esc(run.id)}</td>
        <td>${esc(run.model || "—")}</td>
        <td>${badge(run.status, run.status === "completed" ? "success" : run.status === "failed" ? "error" : "warning")}</td>
        <td class="text-right">${esc(run.latency_ms ?? 0)} ms</td>
        <td class="text-right text-xs text-base-content/60">${esc(new Date(run.started_at).toLocaleString("zh-TW"))}</td>
      </tr>`,
    ),
    "還沒有執行紀錄，先到 Playground 試一次。",
  );
}

export function overviewPage(input: OverviewInput): string {
  const { user, scope, stats, slots, runs } = input;
  const isPlatform = scope === "platform";
  const core = slots.filter((slot) => slot.core);
  const boundCount = core.filter((slot) => slot.bound).length;
  const missing = core.filter((slot) => !slot.bound).map((slot) => slot.name);
  const db = slots.find((slot) => slot.slot === "db");

  const scopeLabel = isPlatform
    ? "平台預設（系統工作區）"
    : `工作區 ${user.workspaceSlug ?? "（未命名）"}`;
  const summary = isPlatform
    ? "這顆機器人現在長什麼樣、還缺什麼：資料庫、八個插槽的狀態、近 7 天的執行，以及每一個插槽的設定入口。"
    : "這個工作區現在長什麼樣、還缺什麼：資料庫、八個插槽的狀態（專屬／繼承／未綁）、近 7 天的執行，以及每個插槽的設定表單。";

  // 5 張卡（系統管理員）與 4 張卡（開發者）各自寫死 class：UnoCSS 掃原始碼，
  // `lg:grid-cols-${n}` 這種動態字串產不出樣式。
  const cards = [
    statCard(isPlatform ? "已發佈 Cube" : "已安裝 Cube", stats.cubes),
    statCard("啟用的 Skill", stats.skills),
    statCard("Assistant", stats.assistants),
    statCard("近 7 天執行", stats.runs7d),
    ...(typeof stats.workspaces === "number" ? [statCard("工作區", stats.workspaces)] : []),
  ].join("");
  const cardGrid =
    typeof stats.workspaces === "number"
      ? `<div class="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">${cards}</div>`
      : `<div class="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">${cards}</div>`;

  const facts = [
    `這一頁是「總覽」（/overview），範圍是${scopeLabel}；標題是「總覽」，副標講的是這一顆機器人現在長什麼樣、還缺什麼。`,
    `上緣四張數字卡：${isPlatform ? "已發佈 Cube" : "已安裝 Cube"} ${stats.cubes}、啟用的 Skill ${stats.skills}、Assistant ${stats.assistants}、近 7 天執行 ${stats.runs7d}${typeof stats.workspaces === "number" ? `；平台目前有 ${stats.workspaces} 個工作區` : ""}。`,
    db
      ? `資料庫：工作區庫（db 插槽）${db.bound ? `已綁定 ${db.cubeName ?? "（名稱讀不到）"} v${db.version ?? "?"}` : "還沒綁定"}${db.error ? `，而且現在有異常：${db.error}` : ""}${isPlatform && input.systemDbPath ? `；系統庫固定在 ${input.systemDbPath}，不可改綁` : ""}。`
      : "資料庫：這一輪讀不到 db 插槽的狀態（插槽定義可能還沒安裝）。",
    `核心插槽已綁定 ${boundCount} / ${core.length}${missing.length ? `，還缺：${missing.join("、")}` : "，全部就緒"}。`,
    ...listFacts(
      "每個插槽的狀態",
      slots.map(
        (slot) =>
          `${slot.name}（${slot.slot}）＝${
            slot.error
              ? `異常（${slot.error}）`
              : slot.bound
                ? `${slotStateLabel(slot, scope)}${slot.cubeName ? ` ${slot.cubeName}` : ""}${
                    slot.version ? ` v${slot.version}` : ""
                  }${slot.configured === false ? "，必填設定還沒填完" : ""}`
                : slotStateLabel(slot, scope)
          }`,
      ),
    ),
    `最近執行只列最近 ${Math.min(runs.length, isPlatform ? 8 : 6)} 筆：Run id、model、狀態、延遲與時間，不含訊息內容。`,
    "插槽列表每一列右邊都有入口，可以直接跳去那一插槽的設定（平台範圍是 /bindings/<slot> 一頁；工作區範圍是同一頁的錨點）。",
    ...input.facts,
  ];
  const pageModel: PageModel = {
    path: "/overview",
    title: "總覽",
    summary,
    facts,
  };

  return layout({
    title: "總覽",
    user,
    active: "/overview",
    pageModel,
    content: `
      ${pageHeader("總覽", summary)}
      ${flashBlock({ ok: input.ok ?? undefined, error: input.error ?? undefined })}
      ${cardGrid}
      ${databaseCard({ slots, scope, systemDbPath: input.systemDbPath })}
      <div class="mt-6">${input.body}</div>
      ${slotTableHtml(slots, scope)}
      <div class="mt-6">
        <h2 class="mb-3 font-semibold">最近執行</h2>
        ${runsTable(runs, isPlatform ? 8 : 6)}
        <p class="mt-2 text-[11px] text-base-content/50">
          逐筆明細與篩選在${isPlatform ? " <a class=\"link text-primary\" href=\"/app/usage\">用量</a>" : " <a class=\"link text-primary\" href=\"/app/usage\">用量</a> 與 <a class=\"link text-primary\" href=\"/app/audit\">稽核</a>"}。
        </p>
      </div>
      ${input.extra ?? ""}
    `,
  });
}
