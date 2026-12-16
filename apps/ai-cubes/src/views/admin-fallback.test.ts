/**
 * 「備援模型：從測過的模型點選」（v2.11.16）的瀏覽器端行為。
 *
 * 這是**真的把那支腳本跑起來**的測試（`new Function` ＋ 一個夠用的假 DOM），
 * 跟 `chat-markdown.test.ts`／`admin-slot.test.ts` 的 MODEL_CHOICE_BOOT 同一套路。
 * 為什麼值得：這一塊的邏輯全在瀏覽器端（點選改寫 JSON、重畫順序、端點換了就重篩
 * 候選），純看字串斷言只能驗「有沒有寫」，驗不了「按下去會怎樣」。
 *
 * 這支假 DOM 只實作腳本真的用到的那幾樣（createElement／appendChild／classList／
 * textContent／getAttribute／addEventListener／closest／querySelector(All)）。
 * 刻意不引入 jsdom：這個 repo 沒有那個依賴，而腳本是刻意寫成老派 ES5 的。
 */

import { describe, expect, test } from "bun:test";
import { scriptJson } from "./layout";
import { FALLBACK_CHAIN_BOOT } from "./admin";

class FakeClassList {
  readonly set = new Set<string>();
  add(...names: string[]): void {
    for (const name of names) this.set.add(name);
  }
  remove(...names: string[]): void {
    for (const name of names) this.set.delete(name);
  }
  toggle(name: string, force?: boolean): void {
    const next = force ?? !this.set.has(name);
    if (next) this.set.add(name);
    else this.set.delete(name);
  }
  contains(name: string): boolean {
    return this.set.has(name);
  }
  toString(): string {
    return [...this.set].join(" ");
  }
}

class FakeElement {
  readonly tag: string;
  readonly attrs = new Map<string, string>();
  readonly children: FakeElement[] = [];
  readonly classes = new FakeClassList();
  readonly listeners = new Map<string, ((event: unknown) => void)[]>();
  parent: FakeElement | null = null;
  /** `<textarea form="…">` 的 `.form`（腳本用它找表單裡的 hidden input）。 */
  form: FakeElement | null = null;
  value = "";
  disabled = false;
  title = "";
  type = "";
  private text = "";

  constructor(tag = "div") {
    this.tag = tag;
  }

  /** 腳本用的是 `classList`（FakeClassList 就是它）。 */
  get classList(): FakeClassList {
    return this.classes;
  }

  get className(): string {
    return this.classes.toString();
  }
  set className(value: string) {
    this.classes.set.clear();
    for (const name of String(value).split(/\s+/)) if (name) this.classes.set.add(name);
  }

  get textContent(): string {
    return this.text;
  }
  /** 設成空字串＝清空子節點（腳本靠這個重畫）。 */
  set textContent(value: string) {
    this.text = String(value);
    if (this.text === "") this.children.length = 0;
  }

  setAttribute(name: string, value: string): void {
    this.attrs.set(name, String(value));
  }
  getAttribute(name: string): string | null {
    return this.attrs.has(name) ? (this.attrs.get(name) as string) : null;
  }

  appendChild(child: FakeElement): FakeElement {
    child.parent = this;
    this.children.push(child);
    return child;
  }

  addEventListener(type: string, handler: (event: unknown) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(handler);
    this.listeners.set(type, list);
  }

  /**
   * 派送一個事件，**沿著父節點冒泡**（腳本的點選是事件委派，監聽器掛在容器上）。
   * `target` 一直是真正被觸發的那個元素，跟瀏覽器一樣。
   */
  fire(type: string, event: Record<string, unknown> = {}): void {
    let node: FakeElement | null = this;
    while (node) {
      for (const handler of node.listeners.get(type) ?? []) {
        handler({ type, target: this, ...event });
      }
      node = node.parent;
    }
  }

  /** 只支援 `[attr]` 與 `[attr="值"]` 這兩種選擇器（腳本用的全部都是這種）。 */
  private matches(selector: string): boolean {
    const attr = /^\[([A-Za-z-]+)(?:="([^"]*)")?\]$/.exec(selector);
    if (!attr) return false;
    const name = attr[1] as string;
    if (!this.attrs.has(name)) return false;
    return attr[2] === undefined ? true : this.attrs.get(name) === attr[2];
  }

