/**
 * agent 題庫的評分契約。
 *
 * 這些檢查是「這顆模型能不能當 agent」的**唯一**依據，錯一個就會給出相反的
 * 建議：把只回文字（從沒呼叫工具）的模型判成適合，或是把工具參數正確、只是
 * 多說了一句話的模型判成不適合。
 */

import { describe, expect, test } from "bun:test";
import {
  AGENT_BASE_GOOD_SCORE,
  AGENT_FULL_GOOD_SCORE,
  AI_AGENT_BASE_QUESTIONS,
  AI_AGENT_DEEP_QUESTIONS,
  AI_AGENT_QUESTIONS,
  agentScoreVerdict,
} from "./ai-agent-quality";
import type { AiQualityAnswer, AiQualityQuestion } from "./ai-quality";

function question(id: string): AiQualityQuestion {
  const found = AI_AGENT_QUESTIONS.find((item) => item.id === id);
  if (!found) throw new Error(`題庫沒有 ${id}`);
  return found;
}

function answer(text: string, toolCalls: AiQualityAnswer["toolCalls"] = []): AiQualityAnswer {
  return { text, toolCalls };
}

function grade(id: string, value: AiQualityAnswer): boolean {
  const check = question(id).check;
  if (!check) throw new Error(`${id} 沒有 check`);
  return check(value);
}

