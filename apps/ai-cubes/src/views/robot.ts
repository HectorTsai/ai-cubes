/**
 * Ai-Cubes 插槽狀態機器人。
 *
 * 插槽的畫面分組由**插槽定義**（`slots.place` 與 `slots.part`）決定，這支檔案不認識
 * 任何插槽的 key：
 *
 *   head     頭＝Agent（`agent` 調度 ＋ `ai` 推理）：`place: "platform"` ＋ `part: "head"`
 *   platform 身體＝**內部**插槽（`place: "platform"`＝不對外，`/v1/slots/*` 打不到）：
 *            核心 `embedding`／`systemone`／`policy`／`schedule`，選配 `db`／`store`／
 *            `audit`／`upline`／`downstream`／`marketplace`
 *   public   機器人下方那一排＝**公開**插槽（`place: "public"`＝對外）：`auth`／`locale`
 *            （`coder`／`translation` 是內部插槽，v8.66 起在身體那一組）
 *
 * 頭與身體是**入口**：點下去開那一組的插槽清單（`slotDialogs()`），再點一顆晶片才
 * 進那個插槽的頁面。公開插槽不上身體，直接排在下方（`extensionRack()`）。
 *
 * **插槽一律是晶片**（v2.11.3／平台 §5.1）：對話框裡與下方那一排用的是同一顆
 * `slotChip()`，尺寸、斜角、狀態底色完全一樣 —— 差別只在點下去做什麼（連插槽頁
 * 或送「更新定義」的表單，見 `chipOf`）。
 *
 * **`place` 與 `part` 是兩個問題**：`place` 決定打不打得進來（`platform` 不對外、
 * `public` 對外），`part` 只決定畫在頭還是身體。頭的兩顆不對外，所以它們是
 * `place: "platform"` ＋ `part: "head"`——「畫在頭上」不代表「對外」。
 * **手腳是純裝飾**：不代表插槽、沒有 `data-state`、不包連結、不進眼睛。
 *
 * 分組只決定「出現在哪一份清單」，**不改變就緒判定的意思**：眼睛與 `isPlatformReady()`
 * 看的是 `core: true`（六顆），不是「身上那幾顆」。選配插槽（含平台組的
 * `audit`／`upline`／`downstream`／`marketplace` 與公開組的四顆）的異常不影響眼睛，
 * 入口的顏色也只算那一組的核心。
 *
 * SVG 裡每個部位是獨立的 `<g data-slot>`，顏色一律走 CSS 的 `[data-state]`
 * 規則（ok / warn / error / unset）—— 部位裡的填色與線條都用 `currentColor`，
 * 所以一整台同色系，不會有「白線」把身體切成兩半。
 *
 * **排程也在眼睛裡**：沒有排程就沒有週期性工作，它壞掉時「能不能動」的答案就是不能。
 * 市集不在眼睛裡 —— 它管的是「我給下線什麼」。
 *
 * 這支檔案只產生 HTML 字串：沒有 DOM、沒有事件、不知道任何位址。
 */

import type { SlotPart } from "@aicubes/shared";
import { slotHref } from "../services/slots";
import { slotIconName } from "../services/marketplace-icons";
import type { SlotStatus } from "../services/bootstrap";
import { esc } from "./layout";
import { t } from "../i18n";

// ---------- 座標小工具 ----------

type Pt = readonly [number, number];

const AXIS_X = 360;
const DEG = Math.PI / 180;

function r1(v: number): number { return Math.round(v * 10) / 10; }
function xy(p: Pt): string { return `${r1(p[0])} ${r1(p[1])}`; }
function add(a: Pt, b: Pt): Pt { return [a[0] + b[0], a[1] + b[1]]; }
function sub(a: Pt, b: Pt): Pt { return [a[0] - b[0], a[1] - b[1]]; }
function mulv(v: Pt, k: number): Pt { return [v[0] * k, v[1] * k]; }
function unit(a: Pt, b: Pt): Pt {
  const d = sub(b, a);
  const len = Math.hypot(d[0], d[1]) || 1;
  return [d[0] / len, d[1] / len];
}
function rot(v: Pt, deg: number): Pt {
  const c = Math.cos(deg * DEG);
  const s = Math.sin(deg * DEG);
  return [v[0] * c - v[1] * s, v[0] * s + v[1] * c];
}
function step(from: Pt, dir: Pt, dist: number): Pt { return add(from, mulv(dir, dist)); }
function mirror(p: Pt): Pt { return [AXIS_X * 2 - p[0], p[1]]; }