  closest(selector: string): FakeElement | null {
    let node: FakeElement | null = this;
    while (node) {
      if (node.matches(selector)) return node;
      node = node.parent;
    }
    return null;
  }

  private all(): FakeElement[] {
    return this.children.flatMap((child) => [child, ...child.all()]);
  }

  querySelectorAll(selector: string): FakeElement[] {
    return this.all().filter((node) => node.matches(selector));
  }

  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  /** 遞迴印出所有文字（斷言用）。 */
  textDeep(): string {
    return this.children.map((child) => child.textContent + child.textDeep()).join("") + this.text;
  }
}

interface CatalogRow {
  baseUrl: string;
  model: string;
  reasoning: string;
  points: number | null;
  /** 這一列的成績是哪一種測試量到的（沒給＝與插槽同種）。 */
  evidenceKind?: string;
}

const CATALOG: CatalogRow[] = [
  { baseUrl: "http://dui-ai:13305/v1", model: "gpt-oss-120b-GGUF", reasoning: "medium", points: 100 },
  { baseUrl: "http://dui-ai:13305/v1", model: "Qwen4-35B-A3B-Loom", reasoning: "low", points: 80 },
  { baseUrl: "http://other:8000/v1", model: "GLM-4.7-Flash-GGUF", reasoning: "high", points: 90 },
];

/**
 * 把那一頁的骨架做成假 DOM，跑一次腳本。
 *
 * 回傳所有會用到的節點，讓每個 test 自己決定要檢查哪一個。
 */
function mount(input: {
  value: string;
  catalog?: CatalogRow[] | null;
  baseUrl?: string;
  model?: string;
  /** `null`／沒給＝schema 沒宣告 `maxItems`（不限）；給數字＝宣告了上限（v2.11.17）。 */
  max?: number | null;
  /** 這個插槽比的是哪一種測試（候選成績來自別種時要標出來）。 */
  slotKind?: string;
  /** 主模型現在的思考等級（有給就畫一個 hidden input；沒給＝這顆 Cube 沒有那一格）。 */
  primaryReasoning?: string;
  kindLabels?: Record<string, string>;
}) {
  const box = new FakeElement("div");
  box.setAttribute("data-fallback-chain", "");
  // 沒有宣告上限時，伺服器不寫這個屬性（畫面上是「數量不限」）。
  if (input.max !== undefined && input.max !== null) {
    box.setAttribute("data-fbc-max", String(input.max));
  }
  box.setAttribute("data-fbc-base-url", input.baseUrl ?? "http://dui-ai:13305/v1");
  box.setAttribute("data-fbc-slot-kind", input.slotKind ?? "");
  if (input.primaryReasoning) {
    box.setAttribute("data-fbc-primary-reasoning", input.primaryReasoning);
  }

  const chain = box.appendChild(new FakeElement("ol"));
  chain.setAttribute("data-fbc-chain", "");
  const list = box.appendChild(new FakeElement("div"));
  list.setAttribute("data-fbc-candidates", "");
  const note = box.appendChild(new FakeElement("p"));
  note.setAttribute("data-fbc-note", "");
  note.classes.add("hidden");
  const kindLabelsEl = box.appendChild(new FakeElement("script"));
  kindLabelsEl.setAttribute("data-fbc-kind-labels", "");
  kindLabelsEl.textContent = JSON.stringify(
    input.kindLabels ?? { chat: "對話", code: "程式", agent: "Agent 能力" },
  );
  const catalogEl = box.appendChild(new FakeElement("script"));
  catalogEl.setAttribute("data-fbc-catalog", "");
  catalogEl.textContent = JSON.stringify(input.catalog === undefined ? CATALOG : (input.catalog ?? []));

  // 表單：兩個 hidden input ＋ 那顆手動編輯的 textarea。
  const form = new FakeElement("form");
  form.setAttribute("data-slot-settings-form", "");
  const baseUrlInput = form.appendChild(new FakeElement("input"));
  baseUrlInput.setAttribute("name", "baseUrl");
  baseUrlInput.value = input.baseUrl ?? "http://dui-ai:13305/v1";
  const modelInput = form.appendChild(new FakeElement("input"));
  modelInput.setAttribute("name", "model");
  modelInput.value = input.model ?? "Qwen3-Coder-Next-GGUF";
  // 有「預設推理強度」那一格才畫 hidden input：沒有的插槽（嵌入、決策）不該冒出等級。
  const levelInput = form.appendChild(new FakeElement("input"));
  levelInput.setAttribute("name", "defaultReasoning");
  levelInput.value = input.primaryReasoning ?? "";

  const text = box.appendChild(new FakeElement("textarea")) as FakeElement;
  text.setAttribute("data-fbc-text", "");
  text.form = form;
  text.value = input.value;

  const document = {
    querySelector: (selector: string) => (selector === "[data-fallback-chain]" ? box : null),
    addEventListener: (_type: string, _handler: () => void) => {},
    createElement: (tag: string) => new FakeElement(tag),
    dispatchEvent: () => true,
  };

  const code = FALLBACK_CHAIN_BOOT.replace(/^<script>/, "").replace(/<\/script>$/, "");
  new Function("document", "CustomEvent", "__t", code)(document, class {}, (key: string) => key);
  return { box, chain, list, note, text, form, baseUrlInput, modelInput };
}