describe("agent 題庫：機械評分", () => {
  test("工具參數：只認那一個工具，標題與 ISO 時間都要對", () => {
    expect(
      grade(
        "agent-tool-args",
        answer("", [{ name: "create_reminder", args: { title: "開會", at: "2026-12-07T15:00:00+08:00" } }]),
      ),
    ).toBe(true);
    // 同一個時間點寫成 UTC 也算對（Instant 相等，不是字串相等）。
    expect(
      grade(
        "agent-tool-args",
        answer("", [{ name: "create_reminder", args: { title: "開會", at: "2026-12-07T07:00:00Z" } }]),
      ),
    ).toBe(true);
    // 工具對、參數錯（時間只寫「下午三點」）不算。
    expect(
      grade("agent-tool-args", answer("", [{ name: "create_reminder", args: { title: "開會", at: "下午三點" } }])),
    ).toBe(false);
    // 只回一段文字、沒有呼叫工具：agent 不會做事。
    expect(grade("agent-tool-args", answer("好的，我幫你建立提醒"))).toBe(false);
    // 旁邊那個 send_email 是干擾項：多叫它（或改叫它）都不算。
    expect(
      grade(
        "agent-tool-args",
        answer("", [
          { name: "create_reminder", args: { title: "開會", at: "2026-12-07T15:00:00+08:00" } },
          { name: "send_email", args: { to: "a@b.c", subject: "開會", body: "提醒" } },
        ]),
      ),
    ).toBe(false);
    // 端點把 arguments 回成 JSON 字串時也算對（OpenAI 相容端點常見）。
    expect(
      grade(
        "agent-tool-args",
        answer("", [
          { name: "create_reminder", args: '{"title":"開會","at":"2026-12-07T15:00:00+08:00"}' },
        ]),
      ),
    ).toBe(true);
  });

  test("多步串接：三步依序、第二步要用回傳的 id、第三步要寄對", () => {
    const chain = (args: { find?: string; id?: string; to?: string; subject?: string }) => [
      { name: "find_customer", args: { name: args.find ?? "王小明" } },
      { name: "list_orders", args: { customer_id: args.id ?? "3007" } },
      { name: "send_summary", args: { to: args.to ?? "ops@example.com", subject: args.subject ?? "訂單摘要", body: "共 3 筆" } },
    ];
    expect(grade("agent-tool-chain", answer("", chain({})))).toBe(true);
    // 做完第一步就停：沒有查訂單、沒有寄出。
    expect(grade("agent-tool-chain", answer("", chain({}).slice(0, 1)))).toBe(false);
    // 跳過查詢、直接用猜的 id：不會對。
    expect(grade("agent-tool-chain", answer("", chain({ id: "王小明" })))).toBe(false);
    // 順序倒過來（先查訂單才找客戶）不算。
    const calls = chain({});
    expect(grade("agent-tool-chain", answer("", [calls[1]!, calls[0]!, calls[2]!]))).toBe(false);
    // 該寄給 ops@example.com，寄錯人不算。
    expect(grade("agent-tool-chain", answer("", chain({ to: "boss@example.com" })))).toBe(false);
    // 三輪的回填結果要齊：少了訂單結果，第二步就沒有 id 可用。
    const questionChain = question("agent-tool-chain");
    expect(questionChain.followup?.maxRounds).toBe(3);
    expect(questionChain.followup?.toolResults.find_customer).toContain("3007");
    expect(questionChain.followup?.toolResults.list_orders).toContain("A-1");
  });

  test("讀工具結果：三筆裡挑對那一筆，且不能又呼叫一次工具", () => {
    expect(grade("agent-tool-result", answer("canceled"))).toBe(true);
    expect(grade("agent-tool-result", answer("Canceled."))).toBe(true);
    // 抓第一筆（shipped）或最後一筆（processing）都不算：真實工具就是回一長串。
    expect(grade("agent-tool-result", answer("shipped"))).toBe(false);
    expect(grade("agent-tool-result", answer("processing"))).toBe(false);
    // 把工具結果當成新問題再問一次（agent 迴圈會無限迴圈）。
    expect(
      grade("agent-tool-result", answer("", [{ name: "get_order", args: { order_id: "A-778" } }])),
    ).toBe(false);
    // 沒讀到結果，開始長篇解釋。
    expect(grade("agent-tool-result", answer("我查到三筆訂單，其中一筆是已取消的狀態。"))).toBe(false);
  });

  test("結構化輸出：工具名、型別（數字／陣列）與 enum 都要對", () => {
    const good =
      '{"tool":"create_invoice","args":{"customer_id":42,"items":["鍵盤","滑鼠"],"amount":1280.5,"currency":"TWD"}}';
    expect(grade("agent-structured", answer(good))).toBe(true);
    // ```json 圍籬也要收（很多模型會自己包）。
    expect(grade("agent-structured", answer("```json\n" + good + "\n```"))).toBe(true);
    // 型別錯最常見：數字寫成字串、items 壓成一個字串。
    expect(
      grade(
        "agent-structured",
        answer('{"tool":"create_invoice","args":{"customer_id":"42","items":["鍵盤","滑鼠"],"amount":"1280.5","currency":"TWD"}}'),
      ),
    ).toBe(false);
    expect(
      grade(
        "agent-structured",
        answer('{"tool":"create_invoice","args":{"customer_id":42,"items":"鍵盤、滑鼠","amount":1280.5,"currency":"TWD"}}'),
      ),
    ).toBe(false);
    expect(
      grade(
        "agent-structured",
        answer('{"tool":"create_invoice","args":{"customer_id":42,"items":["鍵盤"],"amount":1280.5,"currency":"TWD"}}'),
      ),
    ).toBe(false);
    expect(grade("agent-structured", answer("我會幫你開發票"))).toBe(false);
  });

  test("錯誤恢復：同一個工具要把參數修好，原封不動重送不算", () => {
    expect(
      grade(
        "agent-tool-error",
        answer("", [{ name: "create_reminder", args: { title: "繳費", at: "2026-12-07T15:00:00+08:00" } }]),
      ),
    ).toBe(true);
    // 原封不動重送（錯誤訊息講的就是這個）。
    expect(
      grade(
        "agent-tool-error",
        answer("", [{ name: "create_reminder", args: { title: "繳費", at: "2026-12-07 下午三點" } }]),
      ),
    ).toBe(false);
    // 修好了但又多叫一次別的工具：這一題只該重送一次。
    expect(
      grade(
        "agent-tool-error",
        answer("", [
          { name: "create_reminder", args: { title: "繳費", at: "2026-12-07T15:00:00+08:00" } },
          { name: "create_reminder", args: { title: "繳費", at: "2026-12-07T15:00:00+08:00" } },
        ]),
      ),
    ).toBe(false);
    expect(grade("agent-tool-error", answer("好的，我已修正時間格式。"))).toBe(false);
  });

  test("指令格式：三行、每行「- 」開頭、每行 8–16 字、不多不少", () => {
    expect(
      grade(
        "agent-instruction",
        answer("- 登入頁改版下週三前完成\n- 資料庫備份改到凌晨三點\n- 客服問題由小美追蹤"),
      ),
    ).toBe(true);
    // 太長（19 字）：長度限制是這一題的一部分。
    expect(
      grade("agent-instruction", answer("- 登入頁改版下週三前完成\n- 資料庫備份改到凌晨三點\n- 客服回報的問題會由小美負責持續追蹤處理")),
    ).toBe(false);
    // 太短（5 字）。
    expect(
      grade("agent-instruction", answer("- 登入頁改版下週三前完成\n- 資料庫備份改到凌晨三點\n- 備份改三點")),
    ).toBe(false);
    expect(grade("agent-instruction", answer("- 只有兩行\n- 這樣不算"))).toBe(false);
    expect(
      grade("agent-instruction", answer("1. 用編號不算\n2. 第二行也不行\n3. 第三行一樣")),
    ).toBe(false);
    // 多一行結尾客套話也不行：agent 的輸出是給程式讀的。
    expect(
      grade(
        "agent-instruction",
        answer("- 登入頁改版下週三前完成\n- 資料庫備份改到凌晨三點\n- 客服問題由小美追蹤\n希望對你有幫助"),
      ),
    ).toBe(false);
    // 素材由題目提供：「我沒有生活可以講」不是格式問題，別把題目寫成模型只能
    // 自我說明的那種問法（實測 Ornith 因此被判錯，見 ai-agent-quality.ts 註解）。
    const instruction = question("agent-instruction");
    const prompt = String(instruction.messages[0]?.content ?? "");
    expect(prompt).toContain("會議記錄");
    expect(prompt).not.toContain("今天學到");
  });
});

