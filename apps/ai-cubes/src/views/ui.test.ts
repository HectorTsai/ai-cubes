/**
 * L2 樣板（`views/ui.ts`）的畫面契約，外加 §4.6.1 的 L0 顏色閘門。
 *
 * 這個檔案驗兩件不同的事：
 *
 * 1. **樣板本身**：轉義、tone、gap、footer、錯誤提示的位置。樣板是「一次寫好、全站複製」
 *    的東西，錯一次就是幾十頁一起錯，所以每一條分支都要有測試。
 * 2. **顏色紀律**（§4.6.1 的 L0／§4.6.2）：頁面 HTML 不得出現 Tailwind 色階
 *    （`bg-gray-900`）、`dark:` 變體或十六進位色。`styling.test.ts` 驗的是「這個 class
 *    有沒有 CSS 規則」，這裡驗的是「顏色有沒有從 token 走」—— 兩件事，兩邊都要。
 *
 * 掃描只抓 `class="..."` 的**字面值**，不掃整份原始碼：註解裡一定會出現
 * `bg-gray-900`（本檔與 `ui.ts` 的說明都要拿它當反例），掃全文會自己撞自己。
 */

import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { unoCssFor } from "../services/uno";
import { emptyState, field, formPanel, panel, toolbar } from "./ui";
import { table } from "./layout";

/** Tailwind 的調色盤 class（`bg-gray-900`、`text-slate-500`…）。本站一律用 `--c-*` 語義 token。 */
const PALETTE =
  /(?<![:\w-])(bg|text|border|ring|outline|divide|from|via|to|fill|stroke|accent|caret|decoration)-(gray|slate|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-(50|[1-9]00|950)(\/\d+)?(?![:\w-])/;

/** 十六進位色（3／6／8 位）。`href="#add"` 這種錨點不會誤中 6 位。 */
const HEX = /#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{8}\b/;

/** 深色變體。本站靠 `.dark` 祖先 ＋ 變數，頁面不寫 `dark:`。 */
const DARK_VARIANT = /(?<![:\w-])dark:/;

function classTokens(html: string): string[] {
  const tokens = new Set<string>();
  for (const match of html.matchAll(/(?<![:\w-])class="([^"]*)"/g)) {
    for (const token of match[1].split(/\s+/)) {
      if (token) tokens.add(token);
    }
  }
  return [...tokens];
}

/** 這個 class 在 UnoCSS 產生器眼裡有沒有規則。 */
async function hasRule(token: string): Promise<boolean> {
  const selector = "." + token.replace(/[^\w-]/g, (character) => `\\${character}`);
  const css = await unoCssFor(`<div class="${token}"></div>`);
  return css.includes(selector);
}

describe("panel：卡片", () => {
  test("基本形狀：外框、底色、內容", () => {
    const html = panel({ body: "<p>內容</p>" });
    expect(html).toContain("card");
    expect(html).toContain("border-base-300");
    expect(html).toContain("bg-base-100");
    expect(html).toContain("<p>內容</p>");
    // 沒有標題就沒有標題列，否則卡片頂端會多一塊空白。
    expect(html).not.toContain("<h2");
  });

  test("有標題才畫標題列，說明在標題下面", () => {
    const html = panel({ body: "", title: "Cube 儲存空間", description: "上限與清理" });
    expect(html).toContain('<h2 class="font-semibold">Cube 儲存空間</h2>');
    expect(html).toContain("上限與清理");
  });

  test("tone 只換框線顏色，不換底色", () => {
    expect(panel({ body: "", tone: "warning" })).toContain("border-warning");
    expect(panel({ body: "", tone: "info" })).toContain("border-info");
    expect(panel({ body: "", tone: "error" })).toContain("border-error");
    expect(panel({ body: "", tone: "warning" })).toContain("bg-base-100");
  });

  test("gap：none 不加 gap 工具類，lg 用 gap-5", () => {
    expect(panel({ body: "", gap: "none" })).not.toMatch(/card-body gap-/);
    expect(panel({ body: "", gap: "lg" })).toContain("card-body gap-5");
    expect(panel({ body: "" })).toContain("card-body gap-3");
  });

  test("className 接在外框，用來做版面（max-w、跨欄、外距）", () => {
    expect(panel({ body: "", className: "max-w-2xl lg:col-span-2" })).toContain("max-w-2xl lg:col-span-2");
  });

  test("標題與說明被轉義，內容不轉義", () => {
    const html = panel({
      body: "<b>內容</b>",
      title: '<img src=x onerror="alert(1)">',
      description: "</section><script>alert(2)</script>",
    });
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("<b>內容</b>");
  });
});

