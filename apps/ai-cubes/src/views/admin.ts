import type {
  AssistantRecord,
  AuditRow,
  InstallationView,
  RecentRun,
  SkillRecord,
} from "@aicubes/kernel";
import { assistantUsesTool } from "@aicubes/kernel";
import type {
  CubeVersionRecord,
  MarketplaceCubeEntry,
  PageModel,
  PlatformSettings,
  ReasoningLevel,
  SessionUser,
  SlotDefinition,
} from "@aicubes/shared";
import type { MissingSlot } from "@aicubes/kernel";
// 頁面對應的鍵長什麼樣由 kernel 決定（`*` 舊寫法 → `/`），這裡不要自己再判一次。
import { normalizePageKey } from "@aicubes/kernel";
import type { SlotStatus, SlotUpdate } from "../services/bootstrap";
import type { AuditFilterForm } from "../services/audit-query";
import type { LocaleSlotStatus } from "../services/locale";
import type {
  ScheduleQueueName,
  ScheduleQueueStatus,
  ScheduleQueueStatusMap,
} from "../services/schedule-queue";
import { SCHEDULE_QUEUE_HISTORY_LIMIT } from "../services/schedule-queue-history";
import type { ScheduleQueueHistoryItem } from "../services/schedule-queue-history";
import type { ScheduleQueueSettings } from "../services/schedule-queue-settings";
import type { UiTranslationAdminData } from "../services/ui-translation-admin";
import { adminTranslationsTab } from "./admin-translations";
import { confirmAttr, badge, esc, flashBlock, inlineChatPanel, layout, pageHeader, pager, scriptJson, table } from "./layout";
import type { OverviewStats } from "./overview";
import { overviewPage } from "./overview";
import { listFacts } from "./page-facts";
import { auditFilterBar } from "./audit-bar";
import { extensionRack, robotSVG, slotDialogs, slotState } from "./robot";
import { panel } from "./ui";
import { bindingViewTabs } from "./skeleton";
import { OPTION_PICKER_BOOT, configFormFields, immutableLocksCard } from "./cube-settings";
import type { BindingModelChoice, ModelTestKind, ModelTestVerdict } from "../services/model-tests";
import { PAGE_TEST_SUITES } from "../services/model-test-suites";
import {
  MODEL_CHAMPION_LABEL,
  MODEL_REASONING_LABELS,
  MODEL_TEST_KIND_LABELS,
  MODEL_VISION_LABELS,
  modelSpeedText,
  normalizeBaseUrl,
  normalizeModelName,
} from "../services/model-tests";
import { modelIcon } from "./model-icons";
import type { ConfigField, ConfigSchemaDoc } from "@aicubes/cube-loader";
import type { ProbeDetail, ProbeFollowUp } from "../services/cube-settings";
import type {
  InstalledCubeState,
  InstalledOfficialResource,
  MarketplaceListingState,
  OfficialResourceStates,
} from "../services/marketplace";
import { entryVersions, resourceUpdateState } from "../services/marketplace";
import { compareVersions } from "@aicubes/shared";
import type { ToolSpec } from "@aicubes/shared";
import { slotRequirementOf } from "../tools";
import { t } from "../i18n";

/**
 * 設定頁「測試」結果的畫面形狀。
 *
 * `details`／`followUp` 是可選的：AI 插槽的測試只有一句話（平台自己打的請求），
 * cube 的 `probe()` 才會多回「測到什麼」與「下一步」。
 */
export interface SlotProbeView {
  ok: boolean;
  message: string;
  details?: ProbeDetail[];
  followUp?: ProbeFollowUp | null;
}

const typeNames: Record<string, string> = {
  "marketplace-cube": "Marketplace",
  "ai-cube": "AI",
  "agent-cube": "Agent",
  "policy-cube": "Policy",
  "db-cube": "Database",
  "store-cube": "Store",
  "auth-cube": "Auth",
  "audit-cube": "Audit",
  "coder-cube": "Coder",
  "downstream-cube": "Downstream",
  "embedding-cube": "Embedding",
  "systemone-cube": "System One",
  "schedule-cube": "Schedule",
  "tool-cube": "Tool",
  skill: "Skill",
  assistant: "Assistant",
  // 插槽也是英文：市集的分類標籤整排都是英文，只有它寫中文會很突兀。
  slot: "Slot",
};

/**
 * 角色代碼 → 畫面與助手都看得到的說法。
 *
 * 抽出來是因為使用者清單的 `facts` 要用同一份文字：兩邊各寫一次三元式，
 * 改了一邊就會出現「畫面寫訪客、助手說 guest」這種不一致。
 */
function userRoleLabel(role: string): string {
  return role === "owner" ? t("擁有者") : t("訪客");
}

export function adminCubesPage(input: {
  user: SessionUser;
  versions: CubeVersionRecord[];
  installed: InstallationView[];
  boundVersionIds?: string[];
  /** 「安全刪除」的候選（未綁定且已有更新的已發佈版本）；沒給就不畫那張卡。 */
  safeDelete?: { refs: string[]; bytes: number };
  error?: string | null;
  ok?: string | null;
}): string {
  const { user, versions, installed, boundVersionIds = [], error, ok } = input;
  const safeDelete = input.safeDelete ?? { refs: [], bytes: 0 };
  const rows = versions.map((version) => {
    const active = installed.some((inst) => inst.cubeVersionId === version.id);
    const bound = boundVersionIds.includes(version.id);
    return `<tr>
      <td>
        <div class="flex items-center gap-3">
          <img
            src="/assets/cubes/${encodeURIComponent(version.id)}/icon"
            alt=""
            width="36"
            height="36"
            loading="lazy"
            decoding="async"
            class="h-9 w-9 shrink-0 rounded-lg border border-base-300 bg-base-200 object-cover"
          />
          <div class="min-w-0">
            <div class="font-medium" title="${esc(version.cubeId)}">${esc(version.name)}</div>
            <div class="font-mono text-xs text-base-content/50">${esc(version.manifest.nameEn ?? version.cubeId)}</div>
          </div>
        </div>
      </td>
      <td>${badge(typeNames[version.type] ?? version.type, "neutral")}</td>
      <td class="font-mono text-xs">${esc(version.version)}</td>
      <td>${badge(version.status, version.status === "published" ? "success" : "warning")}</td>
      <td class="font-mono text-[10px] text-base-content/50">${esc(version.checksum.slice(0, 12))}…</td>
      <td class="text-xs text-base-content/60">${esc((version.sizeBytes / 1024).toFixed(1))} KB</td>
      <td class="text-right">
        <form method="post" action="/cubes/${esc(version.id)}/status" class="inline">
          <input type="hidden" name="status" value="${version.status === "published" ? "security_hold" : "published"}" />
          <button class="btn btn-ghost btn-xs ${version.status === "published" ? "text-warning" : "text-success"}" type="submit">
            ${version.status === "published" ? t("安全下架") : t("重新發布")}
          </button>
        </form>
        ${
          bound
            ? `<button class="btn btn-ghost btn-xs text-base-content/40" type="button" disabled title="${esc(t("正被綁定使用，請先解除綁定"))}">${esc(t("刪除"))}</button>`
            : `<form method="post" action="/cubes/${esc(version.id)}/delete" class="inline"
                 ${confirmAttr(t("刪除 {cube}@{version}？此動作無法復原。", { cube: version.cubeId, version: version.version }))}>
                 <button class="btn btn-ghost btn-xs text-error" type="submit">${esc(t("刪除"))}</button>
               </form>`
        }
      </td>
    </tr>`;
  });
  const published = versions.filter((version) => version.status === "published").length;
  const pageModel: PageModel = {
    path: "/cubes",
    title: t("Cube 資源庫"),
    summary: t("匯入與管理 Cube 版本：上傳官方 zip 後驗證並發布，既能安全下架，也能刪除沒人綁定的版本。"),
    facts: [
      `${t("目前有")} ${versions.length} ${t("個 Cube 版本，其中已發布")} ${published} ${t("個。")}`,
      // 清單用畫面上同一批 `versions`：問「有哪些 Cube 版本」要答得出來（見 `page-facts.ts`）。
      ...listFacts(
        t("資源庫裡的版本（cubeId@版本，括號是狀態）"),
        versions.map(
          (version) =>
            `${version.cubeId}@v${version.version}${
              version.status === "published" ? "" : `${t("（")}${version.status}${t("）")}`
            }${boundVersionIds.includes(version.id) ? t("（綁定中）") : ""}`,
        ),
      ),
      t("上方「匯入官方 Cube」上傳 zip：格式是 cube.json + config.schema.json + dist/index.js，系統會檢查 manifest、entry、路徑與壓縮比，通過就立即發布。"),
      t("每一列右邊的按鈕：已發布的可以「安全下架」（變 security_hold，已綁定的仍可運作但不能再被新綁定），下架的可以「重新發布」。"),
      t("「刪除」只有沒被任何綁定引用的版本可按；綁定中的那一列會是灰色不可按，要先去「總覽」解除。"),
      t("頁面下方可能有「安全刪除舊版」卡片：只列未綁定、且同一個 Cube 已有更新已發布版本的舊版，按下去無法復原。"),
    ],
  };
  return layout({
    title: t("Cube 資源庫"),
    user,
    active: "/cubes",
    pageModel,
    content: `
      ${pageHeader(t("Cube 資源庫"), t("初期僅匯入平台自製的第一方 Cube。"))}
      ${flashBlock({ ok: ok ?? undefined, error: error ?? undefined })}
      <form method="post" action="/cubes/upload" enctype="multipart/form-data" class="card border border-base-300 bg-base-100">
        <div class="card-body gap-3">
          <h2 class="font-semibold">${esc(t("匯入官方 Cube"))}</h2>
          <p class="text-xs text-base-content/60">${esc(t("上傳 zip，系統會檢查 manifest、entry、路徑與壓縮比，通過後立即發布。"))}</p>
          <div class="flex flex-wrap items-center gap-3">
            <div class="min-w-0 flex-1">
              <input class="file-input file-input-bordered file-input-sm" type="file" name="package" accept=".zip" required />
            </div>
            <button class="btn btn-primary btn-sm shrink-0" type="submit">${esc(t("驗證並發布"))}</button>
          </div>
          <p class="text-xs text-base-content/50">${esc(t("格式：cube.json + config.schema.json + dist/index.js"))}</p>
        </div>
      </form>
      <div class="mt-5">
        ${table(["Cube", t("類型"), t("版本"), t("狀態"), "Checksum", t("大小"), ""], rows, t("尚未匯入任何 Cube。"))}
      </div>
      ${safeDeleteCard(safeDelete)}
    `,
  });
}

/**
 * 「安全刪除舊版」卡片（規劃書 §8.1）。
 *
 * 只列出**現在按下去會被刪掉**的版本與可釋放空間；沒有任何候選就整張卡收起來，
 * 不留一個永遠按不下去的按鈕。刪除條件寫在卡片上（未綁定 ＋ 已有更新的已發佈
 * 版本），因為「舊」的定義是這功能唯一的判斷依據，藏起來管理員會不敢按。
 */
function safeDeleteCard(plan: { refs: string[]; bytes: number }): string {
  if (plan.refs.length === 0) return "";
  const count = plan.refs.length;
  const size = (plan.bytes / 1024).toFixed(1);
  const confirmText = t("刪除 {count} 個舊版？此動作無法復原，要恢復只能重新上傳或從市集下載。", { count });
  // 版型走 `ui.ts` 的 `panel()`（§4.6.1 的 L2）：外框、標題列、間距一次決定。
  // 原本這裡手寫 `card` ＋ `card-body gap-3` ＋ 自組標題列 —— 全站 44 處都這樣寫，
  // 「同一種卡片」的間距與標題樣式就是這樣一處一處漂走的。
  return panel({
    tone: "warning",
    className: "mt-5",
    title: t("安全刪除舊版"),
    description:
      t("只會刪掉「沒有被任何綁定引用」而且「同一個 Cube 已經有更新的已發佈版本」的版本。綁定中的版本與每個 Cube 的最新版本都不會被選中；被安全下架、來不及更新到的那一版也不算。"),
    actions: `<div class="text-right text-xs text-base-content/60">${esc(t("可刪"))} ${count} ${esc(t("個 · 釋放約"))} ${size} KB</div>`,
    body: `<details class="rounded-lg border border-base-300 bg-base-200 px-3 py-2 text-xs">
        <summary class="cursor-pointer text-base-content/70">${esc(t("檢視這"))} ${count} ${esc(t("個舊版"))}</summary>
        <ul class="mt-2 max-h-60 space-y-1 overflow-y-auto font-mono text-[11px] text-base-content/60">
          ${plan.refs.map((ref) => `<li>${esc(ref)}</li>`).join("")}
        </ul>
      </details>
      <form method="post" action="/cubes/safe-delete" ${confirmAttr(confirmText)}>
        <button class="btn btn-outline border-warning text-warning btn-sm" type="submit">${esc(t("刪除這"))} ${count} ${esc(t("個舊版"))}</button>
      </form>`,
  });
}

/** 分類篩選的固定順序：插槽在最前（要先安裝才綁得起來），再 Cube、Skill、Assistant。 */
const MARKETPLACE_TYPE_ORDER = [
  "slot",
  "ai-cube",
  "agent-cube",
  "policy-cube",
  "db-cube",
  "store-cube",
  "auth-cube",
  "marketplace-cube",
  "audit-cube",
  // 排程插槽（`official.schedule.basic`）原本不在這張表裡：它會掉到「未知類型」
  // 分組、chip 直接顯示原始型別 `schedule-cube`（實測截圖可見）。補進來才跟其他
  // 分類一樣有英文標籤，也排在固定的位置。同樣的漏法後來又在 `coder-cube`／
  // `systemone-cube`／`embedding-cube`／`downstream-cube` 上發生過一次，所以這張
  // 表要跟 `cubes/resources/official/slot.*.json` 的 `cubeType` 對得上。
  "schedule-cube",
  "systemone-cube",
  "embedding-cube",
  "downstream-cube",
  "coder-cube",
  "tool-cube",
  "skill",
  "assistant",
];

/** 一頁幾張卡（三欄版面的三列）。 */
const MARKETPLACE_PER_PAGE = 9;

/** 「進貨狀態」那一排 chip 的中文（與 `MarketplaceListingState` 一一對應）。 */
const SHOW_STATE_LABEL: Record<MarketplaceListingState, string> = {
  new: "新商品",
  update: "可更新",
  same: "已最新",
};

/**
 * 市集卡片右上角的分類標籤。
 *
 * 一律英文：Cube 的類型本來就是英文（`ai-cube` → AI），插槽若寫「插槽」就會
 * 在同一頁裡中英混雜。英文語境裡的插槽就是 Slot，不叫 Socket。
 */
function marketplaceTypeName(type: string): string {
  return typeNames[type] ?? type;
}

/**
 * 卡片圖示網址：**每筆條目自己一張**（`/assets/marketplace-icons/<id>.png`）。
 *
 * 圖示由市集 Cube 帶著走（`fetchIcon`），路由在條目沒帶圖示時退回類型圖，
 * 所以這裡不必知道對方是 Cube、插槽還是 Skill —— 也沒有一份「id → 圖示」的
 * 對照表要維護（舊版的對照表只看得到類型，MariaDB 與 SQLite 長得一模一樣）。
 */
function marketplaceIconUrl(entry: MarketplaceCubeEntry): string {
  return `/assets/marketplace-icons/${encodeURIComponent(entry.id)}.png`;
}

/**
 * 市集：分類篩選 + 卡片 + 分頁。
 *
 * 篩選與分頁都走網址（`?type=db-cube&page=2`），不靠前端的 JS 狀態：換頁、
 * 上一頁、分享連結都直接可用，也不需要在 Alpine 裡再維護一份清單。
 */
/** 市集卡片與詳細頁共用的判定：同一個條目在兩個地方不可以講不一樣的話。 */
interface MarketplaceActionInput {
  /** 舊呼叫端傳來的「已安裝識別碼」（`id@version`／`skill.slug`）。 */
  installedRefs?: string[];
  installedSlotVersions?: Record<string, string>;
  resourceStates?: OfficialResourceStates;
  cubeStates?: Record<string, InstalledCubeState>;
}

/**
 * 「這一筆現在該按什麼」：下載／更新／降級／已安裝，加上「其他版本」清單。
 *
 * 抽出來的理由很實際：列表頁的卡片與單一商品的詳細頁都要講同一件事（有沒有裝、
 * 裝的是哪一版、按下去會發生什麼）。兩邊各寫一份三元式，第一次改版就會出現
 * 「卡片說可更新、詳細頁說已最新」——那比少一個按鈕糟得多。
 *
 * `dense` 只影響按鈕大小：列表頁的卡片用 `btn-xs`，詳細頁有空間用 `btn-sm`。
 */
function marketplaceActionKit(input: MarketplaceActionInput) {
  const kindOf = (entry: MarketplaceCubeEntry): string => entry.kind ?? "cube";

  /** 下載表單；指定版本／降級確認都由這裡帶（不帶 `version` 就是目前版本）。 */
  const downloadForm = (
    entry: MarketplaceCubeEntry,
    options: {
      label?: string;
      version?: string;
      /** 降級：帶 `confirm` 並在送出前跳一次確認。 */
      downgrade?: boolean;
      confirm?: string;
      /** `false`＝詳細頁的大按鈕（`btn-sm`）；預設是卡片裡的 `btn-xs`。 */
      dense?: boolean;
    } = {},
  ): string => {
    const label = options.label ?? t("下載並安裝");
    const version = options.version ?? entry.version;
    const size = options.dense === false ? "btn-sm" : "btn-xs";
    return `<form method="post" action="/marketplace/${encodeURIComponent(entry.id)}/download" class="inline"${
      options.confirm ? confirmAttr(options.confirm) : ""
    }>
                 <input type="hidden" name="version" value="${esc(version)}" />
                 ${options.downgrade ? `<input type="hidden" name="confirm" value="1" />` : ""}
                 <button class="btn btn-primary ${size}" type="submit">${label}</button>
               </form>`;
  };

  /** 這個條目目前裝的是哪一版（Cube 以平台綁定優先；沒綁就取最高已安裝版）。 */
  const installedVersionOfEntry = (entry: MarketplaceCubeEntry): string | null => {
    const kind = kindOf(entry);
    if (kind === "slot") return input.installedSlotVersions?.[entry.id] ?? null;
    if (kind === "skill" || kind === "assistant") {
      return input.resourceStates?.installed[entry.id]?.version ?? null;
    }
    const cube = input.cubeStates?.[entry.id];
    return cube ? (cube.boundVersion ?? cube.versions[0] ?? null) : null;
  };

  /**
   * 「其他版本」清單：市集保留舊版是為了出事時能裝回去，不是回滾功能。
   * 選比目前舊的版本會變成降級，要再確認一次。
   */
  const versionPicker = (
    entry: MarketplaceCubeEntry,
    options: { dense?: boolean } = {},
  ): string => {
    const list = entryVersions(entry);
    if (list.length <= 1) return "";
    const installed = installedVersionOfEntry(entry);
    const rows = list
      .map((item) => {
        const cmp = installed ? compareVersions(item.version, installed) : null;
        const downgrade = cmp !== null && cmp < 0;
        const current = installed === item.version;
        return `<div class="flex items-center justify-between gap-2 border-t border-base-200 py-1 first:border-t-0">
          <span class="font-mono text-[11px]">v${esc(item.version)}${current ? t("（目前）") : ""}</span>
          ${
            current
              ? ""
              : downloadForm(entry, {
                  label: downgrade ? t("降級安裝") : t("安裝此版本"),
                  version: item.version,
                  downgrade,
                  dense: options.dense,
                  confirm: downgrade
                    ? t("v{version} 比目前安裝的版本舊，確定要降級嗎？", { version: item.version })
                    : undefined,
                })
          }
        </div>`;
      })
      .join("");
    return `<details class="mt-1 w-full text-[11px] text-base-content/60">
      <summary class="cursor-pointer select-none">${esc(t("其他版本（"))}${list.length}${esc(t("）"))}</summary>
      <div class="mt-1">${rows}</div>
    </details>`;
  };

  /** 未綁定的安裝（工作區）提醒：管理員按更新不會代為更新別人的工作區。 */
  const workspaceNote = (state: InstalledCubeState): string =>
    state.workspaceInstalls > 0
      ? `<span class="text-[10px] text-base-content/40">${esc(t("另有"))} ${state.workspaceInstalls} ${esc(t("個未綁定的安裝"))}</span>`
      : "";

  const actionFor = (
    entry: MarketplaceCubeEntry,
    options: { dense?: boolean } = {},
  ): string => {
    const kind = kindOf(entry);
    const picker = versionPicker(entry, options);
    /** 同一個條目、同一個大小；只剩「標籤與確認」不同。 */
    const install = (
      extra: { label?: string; downgrade?: boolean; confirm?: string } = {},
    ): string => downloadForm(entry, { dense: options.dense, ...extra });

    if (kind === "cube") {
      const states = input.cubeStates;
      const state = states?.[entry.id];
      if (!state || state.versions.length === 0) {
        /*
         * 有帶 `cubeStates` 卻沒有這一筆＝**只是資源庫裡有版本，從來沒下載過**。
         * 平台的資源庫（`cube_versions`）在建置時就有官方 Cube 的檔案，那不等於
         * 安裝過；舊版之前落到下面的 `installedRefs` 判定，於是 MariaDB 明明沒裝也
         * 顯示綠色「已安裝」（實測截圖）。沒裝就老實給「下載並安裝」。
         */
        if (states) {
          return `<div class="flex flex-wrap items-center justify-end gap-2">${install()}</div>${picker}`;
        }
        // 舊呼叫端沒帶 cubeStates：退回「這個版本在不在已安裝清單」的舊判定。
        return input.installedRefs?.includes(`${entry.id}@${entry.version}`)
          ? `<div class="flex flex-wrap items-center justify-end gap-2">${badge(t("已安裝"), "success")}</div>`
          : `<div class="flex flex-wrap items-center justify-end gap-2">${install()}</div>${picker}`;
      }
      if (state.boundVersion) {
        const bound = state.boundVersion;
        const cmp = compareVersions(entry.version, bound);
        const versionBadge = badge(`${t("綁定中 v")}${esc(bound)}`, "success");
        if (cmp === 0) {
          return `<div class="flex flex-wrap items-center justify-end gap-2">${versionBadge}${workspaceNote(
            state,
          )}</div>${picker}`;
        }
        if (cmp !== null && cmp < 0) {
          return `<div class="flex flex-wrap items-center justify-end gap-2">${versionBadge}${badge(
            t("市集較舊"),
            "neutral",
          )}${workspaceNote(state)}</div>${picker}`;
        }
        return `<div class="flex flex-wrap items-center justify-end gap-2">${versionBadge}${install({
          label: t("更新"),
        })}${workspaceNote(state)}</div>${picker}`;
      }
      // 已下載、但平台還沒綁定：分清楚「已下載」與「綁定中」。
      const newest = state.versions[0];
      const hasLatest = state.versions.includes(entry.version);
      const newestCmp = compareVersions(entry.version, newest);
      const older = newestCmp !== null && newestCmp < 0;
      const action = hasLatest ? "" : older ? badge(t("市集較舊"), "neutral") : install({ label: t("更新") });
      return `<div class="flex flex-wrap items-center justify-end gap-2">${badge(
        `${t("已下載 v")}${esc(newest)}${t("（未綁定）")}`,
        "neutral",
      )}${action}<a class="link text-primary text-[11px]" href="/overview">${esc(t("去綁定"))}</a></div>${picker}`;
    }

    if (kind === "slot") {
      const slotVersion = input.installedSlotVersions?.[entry.id];
      if (slotVersion === undefined) {
        return `<div class="flex flex-wrap items-center justify-end gap-2">${install()}</div>${picker}`;
      }
      const cmp = compareVersions(entry.version, slotVersion);
      const versionBadge = badge(`${t("已安裝 v")}${esc(slotVersion)}`, "neutral");
      if (cmp === 0) {
        return `<div class="flex flex-wrap items-center justify-end gap-2">${versionBadge}</div>${picker}`;
      }
      if (cmp !== null && cmp < 0) {
        return `<div class="flex flex-wrap items-center justify-end gap-2">${versionBadge}${badge(
          t("市集較舊"),
          "neutral",
        )}</div>${picker}`;
      }
      return `<div class="flex flex-wrap items-center justify-end gap-2">${versionBadge}${install({
        label: t("更新"),
      })}</div>${picker}`;
    }

    // Skill / Assistant
    const state = input.resourceStates?.installed[entry.id];
    if (!state) {
      // 舊呼叫端沒帶版本狀態，或這筆是「有裝但沒有來源標記」的舊資料。
      return input.installedRefs?.includes(entry.id)
        ? `<div class="flex flex-wrap items-center justify-end gap-2">${badge(t("已安裝"), "success")}</div>`
        : `<div class="flex flex-wrap items-center justify-end gap-2">${install()}</div>`;
    }
    const versionBadge = state.version
      ? badge(`${t("已安裝 v")}${esc(state.version)}`, "neutral")
      : badge(t("已安裝（版本未記錄）"), "neutral");
    if (state.modified) {
      // 分叉：市集不再提供更新，只能回資源自己的頁面還原。
      const href = kind === "skill" ? `/skills/${esc(state.id)}` : `/assistants/${esc(state.id)}`;
      return `<div class="flex flex-wrap items-center justify-end gap-2">${versionBadge}${badge(
        state.version ? `${t("本機分支（分叉自 v")}${esc(state.version)}${t("）")}` : t("本機分支"),
        "warning",
      )}<a class="link text-primary text-[11px]" href="${href}">${esc(t("管理"))}</a></div>`;
    }
    const updateState = resourceUpdateState(state.version, entry.version);
    if (updateState === "latest") {
      // 已經最新：不給 update，但版本清單仍然要在（出事時可以自己裝回舊版）。
      return `<div class="flex flex-wrap items-center justify-end gap-2">${versionBadge}</div>${picker}`;
    }
    if (updateState === "downgrade") {
      return `<div class="flex flex-wrap items-center justify-end gap-2">${versionBadge}${badge(
        t("市集較舊"),
        "neutral",
      )}</div>${picker}`;
    }
    // 版本未記錄＝不知道有沒有被改過：照樣要確認一次（那是舊資料的特例）。
    const label = state.version === null ? t("更新（需確認）") : t("更新");
    const needsConfirm = state.version === null;
    return `<div class="flex flex-wrap items-center justify-end gap-2">${versionBadge}${install({
      label,
      downgrade: needsConfirm,
      confirm: needsConfirm ? t("這筆資源的來源版本未記錄，更新會覆蓋目前的內容。要繼續嗎？") : undefined,
    })}</div>`;
  };

  return { kindOf, downloadForm, installedVersionOfEntry, versionPicker, actionFor };
}

