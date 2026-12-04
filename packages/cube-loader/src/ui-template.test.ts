/**
 * `ui.json` 校驗器：市集商品的入場券。
 *
 * 這一支守的是「壞掉的 ui-cube 進不來、進來的那個一定有明確的拒絕理由」：
 *
 * 1. **結構**：五個控件 class 齊全、`field` 有 `control` 恰好一次、`grid` 有 `fields`、
 *    `group` 是 `fieldset` 且帶 `legend` ＋ `fields`。
 * 2. **class 紀律**：不得用 Tailwind 色階、`dark:` 變體、十六進位色、引號或 `url(`
 *    —— 前三個是主題會破功，後兩個是跳出 `class="…"` 屬性的路徑。
 * 3. **成本上限**：節點數與巢狀深度。模板是第三方資料，沒有上限就等於讓人把
 *    一棵上千節點的樹丟進來，每次畫表單都走一遍。
 *
 * 錯誤訊息的要求跟其他地方一致：**說出是哪一個欄位、為什麼**。插槽頁會把
 * `errors` 原樣列出來，所以「不合法」這四個字沒有幫助。
 */

import { describe, expect, test } from "bun:test";
import { classProblem, parseUiTemplate, type ParseUiTemplateResult } from "./ui-template";

/** 一份最小合法模板。每個負向測試只改它一個地方。 */
function validRaw(): Record<string, unknown> {
  return {
    schemaVersion: "1",
    name: "測試外觀",
    nameEn: "test-skin",
    controls: {
      input: "input input-bordered",
      monoInput: "input input-bordered font-mono text-xs",
      select: "select select-bordered",
      textarea: "textarea textarea-bordered",
      checkbox: "checkbox",
    },
    field: { tag: "div", class: "flex flex-col gap-1.5", children: ["label", "control", "hint"] },
    grid: { tag: "div", class: "grid gap-4 sm:grid-cols-2", children: ["fields"] },
    group: {
      tag: "fieldset",
      class: "border-t border-base-300 pt-4",
      children: ["legend", { tag: "div", class: "grid gap-4 sm:grid-cols-2", children: ["fields"] }],
    },
  };
}

function expectRejected(result: ParseUiTemplateResult): string[] {
  if (result.ok) throw new Error("預期被拒絕，但通過了");
  return result.errors;
}

/** 一句話：錯誤訊息裡有沒有提到某個字。 */
function mentions(errors: string[], needle: string): boolean {
  return errors.some((error) => error.includes(needle));
}

describe("parseUiTemplate：合法模板", () => {
  test("最小模板通過，並把 class 去掉前後空白", () => {
    const raw = validRaw();
    (raw.controls as Record<string, string>).input = "  input input-bordered  ";
    const result = parseUiTemplate(raw);
    if (!result.ok) throw new Error(`不該被拒絕：${result.errors.join("；")}`);
    expect(result.template.controls.input).toBe("input input-bordered");
    expect(result.template.name).toBe("測試外觀");
    expect(result.template.nameEn).toBe("test-skin");
  });

  test("nameEn 可以不填（第三方資源沒有強制英文副名）", () => {
    const raw = validRaw();
    delete raw.nameEn;
    const result = parseUiTemplate(raw);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.template.nameEn).toBeUndefined();
  });

  test("節點可以嵌套（group 裡面包一層 div 放 grid）", () => {
    const raw = validRaw();
    raw.group = {
      tag: "fieldset",
      class: "rounded-xl",
      children: [
        "legend",
        { tag: "div", class: "px-2", children: [{ tag: "section", class: "grid gap-3", children: ["fields"] }] },
      ],
    };
    expect(parseUiTemplate(raw).ok).toBe(true);
  });
});

describe("parseUiTemplate：class 紀律（主題不能破功）", () => {
  test("Tailwind 色階：拒絕，並說出是哪個鍵", () => {
    const raw = validRaw();
    (raw.controls as Record<string, string>).input = "input bg-gray-900";
    const errors = expectRejected(parseUiTemplate(raw));
    expect(mentions(errors, "controls.input")).toBe(true);
    expect(mentions(errors, "色階")).toBe(true);
  });

  test("dark: 變體：拒絕", () => {
    const raw = validRaw();
    (raw.field as Record<string, unknown>).class = "flex dark:bg-slate-800";
    const errors = expectRejected(parseUiTemplate(raw));
    expect(mentions(errors, "dark:")).toBe(true);
  });

  test("十六進位色：拒絕（含 bg-[#fff] 這種任意值寫法）", () => {
    expect(classProblem("bg-[#fff]", "x")).toContain("十六進位色");
    expect(classProblem("text-[#2563eb]", "x")).toContain("十六進位色");
    expect(classProblem("#2563eb", "x")).toContain("十六進位色");
  });

  test("引號：拒絕（這是唯一會跳出 class 屬性的路徑）", () => {
    for (const bad of ['a"b', "a'b", "a`b", "a<b", "a>b"]) {
      expect(classProblem(bad, "x")).not.toBeNull();
    }
  });

  test("url()：拒絕（遠端資源載入會變成外洩路徑）", () => {
    expect(classProblem("bg-[url(https://x/y.png)]", "x")).not.toBeNull();
  });

  test("語義 token 全數放行", () => {
    for (const good of [
      "input input-bordered",
      "bg-base-100 text-base-content",
      "border-base-300",
      "text-base-content/50",
      "bg-primary-solid text-primary-content hover:bg-primary-solid-hover",
      "w-[28rem] rounded-[10px]", // 任意值寬度／圓角不算顏色
      "font-mono text-xs uppercase tracking-wide",
    ]) {
      expect(classProblem(good, "x")).toBeNull();
    }
  });

  test("單獨的 dark: 仍算變體（不是只有前面接東西才算）", () => {
    expect(classProblem("dark:bg-base-200", "x")).not.toBeNull();
  });

  test("空字串：拒絕（空 class 會讓控件完全沒有造型）", () => {
    expect(classProblem("   ", "x")).toContain("不能是空的");
  });
});