function capsule(a: Pt, b: Pt, wa: number, wb = wa): string {
  const theta = Math.atan2(b[1] - a[1], b[0] - a[0]);
  const steps = 9;
  const span = Math.PI / steps;
  const pts: Pt[] = [];
  for (let i = 0; i <= steps; i++) {
    const ang = theta + Math.PI / 2 + span * i;
    pts.push(add(a, [(Math.cos(ang) * wa) / 2, (Math.sin(ang) * wa) / 2]));
  }
  for (let i = 0; i <= steps; i++) {
    const ang = theta + (Math.PI * 3) / 2 + span * i;
    pts.push(add(b, [(Math.cos(ang) * wb) / 2, (Math.sin(ang) * wb) / 2]));
  }
  return `M${pts.map(xy).join('L')}Z`;
}
function skin(a: Pt, b: Pt, wa: number, wb?: number): string {
  return `<path class="skin" d="${capsule(a, b, wa, wb)}"/>`;
}
function mech(a: Pt, b: Pt, wa: number, wb?: number): string {
  return `<path class="mech" d="${capsule(a, b, wa, wb)}"/>`;
}
function dot(at: Pt, r: number, cls = 'mech'): string {
  return `<circle class="${cls}" cx="${r1(at[0])}" cy="${r1(at[1])}" r="${r1(r)}"/>`;
}
function seam(a: Pt, b: Pt, width = 2): string {
  return `<path class="line" d="M${xy(a)}L${xy(b)}" stroke-width="${width}" stroke-linecap="round"/>`;
}
function armShape(mapFn: (p: Pt) => Pt): string {
  const shoulder: Pt = [224, 298];
  const elbow: Pt = [202, 366];
  const wrist: Pt = [211, 426];
  const palm: Pt = [215, 448];
  const u = unit(wrist, palm);
  const inward: Pt = [u[1], -u[0]];
  const outward: Pt = [-u[1], u[0]];
  const knuckle = step(palm, u, -2);
  const shapes = [
    dot(mapFn(shoulder), 16),
    dot(mapFn(shoulder), 5.5, 'core'),
    skin(mapFn(shoulder), mapFn(elbow), 24, 16),
    dot(mapFn(elbow), 10.5),
    dot(mapFn(elbow), 3.5, 'core'),
    skin(mapFn(elbow), mapFn(wrist), 16, 12.5),
    mech(mapFn(step(step(wrist, u, -3), outward, 10)), mapFn(step(step(wrist, u, -3), outward, -10)), 6),
    skin(mapFn(wrist), mapFn(palm), 17, 24),
  ];
  for (const i of [-1, 0, 1]) {
    const base = step(knuckle, outward, i * 9);
    shapes.push(skin(mapFn(base), mapFn(step(base, rot(u, i * 16), 14)), 6.4, 5));
  }
  const thumbBase = step(step(wrist, u, 10), inward, 6);
  shapes.push(skin(mapFn(thumbBase), mapFn(step(thumbBase, rot(u, -45), 10)), 7, 5.5));
  shapes.push(`<path class="hit-line" d="M${xy(mapFn(shoulder))}L${xy(mapFn(elbow))}L${xy(mapFn(wrist))}L${xy(mapFn(palm))}"/>`);
  shapes.push(dot(mapFn(palm), 24, 'hit'));
  return shapes.join('');
}
function legShape(mapFn: (p: Pt) => Pt): string {
  const hip: Pt = [316, 444];
  const knee: Pt = [310, 512];
  const ankle: Pt = [306, 554];
  const collar: [Pt, Pt] = [[306, 551], [306, 566]];
  const upper: [Pt, Pt] = [[318, 565], [262, 562]];
  const sole: [Pt, Pt] = [[320, 577], [258, 573]];
  const shapes = [
    dot(mapFn(hip), 13),
    dot(mapFn(hip), 4.5, 'core'),
    skin(mapFn(hip), mapFn(knee), 24, 18),
    dot(mapFn(knee), 10.5),
    dot(mapFn(knee), 3.5, 'core'),
    skin(mapFn(knee), mapFn(ankle), 18, 13.5),
    mech(mapFn(collar[0]), mapFn(collar[1]), 19, 21),
    dot(mapFn(ankle), 9),
    dot(mapFn(ankle), 3, 'core'),
    skin(mapFn(upper[0]), mapFn(upper[1]), 24, 15),
    seam(mapFn([274, 555]), mapFn([270, 571])),
    `<path class="sole" d="${capsule(mapFn(sole[0]), mapFn(sole[1]), 12, 9)}"/>`,
  ];
  shapes.push(`<path class="hit-line" d="M${xy(mapFn(hip))}L${xy(mapFn(knee))}L${xy(mapFn(ankle))}"/>`);
  shapes.push(`<ellipse class="hit" cx="${r1(mapFn([291, 570])[0])}" cy="570" rx="42" ry="24"/>`);
  return shapes.join('');
}

// ---------- 部位幾何 ----------