describe("formPanel：表單卡", () => {
  test("method 預設 post，action 被轉義", () => {
    const html = formPanel({ action: "/skills", body: "" });
    expect(html).toContain('method="post"');
    expect(html).toContain('action="/skills"');
    expect(html).not.toContain("enctype");
  });

  test("enctype 只有給了才出現（檔案上傳）", () => {
    const html = formPanel({ action: "/cubes/upload", body: "", enctype: "multipart/form-data" });
    expect(html).toContain('enctype="multipart/form-data"');
  });

  test("footer 是送出列", () => {
    const html = formPanel({ action: "/x", body: "", footer: '<button class="btn btn-primary btn-sm">儲存</button>' });
    expect(html).toContain('class="flex flex-wrap items-center gap-2"');
    expect(html).toContain("儲存");
  });

  test("action 內容被轉義（引號不能逃出屬性）", () => {
    const html = formPanel({ action: '"><script>alert(1)</script>', body: "" });
    expect(html).not.toContain("<script>");
  });
});

describe("field：表單欄位", () => {
  test("標籤＋控制項＋說明", () => {
    const html = field({ label: "名稱", control: '<input class="input input-bordered" name="name" />', hint: "最長 80 字" });
    expect(html).toContain('<span class="label-text">名稱</span>');
    expect(html).toContain('name="name"');
    expect(html).toContain("最長 80 字");
    expect(html).toContain("text-base-content/50");
  });

  test("錯誤取代說明的位置，並掛 role=alert", () => {
    const html = field({ label: "名稱", control: "<input />", hint: "提示", error: "必填" });
    expect(html).toContain("必填");
    expect(html).toContain('role="alert"');
    // 有錯時不該同時顯示提示：兩個小字疊在一起會讓人以為「必填」是補充說明。
    expect(html).not.toContain("提示");
  });

  test("標籤被轉義", () => {
    expect(field({ label: "<script>x</script>", control: "" })).not.toContain("<script>");
  });
});

describe("emptyState：空狀態", () => {
  test("外框與 table() 沒資料時一致（同一件事在同一個站上要長一樣）", () => {
    const ours = emptyState({ title: "還沒有插槽" });
    const theirs = table(["A"], []);
    for (const cls of ["rounded-xl", "border", "border-dashed", "border-base-300", "bg-base-100", "p-8", "text-center"]) {
      expect(ours).toContain(cls);
      expect(theirs).toContain(cls);
    }
  });

  test("動作排在中間", () => {
    const html = emptyState({ title: "空的", action: '<a class="btn btn-primary btn-sm">去新增</a>' });
    expect(html).toContain("justify-center");
    expect(html).toContain("去新增");
  });

  test("文字被轉義", () => {
    expect(emptyState({ title: "<script>x</script>" })).not.toContain("<script>");
  });
});

describe("toolbar：工具列", () => {
  test("左篩選、右動作", () => {
    const html = toolbar({ left: "<span>篩選</span>", right: '<a class="btn btn-sm">新增</a>' });
    expect(html).toContain("mb-4");
    expect(html).toContain("篩選");
    expect(html).toContain("新增");
  });

  test("只有左邊時不畫空的右欄", () => {
    const html = toolbar({ left: "<span>x</span>" });
    expect(html).toContain('class="flex min-w-0 flex-wrap items-center gap-2"');
    // 右欄的容器是 `class="flex flex-wrap items-center gap-2"`（沒有 min-w-0）；
    // 左欄的字串包含它，所以要用**含引號的完整屬性**比對，不能用子字串。
    expect(html).not.toContain('class="flex flex-wrap items-center gap-2"');
  });
});

describe("§4.6.1 L0：樣板的顏色一律走 token", () => {
  const outputs = [
    panel({ body: "<p>x</p>", title: "t", description: "d", actions: "<a>a</a>", tone: "warning" }),
    formPanel({ action: "/x", body: "<input />", footer: "<button>x</button>", tone: "info" }),
    field({ label: "l", control: "<input />", hint: "h" }),
    field({ label: "l", control: "<input />", error: "e" }),
    emptyState({ title: "t", description: "d", action: "<a>a</a>" }),
    toolbar({ left: "<span>l</span>", right: "<a>r</a>" }),
  ];

  test("沒有 Tailwind 色階", () => {
    for (const html of outputs) expect(html).not.toMatch(PALETTE);
  });

  test("沒有 dark: 變體", () => {
    for (const html of outputs) expect(html).not.toMatch(DARK_VARIANT);
  });

  test("沒有十六進位色", () => {
    for (const html of outputs) expect(html).not.toMatch(HEX);
  });

  test("樣板用到的每個 class 都真的會產生 CSS", async () => {
    const missing: string[] = [];
    for (const html of outputs) {
      for (const token of classTokens(html)) {
        if (!(await hasRule(token)) && !missing.includes(token)) missing.push(token);
      }
    }
    expect(missing).toEqual([]);
  });
});

describe("§4.6.1 L0：既有頁面也不准寫死顏色", () => {
  test("views/ 的 class 沒有色階、dark: 或十六進位", () => {
    const dir = new URL(".", import.meta.url).pathname;
    const offenders: string[] = [];
    for (const file of readdirSync(dir)) {
      if (!file.endsWith(".ts") || file.endsWith(".test.ts")) continue;
      const source = readFileSync(`${dir}/${file}`, "utf8");
      for (const token of classTokens(source)) {
        if (PALETTE.test(token) || DARK_VARIANT.test(token) || HEX.test(token)) {
          offenders.push(`${file}: ${token}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});