export function adminMarketplacePage(input: {
  user: SessionUser;
  /** 有沒有抓到上線的市集清單（沒有＝沒綁上線插槽、或上線現在連不上）。 */
  available: boolean;
  /**
   * 上線插槽的狀態：空狀態要分「沒綁上線」與「綁了但抓不到」兩種話。
   *
   * 上線是一顆 Cube（規格 §4），所以這裡講的是「綁了哪一顆、哪一版」，不是
   * 一個網址 —— 網址是那顆 Cube 的設定，不是平台的事。
   */
  upline?: {
    cubeId: string | null;
    installationId?: string | null;
    version: string | null;
    name: string | null;
  };
  /**
   * 上線跟出向的 `marketplace` 綁的是同一份安裝＝拿自己的貨架當上線。
   *
   * 不擋（那可能是刻意的：把另一個目錄當上線時，用同一顆 Cube 但不同安裝才是常態；
   * 同一份安裝就是同一個目錄），但要講出來 —— 這頁列出的會是**自己的貨**。
   */
  selfReferential?: boolean;
  entries: MarketplaceCubeEntry[];
  /**
   * 舊呼叫端還在傳的「已安裝識別碼」；畫面已改用 `cubeStates` / `resourceStates`
   * 判斷狀態（那個字串分不出「已下載」與「綁定中」）。
   */
  installedRefs?: string[];
  /**
   * 已安裝的插槽定義：`resourceId → 已安裝的版本`。
   *
   * 插槽是**就地更新**的（同一個 key 換版本，不新增一筆），所以「已安裝」不能
   * 只看 id 在不在：要拿版本比，才知道市集這一版是不是比裝著的還新。
   */
  installedSlotVersions?: Record<string, string>;
  /**
   * 已安裝的官方 Skill / Assistant 版本狀態（`loadOfficialResourceStates()`）。
   *
   * 沒給時退回舊行為：只看 slug 在不在、顯示「已安裝」，不顯示版本也不給更新
   * 按鈕。測試與其他呼叫端不必為此準備一份假的市集。
   */
  resourceStates?: OfficialResourceStates;
  /**
   * 已安裝的 Cube 狀態（`services/marketplace.ts:cubeInstallStates`）：卡片要分
   * 「已下載（未綁定）」與「綁定中」，並顯示還有幾個工作區在用舊版。
   */
  cubeStates?: Record<string, InstalledCubeState>;
  /** 目前的分類（`entry.type`）；`null` 或未給 = 全部。 */
  filterType?: string | null;
  /**
   * 每一筆貨對本機來說是什麼狀態（`services/marketplace.ts:enrichMarketplaceListing`）。
   *
   * 有了它，這一頁才切得出「新商品／可更新」——而那正是**只**需要向上線要明細的
   * 那幾筆。沒給（貨架、舊呼叫端、測試）就不顯示這一排 chip，其餘照舊。
   */
  listingStates?: Record<string, MarketplaceListingState>;
  /** 目前的狀態篩選：`new`／`update`／`same`；`null` 或未給 = 全部。 */
  showState?: string | null;
  /** 目前頁碼（1 起算）。 */
  page?: number;
  /**
   * 這份清單不是剛從上線抓的（`services/upline-cache.ts` 的 warning）。
   *
   * 上線連不上時退回上次的清單，但**不能假裝它是新的**：畫面上要說「幾分鐘前抓的」，
   * 並給一個「重新抓取」的入口（`?refresh=1`）。
   */
  cacheNote?: string | null;
  ok?: string | null;
  error?: string | null;
}): string {
  const { user, available, entries, installedRefs, ok, error } = input;
  const upline = input.upline ?? { cubeId: null, version: null, name: null };

  // 卡片順序跟分類 chip 一致：先插槽、再 Cube、最後 Skill／Assistant；
  // 同一類別裡照中文主名排，捲動時不會覺得資源跳來跳去。
  const rank = (type: string): number => {
    const index = MARKETPLACE_TYPE_ORDER.indexOf(type);
    return index === -1 ? MARKETPLACE_TYPE_ORDER.length : index;
  };
  const ordered = [...entries].sort(
    (a, b) => rank(a.type) - rank(b.type) || a.name.localeCompare(b.name, "zh-Hant"),
  );

  /*
   * 進貨狀態（新商品／可更新／已最新）。這一排是「有事要做嗎」的維度，與上面
   * 的分類是**兩個獨立維度**，所以兩邊都保留、可以疊。
   *
   * 為什麼要有它：向上線要貨拆成三階段之後，「這一頁要畫哪幾張卡」決定「要向
   * 上線要幾個明細」。切到「新商品＋可更新」＝只為真的新東西付那筆傳輸。
   */
  const listingStates = input.listingStates;
  const stateCounts = new Map<MarketplaceListingState, number>();
  if (listingStates) {
    for (const entry of entries) {
      const state = listingStates[entry.id];
      if (state) stateCounts.set(state, (stateCounts.get(state) ?? 0) + 1);
    }
  }
  const requestedState = input.showState;
  const showState: MarketplaceListingState | null =
    listingStates && (requestedState === "new" || requestedState === "update" || requestedState === "same")
      ? requestedState
      : null;
  const stateFiltered = showState
    ? ordered.filter((entry) => listingStates?.[entry.id] === showState)
    : ordered;

  // 分類只列真的有的類型，而且順序固定，不跟著市集回傳的順序跳。
  //
  // 計數算在**目前的狀態篩選之內**：切到「新商品」時 chip 說的是「新商品裡有幾個
  // 插槽」。跨維度算總數會出現「chip 寫 5、點進去 0 張卡」——而且那幾筆的類型
  // 可能是猜的（沒問明細時新商品只知道 id 與版本）。
  const counts = new Map<string, number>();
  for (const entry of stateFiltered) {
    counts.set(entry.type, (counts.get(entry.type) ?? 0) + 1);
  }
  // 網址上的分類如果已經不存在（市集換版、手打錯），就當作「全部」，
  // 不要停在一個永遠空白的頁面。
  const filterType = input.filterType && counts.has(input.filterType) ? input.filterType : null;
  const knownTypes = MARKETPLACE_TYPE_ORDER.filter((type) => counts.has(type));
  const unknownTypes = [...counts.keys()]
    .filter((type) => !MARKETPLACE_TYPE_ORDER.includes(type))
    .sort();
  const types = [...knownTypes, ...unknownTypes];

  const filtered = filterType
    ? stateFiltered.filter((entry) => entry.type === filterType)
    : stateFiltered;
  const pageCount = Math.ceil(filtered.length / MARKETPLACE_PER_PAGE);
  const page = Math.min(Math.max(1, input.page ?? 1), Math.max(1, pageCount));
  const visible = filtered.slice((page - 1) * MARKETPLACE_PER_PAGE, page * MARKETPLACE_PER_PAGE);

  // 「這一筆現在該按什麼」與卡片、詳細頁共用（同一套判定，不會兩邊講不一樣）。
  const { downloadForm, versionPicker, actionFor } = marketplaceActionKit(input);

  const card = (entry: MarketplaceCubeEntry): string => {
    const description =
      entry.description && entry.description.length > 0 ? entry.description : t("這個資源還沒有提供說明。");
    return `<article class="card flex flex-col gap-3 border border-base-300 bg-base-100 p-5">
      <div class="flex items-start gap-3">
        <img
          src="${esc(marketplaceIconUrl(entry))}"
          alt=""
          width="48"
          height="48"
          loading="lazy"
          decoding="async"
          class="h-12 w-12 shrink-0 rounded-xl border border-base-300 bg-base-200 object-cover"
        />
        <div class="min-w-0 flex-1">
          <div class="flex items-start justify-between gap-2">
            <h3 class="truncate font-semibold" title="${esc(entry.id)}"><a class="link" href="/marketplace/${encodeURIComponent(entry.id)}">${esc(entry.name)}</a></h3>
            ${badge(marketplaceTypeName(entry.type), "neutral")}
          </div>
          <div class="truncate font-mono text-xs text-base-content/50">${esc(entry.nameEn ?? entry.id)}</div>
        </div>
      </div>
      <p class="text-sm leading-relaxed text-base-content/70">${esc(description)}</p>
      <div class="mt-auto flex flex-wrap items-center justify-between gap-2 border-t border-base-200 pt-3 text-xs text-base-content/50">
        <span class="font-mono">v${esc(entry.version)}</span>
        ${actionFor(entry)}
      </div>
    </article>`;
  };

  /**
   * 這一頁的網址。兩個篩選維度（進貨狀態、分類）**互相保留**，換一個不會把另一個
   * 清掉；換篩選一律回第 1 頁（第 3 頁的第 1 筆在新條件下沒有意義）。
   */
  const marketUrl = (options: {
    type?: string | null;
    state?: MarketplaceListingState | null;
  } = {}): string => {
    const type = options.type === undefined ? filterType : options.type;
    const state = options.state === undefined ? showState : options.state;
    const params = new URLSearchParams();
    if (state) params.set("state", state);
    if (type) params.set("type", type);
    const query = params.toString();
    return query ? `/marketplace?${query}` : "/marketplace";
  };

  const chipLink = (href: string, active: boolean, label: string, count: number): string =>
    `<a href="${href}" class="badge ${active ? "badge-primary" : "badge-ghost"} py-1"${
      active ? ' aria-current="page"' : ""
    }>${esc(label)}<span class="ml-1.5 opacity-60">${esc(count)}</span></a>`;

  const chip = (type: string | null, label: string, count: number): string =>
    chipLink(marketUrl({ type }), filterType === type, label, count);

  /** 進貨狀態的 chip。只有上線給了狀態時才畫（貨架沒有「新不新」這回事）。 */
  const stateChip = (state: MarketplaceListingState | null, label: string, count: number): string =>
    chipLink(marketUrl({ state }), showState === state, label, count);

  const stateChips = listingStates
    ? `<div class="mb-2 flex flex-wrap items-center gap-2" aria-label="${esc(t("進貨狀態"))}">
    ${stateChip(null, t("全部"), entries.length)}
    ${stateChip("new", t("新商品"), stateCounts.get("new") ?? 0)}
    ${stateChip("update", t("可更新"), stateCounts.get("update") ?? 0)}
    ${stateChip("same", t("已最新"), stateCounts.get("same") ?? 0)}
  </div>`
    : "";

  const chips = `${stateChips}<div class="mb-4 flex flex-wrap items-center gap-2" aria-label="${esc(t("資源分類"))}">
    ${chip(null, "All", stateFiltered.length)}
    ${types.map((type) => chip(type, marketplaceTypeName(type), counts.get(type) ?? 0)).join("")}
  </div>`;

  const emptyText =
    showState === "new"
      ? t("沒有新商品：上線有的貨你的貨架上都已經有了。")
      : showState === "update"
        ? t("沒有可更新的商品：貨架上的版本都是最新的。")
        : showState === "same"
          ? t("沒有「已是最新」的條目。")
          : t("市集目前沒有可下載的資源。");

  const list =
    visible.length > 0
      ? `<div class="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">${visible.map(card).join("")}</div>`
      : `<div class="rounded-xl border border-dashed border-base-300 bg-base-100 p-8 text-center text-sm text-base-content/60">
          ${esc(emptyText)}
        </div>`;

  /*
   * 頁面資料（`PageModel`）給右側助手：**清單本身就是這一頁的資料**。
   *
   * 2026-11-23 實測：facts 只寫「這一頁在做什麼」時，問「支援哪些資料庫」助手只能回
   * 「頁面資料沒有提到資料庫支援的具體清單」——清單明明就在畫面上（MariaDB、SQLite
   * 兩張卡），只是沒寫進 prompt。所以這裡把「有哪幾類、每類有哪些條目、資料庫插槽的
   * 規則、平台目前綁了什麼」都寫進去；問「有沒有支援某某」才答得出來。
   *
   * 預算：schema 上限 24 條 × 300 字，kernel 組 prompt 時再截到 2000 字
   * （`PAGE_FACTS_MAX_CHARS`）——超過就是尾巴被丟掉，所以重要的放前面。
   */
  const namesOf = (type: string): string =>
    ordered
      .filter((item) => item.type === type)
      .map((item) => item.name)
      .join(t("、"));
  /**
   * 卡片右下角那顆狀態（與 `actionFor()` 同一套判定），助手才答得出「裝了沒」。
   *
   * `version` 是市集這一版：綁定版跟它一樣時只寫「綁定在 db 插槽」，
   * 不然 facts 會變成「official.db.sqlite v1.4.0，平台綁定在 db 插槽，v1.4.0」
   * ——同一句話講兩次版本，模型也容易抄成兩個不同版本。
   */
  const cubeStateText = (id: string, version: string): string => {
    const state = input.cubeStates?.[id];
    if (!state || state.versions.length === 0) return t("未下載");
    if (state.boundSlot) {
      return state.boundVersion === version
        ? `${t("平台綁定在")} ${state.boundSlot} ${t("插槽")}`
        : `${t("平台綁定在")} ${state.boundSlot} ${t("插槽的 v")}${state.boundVersion}`;
    }
    return `${t("已下載 v")}${state.versions[0]}${t("，未綁定")}`;
  };
  /** 卡片說明的開頭：整段太長會吃掉其他事實的額度。 */
  const shortDescription = (target: MarketplaceCubeEntry, max: number): string => {
    const text = (target.description ?? "").replace(/\s+/g, " ").trim();
    if (!text) return t("這個資源沒有提供說明");
    if (text.length <= max) return text;
    // 盡量斷在句號／分號：prompt 裡冒出半句或半個括號，模型很容易補錯。
    const cut = text.slice(0, max);
    const stop = Math.max(cut.lastIndexOf(t("。")), cut.lastIndexOf(t("；")));
    return stop >= max / 2 ? `${text.slice(0, stop + 1)}…` : `${cut}…`;
  };
  // Database 類要逐筆寫說明（「有沒有支援某某資料庫」是最常問的一題），其他類別
  // 只列名稱——24 筆的說明全寫進來會超過 2000 字，尾巴反而被截掉。
  const databaseEntries = ordered.filter((entry) => entry.type === "db-cube");
  const otherTypes = types.filter((type) => type !== "db-cube");
  /** `db` 插槽綁了哪一顆是「支援哪些資料庫」的答案本身，先把它挑出來。 */
  const boundSlots = Object.entries(input.cubeStates ?? {})
    .filter(([, state]) => state.boundSlot)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([id, state]) => `${state.boundSlot}${t("＝")}${id.replace(/^official\./, "")} v${state.boundVersion}`);

  const facts = [
    `${t("這是上線的市集（我向誰進貨）")}${available ? "" : t("，目前沒有載入到清單")}${t("；共")} ${entries.length} ${t("個條目，分")} ${types.length} ${t("類。")}`,
    input.cacheNote
      ? `${t("這份清單來自暫存，不是剛抓的：")}${input.cacheNote}${t("。畫面上有「重新抓取」可以現在重連上線。")}`
      : "",
    // 使用者常常是「篩選過的畫面」在問（截圖就是 ?type=db-cube），不講清楚他會覺得
    // 助手在講別的東西（「我只看到 MariaDB 跟 SQLite」）。
    `${t("畫面目前")}${showState ? `${t("只顯示「")}${t(SHOW_STATE_LABEL[showState])}${t("」的")}` : ""}${filterType ? `${t("只顯示")} ${marketplaceTypeName(filterType)} ${t("類")}` : t("顯示全部類別")}${t("的第")} ${page} / ${pageCount} ${t("頁（一頁")} ${MARKETPLACE_PER_PAGE} ${t("張卡）；其他條目要換頁或點分類 chip。")}`,
    t("資料庫支援由 db 插槽決定：綁哪一顆就支援哪個資料庫；那是 App 用的庫，平台自己的 21 張表固定在 data/system.db。插槽只要求 db.provider，要有 DDL 與交易再另外提供 db.platform，不合格的版本在綁定頁就會被擋下。"),
    ...databaseEntries.map(
      (entry) =>
        `${t("Database 條目「")}${entry.name}${t("」（")}${entry.id} v${entry.version}${t("，")}${cubeStateText(entry.id, entry.version)}${t("）：")}${shortDescription(entry, 150)}`,
    ),
    databaseEntries.length > 0
      ? `${t("市集的 Database 類就只有上面")} ${databaseEntries.length} ${t("筆，沒有 MongoDB、PostgreSQL 之類的官方條目；要用其他資料庫得自己開發符合 db 插槽契約的 Cube，平台不綁定特定資料庫。")}`
      : t("市集目前沒有 Database 類的條目。"),
    otherTypes.length > 0
      ? `${t("市集裡的條目（分類標籤 數量（名稱））：")}${otherTypes.map((type) => `${marketplaceTypeName(type)} ${counts.get(type)}${t("（")}${namesOf(type)}${t("）")}`).join(t("、"))}${t("。")}`
      : "",
    boundSlots.length > 0
      ? `${t("平台目前已綁定的插槽：")}${boundSlots.join(t("、"))}${t("。")}`
      : t("平台目前沒有任何插槽綁定（六顆核心插槽要先在「我的貨架」安裝插槽定義，再去總覽選版本）。"),
    t("卡片右下角的按鈕：沒下載是「下載並安裝」；下載了但平台沒綁定是「已下載 vX（未綁定）」加一個「去綁定」；綁定中是「綁定中 vX」，市集有更新版時多一顆「更新」；插槽與 Skill／Assistant 是「已安裝 vX」。"),
    t("市集保留每個資源的舊版：卡片下方的「其他版本」可以指定安裝舊版（降級要先確認）。Cube 的「更新」會一起把**平台**上這個插槽的綁定換到新版；工作區的安裝不會跟著升。"),
    t("插槽定義要先在這一頁安裝，平台才有那個插槽的綁定頁，六顆核心插槽必須先安裝才能把平台綁到就緒。"),
    t("Skill／Assistant 本機改過內容＝分叉：市集不再覆寫（卡片標「本機分支」、不給更新），要回官方版請到它自己的頁面按「還原官方版」，還原到分叉當時那一版。"),
    t("分類 chip 的順序固定（插槽 → 各類 Cube → Skill → Assistant），點 chip 會在網址加上 ?type=，可以直接分享或上一頁；一頁 9 張卡。點卡片上的名稱會開那一筆的詳細頁（完整說明、每個版本的大小與 checksum）。"),
    listingStates
      ? `${t("最上面那一排是「進貨狀態」：新商品")} ${stateCounts.get("new") ?? 0} ${t("筆、可更新")} ${stateCounts.get("update") ?? 0} ${t("筆、已最新")} ${stateCounts.get("same") ?? 0} ${t("筆。上線的貨拆成三階段傳（清單只有 id 與版本 → 明細 → 檔案），所以「新商品」與「可更新」這兩個檢視就是真正需要向上線要明細的那幾筆。")}`
      : "",
  ].filter((fact) => fact.length > 0);

  const uplineLabel = upline.cubeId
    ? `${upline.name ?? upline.cubeId}${upline.version ? ` v${upline.version}` : ""}`
    : null;
  const pageModel: PageModel = {
    path: marketUrl(),
    title: t("市集"),
    summary: uplineLabel
      ? `${t("上線（")}${uplineLabel}${t("）的市集：分類卡片列表，從上線下載 Cube、插槽定義、Skill 與 Assistant。自己有的貨在「我的貨架」。")}`
      : t("上線的市集：分類卡片列表，從上線下載 Cube、插槽定義、Skill 與 Assistant。自己有的貨在「我的貨架」。"),
    facts,
  };
  return layout({
    title: t("市集"),
    user,
    active: "/marketplace",
    pageModel,
    content: `
      ${pageHeader(
        t("市集"),
        uplineLabel
          ? `${t("上線的市集：我向誰進貨。這台的上線是「")}${uplineLabel}${t("」——清單與檔案都由它提供，Kernel 負責解壓、驗證與寫入；下載完會一併放上「我的貨架」。自己的貨（含官方基本貨與自己下載的 zip）在「我的貨架」，不在這裡。")}`
          : t("上線的市集：我向誰進貨。清單與檔案都由上線插槽綁的那顆 Cube 提供，Kernel 負責解壓、驗證與寫入；下載完會一併放上「我的貨架」。自己的貨（含官方基本貨與自己下載的 zip）在「我的貨架」，不在這裡。"),
      )}
      ${flashBlock({ ok: ok ?? undefined, error: error ?? undefined })}
      ${
        input.cacheNote
          ? `<div class="mb-4 alert alert-info text-sm">
               <span>${esc(input.cacheNote)}${esc(t("。"))}<a class="link" href="/marketplace?refresh=1">${esc(t("重新抓取"))}</a></span>
             </div>`
          : ""
      }
      ${
        available
          ? ""
          : `<div class="mb-4 rounded-xl border border-dashed border-base-300 bg-base-100 p-6 text-sm text-base-content/60">
               ${
                 !upline.cubeId
                   ? `${esc(t("這台沒有上線，所以沒有市集可以逛——出貨給下線是另一件事（"))}<code>marketplace</code> ${esc(t("插槽＋我的貨架）。要向上線進貨，先到"))} <a class="link" href="/bindings/upline">${esc(t("上線插槽"))}</a> ${esc(t("綁一顆市集 Cube（官方那顆叫「HTTP 上線」）；自己手上的 zip 請到「我的貨架」匯入安裝。"))}`
                   : `${esc(t("上線（"))}<span class="font-mono">${esc(uplineLabel ?? "")}</span>${esc(t("）目前拿不到清單"))}${error ? t("，原因見上方提示") : t("：先確認 \u003ca class=\"link\" href=\"/bindings/upline?tab=config\">上線的設定\u003c/a> 填好了（位址、金鑰），細節在伺服器 log")}${esc(t("。上線也可以換一顆："))}<a class="link" href="/bindings/upline">${esc(t("上線插槽"))}</a>${esc(t("。"))}`
               }
             </div>`
      }
      ${
        input.selfReferential
          ? `<div class="mb-4 alert alert-info text-sm">
               <span>${esc(t("上線跟自己市集（"))}<code>marketplace</code> ${esc(t("插槽）綁的是**同一份安裝** —— 這頁列出的其實就是你自己的貨架，不是別台機器人的貨。要真的「向上線進貨」，請到"))} <a class="link" href="/bindings/upline">${esc(t("上線插槽"))}</a> ${esc(t("換一顆指向別處的 Cube。"))}</span>
             </div>`
          : ""
      }
      <div class="mb-4 alert alert-warning">
        <span>${esc(t("⚠️ 這些資源尚未經過沙盒測試，請確認來源安全"))}</span>
      </div>
      ${entries.length > 0 ? chips : ""}
      ${list}
      ${
        filtered.length > MARKETPLACE_PER_PAGE
          ? pager({
              basePath: "/marketplace",
              params: {
                ...(showState ? { state: showState } : {}),
                ...(filterType ? { type: filterType } : {}),
              },
              page,
              pageCount,
              total: filtered.length,
              perPage: MARKETPLACE_PER_PAGE,
            })
          : ""
      }
    `,
  });
}

/**
 * 單一商品的詳細頁（`/marketplace/<id>`）。
 *
 * 為什麼要有這一頁：卡片只有一行說明、一個版本號與一顆按鈕。真正要決定「裝不裝
 * 這一版」時，人要看的是**完整說明、每一版的 checksum 與大小、跟本機的關係**。
 * 那個資訊本來就在 `detail`（三階段的第二階段）裡，只是列表頁沒有空間放。
 *
 * 這一頁**只問一筆明細**（`findMarketplaceEntry()` → 有 `describeCube()` 就一個
 * 請求），不拉整份目錄 —— 從列表點進來時，那一筆的明細甚至已經在暫存裡。
 *
 * `entry` 為 `null` 有兩種意思，都畫成「找不到」但不一樣的話：
 * 上線根本沒載入到（沒綁上線／上線連不上）、或上線沒有這一筆（下架了，或它
 * 含授權、不出貨）。
 */
export function adminMarketplaceDetailPage(input: {
  user: SessionUser;
  /** 有沒有載入到上線的市集（false ＝ 沒綁上線或現在連不上）。 */
  available: boolean;
  upline?: {
    cubeId: string | null;
    version: string | null;
    name: string | null;
  };
  /** 上線的那一筆；`null` ＝ 找不到（`missingId` 說明是哪一個）。 */
  entry: MarketplaceCubeEntry | null;
  /** 找不到時要顯示的 id。 */
  missingId?: string | null;
  /**
   * 我的**貨架**上有這一筆的哪一版（跟「裝過」不一樣）。
   *
   * 下載只把貨放上貨架，真正裝起來（`cube_installations`）是綁定那一步。兩個
   * 分開講，否則「剛按過下載」的人會以為已經生效，或反過來以為下載沒成功。
   */
  localVersion?: string | null;
  installedRefs?: string[];
  installedSlotVersions?: Record<string, string>;
  resourceStates?: OfficialResourceStates;
  cubeStates?: Record<string, InstalledCubeState>;
  cacheNote?: string | null;
  ok?: string | null;
  error?: string | null;
}): string {
  const upline = input.upline ?? { cubeId: null, version: null, name: null };
  const uplineLabel = upline.cubeId
    ? `${upline.name ?? upline.cubeId}${upline.version ? ` v${upline.version}` : ""}`
    : null;
  const { kindOf, downloadForm, installedVersionOfEntry, versionPicker, actionFor } =
    marketplaceActionKit(input);
  const entry = input.entry;
  const backLink = `<a class="link text-sm" href="/marketplace">${esc(t("← 回市集"))}</a>`;

  const facts = entry
    ? [
        `${t("這是市集裡單一商品的詳細頁：")}${entry.name}${t("（")}${entry.id}${t("，v")}${entry.version}${t("，")}${marketplaceTypeName(entry.type)}${t("）。")}`,
        entry.description ? `${t("說明：")}${entry.description.replace(/\s+/g, " ").trim().slice(0, 400)}` : t("這個商品沒有提供說明。"),
        `${t("目前裝的是：")}${installedVersionOfEntry(entry) ? `v${installedVersionOfEntry(entry)}` : t("還沒安裝")}${t("。")}`,
        `${t("市集保留了")} ${entryVersions(entry).length} ${t("個版本；每一版都有大小與 checksum，可以在下面直接指定要裝哪一版（降級要先確認）。")}`,
        t("這一頁只向上線要這一筆的明細（不在清單裡的那些欄位）；按「下載並安裝」才會去抓 zip。"),
        t("下載完會一併放上「我的貨架」，Cube 的更新會把平台的插槽綁定一起換到新版。"),
        uplineLabel ? `${t("貨的來源是上線「")}${uplineLabel}${t("」。")}` : "",
      ].filter((fact) => fact.length > 0)
    : [
        `${t("找不到這個市集商品")}${input.missingId ? `${t("（")}${input.missingId}${t("）")}` : ""}${t("。")}`,
        input.available
          ? t("上線目前有回應，但清單裡沒有這一筆：可能已經下架，或它含授權、這一台沒有取貨權。")
          : t("這台現在沒有載入到上線的市集：先確認「上線插槽」綁了哪一顆 Cube，以及它的設定（位址、金鑰）。"),
      ];

  const pageModel: PageModel = {
    path: entry ? `/marketplace/${entry.id}` : "/marketplace",
    title: entry ? entry.name : t("找不到商品"),
    summary: entry
      ? `${t("市集商品「")}${entry.name}${t("」（")}${entry.id}${t("）的詳細資料：完整說明、每個版本的大小與 checksum、安裝與更新。")}`
      : t("市集裡找不到這個商品的原因與下一步。"),
    facts,
  };

  if (!entry) {
    const message = input.available
      ? `${t("上線沒有")} ${input.missingId ?? t("這一筆")}${t("：可能已經下架，或它含授權、這一台沒有取貨權。")}`
      : t("這台沒有載入到上線的市集（沒綁上線插槽，或上線現在連不上）。");
    return layout({
      title: t("找不到商品"),
      user: input.user,
      active: "/marketplace",
      pageModel,
      content: `
        ${flashBlock({ ok: input.ok ?? undefined, error: input.error ?? undefined })}
        ${pageHeader(t("找不到商品"), message, backLink)}
        <div class="rounded-xl border border-dashed border-base-300 bg-base-100 p-8 text-sm text-base-content/60">
          <p>${esc(message)}</p>
          <p class="mt-3">
            <a class="link" href="/marketplace?refresh=1">${esc(t("重新抓取上線的清單"))}</a>
            ${input.available ? "" : `${esc(t("，或到"))} <a class="link" href="/bindings/upline">${esc(t("上線插槽"))}</a> ${esc(t("確認綁定與設定"))}`}${esc(t("。"))}
          </p>
        </div>
      `,
    });
  }

  const versions = entryVersions(entry);
  const installed = installedVersionOfEntry(entry);
  const currentVersion = versions.find((item) => item.version === entry.version);
  const bytes = entry.sizeBytes ?? currentVersion?.sizeBytes;
  const checksum = entry.checksum ?? currentVersion?.checksum;
  const entitlement = entry.entitlement;
  const kind = kindOf(entry);

  const infoRow = (label: string, value: string): string =>
    `<div class="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-t border-base-200 py-2 first:border-t-0">
      <dt class="w-24 shrink-0 text-xs text-base-content/50">${esc(label)}</dt>
      <dd class="min-w-0 flex-1 text-sm break-words">${value}</dd>
    </div>`;

  const versionRows = versions.map((item) => {
    const isCurrent = item.version === entry.version;
    const isInstalled = installed === item.version;
    return `<tr>
      <td class="font-mono text-xs">v${esc(item.version)}${isCurrent ? t("（最新）") : ""}${
        isInstalled ? t("（已安裝）") : ""
      }</td>
      <td class="text-xs">${item.sizeBytes === undefined ? "—" : esc(formatBytes(item.sizeBytes))}</td>
      <td class="font-mono text-[10px] break-all">${
        item.checksum ? `<span title="${esc(item.checksum)}">${esc(item.checksum.slice(0, 20))}…</span>` : "—"
      }</td>
      <td class="text-right">${
        isInstalled ? `<span class="text-xs text-base-content/40">${esc(t("目前安裝"))}</span>` : downloadForm(entry, { version: item.version, dense: false })
      }</td>
    </tr>`;
  });

  return layout({
    title: entry.name,
    user: input.user,
    active: "/marketplace",
    pageModel,
    content: `
      ${flashBlock({ ok: input.ok ?? undefined, error: input.error ?? undefined })}
      ${
        input.cacheNote
          ? `<div class="mb-4 alert alert-info text-sm"><span>${esc(input.cacheNote)}${esc(t("。"))}<a class="link" href="/marketplace?refresh=1">${esc(t("重新抓取"))}</a></span></div>`
          : ""
      }
      ${pageHeader(entry.name, entry.description ? t("從上線的市集下載與更新這一筆。") : t("這個商品沒有提供說明。"), `<div class="flex flex-wrap items-center gap-2">${backLink}${actionFor(entry, { dense: false })}</div>`, entry.nameEn)}
      <div class="grid gap-4 lg:grid-cols-3">
        <section class="card border border-base-300 bg-base-100 p-5 lg:col-span-2">
          <div class="flex items-start gap-4">
            <img
              src="${esc(marketplaceIconUrl(entry))}"
              alt=""
              width="96"
              height="96"
              class="h-20 w-20 shrink-0 rounded-xl border border-base-300 bg-base-200 object-cover"
            />
            <div class="min-w-0">
              <div class="flex flex-wrap items-center gap-2">
                ${badge(marketplaceTypeName(entry.type), "neutral")}
                ${badge(`v${entry.version}`, "primary")}
                ${
                  installed
                    ? badge(`${t("已安裝 v")}${installed}`, "success")
                    : badge(t("未安裝"), "warning")
                }
                ${
                  input.localVersion
                    ? badge(
                        input.localVersion === entry.version
                          ? `${t("貨架上有 v")}${input.localVersion}`
                          : `${t("貨架上有 v")}${input.localVersion}${t("（較新/舊）")}`,
                        "neutral",
                      )
                    : ""
                }
              </div>
              <h2 class="mt-2 text-lg font-semibold">${esc(entry.name)}</h2>
              <div class="font-mono text-xs text-base-content/50">${esc(entry.id)}</div>
              ${
                entry.description
                  ? `<p class="mt-3 text-sm leading-relaxed whitespace-pre-line text-base-content/75">${esc(entry.description)}</p>`
                  : `<p class="mt-3 text-sm text-base-content/50">${esc(t("這個商品沒有提供說明。"))}</p>`
              }
            </div>
          </div>
        </section>
        <section class="card border border-base-300 bg-base-100 p-5">
          <h2 class="text-sm font-semibold">${esc(t("這一筆的資料"))}</h2>
          <dl class="mt-2">
            ${infoRow(t("識別碼"), `<span class="font-mono text-xs">${esc(entry.id)}</span>`)}
            ${infoRow(t("類型"), `${esc(marketplaceTypeName(entry.type))}${esc(t("（"))}<span class="font-mono text-xs">${esc(kind)}</span>${esc(t("）"))}`)}
            ${infoRow(t("目前版本"), `<span class="font-mono text-xs">v${esc(entry.version)}</span>`)}
            ${infoRow(t("大小"), bytes === undefined ? "—" : esc(formatBytes(bytes)))}
            ${infoRow(
              t("校驗碼"),
              checksum
                ? `<span class="font-mono text-[10px] break-all">${esc(checksum)}</span>`
                : t("上線沒有提供 checksum（內容只靠 TLS 背書）"),
            )}
            ${infoRow(
              t("授權"),
              entitlement
                ? entitlement.redistributable
                  ? t("可轉發（會跟著 zip 一起到下一手）")
                  : t("僅自用：這一台下載後不能再轉給下線")
                : t("未宣告（視為可自由轉發）"),
            )}
            ${infoRow(t("來源"), uplineLabel ? esc(uplineLabel) : "—")}
          </dl>
          ${
            checksum
              ? ""
              : `<p class="mt-3 text-xs text-base-content/50">${esc(t("沒有 checksum 不影響安裝，但下載後平台只能驗 manifest 與 schema。"))}</p>`
          }
        </section>
      </div>
      <section class="mt-4">
        <div class="mb-2 flex flex-wrap items-end justify-between gap-2">
          <h2 class="text-sm font-semibold">${esc(t("版本（"))}${versions.length}${esc(t("）"))}</h2>
          <span class="text-xs text-base-content/50">${esc(t("市集保留舊版是「出事時裝回去」的路，不是平台自己的回滾功能。"))}</span>
        </div>
        ${table([t("版本"), t("大小"), t("校驗碼"), ""], versionRows, t("上線沒有列出任何版本（這一筆只能用目前版本安裝）。"))}
        ${versionPicker(entry, { dense: false })}
      </section>
    `,
  });
}

/**
 * 總覽頁的機器人區塊：摘要 + 機器人 + 擴充排 + 圖例（規劃書 §5.1／§5.3）。
 *
 * **這一頁只負責「看」，不放任何表單。** 點機器人的部位、或擴充排的卡片 → 該插槽
 * 自己的綁定與設定頁（`/bindings/<slot>`，見 `adminSlotPage`）。
 *
 * 摘要只講身上的基本插槽；公開插槽（`place: "public"`）另外算，不稀釋「x / 6」也不
 * 影響「全部就緒」—— 公開插槽壞掉不影響核心插槽，只是自己那張卡轉紅。
 */
function robotBlock(statuses: SlotStatus[]): string {
  // 「身體」＝核心插槽（`core: true`）：就緒判定看的是它，不是 `place`。
  // `place` 只管**對不對外**（`/v1/slots/*`），`part` 只管畫在哪一排（頭／身體）；
  // 跟「就緒」和「工具給誰」都無關（v8.64／v8.65）。
  const body = statuses.filter((slot) => slot.core);
  const rack = statuses.filter((slot) => slot.place === "public");
  const bindable = body.length;
  const bound = body.filter((slot) => slot.bound).length;
  const pending = body.filter((slot) => slot.bound && !slot.error && slot.configured === false).length;
  const broken = body.filter((slot) => Boolean(slot.error)).length;
  const rackBroken = rack.filter((slot) => Boolean(slot.error)).length;
  const ready = broken === 0 && pending === 0 && body.every((slot) => slot.bound);
  // 有新版可更新是**另一條軸**：它跟狀態同時成立（綠的就緒插槽也可能有新版），
  // 所以只加一段藍字，不進 `ready` 的判斷，也不改任何部位的狀態色。
  const updatable = statuses.filter((slot) => slot.update).length;

  const dot = (color: string): string =>
    `<span class="h-1.5 w-1.5 rounded-full ${color}" aria-hidden="true"></span>`;
  const summary = [
    ready
      ? `<span class="inline-flex items-center gap-1.5 text-success">${dot("bg-success")}${esc(t("核心插槽全部就緒，機器人正常執行中"))}</span>`
      : `<span class="inline-flex items-center gap-1.5 text-base-content/60">${dot("bg-base-300")}${esc(t("已綁定"))} ${esc(bound)} / ${esc(bindable)}</span>`,
    pending > 0 ? `<span class="text-warning">${esc(t("待設定"))} ${esc(pending)}</span>` : "",
    broken > 0 ? `<span class="text-error">${esc(t("異常"))} ${esc(broken)}</span>` : "",
    rackBroken > 0 ? `<span class="text-error">${esc(t("公開插槽異常"))} ${esc(rackBroken)}</span>` : "",
    updatable > 0 ? `<span class="text-info">${esc(t("可更新"))} ${esc(updatable)}</span>` : "",
    `<span class="text-base-content/50">${esc(t("點頭或身體開插槽晶片，或點下方的公開插槽"))}</span>`,
  ]
    .filter(Boolean)
    .join(`<span class="text-base-content/30"> · </span>`);

  const legend = [
    ["bg-success", t("就緒")],
    ["bg-warning", t("待設定")],
    ["bg-error", t("異常")],
    ["border border-base-300", t("未綁定")],
    ["bg-info", t("有新版可更新")],
  ]
    .map(
      ([klass, label]) =>
        `<span class="inline-flex items-center gap-1.5"><i class="h-2 w-2 rounded-full ${klass}"></i>${esc(label)}</span>`,
    )
    .join("");

  return `
    <div class="mb-2 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-xs">${summary}</div>
    <div class="mx-auto w-full max-w-2xl">${robotSVG(statuses)}</div>
    ${slotDialogs(statuses)}
    <div class="mt-3">${extensionRack(statuses)}</div>
    <div class="mt-3 flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-[11px] text-base-content/50" aria-hidden="true">${legend}</div>
    <p class="mb-6 mt-2 text-center text-[11px] text-base-content/50">
      ${esc(t("頭是 Agent（"))}<span class="font-mono">agent</span> ${esc(t("調度＋"))}<span class="font-mono">ai</span> ${esc(t("推理），\n      身體是內部插槽（"))}<span class="font-mono">policy</span>${esc(t("／"))}<span class="font-mono">schedule</span>${esc(t("／"))}
      <span class="font-mono">embedding</span>${esc(t("／"))}<span class="font-mono">systemone</span> ${esc(t("四顆核心，\n      外加選配的"))} <span class="font-mono">db</span>${esc(t("／"))}<span class="font-mono">store</span>${esc(t("／稽核／上下線／市集）；\n      下方是公開插槽（對外，打得到"))} <span class="font-mono">/v1/slots/*</span>${esc(t("），壞掉不影響平台執行。\n      借上線的只有"))} <span class="font-mono">ai</span>${esc(t("／"))}<span class="font-mono">agent</span>${esc(t("／"))}
      <span class="font-mono">systemone</span>${esc(t("；"))}
      <a class="link text-primary" href="/skills">${esc(t("技能"))}</a>${esc(t("與"))}
      <a class="link text-primary" href="/assistants">${esc(t("助手"))}</a>${esc(t("在左側選單。"))}
    </p>`;
}

