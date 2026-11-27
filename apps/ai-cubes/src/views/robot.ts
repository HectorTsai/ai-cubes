/**
 * Ai-Cubes 插槽狀態機器人。
 *
 * 機器人身上的每一塊，是一個插槽或一個捷徑（見 `services/slots.ts`）：
 *
 *   頭＝ai、身體＝agent、左腳＝db、右腳＝store、
 *   左上＝auth（鑰匙）、右上＝policy（警章）、
 *   右腳旁＝schedule（鬧鐘）、
 *   左手＝Skill 管理、右手＝Assistant 管理（捷徑，不是插槽）
 *
 * **身上七個位子＝七個核心插槽**（`core: true`，不可刪除）。這不是巧合，是規則：
 * 可用肢體用完了就是上限，之後的插槽一律是選配、放下方擴充排（`place: "rack"`）。
 * 市集插槽就是這樣退下來的（v1.3.0 起 `core: false`、`place: "rack"`）：它給的是
 * **下線的貨**，不是這台機器人能不能執行的一部分。
 * 哪個插槽畫在哪個位子由**插槽定義**（`slots.place`）決定，這支檔案不認識
 * 任何插槽的 key —— 加一個核心插槽不必改這裡。
 *
 * SVG 裡每個部位是獨立的 `<g data-slot>`，顏色一律走 CSS 的 `[data-state]`
 * 規則（ok / warn / error / unset）—— 部位裡的填色與線條都用 `currentColor`，
 * 所以一整台同色系，不會有「白線」把身體切成兩半。
 *
 * 左右手不是插槽、**沒有東西可以綁**，所以固定 `ok`（綠）：灰＝未綁定，畫成灰
 * 會讓人以為「這兩隻手還沒裝好、要去綁東西」。綠只影響這兩塊，`states` 不收
 * 捷徑，眼睛不會因為手而變綠。
 *
 * **骨架頁（`handLink: false`）手照畫，只是不包連結**：那一頁只回答「有哪些插槽
 * 定義」，手不是插槽、沒有定義可以更新，所以點它不該有反應 —— 但手是這台機器人的
 * 一部分，切掉會變成「斷手」，看起來像壞掉。所以手照樣畫出來、照樣是藍的（骨架色），
 * 只是不進 `<a>`、沒有 hover 高亮、游標也不是手指。平台綁定頁則相反 —— 手就是
 * Skill／Assistant 管理頁的入口。
 *
 * 眼睛不屬於任何部位：它是**身上全部核心插槽的總狀態**，只有全部就緒才是綠的
 * （見 `eyeState`）。核心插槽的定義就是「平台就緒的必要條件」（`isPlatformReady()`
 * 用 `core: true` 判斷），所以綠眼睛＝平台真的可以執行；選配插槽（`place: "rack"`）
 * 的異常不影響眼睛。**排程也在眼睛裡**：沒有排程就沒有週期性工作，它壞掉時
 * 「能不能動」的答案就是不能。市集不在眼睛裡 —— 它管的是「我給下線什麼」。
 *
 * 這支檔案只產生 HTML 字串：沒有 DOM、沒有事件、不知道任何位址。
 */

import { ROBOT_LINKS, slotHref } from "../services/slots";
import { slotIconName } from "../services/marketplace-icons";
import type { SlotStatus } from "../services/bootstrap";
import { esc } from "./layout";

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

/**
 * 鑰匙（左上，auth）：環 ＋ 柄 ＋ 兩齒。
 *
 * 畫成「躺在肩膀上的一把鑰匙」而不是一個圓形徽章 —— 圓形會被誤認成狀態燈，
 * 鑰匙的輪廓一眼就知道是「進得來的資格」。
 */
const KEY = `
  <circle class="skin" cx="166" cy="116" r="12"/>
  <circle class="hole" cx="166" cy="116" r="4.5"/>
  <path class="mech-stroke" d="M178 116 H224" stroke-width="7"/>
  <path class="mech-stroke" d="M210 116 V129" stroke-width="6"/>
  <path class="mech-stroke" d="M222 116 V126" stroke-width="6"/>
  <rect class="hit" x="146" y="96" width="92" height="46" rx="14"/>`;

