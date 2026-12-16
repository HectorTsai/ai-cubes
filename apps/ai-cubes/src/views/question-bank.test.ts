/**
 * 「題庫」頁的畫面契約：難度標籤、來源、唯讀與可編輯的差別、跳脫。
 *
 * 路由測試已經走過真正的存檔流程；這裡只釘「畫出來的東西」——尤其
 * **題幹是使用者輸入**，它會出現在 `title` 與表格裡，漏了跳脫就是一個 XSS。
 */

import { describe, expect, test } from "bun:test";
import { pageModelSchema } from "@aicubes/shared";
import type { SessionUser } from "@aicubes/shared";
import type { QuestionBankView, QuestionView } from "../services/question-banks";
import { questionBankPage } from "./question-bank";

const USER: SessionUser = {
  id: "u-test",
  email: "test@example.com",
  displayName: "測試",
  role: "owner",
  status: "active",
};

function builtinQuestion(overrides: Partial<QuestionView> = {}): QuestionView {
  return {
    id: "math",
    bankId: "chat",
    label: "多步算術",
    prompt: "計算 (17×23+29×7) 是多少？只回答最終數字。",
    difficulty: "medium",
    language: "zh-Hant",
    capability: "math",
    source: "builtin",
    enabled: true,
    expectLabel: "程式判定",
    expectJson: "",
    note: "17×23+29×7",
    updatedAt: 0,
    ...overrides,
  };
}

function customQuestion(overrides: Partial<QuestionView> = {}): QuestionView {
  return {
    id: "q_test",
    bankId: "qb_test",
    label: "日翻中（短句）",
    prompt: "把下面這句話翻成中文，只輸出譯文：猫が寝ています。",
    difficulty: "hard",
    language: "ja",
    capability: "translation",
    source: "user",
    enabled: false,
    expectLabel: "包含全部關鍵詞",
    expectJson: '{"type":"contains_all","params":{"keywords":["貓"]}}',
    note: "只檢查關鍵詞",
    updatedAt: Date.now(),
    ...overrides,
  };
}

const BANKS: QuestionBankView[] = [
  {
    id: "chat",
    name: "對話品質題庫",
    description: "對話與推理。",
    kind: "chat",
    builtin: true,
    questions: [builtinQuestion()],
  },
  {
    id: "qb_test",
    name: "我的日文題庫",
    description: "自己加的。",
    kind: "translation",
    builtin: false,
    questions: [customQuestion()],
  },
];

function render(overrides: Partial<Parameters<typeof questionBankPage>[0]> = {}) {
  return questionBankPage({
    user: USER,
    banks: BANKS,
    values: {
      id: "",
      bankId: "chat",
      difficulty: "medium",
      language: "zh-Hant",
      capability: "",
      prompt: "",
      expectJson: '{"type":"reference","params":{"answer":"42"}}',
      note: "",
    },
    editing: false,
    ...overrides,
  });
}

describe("題庫頁的畫面", () => {
  test("難度標籤與語言／能力的說法", () => {
    const html = render();
    // 內建那一題是中：黃色。「易」與「難」在統計列也會出現，所以看 badge 本身。
    expect(html).toContain('<span class="badge badge-warning badge-sm" title="中">中</span>');
    // 自訂那一題是難：紅色；語言是 ja → 顯示「日文」；能力 translation → 「翻譯」。
    expect(html).toContain('<span class="badge badge-error badge-sm" title="難">難</span>');
    expect(html).toContain("日文");
    expect(html).toContain("翻譯");
  });

  test("內建題目只標「內建」，自訂題目才有編輯／停用／刪除", () => {
    const html = render();
    // 內建那一列沒有連到編輯的連結。
    expect(html).not.toContain("?edit=math");
    // 自訂那一列有編輯、停用（目前是停用→所以按鈕是「啟用」）、刪除。
    expect(html).toContain("?edit=q_test");
    expect(html).toContain("/question-banks/questions/q_test/toggle");
    expect(html).toContain("/question-banks/questions/q_test/delete");
    expect(html).toContain(">啟用<");
  });

  test("自訂題庫可以刪，內建題庫沒有刪除按鈕", () => {
    const html = render();
    expect(html).toContain("/question-banks/qb_test/delete");
    expect(html).not.toContain("/question-banks/chat/delete");
  });

  test("題幹會跳脫：`<script>` 不會變成標籤", () => {
    const evil = '<script>alert("x")</script>';
    const html = render({
      banks: [
        {
          id: "qb_test",
          name: "壞題庫",
          description: "",
          kind: "other",
          builtin: false,
          questions: [customQuestion({ prompt: evil, label: evil })],
        },
      ],
    });
    expect(html).not.toContain(evil);
    expect(html).toContain("&lt;script&gt;");
  });

  test("空題庫有一句話，不是一張空表", () => {
    const html = render({
      banks: [
        {
          id: "qb_empty",
          name: "空題庫",
          description: "",
          kind: "other",
          builtin: false,
          questions: [],
        },
      ],
    });
    expect(html).toContain("這本題庫還沒有題目");
    expect(html).not.toContain("data-bank-table");
  });

  test("編輯模式：標題與按鈕換成「編輯題目／儲存題目」，而且取消回列表", () => {
    const html = render({
      editing: true,
      values: {
        id: "q_test",
        bankId: "qb_test",
        difficulty: "hard",
        language: "ja",
        capability: "translation",
        prompt: "既有的題目",
        expectJson: '{"type":"reference","params":{"answer":"x"}}',
        note: "",
      },
    });
    expect(html).toContain("編輯題目");
    expect(html).toContain("儲存題目");
    expect(html).toContain("取消");
    expect(html).toContain("既有的題目");
    // 編輯時 id 要跟著表單回去，否則存檔會變成新增一筆。
    expect(html).toContain('name="id" value="q_test"');
  });

  test("驗證失敗：錯誤畫在表單上方，值還在", () => {
    const html = render({
      formError: "numeric 需要 params.expected（數字）",
      values: {
        id: "",
        bankId: "chat",
        difficulty: "medium",
        language: "zh-Hant",
        capability: "math",
        prompt: "被留在表單裡的題目",
        expectJson: '{"type":"numeric","params":{}}',
        note: "",
      },
    });
    expect(html).toContain("numeric 需要 params.expected");
    expect(html).toContain("被留在表單裡的題目");
  });

  test("頁面資料合 schema，寫得出題庫、統計與「還沒接跑測」", () => {
    const html = render();
    const match = html.match(/<script type="application\/json" id="page-model">([\s\S]*?)<\/script>/);
    if (!match?.[1]) throw new Error("沒有 page-model");
    const model = pageModelSchema.parse(JSON.parse(match[1]));
    const facts = model.facts.join("\n");
    expect(facts).toContain("對話品質題庫");
    expect(facts).toContain("我的日文題庫");
    expect(facts).toContain("共 1 題");
    expect(facts).toContain("還不會抽到");
    expect(model.summary).toContain("不跑測試");
  });
});
