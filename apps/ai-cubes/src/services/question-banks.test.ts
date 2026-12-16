/**
 * 題庫服務的契約：內建題庫的目錄長什麼樣、自訂題目怎麼存、判定 JSON 怎麼驗。
 *
 * 這裡刻意不碰 HTTP（那是 `routes/question-banks.test.ts` 的事），只釘住「資料
 * 對不對」——尤其兩件錯了不會報錯的事：
 *
 * 1. **內建題目每一題都有難度／語言／能力標籤**：漏一題不會壞，只會讓畫面上
 *    那一列看起來像「未分類」。
 * 2. **判定 JSON 的驗證**：存進去的東西跑測時要看得懂；現在不收緊，之後就會
 *    出現「頁面存得進去、評分器看不懂」的題目。
 */

import { describe, expect, test } from "bun:test";
import { ensureSystemSchema, openRawStore } from "@aicubes/kernel";
import type { PlatformStore } from "@aicubes/kernel";
import {
  BUILTIN_BANKS,
  EXPECT_TYPE_SPECS,
  EXPECT_TYPES,
  QUESTION_DIFFICULTIES,
  bankCounts,
  createBank,
  createQuestion,
  deleteBank,
  deleteQuestion,
  emptyQuestionForm,
  findCustomQuestion,
  listQuestionBanks,
  parseBankInput,
  parseExpect,
  parseQuestionInput,
  questionBankExists,
  questionToForm,
  setQuestionEnabled,
  titleOfPrompt,
  updateQuestion,
} from "./question-banks";

async function freshStore(): Promise<PlatformStore> {
  const store = openRawStore(":memory:");
  await ensureSystemSchema(store);
  return store;
}

/** 一份合法的最小題目輸入（測試再依需要覆寫）。 */
function questionValues(overrides: Record<string, string> = {}) {
  return {
    ...emptyQuestionForm([{ id: "chat", name: "對話品質題庫", description: "", kind: "chat", builtin: true, questions: [] }]),
    prompt: "計算 1+1，只回答數字。",
    expectJson: EXPECT_TYPE_SPECS.numeric.example,
    ...overrides,
  };
}

describe("內建題庫的目錄", () => {
  test("三本都在，題數是 11／8／6", async () => {
    const store = await freshStore();
    const banks = await listQuestionBanks(store);
    expect(banks.filter((bank) => bank.builtin).map((bank) => bank.id)).toEqual([
      "chat",
      "agent",
      "translation",
    ]);
    expect(banks.find((bank) => bank.id === "chat")?.questions.length).toBe(11);
    expect(banks.find((bank) => bank.id === "agent")?.questions.length).toBe(8);
    expect(banks.find((bank) => bank.id === "translation")?.questions.length).toBe(6);
    await store.close();
  });

  test("每一題都有難度、語言與能力標籤，而且題幹不是空的", async () => {
    const store = await freshStore();
    const banks = await listQuestionBanks(store);
    for (const bank of banks.filter((item) => item.builtin)) {
      for (const question of bank.questions) {
        expect(QUESTION_DIFFICULTIES).toContain(question.difficulty);
        expect(question.language.length).toBeGreaterThan(0);
        // 沒有能力標籤的題目在畫面上是「—」；內建題目不該有這種空洞。
        expect(question.capability.length).toBeGreaterThan(0);
        expect(question.prompt.length).toBeGreaterThan(0);
        expect(question.expectLabel).toBe("程式判定");
        expect(question.source).toBe("builtin");
        expect(question.enabled).toBe(true);
      }
    }
    await store.close();
  });

  test("難度統計加起來等於總題數", async () => {
    const store = await freshStore();
    for (const bank of await listQuestionBanks(store)) {
      const counts = bankCounts(bank);
      expect(counts.easy + counts.medium + counts.hard).toBe(counts.total);
    }
    await store.close();
  });

  test("題幹超過一行時，標題只取第一行", () => {
    expect(titleOfPrompt("第一行\n第二行")).toBe("第一行");
    expect(titleOfPrompt(`${"字".repeat(100)}`)).toHaveLength(59); // 58 字 + 省略號
  });
});