/**
 * 總覽頁（系統管理員分支）：**平台預設機器人**現在長什麼樣。
 *
 * 這一頁以前叫「平台綁定」（`/bindings`），跟另一頁「平台總覽」（`/overview`）
 * 各講一半：前者有插槽狀態、後者有數字。兩個都叫總覽只會讓人不知道該去哪一頁，
 * 所以合成一頁：數字與資料庫狀態在上、
 * 機器人與插槽列表在下。頁面上仍然**沒有任何綁定表單** —— 每個插槽各有一頁
 * （`adminSlotPage`，`/bindings/<slot>`），這一頁只負責看狀態與走過去。
 */
export function adminOverviewPage(input: {
  user: SessionUser;
  /** 插槽狀態（機器人與列表用）：未提供時只顯示標題。 */
  slots?: SlotStatus[];
  /** 有新版可用的插槽（由路由從 `slots[].update` 收集，方便直接數數量）。 */
  updates?: SlotUpdate[];
  stats: OverviewStats;
  runs: RecentRun[];
  /** 系統庫的實體路徑（`data/system.db`，固定不可改綁）。 */
  systemDbPath: string;
  ok?: string | null;
  error?: string | null;
}): string {
  const { user, slots: statuses, updates = [], stats, runs } = input;
  const bodySlots = (statuses ?? []).filter((slot) => slot.core);
  const rackSlots = (statuses ?? []).filter((slot) => slot.place === "public");

  /*
   * 這一頁的資料，一份給畫面、一份給右側助手（`PageModel`）。
   *
   * 助手原本只知道「你在 /overview」，問「機器人是做什麼用的」時它看不到頁面，
   * 只能判定超範圍而婉拒。這裡把機器人＝插槽狀態圖、顏色與眼睛的意義、六顆核心、
   * 兩個頁籤的差別寫成事實，問什麼都有依據。
   */
  const facts = [
    t("這一頁叫「總覽」，是系統管理員登入後的首頁：上面是這一顆機器人的數字與資料庫狀態，下面是機器人圖與插槽列表。"),
    t("機器人只有兩個入口：頭是 Agent（agent 調度＋agent ai 推理兩顆插槽），身體是內部插槽（place: platform，不對外；policy、schedule、embedding、systemone 四顆核心，加上選配的 db、store、audit、upline、downstream、marketplace、coder、translation）。點頭或身體會開那一組的插槽晶片（一顆晶片＝一顆插槽），點晶片就進那一插槽自己的綁定與設定頁；機器人下方的公開插槽（place: public，對外；auth、locale）是同一種晶片，直接排在頁面上。"),
    t("顏色代表狀態：綠＝就緒、橘＝待設定、紅＝異常、灰＝未綁定。頭與身體的顏色取那一組**核心插槽**裡最差的一個（選配插槽沒綁是正常狀態，不影響顏色）。藍色只是入口右上角的小角標，代表「這一組有插槽的 Cube 有新版可更新」，不是第五種狀態。"),
    t("眼睛是全部核心插槽的總狀態，全綠才代表機器人正常執行中；選配插槽（平台群組裡的 db、store、audit、upline、downstream、marketplace、coder、translation）與下方的公開插槽異常都不影響眼睛。"),
    t("機器人身上沒有手腳插槽了：肢體只是裝飾。agent 與 ai 是全平台唯一給 agent 用的兩顆（調度與推理）；embedding 與 systemone 在平台群組裡，兩層都能用（systemone 是決策模型，只回機率、不生成文字）。ai、agent、systemone 三顆可以借上線的（source: upline），其餘不行。技能與助手在左側選單。"),
    t("這一頁決定每一顆插槽要用哪個 Cube；沒有工作區覆寫這一層了（單節點）。頁面上沒有任何綁定表單，只有「有新版可更新」的橫幅能一鍵全部更新（更新會沿用目前的設定與金鑰）。"),
    t("對話框裡的晶片每一顆都連到那一插槽的綁定與設定頁；晶片上的狀態句寫的是解析後實際生效的安裝，版本頁腳是那一版。"),
    t("上方兩個頁籤：機器人＝這一頁，看綁定狀態；骨架（/skeleton）＝插槽定義本身，看有哪些插槽、各自的定義版本，沒有狀態色。"),
    `${t("目前核心插槽已綁定")} ${bodySlots.filter((slot) => slot.bound).length} / ${bodySlots.length}${t("，公開插槽")} ${rackSlots.length} ${t("個。")}`,
  ];

  return overviewPage({
    user,
    scope: "platform",
    stats,
    slots: statuses ?? [],
    runs,
    systemDbPath: input.systemDbPath,
    ok: input.ok ?? null,
    error: input.error ?? null,
    body: `${bindingViewTabs("robot")}${updateBanner(updates)}${
      statuses?.length ? robotBlock(statuses) : ""
    }`,
    facts,
  });
}

/**
 * 「有新版可用」的橫幅＋一鍵更新（規劃書 §4.3）。
 *
 * 為什麼要在綁定頁最上面：插槽數量多起來之後，管理員不會逐頁點進去看版本，
 * 新版就這樣一直躺在資源庫裡。這裡把「哪些插槽有新版本、幾跳到幾」一次列完，
 * 按鈕送 `POST /bindings/update`（全部）或只帶 `slot`（單一插槽）。
 *
 * `blockedReason` 不為 null 的（目前只有 `db`）照樣列出來，但不給按鈕 ——
 * 它換的是 App 的資料庫，按了不能假裝沒發生，不如直接寫為什麼。
 */
function updateBanner(updates: SlotUpdate[]): string {
  if (updates.length === 0) return "";
  const updatable = updates.filter((item) => !item.blockedReason);
  const rows = updates
    .map((item) => {
      const jump = `<span class="font-mono text-xs">${esc(item.fromVersion)} → ${esc(item.toVersion)}</span>`;
      if (item.blockedReason) {
        return `<li class="flex flex-wrap items-center justify-between gap-2">
          <span class="font-medium">${esc(item.name)}</span>
          ${jump}
          <span class="text-xs text-warning-strong">${esc(item.blockedReason)}</span>
        </li>`;
      }
      return `<li class="flex flex-wrap items-center justify-between gap-2">
        <a class="font-medium link text-primary" href="/bindings/${esc(item.slot)}?tab=bind">${esc(item.name)}</a>
        ${jump}
        <form method="post" action="/bindings/update" class="inline">
          <input type="hidden" name="slot" value="${esc(item.slot)}" />
          <button class="btn btn-outline btn-xs" type="submit">${esc(t("更新這個插槽"))}</button>
        </form>
      </li>`;
    })
    .join("");
  // 藍＝有新版可更新（平台規劃書 §5.1）：跟狀態色分開，橘紅留給「待設定／異常」。
  return `<div class="card mb-5 border border-info bg-base-100">
    <div class="card-body gap-3">
      <div class="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 class="font-semibold">${esc(t("有"))} ${updates.length} ${esc(t("個插槽可以更新版本"))}</h2>
          <p class="mt-1 text-xs text-base-content/60">
            ${esc(t("資源庫裡有比目前綁定更新的已發佈版本。更新會沿用目前的設定與金鑰（不會清空），\n            更新前仍會跑一次契約驗證；失敗就保留原本的綁定。"))}
          </p>
        </div>
        ${
          updatable.length > 0
            ? `<form method="post" action="/bindings/update">
                 <button class="btn btn-primary btn-sm" type="submit">${esc(t("全部更新（"))}${updatable.length}${esc(t("）"))}</button>
               </form>`
            : ""
        }
      </div>
      <ul class="space-y-2 text-sm">${rows}</ul>
    </div>
  </div>`;
}

/** 插槽狀態 → 給人看的一句話。 */
function slotStateText(status: SlotStatus | null | undefined): string {
  const state = slotState(status ?? undefined);
  // 只說「已就緒」看不出綁了誰；這一頁是「這個插槽綁哪顆 Cube」的入口，
  // 名稱一定要寫出來（名稱來自綁定的那個版本，不是插槽定義）。
  const boundTo = status?.cubeName ?? null;
  if (state === "error") return status?.error ?? t("這個插槽現在有問題。");
  if (state === "warn") {
    return `${t("已綁定")}${boundTo ? ` ${boundTo}` : ""}${t("，但這個插槽的必填設定還沒填完。")}`;
  }
  if (state === "ok") {
    return `${t("已就緒")}${boundTo ? `${t("：綁定")} ${boundTo}` : ""}${t("，這個插槽現在可以正常使用。")}`;
  }
  return t("還沒綁定。從下面選一顆 Cube，平台會在儲存前先驗證契約。");
}

/**
 * 插槽頁的頁籤：**綁定哪個版本** 與 **那顆 Cube 要什麼設定** 是兩件事，分兩頁。
 *
 * 這個切法沿用上一版（`/bindings/<slot>?tab=bind|config`）：綁定是「選一顆
 * Cube」，設定是「把它的參數填完」，兩件事的失敗原因與處置完全不同，混在一頁會讓
 * 系統管理員不知道該先做哪一件。
 */
const SLOT_TABS = [
  { id: "bind", label: "綁定與版本" },
  { id: "config", label: "設定" },
] as const;

export type SlotTab = (typeof SLOT_TABS)[number]["id"];

function slotTabs(current: SlotTab, slot: string): string {
  return `<div class="mb-5 flex gap-1 border-b border-base-300" role="tablist">
    ${SLOT_TABS.map((item) => {
      const isActive = item.id === current;
      return `<a role="tab" aria-selected="${isActive}" href="/bindings/${esc(slot)}?tab=${item.id}"
        class="-mb-px border-b-2 px-3 py-2 text-sm transition-colors ${
          isActive
            ? "border-primary font-medium"
            : "border-transparent text-base-content/60 hover:border-base-300 hover:text-base-content"
        }">${esc(t(item.label))}</a>`;
    }).join("")}
  </div>`;
}

/**
 * Alpine 元件：AI 設定頁的「抓取模型」（上一版 `optionPicker` 的簡化版）。
 *
 * 為什麼是「按鈕」而不是自動抓：抓取會帶著使用者剛貼上的金鑰去打一個剛輸入的
 * 網址，這件事該由他自己按下去決定；上一版（`data/aicubes`）也是按鈕。
 *
 * 成功之後把文字框換成 `<select>`，兩者共用 `name="model"`、用 `disabled` 互斥 ——
 * 被 disable 的表單欄位不會送出，所以永遠只有一個值進 FormData。
 */
const AI_MODEL_PICKER_BOOT = `
  <script>
    document.addEventListener('alpine:init', function () {
      Alpine.data('aiModelPicker', function () {
        return {
          loading: false,
          list: false,
          status: '',
          failed: false,
          form() {
            return this.$root.closest('form');
          },
          field(name) {
            var form = this.form();
            var input = form ? form.querySelector('[name="' + name + '"]') : null;
            return input ? String(input.value || '').trim() : '';
          },
          // 端點改了就把舊清單收起來：那是別台機器的模型，選了會送錯。
          onUrlChanged() {
            if (!this.list) return;
            this.list = false;
            this.failed = false;
            this.status = '';
          },
          async load() {
            if (this.loading) return;
            var baseUrl = this.field('baseUrl');
            if (!baseUrl) {
              this.failed = true;
              this.status = __t("先填 API 端點，再抓取模型");
              return;
            }
            this.loading = true;
            this.failed = false;
            this.status = '';
            try {
              var res = await fetch('/bindings/ai/models', {
                method: 'POST',
                headers: { 'content-type': 'application/json', accept: 'application/json' },
                body: JSON.stringify({ baseUrl: baseUrl, apiKey: this.field('apiKey') })
              });
              var body = await res.json().catch(function () { return null; });
              if (!res.ok) {
                throw new Error((body && body.error && body.error.message) || ('HTTP ' + res.status));
              }
              var models = (body && body.models) || [];
              if (!models.length) throw new Error(__t("端點沒有回報任何模型"));
              this.apply(models);
              this.status = __t("端點回報 ") + models.length + __t(" 個模型；選一個，或按下面的「改為手動輸入」自己打。");
            } catch (error) {
              this.failed = true;
              this.status = (error && error.message) || __t("抓取失敗");
            } finally {
              this.loading = false;
            }
          },
          apply(models) {
            var select = this.$refs.modelSelect;
            var current = (this.$refs.modelInput.value || '').trim();
            var missing = Boolean(current) && models.indexOf(current) === -1;
            var values = missing ? [current].concat(models) : models.slice();
            select.innerHTML = '';
            for (var index = 0; index < values.length; index++) {
              var option = document.createElement('option');
              option.value = values[index];
              option.textContent = values[index] + (missing && values[index] === current ? __t("（目前值，不在清單中）") : '');
              select.appendChild(option);
            }
            select.value = missing ? current : values[0];
            this.list = true;
            this.syncFromSelect();
          },
          syncFromSelect() {
            var value = this.$refs.modelSelect.value;
            if (value) this.$refs.modelInput.value = value;
          },
          manual() {
            this.list = false;
            this.failed = false;
            this.status = '';
          },
          // 「關閉 Qwen3 思考」：把常見的那組參數寫進額外請求參數。
          // 由 JS 組 JSON 而不是把字串寫死在標籤上 —— 標籤是 HTML 屬性，
          // 裡面的雙引號得跳脫成一團 &quot;，之後沒人敢改。
          fillNoThinking() {
            var form = this.form();
            var box = form ? form.querySelector('[name="extraBody"]') : null;
            if (!box) return;
            box.value = JSON.stringify({ chat_template_kwargs: { enable_thinking: false } }, null, 2);
            box.focus();
          }
        };
      });
    });
  </script>`;

/**
 * 其餘插槽的設定：直接給 Cube 的 config JSON。
 *
 * 平台不知道那些參數叫什麼、該給什麼範圍（那是 Cube 的 `config.schema.json` 說的），
 * 與其畫一張猜出來的表單，不如把真正的契約攤開，並在存檔前用 `verifyBoundScope`
 * 驗一次。
 */
function jsonConfigCard(input: { slot: string; config: Record<string, unknown> }): string {
  return `<form method="post" action="/bindings/${esc(input.slot)}/settings" class="card max-w-2xl border border-base-300 bg-base-100">
    <div class="card-body gap-3">
      <div>
        <h2 class="font-semibold">${esc(t("Cube 設定"))}</h2>
        <p class="text-xs text-base-content/60">${esc(t("這個插槽的設定由綁定的 Cube 決定；存檔前會再做一次契約驗證。"))}</p>
      </div>
      <label class="form-control">
        <span class="label-text">${esc(t("設定 JSON"))}</span>
        <textarea class="textarea textarea-bordered w-full font-mono text-xs" name="config" rows="10" spellcheck="false">${esc(JSON.stringify(input.config, null, 2))}</textarea>
      </label>
      <div class="flex items-center gap-2">
        <button class="btn btn-primary btn-sm" type="submit">${esc(t("儲存設定"))}</button>
      </div>
    </div>
  </form>`;
}

/**
 * 由 cube 的 `config.schema.json` 畫出來的設定卡。
 *
 * `configFormFields()` 只畫欄位（它的註解寫得很清楚：「整份表單的內容，不含
 * `<form>`」）。外框、送出鈕與錯誤訊息留在這裡 —— 少了這一層，欄位會裸著畫在
 * 頁面上，**沒有表單也沒有儲存鈕**：填完就沒有下一步了。
 *
 * 錯誤訊息放在表單最上面而不是塞在欄位旁邊：`parseConfigValues()` 回的是
 * 已經格式化好的句子（「主機必填」），不是「哪個欄位壞了」的結構化資料。
 * 硬要對回欄位只能比對標籤字串，改個標點就會靜默對不上 —— 整張表列出所有問題
 * 至少不會漏。
 */
/**
 * db 插槽設定表單上方的說明。
 *
 * 這一頁其他插槽都只是「存參數」，`db` 的參數會真的被拿去連一個資料庫 —— 但連的是
 * **擁有者 App 的庫**，不是平台自己的：平台 21 張表固定在 `data/system.db`（不可改綁，
 * 規劃書 §3）。不寫清楚，管理員會以為改這裡等於換掉平台資料庫，然後不敢動、或以為
 * App 的資料被搬走了。
 */
/**
 * 設定頁「這組設定的能力結果」（v2.01.18）：可以拿去存的那一份，以及卡片上要畫的
 * 那一份。
 *
 * 兩者不一定一樣。設定的端點／模型／額外請求參數改過之後，舊結果還留在畫面上
 * （並標「設定變了」），但**不能**拿去存 —— 那顆 Cube 執行時也會用 `forConfig`
 * 把它丟掉。分開兩個欄位，畫面才不會一邊說「測好了」一邊其實沒有用。
 */
export interface PageCapability {
  /** 跟表單現在的設定對得上、可以直接存進去的那一份（沒有就是 `null`）。 */
  usable: Record<string, unknown> | null;
  /** 卡片上要顯示的那一份（可能已經對不上，卡片會說「設定變了」）。 */
  display: Record<string, unknown> | null;
  /** `display` 是哪來的：上次存檔的 `_capabilities`，或「模型測試」的紀錄。 */
  displaySource: "saved" | "tested" | null;
  /** `display` 是什麼時候量到的（毫秒；0＝不知道）。 */
  displayAt: number;
  /** `display` 來自模型測試時，那一次的分數與判定。 */
  displayRun: { score: number | null; total: number | null; verdict: ModelTestVerdict; points: number | null } | null;
}

/**
 * 綁定頁上「這一顆模型是做什麼的」的標題。
 *
 * `ai` 插槽那一顆是**通用模型**（v2.11.8）：助手、技能都用它，不是代理專屬；代理
 * 是 `agent` 插槽，用 agent 題另外量（`agent` 那一列的標題才是「Agent 模型」）。
 * 不直接用 `MODEL_TEST_KIND_LABELS`（chat＝「對話模型」）：那是模型測試頁的分類說法。
 */
const SLOT_MODEL_LABELS: Record<ModelTestKind, string> = {
  chat: "通用模型",
  agent: "Agent 模型",
  embedding: "嵌入模型",
  decision: "決策模型",
  translation: "翻譯模型",
  code: "程式碼模型",
};

/**
 * 這一頁的模型標題：照測試種類取名（`code`＝「程式碼模型」）。
 *
 * v2.11.12 時程式碼插槽借用 chat 的成績，只能靠 slot 特判才不會寫成「通用模型」；
 * v2.11.13 起有 `code` 這一種自己的考卷，`SLOT_MODEL_LABELS.code` 就是答案。
 * 特判留著當保險（舊的呼叫端仍可能把 coder 配成 chat）。
 */
function slotModelLabel(slot: string, kind: ModelTestKind): string {
  if (slot === "coder") return t("程式碼模型");
  return t(SLOT_MODEL_LABELS[kind] ?? kind);
}

/**
 * 這個 kind 在模型測試頁上「一顆鈕跑完整套」的那一顆（用來指路）。
 *
 * 名字直接從 `PAGE_TEST_SUITES` 拿，不另外抄一份：抄了以後改 label 只會改到一邊
 * （聊天那一種是 `advanced`，其餘的 suite id 與 kind 同名）。聊天模型從 v2.01.29 起
 * 拆成兩顆：`basic` 只量推理能力、`advanced` 才是題庫（分數從那裡來）。
 */
function modelSuiteLabelOf(kind: ModelTestKind): string {
  const id = kind === "chat" ? "advanced" : kind;
  return PAGE_TEST_SUITES.find((suite) => suite.id === id)?.label ?? t("進階測試");
}

/** 一列「測過的模型」上的小字：端點、速度、分數、什麼時候測的。 */
function choiceMetaText(choice: BindingModelChoice, kind: ModelTestKind): string {
  const speed = modelSpeedText(kind, {
    tokensPerSecond: choice.tokensPerSecond,
    medianMs: choice.medianMs,
  });
  const score =
    choice.points !== null
      ? `${choice.points} ${t("分")}`
      : choice.score !== null && choice.total !== null
        ? `${choice.score}/${choice.total}`
        : "";
  const at = choice.testedAt
    ? new Date(choice.testedAt).toLocaleString("zh-TW", { hour12: false })
    : "";
  return [choice.baseUrl || t("（沒有端點）"), speed, score, at].filter(Boolean).join(" · ");
}

/**
 * 「從測過的模型挑一顆」餵給右側助手的事實（v2.11.6；v2.11.8 起一列一級）。
 *
 * 2026-12-10 實測（代理插槽）：畫面上明明列著 100 分、107.5 tok/s 的候選，問
 * 「Agent 模型我應該選誰」助手卻只能回「我沒有模型清單或效能資料」—— 因為這一頁的
 * `facts` 只寫了「兩個分頁怎麼用、存檔立即生效」，一句都沒提那張清單。
 *
 * 規則同 `page-facts.ts`：畫面餵哪一批 `modelChoices`，facts 就餵同一批。另外要把
 * 「怎麼比」的規則一起寫進來（不同題組、不同思考等級的分數不能互相比），否則助手
 * 會拿 99 分跟 100 分直接比高低。
 */
function slotModelFacts(
  slot: string,
  kind: ModelTestKind,
  choices: BindingModelChoice[],
  values: Record<string, unknown>,
  /** 這顆 Cube 真的吃 `defaultReasoning`（或那一頁真的量得到思考等級）。 */
  levels: boolean,
): string[] {
  const label = slotModelLabel(slot, kind);
  // 思考等級只有「量得到、而且這顆 Cube 也吃」的頁面才有：嵌入、決策、翻譯不量思考；
  // 官方 coder Cube 量得到（code 題）卻沒有 `defaultReasoning` 這一格 —— 三種情況
  // facts 都不能提思考，否則助手會拿一個畫面上根本不存在的「思考：低」回答使用者
  // （v2.11.9）。畫面那張卡在不吃思考等級的頁面會把同一顆模型收成一列
  // （見 `dedupeModels()`）；facts 要跟畫面同一批，否則助手會說「共 17 列」而畫面上
  // 只有 5 列。
  const rows = levels ? choices : dedupeModels(choices);
  const facts: string[] = [];
  if (rows.length === 0) {
    facts.push(
      `${t("「")}${label}${t("：從測過的模型挑一顆」現在是空的：模型測試裡還沒有這種測試的結論。先到「模型測試」測一顆（按「")}${modelSuiteLabelOf(kind)}${t("」），測完回來這裡就會出現。")}`,
    );
  } else {
    facts.push(
      levels
        ? `${t("「")}${label}${t("：從測過的模型挑一顆」列出模型測試裡已經有結論的模型（共")} ${rows.length} ${t("列，冠軍與測得不錯的排上面，分數高的模型在前）。同一顆模型測過幾種思考等級（關／低／中／高）就列幾列，分數與速度是那一級自己的。點一列＝把那一組端點、模型、思考等級與額外請求參數填進表單；那次量到的思考對照表會一起沿用，不必在這裡再測一次。")}`
        : `${t("「")}${label}${t("：從測過的模型挑一顆」列出模型測試裡已經有結論的模型（共")} ${rows.length} ${t("列，冠軍與測得不錯的排上面，分數高的模型在前）。這一頁的 Cube 沒有思考等級那一格（模型測試就算量了也用不到），所以一顆模型就是一列、取分數最好的那一級。點一列＝把那一組端點與模型填進表單，不必在這裡再測一次。")}`,
    );
    // 16 列之後收進「其他測過的模型」：facts 最多 2000 字，列不到的就講「還有幾列」。
    const shown = rows.slice(0, 16);
    const items = shown.map((choice) => {
      const bits = [choice.model];
      if (levels) {
        bits.push(`${t("思考：")}${MODEL_REASONING_LABELS[choice.reasoning] ?? choice.reasoning}`);
      }
      if (choice.champion) bits.push(t("冠軍"));
      bits.push(
        choice.points !== null
          ? `${choice.points} ${t("分")}`
          : choice.score !== null && choice.total !== null
            ? `${choice.score}/${choice.total}`
            : // 只跑過單題、或別的種類的測試：分數是空的，講「沒有結論」比「沒分數」有用
              // （清單底部常混進嵌入／決策模型的單題紀錄）。
              t("沒有結論"),
      );
      const speed = modelSpeedText(kind, {
        tokensPerSecond: choice.tokensPerSecond,
        medianMs: choice.medianMs,
      });
      if (speed) bits.push(speed);
      bits.push(choice.baseUrl || t("沒有端點"));
      if (choice.testedAt) bits.push(`${t("測於")} ${shortStamp(choice.testedAt)}`);
      if (choice.stale) bits.push(t("不同題組，不能跟目前題組比高低"));
      // 「思考對照表」只有聊天／代理那兩種測試量得到；嵌入與決策本來就沒有這一項。
      if (levels && !choice.capability) bits.push(t("還沒量到思考對照表，挑了可存但推理強度不會有作用"));
      return bits.join(t("｜"));
    });
    if (rows.length > shown.length) {
      items.push(`${t("另外")} ${rows.length - shown.length} ${t("列收在下面「其他測過的模型」")}`);
    }
    // 格式寫在單獨一條而不是塞進清單標籤：`listFacts()` 會在每一段重貼一次標籤，
    // 標籤一長，「（續）」那幾段就有一半的字花在重複說明上（8 顆模型要吃掉 2000 字
    // 預算的一多半）。清單標籤只留名字。
    facts.push(
      levels
        ? t("上面那幾條的格式：模型｜思考等級｜分數｜速度｜端點｜量測時間；順序就是畫面上的順序。")
        : t("上面那幾條的格式：模型｜分數｜速度｜端點｜量測時間；順序就是畫面上的順序。"),
    );
    facts.push(...listFacts(`${t("可挑的「")}${label}${t("」")}`, items));
    facts.push(
      levels
        ? `${t("這張清單怎麼比：分數是 0–100、由「")}${modelSuiteLabelOf(kind)}${t("」算的；只有同一個端點、同一種測試、同一套題組、同一個思考等級的分數能互相比。不同思考等級是不同的考卷（關掉思考的 100 分不會贏過高的 99 分），冠軍也只在同一級之間發。頁面上沒有價格資料，價格要問端點那一邊。")}`
        : `${t("這張清單怎麼比：分數是 0–100、由「")}${modelSuiteLabelOf(kind)}${t("」算的；只有同一個端點、同一種測試、同一套題組的分數能互相比。頁面上沒有價格資料，價格要問端點那一邊。")}`,
    );
  }
  const baseUrl = String(values.baseUrl ?? "");
  const model = String(values.model ?? "");
  if (baseUrl || model) {
    facts.push(`${t("表單目前填的端點與模型：")}${baseUrl || t("（沒有端點）")}${t("｜")}${model || t("（沒有模型名稱）")}${t("。")}`);
  }
  return facts;
}

/**
 * 同一顆模型只留一列（端點＋模型名相同）。
 *
 * 只在「這顆 Cube 不吃思考等級」時用（例：程式碼插槽）：清單已經照冠軍／分數排好，
 * 留第一列就是最好的那一級。嵌入、決策本來就一顆一列，這裡對它們是 no-op。
 */
function dedupeModels(choices: BindingModelChoice[]): BindingModelChoice[] {
  const seen = new Set<string>();
  const kept: BindingModelChoice[] = [];
  for (const choice of choices) {
    const key = `${normalizeBaseUrl(choice.baseUrl)}\u0000${normalizeModelName(choice.model)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push(choice);
  }
  return kept;
}

/**
 * 備援鏈上的一項：模型＋**它自己的**思考等級（v2.11.18）。
 *
 * 以前鏈上只有模型名稱，思考等級是主模型那一格的全域設定 —— 於是
 * 「主模型關思考、備援先換別顆、再換同一顆想一下」這種排法根本寫不出來，
 * 同一顆模型的「關」與「中」也只會有一列出現在候選清單上。
 *
 * `reasoning` 是 `null`＝沿用主模型那一級：舊設定 `["deepseek-v3"]` 讀出來就是
 * 這個形狀，畫面與行為都跟以前一樣。
 */
interface FallbackEntry {
  model: string;
  reasoning: BindingModelChoice["reasoning"] | null;
}

/** 四級才算「這一項指定了等級」；其餘一律當成沿用主模型（與 cube 同一條規則）。 */
function fallbackLevelOf(raw: unknown): BindingModelChoice["reasoning"] | null {
  return raw === "none" || raw === "low" || raw === "medium" || raw === "high" ? raw : null;
}

/** 鏈上的一項（字串或 `{model, reasoning}`）→ 統一形狀；看不懂回 `null`。 */
function fallbackEntryOf(item: unknown): FallbackEntry | null {
  if (typeof item === "string") {
    const model = item.trim();
    return model ? { model, reasoning: null } : null;
  }
  if (!item || typeof item !== "object" || Array.isArray(item)) return null;
  const row = item as { model?: unknown; id?: unknown; name?: unknown; reasoning?: unknown };
  const model = String(row.model ?? row.id ?? row.name ?? "").trim();
  if (!model) return null;
  return { model, reasoning: fallbackLevelOf(row.reasoning) };
}

/**
 * 表單上的備援模型清單。
 *
 * 三種寫法都收（與 cube 的 `normalizeModelChain` 同一組形狀）：字串陣列、JSON 字串、
 * 以及舊版留下的 `{"model": "…"}` 物件；v2.11.18 起物件可以帶 `reasoning`。
 * 壞掉回空陣列 —— 這一支只負責畫，驗證仍然在存檔那一關（cube 的 `saveSetting()`
 * 會把壞掉的東西講出來）。
 */
function fallbackModelsOf(raw: unknown): FallbackEntry[] {
  let items: unknown[] | null = null;
  if (Array.isArray(raw)) {
    items = raw;
  } else if (typeof raw === "string" && raw.trim()) {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) items = parsed;
    } catch {
      items = null;
    }
  }
  if (!items) return [];
  const out: FallbackEntry[] = [];
  for (const item of items) {
    const entry = fallbackEntryOf(item);
    if (!entry) continue;
    // 同一顆、同一級重複＝失敗之後再撞一次，去掉；**同一顆、不同級才是兩次不同的
    // 嘗試**（關思考失敗、想一下再試），留著。
    if (out.some((kept) => kept.model === entry.model && kept.reasoning === entry.reasoning)) {
      continue;
    }
    out.push(entry);
  }
  return out;
}

/**
 * 鏈上這一項是不是「這一顆模型、這一級思考」。
 *
 * 沒指定等級的舊項（`["gpt-oss-120b-GGUF"]`）＝沿用主模型那一級，所以它與
 * 「主模型那一級」的那一列是同一件事；主模型沒有思考等級時（嵌入、決策那些
 * 插槽）就當它與任何一級都算同一件事 —— 那時鏈上本來就只記名字。
 */
function fallbackEntryMatches(
  entry: FallbackEntry,
  model: string,
  reasoning: BindingModelChoice["reasoning"],
  primaryReasoning: string,
): boolean {
  if (entry.model !== model) return false;
  if (entry.reasoning !== null) return entry.reasoning === reasoning;
  const primary = fallbackLevelOf(primaryReasoning);
  return primary === null ? true : primary === reasoning;
}

/**
 * 可以排進「備援鏈」的候選模型（一列＝一顆模型的一級思考）。
 *
 * 三個條件都是**正確性**，不是版面：
 *
 * 1. **同一個端點**：備援鏈是「同一個端點上換模型」，換端點就是另一組設定。
 * 2. **不是「主模型＋主模型那一級」**：排進去等於失敗之後再撞同一次（cube 存檔時
 *    也會去重）。同一顆模型的**別級**不算重複 —— 那正是 v2.11.18 要支援的排法。
 * 3. **一列＝一顆模型的一級**：四級是四份不同的考卷，混成一列只會讓其中一級看不到。
 *
 * 排序照 `modelChoices`（冠軍在前、分數高的在前）。**不截斷**（v2.11.17）：這一塊
 * 就是「這台端點上測過的所有模型」—— 以前只取前 8 個，加上鏈長上限 4，使用者看到
 * 的是「只有四個可以選」，而不是「這台機器上還有哪些模型」。
 */
interface FallbackCandidate {
  model: string;
  reasoning: BindingModelChoice["reasoning"];
  points: number | null;
  /** 這一列的成績是哪一種測試量到的（不是插槽自己的種類時，畫面要標出來）。 */
  evidenceKind: BindingModelChoice["evidenceKind"];
}

/** 端點＋模型的字串（只給目錄去重用）。 */
function candidateKey(baseUrl: string, model: string): string {
  return `${normalizeBaseUrl(baseUrl)}\u0000${normalizeModelName(model)}`;
}