const GEOMETRY: Record<string, string> = {
  head: `
    <circle class="mech" cx="360" cy="52" r="10"/>
    <path class="line" d="M360 60 V96" stroke-width="5"/>
    <rect class="mech" x="254" y="130" width="20" height="50" rx="10"/>
    <rect class="mech" x="446" y="130" width="20" height="50" rx="10"/>
    <rect class="skin" x="276" y="96" width="168" height="120" rx="34"/>
    <rect class="face" x="292" y="112" width="136" height="88" rx="22"/>
    <path class="line" d="M342 194 H378" stroke-width="4" stroke-linecap="round"/>
    <rect class="hit" x="262" y="34" width="196" height="196" rx="40"/>`,

  body: `
    <rect class="mech" x="342" y="212" width="36" height="32" rx="13"/>
    <rect class="skin" x="232" y="242" width="256" height="196" rx="32"/>
    <rect class="face" x="296" y="266" width="128" height="98" rx="20"/>
    <circle class="line" cx="360" cy="314" r="30"/>
    <circle class="core" cx="360" cy="314" r="11"/>
    <circle class="mech" cx="262" cy="272" r="5"/>
    <circle class="mech" cx="458" cy="272" r="5"/>
    <path class="line" d="M286 400 H330" stroke-width="3" stroke-linecap="round"/>
    <path class="line" d="M286 414 H318" stroke-width="3" stroke-linecap="round"/>
    <path class="line" d="M434 400 H390" stroke-width="3" stroke-linecap="round"/>
    <path class="line" d="M434 414 H402" stroke-width="3" stroke-linecap="round"/>
    <rect class="hit" x="224" y="232" width="272" height="216" rx="38"/>`,

  handLeft: armShape((p) => p),
  handRight: armShape(mirror),

  footLeft: legShape((p) => p),
  footRight: legShape(mirror),

};

/**
 * 機器人的兩個**入口**（不再是六個部位）。
 *
 * 肢體（手腳）留著純裝飾：少了手腳就不像機器人，但它們不再代表任何插槽。平台插槽
 * 依 `part` 分到頭（`head`）與身體（`body`），各是一個入口，點下去開那一組的插槽
 * 清單（`slotDialogs()`）；公開插槽（`place: "public"`）不上身體，直接排在機器人
 * 下方（`extensionRack()`）。
 */
interface RobotZone {
  /** 對話框 id 綴與 `data-zone` 的值（`robot-slots-<key>`）。 */
  key: "head" | "platform";
  /** 這個入口收哪個部位的平台插槽（`slots.part`）。 */
  part: SlotPart;
  /** 畫哪一塊幾何（`GEOMETRY` 的 key）。 */
  geometry: "head" | "body";
  /** 對話框標題與 aria 用的名字。 */
  label: string;
}

const ZONES: readonly RobotZone[] = [
  { key: "head", part: "head", geometry: "head", label: "Agent" },
  { key: "platform", part: "body", geometry: "body", label: "平台插槽" },
];

/**
 * 純裝飾的肢體：先畫（關節被身體蓋住才像同一台），不掛連結、不帶狀態。
 *
 * 沒有 `data-state` 時 `--c-neutral` 就是灰的（`services/uno.ts` 的 `.robot .part`），
 * 看起來是「這台的手腳」而不是「六個待綁定的插槽」。
 */
const DECOR_ORDER = ["footLeft", "footRight", "handLeft", "handRight"] as const;

// ---------- 渲染 ----------

const STATE_TEXT: Record<string, string> = {
  ok: "已就緒",
  warn: "待設定",
  error: "異常",
  unset: "未綁定",
};

/**
 * 「有新版」角標要畫在哪：入口右上角**外側**一點（viewBox 座標）。
 *
 * 刻意放在零件外面：畫在裡面會壓到臉、眼睛或關節，而且零件填色是半透明的，藍色
 * 襯在後面會透出來（等於把狀態色染掉）。放在外側就是一顆獨立的小藍標。
 *
 * 一個入口可能有多顆插槽，角標是**整個入口的**：任何一顆有新版就畫。
 */
const UPDATE_MARK: Record<string, Pt> = {
  head: [468, 84],
  platform: [502, 250],
};

/** 藍色角標：實心圓 ＋ 向上的箭頭（↑＝有更新可以升上去）。 */
function updateMark(place: string): string {
  const at = UPDATE_MARK[place];
  if (!at) return "";
  const [x, y] = at;
  return `<g class="update-mark" aria-hidden="true">
        <circle class="update-mark-dot" cx="${r1(x)}" cy="${r1(y)}" r="10"/>
        <path class="update-mark-arrow" d="M${r1(x)} ${r1(y + 4.4)}V${r1(y - 4.6)}M${r1(x - 4.2)} ${r1(y - 1)}L${r1(x)} ${r1(y - 4.8)}L${r1(x + 4.2)} ${r1(y - 1)}"/>
      </g>`;
}

export type RobotState = "ok" | "warn" | "error" | "unset";

/**
 * 一個插槽現在該是什麼顏色。
 *
 * 優先序：壞掉（紅）> 缺設定（橘）> 未綁（灰）> 就緒（綠）。
 * `configured === null`（cube 沒有必填項可判定）算就緒，不算待設定。
 */
export function slotState(status: SlotStatus | undefined): RobotState {
  if (!status || !status.bound) return "unset";
  if (status.error) return "error";
  return status.configured === false ? "warn" : "ok";
}

