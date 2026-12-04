/**
 * 外觀模板（`ui.json`）：ui-cube 用一份 JSON 描述「Cube 設定表單長什麼樣」。
 *
 * ## 為什麼不是 HTML
 *
 * cube 提供的如果是 HTML 字串，平台就得消毒（sanitizer）或隔離（iframe），
 * 而兩者都貴：消毒要維護標籤／屬性白名單，iframe 要 postMessage 契約、樣式不同步、
 * 載入逾時（`packages/cube-loader/src/widgets.ts` 已經記過這三筆成本）。
 *
 * 但模板**不是程式碼**：它只是一棵「用哪個標籤、套哪些 class、照什麼順序放」的樹。
 * 真正的 HTML 由平台自己的渲染器產生，插值（標籤、值、說明）也由平台端 `esc()` 轉義。
 * 所以 schema → HTML 這條路上**沒有位置可以生出 `<script>`**——不需要消毒、不需要 iframe。
 *
 * 守住這個性質只需要一條規則：**這份型別裡沒有任何欄位可以承載 HTML 字串**。
 * 所有字串欄位只接受 tag 名、part 名與 class 串。
 *
 * ## 為什麼 class 要驗
 *
 * 不是安全問題，是主題會破功：`bg-blue-500` 繞過 `--c-*`，切到深色就對不上；
 * `dark:xxx` 會跟 `.dark` 祖先那套打架。同一套規矩 `apps/ai-cubes/src/views/ui.test.ts`
 * 已經在管自家視圖，這裡把它變成**市集商品的入場券**——所以正則只寫一份，兩邊共用。
 *
 * ## 引擎與模板的邊界
 *
 * 模板只能決定「怎麼畫」，**不能決定「送什麼值」**。`writeOnly` 不回填、
 * `locked` 用 `readonly`、單選 `select` 畫成唯讀文字、勾選框沒勾＝false——
 * 這些是平台規則，住在 `views/cube-settings.ts` 的分支裡，模板碰不到。
 * 理由：一旦讓市集決定值語義，每加一條平台規則就要所有已上架的 ui-cube 跟著改版。
 *
 * @module
 */