/**
 * 警章（右上，policy）：盾牌 ＋ 五角星。
 *
 * 盾代表「守衛」，星代表「規則」；兩者都是既有符號，不需要圖說。
 */
const BADGE = `
  <path class="skin" d="M504 96 H556 V124 Q556 146 530 155 Q504 146 504 124 Z"/>
  <polygon class="star" points="530 105 533.5 115 544 115.2 535.8 121.5 538.8 131.6 530 125.6 521.2 131.6 524.2 121.5 516 115.2 526.5 115"/>
  <rect class="hit" x="496" y="88" width="68" height="76" rx="14"/>`;

/**
 * 購物袋（左腳旁，`bagLeft`）：提把 ＋ 梯形袋身 ＋ 袋口折邊。
 *
 * **目前沒有插槽用它**：市集插槽自 v1.3.0 起是選配、放擴充排（它給的是「下線的
 * 貨」，不是這台機器人身上的部位）。幾何留著是因為 `bagLeft` 仍是合法的 `place`，
 * 舊插槽定義還可能帶這個值 —— 有插槽指到這裡就會照畫。
 *
 * 為什麼是購物袋而不是雲端或清單圖示：把東西拿回來（下載套件）的動作，袋子是
 * 唯一不需要圖說的符號。放在左腳外側、畫在腳**之前**，提把碰到腳踝的地方會被
 * 腳蓋住 —— 看起來像掛在腳邊，而不是飄在地上。
 *
 * 袋身用 `skin`（淡底＋外框）、提把用 `mech-stroke`（實線）：跟鑰匙、警章同一套
 * 筆觸，顏色一律走 `currentColor`，所以綁定頁會跟著狀態色、骨架頁自動整台藍。
 */
const BAG = `
  <path class="skin" d="M198 506 H242 L252 574 H188 Z"/>
  <path class="line" d="M196 506 H244" stroke-width="3" stroke-linecap="round"/>
  <path class="mech-stroke" d="M206 506 C206 484 213 475 220 475 C227 475 234 484 234 506" stroke-width="5"/>
  <path class="line" d="M204 528 H236" stroke-width="2" stroke-linecap="round"/>
  <path class="line" d="M202 542 H238" stroke-width="2" stroke-linecap="round"/>
  <circle class="core" cx="220" cy="560" r="4"/>
  <rect class="hit" x="184" y="466" width="74" height="112" rx="14"/>`;

/**
 * 鬧鐘（右腳旁，schedule）：鐘面 ＋ 兩顆鈴 ＋ 指針 ＋ 兩隻腳。
 *
 * 排程插槽回答「什麼時候該做什麼」，鬧鐘是最短的那句話。它跟購物袋（左腳旁）左右對稱，
 * 也畫在腳**之前**（被腳蓋住重疊處）。指針固定停在 12:15 —— 不是現在時間：
 * 這是圖示，不是時鐘，會動的鐘會讓人以為它在倒數。
 */
const CLOCK = `
  <circle class="mech" cx="474" cy="486" r="8"/>
  <circle class="mech" cx="526" cy="486" r="8"/>
  <rect class="mech" x="494" y="479" width="12" height="12" rx="4"/>
  <circle class="skin" cx="500" cy="516" r="30"/>
  <circle class="face" cx="500" cy="516" r="23"/>
  <path class="mech-stroke" d="M500 516 V497" stroke-width="4.4"/>
  <path class="mech-stroke" d="M500 516 H514" stroke-width="3.6"/>
  <circle class="core" cx="500" cy="516" r="4"/>
  <path class="mech-stroke" d="M487 543 L479 562" stroke-width="4.4"/>
  <path class="mech-stroke" d="M513 543 L521 562" stroke-width="4.4"/>
  <rect class="hit" x="462" y="466" width="84" height="112" rx="14"/>`;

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

  /** 腳邊的配件：畫在腳之前（重疊處被腳蓋住，看起來是「掛在腳邊」）。 */
  bagLeft: BAG,
  clockRight: CLOCK,

  badgeLeft: KEY,
  badgeRight: BADGE,
};