/**
 * 聚合狀態 —— 眼睛、以及**每個入口**都用這一個函式。
 *
 * 眼睛是全部核心插槽的聚合；頭那個入口是「agent ＋ agent ai」兩顆的聚合；身體那個
 * 是平台群組**核心**插槽的聚合（選配的 `audit`／`upline`／`downstream`／`marketplace`
 * 也在同一組，但**不算進去**：它們沒綁是正常狀態，算進來會讓每一台新裝的機器人
 * 一開始就是紅的）。
 *
 *   任一異常 → 紅（核心插槽壞掉，平台跑不起來）
 *   全部未綁 → 灰（還沒開始組裝）
 *   其餘     → 橘（還有插槽沒綁或沒填完）
 *   全部就緒 → 綠（現在真的在正常執行）
 *
 * 眼睛回答的是「**平台能不能執行**」，而平台自己的答案就是 `isPlatformReady()`：
 * 它把 `core: true` 的插槽全部綁定才算就緒（`services/bootstrap.ts`）。所以眼睛收
 * 的是**全部 `core: true`** 的插槽 —— 這裡刻意不看 `place`：入口怎麼分組是畫面的
 * 事，就緒判定是平台的事，兩者混在一起改一次分組就會悄悄改掉眼睛的意思。
 */
export function eyeState(states: RobotState[]): RobotState {
  if (states.includes("error")) return "error";
  if (states.length === 0 || states.every((state) => state === "unset")) return "unset";
  if (states.some((state) => state !== "ok")) return "warn";
  return "ok";
}

/**
 * 某個入口收了哪些插槽。
 *
 * 只收 `place: "platform"` 的：公開插槽（`public`）不上身體，排在下方那一排，
 * 所以任何入口都不會收到它們（回空陣列）。
 */
function zoneSlots(slots: SlotStatus[], zone: RobotZone): SlotStatus[] {
  return slots.filter(
    (slot) => slot.place === "platform" && (slot.part ?? "body") === zone.part,
  );
}

/** 入口的顏色：**只看核心插槽**，選配的不參與（理由見 `eyeState()` 的說明）。 */
function zoneStateOf(slots: SlotStatus[], zone: RobotZone): RobotState {
  return eyeState(zoneSlots(slots, zone).filter((slot) => slot.core).map(slotState));
}

/**
 * 整隻機器人：**只負責「看」與「開清單」**。
 *
 * 兩個入口（頭＝`agent`／`ai`，身體＝平台插槽）各自連到一個 `<dialog>`；裡面的晶片由
 * `slotDialogs()` 產生（一顆晶片＝一顆插槽，連到 `/bindings/<key>`）
 * （`views/admin.ts:adminSlotPage`）。`ai` 另有一頁 `/admin/ai` 調端點與金鑰，但
 * 在這裡跟其他插槽一樣：先點進插槽頁，再從那裡連過去。
 *
 * 沒有 JavaScript 時這兩個入口不會開清單（`<dialog>` 沒有 `showModal()` 就永遠不
 * 顯示）；每一顆插槽都還有自己的頁面 `/bindings/<key>`，所以不會走不到綁定頁。
 *
 * 這裡沒有任何表單，也不認識任何 cube 的欄位 —— 設定頁長什麼樣子由 cube
 * 自己帶的 schema 決定。
 */
/**
 * 畫機器人時的少量開關。**預設值就是把「平台綁定頁」畫成現在這樣**，所以不傳
 * 參數的呼叫端行為完全不變。
 *
 * 為什麼要做成參數而不是複製一份：骨架頁（`views/skeleton.ts`，`/skeleton`）
 * 畫的是同一台機器人、同一份零件座標，只是每一塊代表「插槽定義」、顏色全是藍色、
 * 點下去是更新定義。零件座標是最貴的資產（幾百行路徑），複製一份等於以後每次
 * 改比例都要改兩個地方，而且一定會有人只改一個。
 */
export interface RobotViewOptions {
  /** 最外層 `<svg>` 多掛的 class。骨架頁用 `robot-skeleton` 讓整台（含眼睛）轉藍。 */
  svgClass?: string;
  /** 晶片連到哪；預設是那一插槽自己的頁面（`/bindings/<key>`）。 */
  hrefOf?: (status: SlotStatus) => string;
  /**
   * 要不要把狀態寫進 `data-state` / `data-eye`。
   *
   * 骨架頁關掉：那裡的顏色不是狀態，全部交給 CSS。留著的話「未綁定」還會畫成
   * 虛線，看起來像這一塊有問題。
   */
  withState?: boolean;
  /**
   * 對話框裡的插槽要怎麼畫（預設 `slotChip()`：一顆連到插槽頁的晶片）。
   *
   * 骨架頁（`/skeleton`）換成自己的 `skeletonChip()`：那邊的晶片是「更新定義」的
   * `<form>`、選配插槽還帶刪除鈕。**只換晶片、不換版面** —— 對話框的分段、小標與
   * 計數還是 `slotDialogs()` 的事，兩個頁面才不會一頁晶片、一頁列表（v2.11.3）。
   */
  chipOf?: (status: SlotStatus) => string;
  /**
   * 對話框要不要附上**插槽定義的管理入口**（底部「安裝新插槽」→ `/shelf`）。
   *
   * 只有骨架頁給 `true`：它在管定義。機器人頁（`/overview`）**只負責看**。
   */
  manage?: boolean;
  /** 對話框標題下面那一句（預設「點一顆晶片進入那一插槽的綁定與設定。」）。 */
  dialogHint?: string;
  title?: string;
  desc?: string;
}