describe("自訂題目", () => {
  test("新增、查到、更新、停用、刪除", async () => {
    const store = await freshStore();
    const values = questionValues();
    const parsed = parseQuestionInput(values);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const id = await createQuestion(store, parsed.input, "usr_test");

    const created = await findCustomQuestion(store, id);
    expect(created?.prompt).toBe(values.prompt);
    expect(created?.difficulty).toBe("medium");
    expect(created?.expectLabel).toBe("數字");
    expect(created?.expectJson).toContain('"numeric"');

    const banks = await listQuestionBanks(store);
    expect(banks.find((bank) => bank.id === "chat")?.questions.some((item) => item.id === id)).toBe(true);

    const updated = await updateQuestion(store, id, {
      ...parsed.input,
      prompt: "換一題：2+2 是多少？",
      difficulty: "hard",
      expect: { type: "reference", params: { answer: "4" } },
    });
    expect(updated).toBe(true);
    const after = await findCustomQuestion(store, id);
    expect(after?.prompt).toBe("換一題：2+2 是多少？");
    expect(after?.difficulty).toBe("hard");
    expect(after?.expectLabel).toBe("參考答案");

    expect(await setQuestionEnabled(store, id, false)).toBe(true);
    expect((await findCustomQuestion(store, id))?.enabled).toBe(false);

    expect(await deleteQuestion(store, id)).toBe(true);
    expect(await findCustomQuestion(store, id)).toBeNull();
    // 刪掉之後題庫本身還在（題目才是使用者建立的資料）。
    expect(await questionBankExists(store, "chat")).toBe(true);
    await store.close();
  });

  test("無法更新／停用／刪除不存在的題目（內建題目也不在 DB 裡）", async () => {
    const store = await freshStore();
    const values = questionValues();
    const parsed = parseQuestionInput(values);
    if (!parsed.ok) throw new Error(parsed.error);
    expect(await updateQuestion(store, "no-such-question", parsed.input)).toBe(false);
    expect(await setQuestionEnabled(store, "no-such-question", false)).toBe(false);
    expect(await deleteQuestion(store, "no-such-question")).toBe(false);
    // 內建題目（例如 math）刻意不進 DB：用題目 id 去找會找不到。
    expect(await findCustomQuestion(store, "math")).toBeNull();
    await store.close();
  });

  test("把自訂題目掛在內建題庫時，排在內建題目後面", async () => {
    const store = await freshStore();
    const values = questionValues({ bankId: "translation" });
    const parsed = parseQuestionInput(values);
    if (!parsed.ok) throw new Error(parsed.error);
    await createQuestion(store, parsed.input, "usr_test");
    const bank = (await listQuestionBanks(store)).find((item) => item.id === "translation");
    expect(bank?.questions).toHaveLength(7);
    expect(bank?.questions.at(-1)?.source).toBe("user");
    await store.close();
  });

  test("編輯表單可以從題目還原，空表單預設選第一本題庫", async () => {
    const store = await freshStore();
    const banks = await listQuestionBanks(store);
    const empty = emptyQuestionForm(banks);
    expect(empty.bankId).toBe("chat");
    expect(empty.difficulty).toBe("medium");
    expect(empty.language).toBe("zh-Hant");
    expect(empty.expectJson).toBe(EXPECT_TYPE_SPECS.reference.example);

    const parsed = parseQuestionInput(questionValues());
    if (!parsed.ok) throw new Error(parsed.error);
    const id = await createQuestion(store, parsed.input, "usr_test");
    const question = await findCustomQuestion(store, id);
    if (!question) throw new Error("找不到剛剛建立的題目");
    const form = questionToForm(question);
    expect(form.id).toBe(id);
    expect(form.prompt).toBe(parsed.input.prompt);
    expect(form.expectJson).toContain('"numeric"');
    await store.close();
  });
});

