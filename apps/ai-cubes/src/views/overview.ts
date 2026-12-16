/**
 * 總覽頁（`/overview`）：**這顆機器人現在長什麼樣、還缺什麼**。
 *
 * 它取代了兩個舊頁面：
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
import { t } from "../i18n";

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
  /** 有效下線數（只有平台範圍有）。 */
  downlines?: number;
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
  if (status.error) return t("異常");
  if (scope === "platform") return status.bound ? t("已綁定") : t("未綁定");
  if (status.source === "blocked") return t("拒絕繼承");
  if (status.source === "upline") return t("上線");
  if (status.source === "own") return t("專屬");
  // 沒有 `source` 的替身（測試）至少要知道「有沒有綁」。
  return status.bound ? t("專屬") : t("未綁定");
}

function slotStateBadge(status: SlotStatus, scope: "platform" | "workspace"): string {
  if (status.error) return badge(t("異常"), "error");
  if (status.configured === false) return badge(t("待設定"), "warning");
  if (status.bound) return badge(slotStateLabel(status, scope), "success");
  if (status.source === "blocked") return badge(t("拒絕繼承"), "warning");
  return badge(t("未綁定"), "neutral");
}

/**
 * 每個插槽一列，右邊直接跳去那一插槽的設定頁。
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
        ? `${badge(`${t("可更新 v")}${status.update.toVersion}`, "primary")} <a class="link text-primary text-xs" href="${href}?tab=bind">${esc(t("更新"))}</a>`
        : `<a class="link text-primary text-xs" href="${href}">${status.bound ? t("設定") : t("去綁定")}</a>`;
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
    <h2 class="mb-3 font-semibold">${esc(t("插槽狀態"))}</h2>
    ${table([t("插槽"), t("狀態"), t("綁定的 Cube"), t("說明"), ""], rows)}
    <p class="mt-2 text-[11px] text-base-content/50">
      ${esc(t("狀態看的是解析後「實際生效」的那一份安裝："))}
      ${
        scope === "platform"
          ? t("平台預設綁哪一顆，所有工作區就繼承那一顆（可繼承的插槽）。")
          : t("工作區自己綁的優先；沒綁的插槽會落回平台預設，拒絕繼承的插槽則一律不使用。")
      }
    </p>
  </div>`;
}

/**
 * 系統庫那一行：`data/system.db`，平台自己的 21 張表都在那裡、路徑固定不可改綁
 * （規劃書 §3）。**只有這一行，沒有卡片、也沒有按鈕** —— `db` 插槽（App 的資料庫）
 * 的綁定入口在下面的插槽列表與擴充排，同樣的事不做第二次。
 */
function systemDbLine(input: {
  scope: "platform" | "workspace";
  systemDbPath?: string;
}): string {
  if (input.scope !== "platform" || !input.systemDbPath) return "";
  return `<div class="mt-3 flex flex-wrap items-baseline gap-2 text-xs text-base-content/60">
    <span class="text-base-content/50">${esc(t("系統庫"))}</span>
    <span class="font-mono">${esc(input.systemDbPath)}</span>
    ${badge(t("固定路徑，不可改綁"), "neutral")}
  </div>`;
}