/**
 * 候選模型的**全量目錄**（所有端點），給瀏覽器端按「表單現在的端點」重篩。
 *
 * 為什麼要全量：設定頁一打開時表單上的端點常常還是**預設值**（`https://api.openai.com/v1`），
 * 而測過的模型全在內網那台 —— 只依存檔的端點算一次，使用者在這一頁**點完模型之後**，
 * 備援清單仍然會是空的（伺服器已經把 HTML 畫好了）。所以伺服器把整份目錄塞進
 * `data-fbc-catalog`，瀏覽器端在端點改變時自己重篩（見 `FALLBACK_CHAIN_BOOT`）。
 *
 * 一列＝一顆模型的一級思考（v2.11.18）：同一顆測過「關／中」，目錄裡就有兩列，
 * 瀏覽器端才有東西可以畫出兩個按鈕。**不截斷**（v2.11.17）。
 */
function fallbackCatalogOf(choices: BindingModelChoice[]): (FallbackCandidate & { baseUrl: string })[] {
  const seen = new Set<string>();
  const out: (FallbackCandidate & { baseUrl: string })[] = [];
  for (const choice of choices) {
    const model = normalizeModelName(choice.model);
    if (!model) continue;
    const key = `${candidateKey(choice.baseUrl, model)}\u0000${choice.reasoning}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      baseUrl: choice.baseUrl,
      model: choice.model,
      reasoning: choice.reasoning,
      points: choice.points,
      evidenceKind: choice.evidenceKind,
    });
  }
  return out;
}

/** 某一個端點的候選（伺服器端先畫好，沒有 JavaScript 時就是這一份）。 */
function fallbackCandidatesOf(
  choices: BindingModelChoice[],
  current: { baseUrl: string; model: string; reasoning?: string },
): FallbackCandidate[] {
  const baseUrl = normalizeBaseUrl(current.baseUrl);
  const primary = normalizeModelName(current.model);
  const primaryLevel = fallbackLevelOf(current.reasoning);
  const seen = new Set<string>();
  const out: FallbackCandidate[] = [];
  for (const choice of choices) {
    if (!baseUrl || normalizeBaseUrl(choice.baseUrl) !== baseUrl) continue;
    const model = normalizeModelName(choice.model);
    if (!model) continue;
    const level = fallbackLevelOf(choice.reasoning);
    // 主模型那一列：這一頁沒有思考等級（`primaryLevel === null`）時全部去掉
    // （同一顆再試一次沒有意義）；有等級時只去掉「跟主模型同一級」那一列。
    if (model === primary) {
      if (primaryLevel === null || level === primaryLevel) continue;
    }
    const key = `${model}\u0000${level}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      model: choice.model,
      reasoning: choice.reasoning,
      points: choice.points,
      evidenceKind: choice.evidenceKind,
    });
  }
  return out;
}

/**
 * 「備援模型：從測過的模型點選」（v2.11.16）。
 *
 * ## 為什麼不再是 JSON 文字框
 *
 * 模型名稱是**機器認得、人不認得**的字串（`Qwen3-Coder-Next-GGUF`、
 * `gpt-oss-120b-GGUF`）：大小寫、連字號、有沒有 `-GGUF` 後綴，手打都會錯，而
 * 錯的名字要等到「主模型也失敗、真的換過去」那一刻才會現形 —— 使用者看到的
 * 是一句紅字，不是「第 2 個名字打錯了」。測過的模型本來就在資料庫裡，點就不會錯。
 *
 * ## 手動編輯留著（`<details>` 裡）
 *
 * 清單只列**同一個端點**測過的模型；想排一個沒測過的名字（新上架的、私有部署的）
 * 時要留出口。它同時是沒有 JavaScript 時的介面 —— 那個 `<textarea>` 用 `form`
 * 屬性掛回表單（卡片畫在 `<form>` 外面），送出的一直是它。
 *
 * ## 名字仍然要驗
 *
 * 點選只是少打字，不是少驗：這條鏈的形狀（陣列、去重）還是 cube 的
 * `saveSetting()` 說了算。**條數上限只看 schema**（v2.11.17）：`maxItems` 沒宣告就是
 * 不限 —— 以前畫面自己補一個 4、cube 也寫死一個 4，於是「只有四個可以選」。
 */
function fallbackChainCard(input: {
  field: ConfigField;
  /** 表單現在的鏈（主模型不算在裡面）。 */
  value: FallbackEntry[];
  /** 主模型現在是第幾級思考（`""`＝這顆 Cube 沒有那一格）：同一顆的別級可以排進鏈。 */
  primaryReasoning: string;
  /** 這一個端點的候選（伺服器先畫好；沒有 JavaScript 時就是這一份）。 */
  candidates: FallbackCandidate[];
  /**
   * 全量目錄（所有端點）：設定頁一打開時，表單上的端點常常還是預設值，而測過的
   * 模型都在內網那台。只依存檔端點算一次，使用者**點完模型之後**備援清單會是空的
   * —— 所以整份目錄交給瀏覽器端按表單現在的端點重篩。
   */
  catalog: (FallbackCandidate & { baseUrl: string })[];
  /** 存檔的那一組設定裡的端點（瀏覽器端找不到 hidden input 時的退路）。 */
  baseUrl: string;
  /** 卡片要掛回哪一個表單（卡片畫在 `<form>` 前面，靠 `form` 屬性送出去）。 */
  formId: string;
  /** 這個插槽比的是哪一種測試：候選的成績來自別種時，按鈕上要標出來。 */
  slotKind: ModelTestKind | null;
}): string {
  // v2.11.17：沒有宣告 `maxItems` 就是不限（`null`），不再補一個 4。
  const max = input.field.maxItems;
  const maxLabel = max === null ? t("數量不限") : `${t("最多")} ${max} ${t("個")}`;
  const chainItems =
    input.value.length === 0
      ? `<li class="text-[11px] text-base-content/60" data-fbc-empty>${esc(t("還沒有排任何備援：主模型失敗就直接把錯誤回給使用者。"))}</li>`
      : input.value
          .map((entry, index) => {
            // 這一項自己指定了等級就標出來（v2.11.18）；沒指定＝沿用主模型那一級，
            // 舊設定本來就是這樣，多畫一個「跟主模型同級」只是雜訊。
            const level =
              entry.reasoning === null
                ? ""
                : `<span class="badge badge-sm badge-outline">${esc(t("思考"))} ${esc(
                    MODEL_REASONING_LABELS[entry.reasoning] ?? entry.reasoning,
                  )}</span>`;
            return `<li class="flex items-center gap-2 rounded-lg border border-base-300 px-2 py-1 text-xs">
                <span class="badge badge-sm badge-ghost">${index + 1}</span>
                <span class="min-w-0 flex-1 break-all font-mono">${esc(entry.model)}</span>${level}
              </li>`;
          })
          .join("");
  const candidateButtons = fallbackCandidateButtons(
    input.candidates,
    input.value,
    input.slotKind,
    input.primaryReasoning,
  );
  // 候選按鈕上「這是哪一種測試的成績」的短標籤（伺服器與瀏覽器端共用同一份）。
  const kindLabels = Object.fromEntries(
    Object.entries(MODEL_TEST_KIND_LABELS).map(([key, label]) => [key, label.replace(/模型$/, "")]),
  );
  return `<div class="card mb-3 max-w-2xl border border-base-300 bg-base-100" data-fallback-chain data-fbc-max="${max === null ? "" : String(max)}"
    data-fbc-base-url="${esc(input.baseUrl)}" data-fbc-slot-kind="${esc(input.slotKind ?? "")}"
    data-fbc-primary-reasoning="${esc(input.primaryReasoning)}">
    <div class="card-body gap-2">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <h3 class="font-semibold">${esc(input.field.label)}</h3>
        <span class="badge badge-sm badge-ghost">${maxLabel}</span>
      </div>
      <p class="text-xs leading-5 text-base-content/60">${esc(t("主模型失敗時依序換用。點下面的模型排進順序，排在前面的先試 ——\n      建議「快 → 中等 → 高思考」。清單列"))}<b>${esc(t("同一個端點"))}</b>${esc(t("測過的所有模型（含別種測試的成績，按鈕上會標）；\n      同一顆模型的"))}<b>${esc(t("不同思考等級"))}</b>${esc(t("也可以各排一次（例：先換別顆，再換同一顆想一下）。\n      金鑰或權限被拒（401／403）不會換，因為換了也一樣。"))}</p>
      <div>
        <div class="text-xs font-semibold">${esc(t("這一輪的順序"))}</div>
        <ol class="mt-1 grid gap-1.5" data-fbc-chain>${chainItems}</ol>
      </div>
      <p class="hidden rounded-lg border border-primary/40 bg-primary/10 px-3 py-2 text-[11px] leading-5" data-fbc-note role="status"></p>
      <div>
        <div class="text-xs font-semibold">${esc(t("測過的模型（同一個端點）"))}</div>
        <div class="mt-1 flex flex-wrap gap-1.5" data-fbc-candidates>${candidateButtons}</div>
      </div>
      <details class="mt-1">
        <summary class="cursor-pointer text-xs text-base-content/60">${esc(t("直接編輯 JSON（清單裡沒有你要的模型時）"))}</summary>
        <textarea class="textarea textarea-bordered mt-2 h-auto py-2 font-mono text-xs leading-relaxed" rows="3"
          name="${esc(input.field.key)}" form="${esc(input.formId)}" spellcheck="false" data-fbc-text
          aria-describedby="fbc-hint">${esc(
            JSON.stringify(input.value.map((entry) => fallbackEntryToJson(entry))),
          )}</textarea>
        <p class="mt-1 text-[11px] leading-5 text-base-content/50" id="fbc-hint">${esc(t("要一個陣列，例如"))}
        <span class="font-mono">["qwen3-coder-fast","deepseek-v3"]</span>${esc(t("；每一項也可以寫成"))}
        <span class="font-mono">{"model":"…","reasoning":"medium"}</span> ${esc(t("指定自己的思考等級。空陣列＝不用備援。"))}</p>
      </details>
      <script type="application/json" data-fbc-kind-labels>${scriptJson(kindLabels)}</script>
      <script type="application/json" data-fbc-catalog>${scriptJson(input.catalog)}</script>
    </div>
  </div>`;
}

/**
 * 鏈上的一項要寫回 JSON 的形狀：沒指定等級寫純字串（舊設定看起來沒被改過）。
 */
function fallbackEntryToJson(entry: FallbackEntry): string | { model: string; reasoning: string } {
  return entry.reasoning === null
    ? entry.model
    : { model: entry.model, reasoning: entry.reasoning };
}

/** 一顆候選模型的按鈕（伺服器端與瀏覽器端用同一套字）。 */
function fallbackCandidateButtons(
  candidates: FallbackCandidate[],
  picked: FallbackEntry[],
  slotKind: ModelTestKind | null,
  primaryReasoning: string,
): string {
  if (candidates.length === 0) {
    return `<span class="text-[11px] leading-5 text-base-content/60" data-fbc-empty-hint>${esc(t("這個端點還沒有其他測過的模型：先在"))}<b>${esc(t("上面"))}</b>${esc(t("挑一顆測過的模型（端點會跟著換），或是到「模型測試」測一顆；也可以直接編輯下面的 JSON。"))}</span>`;
  }
  return candidates
    .map((item) => {
      const on = picked.some((entry) =>
        fallbackEntryMatches(entry, item.model, item.reasoning, primaryReasoning),
      );
      const level = MODEL_REASONING_LABELS[item.reasoning] ?? item.reasoning;
      const points = item.points === null ? "—" : `${item.points} ${t("分")}`;
      // 成績不是來自這個插槽的測試種類時要講：一顆只測過對話的模型排進程式插槽的鏈
      // 仍然有效（同一台端點），但「96 分」不是程式題的 96 分。
      const kindText =
        slotKind && item.evidenceKind !== slotKind
          ? ` · ${MODEL_TEST_KIND_LABELS[item.evidenceKind].replace(/模型$/, "")}`
          : "";
      return `<button type="button" class="btn btn-xs h-auto py-1 ${on ? "btn-primary" : "btn-ghost border border-base-300"}"
        data-fbc-add="${esc(item.model)}" data-fbc-level="${esc(item.reasoning)}" aria-pressed="${on ? "true" : "false"}">
        <span class="font-mono break-all">${esc(item.model)}</span>
        <span class="opacity-60">${esc(t("思考"))} ${esc(level)} · ${esc(points)}${esc(kindText)}</span>
      </button>`;
    })
    .join("");
}

/**
 * 「備援模型」點選的行為（v2.11.16）。
 *
 * 資料的唯一來源是那個 `<textarea>`：每次點選都改寫它的 JSON 再重畫上面的順序，
 * 所以「畫面上看到的順序」與「送出去的內容」不可能不同步 —— 沒有另一份狀態要維護。
 *
 * **候選清單跟著表單的端點走**：整份目錄（所有端點）內嵌在 `data-fbc-catalog`，
 * 每次端點變了就按新的端點重篩。上面那張「從測過的模型挑一顆」的卡片點下去只改
 * hidden input 的值（不會觸發 `input` 事件），所以它另外派送
 * `aicubes:model-picked` 通知這裡重畫 —— 不然使用者點完模型，備援清單還是空的。
 *
 * JSON 壞掉時**不動它**：使用者可能正在打字，改寫等於把他打到一半的內容吃掉。
 * 這時只說「先修好」並停用點選。
 */
export const FALLBACK_CHAIN_BOOT = `<script>
(function () {
  var box = document.querySelector('[data-fallback-chain]');
  if (!box) return;
  var text = box.querySelector('[data-fbc-text]');
  var chain = box.querySelector('[data-fbc-chain]');
  var list = box.querySelector('[data-fbc-candidates]');
  var note = box.querySelector('[data-fbc-note]');
  if (!text || !chain) return;
  // 沒有 data-fbc-max（schema 沒宣告 maxItems）＝不限（v2.11.17）。
  var maxRaw = box.getAttribute('data-fbc-max');
  var max = maxRaw === null || maxRaw === '' ? Infinity : Number(maxRaw);
  if (!(max > 0)) max = Infinity;
  var slotKind = box.getAttribute('data-fbc-slot-kind') || '';
  var form = text.form || document.querySelector('[data-slot-settings-form]');
  var baseUrlEl = form ? form.querySelector('[name="baseUrl"]') : null;
  var modelEl = form ? form.querySelector('[name="model"]') : null;
  var levelEl = form ? form.querySelector('[name="defaultReasoning"]') : null;
  var catalogEl = box.querySelector('[data-fbc-catalog]');
  var catalog = null;
  if (catalogEl) {
    try { catalog = JSON.parse(catalogEl.textContent || 'null'); } catch (e) { catalog = null; }
  }
  if (!Array.isArray(catalog)) catalog = null;
  var kindLabelsEl = box.querySelector('[data-fbc-kind-labels]');
  var kindLabels = {};
  if (kindLabelsEl) {
    try { kindLabels = JSON.parse(kindLabelsEl.textContent || '{}') || {}; } catch (e) { kindLabels = {}; }
  }
  var LEVEL_LABELS = { none: __t("關"), low: __t("低"), medium: __t("中"), high: __t("高") };

  /** 端點比較用：去空白、去結尾斜線、忽略大小寫（與伺服器的 normalizeBaseUrl 對齊）。 */
  function norm(value) {
    return String(value || '').trim().replace(/\\/+$/, '').replace(/\\/chat\\/completions$/i, '').replace(/\\/+$/, '').toLowerCase();
  }

  function currentBaseUrl() {
    var value = baseUrlEl ? baseUrlEl.value : '';
    return norm(value) || norm(box.getAttribute('data-fbc-base-url') || '');
  }

  function currentModel() {
    return (modelEl ? modelEl.value : '').trim();
  }

  /** 主模型的思考等級；空字串＝這顆 Cube 沒有那一格（鏈上就不能指定等級）。 */
  function currentLevel() {
    var value = levelEl ? levelEl.value : (box.getAttribute('data-fbc-primary-reasoning') || '');
    value = String(value || '').trim();
    return LEVEL_LABELS[value] ? value : '';
  }

  /** 鏈上每一項的身分：模型＋等級（同一顆的不同級是兩項）。 */
  function keyOf(model, level) {
    return String(model || '') + '\\u0000' + String(level || '');
  }

  /**
   * 鏈上這一項是不是「這一顆、這一級」。沒指定等級的舊項＝主模型那一級；
   * 這顆 Cube 沒有思考等級時，它就與任何一級都算同一件事（鏈上本來只記名字）。
   */
  function entryMatches(entry, model, level) {
    if (entry.model !== model) return false;
    if (entry.level) return entry.level === level;
    var primary = currentLevel();
    return !primary ? true : primary === level;
  }

  /** 鏈上第幾項是「這一顆、這一級」（先找完全相符的，再找沿用主模型那一級的）。 */
  function indexOfEntry(items, model, level) {
    var target = keyOf(model, level);
    for (var i = 0; i < items.length; i++) if (keyOf(items[i].model, items[i].level) === target) return i;
    for (var j = 0; j < items.length; j++) if (entryMatches(items[j], model, level)) return j;
    return -1;
  }

  /**
   * 讀 textarea 的 JSON：字串或 {"model", "reasoning"} 物件都收，回傳 [{model, level}]。
   * 壞掉回 null（呼叫端據此停用點選，但**不動**使用者正在打的內容）。
   */
  function read() {
    var raw = (text.value || '').trim();
    if (!raw) return [];
    var parsed;
    try { parsed = JSON.parse(raw); } catch (e) { return null; }
    if (!Array.isArray(parsed)) return null;
    var out = [];
    var seen = {};
    for (var i = 0; i < parsed.length; i++) {
      var item = parsed[i];
      var name = typeof item === 'string'
        ? item.trim()
        : (item && typeof item === 'object' ? String(item.model || item.id || '').trim() : '');
      if (!name) continue;
      var level = item && typeof item === 'object' && LEVEL_LABELS[item.reasoning] ? item.reasoning : '';
      var key = keyOf(name, level);
      if (seen[key]) continue;
      seen[key] = true;
      out.push({ model: name, level: level });
    }
    return out;
  }

  /** 寫回 textarea：沒指定等級的寫純字串（舊設定看起來沒被改過）。 */
  function write(entries) {
    text.value = JSON.stringify(entries.map(function (entry) {
      return entry.level ? { model: entry.model, reasoning: entry.level } : entry.model;
    }));
  }

  function say(message) {
    if (!note) return;
    if (!message) { note.classList.add('hidden'); note.textContent = ''; return; }
    note.classList.remove('hidden');
    note.textContent = message;
  }

  function iconButton(label, title, onClick) {
    var button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn btn-ghost btn-xs px-1';
    button.textContent = label;
    button.title = title;
    button.setAttribute('aria-label', title);
    button.addEventListener('click', onClick);
    return button;
  }

  /** 這一列是不是「主模型＋主模型那一級」（排進去等於失敗後再撞一次）。 */
  function isPrimaryPair(model, level) {
    if (model !== currentModel()) return false;
    var primaryLevel = currentLevel();
    // 沒有思考等級的插槽：同一顆再試一次沒有意義，全部不列。
    if (!primaryLevel) return true;
    return (level || primaryLevel) === primaryLevel;
  }

  /**
   * 按表單現在的端點重畫候選。沒有目錄（舊頁面、或目錄壞掉）時保留伺服器畫的
   * 那幾個按鈕：那時它們就是唯一的介面。
   */
  function renderCandidates() {
    if (!list || !catalog) return;
    var baseUrl = currentBaseUrl();
    var rows = [];
    var seen = {};
    for (var i = 0; i < catalog.length; i++) {
      var row = catalog[i];
      if (!row || !row.model) continue;
      if (norm(row.baseUrl) !== baseUrl) continue;
      var level = LEVEL_LABELS[row.reasoning] ? row.reasoning : '';
      // 一列＝一顆模型的一級：同一顆的別級要留下來（v2.11.18）。
      if (isPrimaryPair(row.model, level)) continue;
      var key = keyOf(row.model, level);
      if (seen[key]) continue;
      seen[key] = true;
      rows.push(row);
    }
    list.textContent = '';
    if (rows.length === 0) {
      var hint = document.createElement('span');
      hint.className = 'text-[11px] leading-5 text-base-content/60';
      // 目錄裡有別台端點的模型時，最可能的原因就是「表單上的端點還是預設值」——
      // 那時該做的是先挑一顆模型（端點會跟著換），不是去模型測試再測一次。
      var elsewhere = catalog.some(function (row) { return row && row.model && !isPrimaryPair(row.model, row.reasoning); });
      hint.textContent = elsewhere
        ? __t("這個端點還沒有其他測過的模型：先在上面挑一顆測過的模型（端點會跟著換），候選就會出現；或者直接編輯下面的 JSON。")
        : __t("這個端點還沒有其他測過的模型：先到「模型測試」測一顆，或在下面直接編輯 JSON。");
      list.appendChild(hint);
      return;
    }
    rows.forEach(function (row) {
      var button = document.createElement('button');
      button.type = 'button';
      button.className = 'btn btn-xs h-auto py-1 btn-ghost border border-base-300';
      button.setAttribute('data-fbc-add', row.model);
      button.setAttribute('data-fbc-level', LEVEL_LABELS[row.reasoning] ? row.reasoning : '');
      button.setAttribute('aria-pressed', 'false');
      var name = document.createElement('span');
      name.className = 'font-mono break-all';
      name.textContent = row.model;
      var meta = document.createElement('span');
      meta.className = 'opacity-60';
      var kindText = slotKind && row.evidenceKind && row.evidenceKind !== slotKind && kindLabels[row.evidenceKind]
        ? ' · ' + kindLabels[row.evidenceKind]
        : '';
      meta.textContent = __t("思考 ") + (LEVEL_LABELS[row.reasoning] || row.reasoning || '—') + ' · ' + (row.points === null ? '—' : row.points + __t(" 分")) + kindText;
      button.appendChild(name);
      button.appendChild(meta);
      list.appendChild(button);
    });
  }

  function render() {
    var items = read();
    var buttons = list ? Array.prototype.slice.call(list.querySelectorAll('[data-fbc-add]')) : [];
    if (items === null) {
      chain.textContent = '';
      var broken = document.createElement('li');
      broken.className = 'text-[11px] text-warning';
      broken.textContent = __t("下面「直接編輯 JSON」不是合法的模型名稱陣列：先修好（或清空）才能用點選排順序。");
      chain.appendChild(broken);
      say(__t("JSON 現在壞掉，點選已停用。"));
      buttons.forEach(function (button) { button.disabled = true; });
      return;
    }
    chain.textContent = '';
    if (items.length === 0) {
      var empty = document.createElement('li');
      empty.className = 'text-[11px] text-base-content/60';
      empty.textContent = __t("還沒有排任何備援：主模型失敗就直接把錯誤回給使用者。");
      chain.appendChild(empty);
    }
    items.forEach(function (entry, index) {
      var row = document.createElement('li');
      row.className = 'flex items-center gap-1.5 rounded-lg border border-base-300 px-2 py-1 text-xs';
      var indexEl = document.createElement('span');
      indexEl.className = 'badge badge-sm badge-ghost';
      indexEl.textContent = String(index + 1);
      var nameEl = document.createElement('span');
      nameEl.className = 'min-w-0 flex-1 break-all font-mono';
      nameEl.textContent = entry.model;
      row.appendChild(indexEl);
      row.appendChild(nameEl);
      if (entry.level) {
        var levelEl = document.createElement('span');
        levelEl.className = 'badge badge-sm badge-outline';
        levelEl.textContent = __t("思考 ") + (LEVEL_LABELS[entry.level] || entry.level);
        row.appendChild(levelEl);
      }
      if (index > 0) {
        row.appendChild(iconButton('↑', __t("往前一名（先試這個）"), function () {
          var next = items.slice();
          next.splice(index - 1, 0, next.splice(index, 1)[0]);
          write(next);
          render();
        }));
      }
      if (index < items.length - 1) {
        row.appendChild(iconButton('↓', __t("往後一名"), function () {
          var next = items.slice();
          next.splice(index + 1, 0, next.splice(index, 1)[0]);
          write(next);
          render();
        }));
      }
      row.appendChild(iconButton('✕', __t("從備援移除"), function () {
        var target = keyOf(entry.model, entry.level);
        write(items.filter(function (item) { return keyOf(item.model, item.level) !== target; }));
        render();
      }));
      chain.appendChild(row);
    });
    buttons.forEach(function (button) {
      var buttonModel = button.getAttribute('data-fbc-add') || '';
      var buttonLevel = button.getAttribute('data-fbc-level') || '';
      var picked = items.some(function (entry) { return entryMatches(entry, buttonModel, buttonLevel); });
      button.setAttribute('aria-pressed', picked ? 'true' : 'false');
      button.classList.toggle('btn-primary', picked);
      button.classList.toggle('btn-ghost', !picked);
      button.disabled = !picked && items.length >= max;
      button.title = picked
        ? __t("再點一下＝從備援移除")
        : items.length >= max
          ? __t("最多 ") + max + __t(" 個：先移除一個再排")
          : __t("排進備援鏈（排在最後）");
    });
    if (isFinite(max) && items.length >= max) say(__t("已經排到上限 ") + max + __t(" 個：再排一個之前先移除一個。"));
    else say('');
  }

  // 點選用事件委派：候選按鈕會隨端點重畫，逐一綁事件會漏掉新畫出來的。
  if (list) {
    list.addEventListener('click', function (event) {
      var button = event.target && event.target.closest ? event.target.closest('[data-fbc-add]') : null;
      if (!button || button.disabled) return;
      var items = read();
      if (items === null) return;
      var model = button.getAttribute('data-fbc-add') || '';
      var level = button.getAttribute('data-fbc-level') || '';
      if (!model) return;
      var at = indexOfEntry(items, model, level);
      if (at >= 0) items.splice(at, 1);
      else if (items.length < max) items.push({ model: model, level: level });
      write(items);
      render();
    });
  }

  // 使用者自己改 JSON 時也要跟上（否則點選按鈕會蓋掉剛打的內容）。
  text.addEventListener('input', render);
  // 端點／主模型／主模型思考等級換了：備援的候選跟著換（同一個端點才排得進鏈；
  // 主模型的等級決定「同一顆的哪一級算重複」）。
  [baseUrlEl, modelEl, levelEl].forEach(function (input) {
    if (!input) return;
    ['input', 'change'].forEach(function (type) {
      input.addEventListener(type, function () { renderCandidates(); render(); });
    });
  });
  // 上面那張「從測過的模型挑一顆」點下去只改 hidden input 的值，不會觸發 input。
  document.addEventListener('aicubes:model-picked', function () { renderCandidates(); render(); });

  renderCandidates();
  render();
})();
</script>`;

/**
 * 「測過的模型」清單（v2.01.18；v2.11.8 起一列一級思考；v2.11.9 起不再只給 AI）。
 *
 * 為什麼要有這一塊：舊流程是「在設定頁填端點與模型 → 按測試 → 等它跑完 → 才能存」。
 * 可是使用者早就在「模型測試」頁把候選模型測過一輪（那裡不必先綁定），同一組題目
 * 在綁定時再跑一次只是等兩次。這裡把 `model_tests` 的結論直接變成可挑的清單：
 * 冠軍與判定「適合」的放上面，其餘收進下面的「其他測過的模型」；點一列就把端點、
 * 模型名、**那一級思考**與額外請求參數填進表單，並把那次量到的能力結果一起帶進
 * 隱藏欄位 —— 存檔不必再測。
 *
 * 同一顆模型測過幾級就列幾列：關掉的 100 分與高的 99 分是兩份不同的考卷，合成
 * 一列只會讓其中一級的結果看不到（v2.11.8）。
 *
 * **思考等級只有 chat／agent 那兩種測試有**：嵌入與決策不量思考（`showReasoning`
 * 為 false 時那一顆徽章與「沒量到對照表」的提醒都不畫 —— 對它們來說那不是缺漏，
 * 是本來就不存在的東西）。
 *
 * 沒量到思考對照表的那幾列照實寫在那一列上；挑了仍然可以存，只是推理強度不會有
 * 作用 —— 設定頁不再提供「在這裡測」的按鈕，要補量請到模型測試。
 */
function modelChoicesCard(input: {
  kind: ModelTestKind;
  /** 卡片標題（`slotModelLabel()` 算好的：程式碼插槽不是「通用模型」）。 */
  label: string;
  choices: BindingModelChoice[];
  /** 這顆 Cube 吃不吃思考等級：不吃的話挑哪一級都一樣，同一顆模型只留一列。 */
  showReasoning: boolean;
  /** 這個插槽的模型／維度已經被 `x-immutable` 鎖住（嵌入換模型要先解鎖）。 */
  lockedImmutable?: boolean;
  /** 表單現在是哪一組（同一組留一圈，才看得出剛才按了哪一列）。 */
  current: { baseUrl: string; model: string; reasoning: string };
}): string {
  const isRecommended = (choice: BindingModelChoice): boolean =>
    choice.champion || choice.verdict === "good";
  // 這顆 Cube 不吃思考等級（例：程式碼插槽沒有 `defaultReasoning`）：同一顆模型測過
  // 幾級，挑哪一級送出去的設定都一樣。留分數最好的那一列（清單已經排好：冠軍在前），
  // 列兩列只會讓人以為「挑高」跟「挑關」有差。
  const choices = input.showReasoning ? input.choices : dedupeModels(input.choices);
  const recommended = choices.filter(isRecommended);
  const others = choices.filter((choice) => !isRecommended(choice));
  const row = (choice: BindingModelChoice): string => {
    const same =
      normalizeModelName(choice.model) === normalizeModelName(input.current.model) &&
      normalizeBaseUrl(choice.baseUrl) === normalizeBaseUrl(input.current.baseUrl) &&
      (!input.showReasoning || choice.reasoning === input.current.reasoning);
    // 畫面上只顯示分數：判定（適合／普通／不適用）留在資料庫，給 `fit_agent` 用。
    const pointsText = choice.points === null ? "—" : `${choice.points} ${t("分")}`;
    const mark = choice.champion
      ? `<span class="badge badge-sm badge-champion gap-0.5">${modelIcon("trophy", "h-3 w-3")}${esc(pointsText)}</span>`
      : `<span class="badge badge-sm badge-ghost">${esc(pointsText)}</span>`;
    const level = MODEL_REASONING_LABELS[choice.reasoning] ?? choice.reasoning;
    const meta = choiceMetaText(choice, input.kind);
    // 這顆模型沒有任何一級量到思考對照表：挑了還是可以存（v2.11.8 起不再擋），
    // 但推理強度不會有作用。補量的最短捷徑是模型測試頁的「基本測試」（9 個小請求）。
    // 嵌入／決策沒有「思考對照表」這回事，那一列不該冒出這句。
    const missing =
      input.showReasoning && !choice.capability
        ? `<div class="text-[11px] text-warning">${esc(t("還沒量到思考對照表：挑了可以存，但推理強度不會有作用（到模型測試按「基本測試」補量）"))}</div>`
        : "";
    // 不同題組（題目改過、或題數不同）：分數留著參考，但別拿它跟目前題組的模型比高低。
    const stale = choice.stale
      ? `<div class="text-[11px] text-warning">${esc(t("不同題組：跟目前題組不是同一套題（題目改過或題數不同），重測後才能一起比"))}</div>`
      : "";
    return `<div class="mt-pick flex items-start gap-2 rounded-xl border border-base-300 px-3 py-2${same ? " mt-picked" : ""}"
      role="button" tabindex="0"
      data-mc-pick
      data-pick-base-url="${esc(choice.baseUrl)}"
      data-pick-model="${esc(choice.model)}"
      data-pick-reasoning="${esc(choice.reasoning)}"
      data-pick-extra="${esc(choice.extraBody ? JSON.stringify(choice.extraBody, null, 2) : "")}"
      data-pick-profile="${esc(choice.capability ? JSON.stringify(choice.capability) : "")}"
      aria-label="${esc(
        input.showReasoning
          ? `${t("把")} ${choice.model}${t("（")}${choice.baseUrl || t("沒有端點")}${t("）的端點、模型、思考等級與額外請求參數填進下面的表單")}`
          : `${t("把")} ${choice.model}${t("（")}${choice.baseUrl || t("沒有端點")}${t("）的端點與模型填進下面的表單")}`,
      )}">
      <span class="mt-0.5 shrink-0">${mark}</span>
      <div class="min-w-0 flex-1">
        <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span class="font-medium break-all">${esc(choice.model)}</span>
          ${
            input.showReasoning
              ? `<span class="badge badge-sm badge-outline whitespace-nowrap">${esc(t("思考："))}${esc(level)}</span>`
              : ""
          }
        </div>
        <div class="text-[11px] break-all text-base-content/50">${esc(meta)}</div>
        ${missing}
        ${stale}
      </div>
      <span class="mt-0.5 shrink-0 text-base-content/40" title="${esc(t("點下去＝填進下面的表單"))}">${modelIcon("pick", "h-4 w-4")}</span>
    </div>`;
  };
  return `<div class="card mb-3 max-w-2xl border border-base-300 bg-base-100" data-model-choices data-mc-kind="${esc(input.kind)}">
    <div class="card-body gap-2">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <h3 class="font-semibold">${esc(input.label)}${esc(t("：從測過的模型挑一顆"))}</h3>
        <a class="btn btn-ghost btn-xs" href="/model-tests">${esc(t("模型測試 →"))}</a>
      </div>
      <p class="text-xs leading-5 text-base-content/60">${
        input.showReasoning
          ? `${esc(t("這些是「模型測試」裡已經有結論的模型。同一顆模型測過幾種思考等級（關／低／中／高）就列幾列，\n      分數與速度是那一級自己的結果。\n      點一列＝把那一組端點、模型、思考等級與額外請求參數填進下面的表單，那次量到的思考對照表直接沿用，"))}<b>${esc(t("不必在這裡再測一次"))}</b>${esc(t("。"))}`
          : `${esc(t("這些是「模型測試」裡已經有結論的模型，分數與速度是那次測試的結果。\n      點一列＝把那一組端點與模型填進下面的表單，"))}<b>${esc(t("不必在這裡再測一次"))}</b>${esc(t("。"))}`
      }</p>
      ${
        input.lockedImmutable
          ? `<div class="rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-[11px] leading-5">
        ${esc(t("這個插槽的模型與維度換了，用舊值產生的資料就對不上，所以存過一次就鎖住。\n        要換模型請先按上面的「已鎖定的設定」→「解除鎖定」，存檔後自己重建那些資料。"))}
      </div>`
          : ""
      }
      <p class="hidden rounded-lg border border-primary/40 bg-primary/10 px-3 py-2 text-xs leading-5" data-mc-pick-note role="status"></p>
      ${
        recommended.length === 0
          ? `<p class="text-xs text-base-content/60">${esc(t("這個插槽的測試還沒有測得不錯的模型：先到模型測試測一顆，回來就能直接挑。"))}</p>`
          : `<div class="grid gap-2">${recommended.map(row).join("")}</div>`
      }
      ${
        others.length === 0
          ? ""
          : `<details class="mt-1">
        <summary class="cursor-pointer text-xs text-base-content/60">${esc(t("其他測過的模型（"))}${others.length} ${esc(t("列）"))}</summary>
        <div class="mt-2 grid gap-2">${others.map(row).join("")}</div>
      </details>`
      }
      <p class="text-xs leading-5 text-base-content/50">${
        input.showReasoning
          ? `${esc(t("沒有你要的模型或思考等級？先到「"))}<a class="link text-primary" href="/model-tests">${esc(t("模型測試"))}</a>${esc(t("」測一輪\n      （"))}${
        input.kind === "chat"
          ? t("聊天模型先按「基本測試」量思考對照表，再按「進階測試」跑題；換思考等級就重跑「進階測試」")
          : `${t("跑「")}${esc(modelSuiteLabelOf(input.kind))}${t("」會一起量思考對照表")}`
      }${esc(t("），測完回來這裡就會出現。同一個端點、同一種測試、同一個思考等級才算同一份結論。"))}`
          : `${esc(t("沒有你要的模型？先到「"))}<a class="link text-primary" href="/model-tests">${esc(t("模型測試"))}</a>${esc(t("」按「"))}${esc(
              modelSuiteLabelOf(input.kind),
            )}${esc(t("」測一輪，測完回來這裡就會出現。同一個端點、同一種測試才算同一份結論。"))}`
      }</p>
    </div>
  </div>`;
}

