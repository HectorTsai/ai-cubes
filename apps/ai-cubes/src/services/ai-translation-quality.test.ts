/**
 * 翻譯題庫的評分契約：只看得到什麼（關鍵詞、數字、語言），不看「像不像」。
 *
 * 這裡最重要的兩條：
 * - **數字與代號原樣保留**（`9:30`、`A-778`、`2026-12-05`、`502`）：翻譯模型最
 *   常見的失分點就是把專有名詞「順」成別的東西。
 * - **「只輸出譯文」要守住**：多一句「希望對你有幫助」就不算通過 —— 那句話在
 *   翻譯 API 裡會一起被貼到使用者的文件上。
 */

import { describe, expect, test } from "bun:test";
import { AI_TRANSLATION_QUESTIONS, translationVerdict } from "./ai-translation-quality";
import type { AiQualityAnswer, AiQualityQuestion } from "./ai-quality";

function question(id: string): AiQualityQuestion {
  const found = AI_TRANSLATION_QUESTIONS.find((item) => item.id === id);
  if (!found) throw new Error(`題庫沒有 ${id}`);
  return found;
}

function grade(id: string, text: string): boolean {
  const check = question(id).check;
  if (!check) throw new Error(`${id} 沒有 check`);
  return check({ text, toolCalls: [] } satisfies AiQualityAnswer);
}

describe("翻譯題庫", () => {
  test("中翻英：英文關鍵詞到齊，而且不該殘留中文", () => {
    expect(grade("translate-zh-en-basic", "The cat is sleeping.")).toBe(true);
    expect(grade("translate-zh-en-basic", "The cat is sleeping. 希望有幫助")).toBe(false);
    expect(grade("translate-zh-en-basic", "The dog is sleeping.")).toBe(false);
  });

  test("英翻中：中文要翻對，數字原樣保留", () => {
    expect(grade("translate-en-zh-number", "會議明天上午 9:30 開始。")).toBe(true);
    // 「9點30分」是正確的中文寫法（Google 實測就是這樣翻），比字串會誤判。
    expect(grade("translate-en-zh-number", "會議明天上午9點30分開始。")).toBe(true);
    expect(grade("translate-en-zh-number", "會議明天上午九點半開始。")).toBe(false);
    expect(grade("translate-en-zh-number", "The meeting starts at 9:30.")).toBe(false);
  });

  test("中翻日：要有漢字「窓」與假名（照抄中文不算）", () => {
    expect(grade("translate-zh-ja", "窓を閉めてください。")).toBe(true);
    expect(grade("translate-zh-ja", "請把窗戶關上。")).toBe(false);
    // 只有漢字、沒有假名：那是複製漢字不是日文。
    expect(grade("translate-zh-ja", "窓 閉")).toBe(false);
  });

  test("日翻中：意思到就好（明天／雨）", () => {
    expect(grade("translate-ja-zh", "明天可能會下雨。")).toBe(true);
    expect(grade("translate-ja-zh", "明日は雨が降るでしょう。")).toBe(false);
  });

  test("代號與日期：一字不差，而且不能加客套話", () => {
    expect(grade("translate-zh-en-ids", "Order A-778 was shipped on 2026-12-05.")).toBe(true);
    expect(grade("translate-zh-en-ids", "Order A-778 was shipped on 2026-12-05. Hope this helps!")).toBe(false);
    // 中文沒翻乾淨。
    expect(grade("translate-zh-en-ids", "Order A-778 已 shipped on 2026-12-05.")).toBe(false);
    // 日期換了寫法但還是同一天（`December 5, 2026`）算對；換成別的一天才算錯。
    expect(grade("translate-zh-en-ids", "Order A-778 was shipped on December 5, 2026.")).toBe(true);
    expect(grade("translate-zh-en-ids", "Order A-778 shipped 5 Dec 2026.")).toBe(true);
    expect(grade("translate-zh-en-ids", "Order A-778 was shipped on December 6, 2026.")).toBe(false);
  });

  test("技術句：502 與「錯誤」都要有", () => {
    expect(grade("translate-en-zh-tech", "伺服器回傳 502 錯誤。")).toBe(true);
    expect(grade("translate-en-zh-tech", "伺服器回傳 502。")).toBe(false);
    expect(grade("translate-en-zh-tech", "伺服器出錯了。")).toBe(false);
  });

  test("門檻：6 題錯 1 題還算好，錯到 3 題以上不適合", () => {
    expect(translationVerdict(6)).toBe("good");
    expect(translationVerdict(5)).toBe("good");
    expect(translationVerdict(4)).toBe("fair");
    expect(translationVerdict(3)).toBe("fair");
    expect(translationVerdict(2)).toBe("poor");
    expect(AI_TRANSLATION_QUESTIONS).toHaveLength(6);
  });
});