/**
 * 畫的順序：先腳邊配件、再腳、再手、再身體、最後頭與徽章（關節被身體蓋住才像同一台）。
 *
 * 配件排在最前面：袋子與鬧鐘的提把／鈴會碰到腳踝，先畫它們，腳就壓在上面，
 * 看起來是「掛著」而不是「貼在前面」。
 */
const DRAW_ORDER: readonly string[] = [
  "bagLeft",
  "footLeft",
  "clockRight",
  "footRight",
  "handLeft",
  "handRight",
  "body",
  "head",
  "badgeLeft",
  "badgeRight",
];

// ---------- 渲染 ----------

const STATE_TEXT: Record<string, string> = {
  ok: "已就緒",
  warn: "待設定",
  error: "異常",
  unset: "未綁定",
};

/** 位置的中文說法（給 tooltip 用，不給人看程式碼裡的名字）。 */
const PLACE_TEXT: Record<string, string> = {
  head: "頭部",
  body: "身體",
  handLeft: "左手",
  handRight: "右手",
  footLeft: "左腳",
  footRight: "右腳",
  badgeLeft: "左上",
  badgeRight: "右上",
  bagLeft: "左腳旁",
  clockRight: "右腳旁",
};

/**
 * 「有新版」角標要畫在哪：每塊零件右上角**外側**一點（viewBox 座標）。
 *
 * 刻意放在零件外面：畫在裡面會壓到臉、眼睛或關節，而且零件填色是半透明的，藍色
 * 襯在後面會透出來（等於把狀態色染掉）。放在外側就是一顆獨立的小藍標。
 */
const UPDATE_MARK: Record<string, Pt> = {
  head: [468, 84],
  body: [502, 250],
  handLeft: [170, 284],
  handRight: [550, 284],
  footLeft: [266, 456],
  footRight: [454, 456],
  bagLeft: [252, 468],
  clockRight: [556, 468],
  badgeLeft: [240, 84],
  badgeRight: [570, 88],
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
 * 眼睛的總狀態 —— 它是**身上全部核心插槽的聚合**，不是任何一個插槽的顏色：
 *
 *   任一異常 → 紅（核心插槽壞掉，平台跑不起來）
 *   全部未綁 → 灰（還沒開始組裝）
 *   其餘     → 橘（還有插槽沒綁或沒填完）
 *   全部就緒 → 綠（現在真的在正常執行）
 *
 * 眼睛回答的是「**平台能不能執行**」，而平台自己的答案就是 `isPlatformReady()`：
 * 它把 `core: true` 的插槽全部綁定才算就緒（`services/bootstrap.ts`）。所以
 * `states` 收的是**身上**的插槽（`place !== "rack"`），而身上正好就是核心插槽
 * 該佔的七個位子 —— 兩邊是同一件事。
 *
 * 下方擴充排（`place: "rack"`）是選配插槽：它們壞掉不會讓眼睛變色，那些異常只
 * 出現在擴充排與總覽摘要裡。加選配插槽時不要把它塞進 `states`。
 */
export function eyeState(states: RobotState[]): RobotState {
  if (states.includes("error")) return "error";
  if (states.length === 0 || states.every((state) => state === "unset")) return "unset";
  if (states.some((state) => state !== "ok")) return "warn";
  return "ok";
}

/**
 * 整隻機器人：**只負責「看」與「走過去」**。
 *
 * 點插槽部位 → `slotHref(slot)`：每個插槽都有自己的頁面 `/bindings/<key>`
 * （`views/admin.ts:adminSlotPage`）。`ai` 另有一頁 `/admin/ai` 調端點與金鑰，
 * 但在這裡跟其他插槽一樣：先點進插槽頁，再從那裡連過去。
 * 左右手連到 Skill／Assistant 管理頁（捷徑，不是插槽；兩頁都不在主選單裡）。
 * 骨架頁傳 `handLink: false`：手照畫，但只是身體的一部分，點了沒有任何反應。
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
  /** 部位連到哪；預設是那一插槽自己的頁面（`/bindings/<key>`）。 */
  hrefOf?: (status: SlotStatus) => string;
  /** 部位 `<a>` 上的額外屬性（骨架頁用 `x-on:click` 送出「更新定義」）。 */
  anchorAttrs?: (status: SlotStatus) => string;
  /**
   * 要不要把狀態寫進 `data-state` / `data-eye`。
   *
   * 骨架頁關掉：那裡的顏色不是狀態，全部交給 CSS。留著的話「未綁定」還會畫成
   * 虛線，看起來像這一塊有問題。
   */
  withState?: boolean;
  /**
   * 左右手要不要**包成連結**（預設要）。
   *
   * 骨架頁關掉：手還是畫出來（切掉會變成斷手），但不進 `<a>`、不進 Tab 順序、
   * 沒有 hover 高亮 —— 看起來就是機器人的手，點下去什麼都不會發生。
   */
  handLink?: boolean;
  /** 部位 hover 的說明尾句（預設「點開綁定與設定」）。 */
  actionText?: string;
  /**
   * 部位 hover 的說明尾句，依插槽而不同（比 `actionText` 優先）。
   *
   * 骨架頁要用：那裡每塊部位的點擊都是「更新定義」，但**有沒有新版是逐個插槽不同的**
   * —— 已經是最新的那一塊若還寫「點一下更新定義」，看起來就像有待更新的東西。
   */
  actionTextOf?: (status: SlotStatus) => string;
  /** 部位 hover 開頭那句狀態（骨架頁顯示定義版本，不顯示「未綁定」）。 */
  statusTextOf?: (status: SlotStatus) => string;
  title?: string;
  desc?: string;
}