/** Tailwind 調色盤 class（`bg-gray-900`、`text-slate-500`…）。本站一律用 `--c-*` 語義 token。 */
export const PALETTE_CLASS =
  /(?<![:\w-])(bg|text|border|ring|outline|divide|from|via|to|fill|stroke|accent|caret|decoration)-(gray|slate|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-(50|[1-9]00|950)(\/\d+)?(?![:\w-])/;

/**
 * 十六進位色（3／6／8 位）。
 *
 * `views/ui.test.ts` 只用它掃 6／8 位（避免 `href="#add"` 誤中），但模板的 class
 * 不會有錨點，所以模板另外直接禁掉 `#` 本身（見 `CLASS_FORBIDDEN`）——`bg-[#fff]`
 * 這種任意值寫法才是真正的繞過方式。
 */
export const HEX_COLOR = /#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{8}\b/;

/** 深色變體。本站靠 `.dark` 祖先 ＋ 變數，頁面不寫 `dark:`。 */
export const DARK_VARIANT_CLASS = /(?<![:\w-])dark:/;

/**
 * class 串裡**完全禁止**的字元／片段。
 *
 * - `<>"'`＋反引號：跳出 `class="…"` 屬性（唯一會變成注入的路徑）
 * - `;{}`：CSS 語法殘留，class 不該出現
 * - `=`：`class="a" style="x"` 這種拼接殘留
 * - `url(`：遠端資源載入（會變成追蹤／外洩路徑）
 *
 * `#` **不在這裡**：十六進位色另外判（見 `classProblem`），因為它要給出
 * 「改用語義 token」這種看得懂的訊息；混在同一條「不允許的字元」裡，
 * 使用者只會知道被擋，不知道為什麼。
 */
export const CLASS_FORBIDDEN = /[<>"'`;{}=]|url\(/i;

/** 模板可以用的標籤。刻意窄：只放表單會用到的結構標籤。 */
export const UI_TAGS: readonly string[] = [
  "div",
  "span",
  "p",
  "label",
  "fieldset",
  "legend",
  "section",
  "h3",
  "h4",
];

/**
 * 模板可以引用的「平台內容插槽」。
 *
 * 這六個就是引擎與市集的契約面：**每加一個 part 都是一次平台發版**，而且已上架的
 * ui-cube 不會自動獲得它。所以第一版寧可少列，也不要為了「彈性」先放一堆。
 */
export type UiPart = "label" | "control" | "hint" | "storedNote" | "legend" | "fields";

export const UI_PARTS: readonly UiPart[] = ["label", "control", "hint", "storedNote", "legend", "fields"];

/** 控件本身的 class（標籤與屬性由平台決定）。 */
export type ControlKind = "input" | "monoInput" | "select" | "textarea" | "checkbox";

export const CONTROL_KINDS: readonly ControlKind[] = ["input", "monoInput", "select", "textarea", "checkbox"];

/** 一個模板節點：標籤 ＋ class ＋ 子節點（字串是 part 名，物件是巢狀節點）。 */
export interface UiNode {
  tag: string;
  class: string;
  children: Array<UiPart | UiNode>;
}

export interface UiTemplate {
  schemaVersion: "1";
  name: string;
  nameEn?: string;
  controls: Record<ControlKind, string>;
  /** 單一欄位的外框（`children` 必須含 `control` 恰好一次）。 */
  field: UiNode;
  /** 沒有分段標題時的欄位容器（`children` 必須含 `fields` 恰好一次）。 */
  grid: UiNode;
  /** 有分段標題（`x-group`）時的外框（必須含 `legend` 與一個含 `fields` 的樹）。 */
  group: UiNode;
}

/**
 * 解析／驗證一份 `ui.json`。
 *
 * 回傳判別聯合而不是丟例外：呼叫端要能一次拿到**全部**哪裡錯，而不是只拿到
 * 第一個問題（否則改一個、重跑一次）。
 *
 * 目前唯一的呼叫端是內建模板，它在模組載入時就拋 —— 內建模板壞掉不該留到使用者
 * 看到空白表單。但回傳形狀刻意留成「可直接顯示的錯誤清單」：外觀插槽延後了
 * （見 `.dsh/memory.md`），未來若要接市集商品，那些訊息要能原樣列出來，
 * 而不是只剩一句「載入失敗」——壞掉的 ui-cube 靜默退回內建是最難查的錯。
 */
export type ParseUiTemplateResult =
  | { ok: true; template: UiTemplate }
  | { ok: false; errors: string[] };

const MAX_NAME = 40;
const MAX_DEPTH = 3;
const MAX_NODES = 24;
const MAX_CLASS = 400;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 一個 class 串是否通過紀律（回 `null` ＝通過，否則回原因）。 */
export function classProblem(value: unknown, where: string): string | null {
  if (typeof value !== "string") return `${where} 必須是字串`;
  if (value.length > MAX_CLASS) return `${where} 太長（上限 ${MAX_CLASS} 字元）`;
  const trimmed = value.trim();
  if (!trimmed) return `${where} 不能是空的`;
  if (CLASS_FORBIDDEN.test(trimmed)) return `${where} 含有不允許的字元（不可以用引號、分號或 url()）`;
  // `#` 另外判：`#fff`（3 位）抓不到 `HEX_COLOR`，但一樣是「寫死顏色」，要一起擋，
  // 而且訊息要說「改用語義 token」而不是「不允許的字元」。
  if (HEX_COLOR.test(trimmed) || trimmed.includes("#")) {
    return `${where} 含有十六進位色，請改用語義 token（例如 bg-base-100）`;
  }
  if (PALETTE_CLASS.test(trimmed)) return `${where} 用了 Tailwind 色階（例如 bg-gray-900），請改用語義 token`;
  if (DARK_VARIANT_CLASS.test(trimmed)) return `${where} 用了 dark: 變體，本站靠 .dark 祖先＋變數`;
  // 拆成 token 再看一次：整串沒中不代表某一個 token 沒中（例如 `hover:bg-red-500` 的
  // 前面有 `hover:`，PALETTE_CLASS 的後顧不影響前面的 `:` 前瞻）。
  for (const token of trimmed.split(/\s+/)) {
    if (PALETTE_CLASS.test(token) || HEX_COLOR.test(token) || DARK_VARIANT_CLASS.test(token)) {
      return `${where} 的 ${token} 不是語義 token`;
    }
  }
  return null;
}

function parseNode(raw: unknown, where: string, depth: number, budget: { nodes: number }, errors: string[]): UiNode | null {
  if (!isPlainObject(raw)) {
    errors.push(`${where} 必須是物件`);
    return null;
  }
  budget.nodes += 1;
  if (budget.nodes > MAX_NODES) {
    errors.push(`${where} 節點太多（整份模板上限 ${MAX_NODES} 個）`);
    return null;
  }
  if (depth > MAX_DEPTH) {
    errors.push(`${where} 巢狀太深（上限 ${MAX_DEPTH} 層）`);
    return null;
  }

  const tag = raw.tag;
  if (typeof tag !== "string" || !UI_TAGS.includes(tag)) {
    errors.push(`${where} 的 tag「${String(tag)}」不可用（只能用 ${UI_TAGS.join("／")}）`);
    return null;
  }

  const classIssue = classProblem(raw.class, `${where} 的 class`);
  if (classIssue) {
    errors.push(classIssue);
    return null;
  }

  const children = raw.children;
  if (!Array.isArray(children) || children.length === 0) {
    errors.push(`${where} 的 children 必須是非空陣列`);
    return null;
  }

  const seen = new Set<string>();
  const parsed: Array<UiPart | UiNode> = [];
  for (const [index, child] of children.entries()) {
    if (typeof child === "string") {
      if (!UI_PARTS.includes(child as UiPart)) {
        errors.push(`${where} 的第 ${index + 1} 個子項「${child}」不是可用的 part（只能用 ${UI_PARTS.join("／")}）`);
        continue;
      }
      if (seen.has(child)) {
        // 同一個 part 出現兩次＝同一格畫兩次（或 hidden 重複送出），一定要擋。
        errors.push(`${where} 的 part「${child}」重複出現`);
        continue;
      }
      seen.add(child);
      parsed.push(child as UiPart);
      continue;
    }
    const node = parseNode(child, `${where} 的第 ${index + 1} 個子項`, depth + 1, budget, errors);
    if (node) parsed.push(node);
  }

  if (parsed.length === 0) return null;
  return { tag, class: (raw.class as string).trim(), children: parsed };
}

/** 走訪整棵樹找出出現過的 part（用來檢查必要 part）。 */
function collectParts(node: UiNode, into: Set<UiPart>): void {
  for (const child of node.children) {
    if (typeof child === "string") into.add(child);
    else collectParts(child, into);
  }
}

/** 節點是否（遞迴地）含有指定 part。 */
function hasPart(node: UiNode, part: UiPart): boolean {
  const found = new Set<UiPart>();
  collectParts(node, found);
  return found.has(part);
}

/** 統計指定 part 出現次數（含巢狀）。 */
function countPart(node: UiNode, part: UiPart): number {
  let count = 0;
  for (const child of node.children) {
    if (typeof child === "string") {
      if (child === part) count += 1;
    } else {
      count += countPart(child, part);
    }
  }
  return count;
}

export function parseUiTemplate(raw: unknown): ParseUiTemplateResult {
  const errors: string[] = [];
  if (!isPlainObject(raw)) return { ok: false, errors: ["ui.json 的最外層必須是物件"] };

  if (raw.schemaVersion !== "1") {
    errors.push('schemaVersion 必須是 "1"');
  }

  const name = raw.name;
  if (typeof name !== "string" || !name.trim()) {
    errors.push("name 必須是非空字串");
  } else if (name.trim().length > MAX_NAME) {
    errors.push(`name 太長（上限 ${MAX_NAME} 字元）`);
  }

  if (raw.nameEn !== undefined && raw.nameEn !== null) {
    if (typeof raw.nameEn !== "string") errors.push("nameEn 必須是字串");
  }

  // controls：五個鍵必須齊全。刻意不做「只覆蓋想改的那幾個」——
  // 部分覆蓋會讓「內建模板」與「外部模板」走不同路徑，而兩條路徑最後一定漂移。
  const controlsRaw = raw.controls;
  const controls = {} as Record<ControlKind, string>;
  if (!isPlainObject(controlsRaw)) {
    errors.push("controls 必須是物件");
  } else {
    for (const kind of CONTROL_KINDS) {
      const issue = classProblem(controlsRaw[kind], `controls.${kind}`);
      if (issue) errors.push(issue);
      else controls[kind] = (controlsRaw[kind] as string).trim();
    }
    for (const key of Object.keys(controlsRaw)) {
      if (!CONTROL_KINDS.includes(key as ControlKind)) {
        errors.push(`controls 有不認得的鍵「${key}」（只能用 ${CONTROL_KINDS.join("／")}）`);
      }
    }
  }

  const budget = { nodes: 0 };
  const field = raw.field === undefined ? null : parseNode(raw.field, "field", 1, budget, errors);
  if (!raw.field) errors.push("field 是必要的");
  const grid = raw.grid === undefined ? null : parseNode(raw.grid, "grid", 1, budget, errors);
  if (!raw.grid) errors.push("grid 是必要的");
  const group = raw.group === undefined ? null : parseNode(raw.group, "group", 1, budget, errors);
  if (!raw.group) errors.push("group 是必要的");

  if (field && countPart(field, "control") !== 1) {
    errors.push("field 的樹裡必須有 control 恰好一次");
  }
  if (grid && !hasPart(grid, "fields")) {
    errors.push("grid 的樹裡必須有 fields");
  }
  if (group) {
    if (!hasPart(group, "legend")) errors.push("group 的樹裡必須有 legend（分段標題）");
    if (!hasPart(group, "fields")) errors.push("group 的樹裡必須有 fields（欄位本身）");
    // `<legend>` 只在 `<fieldset>` 裡有意義（其他父元素會被瀏覽器原樣畫成一行文字，
    // 螢幕閱讀器也不再把它當成分組標題）。所以 group 的根標籤固定是 fieldset，
    // 這不是限制彈性，是那個標籤本來就只能在這裡。
    if (group.tag !== "fieldset") {
      errors.push("group 的根標籤必須是 fieldset（legend 只能放在 fieldset 裡）");
    }
  }
  if (grid && grid.tag !== "div") {
    // grid 只是排版容器，不承載語義；限定 div 是為了讓「換掉 grid 標籤」不會意外
    // 造出第二個 landmark／第二個表單。
    errors.push("grid 的根標籤必須是 div");
  }

  if (errors.length > 0 || !field || !grid || !group) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    template: {
      schemaVersion: "1",
      name: (name as string).trim(),
      nameEn: typeof raw.nameEn === "string" ? raw.nameEn.trim() : undefined,
      controls,
      field,
      grid,
      group,
    },
  };
}
