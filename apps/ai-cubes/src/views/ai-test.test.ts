/**
 * AI 模型測試對話框的畫面契約。
 *
 * 這裡不跑 JS（Bun 沒有瀏覽器），只釘住「沒有它就等於沒做」的字串：
 * 三步都在、門檻與端點都給了、轉圈與「目前在哪一步」的元素存在、slot 有跳脫。
 */

import { describe, expect, test } from "bun:test";
import {
  AGENT_BASE_GOOD_SCORE,
  AGENT_BASE_POOR_SCORE,
  AGENT_FULL_GOOD_SCORE,
  AGENT_FULL_POOR_SCORE,
  AI_AGENT_BASE_QUESTIONS,
  AI_AGENT_QUESTIONS,
} from "../services/ai-agent-quality";
import {
  AI_TEST_SLOW_FIRST_TOKEN_MS,
  AI_TEST_SLOW_THINKING_FIRST_TOKEN_MS,
  AI_TEST_SLOW_TOKENS_PER_SECOND,
  AI_TEST_WARN_FIRST_TOKEN_MS,
  AI_TEST_WARN_TOKENS_PER_SECOND,
} from "../services/ai-test";
import { AI_TEST_BOOT, AI_TEST_BUTTON_ID, AI_TEST_DIALOG_ID, aiTestDialog } from "./ai-test";