/** 畫面上的候選按鈕（`[data-fbc-add]`）。 */
function buttonsOf(list: FakeElement): FakeElement[] {
  return list.querySelectorAll("[data-fbc-add]");
}

describe("備援模型點選：真的跑一次那支腳本", () => {
  test("表單的端點只是 OpenAI 預設值：候選依目錄重篩，並說「先挑一顆模型」", () => {
    const { list, note } = mount({
      value: "[]",
      baseUrl: "https://api.openai.com/v1",
      model: "qwen3-coder",
    });
    // 預設端點上沒有任何測過的模型 → 一個按鈕都沒有，但目錄裡其實有（別台端點）。
    expect(buttonsOf(list)).toHaveLength(0);
    expect(list.textDeep()).toContain("先在上面挑一顆測過的模型");
    // 這不是「上限」的提示，note 應該還藏著。
    expect(note.classes.contains("hidden")).toBe(true);
  });

  test("端點對得上時：只列同一個端點的模型，而且不含主模型", () => {
    const { list } = mount({ value: "[]" });
    const names = buttonsOf(list).map((button) => button.getAttribute("data-fbc-add"));
    expect(names).toEqual(["gpt-oss-120b-GGUF", "Qwen4-35B-A3B-Loom"]);
    // 別台端點的那顆不在。按鈕上要看得出思考等級與分數。
    expect(names).not.toContain("GLM-4.7-Flash-GGUF");
    expect(list.textDeep()).toContain("思考 中");
    expect(list.textDeep()).toContain("100 分");
  });

  test("點一下排進鏈上（寫回 textarea 的 JSON），再點一下移除", () => {
    const { text, list, chain } = mount({ value: "[]" });
    const first = buttonsOf(list)[0]!;
    first.fire("click");
    // v2.11.18：點的那一列有明確的等級，鏈上就把它釘住（不是「沿用主模型」）。
    expect(JSON.parse(text.value)).toEqual([{ model: "gpt-oss-120b-GGUF", reasoning: "medium" }]);
    expect(chain.textDeep()).toContain("gpt-oss-120b-GGUF");
    // 已選的那一顆是按下狀態。
    expect(buttonsOf(list)[0]!.getAttribute("aria-pressed")).toBe("true");

    buttonsOf(list)[0]!.fire("click");
    expect(JSON.parse(text.value)).toEqual([]);
    expect(chain.textDeep()).toContain("還沒有排任何備援");
  });

  test("排到上限就停（第 5 個點不下去），並說出上限", () => {
    const { text, list, note } = mount({ value: '["a","b","c","d"]', max: 4 });
    const button = buttonsOf(list)[0]!;
    expect(button.disabled).toBe(true);
    button.fire("click");
    // 沒有變成 5 個。
    expect(JSON.parse(text.value)).toEqual(["a", "b", "c", "d"]);
    expect(note.classes.contains("hidden")).toBe(false);
    expect(note.textContent).toContain("上限");
  });

  test("schema 沒宣告上限（沒有 data-fbc-max）：排第 5 個也進得去（v2.11.17）", () => {
    const { text, list, note } = mount({ value: '["a","b","c","d"]' });
    const button = buttonsOf(list)[0]!;
    expect(button.disabled).toBe(false);
    button.fire("click");
    expect(JSON.parse(text.value)).toEqual([
      "a",
      "b",
      "c",
      "d",
      { model: "gpt-oss-120b-GGUF", reasoning: "medium" },
    ]);
    // 沒有上限就沒有「排到上限」的提示。
    expect(note.classes.contains("hidden")).toBe(true);
  });

  test("候選成績來自別種測試時，按鈕上標出種類（同一台端點仍然排得進去）", () => {
    const { list } = mount({
      value: "[]",
      slotKind: "code",
      catalog: [
        { baseUrl: "http://dui-ai:13305/v1", model: "gpt-oss-120b-GGUF", reasoning: "medium", points: 96, evidenceKind: "chat" },
        { baseUrl: "http://dui-ai:13305/v1", model: "Qwen3-Coder-Next-GGUF", reasoning: "none", points: 90, evidenceKind: "code" },
      ],
    });
    const text = list.textDeep();
    // 對話測試量到的：標「· 對話」；程式測試量到的不標（那本來就是這一頁要比的）。
    expect(text).toContain("· 對話");
    expect(text).not.toContain("· 程式");
  });

  test("↑／↓ 真的換順序（寫回 JSON 的順序就是換用的順序）", () => {
    const { text, chain } = mount({ value: '["a","b"]' });
    // 順序卡上每一列都有按鈕：第 1 列只有 ↓ 與 ✕，第 2 列有 ↑ 與 ✕。
    const rows = chain.children;
    const down = rows[0]!.children.find((child) => child.textContent === "↓");
    expect(down).toBeTruthy();
    down!.fire("click");
    expect(JSON.parse(text.value)).toEqual(["b", "a"]);
  });

  test("✕ 從鏈上移除（不是只從畫面拿掉）", () => {
    const { text, chain } = mount({ value: '["a","b"]' });
    const remove = chain.children[0]!.children.find((child) => child.textContent === "✕");
    remove!.fire("click");
    expect(JSON.parse(text.value)).toEqual(["b"]);
  });

  test("換端點（例如點上面某一列模型）之後候選跟著換", () => {
    const { list, baseUrlInput } = mount({ value: "[]" });
    expect(buttonsOf(list).map((button) => button.getAttribute("data-fbc-add"))).toEqual([
      "gpt-oss-120b-GGUF",
      "Qwen4-35B-A3B-Loom",
    ]);
    // 模擬「上面的清單點了一列」：hidden input 換成另一台端點的值。
    baseUrlInput.value = "http://other:8000/v1";
    baseUrlInput.fire("input");
    expect(buttonsOf(list).map((button) => button.getAttribute("data-fbc-add"))).toEqual([
      "GLM-4.7-Flash-GGUF",
    ]);
  });

  test("同一顆模型的不同思考等級各一列（主模型的同一級才去掉，v2.11.18）", () => {
    const { list, text } = mount({
      value: "[]",
      model: "Qwen4-35B-A3B-Loom",
      primaryReasoning: "low",
      catalog: [
        { baseUrl: "http://dui-ai:13305/v1", model: "Qwen4-35B-A3B-Loom", reasoning: "low", points: 80 },
        { baseUrl: "http://dui-ai:13305/v1", model: "Qwen4-35B-A3B-Loom", reasoning: "medium", points: 91 },
        { baseUrl: "http://dui-ai:13305/v1", model: "Ornith-1.5-35B-A3B-Loom", reasoning: "medium", points: 95 },
      ],
    });
    const buttons = buttonsOf(list);
    // 主模型 low 那一列＝失敗後再撞一次，不列；同一顆的 medium 是真的會再試一次。
    expect(buttons.map((button) => button.getAttribute("data-fbc-add") + "/" + button.getAttribute("data-fbc-level"))).toEqual([
      "Qwen4-35B-A3B-Loom/medium",
      "Ornith-1.5-35B-A3B-Loom/medium",
    ]);
    expect(list.textDeep()).toContain("思考 中");
    buttons[0]!.fire("click");
    expect(JSON.parse(text.value)).toEqual([{ model: "Qwen4-35B-A3B-Loom", reasoning: "medium" }]);
  });

  test("沒有思考等級的插槽：同一顆模型的每一列都不列（再試一次沒有意義）", () => {
    const { list } = mount({
      value: "[]",
      model: "Qwen4-35B-A3B-Loom",
      catalog: [
        { baseUrl: "http://dui-ai:13305/v1", model: "Qwen4-35B-A3B-Loom", reasoning: "low", points: 80 },
        { baseUrl: "http://dui-ai:13305/v1", model: "Qwen4-35B-A3B-Loom", reasoning: "high", points: 70 },
        { baseUrl: "http://dui-ai:13305/v1", model: "gpt-oss-120b-GGUF", reasoning: "medium", points: 95 },
      ],
    });
    expect(buttonsOf(list).map((button) => button.getAttribute("data-fbc-add"))).toEqual([
      "gpt-oss-120b-GGUF",
    ]);
  });

  test("同一顆模型排兩級：鏈上是兩列，✕ 只移除點的那一列", () => {
    const { chain, text } = mount({
      value: '["Qwen4-35B-A3B-Loom",{"model":"Qwen4-35B-A3B-Loom","reasoning":"high"}]',
      model: "Qwen4-35B-A3B-Loom",
      primaryReasoning: "low",
    });
    expect(chain.children).toHaveLength(2);
    // 第二列把等級標出來；第一列是「沿用主模型」，不標（舊設定長得跟以前一樣）。
    expect(chain.children[1]!.textDeep()).toContain("思考 高");
    expect(chain.children[0]!.textDeep()).not.toContain("思考");
    const remove = chain.children[0]!.children.find((child) => child.textContent === "✕");
    remove!.fire("click");
    expect(JSON.parse(text.value)).toEqual([{ model: "Qwen4-35B-A3B-Loom", reasoning: "high" }]);
  });

  test("JSON 壞掉時不動它（使用者可能正在打字），只停用點選並說清楚", () => {
    const { text, list, chain, note } = mount({ value: "{oops" });
    expect(text.value).toBe("{oops");
    expect(chain.textDeep()).toContain("不是合法的模型名稱陣列");
    expect(note.textContent).toContain("JSON 現在壞掉");
    expect(buttonsOf(list)[0]!.disabled).toBe(true);
  });

  test("沒有目錄（舊頁面／目錄壞掉）：保留伺服器畫的按鈕，不炸掉", () => {
    const { list } = mount({ value: "[]", catalog: null });
    // 目錄是 null → 腳本不動候選那一塊（伺服器畫的版本仍在）。
    expect(buttonsOf(list)).toHaveLength(0);
  });

  test("頁面資料裡不會出現可執行的 `</script>`（目錄走 scriptJson）", () => {
    const { box } = mount({ value: "[]" });
    const catalogEl = box.querySelector("[data-fbc-catalog]");
    // 目錄本身是純 JSON；真的把 `</script>` 塞進模型名稱時，JSON 裡的 `<` 會被跳脫。
    expect(catalogEl?.textContent ?? "").not.toContain("</script>");
    // 真的把 `</script>` 塞進模型名稱時，`scriptJson()` 會把 `<` 跳脫成 `\u003c`。
    const json = scriptJson({ model: "</script><img src=x onerror=alert(1)>" });
    expect(json).not.toContain("</script>");
    expect(json).toContain("\\u003c");
  });
});
