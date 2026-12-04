/**
 * 骨架檢視（`/skeleton`）：**同一台機器人，只畫插槽定義**。
 *
 * 跟「平台綁定」（`/bindings`）的差別只有兩件事：
 *
 * 1. **對象是定義，不是綁定。** 綁定頁回答「這個插槽現在能不能用」（綠／橘／紅／
 *    灰、眼睛），骨架頁回答「平台上有哪些插槽、各自的定義是哪一版、能不能更新或
 *    刪掉」。所以這裡**沒有狀態**：整台連眼睛都是藍的（`robot-skeleton`），這是
 *    「這是骨架」的視覺標記，不是第五種狀態色。
 * 2. **點下去是更新定義，不是進插槽頁。** 部位與擴充晶片都送
 *    `POST /skeleton/slots/update`：版本一樣就跳一個「已經是最新」的視窗，不一樣就
 *    直接換上新定義；新定義會讓現有 Cube 失效時，先問要不要強制更新（見路由）。
 *
 * 零件座標不重畫：`robotSVG()` 的選項就是為了這頁加的（`views/robot.ts`）。
 * 擴充晶片用的是同一組 `.rack-chip` 樣式，只是把「連結」換成「表單按鈕」，並在
 * 可刪除的插槽上多一顆刪除鈕、在整排最後多一顆加號（＝去市集安裝新插槽）。
 * 晶片裡**沒有插槽的資料頁連結**（`extraLinks`）：那是「這顆 Cube 現在提供什麼」
 * 的事，屬於機器人頁（`/bindings`）的範圍，骨架頁只回答定義本身。
 */

import type { PageModel, SessionUser, SlotPlace } from "@aicubes/shared";
import type { SlotStatus } from "../services/bootstrap";
import type { DefinitionUpdateState } from "../services/marketplace";
import { slotIconName } from "../services/marketplace-icons";
import { esc, flashBlock, layout, pageHeader } from "./layout";
import { robotSVG, slotDialogs } from "./robot";

/** 骨架頁要的一個插槽：定義本身，不帶任何綁定狀態。 */
export interface SkeletonSlot {
  /** 插槽 key（也是 `slots.key`）。 */
  slot: string;
  name: string;
  nameEn: string;
  hint: string;
  cubeType: string;
  place: SlotPlace;
  core: boolean;
  /** 定義版本（`slots.version`）。 */
  version: string;
  /** 市集來源條目 id（更新時按它去拉新定義）。 */
  resourceId: string;
  /**
   * 定義本身有沒有新版本（跟市集來源條目的版本比）。
   *
   * 晶片要照這個講話：**已經是最新時不能再寫「點一下更新定義」** —— 那句話會讓人
   * 以為有新版，點下去才跳出「已經是最新」。判斷在 `services/marketplace.ts`，
   * 跟按下更新時的判斷是同一支。
   */
  update: DefinitionUpdateState;
  /** 市集上那個來源條目的版本（沒有＝`null`），只拿來寫滑鼠提示。 */
  marketVersion: string | null;
}

/**
 * 「總覽」的兩個檢視：機器人（綁定狀態）與骨架（插槽定義）。
 * 頁籤狀態放在網址（跟插槽頁的 `?tab=` 同一套做法）：重新整理、貼給別人都
 * 不會跑掉。
 */
const BINDING_VIEWS = [
  { id: "robot", label: "機器人", href: "/overview" },
  { id: "skeleton", label: "骨架", href: "/skeleton" },
] as const;

export type BindingViewTab = (typeof BINDING_VIEWS)[number]["id"];