export function robotSVG(slots: SlotStatus[], options: RobotViewOptions = {}): string {
  const withState = options.withState ?? true;

  // 肢體：純裝飾。永遠畫（切掉就變成斷手斷腳），但不掛連結、不帶狀態。
  const decor = DECOR_ORDER.map(
    (part) => `<g class="part part-${part}" aria-hidden="true">${GEOMETRY[part]}</g>`,
  ).join("\n  ");

  // 眼睛收的是**全部核心插槽**，不是「身上那些」：分組（`place`）改了不該順便
  // 改掉眼睛的意思，所以這裡只看 `core`。
  const eye = eyeState(slots.filter((slot) => slot.core).map(slotState));

  const zones = ZONES.map((zone) => {
    const members = zoneSlots(slots, zone);
    const state = zoneStateOf(slots, zone);
    const core = members.filter((slot) => slot.core);
    const ready = core.filter((slot) => slotState(slot) === "ok").length;
    const update = members.filter((slot) => slot.update);
    const updateNote = update.length
      ? `${t("，有")} ${update.length} ${t("顆插槽可更新（")}${update
          .map((slot) => `${slot.name} ${slot.update!.toVersion}`)
          .join(t("、"))}${t("）")}`
      : "";

    // 一個插槽定義都沒裝（骨架頁剛起步）時只畫幾何：包成連結會點到一個空清單。
    if (members.length === 0) {
      return `<g class="part part-${zone.geometry}" data-zone="${zone.key}" aria-hidden="true">${GEOMETRY[zone.geometry]}</g>`;
    }

    const count = core.length ? `${t("核心")} ${ready}/${core.length} ${t("就緒")}` : t("沒有核心插槽");
    const title = esc(`${t(zone.label)}${t("：")}${t(STATE_TEXT[state] ?? state)}${t("（")}${count}${t("）")}${updateNote}`);
    const aria = esc(`${t(zone.label)}${t("：")}${t(STATE_TEXT[state] ?? state)}${t("，")}${count}${updateNote}${t("，點開插槽清單")}`);
    const dialogId = `robot-slots-${zone.key}`;
    return `<a class="part-link" href="#${dialogId}" data-robot-dialog="${zone.key}" aria-haspopup="dialog" aria-label="${aria}">
      <g class="part part-${zone.geometry}" data-zone="${zone.key}"${
        withState ? ` data-state="${state}"` : ""
      }${update.length ? ` data-update="1"` : ""}>
        <title>${title}</title>${GEOMETRY[zone.geometry]}${update.length ? updateMark(zone.key) : ""}
      </g>
    </a>`;
  }).join("\n  ");

  const svgClass = options.svgClass ? `robot ${options.svgClass}` : "robot";

  return `<svg class="${svgClass}" viewBox="40 26 660 600" role="img" aria-labelledby="robot-title robot-desc">
    <title id="robot-title">${esc(options.title ?? t("Ai-Cubes 插槽狀態"))}</title>
    <desc id="robot-desc">${esc(
      options.desc ??
        t("機器人有兩個入口，顏色代表那一組最差的狀態：綠＝就緒、橘＝待設定、紅＝異常、灰虛線＝未綁定。頭是 Agent（agent 調度與 agent ai 推理兩顆插槽），身體是內部插槽（place: platform，不對外；policy、schedule、embedding、systemone 四顆核心，以及 db、store、audit、upline、downstream、marketplace、coder、translation 這些選配）。點頭或身體會開那一組的插槽晶片，再點一顆晶片進入那一插槽的綁定與設定頁。入口右上角有藍色向上箭頭＝這一組有插槽的 Cube 有更新的已發佈版本（狀態色不變）。眼睛是全部核心插槽的整體狀態，全部就緒才會變綠。下方是公開插槽（place: public，對外；auth、locale），它們的異常不影響眼睛。"),
    )}</desc>
    <ellipse class="ground" cx="360" cy="598" rx="178" ry="18"/>
    ${decor}
    ${zones}
    <g class="eyes"${withState ? ` data-eye="${eye}"` : ""}>
      <circle class="eye" cx="328" cy="152" r="15"/>
      <circle class="eye" cx="392" cy="152" r="15"/>
      <circle class="eye-core" cx="328" cy="152" r="5.5"/>
      <circle class="eye-core" cx="392" cy="152" r="5.5"/>
    </g>
  </svg>`;
}