describe("AI 模型測試對話框", () => {
  test("三步（暖機＋首字＋生成速度）都在，且只有暖機標「不列入速度」", () => {
    const html = aiTestDialog("ai");
    for (const step of ["warmup", "first-token", "throughput"]) {
      expect(html).toContain(`data-step="${step}"`);
    }
    expect(html).toContain('data-measure="none"');
    expect(html).toContain('data-measure="ttft"');
    expect(html).toContain('data-measure="tps"');
    expect(html).toContain("不列入速度");
    // 名稱直接寫給人看，不留在程式碼裡。
    expect(html).toContain("首字延遲");
    expect(html).toContain("生成速度");
  });

  test("端點、agent 門檻、存檔端點與會被 JS 抓的元素都在", () => {
    const html = aiTestDialog("ai");
    expect(html).toContain(`id="${AI_TEST_DIALOG_ID}"`);
    expect(html).toContain('data-endpoint="/bindings/ai/ai-test"');
    // 判定用的門檻由 server 帶進來，前端不自己寫死一份。
    expect(html).toContain(`data-slow-ttft-ms="${AI_TEST_SLOW_FIRST_TOKEN_MS}"`);
    expect(html).toContain(`data-warn-ttft-ms="${AI_TEST_WARN_FIRST_TOKEN_MS}"`);
    // agent 分數的門檻（基礎題／完整題庫各一套）也由 server 帶。
    expect(html).toContain(`data-base-good-score="${AGENT_BASE_GOOD_SCORE}"`);
    expect(html).toContain(`data-base-poor-score="${AGENT_BASE_POOR_SCORE}"`);
    expect(html).toContain(`data-full-good-score="${AGENT_FULL_GOOD_SCORE}"`);
    expect(html).toContain(`data-full-poor-score="${AGENT_FULL_POOR_SCORE}"`);
    // 跑完要寫進「模型測試」紀錄：路徑由 server 帶，前端不自己拼。
    expect(html).toContain('data-save-endpoint="/bindings/ai/agent-test/save"');
    // 思考型模型的紅色上限也由 server 帶（思考久＝正常，不能拿 5 秒判它太慢）。
    expect(html).toContain(`data-slow-thinking-ms="${AI_TEST_SLOW_THINKING_FIRST_TOKEN_MS}"`);
    // 沒有這三個就看不到「還在跑」：轉圈、目前步驟、已花時間。
    expect(html).toContain("slot-test-spin");
    expect(html).toContain("data-test-current");
    expect(html).toContain("data-test-elapsed");
    expect(html).toContain("data-test-rerun");
    expect(html).toContain("data-test-close");
  });

  test("slot 有跳脫：插槽 key 不能從這裡注進 HTML", () => {
    const html = aiTestDialog('x"><script>alert(1)</script>');
    expect(html).not.toContain('<script>alert(1)');
    expect(html).toContain("&lt;script&gt;");
  });

  test("啟動腳本找得到按鈕、送 FormData，並在關窗時取消", () => {
    expect(AI_TEST_BOOT).toContain(`document.getElementById('${AI_TEST_BUTTON_ID}')`);
    expect(AI_TEST_BOOT).toContain(`document.getElementById('${AI_TEST_DIALOG_ID}')`);
    expect(AI_TEST_BOOT).toContain("new FormData(formEl)");
    expect(AI_TEST_BOOT).toContain("fd.set('step', step)");
    expect(AI_TEST_BOOT).toContain("dialog.showModal()");
    // 關掉視窗要中止還在跑的請求，不然慢模型會繼續跑完。
    expect(AI_TEST_BOOT).toContain("abort.abort()");
    // 兩個數字都要參與判定：只看首字或只看速度都會漏掉「首字快、生成龜速」。
    expect(AI_TEST_BOOT).toContain("firstTokenMs");
    expect(AI_TEST_BOOT).toContain("tokensPerSecond");
    // 太慢要直接說「不建議用」，不是只丟數字給人自己判斷；標題是分數。
    expect(AI_TEST_BOOT).toContain("太慢，不建議用");
    expect(AI_TEST_BOOT).toContain("pointsText");
    // 但「首字慢、其實在思考」不能判成太慢：要有專門的說法，而且數字也只算思考。
    expect(AI_TEST_BOOT).toContain("思考型模型");
    expect(AI_TEST_BOOT).toContain("thinkingTokens");
    expect(AI_TEST_BOOT).toContain("slowThinkingMs");
  });

  test("agent 題分兩段：基礎 4 題、深入 4 題，中間要停下來問", () => {
    const html = aiTestDialog("ai");
    // 兩列都要在：深入那一段是「可以不做」的，但列不能消失（不然使用者不知道還有什麼沒測）。
    expect(html).toContain('data-step="agent"');
    expect(html).toContain('data-step="agent-deep"');
    // 詢問區塊與兩顆按鈕
    expect(html).toContain("data-test-deep");
    expect(html).toContain('data-deep="yes"');
    expect(html).toContain('data-deep="no"');
    // 門檻不可以是裸的識別字：那會在瀏覽器變成 ReferenceError（畫面上的判定整段失效）。
    expect(AI_TEST_BOOT).not.toContain("AGENT_FULL_POOR_SCORE");
    expect(AI_TEST_BOOT).not.toContain("AGENT_FULL_GOOD_SCORE");
  });

  test("兩段 agent：會合併成分數、跳過時說清楚只算基礎", () => {
    expect(AI_TEST_BOOT).toContain("combinedQuality");
    expect(AI_TEST_BOOT).toContain("askDeep");
    expect(AI_TEST_BOOT).toContain(`沒有跑（分數只算基礎 ${AI_AGENT_BASE_QUESTIONS.length} 題）`);
    // 按「夠了」之後詢問區塊已收起來，成績單不能再叫人去按「繼續深入測試」。
    expect(AI_TEST_BOOT).toContain(
      `這次只測了基礎 ${AI_AGENT_BASE_QUESTIONS.length} 題（深入 ${
        AI_AGENT_QUESTIONS.length - AI_AGENT_BASE_QUESTIONS.length
      } 題沒跑）`,
    );
    expect(AI_TEST_BOOT).not.toContain("按「繼續深入測試」會再測程式");
    // 按「繼續」要立刻有回饋，不然半秒的靜止會被當成按鈕壞了。
    expect(AI_TEST_BOOT).toContain(`正在跑深入 ${AI_AGENT_QUESTIONS.length - AI_AGENT_BASE_QUESTIONS.length} 題`);
    // 看圖要併進存檔用的能力 profile（不然下次打開就查不到）。
    expect(AI_TEST_BOOT).toContain("mergeVision");
    expect(AI_TEST_BOOT).toContain("看得懂圖片");
    expect(AI_TEST_BOOT).toContain("不支援圖片");
  });

  test("看圖只畫一條：項目列跳過 vision，改由 👁 那行說「端點不收圖」", () => {
    // 兩邊都畫就會出現兩條：一條是「✗ 看圖：…500…image input is not supported」，
    // 一條是「👁 看圖：不支援圖片（端點不收圖）」。實際看過（gpt-oss-120b）。
    expect(AI_TEST_BOOT).toContain("hasVisionLine && item.id === 'vision'");
    expect(AI_TEST_BOOT).toContain("visionUnmeasured");
    expect(AI_TEST_BOOT).toContain("看圖這一項沒有量到");
    // 「答錯：看圖」不可以再出現：端點缺 mmproj 不是模型答錯。
    // （分組改成答錯／逾時／沒跑之後，同一個守門條件還在，只是從 filter 變成 early return。）
    expect(AI_TEST_BOOT).toContain("visionUnmeasured && item.id === 'vision'");
  });

  test("沒拿到分的三種情況分開講：答錯／逾時／沒跑", () => {
    // 實際踩到的：Sage-A1.5-Loom 在一句「只輸出小寫英文」上想了 2,300+ 個 token，
    // 25 秒到了還沒吐出答案，畫面卻寫「答錯：指令遵循」——那是「還在想」不是「不會」。
    expect(AI_TEST_BOOT).toContain("item.failure === 'timeout'");
    expect(AI_TEST_BOOT).toContain("item.failure === 'skipped'");
    expect(AI_TEST_BOOT).toContain('__t("逾時：")');
    expect(AI_TEST_BOOT).toContain("「逾時」不算答錯");
    expect(AI_TEST_BOOT).toContain("「沒跑」是整個步驟的總時間用完");
    // 逾時／沒跑仍算在分母：不講清楚，分數會被讀成「模型不會」。
    expect(AI_TEST_BOOT).toContain("仍算在分母");
  });

  test("兩顆詢問按鈕真的有綁點擊：只畫出按鈕會卡在「基礎題測完了」", () => {
    // answerDeep 至少要在三處出現：函式定義、關窗時取消、按鈕點擊。
    // 少一處就會出兩種事故：按了沒反應（沒有監聽），或關窗後 promise 永遠 pending。
    const calls = AI_TEST_BOOT.split("answerDeep(").length - 1;
    expect(calls).toBeGreaterThanOrEqual(3);
    expect(AI_TEST_BOOT).toContain("closest('[data-deep]')");
    expect(AI_TEST_BOOT).toContain("getAttribute('data-deep') === 'yes'");
  });

  test("對話框裡沒有第二顆「儲存設定」：測完只解鎖頁面那顆", () => {
    const html = aiTestDialog("ai");
    // 兩顆都叫「儲存設定」會讓人以為要按兩次；對話框那顆其實只是替頁面那顆送出。
    expect(html).not.toContain("data-test-save");
    expect(html).not.toContain(">儲存設定<");
    // 改成一句話指路，而且要說「關掉視窗」——modal 還開著時按不到頁面那顆。
    expect(html).toContain("data-test-unlocked");
    expect(html).toContain("關掉這個視窗再按它就會寫入");
    // 連繞過去的舊路（替頁面那顆 requestSubmit）也不該留著。
    expect(AI_TEST_BOOT).not.toContain("requestSubmit");
    expect(AI_TEST_BOOT).not.toContain("data-test-save");
  });

  test("改了設定要說「為什麼」不能存：兩種原因講不同的話", () => {
    // 儲存鈕變灰有兩種原因，說錯話等於沒說：第一次要「先按測試」，改過設定要「重新測試」。
    expect(AI_TEST_BOOT).toContain("請先按「測試 Agent 能力」完成推理能力偵測");
    expect(AI_TEST_BOOT).toContain("設定改了，要重新按「測試 Agent 能力」才能儲存");
    expect(AI_TEST_BOOT).toContain("dirtySinceTest");
  });

  test("量到速度就不能說「沒有量到」：額度被思考吃光也一樣", () => {
    // 實際踩到的 bug：同一列印「生成速度 18 秒」（看起來量到了），結論卻說
    // 「生成速度沒有量到」。現在那一列要講「幾個 token/秒」，結論也要同一套。
    expect(AI_TEST_BOOT).toContain("1024 個 token 額度吃光");
    // 額度是測試自己給的（THROUGHPUT_REQUEST），不能叫使用者去調表單的長度上限。
    expect(AI_TEST_BOOT).not.toContain("把回覆長度上限調高");
    expect(AI_TEST_BOOT).toContain("秒都在思考");
    // 判「全在思考」看的是有沒有首字，不是有沒有 tps（tps 現在有了）。
    expect(AI_TEST_BOOT).toContain("typeof out.firstTokenMs !== 'number'");
  });

  test("不會偷偷改掉使用者選的推理強度：建議值只顯示", () => {
    // 實際踩到的 bug：能力偵測是第一步，測完把「建議的 medium」寫回表單，
    // 於是使用者先選的 none 被蓋掉，後面首字／速度／品質全都用 medium 測 ——
    // 他明明關了思考，測出來卻是有思考的數字。
    expect(AI_TEST_BOOT).not.toContain("defaultEl.value =");
    expect(AI_TEST_BOOT).toContain("不會自動改掉你的選擇");
    expect(AI_TEST_BOOT).toContain("建議的預設推理強度");
    // 非推理模型不能說「照你選的測」：選哪一級都一樣，那是假因果。
    expect(AI_TEST_BOOT).toContain("推理強度選哪一級都不影響速度");
    // 建議值只在對話框裡顯示，不寫回 select；但能力 profile 仍要寫回（存檔要用）。
    expect(AI_TEST_BOOT).toContain("profileEl.value = JSON.stringify(out.profile)");
    expect(AI_TEST_BOOT).toContain("levelUsed");
  });

  test("結論要說出「用哪一級測」以及「選了 none 卻還在思考」的原因", () => {
    expect(AI_TEST_BOOT).toContain("這次測試用的推理強度");
    expect(AI_TEST_BOOT).toContain("你選的是 none（不思考）");
    // 已經 none 了就別再叫使用者「關掉思考再測一次」。
    expect(AI_TEST_BOOT).toContain("reopenAdvice");
  });

  test("關掉思考答錯時要說「這是關思考的代價」，不能只丟一個分數", () => {
    // 實測 Qwen3.6-35B-A3B：同一題 17×23+29×7，none 兩次都答 570（0.12 秒、4 token，
    // 真的沒思考），medium 兩次都答 594（13–19 秒、483 token）。只寫「10/11（答錯：
    // 多步算術）」會讓人以為模型壞了或平台算錯，其實是關掉思考鏈的必然結果。
    expect(AI_TEST_BOOT).toContain("推理型模型的算術與多步推理靠思考鏈");
    expect(AI_TEST_BOOT).toContain("是它不會、還是只是不思考");
    // 觸發條件看「這顆模型會思考」，不能看 thinking —— 關掉就是為了不思考，
    // 用 thinking 判斷永遠不會觸發（Qwen3.6 none 下 thinking=false）。
    expect(AI_TEST_BOOT).toContain("isThinkingModel");
    expect(AI_TEST_BOOT).not.toContain("levelUsed === 'none' && thinking &&");
  });

  test("啟動腳本語法可解析（否則要到瀏覽器才整段失效）", () => {
    const code = AI_TEST_BOOT.replace(/^<script>/, "").replace(/<\/script>$/, "");
    expect(() => new Function(code)).not.toThrow();
  });
});