function runsTable(runs: RecentRun[], limit: number): string {
  return table(
    ["Run", "Model", t("狀態"), t("延遲"), t("時間")],
    runs.slice(0, limit).map(
      (run) => `<tr>
        <td class="font-mono text-xs">${esc(run.id)}</td>
        <td>${esc(run.model || "—")}</td>
        <td>${badge(run.status, run.status === "completed" ? "success" : run.status === "failed" ? "error" : "warning")}</td>
        <td class="text-right">${esc(run.latency_ms ?? 0)} ms</td>
        <td class="text-right text-xs text-base-content/60">${esc(new Date(run.started_at).toLocaleString("zh-TW"))}</td>
      </tr>`,
    ),
    t("還沒有執行紀錄，先到 Playground 試一次。"),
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
    ? t("平台預設（系統工作區）")
    : "";
  const summary = isPlatform
    ? t("這顆機器人現在長什麼樣、還缺什麼：插槽的狀態、近 7 天的執行，以及每一個插槽的設定入口。")
    : t("這個工作區現在長什麼樣、還缺什麼：插槽的狀態（專屬／繼承／未綁）、近 7 天的執行，以及每個插槽的設定表單。");

  // 5 張卡（系統管理員）與 4 張卡（開發者）各自寫死 class：UnoCSS 掃原始碼，
  // `lg:grid-cols-${n}` 這種動態字串產不出樣式。
  const cards = [
    statCard(isPlatform ? t("已發佈 Cube") : t("已安裝 Cube"), stats.cubes),
    statCard(t("啟用的 Skill"), stats.skills),
    statCard("Assistant", stats.assistants),
    statCard(t("近 7 天執行"), stats.runs7d),
    ...(typeof stats.downlines === "number" ? [statCard(t("下線"), stats.downlines)] : []),
  ].join("");
  const cardGrid =
    typeof stats.downlines === "number"
      ? `<div class="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">${cards}</div>`
      : `<div class="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">${cards}</div>`;

  const facts = [
    `${t("這一頁是「總覽」（/overview），範圍是")}${scopeLabel}${t("；標題是「總覽」，副標講的是這一顆機器人現在長什麼樣、還缺什麼。")}`,
    `${t("上緣四張數字卡：")}${isPlatform ? t("已發佈 Cube") : t("已安裝 Cube")} ${stats.cubes}${t("、啟用的 Skill")} ${stats.skills}${t("、Assistant")} ${stats.assistants}${t("、近 7 天執行")} ${stats.runs7d}${typeof stats.downlines === "number" ? `${t("；平台目前有")} ${stats.downlines} ${t("台有效下線")}` : ""}${t("。")}`,
    `${t("平台自己的資料庫：")}${input.systemDbPath ?? "data/system.db"}${t("（21 張表、平台自己建，路徑固定不可改綁，AI 看不到）。")}` +
      (db ? `${t("db 插槽是選配的「App 資料庫」，給擁有者 App 用、平台不讀它：")}${db.bound ? `${t("已綁")} ${db.cubeName ?? t("（名稱讀不到）")} v${db.version ?? "?"}` : t("還沒綁，也就是 App 沒有庫可用（不影響平台）")}${db.error ? `${t("；現在有異常：")}${db.error}` : ""}${t("。")}` : t("db 插槽定義還沒安裝（不影響平台）。")),
    `${t("核心插槽已綁定")} ${boundCount} / ${core.length}${missing.length ? `${t("，還缺：")}${missing.join(t("、"))}` : t("，全部就緒")}${t("。")}`,
    ...listFacts(
      t("每個插槽的狀態"),
      slots.map(
        (slot) =>
          `${slot.name}${t("（")}${slot.slot}${t("）＝")}${
            slot.error
              ? `${t("異常（")}${slot.error}${t("）")}`
              : slot.bound
                ? `${slotStateLabel(slot, scope)}${slot.cubeName ? ` ${slot.cubeName}` : ""}${
                    slot.version ? ` v${slot.version}` : ""
                  }${slot.configured === false ? t("，必填設定還沒填完") : ""}`
                : slotStateLabel(slot, scope)
          }`,
      ),
    ),
    `${t("最近執行只列最近")} ${Math.min(runs.length, isPlatform ? 8 : 6)} ${t("筆：Run id、model、狀態、延遲與時間，不含訊息內容。")}`,
    t("插槽列表每一列右邊都有入口，可以直接跳去那一插槽的設定（平台範圍是 /bindings/\u003cslot> 一頁；工作區範圍是同一頁的錨點）。"),
    ...input.facts,
  ];
  const pageModel: PageModel = {
    path: "/overview",
    title: t("總覽"),
    summary,
    facts,
  };

  return layout({
    title: t("總覽"),
    user,
    active: "/overview",
    pageModel,
    content: `
      ${pageHeader(t("總覽"), summary)}
      ${flashBlock({ ok: input.ok ?? undefined, error: input.error ?? undefined })}
      ${cardGrid}
      ${systemDbLine({ scope, systemDbPath: input.systemDbPath })}
      <div class="mt-6">${input.body}</div>
      ${slotTableHtml(slots, scope)}
      <div class="mt-6">
        <h2 class="mb-3 font-semibold">${esc(t("最近執行"))}</h2>
        ${runsTable(runs, isPlatform ? 8 : 6)}
        <p class="mt-2 text-[11px] text-base-content/50">
          ${esc(t("逐筆明細與篩選在"))}${isPlatform ? t(" \u003ca class=\"link text-primary\" href=\"/app/usage\">用量\u003c/a>") : t(" \u003ca class=\"link text-primary\" href=\"/app/usage\">用量\u003c/a> 與 \u003ca class=\"link text-primary\" href=\"/app/audit\">稽核\u003c/a>")}${esc(t("。"))}
        </p>
      </div>
      ${input.extra ?? ""}
    `,
  });
}