/** 有新版用的藍色角標（↑）：位置在 chip 的左上空角，樣式在 `services/uno.ts` 的 RACK_CSS。 */
const UPDATE_PIN = `<svg class="rack-chip-pin" viewBox="0 0 20 20" aria-hidden="true">
          <circle cx="10" cy="10" r="8"/>
          <path d="M10 14.2V6.4M6.3 9.5L10 5.5L13.7 9.5"/>
        </svg>`;

/** 對話框 id：`robot-slots-<zone.key>`。測試與開窗程式都靠它找元素。 */
export function slotDialogId(zone: string): string {
  return `robot-slots-${zone}`;
}

/**
 * 一顆插槽晶片（`.rack-chip`）—— **對話框裡與下方那一排共用同一顆**。
 *
 * 一顆＝一顆插槽：外框一圈狀態色、面板同色淡底，裡面是插槽圖示、中文名、英文副名、
 * 狀態一句話、綁定中的 Cube、附屬頁面連結（`extraLinks`）與貼底的版本頁腳。面板本身
 * 連到那一插槽自己的頁面（`/bindings/<key>`）。
 *
 * 形狀與尺寸的規格在平台 §5.1／`services/uno.ts` 的 `RACK_CSS`；這裡只決定**內容**。
 * 為什麼晶片不是一條連結：`extraLinks` 也是連結，而 `<a>` 不能包 `<a>` —— 外層當容器、
 * 面板與資料頁各自是連結，點哪裡都到得了。
 *
 * 別的頁面要換掉「點下去做什麼」時走 `options.chipOf`（骨架頁的更新表單），不要另外
 * 複製一份外框：v8.67 之前對話框是列表、下方是晶片，同一顆插槽兩頁長得不一樣。
 */
export function slotChip(status: SlotStatus, options: RobotViewOptions = {}): string {
  const state = slotState(status);
  const statusText = status.error ?? t(STATE_TEXT[state] ?? state);
  // 「已就緒」本身沒有說綁了誰 —— 看起來就像「還沒綁定」。所以晶片多一行寫出綁定的
  // Cube 名稱；沒綁定（或安裝已遺失）時不畫這一行。
  const boundNote = status.bound && status.cubeName ? `${t("已綁定")} ${status.cubeName}` : "";
  const update = status.update;
  // 有新版＝左上的藍色 ↑（跟機器人部位的角標同一套語言，平台規劃書 §5.1）。
  // 狀態底色不動 —— 兩件事同時成立，把整塊塗藍會把「就緒」吃掉。
  const updateNote = update ? `${t("，有新版本")} ${update.toVersion}${t("（目前")} ${update.fromVersion}${t("）")}` : "";
  const title = esc(
    `${status.name}${t("（")}${status.nameEn}${t("）：")}${statusText}${boundNote ? `${t("，")}${boundNote}` : ""}${updateNote}${t("，點開綁定與設定")}`,
  );
  // 版本永遠佔一行的位置（沒綁定時是空的）：少了這一行，同排 chip 的圖示會上下
  // 差一個行高，看起來像沒對齊。
  const version = `<span class="rack-chip-version">${status.version ? `v${esc(status.version)}` : ""}</span>`;
  // 插槽自己的資料頁（例：audit → 稽核紀錄）放**chip 裡面**、狀態的正下方：
  // 掛在晶片外面會把整排往下拉（一個插槽帶三四條連結就更長），掛在裡面只是那一張
  // chip 長一點。`extraLinks` 是陣列，一條一行往下疊；空陣列就不畫容器（連那條
  // 虛線分隔線也不畫）。標籤可能被省略號截掉，所以每一條都帶 `title`。
  const links =
    status.extraLinks.length > 0
      ? `<span class="rack-chip-links">${status.extraLinks
          .map(
            (link) =>
              `<a class="rack-chip-link" href="${esc(link.href)}" title="${esc(link.label)}">${esc(link.label)}</a>`,
          )
          .join("")}</span>`
      : "";
  return `<div class="rack-chip" data-state="${state}" data-slot="${esc(status.slot)}">
      <div class="rack-chip-face">
        <a class="rack-chip-main" href="${esc(options.hrefOf?.(status) ?? slotHref(status.slot))}" title="${title}">
          ${update ? UPDATE_PIN : ""}
          <img class="rack-chip-icon" src="/assets/icons/${esc(slotIconName(status.slot))}.png" alt="" width="44" height="44" />
          <span class="rack-chip-name">${esc(status.name)}</span>
          <span class="rack-chip-key">${esc(status.nameEn)}</span>
          <span class="rack-chip-state">${esc(statusText)}</span>
          ${boundNote ? `<span class="rack-chip-bound" title="${esc(boundNote)}">${esc(boundNote)}</span>` : ""}
        </a>
        ${links}
        ${version}
      </div>
    </div>`;
}