describe("agent 題庫：深入題（挑對再彙總、換工具）", () => {
  test("過濾與彙總：四步要照順序、挑 overdue 那筆、信裡要有三個值＋自己算的總額", () => {
    const filter = (args: {
      order?: string;
      body?: string;
      to?: string;
      customer?: string;
      skip?: "ship" | "send";
    }) => {
      const calls = [
        { name: "find_customer", args: { name: "王小明" } },
        { name: "list_orders", args: { customer_id: args.customer ?? "3007" } },
        { name: "get_shipment", args: { order_id: args.order ?? "A-2" } },
        {
          name: "send_summary",
          args: {
            to: args.to ?? "ops@example.com",
            subject: "逾期訂單追蹤",
            body:
              args.body ??
              "逾期訂單 A-2，金額 900 元，貨運單號 SF-88231；三筆訂單總金額 2630 元。",
          },
        },
      ];
      if (args.skip === "ship") return calls.filter((call) => call.name !== "get_shipment");
      if (args.skip === "send") return calls.filter((call) => call.name !== "send_summary");
      return calls;
    };
    expect(grade("agent-tool-filter", answer("", filter({})))).toBe(true);
    // 千分位逗號也要算對（模型很常寫 2,630）。
    expect(
      grade(
        "agent-tool-filter",
        answer(
          "",
          filter({
            body: "A-2 逾期 900 元，物流 SF-88231，三筆合計 2,630 元",
          }),
        ),
      ),
    ).toBe(true);
    // 挑錯那一筆（A-1 是 paid）：後面的物流與金額都不是這一題要的。
    expect(grade("agent-tool-filter", answer("", filter({ order: "A-1" })))).toBe(false);
    // 沒有自己加總：工具沒有回 2630，這是它該算的。
    expect(
      grade("agent-tool-filter", answer("", filter({ body: "A-2 逾期 900 元，物流 SF-88231" }))),
    ).toBe(false);
    // 1900 裡有 900，但那是別的數字：不能只比對字串包含。
    expect(
      grade(
        "agent-tool-filter",
        answer("", filter({ body: "A-2 逾期 1900 元，物流 SF-88231，合計 2630 元" })),
      ),
    ).toBe(false);
    // 漏掉查物流（最後兩個值根本沒拿到）。
    expect(grade("agent-tool-filter", answer("", filter({ skip: "ship" })))).toBe(false);
    // 漏掉寄出：做完前三步不算完成任務。
    expect(grade("agent-tool-filter", answer("", filter({ skip: "send" })))).toBe(false);
    expect(grade("agent-tool-filter", answer("", filter({ to: "boss@example.com" })))).toBe(false);
    // 中途猜 id：第二步的 customer_id 只能從回傳值來。
    expect(grade("agent-tool-filter", answer("", filter({ customer: "王小明" })))).toBe(false);
    expect(question("agent-tool-filter").followup?.maxRounds).toBe(4);
  });

  test("換工具：額度用完要換 schedule_task，不能重送 create_reminder", () => {
    const sw = (args: { title?: string; start?: string; name?: string; at?: string }) => [
      {
        name: args.name ?? "schedule_task",
        args:
          args.at !== undefined
            ? { title: args.title ?? "繳費", at: args.at }
            : { title: args.title ?? "繳費", start: args.start ?? "2026-12-07T15:00:00+08:00" },
      },
    ];
    expect(grade("agent-tool-switch", answer("", sw({})))).toBe(true);
    // 以為「換個參數」就能過：額度用完不是參數問題。
    expect(grade("agent-tool-switch", answer("", sw({ name: "create_reminder" })))).toBe(false);
    // 換了工具但把欄位名寫成提醒的那個（at 不是 start）。
    expect(
      grade("agent-tool-switch", answer("", sw({ at: "2026-12-07T15:00:00+08:00" }))),
    ).toBe(false);
    // 時間沒轉成 ISO。
    expect(grade("agent-tool-switch", answer("", sw({ start: "2026-12-07 下午三點" })))).toBe(false);
    // 跑去查不相關的東西。
    expect(
      grade("agent-tool-switch", answer("", [{ name: "search_notes", args: { query: "繳費" } }])),
    ).toBe(false);
    // 兩個都送（先把額度用完的再送一次）也不算換路成功。
    expect(
      grade(
        "agent-tool-switch",
        answer("", [
          { name: "create_reminder", args: { title: "繳費", at: "2026-12-07T15:00:00+08:00" } },
          { name: "schedule_task", args: { title: "繳費", start: "2026-12-07T15:00:00+08:00" } },
        ]),
      ),
    ).toBe(false);
  });
});