/**
 * 點一列「測過的模型」＝把那組設定填進表單（v2.01.18；v2.11.8 加思考等級）。
 *
 * 只填、不自動存檔：填完要按「儲存設定」才會寫進資料庫。放**表單後面**執行（不是
 * 卡片裡面）：它要找表單裡的欄位，而卡片畫在表單前面。
 *
 * 三件容易漏的事：
 * - 端點與模型（只有 AI 插槽還有思考等級）在模型插槽的頁面上是**隱藏欄位**（表單
 *   只留金鑰與進階參數）：填的是 hidden input，畫面上另外有「目前選擇」摘要要一起更新。
 *   嵌入／決策那兩頁沒有 `defaultReasoning`，所以填寫與提示都要先看 `reasoningEl` 在不在。
 * - `extraBody` 要派送 `input` 事件，否則旁邊那個「JSON 合法嗎」的狀態行還是舊的。
 * - 能力 profile 最後才寫（`extraBody` 的 input 事件可能觸發其他處理）。
 */
export const MODEL_CHOICE_BOOT = `<script>
(function () {
  var choices = document.querySelector('[data-model-choices]');
  if (!choices) return;
  var form = document.querySelector('[data-slot-settings-form]');
  if (!form) return;
  var rows = Array.prototype.slice.call(choices.querySelectorAll('[data-mc-pick]'));
  var note = choices.querySelector('[data-mc-pick-note]');
  var baseUrlEl = form.querySelector('[name="baseUrl"]');
  var modelEl = form.querySelector('[name="model"]');
  var reasoningEl = form.querySelector('[name="defaultReasoning"]');
  var extraEl = form.querySelector('[name="extraBody"]');
  var profileEl = form.querySelector('input[name="_capabilities"]');
  var summaryBaseUrl = form.querySelector('[data-pick-summary-baseurl]');
  var summaryModel = form.querySelector('[data-pick-summary-model]');
  var summaryReasoning = form.querySelector('[data-pick-summary-reasoning]');
  var LEVEL_LABELS = { none: __t("關"), low: __t("低"), medium: __t("中"), high: __t("高") };
  function fill(row) {
    var baseUrl = row.getAttribute('data-pick-base-url') || '';
    var model = row.getAttribute('data-pick-model') || '';
    var reasoning = row.getAttribute('data-pick-reasoning') || '';
    var extra = row.getAttribute('data-pick-extra') || '';
    var profile = row.getAttribute('data-pick-profile') || '';
    if (baseUrlEl && baseUrl) baseUrlEl.value = baseUrl;
    if (modelEl && model) modelEl.value = model;
    if (reasoningEl && reasoning) reasoningEl.value = reasoning;
    if (extraEl) {
      extraEl.value = extra;
      extraEl.dispatchEvent(new Event('input', { bubbles: true }));
    }
    if (profileEl) profileEl.value = profile;
    if (summaryBaseUrl) summaryBaseUrl.textContent = baseUrl || __t("（沒有端點）");
    if (summaryModel) summaryModel.textContent = model || __t("（還沒有模型）");
    if (summaryReasoning) summaryReasoning.textContent = LEVEL_LABELS[reasoning] || reasoning || '—';
    rows.forEach(function (item) { item.classList.toggle('mt-picked', item === row); });
    if (note) {
      note.classList.remove('hidden');
      // 「思考」只有 chat／agent 那兩種測試有；嵌入與決策那兩頁沒有 reasoningEl，
      // 也不能對它們講「思考對照表」—— 那句話在那些頁面是憑空冒出來的警告。
      var text = __t("已填入：") + model + __t("（") + (baseUrl || __t("沒有端點")) + __t("）");
      if (reasoningEl) text += __t(" · 思考 ") + (LEVEL_LABELS[reasoning] || reasoning || '—');
      if (profile) {
        text += reasoningEl
          ? __t("—— 按下面的「儲存設定」就會沿用模型測試量到的思考對照表，不必再測一次。")
          : __t("—— 按下面的「儲存設定」就會沿用模型測試量到的能力結果，不必再測一次。");
      } else if (reasoningEl) {
        text += __t("—— 這顆模型還沒量到思考對照表：還是可以存，但推理強度不會有作用（到模型測試按「基本測試」補量）。");
      }
      note.textContent = text;
    }
    // 端點與主模型換了：下面「備援模型」那張卡的候選要跟著換 —— 這裡改的是 hidden
    // input 的值，不會觸發 input 事件，所以用一個自訂事件通知它（v2.11.16）。
    try { document.dispatchEvent(new CustomEvent('aicubes:model-picked')); } catch (error) {}
    form.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }
  rows.forEach(function (row) {
    row.addEventListener('click', function () { fill(row); });
    row.addEventListener('keydown', function (event) {
      if (event.key === 'Enter' || event.key === ' ' || event.key === 'Spacebar') {
        event.preventDefault();
        fill(row);
      }
    });
  });
})();
</script>`;

function dbSlotNote(slot: string): string {
  if (slot !== "db") return "";
  return `<div class="alert alert-info items-start text-sm">
    <div>
      <div class="font-semibold">${esc(t("這個插槽是 App 的資料庫，不是平台自己的"))}</div>
      <p class="mt-1 text-xs">${esc(t("平台自己的資料固定存在"))} <span class="font-mono">data/system.db</span>${esc(t("，路徑不可改綁，這裡怎麼填都不影響它。\n      存檔只是把這組連線參數交給那顆 db-cube，讓需要資料庫的 App（例如資料庫版稽核）用這個庫 —— 平台不代建、不託管，也不會把任何資料搬進去。"))}</p>
    </div>
  </div>`;
}

/**
 * 插槽設定表單的 id。
 *
 * 「備援模型」那張卡畫在 `<form>` **外面**（它要跟上面的「測過的模型」排在一起），
 * 卡片裡的手動編輯框用 `form` 屬性掛回這張表單 —— 表單元素不一定要是表單的子節點，
 * HTML 的 `form` 屬性就是為這種版面存在的。
 */
const SLOT_SETTINGS_FORM_ID = "slot-settings";

function schemaConfigCard(input: {
  slot: string;
  doc: ConfigSchemaDoc;
  values: Record<string, unknown>;
  presentSecrets: string[];
  configErrors: string[];
  probe?: SlotProbeView | null;
  /**
   * cube 有沒有實作 `probe()`（沒有的話不畫「測試連線」鈕）。
   *
   * 模型插槽（通用／程式碼／嵌入／決策／翻譯）一律不畫測試鈕（v2.11.9；程式碼與
   * 翻譯自 v2.11.12）：那幾頁只負責「從測過的模型挑一列」，測試在「模型測試」頁做。
   */
  canTest?: boolean;
  /**
   * 這個插槽挑模型時要比的測試種類（`ai`→chat、`embedding`→embedding…）。
   *
   * 有值才畫「從測過的模型挑一顆」那一塊；`null`／沒給＝這個插槽沒有模型欄。
   */
  modelKind?: ModelTestKind | null;
  /** 測過的模型（冠軍與「適合」的放上面）。沒有就畫一張「先去測一顆」的空卡。 */
  modelChoices?: BindingModelChoice[];
  /**
   * 備援模型的候選（v2.11.17）：同一台端點上**任何一種測試**測過的模型。
   *
   * 與 {@link modelChoices} 的差別只在這裡：上面那張卡回答「這顆適合這個插槽嗎」
   * （只算這個插槽的測試種類），備援鏈只是「同一台端點換模型」，所以別種測試的
   * 成績也該列 —— 不然 8 顆測過的模型裡只有 5 顆跑過程式題時，畫面會只剩 4 個
   * 可以選（扣掉主模型），看起來像壞掉。
   */
  fallbackChoices?: BindingModelChoice[];
  /**
   * 這組設定現在的能力結果（可以拿去存的那一份）。
   *
   * 沒給就退回 `values._capabilities`（舊行為）：那時「對不對得上」由這裡自己比。
   */
  capability?: PageCapability;
  locks?: Map<string, { value: unknown; lockedAt: number }>;
}): string {
  const errors = input.configErrors;
  const errorsBlock =
    errors.length === 0
      ? ""
      : `<div class="alert alert-error items-start text-sm" role="alert">
          <div>
            <p class="font-semibold">${esc(t("有"))} ${errors.length} ${esc(t("項要修正，這次沒有存進去："))}</p>
            <ul class="mt-1 list-inside list-disc text-xs">
              ${errors.map((item) => `<li>${esc(item)}</li>`).join("")}
            </ul>
          </div>
        </div>`;

  // 模型插槽（通用 `ai`／程式碼 `coder`／嵌入 `embedding`／決策 `systemone`／翻譯
  // `translation`）從 v2.11.8–v2.11.12 起
  // 都是「從測過的模型挑一列」：端點與模型不再手動填（它們在模型測試裡已經填過、
  // 也量過了），表單只留金鑰與其他參數。那幾格改用 hidden input 送出去，畫面上用
  // 「目前選擇」摘要給人看 —— 點上面任何一列就會更新。
  const hasModelFields =
    Boolean(input.modelKind) &&
    input.doc.fields.some((field) => field.key === "baseUrl") &&
    input.doc.fields.some((field) => field.key === "model");
  // 這一頁有沒有「思考等級」：要同時「量得到分級」（chat／agent／code 三種測試都有
  // 思考等級）而且「這顆 Cube 真的吃那一格」（schema 有 `defaultReasoning`）。
  // 官方 coder Cube 沒有這一格 —— 只看 kind 的話，摘要會冒出一個存不進去的思考等級。
  const reasoningKind =
    (input.modelKind === "chat" || input.modelKind === "agent" || input.modelKind === "code") &&
    input.doc.fields.some((field) => field.key === "defaultReasoning");
  const pickMode = hasModelFields;
  const pickedKeys = new Set(["baseUrl", "model", "defaultReasoning"]);
  const pickFieldInputs = pickMode
    ? input.doc.fields
        .filter((field) => pickedKeys.has(field.key))
        .map(
          (field) =>
            `<input type="hidden" name="${esc(field.key)}" value="${esc(String(input.values[field.key] ?? ""))}" />`,
        )
        .join("")
    : "";
  /**
   * 備援模型那一格（v2.11.16；v2.11.17 起候選不限條數與測試種類）。
   *
   * 判定照 schema，不照插槽名：哪一顆 Cube 有 `fallbackModels` 這個 widget 欄位，
   * 哪一頁就有這條鏈。嵌入／決策模型沒有這一格，就不會冒出一個用不到的卡片。
   */
  const fallbackField =
    pickMode
      ? (input.doc.fields.find(
          (field) => field.key === "fallbackModels" && field.kind === "widget",
        ) ?? null)
      : null;
  // 候選用 `fallbackChoices`（同一台端點上測過的任何種類）；沒有它就退回這一種測試
  // 的 `modelChoices`（舊行為，例如某些直接呼叫 view 的地方）。
  const fallbackChoices = input.fallbackChoices ?? input.modelChoices ?? [];
  const fallbackCard = fallbackField
    ? fallbackChainCard({
        field: fallbackField,
        value: fallbackModelsOf(input.values.fallbackModels),
        // 主模型現在第幾級：同一顆模型的「同一級」算重複、「別級」算真的再試一次。
        primaryReasoning: String(input.values.defaultReasoning ?? ""),
        candidates: fallbackCandidatesOf(fallbackChoices, {
          baseUrl: String(input.values.baseUrl ?? ""),
          model: String(input.values.model ?? ""),
          reasoning: String(input.values.defaultReasoning ?? ""),
        }),
        catalog: fallbackCatalogOf(fallbackChoices),
        baseUrl: String(input.values.baseUrl ?? ""),
        // 卡片畫在 `<form>` 前面，靠 `form` 屬性把文字框掛回去（見 `FALLBACK_CHAIN_BOOT`）。
        formId: SLOT_SETTINGS_FORM_ID,
        slotKind: input.modelKind ?? null,
      })
    : "";
  const visibleDoc = pickMode
    ? {
        ...input.doc,
        fields: input.doc.fields.filter(
          (field) =>
            !pickedKeys.has(field.key) &&
            !(fallbackField !== null && field.key === fallbackField.key),
        ),
      }
    : input.doc;

  // 「測試連線」是同一個 <form> 的第二顆送出鈕（`formaction`），沒有 JavaScript
  // 也能用；它送出的欄位跟存檔完全一樣 —— 測到的就是等一下會存的那一組值。
  //
  // 模型插槽從 v2.11.8–v2.11.9 起**沒有任何測試鈕**（決策模型那顆「測試決策模型」
  // 對話框也一起拿掉了）：候選模型在「模型測試」頁測過一輪，設定頁只負責挑，
  // 不該再放一次「在這裡測」。端點 `/bindings/:slot/{test,decision-test}` 保留給
  // 既有腳本，只是畫面沒有入口。
  const testButton = pickMode
    ? `<span class="text-xs text-base-content/50">${esc(t("這一頁只負責挑，沒有測試鈕：候選模型在「"))}<a class="link text-primary" href="/model-tests">${esc(t("模型測試"))}</a>${esc(t("」頁測過一輪，挑一列＝把端點與模型填進來。"))}</span>`
    : input.canTest
      ? `<button class="btn btn-ghost btn-sm" type="submit" formaction="/bindings/${esc(input.slot)}/test">${esc(t("測試連線"))}</button>
        <span class="text-xs text-base-content/50">${esc(t("測試用表單上的值真的連一次，不會儲存。"))}</span>`
      : `<span class="text-xs text-base-content/50">${esc(t("這顆 Cube 沒有提供連線測試；存檔後會自動做一次契約驗證。"))}</span>`;

  // 能力結果：能拿去存的那一份（`usable`）跟著表單送回伺服器；對不上的舊結果
  // 不再畫成一張卡（那張卡需要「重新偵測」的按鈕，而 v2.11.8 起這一頁不測試）。
  const capability = input.capability ?? capabilityFromValues(input.values);
  const usableProfile = capability?.usable ?? null;
  const profileJson = usableProfile ? JSON.stringify(usableProfile) : "";

  // 「從測過的模型挑一顆」：有模型欄、而且這顆 Cube 真的吃 baseUrl／model 才畫。
  // 代理插槽（ReAct）沒有可設定的欄位，畫一塊填不進去的清單只會誤導。
  const currentBaseUrl = String(input.values.baseUrl ?? "");
  const currentModel = String(input.values.model ?? "");
  const currentReasoning = String(input.values.defaultReasoning ?? "");
  const currentLevel =
    MODEL_REASONING_LABELS[currentReasoning as keyof typeof MODEL_REASONING_LABELS] ??
    (currentReasoning || "—");
  const choicesCard = hasModelFields
    ? modelChoicesCard({
        kind: input.modelKind as ModelTestKind,
        label: slotModelLabel(input.slot, input.modelKind as ModelTestKind),
        choices: input.modelChoices ?? [],
        showReasoning: reasoningKind,
        // 嵌入的模型與維度是 `x-immutable`：換了舊向量就對不上。清單要說清楚要換得先解鎖。
        lockedImmutable: (input.locks?.size ?? 0) > 0,
        current: {
          baseUrl: currentBaseUrl,
          model: currentModel,
          reasoning: currentReasoning,
        },
      })
    : "";
  // 「目前選擇」摘要：端點與模型一定有；思考等級只有 chat／agent 那種測試才有。
  const pickSummaryRows = [
    {
      label: t("端點"),
      value: currentBaseUrl || t("（沒有端點）"),
      attr: "data-pick-summary-baseurl",
      mono: true,
    },
    {
      label: t("模型"),
      value: currentModel || t("（還沒有模型）"),
      attr: "data-pick-summary-model",
      mono: true,
    },
    ...(reasoningKind
      ? [{ label: t("思考等級"), value: currentLevel, attr: "data-pick-summary-reasoning", mono: false }]
      : []),
  ];
  const pickSummary = pickMode
    ? `<div class="rounded-xl border border-base-300 bg-base-200/40 px-3 py-2" data-pick-summary>
        <div class="text-xs font-semibold">${esc(t("目前選擇"))}</div>
        <dl class="mt-1 grid gap-x-3 gap-y-1 text-xs sm:grid-cols-[auto_1fr]">
          ${pickSummaryRows
            .map(
              (row) => `<dt class="text-base-content/50">${esc(row.label)}</dt>
          <dd${row.mono ? ' class="font-mono break-all"' : ""} ${row.attr}>${esc(row.value)}</dd>`,
            )
            .join("")}
        </dl>
        <p class="mt-1.5 text-[11px] leading-5 text-base-content/50">${
          reasoningKind ? t("端點、模型與思考等級") : t("端點與模型")
        }${esc(t("由上面的清單決定，要換就點另一列。\n        金鑰留空＝沿用模型測試存的那一份（同一端點＋模型）；模型測試那邊也沒存到金鑰時，才需要自己填一次。"))}</p>
      </div>`
    : "";

  return `${immutableLocksCard({
    doc: input.doc,
    locks: input.locks ?? new Map(),
    slot: input.slot,
  })}${choicesCard}${fallbackCard}<form id="${SLOT_SETTINGS_FORM_ID}" method="post" action="/bindings/${esc(input.slot)}/settings" class="card max-w-2xl border border-base-300 bg-base-100"
    data-slot-settings-form>
    <div class="card-body gap-5">
      <div>
        <h2 class="font-semibold">${esc(
          pickMode
            ? `${slotModelLabel(input.slot, input.modelKind as ModelTestKind)}${t("設定")}`
            : input.doc.title || t("Cube 設定"),
        )}</h2>
        <p class="text-xs text-base-content/60">${esc(
          // 標題與說明都來自 cube 的 schema：只有它知道這些值會被拿到哪裡用。
          input.doc.description ||
            t("欄位由這顆 Cube 的 config.schema.json 決定；存檔前會用同一份 schema 驗一次。"),
        )}</p>
      </div>
      ${errorsBlock}
      ${dbSlotNote(input.slot)}
      ${probeBlock(input.slot, input.probe ?? null)}
      ${pickSummary}
      ${pickFieldInputs}
      ${configFormFields({
        doc: visibleDoc,
        values: input.values,
        presentSecrets: input.presentSecrets,
        optionsEndpoint: `/bindings/${input.slot}/config/options`,
        locks: input.locks,
      })}
      <div class="flex flex-wrap items-center gap-3 border-t border-base-300 pt-4">
        <button id="slot-save" class="btn btn-primary btn-sm" type="submit">${esc(t("儲存設定"))}</button>
        ${testButton}
        <input type="hidden" name="_capabilities" value="${esc(profileJson)}" />
      </div>
    </div>
  </form>
  ${OPTION_PICKER_BOOT}
  ${hasModelFields ? MODEL_CHOICE_BOOT : ""}
  ${fallbackField ? FALLBACK_CHAIN_BOOT : ""}`;
}

/**
 * 「測試連線」的結果卡。
 *
 * 三種東西：一句話（成功／失敗原因）、測到什麼（cube 給的 details）、以及 ——
 * 如果 cube 提供了 —— 「按一下就好」的下一步（例如「資料庫不存在，要建立嗎？」）。
 *
 * followUp 的內容平台不懂，只負責原樣送回：按鈕帶著 `name=confirm`，並把 cube 給的
 * `payload` 塞進 hidden。只有**按下那顆按鈕**時 `confirm` 才會進表單，所以之後按
 * 「測試連線」不會意外再建立一次資料庫。
 */
function probeBlock(slot: string, probe: SlotProbeView | null): string {
  if (!probe) return "";
  const rows = probe.details ?? [];
  const details =
    rows.length === 0
      ? ""
      : `<dl class="mt-3 grid gap-2 text-xs sm:grid-cols-2">
          ${rows
            .map(
              (detail) =>
                `<div><dt class="text-base-content/60">${esc(detail.label)}</dt><dd class="font-mono break-all">${esc(detail.value)}</dd></div>`,
            )
            .join("")}
        </dl>`;
  const followUp = probe.followUp
    ? `<div class="mt-3 border-t border-base-300 pt-3">
        ${probe.followUp.question ? `<p class="text-xs">${esc(probe.followUp.question)}</p>` : ""}
        <input type="hidden" name="confirmPayload" value="${esc(JSON.stringify(probe.followUp.payload))}" />
        <button class="btn btn-outline btn-sm mt-2" type="submit" name="confirm" value="${esc(probe.followUp.name)}"
          formaction="/bindings/${esc(slot)}/test">${esc(probe.followUp.label)}</button>
      </div>`
    : "";
  return `<div class="alert ${probe.ok ? "alert-success" : "alert-error"} items-start text-sm" role="status">
    <div class="min-w-0">
      <p class="font-semibold">${probe.ok ? t("連線成功") : t("測試沒有通過")}</p>
      <p class="mt-1 text-xs">${esc(probe.message)}</p>
      ${details}
      ${followUp}
    </div>
  </div>`;
}

/** 開發者政策的一個選項（三選一，不要兩個 checkbox：會出現「兩個都勾」）。 */

/**
 * 兩個設定值算不算一樣（能力卡拿 `forConfig` 跟表單現在的值比）。
 *
 * 只比兩邊都拿得到、型別也對得上的值：
 * - 字串去頭尾空白；端點結尾的斜線不算改設定（cube 自己會 normalizeBaseUrl）。
 * - 物件把 key 排序後再比（`extraBody` 的 key 順序不是設定的一部分）。
 * - 型別對不上（表單的 `extraBody` 是文字、profile 裡是物件）就當「不知道」，
 *   回 true，不要因此謊報「設定改過了」。
 */
function sameSettingValue(left: unknown, right: unknown): boolean {
  const isObject = (value: unknown): value is Record<string, unknown> =>
    Boolean(value) && typeof value === "object" && !Array.isArray(value);
  if (typeof left === "object" && left !== null && typeof right !== "object") return true;
  if (typeof right === "object" && right !== null && typeof left !== "object") return true;
  const normalize = (value: unknown): string => {
    if (typeof value === "string") {
      const trimmed = value.trim();
      return /^https?:\/\//i.test(trimmed) ? trimmed.replace(/\/+$/, "") : trimmed;
    }
    if (isObject(value)) {
      return `{${Object.keys(value)
        .sort()
        .map((key) => `${JSON.stringify(key)}:${JSON.stringify(value[key] ?? null)}`)
        .join(",")}}`;
    }
    return value === undefined || value === null ? "" : String(value);
  };
  return normalize(left) === normalize(right);
}

/**
 * 沒有路由算好的 {@link PageCapability} 時，從表單值自己組一份（舊行為）。
 *
 * 條件與 `capabilityMatchesConfig()` 同一套規則的簡化版：`forConfig` 裡的每個欄位
 * 只要跟表單現在的值不一樣，這一份就**不能**拿去存（但還是畫給人看＋說「設定變了」）。
 */
function capabilityFromValues(values: Record<string, unknown>): PageCapability | undefined {
  const profile =
    values._capabilities && typeof values._capabilities === "object" && !Array.isArray(values._capabilities)
      ? (values._capabilities as Record<string, unknown>)
      : null;
  if (!profile) return undefined;
  const forConfig =
    profile.forConfig && typeof profile.forConfig === "object" && !Array.isArray(profile.forConfig)
      ? (profile.forConfig as Record<string, unknown>)
      : null;
  const drift = forConfig
    ? Object.keys(forConfig).filter(
        (key) => key in values && !sameSettingValue(forConfig[key], values[key]),
      )
    : [];
  return {
    usable: drift.length === 0 ? profile : null,
    display: profile,
    displaySource: "saved",
    displayAt: Number(profile.probedAt) || 0,
    displayRun: null,
  };
}

/**
 * 單一插槽的頁面（`/bindings/<slot>`）。兩個頁籤：
 *
 * - `bind`：目前綁定哪個版本、要不要讓工作區繼承（上一版就是把這兩件事分開放）。
 * - `config`：那顆 Cube 的參數。`ai` 是有名字的欄位 ＋ 測試鈕；其餘插槽是 JSON。
 *
 * 頁籤狀態放在 query string（`?tab=config`）而不是前端狀態：重新整理、貼連結給
 * 別人、POST 完導回原本那一頁都不會跑掉，也不需要 Alpine。
 */