/**
 * 機器人兩個入口的插槽清單（原生 `<dialog>`）。
 *
 * **頭**列 agent 與 agent ai；**身體**列平台插槽，而且分「核心／選配」兩段 ——
 * `audit`／`upline`／`downstream`／`marketplace` 沒綁是**正常狀態**，跟四顆必綁的
 * 核心插槽混在一起排，會被讀成「這一頁壞了」。
 *
 * **裡面是晶片，不是列表**（v2.11.3）：跟機器人下方那一排用同一顆 `slotChip()`。
 * 對話框用 `ui-dialog-rack`（44rem）：一列剛好四顆 132px 的晶片，12 顆平台插槽排三列；
 * 頭那兩顆置中。
 *
 * 為什麼用對話框而不是展開一整區：這一頁的主體是機器人與下方的公開插槽，把 12 顆
 * 平台插槽都攤開會讓「這台能不能執行」被淹掉。清單是「點進去看」的細節，不是首屏。
 *
 * 沒有 JavaScript 時 `<dialog>` 不會被打開；晶片本身不靠指令碼，但藏在對話框裡，
 * 所以那一組會看不到（插槽頁 `/bindings/<key>` 仍然直接打得開）。
 */
export function slotDialogs(slots: SlotStatus[], options: RobotViewOptions = {}): string {
  // 晶片預設是「連插槽頁」，骨架頁用 `chipOf` 換成「更新定義」的表單晶片。
  const chipOf = options.chipOf ?? ((status: SlotStatus) => slotChip(status, options));
  const grid = (members: SlotStatus[]): string =>
    `<div class="flex flex-wrap items-start justify-center gap-2.5">${members.map(chipOf).join("")}</div>`;
  const dialogs = ZONES.map((zone) => {
    const members = zoneSlots(slots, zone);
    const core = members.filter((slot) => slot.core);
    const optional = members.filter((slot) => !slot.core);
    // 只有同時有核心與選配時才分段：兩段標題在只有兩顆插槽的頭上看起來很蠢。
    const section = (label: string, items: SlotStatus[]): string =>
      items.length === 0
        ? ""
        : `<div>
              <div class="mb-1.5 flex items-center gap-2">
                <span class="text-[10px] font-semibold tracking-[0.18em] text-base-content/45">${esc(label)}</span>
                <span class="rounded-sm border border-base-300 bg-base-200 px-1.5 py-px font-mono text-[10px] leading-tight text-base-content/60">${esc(String(items.length))}</span>
              </div>
              ${grid(items)}
            </div>`;
    const split = optional.length > 0;
    const list =
      members.length === 0
        ? `<p class="mt-4 text-sm text-base-content/60">${esc(t("還沒有安裝這一組的插槽定義。"))}</p>`
        : `<div class="mt-4 space-y-4">${
            split
              ? `${section(t("核心插槽"), core)}${section(t("選配插槽"), optional)}`
              : grid(members)
          }</div>`;
    const ready = core.filter((slot) => slotState(slot) === "ok").length;
    const hint = core.length
      ? `${t("核心")} ${ready}/${core.length} ${t("就緒")}${optional.length ? `${t("，選配")} ${optional.length} ${t("顆")}` : ""}${t("。")}`
      : "";
    // `ui-dialog-rack`（44rem）：四顆 132px 的晶片加間距要 558px，38rem 只放得下三顆
    // （扣掉內距與捲軸），12 顆平台插槽會多一列。
    return `<dialog id="${slotDialogId(zone.key)}" class="ui-dialog ui-dialog-rack" aria-labelledby="${slotDialogId(zone.key)}-title">
      <div class="ui-dialog-card">
        <div class="flex items-start justify-between gap-3">
          <div class="min-w-0">
            <h2 id="${slotDialogId(zone.key)}-title" class="text-base font-semibold">${esc(t(zone.label))}</h2>
            <p class="mt-1 text-xs leading-5 text-base-content/60">${esc(hint)}${esc(options.dialogHint ?? t("點一顆晶片進入那一插槽的綁定與設定。"))}</p>
          </div>
          <button type="button" class="btn btn-ghost btn-sm" data-robot-dialog-close aria-label="${esc(t("關閉"))}">✕</button>
        </div>
        ${list}
        <div class="mt-5 flex flex-wrap items-center justify-end gap-2">
          ${
            // 骨架頁：插槽定義只能從貨架安裝（沒有第二種來源），所以這裡是去貨架的連結。
            // 只有平台那一組需要：公開插槽那一排已經有加號晶片了。
            options.manage && zone.key === "platform"
              ? `<a class="btn btn-ghost btn-sm" href="/shelf">${esc(t("安裝新插槽"))}</a>`
              : ""
          }
          <button type="button" class="btn btn-ghost btn-sm" data-robot-dialog-close>${esc(t("關閉"))}</button>
        </div>
      </div>
    </dialog>`;
  }).join("\n");

  return `${dialogs}
${SLOT_DIALOG_BOOT}`;
}