/** 兩頁共用的頁籤列。 */
export function bindingViewTabs(current: BindingViewTab): string {
  return `<div class="mb-5 flex gap-1 border-b border-base-300" role="tablist">
    ${BINDING_VIEWS.map((view) => {
      const isActive = view.id === current;
      return `<a role="tab" aria-selected="${isActive}" href="${view.href}"
        class="-mb-px border-b-2 px-3 py-2 text-sm transition-colors ${
          isActive
            ? "border-primary font-medium"
            : "border-transparent text-base-content/60 hover:border-base-300 hover:text-base-content"
        }">${esc(view.label)}</a>`;
    }).join("")}
  </div>`;
}

/** 更新被擋下、等管理員決定「要不要強制更新」的那一個插槽。 */
export interface SkeletonForcePrompt {
  slot: string;
  name: string;
  /** 現在綁著的 Cube（`cubeId@version`），只拿來說明；沒綁定＝`null`。 */
  cubeRef: string | null;
  /** 不合的原因（例如「要求 audit.entry ^2.0，但這顆 Cube 只提供 1.0」）。 */
  reasons: string[];
  /** 要降級到的市集版本；只有「市集版本比較舊」時才有。 */
  downgrade?: string;
  /** 目前安裝的版本（降級時拿來說明從哪一版退回去）。 */
  installedVersion?: string;
}

export function adminSkeletonPage(input: {
  user: SessionUser;
  slots: SkeletonSlot[];
  force?: SkeletonForcePrompt | null;
  /** 跳出視窗的一句話（目前只有「定義已經是最新」，見路由 `?notice=`）。 */
  notice?: string | null;
  ok?: string | null;
  error?: string | null;
}): string {
  const { user, slots, force, notice, ok, error } = input;
  const counts = {
    core: slots.filter((slot) => slot.core).length,
    optional: slots.filter((slot) => !slot.core).length,
  };

  /*
   * 這一頁的資料（給右側助手）：頁面自己說明「骨架」是什麼、跟機器人頁差在哪、
   * 點下去會發生什麼。助手看不到畫面，沒有這段就只能憑路徑猜。
   */
  const pageModel: PageModel = {
    path: "/skeleton",
    title: "總覽 · 骨架",
    summary:
      "同一台機器人，只畫插槽定義：平台上有哪些插槽、定義各是哪一版（沒有綁定狀態）。",
    facts: [
      `目前插槽定義：核心 ${counts.core} 個、擴充（選配）${counts.optional} 個。`,
      "整台機器人是藍色的：骨架檢視沒有「就緒／待設定／異常」這些狀態色，藍色只代表「這是骨架」。",
      "點機器人的部位或下方的晶片＝把那個插槽的定義更新到市集上的最新版本；定義已經是最新時會跳一個「已經是最新」的視窗，不是壞掉。",
      "開發插槽的晶片可以刪除；最右邊的加號晶片通往市集，用來安裝新的插槽。",
      "新定義會讓現有 Cube 的契約不合時，會先問要不要強制更新，不會默默換掉。",
      "跟「機器人」頁籤（/overview）的差別：那邊看綁定狀態與能不能用，這邊只看定義與版本。",
    ],
  };

  return layout({
    title: "總覽 · 骨架",
    user,
    active: "/overview",
    pageModel,
    content: `
      ${pageHeader(
        "總覽 · 骨架",
        "骨架是插槽定義本身的檢視：哪些插槽存在、定義是哪一版。點頭或身體開那一組的插槽清單、點一列＝把那個插槽的定義更新到市集上的最新版本；開發插槽可以在晶片上刪除，最後一顆加號晶片通往市集安裝新插槽。",
      )}
      ${bindingViewTabs("skeleton")}
      ${flashBlock({ ok: ok ?? undefined, error: error ?? undefined })}
      ${force ? forceCard(force) : ""}
      ${notice ? noticeDialog(notice) : ""}
      ${updateForm()}
      <div class="mb-2 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-xs">
        <span class="badge badge-info">骨架檢視</span>
        <span class="text-base-content/60">核心插槽 ${esc(String(counts.core))} 個 · 選配插槽 ${esc(String(counts.optional))} 個</span>
      </div>
      <div class="mx-auto w-full max-w-2xl">${robotSVG(slots.map(toStatus), robotOptions(slots))}</div>
      ${slotDialogs(slots.map(toStatus), robotOptions(slots))}
      <div class="mt-3">${skeletonRack(slots)}</div>
      <p class="mb-6 mt-3 text-center text-[11px] text-base-content/50">
        整台是藍色的：骨架檢視沒有「就緒／待設定／異常」，顏色不代表狀態。
      </p>
    `,
  });
}

/**
 * 更新用的表單：整個頁面只有一份，部位與晶片都靠它送出。
 *
 * 為什麼不是每個部位各一個 `<form>`：SVG 裡不能放 `<form>`，部位只能掛 `onclick`
 * 去填這一顆 hidden 欄位再送出。晶片那邊雖然可以各用自己的表單，但兩邊共用同一支
 * 路由、同一份欄位，多一份表單只是多一個會走鐘的地方。
 */
function updateForm(): string {
  return `<form id="skeleton-update" method="post" action="/skeleton/slots/update" class="hidden">
    <input type="hidden" name="slot" value="" />
  </form>`;
}

/**
 * 「按了、但沒有東西可做」的結果（目前只有「定義已經是最新」）用視窗，而不是頁面上方
 * 一條綠字。
 *
 * 為什麼不用 flash：點的是機器人身上某一塊或某一顆晶片，視線停在那裡，訊息卻出現在
 * 頁面最上面 —— 會被當成「沒反應」再點一次。視窗就在視線中間，按「知道了」才消失。
 *
 * 用原生 `<dialog>`：ESC 關得掉、焦點鎖在裡面、背景自動變暗，不需要 Alpine，也不必
 * 自己實作遮罩。關掉之後網址還留著 `?notice=`（重新整理會再跳一次）—— 跟站上其他
 * flash（`?ok=`／`?error=`）的行為一致：重新整理就是再看一次同一個結果。
 */
function noticeDialog(message: string): string {
  return `<dialog id="skeleton-notice" class="ui-dialog">
    <div class="ui-dialog-card">
      <h2 class="text-base font-semibold">已經是最新</h2>
      <p class="mt-2 text-sm leading-6 text-base-content/70">${esc(message)}</p>
      <form method="dialog" class="mt-4 flex justify-end">
        <button class="btn btn-primary btn-sm" type="submit">知道了</button>
      </form>
    </div>
  </dialog>
  <script>document.getElementById("skeleton-notice")?.showModal();</script>`;
}

/** 部位 `<a>` 的點擊：填 slot 再送出上面那張表單。沒有 JavaScript 時就只是重新載入。 */
function clickUpdate(slot: string): string {
  return `onclick="var f=document.forms['skeleton-update'];if(!f)return true;f.elements.slot.value='${esc(slot)}';f.requestSubmit();return false;"`;
}

/**
 * 晶片上的狀態句：講**事實**（有沒有新版），不是一律叫人家點。
 *
 * 之前不分狀態都寫「點一下更新定義」，結果定義已經是最新的插槽看起來也像有更新 ——
 * 點下去才跳出「已經是最新」。`available` 才提到「點一下」。
 */
const CHIP_STATE: Record<DefinitionUpdateState, string> = {
  latest: "定義已經是最新",
  available: "有新定義 · 點一下更新",
  downgrade: "市集版本較舊",
  unknown: "點一下更新定義",
};

/**
 * 部位滑鼠提示的尾句（`RobotViewOptions.actionTextOf`）。
 *
 * 點下去的動作沒變（都是送更新），但**有沒有新版是逐個插槽不同的**：已經最新的那一塊
 * 若還寫「點一下更新定義」，等於宣告「這裡有待更新的東西」。
 */
const ACTION_TEXT: Record<DefinitionUpdateState, string> = {
  latest: "點一下重新比對版本",
  available: "點一下更新定義",
  downgrade: "點一下會說明為什麼不降級",
  unknown: "點一下會說明比不出版本的原因",
};

/** 給滑鼠提示（`title`）用的長句：說明現在這一版與市集那一版的關係。 */
function updateNote(slot: SkeletonSlot): string {
  switch (slot.update) {
    case "latest":
      return "定義已經是最新版";
    case "available":
      return `市集有更新的定義 v${slot.marketVersion ?? "?"}（目前 v${slot.version}），點一下更新`;
    case "downgrade":
      return `市集上的版本 v${slot.marketVersion ?? "?"} 比現在的 v${slot.version} 舊，不會降級`;
    case "unknown":
      return "比不出市集版本（尚未綁定市集或找不到來源條目），點一下會說明原因";
  }
}

/** 部位提示裡接在版本後面的一句話（`statusTextOf`）。 */
const STATE_SUFFIX: Record<DefinitionUpdateState, string> = {
  latest: "（已最新）",
  available: "（有新定義）",
  downgrade: "（市集版本較舊）",
  unknown: "",
};

function robotOptions(slots: SkeletonSlot[]) {
  // 部位（身上的插槽）也要跟著講狀態：滑鼠移上去看到的是「定義 v1.2.0（已最新）」，
  // 而不是一句看起來像「這裡有待更新的東西」的「點一下更新定義」。
  const stateOf = new Map(slots.map((slot) => [slot.slot, slot.update]));
  return {
    svgClass: "robot-skeleton",
    // 骨架沒有狀態色（整台藍），所以不寫 `data-state`／`data-eye`：留著的話「未綁定」
    // 還會畫成虛線，看起來像這一塊有問題。
    withState: false,
    // 左右手照畫，但不包連結：這一頁只處理插槽定義，手沒有狀態也沒有入口；
    // 可是切掉就變成斷手，所以留著當身體的一部分（純裝飾，不能點）。
    hrefOf: () => "#",
    anchorAttrs: (status: SlotStatus) => clickUpdate(status.slot),
    // 滑鼠提示的尾句也照狀態：已經是最新時不寫「點一下更新定義」（那句話等於宣告
    // 「這裡有待更新的東西」），寫成「再比對一次」—— 描述的仍是同一顆按鈕做的事。
    actionTextOf: (status: SlotStatus) =>
      ACTION_TEXT[stateOf.get(status.slot) ?? "unknown"],
    statusTextOf: (status: SlotStatus) =>
      `定義 v${status.version ?? "?"}${STATE_SUFFIX[stateOf.get(status.slot) ?? "unknown"]}`,
    title: "Ai-Cubes 插槽骨架",
    desc: "這是插槽定義的骨架檢視：每一塊是一個插槽定義，全部藍色代表顏色不代表狀態。點部位會把那個插槽的定義更新到市集上的最新版本；版本已經是最新時會跳出視窗告訴你。",
  } as const;
}

/** 把定義轉成 `robotSVG()` 認得的形狀（只有名字與位置會被用到）。 */
function toStatus(slot: SkeletonSlot): SlotStatus {
  return {
    slot: slot.slot,
    name: slot.name,
    nameEn: slot.nameEn,
    hint: slot.hint,
    cubeType: slot.cubeType,
    place: slot.place,
    core: slot.core,
    extraLinks: [],
    bound: false,
    installationId: null,
    // 骨架頁畫的是插槽定義，沒有「綁定中的 Cube」這回事。
    cubeName: null,
    configured: null,
    error: null,
    version: slot.version,
    update: null,
  };
}

/**
 * 更新定義前的確認卡：只有「會被擋一下」的情況才出現。
 *
 * 兩種：
 * - 新定義跟現在綁定的 Cube 不相容 → 更新後會解綁；
 * - 市集版本比已安裝的舊 → 降級（市集保留舊版是為了裝回去，不是自動降版）。
 *
 * 兩種同時發生時一起講，按鈕只有一顆，避免連按兩次確認。
 */
function forceCard(prompt: SkeletonForcePrompt): string {
  const incompatible = prompt.cubeRef !== null && prompt.reasons.length > 0;
  const downgrade =
    prompt.downgrade && prompt.installedVersion
      ? { from: prompt.installedVersion, to: prompt.downgrade }
      : null;
  const title = downgrade
    ? `「${esc(prompt.name)}」的定義要從 v${esc(downgrade.from)} 降級到 v${esc(downgrade.to)}`
    : `「${esc(prompt.name)}」的新定義與目前綁定的 Cube 不相容`;
  const lines: string[] = [];
  if (downgrade) {
    lines.push(
      `降級之後，綁定的 Cube 會改驗舊契約。確定要回到舊版再按。`,
    );
  }
  if (incompatible) {
    lines.push(
      `現在綁的是 <span class="font-mono">${esc(prompt.cubeRef ?? "")}</span>：${esc(
        prompt.reasons.join("；"),
      )}。更新會<strong>解除這個插槽的綁定</strong>（Cube 本身留在資源庫，之後可以再綁回去）。`,
    );
  }
  const label = incompatible
    ? downgrade
      ? "確認降級並解除綁定"
      : "強制更新並解除綁定"
    : "確認降級並更新";
  return `<div class="alert alert-warning mb-4 items-start">
    <div>
      <div class="font-semibold">${title}</div>
      <p class="mt-1 text-xs">${lines.join("</p><p class=\"mt-1 text-xs\">")}</p>
      <form method="post" action="/skeleton/slots/update" class="mt-2 flex flex-wrap gap-2">
        <input type="hidden" name="slot" value="${esc(prompt.slot)}" />
        <input type="hidden" name="force" value="1" />
        <button class="btn btn-error btn-sm" type="submit">${label}</button>
        <a class="btn btn-ghost btn-sm" href="/skeleton">取消</a>
      </form>
    </div>
  </div>`;
}

/**
 * 擴充排：晶片＝插槽定義，點晶片＝更新定義；可刪除的插槽多一顆刪除鈕；
 * 整排最後一顆是加號（去市集安裝新插槽）。
 */
function skeletonRack(slots: SkeletonSlot[]): string {
  const rack = slots.filter((slot) => slot.place === "dev");
  const label = `<div class="mb-2.5 flex items-center justify-center gap-2">
    <span class="text-[10px] font-semibold tracking-[0.18em] text-base-content/45">開發插槽</span>
    <span class="rounded-sm border border-base-300 bg-base-200 px-1.5 py-px font-mono text-[10px] leading-tight text-base-content/60">${esc(String(rack.length))}</span>
  </div>`;
  return `${label}<div class="flex flex-wrap items-start justify-center gap-3">${rack
    .map(skeletonChip)
    .join("")}${addChip()}</div>`;
}

function skeletonChip(slot: SkeletonSlot): string {
  // 名字可能很長（「人工智慧插槽」），`title` 留完整的一份；晶片上仍會被省略號截掉。
  // 提示句跟晶片上的狀態句同一件事：有沒有新版、點下去會怎樣。
  const title = `${slot.name}（${slot.nameEn}）：${updateNote(slot)}`;
  // 刪除鈕只出現在選配插槽上：核心插槽的定義是平台契約的一部分（`removeSlot()`
  // 也會拒絕），畫出來只是給人按了被擋。
  const remove = slot.core
    ? ""
    : `<form method="post" action="/skeleton/slots/${esc(slot.slot)}/delete" class="rack-chip-actions"
        onsubmit="return confirm('刪除這個插槽定義會直接解除它的 Cube 綁定，確定要刪除？')">
        <input type="hidden" name="force" value="1" />
        <button class="rack-chip-del" type="submit" title="刪除插槽定義（會先解綁）">刪除</button>
      </form>`;
  // 版本頁腳一定要是面板的**最後一個**子元素：它帶 `margin-top:auto`，只有直接掛在
  // 面板（flex column）底下才會被推到底。之前放在更新按鈕裡面，`margin-top:auto` 只把
  // 它推到自己那顆按鈕的底部，於是後面的刪除表單就疊到版本**下面**去了。
  return `<div class="rack-chip rack-chip-skeleton">
    <div class="rack-chip-face">
      <form method="post" action="/skeleton/slots/update" class="rack-chip-main">
        <input type="hidden" name="slot" value="${esc(slot.slot)}" />
        <button class="rack-chip-btn" type="submit" title="${esc(title)}">
          <img class="rack-chip-icon" src="/assets/icons/${esc(slotIconName(slot.slot))}.png" alt="" width="44" height="44" />
          <span class="rack-chip-name">${esc(slot.name)}</span>
          <span class="rack-chip-key">${esc(slot.nameEn)}</span>
          <span class="rack-chip-state">${esc(CHIP_STATE[slot.update])}</span>
          ${
            // 核心插槽沒有刪除鈕（`removeSlot()` 也會拒絕），這一行說明原因。
            // 它跟上面的狀態句是兩件事：狀態會被更新改變，核心身分不會。
            slot.core ? `<span class="rack-chip-core">核心插槽 · 不可刪除</span>` : ""
          }
        </button>
      </form>
      ${remove}
      <span class="rack-chip-version">v${esc(slot.version)}</span>
    </div>
  </div>`;
}

/**
 * 加號晶片：這裡不放「新增」表單 —— 插槽定義只能從貨架安裝（v1.52；市集只剩上線，
 * 那頁沒有上線時根本不存在），所以它是一條連到「我的貨架」的連結。
 */
function addChip(): string {
  return `<a class="rack-chip rack-chip-skeleton rack-chip-add" href="/shelf"
      title="到我的貨架安裝新的插槽定義（安裝後骨架與綁定頁都會多出這個插槽）">
    <div class="rack-chip-face">
      <span class="rack-chip-plus" aria-hidden="true">+</span>
      <span class="rack-chip-name">新增插槽</span>
      <span class="rack-chip-key">shelf</span>
    </div>
  </a>`;
}