export function adminSlotPage(input: {
  user: SessionUser;
  slot: string;
  /** 這個插槽的定義（`slots`）。路由查好傳進來，畫面不自己碰 DB。 */
  def: SlotDefinition;
  tab?: SlotTab;
  versions: CubeVersionRecord[];
  /** 插槽 key → 給人看的名字（畫「需先綁定 X」的連結用）。 */
  slotLabels?: Record<string, string>;
  /**
   * 候選版本裡「還缺必要插槽」的那些：`version.id → 缺的插槽 key`。
   *
   * 由路由算（要碰 DB），畫面只負責把它畫成「停用 + 需先綁定 db」。
   * 真正的擋人在 POST 與 `verifyAgainstScope`，這裡是讓管理員在按下去之前
   * 就知道為什麼不能選。
   */
  missingSlots?: Record<string, MissingSlot[]>;
  /**
   * 候選版本裡「型別對、但沒有提供插槽要求的 API」的那些：
   * `version.id → 缺的能力名稱`（例：`["audit.entry"]`）。
   *
   * 選項一樣停用並寫出缺哪個 API。真正的擋人在 POST 的
   * `verifySlotCapability()` 與契約驗證；這裡只是把同一個判斷提前畫出來。
   */
  missingCapabilities?: Record<string, string[]>;
  /**
   * 已安裝、但**不在我的貨架**上而被過濾掉的版本數（綁定只列貨架上的商品）。
   *
   * 大於 0 就在下拉選單下面寫一行：不寫的話，管理員只會覺得「我明明裝過怎麼不見了」。
   */
  shelfHidden?: number;
  /**
   * 目前綁定、但不在貨架上的版本 id。它留在選項裡（標「目前綁定，不在貨架上」），
   * 免得表單一送出就把現有綁定弄掉。
   */
  notOnShelf?: string[];
  installation: InstallationView | null;
  /** 表單要顯示的值；沒給就顯示已存的設定（測試失敗時是使用者剛送出的值）。 */
  values?: Record<string, unknown>;
  /** 「測試連線」的結果；有值就顯示在設定卡最上方。 */
  probe?: SlotProbeView | null;
  /**
   * cube 有沒有實作 `probe()`（畫「測試連線」鈕用）。
   *
   * 模型插槽（通用／程式碼／嵌入／決策／翻譯）不畫任何測試鈕（v2.11.9；程式碼與翻譯
   * 自 v2.11.12）：那幾頁只負責挑測過的模型，測試在「模型測試」頁做。
   */
  canTest?: boolean;
  /** 這個插槽挑模型時要比的測試種類（`ai`→chat…）；沒有模型欄的插槽是 `null`。 */
  modelKind?: ModelTestKind | null;
  /** 測過的模型（冠軍與「適合」的放上面）；沒給就不畫那一塊。 */
  modelChoices?: BindingModelChoice[];
  /**
   * 備援模型的候選（v2.11.17）：同一台端點上任何一種測試測過的模型。
   *
   * 沒給就退回 {@link modelChoices}（只列這個插槽的測試種類）—— 舊呼叫端的行為不變，
   * 新路由（`routes/admin.ts`）會傳完整的那一份，所以「8 顆測過、只有 5 顆跑過程式題」
   * 時備援清單仍是 7 個（扣掉主模型），不是 4 個。
   */
  fallbackChoices?: BindingModelChoice[];
  /** 這組設定現在的能力結果（可以拿去存的那一份 ＋ 卡片要畫的那一份）。 */
  capability?: PageCapability;
  /** Cube 提供的設定 schema；有就畫欄位表，沒有就畫 JSON textarea。 */
  doc?: ConfigSchemaDoc | null;
  /**
   * schema 載入失敗的原因（檔案缺失、JSON 壞掉……）。
   *
   * 沒有它，退回 JSON textarea 這件事看起來就像「這顆 Cube 本來就沒有表單」，
   * 管理員不會知道是自己裝壞了 —— 所以失敗時一定要把原因講出來。
   */
  schemaError?: string | null;
  /** 已存的金鑰名稱清單（判斷 required 用）。 */
  presentSecrets?: string[];
  /** 已鎖住的欄位（`x-immutable` 第一次存檔之後）。 */
  locks?: Map<string, { value: unknown; lockedAt: number }>;
  /** `parseConfigValues()` 回傳的驗證錯誤。 */
  configErrors?: string[];
  status?: SlotStatus | null;
  ok?: string | null;
  error?: string | null;
  /** 「存了，但還沒完成」的提醒（例：設定存好了，但還沒有 API Key）。 */
  warn?: string | null;
  /** 這一輪剛貼上、還沒存進去的 AI 金鑰（測試後重畫時回填，別讓它消失）。 */
  secretValue?: string | null;
  /**
   * 插在設定頁籤下面的「平台面板」（由路由算好 HTML）。
   *
   * 目前只有上線插槽用它（申請卡）。放這裡而不是塞進那顆 Cube 的設定表單：
   * 申請是**平台**跟另一台平台之間的事（狀態存在平台庫），不是那顆 Cube 的設定。
   */
  slotPanel?: string | null;
}): string {
  const { user, slot, versions, installation, status, ok, error, warn } = input;
  const tab: SlotTab = input.tab === "config" ? "config" : "bind";
  const def = input.def;
  // 插槽名字：優先用呼叫端給的對照表，沒有就退回 key（自訂插槽不會有名字）。
  const slotLabel = (key: string): string => input.slotLabels?.[key] ?? key;

  const state = slotState(status ?? undefined);
  const stateBadge = badge(
    state === "ok" ? t("就緒") : state === "warn" ? t("待設定") : state === "error" ? t("異常") : t("未綁定"),
    state === "ok" ? "success" : state === "warn" ? "warning" : state === "error" ? "error" : "neutral",
  );
  const candidates = versions.filter((version) => version.type === def.cubeType);
  /** 這個版本還缺哪些插槽（沒缺就是空陣列）。 */
  const missingFor = (version: CubeVersionRecord): MissingSlot[] =>
    input.missingSlots?.[version.id] ?? [];
  /** 這個版本沒提供哪些插槽要求的 API（沒問題就是空陣列）。 */
  const missingApisFor = (version: CubeVersionRecord): string[] =>
    input.missingCapabilities?.[version.id] ?? [];
  /** 這個插槽要求的 API（可能有多個；選配能力不算「必要」）。 */
  const slotNeeds = def.capabilities ?? [];
  const options = candidates
    .map((version) => {
      const missing = missingFor(version);
      const missingApis = missingApisFor(version);
      const selected = installation?.cubeVersionId === version.id;
      // 現在綁著的那一個不鎖：管理員要看得出來「正在用的是哪個」，即使它此刻
      // 缺了必要插槽或 API（例如 db 綁定被換掉），也輪不到這個下拉選單擋人。
      const blocked = (missing.length > 0 || missingApis.length > 0) && !selected;
      const offShelf = input.notOnShelf?.includes(version.id) ?? false;
      const notes = [
        offShelf ? t("目前綁定，不在貨架上") : "",
        missing.length > 0
          ? `${t("需先")}${missing.some((item) => !item.installed) ? t("安裝／綁定") : t("綁定")} ${missing
              .map((item) => item.slot)
              .join(t("、"))}`
          : "",
        missingApis.length > 0 ? `${t("缺少插槽要求的 API")} ${missingApis.join(t("、"))}` : "",
      ].filter(Boolean);
      const note = notes.length > 0 ? `${t("（")}${notes.join(t("；"))}${t("）")}` : "";
      return `<option value="${esc(version.id)}" ${selected ? "selected" : ""} ${blocked ? "disabled" : ""}>${esc(version.name)} · ${esc(version.version)}${esc(note)}</option>`;
    })
    .join("");
  const blockedVersions = candidates.filter(
    (version) => missingFor(version).length > 0 || missingApisFor(version).length > 0,
  );
  const blockedAlert =
    blockedVersions.length === 0
      ? ""
      : `<div class="alert alert-warning text-sm">
          <div>
            <div class="font-semibold">${esc(t("有些版本現在不能選用"))}</div>
            <ul class="mt-1 list-disc pl-5 text-xs">
              ${blockedVersions
                .map((version) => {
                  const reasons = [
                    ...missingFor(version).map((item) =>
                      item.installed
                        ? `${esc(t("需要"))} <a class="link" href="/bindings/${esc(item.slot)}?tab=bind">${esc(slotLabel(item.slot))}</a> ${esc(t("先有綁定"))}`
                        : `${esc(t("需要先到「我的貨架」安裝"))} <span class="font-mono">${esc(item.slot)}</span> ${esc(t("插槽（平台還沒有這個插槽定義）"))}`,
                    ),
                    ...missingApisFor(version).map(
                      (api) => `${esc(t("沒有提供插槽要求的 API"))} <span class="font-mono">${esc(api)}</span>`,
                    ),
                  ];
                  return `<li>${esc(version.name)} · ${esc(version.version)}${esc(t("："))}${reasons.join(t("；"))}</li>`;
                })
                .join("")}
            </ul>
          </div>
        </div>`;
  // 綁定只列「我的貨架」上的商品：被過濾掉的版本要說一聲，否則像憑空消失。
  const shelfAlert =
    (input.shelfHidden ?? 0) > 0
      ? `<div class="alert alert-info text-sm">
          <div>
            ${esc(t("綁定只列〈我的貨架〉上的商品；有"))} ${input.shelfHidden} ${esc(t("個已安裝版本不在貨架上，這裡沒有列出來。"))}
            <a class="link" href="/shelf">${esc(t("到我的貨架"))}</a>${esc(t("把同一版上架後就能選。"))}
          </div>
        </div>`
      : "";
  const config = input.values ?? installation?.config ?? {};

  // 有新版可用：畫在這裡（而不是只在綁定總覽）才看得到「你現在選的是哪一版」。
  const update = status?.update ?? null;
  const updateAlert = !update
    ? ""
    : update.blockedReason
      ? `<div class="alert alert-warning">
          <div>
            <div class="font-semibold">${esc(t("有新版本"))} ${esc(update.toVersion)}${esc(t("（目前"))} ${esc(update.fromVersion)}${esc(t("）"))}</div>
            <p class="mt-1 text-xs">${esc(update.blockedReason)}${esc(t("。"))}</p>
          </div>
        </div>`
      : // 可一鍵更新＝藍（跟綁定頁的藍框同一件事）；被阻擋的（`db`）留橘，因為
        // 它換的是 App 的資料庫、要人看一眼，那是「注意」不是「有新版」。
        `<div class="alert alert-info">
          <div class="w-full">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div class="font-semibold">${esc(t("有新版本"))} ${esc(update.toVersion)}${esc(t("（目前"))} ${esc(update.fromVersion)}${esc(t("）"))}</div>
                <p class="mt-1 text-xs">${esc(t("更新會沿用現在的設定與金鑰，不需要重新填；更新前仍會驗證契約。"))}</p>
              </div>
              <form method="post" action="/bindings/update">
                <input type="hidden" name="slot" value="${esc(update.slot)}" />
                <button class="btn btn-outline btn-sm" type="submit">${esc(t("更新到"))} ${esc(update.toVersion)}</button>
              </form>
            </div>
          </div>
        </div>`;

  const bindCard = `<div class="card max-w-2xl border border-base-300 bg-base-100">
    <div class="card-body gap-4">
      <div class="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div class="text-xs uppercase tracking-wide text-base-content/50">${esc(t("目前綁定"))}</div>
          <div class="mt-1 font-semibold">
            ${esc(installation ? `${installation.version.name} · ${installation.version.version}` : t("尚未綁定"))}
          </div>
          <div class="mt-1 text-xs ${state === "error" ? "text-error" : "text-base-content/60"}">${esc(
            slotStateText(status),
          )}</div>
        </div>
        ${stateBadge}
      </div>

      ${updateAlert}

      ${
        candidates.length === 0
          ? `<div class="alert alert-warning"><span>${esc(t("資源庫裡沒有已發布的"))} ${esc(
              typeNames[def.cubeType] ?? def.cubeType,
            )} ${esc(t("版本，請先到"))} <a class="link" href="/cubes">${esc(t("Cube 管理"))}</a>${esc(t("匯入並發布。"))}</span></div>`
          : ""
      }

      ${blockedAlert}
      ${shelfAlert}

      <form method="post" action="/bindings/${esc(def.key)}" class="flex flex-col gap-3">
        <label class="form-control">
          <span class="label-text">${esc(t("要使用哪個 Cube？"))}</span>
          <select class="select select-bordered" name="versionId">
            <option value="">${esc(t("— 不使用任何 Cube（解除綁定）—"))}</option>
            ${options}
          </select>
          ${
            slotNeeds.length > 0
              ? `<span class="mt-1 text-xs text-base-content/50">${esc(t("這個插槽要求"))} <span class="font-mono">${esc(
                  slotNeeds.map((need) => `${need.capability}@${need.version}`).join(t("、")),
                )}</span>${esc(t("；沒有提供這些 API 的版本不能選。"))}</span>`
              : ""
          }
        </label>


        <div class="flex flex-wrap gap-2">
          <button class="btn btn-primary btn-sm" type="submit">${esc(t("儲存並驗證契約"))}</button>
          <a class="btn btn-ghost btn-sm" href="/overview">${esc(t("取消"))}</a>
        </div>
      </form>

      ${
        // 選配插槽可以整個移除定義（核心插槽不行：平台自己的執行流程還要用）。
        def.core
          ? ""
          : `<div class="border-t border-base-300 pt-3">
               <div class="flex flex-wrap items-center justify-between gap-2">
                 <p class="text-xs text-base-content/50">
                   ${esc(t("選配插槽：不再需要時可以移除它的定義（還有綁定時會先擋下來）。"))}
                 </p>
                 <form method="post" action="/skeleton/slots/${esc(def.key)}/delete" class="inline">
                   <button class="btn btn-error btn-outline btn-xs" type="submit">${esc(t("移除插槽"))}</button>
                 </form>
               </div>
             </div>`
      }

      <p class="border-t border-base-300 pt-3 text-xs text-base-content/50">
        ${esc(t("這顆 Cube 還有參數要填時，到「設定」頁籤調整。"))}
      </p>
    </div>
  </div>`;

  const configCard = !installation
    ? `<div class="card max-w-2xl border border-base-300 bg-base-100">
        <div class="card-body gap-3">
          <p class="text-sm">${esc(t("先在「綁定與版本」頁籤選一個版本，設定畫面才會出現。"))}</p>
          <p class="text-xs text-base-content/50">${esc(t("設定屬於某一個已綁定的安裝；沒有安裝就沒有東西可以存。"))}</p>
          <a class="btn btn-ghost btn-sm self-start" href="/bindings/${esc(def.key)}?tab=bind">${esc(t("前往綁定與版本"))}</a>
        </div>
      </div>`
    : input.doc
        ? schemaConfigCard({
            slot: def.key,
            doc: input.doc,
            values: input.values ?? config,
            presentSecrets: input.presentSecrets ?? [],
            configErrors: input.configErrors ?? [],
            probe: input.probe,
            canTest: input.canTest,
            modelKind: input.modelKind ?? null,
            modelChoices: input.modelChoices ?? [],
            fallbackChoices: input.fallbackChoices,
            capability: input.capability,
            locks: input.locks,
          })
        : `${jsonConfigCard({ slot: def.key, config })}${
            // schema 讀不到時一定要說原因；否則「沒有表單」會被誤認為這顆 Cube 本來就這樣。
            input.schemaError
              ? `<div class="alert alert-warning mt-3 max-w-2xl text-sm">
                  <div>
                    <div class="font-semibold">${esc(t("讀不到這顆 Cube 的設定表單"))}</div>
                    <p class="mt-1 text-xs">${esc(input.schemaError)}</p>
                    <p class="mt-1 text-xs opacity-80">${esc(t("上面先用 JSON 擋著；把版本重新匯入（Cube 管理）後，這裡就會變成欄位表。"))}</p>
                  </div>
                </div>`
              : ""
          }`;

  // 插槽自己的資料頁（例：稽核紀錄）：有幾條就幾顆，都在標題列右側。
  // 這與擴充排 chip 裡那一組是同一份 `extraLinks` —— 同一個定義，兩個入口。
  const extraActions = def.extraLinks
    .map((link) => `<a class="btn btn-outline btn-sm" href="${esc(link.href)}">${esc(link.label)}</a>`)
    .join("");

  // 設定分頁是不是「只挑不填」的模型頁（v2.11.9）：條件跟 `schemaConfigCard()` 的
  // `pickMode` 同一個 —— 有模型測試種類，而且那顆 Cube 真的吃 `baseUrl`／`model`。
  const pickMode =
    Boolean(input.modelKind) &&
    Boolean(
      input.doc &&
        input.doc.fields.some((field) => field.key === "baseUrl") &&
        input.doc.fields.some((field) => field.key === "model"),
    );

  // 這一頁有沒有「思考等級」：量得到（chat／agent／code 才有分級）而且這顆 Cube
  // 真的吃 `defaultReasoning`。官方 coder Cube 沒有那一格 —— facts 不能對它講思考，
  // 否則助手會說一個畫面上不存在的東西（跟 `schemaConfigCard()` 同一條）。
  const modelLevels =
    pickMode &&
    (input.modelKind === "chat" || input.modelKind === "agent" || input.modelKind === "code") &&
    Boolean(input.doc?.fields.some((field) => field.key === "defaultReasoning"));

  const pageModel: PageModel = {
    path: `/bindings/${def.key}${tab === "config" ? "?tab=config" : ""}`,
    title: def.name,
    summary: `${def.name} ${t("插槽（")}${def.key}${t("）自己的頁面：一個分頁選綁哪個 Cube 版本，另一個分頁改那顆 Cube 的設定與金鑰。")}`,
    facts: [
      `${t("這是「")}${def.name}${t("」插槽的頁面（key")} ${def.key}${t("），型別")} ${def.cubeType}${t("，")}${def.core ? t("屬於核心插槽，沒綁定平台就不算就緒") : t("是選配插槽，沒綁定不影響平台執行")}${t("。")}`,
      `${t("目前狀態：")}${state === "ok" ? t("就緒") : state === "warn" ? t("待設定（綁了但設定不完整）") : state === "error" ? t("異常（看頁面上的錯誤訊息）") : t("未綁定")}${t("。")}`,
      t("兩個分頁：綁定＝從已發布的版本裡挑一個，並可選「繼承平台綁定」；設定＝改那顆 Cube 的設定 JSON／欄位表，AI 插槽還有 API Key。"),
      t("綁定分頁的版本選項如果是灰色，滑過去會寫缺哪個插槽或哪個 API；那是契約要求，不是壞掉。"),
      // 設定分頁那張「從測過的模型挑一顆」：facts 也要餵同一批候選（含分數與速度），
      // 不然「我該選哪一顆」只能回「頁面資料沒有模型清單」（2026-12-10 實測）。
      // 只在畫面真的有那張卡時餵：代理插槽（ReAct）沒有可設定的欄位，
      // 沒有欄位可以填，facts 卻列一串模型＝助手在講一個畫面上不存在的清單。
      ...(tab === "config" && input.modelKind && input.doc?.fields.some((field) => field.key === "baseUrl") && input.doc?.fields.some((field) => field.key === "model")
        ? slotModelFacts(def.key, input.modelKind, input.modelChoices ?? [], input.values ?? {}, modelLevels)
        : []),
      // 問「有哪些版本、為什麼這個不能選」：兩個分頁都可能被問（設定分頁上方也寫著
      // 「先在綁定與版本頁籤選一個版本」），所以不只在綁定分頁餵。清單用畫面那批
      // `candidates`，加上「目前綁定的是哪一版」。
      installation
        ? `${t("目前綁定的版本：")}${installation.version.name} · ${installation.version.version}${t("。")}`
        : t("目前沒有綁定任何版本（`/bindings/\u003cslot>` 的表格會顯示「尚未綁定」）。"),
      ...listFacts(
        t("可以綁定的版本（Cube 名稱 · 版本；括號是停用原因）"),
        candidates.map((version) => {
          const missing = missingFor(version);
          const missingApis = missingApisFor(version);
          const notes = [
            installation?.cubeVersionId === version.id ? t("目前綁定") : "",
            missing.length > 0 ? `${t("缺插槽")} ${missing.map((item) => item.slot).join(t("、"))}` : "",
            missingApis.length > 0 ? `${t("缺 API")} ${missingApis.join(t("、"))}` : "",
          ].filter(Boolean);
          return `${version.name} · ${version.version}${notes.length > 0 ? `${t("（")}${notes.join(t("；"))}${t("）")}` : ""}`;
        }),
      ),
      // 模型插槽（通用／程式碼／嵌入／決策／翻譯）沒有測試鈕：候選模型在「模型測試」頁測，這一頁
      // 只負責挑（v2.11.9）。這一句要跟著條件寫，否則畫面上會說有一顆不存在的按鈕。
      ...(pickMode
        ? [
            `${slotModelLabel(input.slot, input.modelKind as ModelTestKind)}${t("的設定分頁沒有測試鈕：端點與模型都從上面「從測過的模型挑一顆」挑（模型測試已經測過）。挑一列＝填端點與模型")}${
              modelLevels ? t("、思考等級與額外請求參數，那次量到的思考對照表一起沿用") : ""
            }${t("；金鑰留空＝沿用模型測試存的那一份（同一端點＋模型）。")}`,
          ]
        : input.canTest
          ? [t("按「測試連線」會用目前（含未存檔）的設定真的打一次，AI 插槽測試會記在用量裡。")]
          : []),
      t("存檔是立即生效的，不需要重啟平台。"),
    ],
  };
  return layout({
    title: def.name,
    user,
    active: "/bindings",
    pageModel,
    content: `
      ${pageHeader(def.name, def.hint, extraActions || undefined, def.nameEn ?? def.key)}
      <div class="mb-4">
        <a class="link text-primary text-xs" href="/overview">${esc(t("← 總覽"))}</a>
      </div>
      ${flashBlock({ ok: ok ?? undefined, error: error ?? undefined, warn: warn ?? undefined })}
      ${slotTabs(tab, def.key)}
      ${tab === "bind" ? bindCard : configCard}
      ${tab === "config" && input.slotPanel ? input.slotPanel : ""}
    `,
  });
}

export interface AuditPageInput {
  logs: AuditRow[];
  /** 符合篩選條件的總筆數（不是本頁筆數）。 */
  total: number;
  /** 1-based，已夾在 1..pageCount。 */
  page: number;
  pageCount: number;
  perPage: number;
  form: AuditFilterForm;
  params: Record<string, string>;
  actions: string[];
}

/**
 * 稽核清單放進 `facts` 用的時間格式：`MM/DD HH:mm`。
 *
 * 不用 `toLocaleString("zh-TW")`（畫面那一欄用的）：一列就 20 個字，
 * 每頁 20 列會把整份 `pageModel` 的 2000 字額度吃掉一半以上。
 */