describe("parseUiTemplate：結構", () => {
  test("schemaVersion 不是 1：拒絕", () => {
    const raw = validRaw();
    raw.schemaVersion = "2";
    expect(mentions(expectRejected(parseUiTemplate(raw)), "schemaVersion")).toBe(true);
  });

  test("name 沒填：拒絕", () => {
    const raw = validRaw();
    delete raw.name;
    expect(mentions(expectRejected(parseUiTemplate(raw)), "name")).toBe(true);
  });

  test("controls 少一個鍵：拒絕（不做部分覆蓋，否則跟內建模板會走兩條路）", () => {
    const raw = validRaw();
    delete (raw.controls as Record<string, string>).textarea;
    const errors = expectRejected(parseUiTemplate(raw));
    expect(mentions(errors, "controls.textarea")).toBe(true);
  });

  test("controls 多一個不認得的鍵：拒絕", () => {
    const raw = validRaw();
    (raw.controls as Record<string, string>).radio = "radio";
    expect(mentions(expectRejected(parseUiTemplate(raw)), "radio")).toBe(true);
  });

  test("field 沒有 control：拒絕", () => {
    const raw = validRaw();
    raw.field = { tag: "div", class: "flex", children: ["label", "hint"] };
    expect(mentions(expectRejected(parseUiTemplate(raw)), "control")).toBe(true);
  });

  test("field 有兩個 control：拒絕（同一格畫兩次）", () => {
    const raw = validRaw();
    raw.field = { tag: "div", class: "flex", children: ["label", "control", "control"] };
    const errors = expectRejected(parseUiTemplate(raw));
    expect(mentions(errors, "重複")).toBe(true);
    expect(mentions(errors, "control")).toBe(true);
  });

  test("grid 沒有 fields：拒絕", () => {
    const raw = validRaw();
    // 有子項（所以不是「空陣列」那種錯），但裡面沒有 fields。
    raw.grid = { tag: "div", class: "grid", children: ["label"] };
    expect(mentions(expectRejected(parseUiTemplate(raw)), "fields")).toBe(true);
  });

  test("group 沒有 legend：拒絕（分段標題是 fieldset 的意義所在）", () => {
    const raw = validRaw();
    raw.group = { tag: "fieldset", class: "border-t", children: ["fields"] };
    expect(mentions(expectRejected(parseUiTemplate(raw)), "legend")).toBe(true);
  });

  test("group 根標籤不是 fieldset：拒絕", () => {
    const raw = validRaw();
    raw.group = { tag: "div", class: "border-t", children: ["legend", "fields"] };
    expect(mentions(expectRejected(parseUiTemplate(raw)), "fieldset")).toBe(true);
  });

  test("grid 根標籤不是 div：拒絕", () => {
    const raw = validRaw();
    raw.grid = { tag: "section", class: "grid", children: ["fields"] };
    expect(mentions(expectRejected(parseUiTemplate(raw)), "div")).toBe(true);
  });

  test("不認得的標籤：拒絕，並列出可用的那些", () => {
    const raw = validRaw();
    raw.field = { tag: "script", class: "flex", children: ["control"] };
    const errors = expectRejected(parseUiTemplate(raw));
    expect(mentions(errors, "script")).toBe(true);
    expect(mentions(errors, "div")).toBe(true);
  });

  test("不認得的 part：拒絕", () => {
    const raw = validRaw();
    raw.field = { tag: "div", class: "flex", children: ["control", "wat"] };
    expect(mentions(expectRejected(parseUiTemplate(raw)), "wat")).toBe(true);
  });

  test("最外層不是物件：拒絕", () => {
    expect(parseUiTemplate(null).ok).toBe(false);
    expect(parseUiTemplate("{}").ok).toBe(false);
    expect(parseUiTemplate([]).ok).toBe(false);
  });
});

describe("parseUiTemplate：成本上限", () => {
  test("巢狀超過三層：拒絕", () => {
    const raw = validRaw();
    // field 本身算第 1 層，所以要四層節點才會踩到上限（MAX_DEPTH = 3）。
    raw.field = {
      tag: "div",
      class: "a",
      children: [
        { tag: "div", class: "b", children: [{ tag: "div", class: "c", children: [{ tag: "div", class: "d", children: ["control"] }] }] },
      ],
    };
    expect(mentions(expectRejected(parseUiTemplate(raw)), "巢狀")).toBe(true);
  });

  test("節點太多：拒絕（模板是第三方資料，不能讓它拖垮每次渲染）", () => {
    const raw = validRaw();
    // 在 group 裡塞一大堆同層節點。
    const many = Array.from({ length: 30 }, () => ({ tag: "span", class: "block", children: ["label"] }));
    raw.group = { tag: "fieldset", class: "grid", children: ["legend", "fields", ...many] };
    expect(mentions(expectRejected(parseUiTemplate(raw)), "節點")).toBe(true);
  });
});