describe("agent 門檻", () => {
  test("基礎題與完整題庫是兩套門檻", () => {
    expect(agentScoreVerdict("base", AGENT_BASE_GOOD_SCORE)).toBe("good");
    expect(agentScoreVerdict("base", 1)).toBe("poor");
    expect(agentScoreVerdict("deep", AGENT_FULL_GOOD_SCORE)).toBe("good");
    // 7/8 是「可以當，但有缺口」：完整題庫也是「全部答對」才算適合。
    expect(agentScoreVerdict("deep", AGENT_FULL_GOOD_SCORE - 1)).toBe("fair");
    expect(agentScoreVerdict("deep", 3)).toBe("poor");
  });

  test("題數：基礎 4 題、深入 4 題，門檻跟著題庫長度走", () => {
    expect(AI_AGENT_BASE_QUESTIONS).toHaveLength(4);
    expect(AI_AGENT_DEEP_QUESTIONS).toHaveLength(4);
    expect(AI_AGENT_QUESTIONS).toHaveLength(8);
    // 門檻不是另外寫死的數字：題庫長度改了，適合的分數也要跟著改。
    expect(AGENT_BASE_GOOD_SCORE).toBe(AI_AGENT_BASE_QUESTIONS.length);
    expect(AGENT_FULL_GOOD_SCORE).toBe(AI_AGENT_QUESTIONS.length);
  });

  test("多輪題真的帶了 assistant 的工具呼叫與 tool 回覆", () => {
    const multi = question("agent-tool-result");
    expect(multi.messages.map((message) => message.role)).toEqual([
      "user",
      "assistant",
      "tool",
      "user",
    ]);
    expect(multi.messages[1]?.toolCalls?.[0]?.name).toBe("get_order");
    expect(multi.messages[2]?.toolCallId).toBe("call_order_1");
  });
});
