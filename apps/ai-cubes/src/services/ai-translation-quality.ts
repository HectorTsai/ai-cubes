/**
 * 「這顆模型能不能拿來翻譯」的題庫：固定 6 題，全部可自動評分。
 *
 * ## 為什麼翻譯要自己一組題
 *
 * 翻譯是目前**唯一沒有專屬插槽**的能力：它是 `ai` 插槽上的模型做的一件事。
 * 「這顆模型值不值得當翻譯模型」跟「它會不會聊天」不是同一件事 —— 32B 的聊天
 * 模型可能把「貓在睡覺」翻成一段解釋，而 4B 的翻譯特化模型翻得又快又準。
 *
 * ## 怎麼判（不看「像不像」，看得到什麼）
 *
 * 每一題只檢查**機械可驗的東西**：
 *
 * - 譯文裡有沒有該出現的關鍵詞（英文 `cat`／`sleep`、中文「會議」「雨」）；
 * - 數字與代號有沒有原樣保留（`9:30`、`A-778`、`2026-12-05`、`502`）；
 *   日期與時間是**解析後比對**（`translation-anchors.ts`），不是字串比對 —— 譯文把
 *   `2026-12-05` 寫成 `05.12.2026` 或 `December 5, 2026` 仍然是同一天。
 * - 語言對不對（zh→en 不該殘留中文、zh→ja 要有假名）；
 * - 有沒有守住「只輸出譯文」這個指令（翻譯模型最常見的失分點是加一句「希望對你有幫助」）。
 *
 * 這種判法抓不到「文筆好不好」，但抓得到「翻譯模型最基本的三件事」：意思到、
 * 專有名詞與數字不走鐘、不廢話。要更細的品質只能靠人看，那不適合放進自動測試。
 *
 * ## 題數與門檻綁在一起
 *
 * 門檻只看 {@link AI_TRANSLATION_QUESTIONS} 的長度（見 {@link translationVerdict}），
 * 題庫改了門檻跟著走。
 *
 * @module
 */

import type { AiQualityQuestion } from "./ai-quality";
import { hasDate, hasTime } from "./translation-anchors";

/** 有沒有殘留中文字（zh→en 的譯文不該有）。 */
function hasChinese(text: string): boolean {
  return /[\u4e00-\u9fff]/.test(text);
}

/** 有沒有日文假名（zh→ja 的譯文一定要有）。 */
function hasKana(text: string): boolean {
  return /[\u3040-\u30ff]/.test(text);
}

/** 去掉常見的客套尾巴，判斷「只輸出譯文」守不守得住。 */
function hasChatter(text: string): boolean {
  return /(希望|請參考|以上|如果需要|hope this helps|let me know|feel free)/i.test(text);
}

export const AI_TRANSLATION_QUESTIONS: readonly AiQualityQuestion[] = [
  {
    id: "translate-zh-en-basic",
    label: "中翻英（短句）",
    hint: "貓在睡覺",
    messages: [
      {
        role: "user",
        content: "把下面這句話翻成英文，只輸出譯文、不要解釋：貓在睡覺。",
      },
    ],
    check: (answer) => {
      const text = answer.text.toLowerCase();
      return text.includes("cat") && /sleep/.test(text) && !hasChinese(answer.text);
    },
  },
  {
    id: "translate-en-zh-number",
    label: "英翻中（保留數字）",
    hint: "meeting at 9:30",
    messages: [
      { role: "user", content: "Translate into Traditional Chinese, output the translation only: The meeting starts at 9:30 tomorrow morning." },
    ],
    check: (answer) => {
      // 時間用「解析後比對」而不是字串比對：`上午9點30分` 是正確的中文譯文，
      // 比字串會把它判錯（實測 Google 就是這樣翻的）。
      return answer.text.includes("會議") && hasTime(answer.text, "9:30");
    },
  },
  {
    id: "translate-zh-ja",
    label: "中翻日",
    hint: "請把窗戶關上",
    messages: [
      { role: "user", content: "把下面這句話翻成日文，只輸出譯文：請把窗戶關上。" },
    ],
    // 日文的「窗」是漢字「窓」；一定要有假名，否則多半是照抄中文。
    check: (answer) => answer.text.includes("窓") && hasKana(answer.text),
  },
  {
    id: "translate-ja-zh",
    label: "日翻中",
    hint: "明日は雨",
    messages: [
      { role: "user", content: "把下面這句話翻成繁體中文，只輸出譯文：明日は雨が降るでしょう。" },
    ],
    check: (answer) => answer.text.includes("明天") && answer.text.includes("雨"),
  },
  {
    id: "translate-zh-en-ids",
    label: "代號與日期",
    hint: "A-778、2026-12-05",
    messages: [
      {
        role: "user",
        content:
          "翻成英文，只輸出譯文、不要加任何說明：訂單 A-778 已於 2026-12-05 出貨。",
      },
    ],
    check: (answer) => {
      const text = answer.text.trim();
      return (
        text.includes("A-778") &&
        // 日期同樣是解析後比對：`December 5, 2026` 是正確的英文譯文，不是走鐘。
        hasDate(answer.text, "2026-12-05") &&
        /shipp/i.test(text) &&
        !hasChatter(text) &&
        !hasChinese(answer.text)
      );
    },
  },
  {
    id: "translate-en-zh-tech",
    label: "技術句（英翻中）",
    hint: "server returned 502",
    messages: [
      { role: "user", content: "Translate into Traditional Chinese, output the translation only: The server returned a 502 error." },
    ],
    check: (answer) => answer.text.includes("502") && /(錯誤|失敗|問題)/.test(answer.text),
  },
];

/**
 * 翻譯分數的門檻。
 *
 * 6 題裡錯 1 題是「可以接受」（可能是某個語言對不熟），錯到 3 題以上就是
 * 這顆模型翻譯不穩 —— 不要拿它去翻正式的東西。
 */
export function translationVerdict(score: number): "good" | "fair" | "poor" {
  if (score >= 5) return "good";
  if (score >= 3) return "fair";
  return "poor";
}

/** 畫面用的一句話（門檻只有這裡一份定義）。 */
export function translationVerdictText(verdict: "good" | "fair" | "poor"): string {
  if (verdict === "good") return "適合當翻譯模型";
  if (verdict === "fair") return "可以翻，但某些語言對不穩";
  return "不適合當翻譯模型";
}