export function robotSVG(slots: SlotStatus[], options: RobotViewOptions = {}): string {
  const withState = options.withState ?? true;
  // 只收身上的部位：`DRAW_ORDER` 不含 rack，擴充插槽天然進不了眼睛。
  const states: RobotState[] = [];

  const groups = DRAW_ORDER.map((place) => {
    // 哪個插槽畫在這個部位，由**插槽定義**決定（`slots.place`）：
    // 這支檔案不再認識任何插槽的 key，加一個插槽不必改這裡。
    const status = slots.find((slot) => slot.place === place);
    if (status) {
      const state = slotState(status);
      states.push(state);

      const statusText = options.statusTextOf?.(status) ?? status.error ?? STATE_TEXT[state] ?? state;
      // 只有狀態字（「已就緒」）看不出綁了誰，尤其擴充插槽很容易被讀成「還沒綁」。
      // 有名字就寫出來，滑過去就知道是哪一顆 Cube。
      const boundNote = status.bound && status.cubeName ? `，綁定 ${status.cubeName}` : "";
      const action =
        options.actionTextOf?.(status) ??
        options.actionText ??
        (status.error ? "點開查看" : state === "warn" ? "點開補設定" : "點開綁定與設定");
      // 有新版可更新：部位右上角多一顆藍色角標（`updateMark`），狀態色照舊 ——
      // 兩件事同時成立，把部位塗藍會把「就緒」吃掉。文字也講一次，不靠顏色。
      // `data-update` 只是給測試／除錯用的標記，樣式不吃它。
      const updateNote = status.update
        ? `，有新版本 ${status.update.toVersion}（目前 ${status.update.fromVersion}）`
        : "";
      const title = esc(`${status.name}（${PLACE_TEXT[place] ?? place}）：${statusText}${boundNote}${updateNote}`);
      const aria = esc(`${status.name}：${statusText}${boundNote}${updateNote}，${action}`);
      const href = options.hrefOf?.(status) ?? slotHref(status.slot);
      const attrs = options.anchorAttrs?.(status) ?? "";
      return `<a class="part-link" href="${esc(href)}"${attrs ? ` ${attrs}` : ""} aria-label="${aria}">
      <g class="part part-${place}" data-slot="${esc(status.slot)}"${withState ? ` data-state="${state}"` : ""}${
        status.update ? ` data-update="1"` : ""
      }>
        <title>${title}</title>${GEOMETRY[place]}${status.update ? updateMark(place) : ""}
      </g>
    </a>`;
    }

    // 左右手：**捷徑，不是插槽**。手本身永遠要畫（少了手就是斷手），差別只在
    // 「包不包連結」：骨架頁（`handLink: false`）畫成純裝飾，點下去沒有反應。
    if (place === "handLeft" || place === "handRight") {
      // 捷徑沒有狀態，但**不是**「未綁定」：這裡沒有東西可以綁。
      // 所以固定 `ok`（綠）—— 灰是「還空著、要綁東西」的意思，用在這兩隻手上是錯的。
      const link = ROBOT_LINKS.find((entry) => entry.place === place);
      if (!link) return "";
      if (options.handLink === false) {
        // 純裝飾：不進 `<a>`、沒有 href、沒有 onclick，所以點不出任何東西。
        // `aria-hidden` 也不加 —— 標題還是有用的說明（它只是不能點，不是不能讀）。
        const staticTitle = esc(`${link.label} 管理：${link.hint}（捷徑，這一頁不提供）`);
        return `<g class="part part-${place}"${withState ? ' data-state="ok"' : ""}>
        <title>${staticTitle}</title>${GEOMETRY[place]}
      </g>`;
      }
      const title = esc(`${link.label} 管理：${link.hint}（不需要綁定）`);
      return `<a class="part-link" href="${esc(link.href)}" aria-label="${esc(`${link.label} 管理：${link.hint}，不需要綁定`)}">
      <g class="part part-${place}" data-link="${esc(link.key)}"${withState ? ' data-state="ok"' : ""}>
        <title>${title}</title>${GEOMETRY[place]}
      </g>
    </a>`;
    }
    return "";
  }).join("\n  ");

  const eye = eyeState(states);
  const svgClass = options.svgClass ? `robot ${options.svgClass}` : "robot";

  return `<svg class="${svgClass}" viewBox="40 26 660 600" role="img" aria-labelledby="robot-title robot-desc">
    <title id="robot-title">${esc(options.title ?? "Ai-Cubes 插槽狀態")}</title>
    <desc id="robot-desc">${esc(
      options.desc ??
        "機器人的每個部位是一個插槽，顏色代表狀態：綠＝就緒、橘＝待設定、紅＝異常、灰虛線＝未綁定。部位右上角有藍色向上箭頭＝這個插槽的 Cube 有更新的已發佈版本（狀態色不變，滑過或點開可看版本）。點部位進入它的綁定與設定頁；左右手是 Skill 與 Assistant 管理頁的捷徑，不需要綁定，所以固定是綠的。身上七個位子是七個核心插槽：頭、身體、兩腳、兩個徽章、右腳旁的鬧鐘（排程）。眼睛是全部核心插槽的整體狀態，全部就緒才會變綠；下方選配插槽（市集、稽核）的異常不影響眼睛。",
    )}</desc>
    <ellipse class="ground" cx="360" cy="598" rx="178" ry="18"/>
    ${groups}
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

/**
 * 機器人下方的擴充排：一排**直立 chip**，**點下去跟身上的部位一樣**，進那一插槽
 * 自己的頁面（`/bindings/<key>`）。
 *
 * chip 的形狀（平台規劃書 §5.1）：上下長、左右短，右上與左下斜角切邊（`clip-path`），
 * 外框一圈狀態色、面板是同一狀態色的淡底 —— **底色就是狀態**，所以不再畫狀態圓點：
 * 一顆 6px 的點要貼著看才知道顏色，整塊底色遠遠就分得出來。
 *
 * 為什麼是直的不是橫的：橫卡片一次只放得下一兩個字，插槽一多就變成一長條難以對齊
 * 的表格；直立 chip 像插槽本身（模組、卡匣），數量再多也是整齊的一排。
 *
 * 圖示走 `services/marketplace-icons.ts` 的同一份對照表（`db` → `database.png`），
 * 不另外維護第二份「插槽 → 圖」。
 *
 * 未來新增的插槽一律放這裡（`place: "rack"`），不佔身上的部位 —— 身體只有那
 * 麼大，硬塞進去只會讓每一塊都看不清。完全沒有擴充插槽時，顯示一個虛線的位置
 * 說明，讓「這裡之後會長出東西」看得見。有插槽時先一行小標 ＋ 數量
 * （「擴充插槽 2」），讓這一排讀起來是一架子插槽，不是幾張飄著的卡片。
 *
 * 插槽帶來的附屬頁面（`extraLinks`，目前只有 audit → 稽核紀錄）排在 chip
 * **裡面**、狀態下方。掛在外面會把整排往下拉長，掛在裡面只是那一張 chip 長一點；
 * 一個插槽可以帶多條，一條一行往下疊（chip 的 `min-height` 會跟著長高）。
 *
 * 擴充插槽的異常**不會**傳染給眼睛（眼睛只代表基本 aicubes）：壞掉的 chip 自己
 * 轉紅、出現在總覽摘要，但機器人眼睛該綠還是綠。
 */
export function extensionRack(
  slots: SlotStatus[],
  options: { hrefOf?: (status: SlotStatus) => string } = {},
): string {
  // 擴充排 = 定義裡 `place: "rack"` 的插槽。沒有就畫一條提示，不畫空框。
  const rack = slots.filter((slot) => slot.place === "rack");
  if (rack.length === 0) {
    return `<div class="flex flex-wrap items-center justify-center gap-2">
      <span class="rounded-lg border border-dashed border-base-300 px-3 py-1.5 text-[11px] text-base-content/50">
        擴充插槽：預留給之後新增的插槽（通訊、排程⋯⋯），之後會排在這裡
      </span>
    </div>`;
  }

  const items = rack.map((status) => {
    const state = slotState(status);
    const statusText = status.error ?? STATE_TEXT[state] ?? state;
    // 「已就緒」本身沒有說綁了誰 —— 擴充插槽看起來就像「還沒綁定」。所以晶片
    // 多一行寫出綁定的 Cube 名稱；沒綁定（或安裝已遺失）時不畫這一行。
    const boundNote = status.bound && status.cubeName ? `綁定 ${status.cubeName}` : "";
    const update = status.update;
    // 有新版＝左上的藍色 ↑（跟機器人部位的角標同一套語言，平台規劃書 §5.1）。
    // 狀態底色不動 —— 兩件事同時成立，把整塊塗藍會把「就緒」吃掉。
    const updateNote = update ? `，有新版本 ${update.toVersion}（目前 ${update.fromVersion}）` : "";
    const title = esc(
      `${status.name}（${status.nameEn}）：${statusText}${boundNote ? `，${boundNote}` : ""}${updateNote}，點開綁定與設定`,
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
    // chip 不再是一條連結：chip 本身連插槽頁、附屬頁面是另一條連結，而 `<a>` 不能包
    // `<a>`。所以外層當容器，面板裡兩塊各自是連結，點哪裡都到得了。
    return `<div class="rack-chip" data-state="${state}">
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
  }).join("");

  // 小標 ＋ 數量：這一排讀起來是「一架子插槽」，而不是幾張飄著的卡片。
  const label = `<div class="mb-2.5 flex items-center justify-center gap-2">
    <span class="text-[10px] font-semibold tracking-[0.18em] text-base-content/45">擴充插槽</span>
    <span class="rounded-sm border border-base-300 bg-base-200 px-1.5 py-px font-mono text-[10px] leading-tight text-base-content/60">${esc(String(rack.length))}</span>
  </div>`;

  return `${label}<div class="flex flex-wrap items-start justify-center gap-3">${items}</div>`;
}