/**
 * 開窗的程式：**原生 JS**，不放 Alpine。
 *
 * 這一頁只有兩個入口，用 `querySelectorAll` 綁一次就好；`<dialog>` 本身已經給了
 * 遮罩、ESC 關閉與焦點鎖定，不需要自己實作。
 *
 * 沒有 `<dialog>`／`showModal` 的瀏覽器（很舊）就讓連結照原樣跳 —— 寧可跳到
 * `#robot-slots-*`（看不到東西），也不要在那裡拋錯讓整頁的腳本停掉。
 */
const SLOT_DIALOG_BOOT = `<script>
(function () {
  function closeOf(button) {
    var dialog = button.closest('dialog');
    if (dialog) dialog.close();
  }
  document.querySelectorAll('[data-robot-dialog]').forEach(function (trigger) {
    trigger.addEventListener('click', function (event) {
      var dialog = document.getElementById('robot-slots-' + trigger.getAttribute('data-robot-dialog'));
      if (!dialog || typeof dialog.showModal !== 'function') return;
      event.preventDefault();
      dialog.showModal();
    });
  });
  document.querySelectorAll('[data-robot-dialog-close]').forEach(function (button) {
    button.addEventListener('click', function () { closeOf(button); });
  });
})();
</script>`;

/**
 * 機器人**下方**那一排：公開插槽（`place: "public"`），一排直立 chip，點下去進那一插槽
 * 自己的頁面（`/bindings/<key>`）。
 *
 * 為什麼公開插槽不在機器人身上：它們不是平台執行流程的一部分，而是**對外的那幾扇門**
 * （`auth` 是擁有者 App 的帳號系統、`locale` 是界面支援哪些語言），壞掉不影響平台
 * 能不能跑。把它們畫進機器人會讓「這台能不能執行」看不出來。`db`／`store` 是內部
 * 插槽（`platform`），`coder`（`ask_coder` 用的模型）與 `translation`（介面渲染與
 * Cube 注入用的引擎）也是 —— 前端不直接叫它們，所以在身體那組（v8.66）。
 *
 * chip 的形狀、內容與狀態色全部是 `slotChip()` 的事（平台規劃書 §5.1）：上下長、左右短，
 * 右上與左下斜角切邊（`clip-path`），外框一圈狀態色、面板是同一狀態色的淡底 ——
 * **底色就是狀態**，所以晶片上沒有狀態圓點：一顆 6px 的點要貼著看才知道顏色，整塊
 * 底色遠遠就分得出來。這一排只決定「排幾顆、小標與數量」。
 *
 * 為什麼是直的不是橫的：橫卡片一次只放得下一兩個字，插槽一多就變成一長條難以對齊
 * 的表格；直立 chip 像插槽本身（模組、卡匣），數量再多也是整齊的一排。
 *
 * 圖示走 `services/marketplace-icons.ts` 的同一份對照表（`db` → `database.png`），
 * 不另外維護第二份「插槽 → 圖」。
 *
 * 完全沒有公開插槽時顯示一個虛線的位置說明，讓「這裡之後會長出東西」看得見。
 * 有插槽時先一行小標 ＋ 數量（「公開插槽（對外）4」），讓這一排讀起來是一架子插槽，
 * 不是幾張飄著的卡片。
 *
 * 插槽帶來的附屬頁面（`extraLinks`）排在 chip **裡面**、狀態下方（見 `slotChip()`）。
 *
 * 公開插槽的異常**不會**傳染給眼睛（眼睛只代表核心插槽能不能執行）：壞掉的 chip
 * 自己轉紅、出現在總覽摘要，但機器人眼睛該綠還是綠。
 */
export function extensionRack(slots: SlotStatus[], options: RobotViewOptions = {}): string {
  // 公開插槽 = 定義裡 `place: "public"` 的插槽。沒有就畫一條提示，不畫空框。
  const rack = slots.filter((slot) => slot.place === "public");
  if (rack.length === 0) {
    return `<div class="flex flex-wrap items-center justify-center gap-2">
      <span class="rounded-lg border border-dashed border-base-300 px-3 py-1.5 text-[11px] text-base-content/50">
        ${esc(t("公開插槽（對外）：place 是 public 的插槽會排在這裡 —— 它們的動作走 /v1/slots/:slot/:method"))}
      </span>
    </div>`;
  }

  // 對話框裡與這一排是同一顆晶片：外框、狀態色、圖示、版本頁腳都交給 `slotChip()`。
  const items = rack.map((status) => options.chipOf?.(status) ?? slotChip(status, options)).join("");

  // 小標 ＋ 數量：這一排讀起來是「一架子插槽」，而不是幾張飄著的卡片。
  const label = `<div class="mb-2.5 flex items-center justify-center gap-2">
    <span class="text-[10px] font-semibold tracking-[0.18em] text-base-content/45">${esc(t("公開插槽（對外）"))}</span>
    <span class="rounded-sm border border-base-300 bg-base-200 px-1.5 py-px font-mono text-[10px] leading-tight text-base-content/60">${esc(String(rack.length))}</span>
  </div>`;

  return `${label}<div class="flex flex-wrap items-start justify-center gap-3">${items}</div>`;
}
