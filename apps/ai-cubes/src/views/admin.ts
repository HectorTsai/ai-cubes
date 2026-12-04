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
import { badge, esc, flashBlock, inlineChatPanel, layout, pageHeader, pager, table } from "./layout";
import type { OverviewStats } from "./overview";
import { overviewPage } from "./overview";
import { listFacts } from "./page-facts";
import { auditFilterBar } from "./audit-bar";
import { extensionRack, robotSVG, slotDialogs, slotState } from "./robot";
import { panel } from "./ui";
import { bindingViewTabs } from "./skeleton";
import { OPTION_PICKER_BOOT, configFormFields, immutableLocksCard } from "./cube-settings";
import { DECISION_TEST_BOOT, DECISION_TEST_BUTTON_ID, decisionTestDialog } from "./decision-test";
import { AI_TEST_BOOT, AI_TEST_BUTTON_ID, aiTestDialog } from "./ai-test";
import type { ConfigSchemaDoc } from "@aicubes/cube-loader";
import type { ProbeDetail, ProbeFollowUp } from "../services/cube-settings";
import type {
  InstalledCubeState,
  InstalledOfficialResource,
  MarketplaceListingState,
  OfficialResourceStates,
} from "../services/marketplace";
import { entryVersions, resourceUpdateState } from "../services/marketplace";
import { compareVersions } from "@aicubes/shared";
import { listToolSpecs, slotRequirementOf } from "../tools";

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
  return role === "owner" ? "擁有者" : "訪客";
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
            ${version.status === "published" ? "安全下架" : "重新發布"}
          </button>
        </form>
        ${
          bound
            ? `<button class="btn btn-ghost btn-xs text-base-content/40" type="button" disabled title="正被綁定使用，請先解除綁定">刪除</button>`
            : `<form method="post" action="/cubes/${esc(version.id)}/delete" class="inline"
                 onsubmit="return confirm('刪除 ${esc(version.cubeId)}@${esc(version.version)}？此動作無法復原。')">
                 <button class="btn btn-ghost btn-xs text-error" type="submit">刪除</button>
               </form>`
        }
      </td>
    </tr>`;
  });
  const published = versions.filter((version) => version.status === "published").length;
  const pageModel: PageModel = {
    path: "/cubes",
    title: "Cube 資源庫",
    summary: "匯入與管理 Cube 版本：上傳官方 zip 後驗證並發布，既能安全下架，也能刪除沒人綁定的版本。",
    facts: [
      `目前有 ${versions.length} 個 Cube 版本，其中已發布 ${published} 個。`,
      // 清單用畫面上同一批 `versions`：問「有哪些 Cube 版本」要答得出來（見 `page-facts.ts`）。
      ...listFacts(
        "資源庫裡的版本（cubeId@版本，括號是狀態）",
        versions.map(
          (version) =>
            `${version.cubeId}@v${version.version}${
              version.status === "published" ? "" : `（${version.status}）`
            }${boundVersionIds.includes(version.id) ? "（綁定中）" : ""}`,
        ),
      ),
      "上方「匯入官方 Cube」上傳 zip：格式是 cube.json + config.schema.json + dist/index.js，系統會檢查 manifest、entry、路徑與壓縮比，通過就立即發布。",
      "每一列右邊的按鈕：已發布的可以「安全下架」（變 security_hold，已綁定的仍可運作但不能再被新綁定），下架的可以「重新發布」。",
      "「刪除」只有沒被任何平台／工作區綁定的版本可按；綁定中的那一列會是灰色不可按，要先去「總覽」解除。",
      "頁面下方可能有「安全刪除舊版」卡片：只列未綁定、且同一個 Cube 已有更新已發布版本的舊版，按下去無法復原。",
    ],
  };
  return layout({
    title: "Cube 資源庫",
    user,
    active: "/cubes",
    pageModel,
    content: `
      ${pageHeader("Cube 資源庫", "初期僅匯入平台自製的第一方 Cube。")}
      ${flashBlock({ ok: ok ?? undefined, error: error ?? undefined })}
      <form method="post" action="/cubes/upload" enctype="multipart/form-data" class="card border border-base-300 bg-base-100">
        <div class="card-body gap-3">
          <h2 class="font-semibold">匯入官方 Cube</h2>
          <p class="text-xs text-base-content/60">上傳 zip，系統會檢查 manifest、entry、路徑與壓縮比，通過後立即發布。</p>
          <div class="flex flex-wrap items-center gap-3">
            <div class="min-w-0 flex-1">
              <input class="file-input file-input-bordered file-input-sm" type="file" name="package" accept=".zip" required />
            </div>
            <button class="btn btn-primary btn-sm shrink-0" type="submit">驗證並發布</button>
          </div>
          <p class="text-xs text-base-content/50">格式：cube.json + config.schema.json + dist/index.js</p>
        </div>
      </form>
      <div class="mt-5">
        ${table(["Cube", "類型", "版本", "狀態", "Checksum", "大小", ""], rows, "尚未匯入任何 Cube。")}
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
  const confirmText = `刪除 ${count} 個舊版？此動作無法復原，要恢復只能重新上傳或從市集下載。`;
  // 版型走 `ui.ts` 的 `panel()`（§4.6.1 的 L2）：外框、標題列、間距一次決定。
  // 原本這裡手寫 `card` ＋ `card-body gap-3` ＋ 自組標題列 —— 全站 44 處都這樣寫，
  // 「同一種卡片」的間距與標題樣式就是這樣一處一處漂走的。
  return panel({
    tone: "warning",
    className: "mt-5",
    title: "安全刪除舊版",
    description:
      "只會刪掉「沒有被任何平台／工作區綁定」而且「同一個 Cube 已經有更新的已發佈版本」的版本。綁定中的版本與每個 Cube 的最新版本都不會被選中；被安全下架、來不及更新到的那一版也不算。",
    actions: `<div class="text-right text-xs text-base-content/60">可刪 ${count} 個 · 釋放約 ${size} KB</div>`,
    body: `<details class="rounded-lg border border-base-300 bg-base-200 px-3 py-2 text-xs">
        <summary class="cursor-pointer text-base-content/70">檢視這 ${count} 個舊版</summary>
        <ul class="mt-2 max-h-60 space-y-1 overflow-y-auto font-mono text-[11px] text-base-content/60">
          ${plan.refs.map((ref) => `<li>${esc(ref)}</li>`).join("")}
        </ul>
      </details>
      <form method="post" action="/cubes/safe-delete" onsubmit="return confirm('${esc(confirmText)}')">
        <button class="btn btn-outline border-warning text-warning btn-sm" type="submit">刪除這 ${count} 個舊版</button>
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
    const label = options.label ?? "下載並安裝";
    const version = options.version ?? entry.version;
    const size = options.dense === false ? "btn-sm" : "btn-xs";
    return `<form method="post" action="/marketplace/${encodeURIComponent(entry.id)}/download" class="inline"${
      options.confirm ? ` onsubmit="return confirm('${esc(options.confirm)}')"` : ""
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
          <span class="font-mono text-[11px]">v${esc(item.version)}${current ? "（目前）" : ""}</span>
          ${
            current
              ? ""
              : downloadForm(entry, {
                  label: downgrade ? "降級安裝" : "安裝此版本",
                  version: item.version,
                  downgrade,
                  dense: options.dense,
                  confirm: downgrade
                    ? `v${item.version} 比目前安裝的版本舊，確定要降級嗎？`
                    : undefined,
                })
          }
        </div>`;
      })
      .join("");
    return `<details class="mt-1 w-full text-[11px] text-base-content/60">
      <summary class="cursor-pointer select-none">其他版本（${list.length}）</summary>
      <div class="mt-1">${rows}</div>
    </details>`;
  };

  /** 未綁定的安裝（工作區）提醒：管理員按更新不會代為更新別人的工作區。 */
  const workspaceNote = (state: InstalledCubeState): string =>
    state.workspaceInstalls > 0
      ? `<span class="text-[10px] text-base-content/40">另有 ${state.workspaceInstalls} 個未綁定的安裝</span>`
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
          ? `<div class="flex flex-wrap items-center justify-end gap-2">${badge("已安裝", "success")}</div>`
          : `<div class="flex flex-wrap items-center justify-end gap-2">${install()}</div>${picker}`;
      }
      if (state.boundVersion) {
        const bound = state.boundVersion;
        const cmp = compareVersions(entry.version, bound);
        const versionBadge = badge(`綁定中 v${esc(bound)}`, "success");
        if (cmp === 0) {
          return `<div class="flex flex-wrap items-center justify-end gap-2">${versionBadge}${workspaceNote(
            state,
          )}</div>${picker}`;
        }
        if (cmp !== null && cmp < 0) {
          return `<div class="flex flex-wrap items-center justify-end gap-2">${versionBadge}${badge(
            "市集較舊",
            "neutral",
          )}${workspaceNote(state)}</div>${picker}`;
        }
        return `<div class="flex flex-wrap items-center justify-end gap-2">${versionBadge}${install({
          label: "更新",
        })}${workspaceNote(state)}</div>${picker}`;
      }
      // 已下載、但平台還沒綁定：分清楚「已下載」與「綁定中」。
      const newest = state.versions[0];
      const hasLatest = state.versions.includes(entry.version);
      const newestCmp = compareVersions(entry.version, newest);
      const older = newestCmp !== null && newestCmp < 0;
      const action = hasLatest ? "" : older ? badge("市集較舊", "neutral") : install({ label: "更新" });
      return `<div class="flex flex-wrap items-center justify-end gap-2">${badge(
        `已下載 v${esc(newest)}（未綁定）`,
        "neutral",
      )}${action}<a class="link text-primary text-[11px]" href="/overview">去綁定</a></div>${picker}`;
    }

    if (kind === "slot") {
      const slotVersion = input.installedSlotVersions?.[entry.id];
      if (slotVersion === undefined) {
        return `<div class="flex flex-wrap items-center justify-end gap-2">${install()}</div>${picker}`;
      }
      const cmp = compareVersions(entry.version, slotVersion);
      const versionBadge = badge(`已安裝 v${esc(slotVersion)}`, "neutral");
      if (cmp === 0) {
        return `<div class="flex flex-wrap items-center justify-end gap-2">${versionBadge}</div>${picker}`;
      }
      if (cmp !== null && cmp < 0) {
        return `<div class="flex flex-wrap items-center justify-end gap-2">${versionBadge}${badge(
          "市集較舊",
          "neutral",
        )}</div>${picker}`;
      }
      return `<div class="flex flex-wrap items-center justify-end gap-2">${versionBadge}${install({
        label: "更新",
      })}</div>${picker}`;
    }

    // Skill / Assistant
    const state = input.resourceStates?.installed[entry.id];
    if (!state) {
      // 舊呼叫端沒帶版本狀態，或這筆是「有裝但沒有來源標記」的舊資料。
      return input.installedRefs?.includes(entry.id)
        ? `<div class="flex flex-wrap items-center justify-end gap-2">${badge("已安裝", "success")}</div>`
        : `<div class="flex flex-wrap items-center justify-end gap-2">${install()}</div>`;
    }
    const versionBadge = state.version
      ? badge(`已安裝 v${esc(state.version)}`, "neutral")
      : badge("已安裝（版本未記錄）", "neutral");
    if (state.modified) {
      // 分叉：市集不再提供更新，只能回資源自己的頁面還原。
      const href = kind === "skill" ? `/skills/${esc(state.id)}` : `/assistants/${esc(state.id)}`;
      return `<div class="flex flex-wrap items-center justify-end gap-2">${versionBadge}${badge(
        state.version ? `本機分支（分叉自 v${esc(state.version)}）` : "本機分支",
        "warning",
      )}<a class="link text-primary text-[11px]" href="${href}">管理</a></div>`;
    }
    const updateState = resourceUpdateState(state.version, entry.version);
    if (updateState === "latest") {
      // 已經最新：不給 update，但版本清單仍然要在（出事時可以自己裝回舊版）。
      return `<div class="flex flex-wrap items-center justify-end gap-2">${versionBadge}</div>${picker}`;
    }
    if (updateState === "downgrade") {
      return `<div class="flex flex-wrap items-center justify-end gap-2">${versionBadge}${badge(
        "市集較舊",
        "neutral",
      )}</div>${picker}`;
    }
    // 版本未記錄＝不知道有沒有被改過：照樣要確認一次（那是舊資料的特例）。
    const label = state.version === null ? "更新（需確認）" : "更新";
    const needsConfirm = state.version === null;
    return `<div class="flex flex-wrap items-center justify-end gap-2">${versionBadge}${install({
      label,
      downgrade: needsConfirm,
      confirm: needsConfirm ? "這筆資源的來源版本未記錄，更新會覆蓋目前的內容。要繼續嗎？" : undefined,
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
      entry.description && entry.description.length > 0 ? entry.description : "這個資源還沒有提供說明。";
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
    ? `<div class="mb-2 flex flex-wrap items-center gap-2" aria-label="進貨狀態">
    ${stateChip(null, "全部", entries.length)}
    ${stateChip("new", "新商品", stateCounts.get("new") ?? 0)}
    ${stateChip("update", "可更新", stateCounts.get("update") ?? 0)}
    ${stateChip("same", "已最新", stateCounts.get("same") ?? 0)}
  </div>`
    : "";

  const chips = `${stateChips}<div class="mb-4 flex flex-wrap items-center gap-2" aria-label="資源分類">
    ${chip(null, "All", stateFiltered.length)}
    ${types.map((type) => chip(type, marketplaceTypeName(type), counts.get(type) ?? 0)).join("")}
  </div>`;

  const emptyText =
    showState === "new"
      ? "沒有新商品：上線有的貨你的貨架上都已經有了。"
      : showState === "update"
        ? "沒有可更新的商品：貨架上的版本都是最新的。"
        : showState === "same"
          ? "沒有「已是最新」的條目。"
          : "市集目前沒有可下載的資源。";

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
      .join("、");
  /**
   * 卡片右下角那顆狀態（與 `actionFor()` 同一套判定），助手才答得出「裝了沒」。
   *
   * `version` 是市集這一版：綁定版跟它一樣時只寫「綁定在 db 插槽」，
   * 不然 facts 會變成「official.db.sqlite v1.4.0，平台綁定在 db 插槽，v1.4.0」
   * ——同一句話講兩次版本，模型也容易抄成兩個不同版本。
   */
  const cubeStateText = (id: string, version: string): string => {
    const state = input.cubeStates?.[id];
    if (!state || state.versions.length === 0) return "未下載";
    if (state.boundSlot) {
      return state.boundVersion === version
        ? `平台綁定在 ${state.boundSlot} 插槽`
        : `平台綁定在 ${state.boundSlot} 插槽的 v${state.boundVersion}`;
    }
    return `已下載 v${state.versions[0]}，未綁定`;
  };
  /** 卡片說明的開頭：整段太長會吃掉其他事實的額度。 */
  const shortDescription = (target: MarketplaceCubeEntry, max: number): string => {
    const text = (target.description ?? "").replace(/\s+/g, " ").trim();
    if (!text) return "這個資源沒有提供說明";
    if (text.length <= max) return text;
    // 盡量斷在句號／分號：prompt 裡冒出半句或半個括號，模型很容易補錯。
    const cut = text.slice(0, max);
    const stop = Math.max(cut.lastIndexOf("。"), cut.lastIndexOf("；"));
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
    .map(([id, state]) => `${state.boundSlot}＝${id.replace(/^official\./, "")} v${state.boundVersion}`);

  const facts = [
    `這是上線的市集（我向誰進貨）${available ? "" : "，目前沒有載入到清單"}；共 ${entries.length} 個條目，分 ${types.length} 類。`,
    input.cacheNote
      ? `這份清單來自暫存，不是剛抓的：${input.cacheNote}。畫面上有「重新抓取」可以現在重連上線。`
      : "",
    // 使用者常常是「篩選過的畫面」在問（截圖就是 ?type=db-cube），不講清楚他會覺得
    // 助手在講別的東西（「我只看到 MariaDB 跟 SQLite」）。
    `畫面目前${showState ? `只顯示「${SHOW_STATE_LABEL[showState]}」的` : ""}${filterType ? `只顯示 ${marketplaceTypeName(filterType)} 類` : "顯示全部類別"}的第 ${page} / ${pageCount} 頁（一頁 ${MARKETPLACE_PER_PAGE} 張卡）；其他條目要換頁或點分類 chip。`,
    "資料庫支援由 db 插槽決定：綁哪一顆就支援哪個資料庫；那是 App 用的庫，平台自己的 21 張表固定在 data/system.db。插槽只要求 db.provider，要有 DDL 與交易再另外提供 db.platform，不合格的版本在綁定頁就會被擋下。",
    ...databaseEntries.map(
      (entry) =>
        `Database 條目「${entry.name}」（${entry.id} v${entry.version}，${cubeStateText(entry.id, entry.version)}）：${shortDescription(entry, 150)}`,
    ),
    databaseEntries.length > 0
      ? `市集的 Database 類就只有上面 ${databaseEntries.length} 筆，沒有 MongoDB、PostgreSQL 之類的官方條目；要用其他資料庫得自己開發符合 db 插槽契約的 Cube，平台不綁定特定資料庫。`
      : "市集目前沒有 Database 類的條目。",
    otherTypes.length > 0
      ? `市集裡的條目（分類標籤 數量（名稱））：${otherTypes.map((type) => `${marketplaceTypeName(type)} ${counts.get(type)}（${namesOf(type)}）`).join("、")}。`
      : "",
    boundSlots.length > 0
      ? `平台目前已綁定的插槽：${boundSlots.join("、")}。`
      : "平台目前沒有任何插槽綁定（七個核心插槽要先在「我的貨架」安裝插槽定義，再去總覽選版本）。",
    "卡片右下角的按鈕：沒下載是「下載並安裝」；下載了但平台沒綁定是「已下載 vX（未綁定）」加一個「去綁定」；綁定中是「綁定中 vX」，市集有更新版時多一顆「更新」；插槽與 Skill／Assistant 是「已安裝 vX」。",
    "市集保留每個資源的舊版：卡片下方的「其他版本」可以指定安裝舊版（降級要先確認）。Cube 的「更新」會一起把**平台**上這個插槽的綁定換到新版；工作區的安裝不會跟著升。",
    "插槽定義要先在這一頁安裝，平台才有那個插槽的綁定頁，七大核心插槽必須先安裝才能把平台綁到就緒。",
    "Skill／Assistant 本機改過內容＝分叉：市集不再覆寫（卡片標「本機分支」、不給更新），要回官方版請到它自己的頁面按「還原官方版」，還原到分叉當時那一版。",
    "分類 chip 的順序固定（插槽 → 各類 Cube → Skill → Assistant），點 chip 會在網址加上 ?type=，可以直接分享或上一頁；一頁 9 張卡。點卡片上的名稱會開那一筆的詳細頁（完整說明、每個版本的大小與 checksum）。",
    listingStates
      ? `最上面那一排是「進貨狀態」：新商品 ${stateCounts.get("new") ?? 0} 筆、可更新 ${stateCounts.get("update") ?? 0} 筆、已最新 ${stateCounts.get("same") ?? 0} 筆。上線的貨拆成三階段傳（清單只有 id 與版本 → 明細 → 檔案），所以「新商品」與「可更新」這兩個檢視就是真正需要向上線要明細的那幾筆。`
      : "",
  ].filter((fact) => fact.length > 0);

  const uplineLabel = upline.cubeId
    ? `${upline.name ?? upline.cubeId}${upline.version ? ` v${upline.version}` : ""}`
    : null;
  const pageModel: PageModel = {
    path: marketUrl(),
    title: "市集",
    summary: uplineLabel
      ? `上線（${uplineLabel}）的市集：分類卡片列表，從上線下載 Cube、插槽定義、Skill 與 Assistant。自己有的貨在「我的貨架」。`
      : "上線的市集：分類卡片列表，從上線下載 Cube、插槽定義、Skill 與 Assistant。自己有的貨在「我的貨架」。",
    facts,
  };
  return layout({
    title: "市集",
    user,
    active: "/marketplace",
    pageModel,
    content: `
      ${pageHeader(
        "市集",
        uplineLabel
          ? `上線的市集：我向誰進貨。這台的上線是「${uplineLabel}」——清單與檔案都由它提供，Kernel 負責解壓、驗證與寫入；下載完會一併放上「我的貨架」。自己的貨（含官方基本貨與自己下載的 zip）在「我的貨架」，不在這裡。`
          : "上線的市集：我向誰進貨。清單與檔案都由上線插槽綁的那顆 Cube 提供，Kernel 負責解壓、驗證與寫入；下載完會一併放上「我的貨架」。自己的貨（含官方基本貨與自己下載的 zip）在「我的貨架」，不在這裡。",
      )}
      ${flashBlock({ ok: ok ?? undefined, error: error ?? undefined })}
      ${
        input.cacheNote
          ? `<div class="mb-4 alert alert-info text-sm">
               <span>${esc(input.cacheNote)}。<a class="link" href="/marketplace?refresh=1">重新抓取</a></span>
             </div>`
          : ""
      }
      ${
        available
          ? ""
          : `<div class="mb-4 rounded-xl border border-dashed border-base-300 bg-base-100 p-6 text-sm text-base-content/60">
               ${
                 !upline.cubeId
                   ? `這台沒有上線，所以沒有市集可以逛——出貨給下線是另一件事（<code>marketplace</code> 插槽＋我的貨架）。要向上線進貨，先到 <a class="link" href="/bindings/upline">上線插槽</a> 綁一顆市集 Cube（官方那顆叫「HTTP 上線」）；自己手上的 zip 請到「我的貨架」匯入安裝。`
                   : `上線（<span class="font-mono">${esc(uplineLabel ?? "")}</span>）目前拿不到清單${error ? "，原因見上方提示" : "：先確認 <a class=\"link\" href=\"/bindings/upline?tab=config\">上線的設定</a> 填好了（位址、金鑰），細節在伺服器 log"}。上線也可以換一顆：<a class="link" href="/bindings/upline">上線插槽</a>。`
               }
             </div>`
      }
      ${
        input.selfReferential
          ? `<div class="mb-4 alert alert-info text-sm">
               <span>上線跟自己市集（<code>marketplace</code> 插槽）綁的是**同一份安裝** —— 這頁列出的其實就是你自己的貨架，不是別台機器人的貨。要真的「向上線進貨」，請到 <a class="link" href="/bindings/upline">上線插槽</a> 換一顆指向別處的 Cube。</span>
             </div>`
          : ""
      }
      <div class="mb-4 alert alert-warning">
        <span>⚠️ 這些資源尚未經過沙盒測試，請確認來源安全</span>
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
  const backLink = `<a class="link text-sm" href="/marketplace">← 回市集</a>`;

  const facts = entry
    ? [
        `這是市集裡單一商品的詳細頁：${entry.name}（${entry.id}，v${entry.version}，${marketplaceTypeName(entry.type)}）。`,
        entry.description ? `說明：${entry.description.replace(/\s+/g, " ").trim().slice(0, 400)}` : "這個商品沒有提供說明。",
        `目前裝的是：${installedVersionOfEntry(entry) ? `v${installedVersionOfEntry(entry)}` : "還沒安裝"}。`,
        `市集保留了 ${entryVersions(entry).length} 個版本；每一版都有大小與 checksum，可以在下面直接指定要裝哪一版（降級要先確認）。`,
        "這一頁只向上線要這一筆的明細（不在清單裡的那些欄位）；按「下載並安裝」才會去抓 zip。",
        "下載完會一併放上「我的貨架」，Cube 的更新會把平台的插槽綁定一起換到新版。",
        uplineLabel ? `貨的來源是上線「${uplineLabel}」。` : "",
      ].filter((fact) => fact.length > 0)
    : [
        `找不到這個市集商品${input.missingId ? `（${input.missingId}）` : ""}。`,
        input.available
          ? "上線目前有回應，但清單裡沒有這一筆：可能已經下架，或它含授權、這一台沒有取貨權。"
          : "這台現在沒有載入到上線的市集：先確認「上線插槽」綁了哪一顆 Cube，以及它的設定（位址、金鑰）。",
      ];

  const pageModel: PageModel = {
    path: entry ? `/marketplace/${entry.id}` : "/marketplace",
    title: entry ? entry.name : "找不到商品",
    summary: entry
      ? `市集商品「${entry.name}」（${entry.id}）的詳細資料：完整說明、每個版本的大小與 checksum、安裝與更新。`
      : "市集裡找不到這個商品的原因與下一步。",
    facts,
  };

  if (!entry) {
    const message = input.available
      ? `上線沒有 ${input.missingId ?? "這一筆"}：可能已經下架，或它含授權、這一台沒有取貨權。`
      : "這台沒有載入到上線的市集（沒綁上線插槽，或上線現在連不上）。";
    return layout({
      title: "找不到商品",
      user: input.user,
      active: "/marketplace",
      pageModel,
      content: `
        ${flashBlock({ ok: input.ok ?? undefined, error: input.error ?? undefined })}
        ${pageHeader("找不到商品", message, backLink)}
        <div class="rounded-xl border border-dashed border-base-300 bg-base-100 p-8 text-sm text-base-content/60">
          <p>${esc(message)}</p>
          <p class="mt-3">
            <a class="link" href="/marketplace?refresh=1">重新抓取上線的清單</a>
            ${input.available ? "" : `，或到 <a class="link" href="/bindings/upline">上線插槽</a> 確認綁定與設定`}。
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
      <td class="font-mono text-xs">v${esc(item.version)}${isCurrent ? "（最新）" : ""}${
        isInstalled ? "（已安裝）" : ""
      }</td>
      <td class="text-xs">${item.sizeBytes === undefined ? "—" : esc(formatBytes(item.sizeBytes))}</td>
      <td class="font-mono text-[10px] break-all">${
        item.checksum ? `<span title="${esc(item.checksum)}">${esc(item.checksum.slice(0, 20))}…</span>` : "—"
      }</td>
      <td class="text-right">${
        isInstalled ? `<span class="text-xs text-base-content/40">目前安裝</span>` : downloadForm(entry, { version: item.version, dense: false })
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
          ? `<div class="mb-4 alert alert-info text-sm"><span>${esc(input.cacheNote)}。<a class="link" href="/marketplace?refresh=1">重新抓取</a></span></div>`
          : ""
      }
      ${pageHeader(entry.name, entry.description ? "從上線的市集下載與更新這一筆。" : "這個商品沒有提供說明。", `<div class="flex flex-wrap items-center gap-2">${backLink}${actionFor(entry, { dense: false })}</div>`, entry.nameEn)}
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
                    ? badge(`已安裝 v${installed}`, "success")
                    : badge("未安裝", "warning")
                }
                ${
                  input.localVersion
                    ? badge(
                        input.localVersion === entry.version
                          ? `貨架上有 v${input.localVersion}`
                          : `貨架上有 v${input.localVersion}（較新/舊）`,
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
                  : `<p class="mt-3 text-sm text-base-content/50">這個商品沒有提供說明。</p>`
              }
            </div>
          </div>
        </section>
        <section class="card border border-base-300 bg-base-100 p-5">
          <h2 class="text-sm font-semibold">這一筆的資料</h2>
          <dl class="mt-2">
            ${infoRow("識別碼", `<span class="font-mono text-xs">${esc(entry.id)}</span>`)}
            ${infoRow("類型", `${esc(marketplaceTypeName(entry.type))}（<span class="font-mono text-xs">${esc(kind)}</span>）`)}
            ${infoRow("目前版本", `<span class="font-mono text-xs">v${esc(entry.version)}</span>`)}
            ${infoRow("大小", bytes === undefined ? "—" : esc(formatBytes(bytes)))}
            ${infoRow(
              "校驗碼",
              checksum
                ? `<span class="font-mono text-[10px] break-all">${esc(checksum)}</span>`
                : "上線沒有提供 checksum（內容只靠 TLS 背書）",
            )}
            ${infoRow(
              "授權",
              entitlement
                ? entitlement.redistributable
                  ? "可轉發（會跟著 zip 一起到下一手）"
                  : "僅自用：這一台下載後不能再轉給下線"
                : "未宣告（視為可自由轉發）",
            )}
            ${infoRow("來源", uplineLabel ? esc(uplineLabel) : "—")}
          </dl>
          ${
            checksum
              ? ""
              : `<p class="mt-3 text-xs text-base-content/50">沒有 checksum 不影響安裝，但下載後平台只能驗 manifest 與 schema。</p>`
          }
        </section>
      </div>
      <section class="mt-4">
        <div class="mb-2 flex flex-wrap items-end justify-between gap-2">
          <h2 class="text-sm font-semibold">版本（${versions.length}）</h2>
          <span class="text-xs text-base-content/50">市集保留舊版是「出事時裝回去」的路，不是平台自己的回滾功能。</span>
        </div>
        ${table(["版本", "大小", "校驗碼", ""], versionRows, "上線沒有列出任何版本（這一筆只能用目前版本安裝）。")}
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
 * 摘要只講身上的基本插槽；擴充排（`place: "rack"`）另外算，不稀釋「x / 6」也不
 * 影響「全部就緒」—— 開發插槽壞掉不影響核心插槽，只是自己那張卡轉紅。
 */
function robotBlock(statuses: SlotStatus[]): string {
  // 「身體」＝核心插槽（`core: true`）：就緒判定看的是它，不是 `place`。
  // `place` 只管畫面分組（頭／身體／下方開發插槽），兩件事刻意分開。
  const body = statuses.filter((slot) => slot.core);
  const rack = statuses.filter((slot) => slot.place === "dev");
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
      ? `<span class="inline-flex items-center gap-1.5 text-success">${dot("bg-success")}核心插槽全部就緒，機器人正常執行中</span>`
      : `<span class="inline-flex items-center gap-1.5 text-base-content/60">${dot("bg-base-300")}已綁定 ${esc(bound)} / ${esc(bindable)}</span>`,
    pending > 0 ? `<span class="text-warning">待設定 ${esc(pending)}</span>` : "",
    broken > 0 ? `<span class="text-error">異常 ${esc(broken)}</span>` : "",
    rackBroken > 0 ? `<span class="text-error">開發插槽異常 ${esc(rackBroken)}</span>` : "",
    updatable > 0 ? `<span class="text-info">可更新 ${esc(updatable)}</span>` : "",
    `<span class="text-base-content/50">點頭或身體開插槽清單，或點下方的開發插槽</span>`,
  ]
    .filter(Boolean)
    .join(`<span class="text-base-content/30"> · </span>`);

  const legend = [
    ["bg-success", "就緒"],
    ["bg-warning", "待設定"],
    ["bg-error", "異常"],
    ["border border-base-300", "未綁定"],
    ["bg-info", "有新版可更新"],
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
      頭是 Agent（<span class="font-mono">agent</span> 調度＋<span class="font-mono">ai</span> 推理），
      身體是平台插槽（<span class="font-mono">policy</span>／<span class="font-mono">schedule</span>／
      <span class="font-mono">embedding</span>／<span class="font-mono">systemone</span>，外加選配的稽核與上下線）；
      下方是開發插槽，給 cube 與擁有者 App 用，壞掉不影響平台執行。
      借上線的只有 <span class="font-mono">ai</span>／<span class="font-mono">agent</span>／
      <span class="font-mono">systemone</span>；
      <a class="link text-primary" href="/skills">技能</a>與
      <a class="link text-primary" href="/assistants">助手</a>在左側選單。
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
  const rackSlots = (statuses ?? []).filter((slot) => slot.place === "dev");

  /*
   * 這一頁的資料，一份給畫面、一份給右側助手（`PageModel`）。
   *
   * 助手原本只知道「你在 /overview」，問「機器人是做什麼用的」時它看不到頁面，
   * 只能判定超範圍而婉拒。這裡把機器人＝插槽狀態圖、顏色與眼睛的意義、六顆核心、
   * 兩個頁籤的差別寫成事實，問什麼都有依據。
   */
  const facts = [
    "這一頁叫「總覽」，是系統管理員登入後的首頁：上面是這一顆機器人的數字與資料庫狀態，下面是機器人圖與插槽列表。",
    "機器人只有兩個入口：頭是 Agent（agent 調度＋agent ai 推理兩顆插槽），身體是平台插槽（policy、schedule、embedding、systemone 四顆核心，加上選配的 audit、upline、downstream、marketplace）。點頭或身體會開那一組的插槽清單，清單裡點一列再進到那一插槽自己的綁定與設定頁；機器人下方的開發插槽（auth、db、store、coder）直接列出來，點 chip 就進那一插槽的頁面。",
    "顏色代表狀態：綠＝就緒、橘＝待設定、紅＝異常、灰＝未綁定。頭與身體的顏色取那一組**核心插槽**裡最差的一個（選配插槽沒綁是正常狀態，不影響顏色）。藍色只是入口右上角的小角標，代表「這一組有插槽的 Cube 有新版可更新」，不是第五種狀態。",
    "眼睛是全部核心插槽的總狀態，全綠才代表機器人正常執行中；選配插槽（平台群組裡的 audit、upline、downstream、marketplace）與下方的開發插槽異常都不影響眼睛。",
    "機器人身上沒有手腳插槽了：肢體只是裝飾。agent 與 ai 是全平台唯一給 agent 用的兩顆（調度與推理）；embedding 與 systemone 在平台群組裡，兩層都能用（systemone 是決策模型，只回機率、不生成文字）。ai、agent、systemone 三顆可以借上線的（source: upline），其餘不行。技能與助手在左側選單。",
    "這一頁決定每一顆插槽要用哪個 Cube；沒有工作區覆寫這一層了（單節點）。頁面上沒有任何綁定表單，只有「有新版可更新」的橫幅能一鍵全部更新（更新會沿用目前的設定與金鑰）。",
    "「插槽狀態」表格可以在這裡直接跳去任何一個插槽：狀態欄寫的是解析後實際生效的安裝，右邊那顆連到 /bindings/<插槽>。",
    "上方兩個頁籤：機器人＝這一頁，看綁定狀態；骨架（/skeleton）＝插槽定義本身，看有哪些插槽、各自的定義版本，沒有狀態色。",
    `目前核心插槽已綁定 ${bodySlots.filter((slot) => slot.bound).length} / ${bodySlots.length}，開發插槽 ${rackSlots.length} 個。`,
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
          <button class="btn btn-outline btn-xs" type="submit">更新這個插槽</button>
        </form>
      </li>`;
    })
    .join("");
  // 藍＝有新版可更新（平台規劃書 §5.1）：跟狀態色分開，橘紅留給「待設定／異常」。
  return `<div class="card mb-5 border border-info bg-base-100">
    <div class="card-body gap-3">
      <div class="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 class="font-semibold">有 ${updates.length} 個插槽可以更新版本</h2>
          <p class="mt-1 text-xs text-base-content/60">
            資源庫裡有比目前綁定更新的已發佈版本。更新會沿用目前的設定與金鑰（不會清空），
            更新前仍會跑一次契約驗證；失敗就保留原本的綁定。
          </p>
        </div>
        ${
          updatable.length > 0
            ? `<form method="post" action="/bindings/update">
                 <button class="btn btn-primary btn-sm" type="submit">全部更新（${updatable.length}）</button>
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
  if (state === "error") return status?.error ?? "這個插槽現在有問題。";
  if (state === "warn") {
    return `已綁定${boundTo ? ` ${boundTo}` : ""}，但這個插槽的必填設定還沒填完。`;
  }
  if (state === "ok") {
    return `已就緒${boundTo ? `：綁定 ${boundTo}` : ""}，這個插槽現在可以正常使用。`;
  }
  return "還沒綁定。從下面選一顆 Cube，平台會在儲存前先驗證契約。";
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
        }">${esc(item.label)}</a>`;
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
              this.status = '先填 API 端點，再抓取模型';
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
              if (!models.length) throw new Error('端點沒有回報任何模型');
              this.apply(models);
              this.status = '端點回報 ' + models.length + ' 個模型；選一個，或按下面的「改為手動輸入」自己打。';
            } catch (error) {
              this.failed = true;
              this.status = (error && error.message) || '抓取失敗';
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
              option.textContent = values[index] + (missing && values[index] === current ? '（目前值，不在清單中）' : '');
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
        <h2 class="font-semibold">Cube 設定</h2>
        <p class="text-xs text-base-content/60">這個插槽的設定由綁定的 Cube 決定；存檔前會再做一次契約驗證。</p>
      </div>
      <label class="form-control">
        <span class="label-text">設定 JSON</span>
        <textarea class="textarea textarea-bordered w-full font-mono text-xs" name="config" rows="10" spellcheck="false">${esc(JSON.stringify(input.config, null, 2))}</textarea>
      </label>
      <div class="flex items-center gap-2">
        <button class="btn btn-primary btn-sm" type="submit">儲存設定</button>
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
function dbSlotNote(slot: string): string {
  if (slot !== "db") return "";
  return `<div class="alert alert-info items-start text-sm">
    <div>
      <div class="font-semibold">這個插槽是 App 的資料庫，不是平台自己的</div>
      <p class="mt-1 text-xs">平台自己的資料固定存在 <span class="font-mono">data/system.db</span>，路徑不可改綁，這裡怎麼填都不影響它。
      存檔只是把這組連線參數交給那顆 db-cube，讓需要資料庫的 App（例如資料庫版稽核）用這個庫 —— 平台不代建、不託管，也不會把任何資料搬進去。</p>
    </div>
  </div>`;
}

function schemaConfigCard(input: {
  slot: string;
  doc: ConfigSchemaDoc;
  values: Record<string, unknown>;
  presentSecrets: string[];
  configErrors: string[];
  probe?: SlotProbeView | null;
  /** cube 有沒有實作 `probe()`（沒有的話不畫「測試連線」鈕）。 */
  canTest?: boolean;
  /**
   * 這顆 cube 有沒有決策能力（`systemone.decide`）。
   *
   * 有的話畫的是「測試決策模型」—— 它會開對話框、跑三種題型與速度測試；
   * 決策模型不適合用一次性的 `probe()`（理由見 `services/decision-test.ts`）。
   */
  canDecisionTest?: boolean;
  /**
   * 這顆 cube 有沒有宣告 `ai.provider`（AI 插槽要求的 API）。
   *
   * 有的話畫的是「測試 AI 模型」—— 量首字延遲與生成速度，太慢就說不建議用。
   * `probe()` 只送 `max_tokens: 1`，量不到「等第一個字要多久」（理由見
   * `services/ai-test.ts`）。
   */
  canAiTest?: boolean;
  /** 這顆 AI Cube 有 `capabilities()`：儲存前必須先完成能力偵測。 */
  canCapabilityTest?: boolean;
  locks?: Map<string, { value: unknown; lockedAt: number }>;
}): string {
  const errors = input.configErrors;
  const errorsBlock =
    errors.length === 0
      ? ""
      : `<div class="alert alert-error items-start text-sm" role="alert">
          <div>
            <p class="font-semibold">有 ${errors.length} 項要修正，這次沒有存進去：</p>
            <ul class="mt-1 list-inside list-disc text-xs">
              ${errors.map((item) => `<li>${esc(item)}</li>`).join("")}
            </ul>
          </div>
        </div>`;

  // 「測試連線」是同一個 <form> 的第二顆送出鈕（`formaction`），沒有 JavaScript
  // 也能用；它送出的欄位跟存檔完全一樣 —— 測到的就是等一下會存的那一組值。
  //
  // 決策模型與 AI 插槽換成另一顆鈕：它們要跑幾次請求並在對話框裡逐步顯示（純 CPU
  // 的模型每題可能十幾秒、慢的 AI 模型光暖機也要十幾秒），一次性的 `probe()` 撐不
  // 起這種進度。三顆不並存 —— 模型測試已經涵蓋「端點通不通」，多一顆只會讓人不知
  // 道該按哪個。
  const testButton = input.canAiTest
    ? `<button id="${AI_TEST_BUTTON_ID}" class="btn btn-outline btn-sm" type="button">測試 AI 模型</button>
        <span class="text-xs text-base-content/50">用表單上的值量暖機、推理能力、速度與品質（基礎 6 題，可再深入 5 題）；${
          input.canCapabilityTest ? "測完才能儲存" : "不會儲存"
        }。</span>`
    : input.canDecisionTest
      ? `<button id="${DECISION_TEST_BUTTON_ID}" class="btn btn-outline btn-sm" type="button">測試決策模型</button>
        <span class="text-xs text-base-content/50">用表單上的值跑暖機＋是非／選項／評分各一題，量速度並判斷適不適合；不會儲存。</span>`
      : input.canTest
        ? `<button class="btn btn-ghost btn-sm" type="submit" formaction="/bindings/${esc(input.slot)}/test">測試連線</button>
        <span class="text-xs text-base-content/50">測試用表單上的值真的連一次，不會儲存。</span>`
        : `<span class="text-xs text-base-content/50">這顆 Cube 沒有提供連線測試；存檔後會自動做一次契約驗證。</span>`;

  const savedProfile =
    input.canCapabilityTest && input.values._capabilities && typeof input.values._capabilities === "object"
      ? (input.values._capabilities as Record<string, unknown>)
      : null;
  const profileJson = savedProfile ? JSON.stringify(savedProfile) : "";
  const summary = Array.isArray(savedProfile?.summary)
    ? savedProfile.summary.map(String).filter(Boolean)
    : [];
  const probedAt = Number(savedProfile?.probedAt) || 0;
  // 看圖能力是**平台量**的（品質步驟的看圖題），存在 profile 的 platform.vision 底下：
  // Cube 自己不知道這件事，所以只能在這裡補一行，不能塞進它的 summary。
  const visionRaw =
    savedProfile?.platform && typeof savedProfile.platform === "object"
      ? (savedProfile.platform as Record<string, unknown>).vision
      : undefined;
  const visionText =
    visionRaw === "ok"
      ? "👁 看得懂圖片"
      : visionRaw === "wrong"
        ? "👁 看得到圖片，但答錯"
        : visionRaw === "unsupported"
          ? "👁 不支援圖片（端點不收圖）"
          : "";
  const capabilityCard = input.canCapabilityTest
    ? `<div class="card mb-3 max-w-2xl border border-base-300 bg-base-100">
        <div class="card-body gap-2">
          <div class="flex items-center justify-between gap-3">
            <h3 class="font-semibold">模型能力</h3>
            <span class="text-xs text-base-content/50">${
              probedAt ? `上次偵測：${esc(new Date(probedAt).toLocaleString("zh-TW", { hour12: false }))}` : "尚未偵測"
            }</span>
          </div>
          ${
            summary.length > 0
              ? `<ul class="list-inside list-disc text-xs text-base-content/70">${summary
                  .map((line) => `<li>${esc(line)}</li>`)
                  .join("")}</ul>`
              : `<p class="text-xs text-base-content/60">還沒有這顆模型的測試結果。按下面的「測試 AI 模型」完成後才能儲存。</p>`
          }
          ${
            visionText
              ? `<p class="text-xs font-medium text-base-content/80" data-vision>${esc(visionText)}</p>`
              : ""
          }
          <p class="text-xs text-base-content/50">換了端點或模型就要重新偵測；助手只選「無／低／中／高」，實際怎麼對應由這裡的結果決定。</p>
        </div>
      </div>`
    : "";

  return `${immutableLocksCard({
    doc: input.doc,
    locks: input.locks ?? new Map(),
    slot: input.slot,
  })}${capabilityCard}<form method="post" action="/bindings/${esc(input.slot)}/settings" class="card max-w-2xl border border-base-300 bg-base-100"
    ${input.canCapabilityTest ? 'data-requires-capability="1"' : ""}>
    <div class="card-body gap-5">
      <div>
        <h2 class="font-semibold">${esc(input.doc.title || "Cube 設定")}</h2>
        <p class="text-xs text-base-content/60">${esc(
          // 標題與說明都來自 cube 的 schema：只有它知道這些值會被拿到哪裡用。
          input.doc.description ||
            "欄位由這顆 Cube 的 config.schema.json 決定；存檔前會用同一份 schema 驗一次。",
        )}</p>
      </div>
      ${errorsBlock}
      ${dbSlotNote(input.slot)}
      ${probeBlock(input.slot, input.probe ?? null)}
      ${configFormFields({
        doc: input.doc,
        values: input.values,
        presentSecrets: input.presentSecrets,
        optionsEndpoint: `/bindings/${input.slot}/config/options`,
        locks: input.locks,
      })}
      <div class="flex flex-wrap items-center gap-3 border-t border-base-300 pt-4">
        <button id="slot-save" class="btn btn-primary btn-sm" type="submit"
          ${input.canCapabilityTest && !savedProfile ? "disabled" : ""}>儲存設定</button>
        ${testButton}
        <input type="hidden" name="_capabilities" value="${esc(profileJson)}" />
        ${
          // 這行一開始是空的、由 AI_TEST_BOOT 依「有沒有測過」填字：
          // 沒測過＝「請先按測試」；測過又改了設定＝「要重新測試」。只在這裡寫死一句，
          // 第二種情況就永遠看不到解釋（儲存鈕變灰但不知道為什麼）。
          input.canCapabilityTest ? `<span class="hidden text-xs text-warning" data-capability-lock></span>` : ""
        }
      </div>
    </div>
  </form>
  ${OPTION_PICKER_BOOT}`;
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
      <p class="font-semibold">${probe.ok ? "連線成功" : "測試沒有通過"}</p>
      <p class="mt-1 text-xs">${esc(probe.message)}</p>
      ${details}
      ${followUp}
    </div>
  </div>`;
}

/** 開發者政策的一個選項（三選一，不要兩個 checkbox：會出現「兩個都勾」）。 */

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
  /** cube 有沒有實作 `probe()`（畫「測試連線」鈕用）。 */
  canTest?: boolean;
  /**
   * 這顆 cube 有沒有決策能力（`systemone.decide`）：有的話設定頁畫的是「測試決策
   * 模型」與它的對話框，不是一次性的「測試連線」。
   */
  canDecisionTest?: boolean;
  /**
   * 這顆 cube 有沒有 `ai.provider` 能力：有的話設定頁畫的是「測試 AI 模型」與它
   * 的對話框（量首字延遲與生成速度），不是一次性的「測試連線」。
   */
  canAiTest?: boolean;
  /** 這顆 AI Cube 有 `capabilities()`：儲存前必須先完成能力偵測。 */
  canCapabilityTest?: boolean;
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
    state === "ok" ? "就緒" : state === "warn" ? "待設定" : state === "error" ? "異常" : "未綁定",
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
        offShelf ? "目前綁定，不在貨架上" : "",
        missing.length > 0
          ? `需先${missing.some((item) => !item.installed) ? "安裝／綁定" : "綁定"} ${missing
              .map((item) => item.slot)
              .join("、")}`
          : "",
        missingApis.length > 0 ? `缺少插槽要求的 API ${missingApis.join("、")}` : "",
      ].filter(Boolean);
      const note = notes.length > 0 ? `（${notes.join("；")}）` : "";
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
            <div class="font-semibold">有些版本現在不能選用</div>
            <ul class="mt-1 list-disc pl-5 text-xs">
              ${blockedVersions
                .map((version) => {
                  const reasons = [
                    ...missingFor(version).map((item) =>
                      item.installed
                        ? `需要 <a class="link" href="/bindings/${esc(item.slot)}?tab=bind">${esc(slotLabel(item.slot))}</a> 先有綁定`
                        : `需要先到「我的貨架」安裝 <span class="font-mono">${esc(item.slot)}</span> 插槽（平台還沒有這個插槽定義）`,
                    ),
                    ...missingApisFor(version).map(
                      (api) => `沒有提供插槽要求的 API <span class="font-mono">${esc(api)}</span>`,
                    ),
                  ];
                  return `<li>${esc(version.name)} · ${esc(version.version)}：${reasons.join("；")}</li>`;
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
            綁定只列〈我的貨架〉上的商品；有 ${input.shelfHidden} 個已安裝版本不在貨架上，這裡沒有列出來。
            <a class="link" href="/shelf">到我的貨架</a>把同一版上架後就能選。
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
            <div class="font-semibold">有新版本 ${esc(update.toVersion)}（目前 ${esc(update.fromVersion)}）</div>
            <p class="mt-1 text-xs">${esc(update.blockedReason)}。</p>
          </div>
        </div>`
      : // 可一鍵更新＝藍（跟綁定頁的藍框同一件事）；被阻擋的（`db`）留橘，因為
        // 它換的是 App 的資料庫、要人看一眼，那是「注意」不是「有新版」。
        `<div class="alert alert-info">
          <div class="w-full">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div class="font-semibold">有新版本 ${esc(update.toVersion)}（目前 ${esc(update.fromVersion)}）</div>
                <p class="mt-1 text-xs">更新會沿用現在的設定與金鑰，不需要重新填；更新前仍會驗證契約。</p>
              </div>
              <form method="post" action="/bindings/update">
                <input type="hidden" name="slot" value="${esc(update.slot)}" />
                <button class="btn btn-outline btn-sm" type="submit">更新到 ${esc(update.toVersion)}</button>
              </form>
            </div>
          </div>
        </div>`;

  const bindCard = `<div class="card max-w-2xl border border-base-300 bg-base-100">
    <div class="card-body gap-4">
      <div class="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div class="text-xs uppercase tracking-wide text-base-content/50">目前綁定</div>
          <div class="mt-1 font-semibold">
            ${esc(installation ? `${installation.version.name} · ${installation.version.version}` : "尚未綁定")}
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
          ? `<div class="alert alert-warning"><span>資源庫裡沒有已發布的 ${esc(
              typeNames[def.cubeType] ?? def.cubeType,
            )} 版本，請先到 <a class="link" href="/cubes">Cube 管理</a>匯入並發布。</span></div>`
          : ""
      }

      ${blockedAlert}
      ${shelfAlert}

      <form method="post" action="/bindings/${esc(def.key)}" class="flex flex-col gap-3">
        <label class="form-control">
          <span class="label-text">要使用哪個 Cube？</span>
          <select class="select select-bordered" name="versionId">
            <option value="">— 不使用任何 Cube（解除綁定）—</option>
            ${options}
          </select>
          ${
            slotNeeds.length > 0
              ? `<span class="mt-1 text-xs text-base-content/50">這個插槽要求 <span class="font-mono">${esc(
                  slotNeeds.map((need) => `${need.capability}@${need.version}`).join("、"),
                )}</span>；沒有提供這些 API 的版本不能選。</span>`
              : ""
          }
        </label>


        <div class="flex flex-wrap gap-2">
          <button class="btn btn-primary btn-sm" type="submit">儲存並驗證契約</button>
          <a class="btn btn-ghost btn-sm" href="/overview">取消</a>
        </div>
      </form>

      ${
        // 選配插槽可以整個移除定義（核心插槽不行：平台自己的執行流程還要用）。
        def.core
          ? ""
          : `<div class="border-t border-base-300 pt-3">
               <div class="flex flex-wrap items-center justify-between gap-2">
                 <p class="text-xs text-base-content/50">
                   選配插槽：不再需要時可以移除它的定義（還有綁定時會先擋下來）。
                 </p>
                 <form method="post" action="/skeleton/slots/${esc(def.key)}/delete" class="inline">
                   <button class="btn btn-error btn-outline btn-xs" type="submit">移除插槽</button>
                 </form>
               </div>
             </div>`
      }

      <p class="border-t border-base-300 pt-3 text-xs text-base-content/50">
        ${esc("這顆 Cube 還有參數要填時，到「設定」頁籤調整。")}
      </p>
    </div>
  </div>`;

  const configCard = !installation
    ? `<div class="card max-w-2xl border border-base-300 bg-base-100">
        <div class="card-body gap-3">
          <p class="text-sm">先在「綁定與版本」頁籤選一個版本，設定畫面才會出現。</p>
          <p class="text-xs text-base-content/50">設定屬於某一個已綁定的安裝；沒有安裝就沒有東西可以存。</p>
          <a class="btn btn-ghost btn-sm self-start" href="/bindings/${esc(def.key)}?tab=bind">前往綁定與版本</a>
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
            canDecisionTest: input.canDecisionTest,
            canAiTest: input.canAiTest,
            canCapabilityTest: input.canCapabilityTest,
            locks: input.locks,
          })
        : `${jsonConfigCard({ slot: def.key, config })}${
            // schema 讀不到時一定要說原因；否則「沒有表單」會被誤認為這顆 Cube 本來就這樣。
            input.schemaError
              ? `<div class="alert alert-warning mt-3 max-w-2xl text-sm">
                  <div>
                    <div class="font-semibold">讀不到這顆 Cube 的設定表單</div>
                    <p class="mt-1 text-xs">${esc(input.schemaError)}</p>
                    <p class="mt-1 text-xs opacity-80">上面先用 JSON 擋著；把版本重新匯入（Cube 管理）後，這裡就會變成欄位表。</p>
                  </div>
                </div>`
              : ""
          }`;

  // 插槽自己的資料頁（例：稽核紀錄）：有幾條就幾顆，都在標題列右側。
  // 這與擴充排 chip 裡那一組是同一份 `extraLinks` —— 同一個定義，兩個入口。
  const extraActions = def.extraLinks
    .map((link) => `<a class="btn btn-outline btn-sm" href="${esc(link.href)}">${esc(link.label)}</a>`)
    .join("");

  const pageModel: PageModel = {
    path: `/bindings/${def.key}${tab === "config" ? "?tab=config" : ""}`,
    title: def.name,
    summary: `${def.name} 插槽（${def.key}）自己的頁面：一個分頁選綁哪個 Cube 版本，另一個分頁改那顆 Cube 的設定與金鑰。`,
    facts: [
      `這是「${def.name}」插槽的頁面（key ${def.key}），型別 ${def.cubeType}，${def.core ? "屬於核心插槽，沒綁定平台就不算就緒" : "是選配插槽，沒綁定不影響平台執行"}。`,
      `目前狀態：${state === "ok" ? "就緒" : state === "warn" ? "待設定（綁了但設定不完整）" : state === "error" ? "異常（看頁面上的錯誤訊息）" : "未綁定"}。`,
      "兩個分頁：綁定＝從已發布的版本裡挑一個，並可選「繼承平台綁定」；設定＝改那顆 Cube 的設定 JSON／欄位表，AI 插槽還有 API Key。",
      "綁定分頁的版本選項如果是灰色，滑過去會寫缺哪個插槽或哪個 API；那是契約要求，不是壞掉。",
      // 模型測試的插槽沒有「測試連線」鈕（同一顆按鈕被模型測試取代），這一句要
      // 跟著條件寫，否則畫面上會說有一顆不存在的按鈕。
      ...(input.canAiTest
        ? [
            "「測試 AI 模型」會用表單上的值真的送一輪請求：暖機、推理能力、首字延遲、生成速度，再跑品質題（先 6 題基礎，可按「繼續深入測試」再加 5 題程式／繪圖／看圖）。跳出對話框顯示目前測到哪一步與已花時間；首字太慢、每秒 token 太少或品質太低都會說明原因。測試不會儲存，按存檔才寫入能力結果。",
          ]
        : input.canTest
          ? ["按「測試連線」會用目前（含未存檔）的設定真的打一次，AI 插槽測試會記在用量裡。"]
          : []),
      ...(input.canDecisionTest && !input.canAiTest
        ? [
            "決策模型插槽的「測試決策模型」會用表單上的值真跑暖機＋是非／選項／評分各一題：跳出對話框顯示目前測到哪一步與已花時間，量三題耗時，中位數太慢就判定這個模型不適合。測試不會儲存，也不佔用 AI 的額度。",
          ]
        : []),
      "存檔是立即生效的，不需要重啟平台。",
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
        <a class="link text-primary text-xs" href="/overview">← 總覽</a>
      </div>
      ${flashBlock({ ok: ok ?? undefined, error: error ?? undefined, warn: warn ?? undefined })}
      ${slotTabs(tab, def.key)}
      ${tab === "bind" ? bindCard : configCard}
      ${tab === "config" && input.canAiTest ? aiTestDialog(def.key, input.canCapabilityTest) + AI_TEST_BOOT : ""}
      ${tab === "config" && input.canDecisionTest && !input.canAiTest ? decisionTestDialog(def.key) + DECISION_TEST_BOOT : ""}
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

export function adminAuditPage(input: AuditPageInput & { user: SessionUser }): string {
  const { user, logs, total, page, pageCount, perPage, form, params, actions } = input;
  const pageModel: PageModel = {
    path: "/admin/audit",
    title: "稽核日誌",
    summary: "稽核紀錄列表：登入、API Key、綁定、Cube 與每次執行的決策，用 hash chain 串接，可篩選與翻頁。",
    facts: [
      `符合目前篩選條件的紀錄共 ${total} 筆，第 ${page} / ${Math.max(1, pageCount)} 頁，每頁 ${perPage} 筆。`,
      // 清單來自畫面同一批 logs，但只取「時間／動作／結果」：
      // actor_id 與 workspace_id 是可以用來指認人的識別碼，hash 也只是驗證用的雜訊，
      // 三者對「這一頁在記什麼」沒有幫助，不送進模型端點。
      ...listFacts(
        "這一頁的紀錄（時間、動作、結果）",
        logs.map(
          (log) =>
            `${shortStamp(log.ts)} ${log.action} → ${
              log.result === "deny" || log.result === "error" ? "失敗" : "成功"
            }`,
        ),
      ),
      "頁面資料只帶時間、動作與結果；actor_id、workspace_id 與 hash 不在裡面，所以問「誰做的」只能答到種類（使用者／API Key／系統），答不出是哪個帳號。",
      "這是 audit 插槽的資料頁，不在左側選單：入口在「總覽」的插槽列表（稽核那一列）或插槽頁右上角的「稽核紀錄」。",
      "上方篩選列可以依動作、結果、時間範圍與關鍵字過濾；篩選條件會留在網址上，重新整理或分享都看得到同樣結果。",
      "結果欄的成功／失敗：deny 與 error 都算失敗（被政策擋下或執行出錯）。",
      "每列的 Hash 是 hash chain 的一部分（前 10 碼顯示），用來驗證紀錄沒有被改過。",
      "audit 插槽沒綁定時平台不會記錄稽核，這一頁會是空的。",
    ],
  };
  return layout({
    title: "稽核日誌",
    user,
    // 稽核不在左側選單：它是 audit 插槽的資料頁，入口在平台綁定，
    // 所以選單標的是「平台綁定」而不是自己。
    active: "/bindings",
    pageModel,
    content: `
      ${pageHeader("稽核日誌", "登入、API Key、綁定、Cube 與每次執行的決策；以 hash chain 串接。")}
      ${auditFilterBar({ basePath: "/admin/audit", form, actions })}
      <div class="mt-4">
        ${table(
          ["時間", "動作", "角色 / 對象", "工作區", "結果", "Hash"],
          logs.map(
            (log) => `<tr>
              <td class="whitespace-nowrap text-xs text-base-content/60">${esc(new Date(log.ts).toLocaleString("zh-TW"))}</td>
              <td class="font-medium">${esc(log.action)}</td>
              <td class="text-xs">${esc(log.actor_type)}${log.actor_id ? ` · ${esc(log.actor_id)}` : ""}</td>
              <td class="font-mono text-xs">${esc(log.workspace_id ?? "—")}</td>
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
    return `<span class="text-xs text-base-content/50">本機建立</span>`;
  }
  const parts = [
    input.version
      ? `<span class="whitespace-nowrap">官方 v${esc(input.version)}</span>`
      : `<span class="whitespace-nowrap">官方（版本未記錄）</span>`,
  ];
  // 分叉＝管理員把它改成自己的版本了：來源不再覆寫，也就沒有「有新版」這條路。
  if (input.state?.modified) {
    parts.push(
      badge(input.version ? `本機分支（分叉自 v${input.version}）` : "本機分支", "warning"),
    );
    return `<div class="flex flex-wrap items-center gap-1.5">${parts.join("")}</div>`;
  }
  const latest = input.latest[input.source];
  if (latest) {
    const state = resourceUpdateState(input.version, latest);
    if (state === "available") {
      parts.push(
        `<a class="link text-primary whitespace-nowrap" href="/shelf" title="到我的貨架更新">有新版 v${esc(latest)}</a>`,
      );
    } else if (state === "downgrade") {
      parts.push(`<span class="text-base-content/50 whitespace-nowrap">貨架較舊</span>`);
    } else if (state === "unknown") {
      // 版本未記錄：比不出「是不是最新」，但貨架上有這個條目，至少給一條路過去。
      parts.push(
        `<a class="link text-primary whitespace-nowrap" href="/shelf" title="到我的貨架更新">到貨架更新</a>`,
      );
    }
  } else if (input.marketError) {
    parts.push(`<span class="text-base-content/40 whitespace-nowrap" title="${esc(input.marketError)}">無法比對版本</span>`);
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
}): string {
  const { user, skills, error, ok } = input;
  const states = input.resourceStates;
  const rows = skills.map(
    (skill) => `<tr>
      <td>
        <div class="font-medium">${esc(skill.name)}</div>
        <div class="font-mono text-xs text-base-content/50">${esc(skill.slug)}</div>
      </td>
      <td class="max-w-xs text-xs text-base-content/60">${esc(skill.description || "—")}</td>
      <td>${badge(skill.enabled ? "啟用" : "停用", skill.enabled ? "success" : "neutral")}</td>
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
          <a class="btn btn-ghost btn-xs" href="/skills/${esc(skill.id)}">編輯</a>
          <form method="post" action="/skills/${esc(skill.id)}/toggle">
            <button class="btn btn-ghost btn-xs" type="submit">${skill.enabled ? "停用" : "啟用"}</button>
          </form>
        </div>
      </td>
    </tr>`,
  );
  const enabledCount = skills.filter((skill) => skill.enabled).length;
  const pageModel: PageModel = {
    path: "/skills",
    title: "Skills",
    summary: "管理 Skill（存在系統資料庫的紀錄，不是 Cube）：新增、編輯、啟用／停用。啟用中的 skill 會被放進執行計畫。",
    facts: [
      `目前共 ${skills.length} 個 skill，啟用中 ${enabledCount} 個。`,
      ...listFacts(
        "列表上的 skill（名稱、狀態、來源）",
        skills.map(
          (skill) =>
            `${skill.name}（${skill.enabled ? "啟用" : "停用"}，${
              skill.source ? `官方 v${skill.sourceVersion ?? "未記錄"}` : "本機建立"
            }）`,
        ),
      ),
      "入口在左側選單的「技能」（/skills）與「助手」（/assistants）。",
      "上方表單新增 skill：名稱、slug（小寫英數與連字號）、說明、內容（Markdown，上限 40000 字）與是否立即啟用。",
      "列表每列的「編輯」進到該 skill 的內容頁，「啟用／停用」直接切換狀態；停用的 skill 不會被放進任何執行計畫。",
      "助手只有在 use_tools 打開、且 skill_slugs 有列出這個 skill 時才會帶它。",
      "「來源／版本」欄：從貨架（或上線）裝進來的會寫官方版本；管理員改過內容會標「本機分支」且不再連到市集（要回官方版用編輯頁的「還原官方版」）；沒改過又有新版時才顯示「有新版」。更新要回「我的貨架」按，平台不會自己升。",
    ],
  };
  return layout({
    title: "Skills",
    user,
    active: "/bindings",
    pageModel,
    content: `
      ${pageHeader("Skills", "Skill 是存在系統資料庫的紀錄，不是 Cube；平台會把啟用中的 skill 內容放入執行計畫。")}
      ${error ? `<div class="alert alert-error mb-4"><span>${esc(error)}</span></div>` : ""}
      ${ok ? `<div class="alert alert-success mb-4"><span>${esc(ok)}</span></div>` : ""}
      <form method="post" action="/skills" class="card border border-base-300 bg-base-100">
        <div class="card-body gap-3">
          <h2 class="font-semibold">新增 Skill</h2>
          <div class="grid gap-3 md:grid-cols-2">
            <label class="form-control"><span class="label-text">名稱</span>
              <input class="input input-bordered input-sm" name="name" required maxlength="80" />
            </label>
            <label class="form-control"><span class="label-text">Slug</span>
              <input class="input input-bordered input-sm font-mono" name="slug" required pattern="[a-z0-9][a-z0-9-]{1,40}" placeholder="general" />
            </label>
          </div>
          <label class="form-control"><span class="label-text">說明</span>
            <input class="input input-bordered input-sm" name="description" maxlength="500" />
          </label>
          <label class="form-control"><span class="label-text">Skill 內容（Markdown）</span>
            <textarea class="textarea textarea-bordered font-mono text-xs" name="content" rows="8" required maxlength="40000"></textarea>
          </label>
          <div class="flex flex-wrap items-center justify-between gap-3">
            <label class="label cursor-pointer justify-start gap-2">
              <input class="checkbox checkbox-sm" type="checkbox" name="enabled" value="1" checked />
              <span class="label-text text-xs">建立後立即啟用</span>
            </label>
            <button class="btn btn-primary btn-sm" type="submit">新增</button>
          </div>
        </div>
      </form>
      <div class="mt-5">
        ${table(["Skill", "說明", "狀態", "來源／版本", "更新時間", ""], rows, "尚未建立任何 skill。")}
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
}): string {
  const { user, skill, error, forked } = input;
  const restore = forked
    ? `<div class="alert alert-warning mb-4 items-start">
        <div>
          <div class="font-semibold">這是本機分叉</div>
          <p class="mt-1 text-xs">
            內容已經跟市集版不同，市集不會再覆寫它（卡片上也不會出現「更新」）。
            按「還原官方版」會換回分叉當時的版本${skill.sourceVersion ? `（v${esc(skill.sourceVersion)}）` : ""}，
            之後就能再從市集更新；本頁的修改會被蓋掉。
          </p>
          <form method="post" action="/skills/${esc(skill.id)}/restore" class="mt-2"
            onsubmit="return confirm('還原會用市集版覆蓋你在本頁做的修改，無法復原。要繼續嗎？')">
            <button class="btn btn-outline border-warning text-warning btn-sm" type="submit">還原官方版</button>
          </form>
        </div>
      </div>`
    : "";
  const pageModel: PageModel = {
    path: "/skills (編輯單一 skill)",
    title: `編輯 ${skill.name}`,
    summary: `編輯 skill「${skill.name}」（${skill.slug}）的名稱、slug、說明與 Markdown 內容，存檔後立即影響下一次執行。`,
    facts: [
      `這個 skill 目前${skill.enabled ? "是啟用狀態" : "是停用狀態"}；改了內容存檔後，下一次執行就會用新的。`,
      "Skill 內容是 Markdown，會被放進執行計畫的 system 訊息（排在助手 system prompt 之後）。",
      "停用的 skill 不會被任何助手帶進執行計畫；要不要帶也取決於助手的 use_tools 與 skill_slugs。",
      "「儲存」存檔後回到 skill 列表；「返回」不存檔直接離開。",
    ],
  };
  return layout({
    title: `編輯 ${skill.name}`,
    user,
    active: "/bindings",
    pageModel,
    content: `
      ${pageHeader("編輯 Skill", "修改後會立即影響下一次執行。")}
      ${error ? `<div class="alert alert-error mb-4"><span>${esc(error)}</span></div>` : ""}
      ${restore}
      <form method="post" action="/skills/${esc(skill.id)}" class="card max-w-3xl border border-base-300 bg-base-100">
        <div class="card-body gap-3">
          <div class="grid gap-3 md:grid-cols-2">
            <label class="form-control"><span class="label-text">名稱</span>
              <input class="input input-bordered" name="name" required maxlength="80" value="${esc(skill.name)}" />
            </label>
            <label class="form-control"><span class="label-text">Slug</span>
              <input class="input input-bordered font-mono" name="slug" required pattern="[a-z0-9][a-z0-9-]{1,40}" value="${esc(skill.slug)}" />
            </label>
          </div>
          <label class="form-control"><span class="label-text">說明</span>
            <input class="input input-bordered" name="description" maxlength="500" value="${esc(skill.description)}" />
          </label>
          <label class="form-control"><span class="label-text">Skill 內容（Markdown）</span>
            <textarea class="textarea textarea-bordered font-mono text-sm" name="content" rows="16" required maxlength="40000">${esc(skill.content)}</textarea>
          </label>
          <label class="label cursor-pointer justify-start gap-2">
            <input class="checkbox checkbox-sm" type="checkbox" name="enabled" value="1" ${skill.enabled ? "checked" : ""} />
            <span class="label-text text-xs">啟用</span>
          </label>
          <div class="flex gap-2">
            <button class="btn btn-primary btn-sm" type="submit">儲存</button>
            <a class="btn btn-ghost btn-sm" href="/skills">返回</a>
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

/** 系統設定的三個分頁。純連結（`?tab=`），不靠 Alpine 保存狀態。 */
function settingsTabs(active: "site" | "storage" | "audit"): string {
  const tabs = [
    { key: "site" as const, label: "站台" },
    { key: "storage" as const, label: "磁碟" },
    { key: "audit" as const, label: "稽核" },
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
    return `<strong>目前沒有綁定 schedule 插槽，所以自動清理不會執行</strong>；到 <a class="link" href="/bindings/schedule">平台綁定</a> 綁一顆排程 Cube 之後才會每天跑。下面的按鈕不受影響，隨時可以手動清一次。`;
  }
  const cube = `<span class="font-mono">${esc(input.scheduleCube ?? "schedule-cube")}</span>`;
  const driver = esc(input.scheduleDriver ?? "—");
  // 同一個 target 可能被排好幾個時間，全部列出來才不會漏講。
  const jobs = input.scheduleJobs.filter((job) => job.target === "storage.cleanup");
  if (jobs.length === 0) {
    return `時間表（${cube}）裡沒有 <code class="font-mono">storage.cleanup</code> 這個工作，所以不會自動清理。`;
  }
  const enabled = jobs.filter((job) => job.enabled);
  if (enabled.length === 0) {
    return `時間表（${cube}）裡的 <code class="font-mono">storage.cleanup</code> 是停用狀態，所以不會自動清理。`;
  }
  const times = enabled.map((job) => `<strong>${esc(job.at)}</strong>`).join("、");
  return `每天 ${times} 由 ${cube}（${driver}）排定的 <code class="font-mono">storage.cleanup</code> 執行 —— 時間表是那顆 Cube 的設定，不是平台的。`;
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
  /** 目前分頁：`site`（站台）／`storage`（磁碟）／`audit`（稽核），預設站台。 */
  tab: "site" | "storage" | "audit";
  /** 站台設定（`settings`）。 */
  settings: PlatformSettings;
  /**
   * 目前生效的預設助手 —— 也就是頁面對應 `/` 解析出來的結果。
   * 系統設定只顯示、不提供修改：改要在 `/assistants`。
   */
  defaultAssistant: { slug: string; name: string } | null;
  /** 實際生效的公開網址（來自 `AICUBES_PUBLIC_URL`，只顯示）。 */
  publicUrl: string;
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
    settings,
    defaultAssistant,
    publicUrl,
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
          onsubmit="return confirm('刪除 ${esc(version.cubeId)}@${esc(version.version)}？此動作無法復原。')">
          <button class="btn btn-ghost btn-xs text-error" type="submit">刪除</button>
        </form>
      </td>
    </tr>`,
  );

  // 預設助手＝頁面對應的 `/`。它沒設好時，除了 `/` 自己有對應的頁面以外，
  // 所有對話都會解析不到助手 —— 這件事要在這裡明講，不要讓使用者去猜。
  const defaultAssistantBlock = defaultAssistant
    ? `<div class="rounded-lg border border-base-300 p-3">
          <div class="text-xs font-medium">預設助手（頁面對應 <code class="font-mono">/</code>）</div>
          <div class="mt-1 text-sm">${esc(defaultAssistant.name)}
            <span class="font-mono text-xs text-base-content/50">${esc(defaultAssistant.slug)}</span>
          </div>
          <p class="mt-1 text-xs text-base-content/60">
            沒有更精確對應的頁面（例如 <code class="font-mono">/overview</code>）都會退回到它。
            要換人請到 <a class="link text-primary" href="/assistants">Assistant 的「頁面 → 助手」</a>。
          </p>
        </div>`
    : `<div class="rounded-lg border border-warning/40 bg-warning/10 p-3 text-xs">
          <div class="font-medium">還沒有設定預設助手</div>
          <p class="mt-1">
            頁面對應 <code class="font-mono">/</code> 是空的，所以除了你自己指定過的路徑以外，
            對話會找不到助手（面板會顯示「這個頁面沒有對應助手」）。
            到 <a class="link text-primary" href="/assistants">Assistant 的「頁面 → 助手」</a> 填一條
            <code class="font-mono">/</code> 就會全部生效。
          </p>
        </div>`;

  const siteTab = `
    <form method="post" action="/admin/settings/site" class="card max-w-3xl border border-base-300 bg-base-100">
      <div class="card-body gap-4">
        <div>
          <h2 class="font-semibold">站台</h2>
          <p class="mt-1 text-xs text-base-content/60">存檔後立即生效，不需要重啟。</p>
        </div>
        <label class="form-control"><span class="label-text">站台名稱</span>
          <input class="input input-bordered" name="siteName" required maxlength="60" value="${esc(settings.siteName)}" />
          <span class="mt-1 text-xs text-base-content/50">顯示在頁籤標題、左上角品牌與頁尾。</span>
        </label>
        <div class="rounded-lg border border-base-300 p-3">
          <label class="label cursor-pointer justify-start gap-2">
            <input class="checkbox checkbox-sm" type="checkbox" name="registration" value="1" ${settings.registration ? "checked" : ""} />
            <span class="label-text">開放註冊</span>
          </label>
          <p class="mt-1 text-xs text-base-content/60">
            關閉後 <code class="font-mono">/register</code> 會明白說「不開放註冊」，登入頁也不再顯示註冊連結。
            已經註冊的帳號不受影響。
          </p>
        </div>
        ${defaultAssistantBlock}
        <label class="form-control"><span class="label-text">密碼最短長度</span>
          <input class="input input-bordered w-40" type="number" name="passwordMinLength" min="8" max="72" required value="${esc(settings.passwordMinLength)}" />
          <span class="mt-1 text-xs text-base-content/50">只影響註冊（8 是平台契約的下限，政策只能更嚴）；系統管理員密碼由 setup 精靈決定。</span>
        </label>
        <div class="rounded-lg border border-base-300 p-3">
          <div class="text-xs font-medium">公開網址</div>
          <div class="mt-1 font-mono text-xs">${esc(publicUrl)}</div>
          <p class="mt-1 text-xs text-base-content/60">
            來自環境變數 <code class="font-mono">AICUBES_PUBLIC_URL</code>，這裡只顯示、不提供修改：
            登入 cookie 的 <code class="font-mono">secure</code> 判斷與所有絕對連結都用它，
            改設定卻沒改環境變數只會多出第二個真相。
          </p>
        </div>
        <button class="btn btn-primary btn-sm" type="submit">儲存站台設定</button>
      </div>
    </form>`;

  const storageTab = `
    <div class="grid gap-5 lg:grid-cols-3">
      <div class="card border border-base-300 bg-base-100 lg:col-span-2">
        <div class="card-body">
          <h2 class="font-semibold">Cube 儲存空間</h2>
          <div class="mt-2 flex items-end justify-between gap-3">
            <div class="text-3xl font-semibold">${esc(formatBytes(usedBytes))}</div>
            <div class="text-sm text-base-content/60">上限 ${esc(formatBytes(quotaBytes))} · 已使用 ${percent}%</div>
          </div>
          <progress class="progress ${percent >= 90 ? "progress-error" : percent >= 70 ? "progress-warning" : "progress-primary"} mt-3 w-full" value="${percent}" max="100"></progress>
          <p class="mt-3 text-xs text-base-content/50">
            容量上限可用 <code class="font-mono">AICUBES_STORAGE_QUOTA_BYTES</code> 覆寫。
            下載與匯入前會檢查，滿載時直接拒絕並提示清理。
          </p>
        </div>
      </div>
      <div class="card border border-base-300 bg-base-100">
        <div class="card-body">
          <h2 class="font-semibold">自動清理</h2>
          <p class="mt-1 text-xs text-base-content/60">
            刪除「未被任何平台 / 工作區綁定」、「安裝超過 ${esc(retentionDays)} 天」而且
            「同一個 Cube 已經有更新且已發佈的版本」的舊版 —— 三個條件都要成立。
            每個 Cube 的最新版永遠不會被這裡刪掉；刪除前會重新查詢綁定，避免競態。
          </p>
          <p class="mt-1 text-xs text-base-content/60">
            ${cleanupScheduleNote({ scheduleEnabled, scheduleCube, scheduleDriver, scheduleJobs })}
          </p>
          <form method="post" action="/admin/settings/cleanup" class="mt-3"
            onsubmit="return confirm('立即清理逾齡、未綁定且已有更新版本的舊版？')">
            <button class="btn btn-outline btn-sm" type="submit" ${cleanupReady === 0 ? "disabled" : ""}>
              立即清理
            </button>
          </form>
          <p class="mt-2 text-xs text-base-content/50">目前有 ${esc(cleanupReady)} 個符合條件的舊版。</p>
        </div>
      </div>
    </div>
    <div class="mt-6">
      <h2 class="mb-3 font-semibold">未綁定的版本</h2>
      <p class="mb-3 text-xs text-base-content/50">已綁定的版本不在此列；請先解除綁定才能刪除。</p>
      ${table(["Cube", "版本", "大小", "安裝時間", ""], rows, "沒有未綁定的版本。")}
    </div>`;

  const auditTab = `
    <div class="card border border-base-300 bg-base-100">
      <div class="card-body">
        <h2 class="font-semibold">稽核日誌</h2>
        <p class="mt-1 text-xs text-base-content/60">
          稽核是 <code class="font-mono">audit</code> 插槽上的 Cube 在保存的：
          ${
            auditDriver
              ? `目前綁定 <span class="font-mono">${esc(auditCube ?? "—")}</span>（${esc(auditDriver)}），累積 ${esc(auditTotal)} 筆。`
              : '<strong>目前沒有可用的 audit-cube，平台不記錄任何稽核</strong>；到 <a class="link" href="/overview">總覽</a> 綁一顆就會開始記錄。'
          }
        </p>
        <p class="mt-1 text-xs text-base-content/60">
          ${
            auditDriver
              ? `保留 <strong>${esc(auditRetentionDays)}</strong> 天、每頁 <strong>${esc(auditPageSize)}</strong> 筆
                 —— 這兩個值都是 <span class="font-mono">${esc(auditCube ?? "audit-cube")}</span> 自己的設定
                 （<code class="font-mono">config.schema.json</code>），不是平台的。`
              : "保留天數與每頁筆數由 audit-cube 決定；目前沒有綁定，所以也沒有這兩個值。"
          }
          <a class="link" href="/bindings/audit">到稽核插槽的設定頁</a>改。
        </p>
        <p class="mt-1 text-xs text-base-content/60">
          門檻也由 cube 自己算（「現在往回推 N 天」）：purge 只刪比門檻早的紀錄
          （<strong>不先匯出</strong>；匯出是另一個 audit-cube 的職責）。
          ${
            scheduleEnabled
              ? "每日的 purge 由 schedule 插槽時間表上的 <code class=\"font-mono\">audit.purge</code> 觸發。"
              : "排程插槽沒有綁定，所以目前<b>沒有每日 purge</b>，只有下面這顆按鈕會真的清除。"
          }
        </p>
        <form method="post" action="/admin/settings/audit/purge" class="mt-2"
          onsubmit="return confirm('立即請 audit-cube 刪掉超過 ${esc(auditRetentionDays)} 天的稽核紀錄？此動作無法復原。')">
          <button class="btn btn-outline btn-sm" type="submit" ${auditDriver ? "" : "disabled"}>
            立即清除過期紀錄
          </button>
        </form>
      </div>
    </div>`;

  const body = tab === "storage" ? storageTab : tab === "audit" ? auditTab : siteTab;
  const tabLabel = tab === "storage" ? "磁碟" : tab === "audit" ? "稽核" : "站台";
  /*
   * 這一頁的資料（給右側助手）。三個分頁共用一個頁面路徑，所以用 `?tab=` 區分，
   * 助手才知道「站台」跟「磁碟」是同一頁的兩個分頁，不會叫使用者去別頁找。
   */
  const pageModel: PageModel = {
    path: `/admin/settings?tab=${tab}`,
    title: "系統設定",
    summary:
      "站台設定（站台名稱、開放註冊、預設助手、密碼長度、公開網址）、磁碟用量與清理、稽核保存，分成三個分頁。",
    facts: [
      `目前看的是「${tabLabel}」分頁；三個分頁是 站台（/admin/settings?tab=site）、磁碟（?tab=storage）、稽核（?tab=audit）。`,
      `站台名稱目前是「${settings.siteName}」，存檔後立刻生效、不需要重啟；公開網址是 ${publicUrl}，只顯示不能改（來自環境變數 AICUBES_PUBLIC_URL）。`,
      `開放註冊目前是${settings.registration ? "開啟" : "關閉"}；密碼最短長度 ${settings.passwordMinLength}，只影響註冊。`,
      `預設助手${defaultAssistant ? `目前是「${defaultAssistant.name}」（${defaultAssistant.slug}）` : "還沒設定"}——它是「頁面 → 助手」對應裡的 /，其他頁面沒特別設定時都退回到它；要換請到 /assistants。`,
      `磁碟：配額 ${formatBytes(quotaBytes)}、已用 ${formatBytes(usedBytes)}（${percent}%）；可以清掉的是逾齡備份、舊版本與未綁定版本（目前 ${cleanupReady} 筆）。已綁定的版本不提供刪除。`,
      `稽核：${auditDriver ? `保存後端 ${auditDriver}，綁在 ${auditCube ?? "—"}` : "audit 插槽沒綁定，這台目前不記錄稽核"}，累積 ${auditTotal} 筆，每頁 ${auditPageSize} 筆、保留 ${auditRetentionDays} 天。`,
      `自動清理靠 schedule 插槽：${scheduleEnabled ? `已綁 ${scheduleCube ?? "schedule-cube"}（${scheduleDriver ?? "—"}）` : "目前沒有綁定 schedule 插槽，所以不會自動清理"}。`,
    ],
  };

  return layout({
    title: "系統設定",
    user,
    active: "/admin/settings",
    pageModel,
    content: `
      ${pageHeader("系統設定", "站台設定、磁碟用量與稽核清除。")}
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
      <td class="text-xs">${esc(assistant.scopeDescription || "不限範圍")}</td>
      <td>
        ${
          `${assistant.useTools ? badge(`Skill ${assistant.skillSlugs.length} 個`, "primary") : badge("不使用 Skill", "neutral")}
           ${assistant.toolNames.length ? badge(`工具 ${assistant.toolNames.length} 顆`, "primary") : badge("不使用工具", "neutral")}`
        }
      </td>
      <td class="text-xs">${usedBy.length ? usedBy.map((key) => `<code class="font-mono">${esc(key)}</code>${normalizePageKey(key) === "/" ? "（預設）" : ""}`).join(" ") : "—"}</td>
      <td class="text-xs">
        ${
          assistant.history.mode === "browser"
            ? badge(
                `瀏覽器 ${assistant.history.maxMessages} 則${assistant.history.scope === "global" ? "（全站）" : ""}`,
                "primary",
              )
            : badge("不留", "neutral")
        }
      </td>
      <td>${badge(assistant.enabled ? "啟用" : "停用", assistant.enabled ? "success" : "neutral")}</td>
      <td>${resourceSourceCell({
        source: assistant.source,
        version: assistant.sourceVersion,
        state: assistant.source ? states?.installed[assistant.source] : undefined,
        latest: states?.latest ?? {},
        marketError: states?.error ?? null,
        type: "assistant",
      })}</td>
      <td class="text-right">
        <a class="btn btn-ghost btn-xs" href="/assistants/${esc(assistant.id)}">編輯</a>
        <form method="post" action="/assistants/${esc(assistant.id)}/toggle" class="inline">
          <button class="btn btn-ghost btn-xs" type="submit">${assistant.enabled ? "停用" : "啟用"}</button>
        </form>
        ${
          usedBy.length > 0
            ? `<button class="btn btn-ghost btn-xs text-base-content/40" type="button" disabled title="仍被頁面對應使用">刪除</button>`
            : `<form method="post" action="/assistants/${esc(assistant.id)}/delete" class="inline"
                 onsubmit="return confirm('刪除 ${esc(assistant.name)}？此動作無法復原。')">
                 <button class="btn btn-ghost btn-xs text-error" type="submit">刪除</button>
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
         <div class="font-medium">還沒有預設助手</div>
         <p class="mt-1">
           解析順序是「頁面本身 → 上一層 → … → <code class="font-mono">/</code>」，現在
           <code class="font-mono">/</code> 這一條是空的，所以沒有被明確指定的頁面會找不到助手
           （右側對話會顯示「這個頁面沒有對應助手」）。在下面填一條
           <code class="font-mono">/</code> 就是全站的預設。
         </p>
       </div>`;

  const pageRows = pages.map((page) => {
    const assistant = byId.get(page.assistantId);
    const isDefault = normalizePageKey(page.pageKey) === "/";
    return `<tr>
      <td>
        <code class="font-mono">${esc(page.pageKey)}</code>
        ${isDefault ? badge("預設", "primary") : ""}
      </td>
      <td>${esc(assistant?.name ?? "（助手已刪除）")}</td>
      <td class="text-right">
        <form method="post" action="/assistants/pages/delete" class="inline">
          <input type="hidden" name="pageKey" value="${esc(page.pageKey)}" />
          <button class="btn btn-ghost btn-xs text-error" type="submit">移除</button>
        </form>
      </td>
    </tr>`;
  });

  const pageModel: PageModel = {
    path: "/assistants",
    title: "Assistant",
    summary: "管理助手（名稱、system prompt、服務範圍、工具與對話歷史）以及「頁面 → 助手」的對應；填 / 的那一條就是全站預設。",
    facts: [
      `目前有 ${assistants.length} 個助手、${pages.length} 條頁面對應；${hasDefault ? "已經有 / 這條預設助手" : "還沒有 / 這條預設助手，沒被明確對應的頁面會找不到助手"}。`,
      // 清單與頁面對應都直接來自畫面的 `assistants` / `pages`（見 `page-facts.ts`）。
      ...listFacts(
        "列表上的助手（名稱、狀態、來源、工具）",
        assistants.map(
          (assistant) =>
            `${assistant.name}（${assistant.enabled ? "啟用" : "停用"}，${
              assistant.source ? `官方 v${assistant.sourceVersion ?? "未記錄"}` : "本機建立"
            }，${assistant.useTools ? `Skill ${assistant.skillSlugs.length} 個` : "不帶 Skill"}，${
              assistant.toolNames.length ? `平台工具 ${assistant.toolNames.join("、")}` : "不使用工具"
            }）`,
        ),
      ),
      ...(pages.length > 0
        ? [
            `頁面對應：${pages
              .map(
                (page) => `${page.pageKey} → ${byId.get(page.assistantId)?.name ?? "（助手已刪除）"}`,
              )
              .join("、")}。`,
          ]
        : []),
      "解析順序：先找頁面本身，再往上一層（/admin/settings → /admin → /），所以 / 是預設、/admin 罩住底下所有 /admin/* 頁面（現在只剩系統設定與稽核）；其他頁面都已經搬到頂層、各自是一條路徑。",
      "這一頁的入口在「平台綁定」機器人的右手（它不在左側選單裡）。",
      "表格的「使用頁面」欄是被這條對應指到的頁面；仍被使用的助手不能刪除（刪除鈕是灰色的）。",
      "「對話歷史」欄：不留＝關掉面板就清空；瀏覽器 N 則＝只存在使用者自己的 localStorage，平台不保存；有「（全站）」代表那個助手不管在哪一頁都用同一段對話。",
      "新助手的 systemPrompt 是「你是誰、負責什麼」，服務範圍欄決定超出範圍時用的固定婉拒句。",
      "「來源／版本」欄跟 Skills 一樣：從貨架（或上線）裝進來的會寫官方版本、改過標「本機分支」（可用編輯頁的「還原官方版」回去）、沒改過又有新版才連到貨架；平台不會自動升級官方助手。",
    ],
  };
  return layout({
    title: "Assistant",
    user,
    active: "/bindings",
    pageModel,
    content: `
      ${pageHeader("Assistant", "每個頁面可以指定一個助手；沒指定的頁面依路徑往上一層找，最後退回到「/」預設。")}
      ${flashBlock({ ok: ok ?? undefined, error: error ?? undefined })}
      <form method="post" action="/assistants" class="card border border-base-300 bg-base-100">
        <div class="card-body gap-3">
          <h2 class="font-semibold">新增助手</h2>
          <div class="grid gap-3 md:grid-cols-2">
            <label class="form-control"><span class="label-text">名稱</span>
              <input class="input input-bordered input-sm" name="name" required maxlength="80" placeholder="訂單助手" />
            </label>
            <label class="form-control"><span class="label-text">Slug</span>
              <input class="input input-bordered input-sm font-mono" name="slug" required pattern="[a-z0-9][a-z0-9-]{1,40}" placeholder="order-helper" />
            </label>
          </div>
          <label class="form-control"><span class="label-text">說明（一句話，給列表與市集看）</span>
            <input class="input input-bordered input-sm" name="description" maxlength="500" placeholder="協助使用者查詢訂單狀態與退款進度。" />
          </label>
          <label class="form-control"><span class="label-text">你是什麼助手、負責什麼</span>
            <textarea class="textarea textarea-bordered textarea-sm" name="systemPrompt" rows="4" required placeholder="你是訂單助手，協助使用者查詢訂單狀態與退款進度。"></textarea>
          </label>
          <label class="form-control"><span class="label-text">服務範圍（不相關就委婉拒絕）</span>
            <textarea class="textarea textarea-bordered textarea-sm" name="scopeDescription" rows="3" placeholder="只處理訂單查詢、退款進度與配送狀態。"></textarea>
          </label>
          <div class="flex flex-wrap items-center justify-between gap-3">
            <label class="label cursor-pointer justify-start gap-2">
              <input class="checkbox checkbox-sm" type="checkbox" name="enabled" value="1" checked />
              <span class="label-text text-xs">建立後立即啟用</span>
            </label>
            <button class="btn btn-primary btn-sm" type="submit">建立</button>
          </div>
          <p class="text-xs text-base-content/50">建立後再到編輯頁設定工具、模態與上限。</p>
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
        ${table(["助手", "說明", "服務範圍", "工具", "使用頁面", "對話歷史", "狀態", "來源／版本", ""], rows, "尚未建立任何助手。")}
      </div>

      <form method="post" action="/assistants/pages" class="card mt-8 border border-base-300 bg-base-100">
        <div class="card-body gap-3">
          <div>
            <h2 class="font-semibold">頁面 → 助手</h2>
            <p class="text-xs text-base-content/60">
              解析順序：<code class="font-mono">/bindings/ai</code> →
              <code class="font-mono">/bindings</code> → <code class="font-mono">/</code>。
              填 <code class="font-mono">/</code> 就是<b>預設</b>（所有沒被更精確對應罩住的頁面）；
              填一個有子頁面的前綴（例如 <code class="font-mono">/bindings</code>）會罩住底下所有頁面。
            </p>
          </div>
          <div class="grid items-end gap-3 md:grid-cols-3">
            <label class="form-control"><span class="label-text">頁面路徑</span>
              <input class="input input-bordered input-sm font-mono" name="pageKey" required placeholder="/ 或 /admin/settings" value="/" />
            </label>
            <label class="form-control"><span class="label-text">助手</span>
              <select class="select select-bordered select-sm" name="assistantSlug" required>
                ${assistants
                  .filter((assistant) => assistant.enabled)
                  .map(
                    (assistant) =>
                      `<option value="${esc(assistant.slug)}">${esc(assistant.name)}（${esc(assistant.slug)}）</option>`,
                  )
                  .join("")}
              </select>
            </label>
            <button class="btn btn-primary btn-sm" type="submit">儲存對應</button>
          </div>
        </div>
      </form>
      ${defaultWarning}
      <div class="mt-5">
        ${table(["頁面", "助手", ""], pageRows, "尚未設定任何頁面對應，所以對話會找不到助手。")}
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
}): string {
  const { user, assistant, skills, error, forked } = input;
  const restore = forked
    ? `<div class="alert alert-warning mb-4 items-start">
        <div>
          <div class="font-semibold">這是本機分叉</div>
          <p class="mt-1 text-xs">
            內容已經跟官方版不同，來源不會再覆寫它。按「還原官方版」會換回分叉當時的版本${
              assistant.sourceVersion ? `（v${esc(assistant.sourceVersion)}）` : ""
            }，之後就能再從市集更新；本頁的修改會被蓋掉。
          </p>
          <form method="post" action="/assistants/${esc(assistant.id)}/restore" class="mt-2"
            onsubmit="return confirm('還原會用市集版覆蓋你在本頁做的修改，無法復原。要繼續嗎？')">
            <button class="btn btn-outline border-warning text-warning btn-sm" type="submit">還原官方版</button>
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
  // 平台工具（宿主端執行）的勾選清單：來源就是 registry 本身，不另外維護一份
  // 名字清單 —— 多一顆工具，這一頁就會多一個勾選框。
  const toolChecks = listToolSpecs();
  const toolChecksHtml = toolChecks
    .map((tool) => {
      // 需要插槽的工具：沒綁定時執行階段會把這顆工具**篩掉**（模型看不到它，
      // 自己做完）。先在這裡講清楚，免得管理員勾了卻等不到它被叫。
      const needSlot = slotRequirementOf(tool.name);
      // 兩層都能用的插槽工具（目前只有 `decide`）：勾了它，**前處理**也會用得到，
      // 不只是 agent 那一輪。這件事要在畫面上講，否則「勾工具」的語意會少一半。
      const alsoPreprocess =
        needSlot && (tool.layers ?? []).includes("preprocess")
          ? `<br /><span class="text-[11px] text-base-content/60">前處理層也會用它（裁工具時會問決策模型）。</span>`
          : "";
      return `<label class="label cursor-pointer items-start justify-start gap-2">
        <input class="checkbox checkbox-sm checkbox-primary mt-1" type="checkbox" name="toolNames" value="${esc(tool.name)}"
          ${assistantUsesTool(assistant.toolNames, tool.name) ? "checked" : ""} />
        <span class="label-text text-xs">
          <code class="font-mono">${esc(tool.name)}</code><br />
          <span class="text-base-content/60">${esc(tool.description)}</span>
          ${
            needSlot
              ? `<br /><span class="text-[11px] text-warning">要先在「綁定與版本」綁定 <code>${esc(needSlot)}</code> 插槽，否則執行時不會出現這顆工具（AI 會自己做完）。</span>`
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
        <span class="label-text text-xs">${esc(modalityNames[modality] ?? modality)}</span>
      </label>`,
    )
    .join("");
  const pageModel: PageModel = {
    path: "/assistants (編輯單一助手)",
    title: `編輯 ${assistant.name}`,
    summary: `編輯助手「${assistant.name}」（${assistant.slug}）的 system prompt、服務範圍、超範圍回覆、可用 Skill 與平台工具、模態、上限與對話歷史，右側可以直接試聊。`,
    facts: [
      `這個助手目前${assistant.enabled ? "是啟用狀態" : "是停用狀態"}；${
        assistant.useTools ? `帶 ${assistant.skillSlugs.length} 個 Skill` : "不帶任何 Skill"
      }；${
        assistant.toolNames.length
          ? `可以用平台工具：${assistant.toolNames.join("、")}（工具由平台執行，助手只負責要求）`
          : "不能用任何平台工具（要在「可用工具（平台提供）」勾選才會生效）"
      }。`,
      "systemPrompt 是「它是什麼助手、負責什麼」；服務範圍留空＝不限；超範圍回覆是超出範圍時那句固定話。",
      assistant.history.mode === "browser"
        ? `對話歷史：留在使用者自己的瀏覽器（localStorage），保留最近 ${assistant.history.maxMessages} 則，平台不保存。紀錄範圍＝${
            assistant.history.scope === "global"
              ? "全站共用一份（不管在哪一頁被指到這個助手，看到的都是同一段對話）"
              : "每一頁各自一份（在 /a 和 /b 各自累積、互不相通）"
          }。`
        : "對話歷史：不留，關掉面板就清空（平台不保存，瀏覽器也不留）。",
      "右側「試聊」會用這個助手目前的設定真的跑一次（會計入用量），走的是正式對話那條路徑。",
      "這個頁面不在左側選單，入口是「平台綁定」機器人的右手 → Assistant 列表 → 編輯。",
    ],
  };
  return layout({
    title: `編輯 ${assistant.name}`,
    user,
    active: "/bindings",
    pageModel,
    content: `
      ${pageHeader("編輯助手", "修改後會立即影響下一次執行。", `<a class="btn btn-ghost btn-sm" href="/assistants">返回</a>`)}
      ${error ? `<div class="alert alert-error mb-4"><span>${esc(error)}</span></div>` : ""}
      ${restore}
      <div class="grid gap-5 xl:grid-cols-2 xl:items-start">
      <form method="post" action="/assistants/${esc(assistant.id)}" class="card border border-base-300 bg-base-100">
        <div class="card-body gap-3">
          <div class="grid gap-3 md:grid-cols-2">
            <label class="form-control"><span class="label-text">名稱</span>
              <input class="input input-bordered" name="name" required maxlength="80" value="${esc(assistant.name)}" />
            </label>
            <label class="form-control"><span class="label-text">Slug</span>
              <input class="input input-bordered font-mono" name="slug" required pattern="[a-z0-9][a-z0-9-]{1,40}" value="${esc(assistant.slug)}" />
            </label>
          </div>
          <label class="form-control"><span class="label-text">說明</span>
            <input class="input input-bordered" name="description" maxlength="500" value="${esc(assistant.description)}" />
          </label>
          <label class="form-control"><span class="label-text">你是什麼助手、負責什麼</span>
            <textarea class="textarea textarea-bordered" name="systemPrompt" rows="6" required maxlength="20000">${esc(assistant.systemPrompt)}</textarea>
          </label>
          <label class="form-control"><span class="label-text">服務範圍（留空 = 不限）</span>
            <textarea class="textarea textarea-bordered" name="scopeDescription" rows="3" maxlength="2000">${esc(assistant.scopeDescription)}</textarea>
          </label>
          <label class="form-control"><span class="label-text">超範圍固定回覆</span>
            <input class="input input-bordered" name="outOfScopeReply" maxlength="500" value="${esc(assistant.outOfScopeReply)}" />
          </label>
          <fieldset class="rounded-lg border border-base-300 p-3">
            <legend class="px-1 text-xs font-medium">可用 Skill</legend>
            ${skillChecks || `<p class="text-xs text-base-content/50">目前沒有任何 skill，請先到「Skills」建立。</p>`}
          </fieldset>
          <fieldset class="rounded-lg border border-base-300 p-3">
            <legend class="px-1 text-xs font-medium">可用工具（平台提供）</legend>
            <p class="mb-1 text-xs text-base-content/60">
              工具由<strong>平台</strong>執行（查資料、寫稽核），助手只能要求平台執行哪一顆。
              <strong>勾了就給、沒勾就不給</strong>：這裡是這個助手唯一的工具授權來源，
              平台多一顆工具不會自動打開。
            </p>
            ${toolChecksHtml || `<p class="text-xs text-base-content/50">平台目前沒有提供任何工具。</p>`}
          </fieldset>
          <div class="grid gap-3 md:grid-cols-3">
            <label class="form-control"><span class="label-text">最大輸入（bytes）</span>
              <input class="input input-bordered input-sm" type="number" name="maxInputBytes" min="256" max="1048576" value="${esc(assistant.maxInputBytes)}" />
            </label>
            <label class="form-control"><span class="label-text">最大訊息數</span>
              <input class="input input-bordered input-sm" type="number" name="maxMessages" min="1" max="50" value="${esc(assistant.maxMessages)}" />
            </label>
            <div class="form-control"><span class="label-text">允許模態</span>${modalityChecks}</div>
          </div>
          <fieldset class="rounded-lg border border-base-300 p-3">
            <legend class="px-1 text-xs font-medium">對話歷史</legend>
            <p class="text-xs text-base-content/60">
              <strong>平台不儲存對話。</strong><code class="font-mono">browser</code> 只是允許右側對話把最近幾則留在
              <strong>使用者的瀏覽器</strong>（localStorage），換裝置就沒有；<code class="font-mono">none</code> 是關掉面板即清空。
            </p>
            <div class="mt-2 grid gap-3 md:grid-cols-3">
              <label class="form-control"><span class="label-text">模式</span>
                <select class="select select-bordered select-sm" name="historyMode">
                  <option value="none" ${assistant.history.mode === "none" ? "selected" : ""}>不留（每次重新開始）</option>
                  <option value="browser" ${assistant.history.mode === "browser" ? "selected" : ""}>留在瀏覽器（localStorage）</option>
                </select>
              </label>
              <label class="form-control"><span class="label-text">保留幾則（browser 模式，一問一答算兩則）</span>
                <input class="input input-bordered input-sm" type="number" name="historyMaxMessages" min="2" max="50" value="${esc(assistant.history.maxMessages)}" />
              </label>
              <label class="form-control"><span class="label-text">紀錄範圍（browser 模式）</span>
                <select class="select select-bordered select-sm" name="historyScope">
                  <option value="page" ${assistant.history.scope === "page" ? "selected" : ""}>每一頁各自一份（頁面助手）</option>
                  <option value="global" ${assistant.history.scope === "global" ? "selected" : ""}>全站共用一份（聊天助手）</option>
                </select>
              </label>
            </div>
            <p class="mt-2 text-xs text-base-content/60">
              紀錄範圍講的是<strong>「這段對話是誰的」</strong>，跟頁面對應（「誰來回答」）是兩件事：
              <strong>每一頁各自一份</strong>＝在 /a 和 /b 各自累積、互不相通（頁面助手要這樣）；
              <strong>全站共用一份</strong>＝不管是哪一頁被指到這個助手，看到的都是同一段對話（聊天助手要這樣）。
              只有「留在瀏覽器」時才有差別。
            </p>
          </fieldset>
          <div class="mt-3 max-w-md">
            <label class="form-control"><span class="label-text">推理強度</span>
              <select class="select select-bordered select-sm" name="reasoning">
                <option value="none" ${assistant.reasoning === "none" ? "selected" : ""}>無（不要思考；回應最快）</option>
                <option value="low" ${assistant.reasoning === "low" ? "selected" : ""}>低</option>
                <option value="medium" ${assistant.reasoning === "medium" ? "selected" : ""}>中（預設）</option>
                <option value="high" ${assistant.reasoning === "high" ? "selected" : ""}>高（最強）</option>
              </select>
            </label>
            <p class="mt-1 text-xs text-base-content/60">
              助手只表達「想要多少推理」；實際效果由 AI Cube 依那顆模型上次測試的能力決定：
              非推理模型一律不思考；只支援開關的模型，<b>無／低＝關</b>、<b>中／高＝開</b>；
              支援分級的模型直接送對應等級。
            </p>
          </div>
          <div class="flex flex-wrap gap-4">
            <label class="label cursor-pointer justify-start gap-2">
              <input class="checkbox checkbox-sm" type="checkbox" name="useTools" value="1" ${assistant.useTools ? "checked" : ""} />
              <span class="label-text text-xs">允許使用 Skill（平台工具看上面那一區，兩者分開）</span>
            </label>
            <label class="label cursor-pointer justify-start gap-2">
              <input class="checkbox checkbox-sm" type="checkbox" name="enabled" value="1" ${assistant.enabled ? "checked" : ""} />
              <span class="label-text text-xs">啟用</span>
            </label>
          </div>
          <button class="btn btn-primary btn-sm" type="submit">儲存</button>
        </div>
      </form>
      ${inlineChatPanel({
        assistant: assistant.slug,
        endpoint: `/assistants/${assistant.id}/chat`,
        greeting: `這是「${assistant.name}」的試聊。這裡的問答與正式對話走同一個助手設定，但不會被頁面對應覆蓋。`,
      })}
      </div>
    `,
  });
}
