/**
 * Assistant 表單 → `AssistantInput` 的解析（`parseAssistantForm`）。
 *
 * 這裡唯一容易「無聲壞掉」的地方是**欄位名**：編輯頁送的是 `historyScope`，
 * 路由要是拼錯或漏讀，存檔不會報錯、也不會寫稽核，只會安靜地維持
 * 「每一頁各自一份」——管理員以為改了，實際沒改。所以用真的 `FormData` 釘住。
 */

import { describe, expect, test } from "bun:test";
import { parseAssistantForm } from "./admin";

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.append(key, value);
  return data;
}

/** 表單最小可用內容：解析不驗證，真正的驗證在 `createAssistant`。 */
const BASE = {
  slug: "chat-helper",
  name: "聊天助手",
  systemPrompt: "你是聊天助手。",
  historyMode: "browser",
  historyMaxMessages: "12",
};

describe("parseAssistantForm：對話歷史", () => {
  test("historyScope=global 存成 global（全站共用一份）", () => {
    const parsed = parseAssistantForm(form({ ...BASE, historyScope: "global" }));
    expect(parsed.history).toEqual({ mode: "browser", maxMessages: 12, scope: "global" });
  });

  test("沒帶 historyScope（舊表單／市集 payload）＝ page，不會默默變成全站共用", () => {
    expect(parseAssistantForm(form(BASE)).history.scope).toBe("page");
  });

  test("亂填的值一律當 page", () => {
    const parsed = parseAssistantForm(form({ ...BASE, historyScope: "everything" }));
    expect(parsed.history.scope).toBe("page");
    // 模式仍然照填的值走，不要因為範圍亂填就把整份歷史政策丟掉。
    expect(parsed.history.mode).toBe("browser");
    expect(parsed.history.maxMessages).toBe(12);
  });
});

describe("parseAssistantForm：平台工具白名單", () => {
  function formMulti(fields: Record<string, string>, multi: Record<string, string[]>): FormData {
    const data = form(fields);
    for (const [key, values] of Object.entries(multi)) {
      for (const value of values) data.append(key, value);
    }
    return data;
  }

  test("勾了幾個就存幾個（複選框要用 getAll，不能用 get）", () => {
    const parsed = parseAssistantForm(
      formMulti(BASE, { toolNames: ["platform_status", "platform_status"] }),
    );
    expect(parsed.toolNames).toEqual(["platform_status", "platform_status"]);
  });

  test("一個都沒勾＝空陣列（不能用任何工具），不是 undefined", () => {
    expect(parseAssistantForm(form(BASE)).toolNames).toEqual([]);
  });
});

describe("parseAssistantForm：推理強度", () => {
  test("四級都認得；v1.96 之前的 off／auto 不再是別名，一律落回 medium", () => {
    expect(parseAssistantForm(form({ ...BASE, reasoning: "none" })).reasoning).toBe("none");
    expect(parseAssistantForm(form({ ...BASE, reasoning: "low" })).reasoning).toBe("low");
    expect(parseAssistantForm(form({ ...BASE, reasoning: "high" })).reasoning).toBe("high");
    expect(parseAssistantForm(form({ ...BASE, reasoning: "off" })).reasoning).toBe("medium");
    expect(parseAssistantForm(form({ ...BASE, reasoning: "auto" })).reasoning).toBe("medium");
  });

  test("沒帶或亂填＝ medium：表單與市集 payload 不會突然把思考關掉", () => {
    expect(parseAssistantForm(form(BASE)).reasoning).toBe("medium");
    expect(parseAssistantForm(form({ ...BASE, reasoning: "很慢" })).reasoning).toBe("medium");
  });
});