function shortStamp(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 排程歷史的時刻：到秒，才看得出工作卡了幾秒或跑了幾分鐘。 */
function historyStamp(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function queueDurationText(ms: number | null): string {
  if (ms == null) return "—";
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds} ${t("秒")}`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  // 「分」在分數是 points、在時間是 minutes：同一個中文字不能共用同一個英文
  // 翻譯，所以時間用獨立的 key（zh-Hant 語言檔把它映回「分」）。
  if (minutes < 60) return rest > 0 ? `${minutes} ${t("分鐘")} ${rest} ${t("秒")}` : `${minutes} ${t("分鐘")}`;
  const hours = Math.floor(minutes / 60);
  const restMinutes = minutes % 60;
  if (hours < 24) return restMinutes > 0 ? `${hours} ${t("小時")} ${restMinutes} ${t("分鐘")}` : `${hours} ${t("小時")}`;
  const days = Math.floor(hours / 24);
  const restHours = hours % 24;
  return restHours > 0 ? `${days} ${t("天")} ${restHours} ${t("小時")}` : `${days} ${t("天")}`;
}

const QUEUE_STATUS_KIND: Record<ScheduleQueueStatus, "success" | "warning" | "error" | "neutral" | "primary"> = {
  queued: "neutral",
  running: "primary",
  succeeded: "success",
  failed: "error",
  interrupted: "warning",
};
const QUEUE_STATUS_LABEL: Record<ScheduleQueueStatus, string> = {
  queued: "等待中",
  running: "執行中",
  succeeded: "成功",
  failed: "失敗",
  interrupted: "中斷",
};

function queueStatusBadge(status: ScheduleQueueStatus): string {
  return badge(t(QUEUE_STATUS_LABEL[status] ?? status), QUEUE_STATUS_KIND[status] ?? "neutral");
}

export function adminAuditPage(input: AuditPageInput & { user: SessionUser }): string {
  const { user, logs, total, page, pageCount, perPage, form, params, actions } = input;
  const pageModel: PageModel = {
    path: "/admin/audit",
    title: t("稽核日誌"),
    summary: t("稽核紀錄列表：登入、API Key、綁定、Cube 與每次執行的決策，用 hash chain 串接，可篩選與翻頁。"),
    facts: [
      `${t("符合目前篩選條件的紀錄共")} ${total} ${t("筆，第")} ${page} / ${Math.max(1, pageCount)} ${t("頁，每頁")} ${perPage} ${t("筆。")}`,
      // 清單來自畫面同一批 logs，但只取「時間／動作／結果」：
      // actor_id 與 workspace_id 是可以用來指認人的識別碼，hash 也只是驗證用的雜訊，
      // 三者對「這一頁在記什麼」沒有幫助，不送進模型端點。
      ...listFacts(
        t("這一頁的紀錄（時間、動作、結果）"),
        logs.map(
          (log) =>
            `${shortStamp(log.ts)} ${log.action} → ${
              log.result === "deny" || log.result === "error" ? t("失敗") : t("成功")
            }`,
        ),
      ),
      t("頁面資料只帶時間、動作與結果；actor_id、workspace_id 與 hash 不在裡面，所以問「誰做的」只能答到種類（使用者／API Key／系統），答不出是哪個帳號。"),
      t("這是 audit 插槽的資料頁，不在左側選單：入口在「總覽」的插槽列表（稽核那一列）或插槽頁右上角的「稽核紀錄」。"),
      t("上方篩選列可以依動作、結果、時間範圍與關鍵字過濾；篩選條件會留在網址上，重新整理或分享都看得到同樣結果。"),
      t("結果欄的成功／失敗：deny 與 error 都算失敗（被政策擋下或執行出錯）。"),
      t("每列的 Hash 是 hash chain 的一部分（前 10 碼顯示），用來驗證紀錄沒有被改過。"),
      t("audit 插槽沒綁定時平台不會記錄稽核，這一頁會是空的。"),
    ],
  };
  return layout({
    title: t("稽核日誌"),
    user,
    // 稽核不在左側選單：它是 audit 插槽的資料頁，入口在平台綁定，
    // 所以選單標的是「平台綁定」而不是自己。
    active: "/bindings",
    pageModel,
    content: `
      ${pageHeader(t("稽核日誌"), t("登入、API Key、綁定、Cube 與每次執行的決策；以 hash chain 串接。"))}
      ${auditFilterBar({ basePath: "/admin/audit", form, actions })}
      <div class="mt-4">
        ${table(
          [t("時間"), t("動作"), t("角色 / 對象"), t("工作區"), t("結果"), "Hash"],
          logs.map(
            (log) => `<tr>
              <td class="whitespace-nowrap text-xs text-base-content/60">${esc(new Date(log.ts).toLocaleString("zh-TW"))}</td>
              <td class="font-medium">${esc(log.action)}</td>
              <td class="text-xs">${esc(log.actor_type)}${log.actor_id ? ` · ${esc(log.actor_id)}` : ""}</td>
              <td class="font-mono text-xs">${esc(log.workspace_id ?? "—")}</td>
              <td>${badge(
                log.result === "deny" || log.result === "error" ? t("失敗") : t("成功"),
                log.result === "deny" || log.result === "error" ? "error" : "success",
              )}</td>
              <td class="font-mono text-[10px] text-base-content/50">${esc(log.hash.slice(0, 10))}…</td>
            </tr>`,
          ),
          t("沒有符合條件的稽核紀錄。"),
        )}
      </div>
      ${pager({ basePath: "/admin/audit", page, pageCount, total, perPage, params })}
    `,
  });
}

/**
 * 列表頁的「來源／版本」欄（Skill 與 Assistant 共用）。
 *
 * 這一欄要回答三個問題，而且順序就是管理員關心的順序：
 * 1. 這是市集來的還是自己建的（本機 created 的不會被更新流程碰到）；
 * 2. 裝的是哪一版（舊資料會是「版本未記錄」）；
 * 3. 有沒有新版、內容有沒有被本機改過 —— 後者決定按更新時要不要再確認。
 */
function resourceSourceCell(input: {
  source: string | null;
  version: string | null;
  state: InstalledOfficialResource | undefined;
  latest: Record<string, string>;
  marketError: string | null;
  type: string;
}): string {
  if (!input.source) {
    return `<span class="text-xs text-base-content/50">${esc(t("本機建立"))}</span>`;
  }
  const parts = [
    input.version
      ? `<span class="whitespace-nowrap">${esc(t("官方 v"))}${esc(input.version)}</span>`
      : `<span class="whitespace-nowrap">${esc(t("官方（版本未記錄）"))}</span>`,
  ];
  // 分叉＝管理員把它改成自己的版本了：來源不再覆寫，也就沒有「有新版」這條路。
  if (input.state?.modified) {
    parts.push(
      badge(input.version ? `${t("本機分支（分叉自 v")}${input.version}${t("）")}` : t("本機分支"), "warning"),
    );
    return `<div class="flex flex-wrap items-center gap-1.5">${parts.join("")}</div>`;
  }
  const latest = input.latest[input.source];
  if (latest) {
    const state = resourceUpdateState(input.version, latest);
    if (state === "available") {
      parts.push(
        `<a class="link text-primary whitespace-nowrap" href="/shelf" title="${esc(t("到我的貨架更新"))}">${esc(t("有新版 v"))}${esc(latest)}</a>`,
      );
    } else if (state === "downgrade") {
      parts.push(`<span class="text-base-content/50 whitespace-nowrap">${esc(t("貨架較舊"))}</span>`);
    } else if (state === "unknown") {
      // 版本未記錄：比不出「是不是最新」，但貨架上有這個條目，至少給一條路過去。
      parts.push(
        `<a class="link text-primary whitespace-nowrap" href="/shelf" title="${esc(t("到我的貨架更新"))}">${esc(t("到貨架更新"))}</a>`,
      );
    }
  } else if (input.marketError) {
    parts.push(`<span class="text-base-content/40 whitespace-nowrap" title="${esc(input.marketError)}">${esc(t("無法比對版本"))}</span>`);
  }
  return `<div class="flex flex-wrap items-center gap-1.5">${parts.join("")}</div>`;
}

export function adminSkillsPage(input: {
  user: SessionUser;
  skills: SkillRecord[];
  /** 官方資源的版本狀態（沒給時只顯示「官方（版本未記錄）」）。 */
  resourceStates?: OfficialResourceStates;
  error?: string | null;
  ok?: string | null;
  /** 這一頁掛在哪個路徑下（`/skills` 或 `/dev/skills`）；只影響表單與連結。 */
  base?: string;
}): string {
  const { user, skills, error, ok } = input;
  const base = input.base ?? "/skills";
  const states = input.resourceStates;
  const rows = skills.map(
    (skill) => `<tr>
      <td>
        <div class="font-medium">${esc(skill.name)}</div>
        <div class="font-mono text-xs text-base-content/50">${esc(skill.slug)}</div>
      </td>
      <td class="max-w-xs text-xs text-base-content/60">${esc(skill.description || "—")}</td>
      <td>${badge(skill.enabled ? t("已啟用") : t("已停用"), skill.enabled ? "success" : "neutral")}</td>
      <td>${resourceSourceCell({
        source: skill.source,
        version: skill.sourceVersion,
        state: skill.source ? states?.installed[skill.source] : undefined,
        latest: states?.latest ?? {},
        marketError: states?.error ?? null,
        type: "skill",
      })}</td>
      <td class="whitespace-nowrap text-xs text-base-content/60">${esc(new Date(skill.updatedAt).toLocaleString("zh-TW"))}</td>
      <td class="text-right">
        <div class="flex justify-end gap-2">
          <a class="btn btn-ghost btn-xs" href="${base}/${esc(skill.id)}">${esc(t("編輯"))}</a>
          <form method="post" action="${base}/${esc(skill.id)}/toggle">
            <button class="btn btn-ghost btn-xs" type="submit">${skill.enabled ? t("停用") : t("啟用")}</button>
          </form>
        </div>
      </td>
    </tr>`,
  );
  const enabledCount = skills.filter((skill) => skill.enabled).length;
  const pageModel: PageModel = {
    path: base,
    title: "Skills",
    summary: t("管理 Skill（存在系統資料庫的紀錄，不是 Cube）：新增、編輯、啟用／停用。啟用中的 skill 會被放進執行計畫。"),
    facts: [
      `${t("目前共")} ${skills.length} ${t("個 skill，啟用中")} ${enabledCount} ${t("個。")}`,
      ...listFacts(
        t("列表上的 skill（名稱、狀態、來源）"),
        skills.map(
          (skill) =>
            `${skill.name}${t("（")}${skill.enabled ? t("已啟用") : t("已停用")}${t("，")}${
              skill.source ? `${t("官方 v")}${skill.sourceVersion ?? t("未記錄")}` : t("本機建立")
            }${t("）")}`,
        ),
      ),
      t("入口在左側選單的「技能」（/skills）與「助手」（/assistants）。"),
      t("上方表單新增 skill：名稱、slug（小寫英數與連字號）、說明、內容（Markdown，上限 40000 字）與是否立即啟用。"),
      t("列表每列的「編輯」進到該 skill 的內容頁，「啟用／停用」直接切換狀態；停用的 skill 不會被放進任何執行計畫。"),
      t("助手只有在 use_tools 打開、且 skill_slugs 有列出這個 skill 時才會帶它。"),
      t("「來源／版本」欄：從貨架（或上線）裝進來的會寫官方版本；管理員改過內容會標「本機分支」且不再連到市集（要回官方版用編輯頁的「還原官方版」）；沒改過又有新版時才顯示「有新版」。更新要回「我的貨架」按，平台不會自己升。"),
    ],
  };
  return layout({
    title: "Skills",
    user,
    active: "/bindings",
    pageModel,
    content: `
      ${pageHeader("Skills", t("Skill 是存在系統資料庫的紀錄，不是 Cube；平台會把啟用中的 skill 內容放入執行計畫。"))}
      ${error ? `<div class="alert alert-error mb-4"><span>${esc(error)}</span></div>` : ""}
      ${ok ? `<div class="alert alert-success mb-4"><span>${esc(ok)}</span></div>` : ""}
      <form method="post" action="${base}" class="card border border-base-300 bg-base-100">
        <div class="card-body gap-3">
          <h2 class="font-semibold">${esc(t("新增 Skill"))}</h2>
          <div class="grid gap-3 md:grid-cols-2">
            <label class="form-control"><span class="label-text">${esc(t("名稱"))}</span>
              <input class="input input-bordered input-sm" name="name" required maxlength="80" />
            </label>
            <label class="form-control"><span class="label-text">Slug</span>
              <input class="input input-bordered input-sm font-mono" name="slug" required pattern="[a-z0-9][a-z0-9-]{1,40}" placeholder="general" />
            </label>
          </div>
          <label class="form-control"><span class="label-text">${esc(t("說明"))}</span>
            <input class="input input-bordered input-sm" name="description" maxlength="500" />
          </label>
          <label class="form-control"><span class="label-text">${esc(t("Skill 內容（Markdown）"))}</span>
            <textarea class="textarea textarea-bordered font-mono text-xs" name="content" rows="8" required maxlength="40000"></textarea>
          </label>
          <div class="flex flex-wrap items-center justify-between gap-3">
            <label class="label cursor-pointer justify-start gap-2">
              <input class="checkbox checkbox-sm" type="checkbox" name="enabled" value="1" checked />
              <span class="label-text text-xs">${esc(t("建立後立即啟用"))}</span>
            </label>
            <button class="btn btn-primary btn-sm" type="submit">${esc(t("新增"))}</button>
          </div>
        </div>
      </form>
      <div class="mt-5">
        ${table(["Skill", t("說明"), t("狀態"), t("來源／版本"), t("更新時間"), ""], rows, t("尚未建立任何 skill。"))}
      </div>
    `,
  });
}

export function adminSkillEditPage(input: {
  user: SessionUser;
  skill: SkillRecord;
  /** 內容跟來源版不同＝本機分叉；顯示「還原官方版」，不顯示「更新」。 */
  forked?: boolean;
  error?: string | null;
  /** 這一頁掛在哪個路徑下（`/skills` 或 `/dev/skills`）。 */
  base?: string;
}): string {
  const base = input.base ?? "/skills";
  const { user, skill, error, forked } = input;
  const restore = forked
    ? `<div class="alert alert-warning mb-4 items-start">
        <div>
          <div class="font-semibold">${esc(t("這是本機分叉"))}</div>
          <p class="mt-1 text-xs">
            ${esc(t("內容已經跟市集版不同，市集不會再覆寫它（卡片上也不會出現「更新」）。\n            按「還原官方版」會換回分叉當時的版本"))}${skill.sourceVersion ? `${t("（v")}${esc(skill.sourceVersion)}${t("）")}` : ""}${esc(t("，\n            之後就能再從市集更新；本頁的修改會被蓋掉。"))}
          </p>
          <form method="post" action="${base}/${esc(skill.id)}/restore" class="mt-2"
            ${confirmAttr(t("還原會用市集版覆蓋你在本頁做的修改，無法復原。要繼續嗎？"))}>
            <button class="btn btn-outline border-warning text-warning btn-sm" type="submit">${esc(t("還原官方版"))}</button>
          </form>
        </div>
      </div>`
    : "";
  const pageModel: PageModel = {
    path: t("/skills (編輯單一 skill)"),
    title: `${t("編輯")} ${skill.name}`,
    summary: `${t("編輯 skill「")}${skill.name}${t("」（")}${skill.slug}${t("）的名稱、slug、說明與 Markdown 內容，存檔後立即影響下一次執行。")}`,
    facts: [
      `${t("這個 skill 目前")}${skill.enabled ? t("是啟用狀態") : t("是停用狀態")}${t("；改了內容存檔後，下一次執行就會用新的。")}`,
      t("Skill 內容是 Markdown，會被放進執行計畫的 system 訊息（排在助手 system prompt 之後）。"),
      t("停用的 skill 不會被任何助手帶進執行計畫；要不要帶也取決於助手的 use_tools 與 skill_slugs。"),
      t("「儲存」存檔後回到 skill 列表；「返回」不存檔直接離開。"),
    ],
  };
  return layout({
    title: `${t("編輯")} ${skill.name}`,
    user,
    active: "/bindings",
    pageModel,
    content: `
      ${pageHeader(t("編輯 Skill"), t("修改後會立即影響下一次執行。"))}
      ${error ? `<div class="alert alert-error mb-4"><span>${esc(error)}</span></div>` : ""}
      ${restore}
      <form method="post" action="${base}/${esc(skill.id)}" class="card max-w-3xl border border-base-300 bg-base-100">
        <div class="card-body gap-3">
          <div class="grid gap-3 md:grid-cols-2">
            <label class="form-control"><span class="label-text">${esc(t("名稱"))}</span>
              <input class="input input-bordered" name="name" required maxlength="80" value="${esc(skill.name)}" />
            </label>
            <label class="form-control"><span class="label-text">Slug</span>
              <input class="input input-bordered font-mono" name="slug" required pattern="[a-z0-9][a-z0-9-]{1,40}" value="${esc(skill.slug)}" />
            </label>
          </div>
          <label class="form-control"><span class="label-text">${esc(t("說明"))}</span>
            <input class="input input-bordered" name="description" maxlength="500" value="${esc(skill.description)}" />
          </label>
          <label class="form-control"><span class="label-text">${esc(t("Skill 內容（Markdown）"))}</span>
            <textarea class="textarea textarea-bordered font-mono text-sm" name="content" rows="16" required maxlength="40000">${esc(skill.content)}</textarea>
          </label>
          <label class="label cursor-pointer justify-start gap-2">
            <input class="checkbox checkbox-sm" type="checkbox" name="enabled" value="1" ${skill.enabled ? "checked" : ""} />
            <span class="label-text text-xs">${esc(t("啟用"))}</span>
          </label>
          <div class="flex gap-2">
            <button class="btn btn-primary btn-sm" type="submit">${esc(t("儲存"))}</button>
            <a class="btn btn-ghost btn-sm" href="${base}">${esc(t("返回"))}</a>
          </div>
        </div>
      </form>
    `,
  });
}


function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

/** 系統設定的五個分頁。純連結（`?tab=`），不靠 Alpine 保存狀態。 */
function settingsTabs(active: "site" | "storage" | "audit" | "queue" | "translations"): string {
  const tabs = [
    { key: "site" as const, label: t("站台") },
    { key: "storage" as const, label: t("磁碟") },
    { key: "audit" as const, label: t("稽核") },
    { key: "queue" as const, label: t("排程") },
    { key: "translations" as const, label: t("翻譯") },
  ];
  return `<div class="mb-5 flex gap-1 border-b border-base-300">
    ${tabs
      .map(
        (entry) =>
          `<a href="/admin/settings?tab=${entry.key}"
             class="border-b-2 px-3 py-2 text-sm ${
               active === entry.key
                 ? "border-primary-solid font-medium text-primary"
                 : "border-transparent text-base-content/60 hover:text-base-content"
             }">${entry.label}</a>`,
      )
      .join("")}
  </div>`;
}

/**
 * 「自動清理什麼時候跑」的一句話（設定頁用）。
 *
 * 三種情況都不會有事發生，所以三種都要說清楚，不能只寫「每日凌晨」：
 * `schedule` 插槽沒綁定、時間表裡沒排到 `storage.cleanup`、排到的卻是停用的工作。
 */
function cleanupScheduleNote(input: {
  scheduleEnabled: boolean;
  scheduleCube: string | null;
  scheduleDriver: string | null;
  scheduleJobs: { id: string; target: string; at: string; enabled: boolean }[];
}): string {
  if (!input.scheduleEnabled) {
    return `<strong>${esc(t("目前沒有綁定 schedule 插槽，所以自動清理不會執行"))}</strong>${esc(t("；到"))} <a class="link" href="/bindings/schedule">${esc(t("平台綁定"))}</a> ${esc(t("綁一顆排程 Cube 之後才會每天跑。下面的按鈕不受影響，隨時可以手動清一次。"))}`;
  }
  const cube = `<span class="font-mono">${esc(input.scheduleCube ?? "schedule-cube")}</span>`;
  const driver = esc(input.scheduleDriver ?? "—");
  // 同一個 target 可能被排好幾個時間，全部列出來才不會漏講。
  const jobs = input.scheduleJobs.filter((job) => job.target === "storage.cleanup");
  if (jobs.length === 0) {
    return `${esc(t("時間表（"))}${cube}${esc(t("）裡沒有"))} <code class="font-mono">storage.cleanup</code> ${esc(t("這個工作，所以不會自動清理。"))}`;
  }
  const enabled = jobs.filter((job) => job.enabled);
  if (enabled.length === 0) {
    return `${esc(t("時間表（"))}${cube}${esc(t("）裡的"))} <code class="font-mono">storage.cleanup</code> ${esc(t("是停用狀態，所以不會自動清理。"))}`;
  }
  const times = enabled.map((job) => `<strong>${esc(job.at)}</strong>`).join(t("、"));
  return `${esc(t("每天"))} ${times} ${esc(t("由"))} ${cube}${esc(t("（"))}${driver}${esc(t("）排定的"))} <code class="font-mono">storage.cleanup</code> ${esc(t("執行 —— 時間表是那顆 Cube 的設定，不是平台的。"))}`;
}

/**
 * 系統設定：磁碟管理（規劃書 §1.1）。
 * 只顯示容量與未綁定版本；已綁定的版本不提供刪除入口。
 */
export function adminSettingsPage(input: {
  user: SessionUser;
  quotaBytes: number;
  usedBytes: number;
  versions: (CubeVersionRecord & { bound: boolean })[];
  /** 現在按「立即清理」會刪掉的筆數（逾齡＋舊版＋未綁定），由服務端算好。 */
  cleanupReady: number;
  retentionDays: number;
  /** 稽核每頁筆數（audit-cube 的 `describe().pageSize`，唯讀顯示）。 */
  auditPageSize: number;
  /** 稽核保留天數（audit-cube 的 `describe().retentionDays`，唯讀顯示）。 */
  auditRetentionDays: number;
  /** 目前累積的稽核筆數。 */
  auditTotal: number;
  /**
   * 保存稽核的後端（audit-cube 的 driver）。`null` = `audit` 插槽沒綁，
   * 平台這台現在**不記錄**任何稽核。
   */
  auditDriver: string | null;
  /** 綁在 `audit` 插槽上的 cube（`cubeId@版本`）。 */
  auditCube: string | null;
  /**
   * `schedule` 插槽有沒有載入成功的來源。`false` = 這台沒有週期性工作 ——
   * 自動清理**不會執行**，說明文字不能寫得像已經在跑。
   */
  scheduleEnabled: boolean;
  /** 綁在 `schedule` 插槽上的 cube（`cubeId@版本`）。 */
  scheduleCube: string | null;
  /** schedule-cube 的 driver（`daily`…）；未綁定時 `null`。 */
  scheduleDriver: string | null;
  /** schedule-cube 自己的時間表（`describe().jobs`）。 */
  scheduleJobs: { id: string; target: string; at: string; enabled: boolean }[];
  /** 目前分頁：`site`（站台）／`storage`（磁碟）／`audit`（稽核）／`queue`（排程）／`translations`（翻譯），預設站台。 */
  tab: "site" | "storage" | "audit" | "queue" | "translations";
  /**
   * 翻譯管理分頁的資料。只有 `tab === "translations"` 時會有值；其他分頁不傳
   * （避免每次打開站台設定都掃兩千多條 key）。
   */
  translations?: UiTranslationAdminData | null;
  /** 站台設定（`settings`）；其中 `defaultLocale`／`supportedLocales` 是語言插槽的快照。 */
  settings: PlatformSettings;
  /**
   * 語言插槽的狀態。沒綁定時介面語言是內建的 `zh-Hant`，這一頁不提供編輯 ——
   * 「語言 API」是那顆 Cube 的能力，不是平台的第二張設定表（應用層 §4.14）。
   */
  localeSlot: LocaleSlotStatus;
  /**
   * 目前生效的預設助手 —— 也就是頁面對應 `/` 解析出來的結果。
   * 系統設定只顯示、不提供修改：改要在 `/assistants`。
   */
  defaultAssistant: { slug: string; name: string } | null;
  /** 實際生效的公開網址（來自 `AICUBES_PUBLIC_URL`，只顯示）。 */
  publicUrl: string;
  /** 排程佇列的四條並發設定（平台自己的，不是 schedule-cube 的設定）。 */
  queueSettings: ScheduleQueueSettings;
  /** 排程佇列目前的狀態（依 queue 與 status 分組）。 */
  queueStatus: ScheduleQueueStatusMap;
  /** 最近的執行紀錄（新的在前；由 `listScheduleQueueJobs()` 撈）。 */
  queueJobs: ScheduleQueueHistoryItem[];
  ok?: string | null;
  error?: string | null;
}): string {
  const {
    user,
    quotaBytes,
    usedBytes,
    versions,
    cleanupReady,
    retentionDays,
    auditPageSize,
    auditRetentionDays,
    auditTotal,
    auditDriver,
    auditCube,
    scheduleEnabled,
    scheduleCube,
    scheduleDriver,
    scheduleJobs,
    tab,
    translations,
    settings,
    localeSlot,
    defaultAssistant,
    publicUrl,
    queueSettings,
    queueStatus,
    queueJobs,
    ok,
    error,
  } = input;
  const percent = quotaBytes > 0 ? Math.min(100, Math.round((usedBytes / quotaBytes) * 100)) : 0;
  const reapable = versions.filter((version) => !version.bound);
  const rows = reapable.map(
    (version) => `<tr>
      <td>
        <div class="font-medium">${esc(version.name)}</div>
        <div class="font-mono text-xs text-base-content/50">${esc(version.cubeId)}</div>
      </td>
      <td class="font-mono text-xs">${esc(version.version)}</td>
      <td class="text-right text-xs">${esc(formatBytes(version.sizeBytes))}</td>
      <td class="text-xs text-base-content/60">${esc(new Date(version.createdAt).toLocaleString("zh-TW"))}</td>
      <td class="text-right">
        <form method="post" action="/cubes/${esc(version.id)}/delete" class="inline"
          ${confirmAttr(t("刪除 {cube}@{version}？此動作無法復原。", { cube: version.cubeId, version: version.version }))}>
          <button class="btn btn-ghost btn-xs text-error" type="submit">${esc(t("刪除"))}</button>
        </form>
      </td>
    </tr>`,
  );

  // 預設助手＝頁面對應的 `/`。它沒設好時，除了 `/` 自己有對應的頁面以外，
  // 所有對話都會解析不到助手 —— 這件事要在這裡明講，不要讓使用者去猜。
  const defaultAssistantBlock = defaultAssistant
    ? `<div class="rounded-lg border border-base-300 p-3">
          <div class="text-xs font-medium">${esc(t("預設助手（頁面對應"))} <code class="font-mono">/</code>${esc(t("）"))}</div>
          <div class="mt-1 text-sm">${esc(defaultAssistant.name)}
            <span class="font-mono text-xs text-base-content/50">${esc(defaultAssistant.slug)}</span>
          </div>
          <p class="mt-1 text-xs text-base-content/60">
            ${esc(t("沒有更精確對應的頁面（例如"))} <code class="font-mono">/overview</code>${esc(t("）都會退回到它。\n            要換人請到"))} <a class="link text-primary" href="/assistants">${esc(t("Assistant 的「頁面 → 助手」"))}</a>${esc(t("。"))}
          </p>
        </div>`
    : `<div class="rounded-lg border border-warning/40 bg-warning/10 p-3 text-xs">
          <div class="font-medium">${esc(t("還沒有設定預設助手"))}</div>
          <p class="mt-1">
            ${esc(t("頁面對應"))} <code class="font-mono">/</code> ${esc(t("是空的，所以除了你自己指定過的路徑以外，\n            對話會找不到助手（面板會顯示「這個頁面沒有對應助手」）。\n            到"))} <a class="link text-primary" href="/assistants">${esc(t("Assistant 的「頁面 → 助手」"))}</a> ${esc(t("填一條"))}
            <code class="font-mono">/</code> ${esc(t("就會全部生效。"))}
          </p>
        </div>`;

  const localeSuggestions = `<datalist id="locale-suggestions">
    <option value="zh-Hant"></option><option value="zh-Hans"></option>
    <option value="en"></option><option value="ja"></option><option value="ko"></option>
    <option value="es"></option><option value="fr"></option><option value="de"></option>
    <option value="pt-BR"></option><option value="vi"></option><option value="th"></option>
    <option value="id"></option>
  </datalist>`;

  // 平台內建、有完整出廠語言檔的三個介面語言（給說明文字用；插槽綁定後清單由它決定）。
  const uiLangCodes =
    '<code class="font-mono">zh-Hant</code>／<code class="font-mono">zh-Hans</code>／<code class="font-mono">en</code>';

  /**
   * 介面語言：**語言插槽的介面，不是站台設定的另一組欄位**。
   *
   * 兩種狀態各自講清楚：沒安裝就沒有語言 API、沒綁定則呼叫失敗（介面仍有內建三語，預設 `zh-Hant`），並指出要去
   * 哪裡綁；綁定了才畫表單，而且表單是**三條獨立的 POST**（設預設／新增／移除）
   * —— 插槽 API 就是這三個動作，一次存一整包反而要平台自己拼中間狀態。
   */
  const localeBlock = !localeSlot.bound
    ? `<div class="card max-w-3xl border border-base-300 bg-base-100">
        <div class="card-body gap-2">
          <h2 class="font-semibold">${esc(t("介面語言"))}</h2>
          <p class="text-xs text-base-content/60">
            ${
              localeSlot.installed
                ? `${t('語言插槽還沒綁定，所以這台<strong>語言 API 呼叫會失敗</strong>；介面使用內建的 {langs} 語言檔，預設 zh-Hant。到 {link} 綁一顆 <code class="font-mono">locale-cube</code>（官方提供 <code class="font-mono">official.locale.basic</code>）。', { langs: uiLangCodes, link: `<a class="link text-primary" href="/bindings/locale">${esc(t("語言插槽"))}</a>` })}`
                : `${t('這台沒有安裝語言插槽（<code class="font-mono">locale</code>），所以<strong>沒有語言 API</strong>；介面使用內建的 {langs} 語言檔，預設 zh-Hant。重新開機時會從貨架補上插槽定義。', { langs: uiLangCodes })}`
            }
          </p>
          <p class="text-xs text-base-content/50">
            ${esc(t("這裡刻意不畫「預設語言／支援的語言」兩個輸入框：插槽不在就沒有這兩件事，畫一個能改的欄位只會變成假旋鈕。"))}
          </p>
        </div>
      </div>`
    : `<div class="card max-w-3xl border border-base-300 bg-base-100">
        <div class="card-body gap-3">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <h2 class="font-semibold">${esc(t("介面語言"))}</h2>
            <span class="text-xs text-base-content/50">${esc(t("由"))} ${esc(localeSlot.cube ?? "locale-cube")} ${esc(t("提供"))}</span>
          </div>
          <p class="text-xs text-base-content/60">
            ${esc(t("這些值存在綁定的語言插槽裡（API"))} <code class="font-mono">/api/locale-slot/config</code>${esc(t("），平台只保留一份顯示快照。"))}
          </p>
          <form method="post" action="/admin/settings/locale" class="flex flex-wrap items-end gap-2">
            <input type="hidden" name="action" value="default" />
            <label class="form-control"><span class="label-text">${esc(t("預設語言"))}</span>
              <input class="input input-bordered w-56" name="locale" required maxlength="35" list="locale-suggestions" value="${esc(settings.defaultLocale)}" />
            </label>
            <button class="btn btn-sm" type="submit">${esc(t("設為預設"))}</button>
          </form>
          <div>
            <div class="text-xs text-base-content/60">${esc(t("支援的語言（"))}${settings.supportedLocales.length}${esc(t("）"))}</div>
            <div class="mt-2 flex flex-wrap items-center gap-2">
              ${settings.supportedLocales
                .map((tag) => {
                  const isDefault = tag.toLowerCase() === settings.defaultLocale.toLowerCase();
                  return isDefault
                    ? `<span class="badge badge-outline gap-1">${esc(tag)}<span class="badge badge-primary badge-xs">${esc(t("預設"))}</span></span>`
                    : `<form method="post" action="/admin/settings/locale" class="inline"><input type="hidden" name="action" value="remove" /><input type="hidden" name="locale" value="${esc(tag)}" /><button class="badge badge-outline gap-1" type="submit" title="${esc(t("移除"))} ${esc(tag)}">${esc(tag)}<span class="text-error">✕</span></button></form>`;
                })
                .join("")}
            </div>
          </div>
          <form method="post" action="/admin/settings/locale" class="flex flex-wrap items-end gap-2">
            <input type="hidden" name="action" value="add" />
            <label class="form-control"><span class="label-text">${esc(t("新增語言"))}</span>
              <input class="input input-bordered w-56" name="locale" required maxlength="35" placeholder="${esc(t("例：en、ja"))}" list="locale-suggestions" />
            </label>
            <button class="btn btn-sm" type="submit">${esc(t("新增"))}</button>
          </form>
          <p class="text-xs text-base-content/50">
            ${t('語言插槽加了什麼語言，介面就能選；還沒有出廠語言檔的語言，缺的字會由背景翻譯補進 data/locales。翻譯引擎能翻兩百多種，那是翻譯插槽的事，跟這份清單無關。')}
          </p>
          ${localeSuggestions}
        </div>
      </div>`;

  const siteTab = `
    <form method="post" action="/admin/settings/site" class="card max-w-3xl border border-base-300 bg-base-100">
      <div class="card-body gap-4">
        <div>
          <h2 class="font-semibold">${esc(t("站台"))}</h2>
          <p class="mt-1 text-xs text-base-content/60">${esc(t("存檔後立即生效，不需要重啟。"))}</p>
        </div>
        <label class="form-control"><span class="label-text">${esc(t("站台名稱"))}</span>
          <input class="input input-bordered" name="siteName" required maxlength="60" value="${esc(settings.siteName)}" />
          <span class="mt-1 text-xs text-base-content/50">${esc(t("顯示在頁籤標題、左上角品牌與頁尾。"))}</span>
        </label>
        ${defaultAssistantBlock}
        <div class="rounded-lg border border-base-300 p-3">
          <div class="text-xs font-medium">${esc(t("公開網址"))}</div>
          <div class="mt-1 font-mono text-xs">${esc(publicUrl)}</div>
          <p class="mt-1 text-xs text-base-content/60">
            ${esc(t("來自環境變數"))} <code class="font-mono">AICUBES_PUBLIC_URL</code>${esc(t("，這裡只顯示、不提供修改：\n            登入 cookie 的"))} <code class="font-mono">secure</code> ${esc(t("判斷與所有絕對連結都用它，\n            改設定卻沒改環境變數只會多出第二個真相。"))}
          </p>
        </div>
        <button class="btn btn-primary btn-sm" type="submit">${esc(t("儲存站台設定"))}</button>
      </div>
    </form>
    ${localeBlock}`;

  const storageTab = `
    <div class="grid gap-5 lg:grid-cols-3">
      <div class="card border border-base-300 bg-base-100 lg:col-span-2">
        <div class="card-body">
          <h2 class="font-semibold">${esc(t("Cube 儲存空間"))}</h2>
          <div class="mt-2 flex items-end justify-between gap-3">
            <div class="text-3xl font-semibold">${esc(formatBytes(usedBytes))}</div>
            <div class="text-sm text-base-content/60">${esc(t("上限"))} ${esc(formatBytes(quotaBytes))} ${esc(t("· 已使用"))} ${percent}%</div>
          </div>
          <progress class="progress ${percent >= 90 ? "progress-error" : percent >= 70 ? "progress-warning" : "progress-primary"} mt-3 w-full" value="${percent}" max="100"></progress>
          <p class="mt-3 text-xs text-base-content/50">
            ${esc(t("容量上限可用"))} <code class="font-mono">AICUBES_STORAGE_QUOTA_BYTES</code> ${esc(t("覆寫。\n            下載與匯入前會檢查，滿載時直接拒絕並提示清理。"))}
          </p>
        </div>
      </div>
      <div class="card border border-base-300 bg-base-100">
        <div class="card-body">
          <h2 class="font-semibold">${esc(t("自動清理"))}</h2>
          <p class="mt-1 text-xs text-base-content/60">
            ${esc(t("刪除「未被任何平台 / 工作區綁定」、「安裝超過"))} ${esc(retentionDays)} ${esc(t("天」而且\n            「同一個 Cube 已經有更新且已發佈的版本」的舊版 —— 三個條件都要成立。\n            每個 Cube 的最新版永遠不會被這裡刪掉；刪除前會重新查詢綁定，避免競態。"))}
          </p>
          <p class="mt-1 text-xs text-base-content/60">
            ${cleanupScheduleNote({ scheduleEnabled, scheduleCube, scheduleDriver, scheduleJobs })}
          </p>
          <form method="post" action="/admin/settings/cleanup" class="mt-3"
            ${confirmAttr(t("立即清理逾齡、未綁定且已有更新版本的舊版？"))}>
            <button class="btn btn-outline btn-sm" type="submit" ${cleanupReady === 0 ? "disabled" : ""}>
              ${esc(t("立即清理"))}
            </button>
          </form>
          <p class="mt-2 text-xs text-base-content/50">${esc(t("目前有"))} ${esc(cleanupReady)} ${esc(t("個符合條件的舊版。"))}</p>
        </div>
      </div>
    </div>
    <div class="mt-6">
      <h2 class="mb-3 font-semibold">${esc(t("未綁定的版本"))}</h2>
      <p class="mb-3 text-xs text-base-content/50">${esc(t("已綁定的版本不在此列；請先解除綁定才能刪除。"))}</p>
      ${table(["Cube", t("版本"), t("大小"), t("安裝時間"), ""], rows, t("沒有未綁定的版本。"))}
    </div>`;

  const auditTab = `
    <div class="card border border-base-300 bg-base-100">
      <div class="card-body">
        <h2 class="font-semibold">${esc(t("稽核日誌"))}</h2>
        <p class="mt-1 text-xs text-base-content/60">
          ${esc(t("稽核是"))} <code class="font-mono">audit</code> ${esc(t("插槽上的 Cube 在保存的："))}
          ${
            auditDriver
              ? `${esc(t("目前綁定"))} <span class="font-mono">${esc(auditCube ?? "—")}</span>${esc(t("（"))}${esc(auditDriver)}${esc(t("），累積"))} ${esc(auditTotal)} ${esc(t("筆。"))}`
              : t("\u003cstrong>目前沒有可用的 audit-cube，平台不記錄任何稽核\u003c/strong>；到 \u003ca class=\"link\" href=\"/overview\">總覽\u003c/a> 綁一顆就會開始記錄。")
          }
        </p>
        <p class="mt-1 text-xs text-base-content/60">
          ${
            auditDriver
              ? `${esc(t("保留"))} <strong>${esc(auditRetentionDays)}</strong> ${esc(t("天、每頁"))} <strong>${esc(auditPageSize)}</strong> ${esc(t("筆\n                 —— 這兩個值都是"))} <span class="font-mono">${esc(auditCube ?? "audit-cube")}</span> ${esc(t("自己的設定\n                 （"))}<code class="font-mono">config.schema.json</code>${esc(t("），不是平台的。"))}`
              : t("保留天數與每頁筆數由 audit-cube 決定；目前沒有綁定，所以也沒有這兩個值。")
          }
          <a class="link" href="/bindings/audit">${esc(t("到稽核插槽的設定頁"))}</a>${esc(t("改。"))}
        </p>
        <p class="mt-1 text-xs text-base-content/60">
          ${esc(t("門檻也由 cube 自己算（「現在往回推 N 天」）：purge 只刪比門檻早的紀錄\n          （"))}<strong>${esc(t("不先匯出"))}</strong>${esc(t("；匯出是另一個 audit-cube 的職責）。"))}
          ${
            scheduleEnabled
              ? t("每日的 purge 由 schedule 插槽時間表上的 \u003ccode class=\"font-mono\">audit.purge\u003c/code> 觸發。")
              : t("排程插槽沒有綁定，所以目前\u003cb>沒有每日 purge\u003c/b>，只有下面這顆按鈕會真的清除。")
          }
        </p>
        <form method="post" action="/admin/settings/audit/purge" class="mt-2"
          ${confirmAttr(t("立即請 audit-cube 刪掉超過 {days} 天的稽核紀錄？此動作無法復原。", { days: auditRetentionDays }))}>
          <button class="btn btn-outline btn-sm" type="submit" ${auditDriver ? "" : "disabled"}>
            ${esc(t("立即清除過期紀錄"))}
          </button>
        </form>
      </div>
    </div>`;


  /**
   * 排程分頁：四條 queue 的並發設定與目前狀態。
   *
   * 並發數字在平台（不是 schedule-cube 的設定）；重要度則在那顆 Cube 的工作
   * 設定裡。這一頁要能一眼看出「現在幾條 queue、各跑幾個、等幾個、失敗幾個」，
   * 才不用去翻資料庫。3:2:1 是固定權重，沒有做成輸入框。
   */
  const queueField = (
    name: keyof ScheduleQueueSettings,
    label: string,
    hint: string,
    bounds: { min: number; max: number } = { min: 1, max: 64 },
  ): string => `<label class="form-control">
      <span class="label-text">${esc(label)}</span>
      <input class="input input-bordered w-28" type="number" name="${esc(name)}" min="${bounds.min}" max="${bounds.max}" required value="${esc(queueSettings[name])}" />
      <span class="mt-1 text-xs text-base-content/50">${hint}</span>
    </label>`;

  const queueRows = (["system", "high", "medium", "low"] as const)
    .map((queue) => {
      const count = queueStatus[queue];
      return `<tr>
        <td><code class="font-mono">${queue}</code></td>
        <td class="text-right">${esc(count.queued)}</td>
        <td class="text-right">${esc(count.running)}</td>
        <td class="text-right">${esc(count.succeeded)}</td>
        <td class="text-right">${esc(count.failed)}</td>
        <td class="text-right">${esc(count.interrupted)}</td>
      </tr>`;
    });

  const queueJobRows = queueJobs.map((job) => {
    const time = (ms: number | null): string => (ms == null ? "—" : historyStamp(ms));
    const canRetry = job.status === "failed" || job.status === "interrupted";
    const retry = canRetry
      ? `<form method="post" action="/admin/settings/queue/retry" class="inline"
            ${confirmAttr(t("重新排入這個工作？原本的紀錄會留著。"))}>
          <input type="hidden" name="scheduleId" value="${esc(job.scheduleId)}" />
          <input type="hidden" name="scheduledFor" value="${esc(job.scheduledFor)}" />
          <button class="btn btn-outline btn-xs" type="submit">${esc(t("重跑"))}</button>
        </form>`
      : "";
    return `<tr>
      <td>${queueStatusBadge(job.status)}</td>
      <td><code class="font-mono">${esc(job.queue)}</code></td>
      <td>
        <div class="font-mono text-xs">${esc(job.scheduleId)}</div>
        <div class="font-mono text-xs text-base-content/50">${esc(job.target)}</div>
      </td>
      <td class="whitespace-nowrap text-xs text-base-content/60">${esc(time(job.scheduledFor))}</td>
      <td class="whitespace-nowrap text-xs text-base-content/60">${esc(time(job.startedAt))}</td>
      <td class="whitespace-nowrap text-xs text-base-content/60">${esc(time(job.finishedAt))}</td>
      <td class="whitespace-nowrap text-xs">${esc(queueDurationText(job.durationMs))}</td>
      <td class="max-w-xs whitespace-normal break-words text-xs text-base-content/70">${esc(job.summary || "—")}</td>
      <td>${retry}</td>
    </tr>`;
  });

  const queueTab = `
    <div class="grid gap-5">
      <form method="post" action="/admin/settings/queue" class="card max-w-3xl border border-base-300 bg-base-100">
        <div class="card-body gap-4">
          <div>
            <h2 class="font-semibold">${esc(t("排程佇列"))}</h2>
            <p class="mt-1 text-xs text-base-content/60">
              ${esc(t("排程 Cube 只負責「到點」；到期工作先排進這裡，再由平台 worker 執行。\n              這裡設定的是"))}<strong>${esc(t("同時可以跑幾個"))}</strong>${esc(t("、"))}<strong>${esc(t("一次最多跑多久"))}</strong>${esc(t("和"))}<strong>${esc(t("歷史紀錄留多久"))}</strong>${esc(t("，不是時間表。"))}
            </p>
          </div>
          <div class="grid gap-3 sm:grid-cols-2">
            ${queueField("system", t("system 並發數"), t("平台維護工作（清理、稽核 purge）。不計入下面的共用上限。"))}
            ${queueField("high", t("high 並發數"), t("高重要度的插槽動作。"))}
            ${queueField("medium", t("medium 並發數"), t("中重要度的插槽動作（沒填 priority 的預設）。"))}
            ${queueField("low", t("low 並發數"), t("低重要度的插槽動作。"))}
            ${queueField("testGlobal", t("高／中／低共用並發數"), t("三條測試 queue 同時執行的工作總數；system 另計。"))}
            ${queueField(
              "timeoutMinutes",
              t("工作逾時（分鐘）"),
              t("從開始執行起算；到期會 abort run() 的 signal、標 failed、釋放名額。cube 需配合 signal 才會真的停止。1–10080 分鐘，預設 360（6 小時）。"),
              { min: 1, max: 10080 },
            )}
            ${queueField(
              "retentionDays",
              t("歷史保留天數"),
              t("成功／失敗／中斷的執行紀錄保留幾天；到期由平台每天排入的 system 工作清掉，queued／running 不會被清。"),
              { min: 1, max: 3650 },
            )}
          </div>
          <p class="text-xs text-base-content/50">
            ${esc(t("高／中／低固定以"))} <code class="font-mono">3:2:1</code> ${esc(t("輪替（高、高、高、中、中、低）；\n            輪到的 queue 是空的或已達自己的並發上限就直接跳下一條。正在跑的工作不會被搶走。"))}
            <code class="font-mono">system</code> ${esc(t("永遠優先，不參與這個比例。"))}
          </p>
          <p class="text-xs text-base-content/50">
            ${esc(t("工作的"))}<strong>${esc(t("重要度"))}</strong>${esc(t("在"))} <a class="link" href="/bindings/schedule">${esc(t("排程插槽的工作設定"))}</a>${esc(t("裡，\n            每筆是一個"))} <code class="font-mono">priority</code>${esc(t("（low／medium／high）。平台自己的維護動作一律進"))}
            <code class="font-mono">system</code>${esc(t("，不看 priority。"))}
          </p>
          <button class="btn btn-primary btn-sm" type="submit">${esc(t("儲存排程設定"))}</button>
        </div>
      </form>
      <div class="card max-w-3xl border border-base-300 bg-base-100">
        <div class="card-body">
          <h2 class="font-semibold">${esc(t("目前狀態"))}</h2>
          <p class="mt-1 text-xs text-base-content/60">
            <strong>${esc(t("等待中／執行中"))}</strong>${esc(t("是目前即時數量；成功／失敗／中斷是目前保留的歷史筆數\n            （超過保留天數會清掉）。中斷＝上次平台重啟時還在跑的工作（"))}<strong>${esc(t("不會自動重跑"))}</strong>${esc(t("；可在下方按「重跑」）。"))}
          </p>
          ${table([t("佇列"), t("等待中"), t("執行中"), t("成功"), t("失敗"), t("中斷")], queueRows, t("還沒有排程工作。"))}
          <p class="mt-3 text-xs text-base-content/60">
            ${
              scheduleEnabled
                ? `${t("排程插槽已載入（")}${esc(scheduleCube ?? "schedule-cube")}${t("），到期工作會排進來。")}`
                : t("排程插槽目前未綁定：不會有 schedule Cube 的工作排進來，但平台自己的每日歷史清理仍會照常排入，佇列裡既有工作也照樣執行。")
            }
          </p>
        </div>
      </div>
      <div class="card border border-base-300 bg-base-100">
        <div class="card-body">
          <h2 class="font-semibold">${esc(t("最近執行"))}</h2>
          <p class="mt-1 text-xs text-base-content/60">
            ${esc(t("最近"))} ${SCHEDULE_QUEUE_HISTORY_LIMIT} ${esc(t("筆，新的在上。成功／失敗／中斷的紀錄超過"))}
            <strong>${esc(queueSettings.retentionDays)} ${esc(t("天"))}</strong>${esc(t("會由平台每天排入的"))}
            <code class="font-mono">schedule.prune</code>${esc(t("（system queue）清掉；等待中／執行中不會被清。\n            失敗或中斷的工作可以按「重跑」再排一次（原本的紀錄留著，方便比對）。"))}
          </p>
          ${table(
            [t("狀態"), t("佇列"), t("工作"), t("排定"), t("開始"), t("結束"), t("耗時"), t("摘要"), t("動作")],
            queueJobRows,
            t("還沒有執行紀錄。"),
          )}
        </div>
      </div>
    </div>`;

  const body =
    tab === "translations"
      ? adminTranslationsTab(translations)
      : tab === "storage"
        ? storageTab
        : tab === "audit"
          ? auditTab
          : tab === "queue"
            ? queueTab
            : siteTab;
  const tabLabel =
    tab === "translations"
      ? t("翻譯")
      : tab === "storage"
        ? t("磁碟")
        : tab === "audit"
          ? t("稽核")
          : tab === "queue"
            ? t("排程")
            : t("站台");
  /*
   * 這一頁的資料（給右側助手）。五個分頁共用一個頁面路徑，所以用 `?tab=` 區分，
   * 助手才知道「站台」跟「磁碟」是同一頁的兩個分頁，不會叫使用者去別頁找。
   */
  const pageModel: PageModel = {
    path: `/admin/settings?tab=${tab}`,
    title: t("系統設定"),
    summary:
      t("站台設定（站台名稱、預設助手、公開網址）、磁碟用量與清理、稽核保存、排程佇列（並發、歷史、重跑）、介面翻譯管理，分成五個分頁。"),
    facts: [
      `${t("目前看的是「")}${tabLabel}${t("」分頁；五個分頁是 站台（/admin/settings?tab=site）、磁碟（?tab=storage）、稽核（?tab=audit）、排程（?tab=queue）、翻譯（?tab=translations）。")}`,
      `${t("站台名稱目前是「")}${settings.siteName}${t("」，存檔後立刻生效、不需要重啟；公開網址是")} ${publicUrl}${t("，只顯示不能改（來自環境變數 AICUBES_PUBLIC_URL）。")}`,
      `${t("預設助手")}${defaultAssistant ? `${t("目前是「")}${defaultAssistant.name}${t("」（")}${defaultAssistant.slug}${t("）")}` : t("還沒設定")}${t("——它是「頁面 → 助手」對應裡的 /，其他頁面沒特別設定時都退回到它；要換請到 /assistants。")}`,
      `${t("磁碟：配額")} ${formatBytes(quotaBytes)}${t("、已用")} ${formatBytes(usedBytes)}${t("（")}${percent}${t("%）；可以清掉的是逾齡備份、舊版本與未綁定版本（目前")} ${cleanupReady} ${t("筆）。已綁定的版本不提供刪除。")}`,
      `${t("稽核：")}${auditDriver ? `${t("保存後端")} ${auditDriver}${t("，綁在")} ${auditCube ?? "—"}` : t("audit 插槽沒綁定，這台目前不記錄稽核")}${t("，累積")} ${auditTotal} ${t("筆，每頁")} ${auditPageSize} ${t("筆、保留")} ${auditRetentionDays} ${t("天。")}`,
      `${t("自動清理靠 schedule 插槽：")}${scheduleEnabled ? `${t("已綁")} ${scheduleCube ?? "schedule-cube"}${t("（")}${scheduleDriver ?? "—"}${t("）")}` : t("目前沒有綁定 schedule 插槽，所以不會自動清理")}${t("。")}`,
      `${t("排程佇列並發：system")} ${queueSettings.system}${t("、high")} ${queueSettings.high}${t("、medium")} ${queueSettings.medium}${t("、low")} ${queueSettings.low}${t("，高／中／低共用上限")} ${queueSettings.testGlobal}${t("；高／中／低 3:2:1 輪替，system 不計入共用上限。")}`,
      `${t("每次工作逾時")} ${queueSettings.timeoutMinutes} ${t("分鐘；到期會 abort run() 的 signal、標失敗並釋放名額（cube 需配合 signal 才會真的停止）。")}`,
      `${t("排程執行紀錄保留")} ${queueSettings.retentionDays} ${t("天；排程分頁顯示最近")} ${SCHEDULE_QUEUE_HISTORY_LIMIT} ${t("筆，失敗或中斷可以手動重跑（目前有")} ${queueJobs.length} ${t("筆可看）。")}`,
    ],
  };

  return layout({
    title: t("系統設定"),
    user,
    active: "/admin/settings",
    pageModel,
    content: `
      ${pageHeader(t("系統設定"), t("站台設定、磁碟用量、稽核、排程佇列與介面翻譯。"))}
      ${flashBlock({ ok: ok ?? undefined, error: error ?? undefined })}
      ${settingsTabs(tab)}
      ${body}
    `,
  });
}

/* ------------------------------------------------------------------ */
/* Assistant 管理                                                      */
/* ------------------------------------------------------------------ */

const modalityNames: Record<string, string> = {
  text: "文字",
  image: "圖片",
  audio: "語音",
};

export function adminAssistantsPage(input: {
  user: SessionUser;
  assistants: AssistantRecord[];
  pages: { pageKey: string; assistantId: string }[];
  /** 官方資源的版本狀態（沒給時只顯示「官方（版本未記錄）」）。 */
  resourceStates?: OfficialResourceStates;
  /** 新增助手的預設推理強度；跟著 AI Cube 的 `defaultReasoning`。 */
  defaultReasoning?: ReasoningLevel;
  ok?: string | null;
  error?: string | null;
}): string {
  const { user, assistants, pages, ok, error } = input;
  const defaultReasoning = input.defaultReasoning ?? "medium";
  const states = input.resourceStates;
  const byId = new Map(assistants.map((assistant) => [assistant.id, assistant]));
  const rows = assistants.map((assistant) => {
    const usedBy = pages.filter((page) => page.assistantId === assistant.id).map((page) => page.pageKey);
    return `<tr>
      <td>
        <div class="font-medium">${esc(assistant.name)}</div>
        <div class="font-mono text-xs text-base-content/50">${esc(assistant.slug)}</div>
      </td>
      <td class="max-w-xs text-xs text-base-content/60">${esc(assistant.description || "—")}</td>
      <td class="text-xs">${esc(assistant.scopeDescription || t("不限範圍"))}</td>
      <td>
        ${
          `${assistant.useTools ? badge(`Skill ${assistant.skillSlugs.length} ${t("個")}`, "primary") : badge(t("不使用 Skill"), "neutral")}
           ${assistant.toolNames.length ? badge(`${t("工具")} ${assistant.toolNames.length} ${t("顆")}`, "primary") : badge(t("不使用工具"), "neutral")}`
        }
      </td>
      <td class="text-xs">${usedBy.length ? usedBy.map((key) => `<code class="font-mono">${esc(key)}</code>${normalizePageKey(key) === "/" ? t("（預設）") : ""}`).join(" ") : "—"}</td>
      <td class="text-xs">
        ${
          assistant.history.mode === "browser"
            ? badge(
                `${t("瀏覽器")} ${assistant.history.maxMessages} ${t("則")}${assistant.history.scope === "global" ? t("（全站）") : ""}`,
                "primary",
              )
            : badge(t("不留"), "neutral")
        }
      </td>
      <td>${badge(assistant.enabled ? t("已啟用") : t("已停用"), assistant.enabled ? "success" : "neutral")}</td>
      <td>${resourceSourceCell({
        source: assistant.source,
        version: assistant.sourceVersion,
        state: assistant.source ? states?.installed[assistant.source] : undefined,
        latest: states?.latest ?? {},
        marketError: states?.error ?? null,
        type: "assistant",
      })}</td>
      <td class="text-right">
        <a class="btn btn-ghost btn-xs" href="/assistants/${esc(assistant.id)}">${esc(t("編輯"))}</a>
        <form method="post" action="/assistants/${esc(assistant.id)}/toggle" class="inline">
          <button class="btn btn-ghost btn-xs" type="submit">${assistant.enabled ? t("停用") : t("啟用")}</button>
        </form>
        ${
          usedBy.length > 0
            ? `<button class="btn btn-ghost btn-xs text-base-content/40" type="button" disabled title="${esc(t("仍被頁面對應使用"))}">${esc(t("刪除"))}</button>`
            : `<form method="post" action="/assistants/${esc(assistant.id)}/delete" class="inline"
                 ${confirmAttr(t("刪除 {name}？此動作無法復原。", { name: assistant.name }))}>
                 <button class="btn btn-ghost btn-xs text-error" type="submit">${esc(t("刪除"))}</button>
               </form>`
        }
      </td>
    </tr>`;
  });

  // `/` 就是預設那一條：沒有它，所有沒被更精確對應罩住的頁面都會解析不到助手。
  const hasDefault = pages.some((page) => normalizePageKey(page.pageKey) === "/");
  const defaultWarning = hasDefault
    ? ""
    : `<div class="mt-5 rounded-lg border border-warning/40 bg-warning/10 p-3 text-xs">
         <div class="font-medium">${esc(t("還沒有預設助手"))}</div>
         <p class="mt-1">
           ${esc(t("解析順序是「頁面本身 → 上一層 → … →"))} <code class="font-mono">/</code>${esc(t("」，現在"))}
           <code class="font-mono">/</code> ${esc(t("這一條是空的，所以沒有被明確指定的頁面會找不到助手\n           （右側對話會顯示「這個頁面沒有對應助手」）。在下面填一條"))}
           <code class="font-mono">/</code> ${esc(t("就是全站的預設。"))}
         </p>
       </div>`;

  const pageRows = pages.map((page) => {
    const assistant = byId.get(page.assistantId);
    const isDefault = normalizePageKey(page.pageKey) === "/";
    return `<tr>
      <td>
        <code class="font-mono">${esc(page.pageKey)}</code>
        ${isDefault ? badge(t("預設"), "primary") : ""}
      </td>
      <td>${esc(assistant?.name ?? t("（助手已刪除）"))}</td>
      <td class="text-right">
        <form method="post" action="/assistants/pages/delete" class="inline">
          <input type="hidden" name="pageKey" value="${esc(page.pageKey)}" />
          <button class="btn btn-ghost btn-xs text-error" type="submit">${esc(t("移除"))}</button>
        </form>
      </td>
    </tr>`;
  });

  const pageModel: PageModel = {
    path: "/assistants",
    title: "Assistant",
    summary: t("管理助手（名稱、system prompt、服務範圍、工具與對話歷史）以及「頁面 → 助手」的對應；填 / 的那一條就是全站預設。"),
    facts: [
      `${t("目前有")} ${assistants.length} ${t("個助手、")}${pages.length} ${t("條頁面對應；")}${hasDefault ? t("已經有 / 這條預設助手") : t("還沒有 / 這條預設助手，沒被明確對應的頁面會找不到助手")}${t("。")}`,
      // 清單與頁面對應都直接來自畫面的 `assistants` / `pages`（見 `page-facts.ts`）。
      ...listFacts(
        t("列表上的助手（名稱、狀態、來源、工具）"),
        assistants.map(
          (assistant) =>
            `${assistant.name}${t("（")}${assistant.enabled ? t("已啟用") : t("已停用")}${t("，")}${
              assistant.source ? `${t("官方 v")}${assistant.sourceVersion ?? t("未記錄")}` : t("本機建立")
            }${t("，")}${assistant.useTools ? `Skill ${assistant.skillSlugs.length} ${t("個")}` : t("不帶 Skill")}${t("，")}${
              assistant.toolNames.length ? `${t("平台工具")} ${assistant.toolNames.join(t("、"))}` : t("不使用工具")
            }${t("）")}`,
        ),
      ),
      ...(pages.length > 0
        ? [
            `${t("頁面對應：")}${pages
              .map(
                (page) => `${page.pageKey} → ${byId.get(page.assistantId)?.name ?? t("（助手已刪除）")}`,
              )
              .join(t("、"))}${t("。")}`,
          ]
        : []),
      t("解析順序：先找頁面本身，再往上一層（/admin/settings → /admin → /），所以 / 是預設、/admin 罩住底下所有 /admin/* 頁面（現在只剩系統設定與稽核）；其他頁面都已經搬到頂層、各自是一條路徑。"),
      t("這一頁的入口在「平台綁定」機器人的右手（它不在左側選單裡）。"),
      t("表格的「使用頁面」欄是被這條對應指到的頁面；仍被使用的助手不能刪除（刪除鈕是灰色的）。"),
      t("「對話歷史」欄：不留＝關掉面板就清空；瀏覽器 N 則＝只存在使用者自己的 localStorage，平台不保存；有「（全站）」代表那個助手不管在哪一頁都用同一段對話。"),
      t("新助手的 systemPrompt 是「你是誰、負責什麼」，服務範圍欄決定超出範圍時用的固定婉拒句。"),
      t("「來源／版本」欄跟 Skills 一樣：從貨架（或上線）裝進來的會寫官方版本、改過標「本機分支」（可用編輯頁的「還原官方版」回去）、沒改過又有新版才連到貨架；平台不會自動升級官方助手。"),
    ],
  };
  return layout({
    title: "Assistant",
    user,
    active: "/bindings",
    pageModel,
    content: `
      ${pageHeader("Assistant", t("每個頁面可以指定一個助手；沒指定的頁面依路徑往上一層找，最後退回到「/」預設。"))}
      ${flashBlock({ ok: ok ?? undefined, error: error ?? undefined })}
      <form method="post" action="/assistants" class="card border border-base-300 bg-base-100">
        <div class="card-body gap-3">
          <h2 class="font-semibold">${esc(t("新增助手"))}</h2>
          <div class="grid gap-3 md:grid-cols-2">
            <label class="form-control"><span class="label-text">${esc(t("名稱"))}</span>
              <input class="input input-bordered input-sm" name="name" required maxlength="80" placeholder="${esc(t("訂單助手"))}" />
            </label>
            <label class="form-control"><span class="label-text">Slug</span>
              <input class="input input-bordered input-sm font-mono" name="slug" required pattern="[a-z0-9][a-z0-9-]{1,40}" placeholder="order-helper" />
            </label>
          </div>
          <label class="form-control"><span class="label-text">${esc(t("說明（一句話，給列表與市集看）"))}</span>
            <input class="input input-bordered input-sm" name="description" maxlength="500" placeholder="${esc(t("協助使用者查詢訂單狀態與退款進度。"))}" />
          </label>
          <label class="form-control"><span class="label-text">${esc(t("你是什麼助手、負責什麼"))}</span>
            <textarea class="textarea textarea-bordered textarea-sm" name="systemPrompt" rows="4" required placeholder="${esc(t("你是訂單助手，協助使用者查詢訂單狀態與退款進度。"))}"></textarea>
          </label>
          <label class="form-control"><span class="label-text">${esc(t("服務範圍（不相關就委婉拒絕）"))}</span>
            <textarea class="textarea textarea-bordered textarea-sm" name="scopeDescription" rows="3" placeholder="${esc(t("只處理訂單查詢、退款進度與配送狀態。"))}"></textarea>
          </label>
          <div class="flex flex-wrap items-center justify-between gap-3">
            <label class="label cursor-pointer justify-start gap-2">
              <input class="checkbox checkbox-sm" type="checkbox" name="enabled" value="1" checked />
              <span class="label-text text-xs">${esc(t("建立後立即啟用"))}</span>
            </label>
            <button class="btn btn-primary btn-sm" type="submit">${esc(t("建立"))}</button>
          </div>
          <p class="text-xs text-base-content/50">${esc(t("建立後再到編輯頁設定工具、模態與上限。"))}</p>
        </div>
        <input type="hidden" name="outOfScopeReply" value="" />
        <input type="hidden" name="maxInputBytes" value="32768" />
        <input type="hidden" name="maxMessages" value="32" />
        <input type="hidden" name="allowedModalities" value="text" />
        <input type="hidden" name="historyMode" value="none" />
        <input type="hidden" name="historyMaxMessages" value="20" />
        <input type="hidden" name="historyScope" value="page" />
        <input type="hidden" name="reasoning" value="${defaultReasoning}" />
      </form>
      <div class="mt-5">
        ${table([t("助手"), t("說明"), t("服務範圍"), t("工具"), t("使用頁面"), t("對話歷史"), t("狀態"), t("來源／版本"), ""], rows, t("尚未建立任何助手。"))}
      </div>

      <form method="post" action="/assistants/pages" class="card mt-8 border border-base-300 bg-base-100">
        <div class="card-body gap-3">
          <div>
            <h2 class="font-semibold">${esc(t("頁面 → 助手"))}</h2>
            <p class="text-xs text-base-content/60">
              ${esc(t("解析順序："))}<code class="font-mono">/bindings/ai</code> →
              <code class="font-mono">/bindings</code> → <code class="font-mono">/</code>${esc(t("。\n              填"))} <code class="font-mono">/</code> ${esc(t("就是"))}<b>${esc(t("預設"))}</b>${esc(t("（所有沒被更精確對應罩住的頁面）；\n              填一個有子頁面的前綴（例如"))} <code class="font-mono">/bindings</code>${esc(t("）會罩住底下所有頁面。"))}
            </p>
          </div>
          <div class="grid items-end gap-3 md:grid-cols-3">
            <label class="form-control"><span class="label-text">${esc(t("頁面路徑"))}</span>
              <input class="input input-bordered input-sm font-mono" name="pageKey" required placeholder="${esc(t("/ 或 /admin/settings"))}" value="/" />
            </label>
            <label class="form-control"><span class="label-text">${esc(t("助手"))}</span>
              <select class="select select-bordered select-sm" name="assistantSlug" required>
                ${assistants
                  .filter((assistant) => assistant.enabled)
                  .map(
                    (assistant) =>
                      `<option value="${esc(assistant.slug)}">${esc(assistant.name)}${esc(t("（"))}${esc(assistant.slug)}${esc(t("）"))}</option>`,
                  )
                  .join("")}
              </select>
            </label>
            <button class="btn btn-primary btn-sm" type="submit">${esc(t("儲存對應"))}</button>
          </div>
        </div>
      </form>
      ${defaultWarning}
      <div class="mt-5">
        ${table([t("頁面"), t("助手"), ""], pageRows, t("尚未設定任何頁面對應，所以對話會找不到助手。"))}
      </div>
    `,
  });
}

export function adminAssistantEditPage(input: {
  user: SessionUser;
  assistant: AssistantRecord;
  skills: SkillRecord[];
  /** 內容跟來源版不同＝本機分叉；顯示「還原官方版」。 */
  forked?: boolean;
  error?: string | null;
  /** 這一邊能勾的工具（路由依 `assistant.place` 先篩好）。 */
  tools: ToolSpec[];
  /** 這一頁掛在哪個路徑下（`/assistants` 或 `/dev/assistants`）。 */
  base?: string;
}): string {
  const { user, assistant, skills, error, forked } = input;
  const base = input.base ?? "/assistants";
  const tools = input.tools;
  const toolPoolLabel = t("平台提供");
  const restore = forked
    ? `<div class="alert alert-warning mb-4 items-start">
        <div>
          <div class="font-semibold">${esc(t("這是本機分叉"))}</div>
          <p class="mt-1 text-xs">
            ${esc(t("內容已經跟官方版不同，來源不會再覆寫它。按「還原官方版」會換回分叉當時的版本"))}${
              assistant.sourceVersion ? `${t("（v")}${esc(assistant.sourceVersion)}${t("）")}` : ""
            }${esc(t("，之後就能再從市集更新；本頁的修改會被蓋掉。"))}
          </p>
          <form method="post" action="${base}/${esc(assistant.id)}/restore" class="mt-2"
            ${confirmAttr(t("還原會用市集版覆蓋你在本頁做的修改，無法復原。要繼續嗎？"))}>
            <button class="btn btn-outline border-warning text-warning btn-sm" type="submit">${esc(t("還原官方版"))}</button>
          </form>
        </div>
      </div>`
    : "";
  const skillChecks = skills
    .map(
      (skill) => `<label class="label cursor-pointer justify-start gap-2">
        <input class="checkbox checkbox-sm checkbox-primary" type="checkbox" name="skillSlugs" value="${esc(skill.slug)}"
          ${assistant.skillSlugs.includes(skill.slug) ? "checked" : ""} />
        <span class="label-text text-xs">${esc(skill.name)} <code class="font-mono text-base-content/50">${esc(skill.slug)}</code></span>
      </label>`,
    )
    .join("");
  // 工具勾選清單：路由把 registry 一次交進來（`listToolSpecs()`），畫面不自己撈。
  // v8.64 起不再依插槽 `place` 分池 —— 助手拿得到哪幾顆只看「勾了沒」與「插槽綁了沒」。
  const toolChecks = tools;
  const toolChecksHtml = toolChecks
    .map((tool) => {
      // 需要插槽的工具：沒綁定時執行階段會把這顆工具**篩掉**（模型看不到它，
      // 自己做完）。先在這裡講清楚，免得管理員勾了卻等不到它被叫。
      const needSlot = slotRequirementOf(tool.name);
      // 兩層都能用的插槽工具（目前只有 `decide`）：勾了它，**前處理**也會用得到，
      // 不只是 agent 那一輪。這件事要在畫面上講，否則「勾工具」的語意會少一半。
      const alsoPreprocess =
        needSlot && (tool.layers ?? []).includes("preprocess")
          ? `<br /><span class="text-[11px] text-base-content/60">${esc(t("前處理層也會用它（裁工具時會問決策模型）。"))}</span>`
          : "";
      return `<label class="label cursor-pointer items-start justify-start gap-2">
        <input class="checkbox checkbox-sm checkbox-primary mt-1" type="checkbox" name="toolNames" value="${esc(tool.name)}"
          ${assistantUsesTool(assistant.toolNames, tool.name) ? "checked" : ""} />
        <span class="label-text text-xs">
          <code class="font-mono">${esc(tool.name)}</code><br />
          <span class="text-base-content/60">${esc(tool.description)}</span>
          ${
            needSlot
              ? `<br /><span class="text-[11px] text-warning">${esc(t("要先在「綁定與版本」綁定"))} <code>${esc(needSlot)}</code> ${esc(t("插槽，否則執行時不會出現這顆工具（AI 會自己做完）。"))}</span>`
              : ""
          }
          ${alsoPreprocess}
        </span>
      </label>`;
    })
    .join("");
  const modalityChecks = ["text", "image", "audio"]
    .map(
      (modality) => `<label class="label cursor-pointer justify-start gap-2">
        <input class="checkbox checkbox-sm" type="checkbox" name="allowedModalities" value="${modality}"
          ${assistant.allowedModalities.includes(modality) ? "checked" : ""} />
        <span class="label-text text-xs">${esc(t(modalityNames[modality] ?? modality))}</span>
      </label>`,
    )
    .join("");
  const pageModel: PageModel = {
    path: `${base} ${t("(編輯單一助手)")}`,
    title: `${t("編輯")} ${assistant.name}`,
    summary: `${t("編輯助手「")}${assistant.name}${t("」（")}${assistant.slug}${t("）的 system prompt、服務範圍、超範圍回覆、可用 Skill 與平台工具、模態、上限與對話歷史，右側可以直接試聊。")}`,
    facts: [
      `${t("這個助手目前")}${assistant.enabled ? t("是啟用狀態") : t("是停用狀態")}${t("；")}${
        assistant.useTools ? `${t("帶")} ${assistant.skillSlugs.length} ${t("個 Skill")}` : t("不帶任何 Skill")
      }${t("；")}${
        assistant.toolNames.length
          ? `${t("可以用工具：")}${assistant.toolNames.join(t("、"))}${t("（工具由平台執行，助手只負責要求）")}`
          : `${t("不能用任何工具（要在「可用工具（")}${toolPoolLabel}${t("）」勾選才會生效）")}`
      }${t("。")}`,
      t("systemPrompt 是「它是什麼助手、負責什麼」；服務範圍留空＝不限；超範圍回覆是超出範圍時那句固定話。"),
      assistant.history.mode === "browser"
        ? `${t("對話歷史：留在使用者自己的瀏覽器（localStorage），保留最近")} ${assistant.history.maxMessages} ${t("則，平台不保存。紀錄範圍＝")}${
            assistant.history.scope === "global"
              ? t("全站共用一份（不管在哪一頁被指到這個助手，看到的都是同一段對話）")
              : t("每一頁各自一份（在 /a 和 /b 各自累積、互不相通）")
          }${t("。")}`
        : t("對話歷史：不留，關掉面板就清空（平台不保存，瀏覽器也不留）。"),
      t("右側「試聊」會用這個助手目前的設定真的跑一次（會計入用量），走的是正式對話那條路徑。"),
      t("這個頁面不在左側選單，入口是「平台綁定」機器人的右手 → Assistant 列表 → 編輯。"),
    ],
  };
  return layout({
    title: `${t("編輯")} ${assistant.name}`,
    user,
    active: "/bindings",
    pageModel,
    content: `
      ${pageHeader(t("編輯助手"), t("修改後會立即影響下一次執行。"), `<a class="btn btn-ghost btn-sm" href="${base}">${esc(t("返回"))}</a>`)}
      ${error ? `<div class="alert alert-error mb-4"><span>${esc(error)}</span></div>` : ""}
      ${restore}
      <div class="grid gap-5 xl:grid-cols-2 xl:items-start">
      <form method="post" action="${base}/${esc(assistant.id)}" class="card border border-base-300 bg-base-100">
        <div class="card-body gap-3">
          <div class="grid gap-3 md:grid-cols-2">
            <label class="form-control"><span class="label-text">${esc(t("名稱"))}</span>
              <input class="input input-bordered" name="name" required maxlength="80" value="${esc(assistant.name)}" />
            </label>
            <label class="form-control"><span class="label-text">Slug</span>
              <input class="input input-bordered font-mono" name="slug" required pattern="[a-z0-9][a-z0-9-]{1,40}" value="${esc(assistant.slug)}" />
            </label>
          </div>
          <label class="form-control"><span class="label-text">${esc(t("說明"))}</span>
            <input class="input input-bordered" name="description" maxlength="500" value="${esc(assistant.description)}" />
          </label>
          <label class="form-control"><span class="label-text">${esc(t("你是什麼助手、負責什麼"))}</span>
            <textarea class="textarea textarea-bordered" name="systemPrompt" rows="6" required maxlength="20000">${esc(assistant.systemPrompt)}</textarea>
          </label>
          <label class="form-control"><span class="label-text">${esc(t("服務範圍（留空 = 不限）"))}</span>
            <textarea class="textarea textarea-bordered" name="scopeDescription" rows="3" maxlength="2000">${esc(assistant.scopeDescription)}</textarea>
          </label>
          <label class="form-control"><span class="label-text">${esc(t("超範圍固定回覆"))}</span>
            <input class="input input-bordered" name="outOfScopeReply" maxlength="500" value="${esc(assistant.outOfScopeReply)}" />
          </label>
          <fieldset class="rounded-lg border border-base-300 p-3">
            <legend class="px-1 text-xs font-medium">${esc(t("可用 Skill"))}</legend>
            ${skillChecks || `<p class="text-xs text-base-content/50">${esc(t("目前沒有任何 skill，請先到「Skills」建立。"))}</p>`}
          </fieldset>
          <fieldset class="rounded-lg border border-base-300 p-3">
            <legend class="px-1 text-xs font-medium">${esc(t("可用工具（平台提供）"))}</legend>
            <p class="mb-1 text-xs text-base-content/60">
              ${esc(t("工具由"))}<strong>${esc(t("平台"))}</strong>${esc(t("執行（查資料、寫稽核），助手只能要求平台執行哪一顆。"))}
              <strong>${esc(t("勾了就給、沒勾就不給"))}</strong>${esc(t("：這裡是這個助手唯一的工具授權來源，\n              平台多一顆工具不會自動打開。"))}
            </p>
            ${toolChecksHtml || `<p class="text-xs text-base-content/50">${esc(t("平台目前沒有提供任何工具。"))}</p>`}
          </fieldset>
          <div class="grid gap-3 md:grid-cols-3">
            <label class="form-control"><span class="label-text">${esc(t("最大輸入（bytes）"))}</span>
              <input class="input input-bordered input-sm" type="number" name="maxInputBytes" min="256" max="1048576" value="${esc(assistant.maxInputBytes)}" />
            </label>
            <label class="form-control"><span class="label-text">${esc(t("最大訊息數"))}</span>
              <input class="input input-bordered input-sm" type="number" name="maxMessages" min="1" max="50" value="${esc(assistant.maxMessages)}" />
            </label>
            <div class="form-control"><span class="label-text">${esc(t("允許模態"))}</span>${modalityChecks}</div>
          </div>
          <fieldset class="rounded-lg border border-base-300 p-3">
            <legend class="px-1 text-xs font-medium">${esc(t("對話歷史"))}</legend>
            <p class="text-xs text-base-content/60">
              <strong>${esc(t("平台不儲存對話。"))}</strong><code class="font-mono">browser</code> ${esc(t("只是允許右側對話把最近幾則留在"))}
              <strong>${esc(t("使用者的瀏覽器"))}</strong>${esc(t("（localStorage），換裝置就沒有；"))}<code class="font-mono">none</code> ${esc(t("是關掉面板即清空。"))}
            </p>
            <div class="mt-2 grid gap-3 md:grid-cols-3">
              <label class="form-control"><span class="label-text">${esc(t("模式"))}</span>
                <select class="select select-bordered select-sm" name="historyMode">
                  <option value="none" ${assistant.history.mode === "none" ? "selected" : ""}>${esc(t("不留（每次重新開始）"))}</option>
                  <option value="browser" ${assistant.history.mode === "browser" ? "selected" : ""}>${esc(t("留在瀏覽器（localStorage）"))}</option>
                </select>
              </label>
              <label class="form-control"><span class="label-text">${esc(t("保留幾則（browser 模式，一問一答算兩則）"))}</span>
                <input class="input input-bordered input-sm" type="number" name="historyMaxMessages" min="2" max="50" value="${esc(assistant.history.maxMessages)}" />
              </label>
              <label class="form-control"><span class="label-text">${esc(t("紀錄範圍（browser 模式）"))}</span>
                <select class="select select-bordered select-sm" name="historyScope">
                  <option value="page" ${assistant.history.scope === "page" ? "selected" : ""}>${esc(t("每一頁各自一份（頁面助手）"))}</option>
                  <option value="global" ${assistant.history.scope === "global" ? "selected" : ""}>${esc(t("全站共用一份（聊天助手）"))}</option>
                </select>
              </label>
            </div>
            <p class="mt-2 text-xs text-base-content/60">
              ${esc(t("紀錄範圍講的是"))}<strong>${esc(t("「這段對話是誰的」"))}</strong>${esc(t("，跟頁面對應（「誰來回答」）是兩件事："))}
              <strong>${esc(t("每一頁各自一份"))}</strong>${esc(t("＝在 /a 和 /b 各自累積、互不相通（頁面助手要這樣）；"))}
              <strong>${esc(t("全站共用一份"))}</strong>${esc(t("＝不管是哪一頁被指到這個助手，看到的都是同一段對話（聊天助手要這樣）。\n              只有「留在瀏覽器」時才有差別。"))}
            </p>
          </fieldset>
          <div class="mt-3 max-w-md">
            <label class="form-control"><span class="label-text">${esc(t("推理強度（期望值）"))}</span>
              <select class="select select-bordered select-sm" name="reasoning">
                <option value="none" ${assistant.reasoning === "none" ? "selected" : ""}>${esc(t("無（不要思考；回應最快）"))}</option>
                <option value="low" ${assistant.reasoning === "low" ? "selected" : ""}>${esc(t("低"))}</option>
                <option value="medium" ${assistant.reasoning === "medium" ? "selected" : ""}>${esc(t("中（預設）"))}</option>
                <option value="high" ${assistant.reasoning === "high" ? "selected" : ""}>${esc(t("高（最強）"))}</option>
              </select>
            </label>
            <p class="mt-1 text-xs text-base-content/60">
              ${esc(t("助手只表達「希望模型想多少」——是"))}<b>${esc(t("期望值"))}</b>${esc(t("，不是強制值：助手可能從市集下載，AI 模型也隨時可能更換，\n              所以這裡四級都列，存下來的就是期望，不會跟著目前的模型改寫。\n              執行時以 AI 插槽的「預設推理強度」為上限（助手設得比它高時以它為準），\n              再由 AI Cube 依那顆模型上次測試的能力決定實際送出的參數：\n              非推理模型一律不思考；只支援開關的模型，"))}<b>${esc(t("無／低＝關"))}</b>${esc(t("、"))}<b>${esc(t("中／高＝開"))}</b>${esc(t("；\n              支援分級的模型直接送對應等級。"))}
            </p>
          </div>
          <div class="flex flex-wrap gap-4">
            <label class="label cursor-pointer justify-start gap-2">
              <input class="checkbox checkbox-sm" type="checkbox" name="useTools" value="1" ${assistant.useTools ? "checked" : ""} />
              <span class="label-text text-xs">${esc(t("允許使用 Skill（平台工具看上面那一區，兩者分開）"))}</span>
            </label>
            <label class="label cursor-pointer justify-start gap-2">
              <input class="checkbox checkbox-sm" type="checkbox" name="enabled" value="1" ${assistant.enabled ? "checked" : ""} />
              <span class="label-text text-xs">${esc(t("啟用"))}</span>
            </label>
          </div>
          <button class="btn btn-primary btn-sm" type="submit">${esc(t("儲存"))}</button>
        </div>
      </form>
      ${inlineChatPanel({
        assistant: assistant.slug,
        endpoint: `/assistants/${assistant.id}/chat`,
        greeting: `${t("這是「")}${assistant.name}${t("」的試聊。這裡的問答與正式對話走同一個助手設定，但不會被頁面對應覆蓋。")}`,
      })}
      </div>
    `,
  });
}