describe("自訂題庫", () => {
  test("新增一本題庫 → 出現在清單最後 → 加題 → 刪題庫連同題目一起刪", async () => {
    const store = await freshStore();
    const id = await createBank(store, { name: "日文擴充", description: "日文題", kind: "translation" });
    const questionInput = parseQuestionInput(questionValues({ bankId: id }));
    if (!questionInput.ok) throw new Error(questionInput.error);
    await createQuestion(store, questionInput.input, "usr_test");

    const banks = await listQuestionBanks(store);
    const bank = banks.find((item) => item.id === id);
    expect(bank?.name).toBe("日文擴充");
    expect(bank?.builtin).toBe(false);
    expect(bank?.questions).toHaveLength(1);

    expect(await deleteBank(store, id)).toBe(1);
    expect((await listQuestionBanks(store)).some((item) => item.id === id)).toBe(false);
    expect(await findCustomQuestion(store, questionInput.input.id)).toBeNull();
    await store.close();
  });

  test("內建題庫不能刪，不存在的題庫也不能刪", async () => {
    const store = await freshStore();
    expect(await deleteBank(store, "chat")).toBeNull();
    expect(await deleteBank(store, "no-such-bank")).toBeNull();
    // 內建題庫一直都在。
    expect(await questionBankExists(store, "chat")).toBe(true);
    await store.close();
  });

  test("parseBankInput 的名稱與說明驗證", () => {
    expect(parseBankInput({ name: "", description: "", kind: "chat" }).ok).toBe(false);
    expect(parseBankInput({ name: "x".repeat(121), description: "", kind: "chat" }).ok).toBe(false);
    expect(parseBankInput({ name: "好題庫", description: "x".repeat(501), kind: "chat" }).ok).toBe(false);
    expect(parseBankInput({ name: "好題庫", description: "", kind: "nope" }).ok).toBe(false);
    const ok = parseBankInput({ name: " 好題庫 ", description: " 說明 ", kind: "" });
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.value).toEqual({ name: "好題庫", description: "說明", kind: "other" });
  });
});

describe("判定 JSON", () => {
  test("每一種型別的範例都真的能通過驗證（範例不能是壞的）", () => {
    for (const type of EXPECT_TYPES) {
      const parsed = parseExpect(EXPECT_TYPE_SPECS[type].example);
      expect(parsed.ok).toBe(true);
      if (parsed.ok) expect(parsed.spec.type).toBe(type);
    }
  });

  test("拒絕：不是 JSON、不是物件、缺 params、不認識的型別", () => {
    expect(parseExpect("").ok).toBe(false);
    expect(parseExpect("{").ok).toBe(false);
    expect(parseExpect("[]").ok).toBe(false);
    expect(parseExpect('{"type":"numeric"}').ok).toBe(false);
    expect(parseExpect('{"type":"nope","params":{}}').ok).toBe(false);
    expect(parseExpect('{"type":"numeric","params":{}}').ok).toBe(false);
  });

  test("逐型別的必要參數", () => {
    expect(parseExpect('{"type":"numeric","params":{"expected":594}}').ok).toBe(true);
    expect(parseExpect('{"type":"numeric","params":{"expected":"594"}}').ok).toBe(false);
    expect(parseExpect('{"type":"numeric","params":{"expected":594,"tolerance":-1}}').ok).toBe(false);
    expect(parseExpect('{"type":"contains_all","params":{"keywords":[]}}').ok).toBe(false);
    expect(parseExpect('{"type":"contains_all","params":{"keywords":["a",""]}}').ok).toBe(false);
    expect(parseExpect('{"type":"regex","params":{"pattern":"["}}').ok).toBe(false);
    expect(parseExpect('{"type":"tool_calls","params":{"calls":[{"args":{}}]}}').ok).toBe(false);
    expect(parseExpect('{"type":"tool_calls","params":{"calls":[{"name":"get_time"}],"ordered":"yes"}}').ok).toBe(false);
    expect(parseExpect('{"type":"code_run","params":{"entry":"f","tests":[{"args":[]}]}}').ok).toBe(false);
    expect(parseExpect('{"type":"svg","params":{}}').ok).toBe(false);
    expect(parseExpect('{"type":"json","params":{"fields":{}}}').ok).toBe(false);
  });
});

describe("題目表單驗證", () => {
  test("題庫、難度、語言、能力、題目長度與備註", () => {
    expect(parseQuestionInput(questionValues({ bankId: "" })).ok).toBe(false);
    expect(parseQuestionInput(questionValues({ difficulty: "insane" })).ok).toBe(false);
    expect(parseQuestionInput(questionValues({ language: "中文" })).ok).toBe(false);
    expect(parseQuestionInput(questionValues({ language: "zh-Hant" })).ok).toBe(true);
    expect(parseQuestionInput(questionValues({ capability: "nope" })).ok).toBe(false);
    expect(parseQuestionInput(questionValues({ prompt: "   " })).ok).toBe(false);
    expect(parseQuestionInput(questionValues({ prompt: "字".repeat(2001) })).ok).toBe(false);
    expect(parseQuestionInput(questionValues({ note: "字".repeat(501) })).ok).toBe(false);
  });

  test("合法的題目會把 expect 一起帶進輸入", () => {
    const parsed = parseQuestionInput(questionValues());
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.input.expect.type).toBe("numeric");
    expect(parsed.input.difficulty).toBe("medium");
  });
});
