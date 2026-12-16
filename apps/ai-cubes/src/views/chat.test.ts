/**
 * 對話面板的骨架（`views/layout.ts`）。
 *
 * 這裡驗的是「面板上該有的東西有沒有畫出來」：送不送得出去、能不能停、
 * 歷史政策有沒有講清楚。真正的串流行為在瀏覽器裡，`bun test` 抓不到。
 */

import { describe, expect, test } from "bun:test";
import type { SessionUser } from "@aicubes/shared";
import { inlineChatPanel, layout } from "./layout";

const USER: SessionUser = {
  id: "u-dev",
  email: "dev@example.com",
  displayName: "開發者",
  role: "owner",
  status: "active",
};

function page(): string {
  return layout({ title: "測試頁", user: USER, content: "<p>內容</p>" });
}

describe("右側對話面板", () => {
  test("有送出、停止、清除與換行提示", () => {
    const html = page();
    // 使用者 id 由面板帶進元件：localStorage 的鍵要靠它分辨帳號（見下面那條測試）。
    expect(html).toContain("chatWidget({&quot;user&quot;:&quot;u-dev&quot;})");
    expect(html).toContain(">送出<");
    expect(html).toContain(">停止<");
    expect(html).toContain(">清除<");
    // Enter 送出、Shift+Enter 換行，且組字中不送出（中文輸入法）。
    expect(html).toContain("$event.shiftKey");
    expect(html).toContain("$event.isComposing");
  });

  test("歷史政策要說明白：browser 模式才顯示「只留在這台瀏覽器」", () => {
    const html = page();
    expect(html).toContain("history.mode === 'browser'");
    expect(html).toContain("對話只留在這台瀏覽器");
  });

  /**
   * 對話紀錄的鍵：`aicubes.chat.<使用者>.<助手>[.<頁面>]`。
   *
   * 兩件事都由這裡釘住：
   * 1. 帶使用者 id —— 同一台電腦換帳號登入，不該讀到上一個人的對話；
   * 2. `scope=global` 時**不含頁面** —— 聊天助手從 `/app` 換到 `/app/keys` 接得下去，
   *    而頁面助手（`page`）仍然每一頁各自一份。
   */
  test("紀錄的鍵帶使用者 id，全站共用時不含頁面", () => {
    const html = page();
    expect(html).toContain("'aicubes.chat.' + this.userId + '.' + this.assistantSlug");
    expect(html).toContain("if (this.history.scope === 'global') return key;");
    expect(html).toContain("scope: 'page'");
    // 存進 localStorage 的位址要講清楚「全站共用」，不然使用者以為換頁就斷了。
    expect(html).toContain("對話全站共用（只留在這台瀏覽器）");
  });

  test("面板先問後端「這一頁配到誰」，而不是寫死助手名", () => {
    const html = page();
    expect(html).toContain("/app/chat/context");
    expect(html).toContain("assistantName");
    expect(html).not.toContain("你好，我是這個頁面的助手。有操作或設定上的問題都可以問我。</div>");
  });

  test("頁面資料（pageModel）內嵌成 JSON，對話框送出時一起帶上", () => {
    const html = layout({
      title: "平台綁定",
      user: USER,
      pageModel: {
        path: "/bindings",
        title: "平台綁定",
        summary: "看插槽綁定狀態。",
        facts: ["機器人是插槽狀態圖。"],
      },
      content: "",
    });
    expect(html).toContain('type="application/json" id="page-model"');
    expect(html).toContain("/bindings");
    expect(html).toContain("機器人是插槽狀態圖。");
    // 對話框要把同一份資料送出去，不然後端只看得到路徑。
    expect(html).toContain("pageModel: this.pageModel || undefined");
  });

  test("頁面資料裡的 </script> 不會把 JSON 標籤提早收掉（XSS）", () => {
    const html = layout({
      title: "測試",
      user: USER,
      pageModel: {
        path: "/x",
        title: "</script><img src=x onerror=alert(1)>",
        summary: "a & b < c",
        facts: ["</script>"],
      },
      content: "",
    });
    expect(html).not.toContain("</script><img");
    expect(html).toContain("\\u003c/script\\u003e");
  });

  /**
   * 助手回的是 Markdown（v2.11.7）：氣泡用 `x-html` ＋ `chatMarkdown()` 畫成 HTML，
   * 使用者的訊息仍然是 `x-text` —— 自己打了 `**` 就該看到 `**`，不能被當成 markup。
   *
   * 這裡驗的是「管線接起來了」：函式要跟著頁面送出去（不然 `x-html` 呼叫到 undefined，
   * 氣泡會整個空掉），兩個面板都要接到同一個渲染器。
   */
  test("助手訊息渲染成 HTML、使用者訊息照原樣", () => {
    const html = page();
    expect(html).toContain('x-html="chatMarkdown(message.content)"');
    expect(html).toContain("message.role === 'assistant'");
    expect(html).toContain("message.role !== 'assistant'");
    expect(html).toContain("function chatMarkdown(raw)");
    expect(html).toContain("chatMarkdown: chatMarkdown,");
    // 容器 class 由 SHELL_CSS 定義（x-html 產生的 class UnoCSS 掃不到）。
    expect(html).toContain("chat-md break-words");

    // 「試聊」面板共用同一個元件，也要一起接到渲染器。
    const trial = inlineChatPanel({ assistant: "a", endpoint: "/app/chat", greeting: "嗨" });
    expect(trial).toContain('x-html="chatMarkdown(message.content)"');
    expect(trial).toContain("chat-md break-words");
  });

  test("沒有 pageModel 的頁面不畫那段 JSON（不要留空標籤）", () => {
    const html = page();
    expect(html).not.toContain('id="page-model"');
  });

  test("id 為 system 的帳號不畫對話面板（保留舊虛擬管理員的防禦）", () => {
    const html = layout({
      title: "測試",
      user: { ...USER, id: "system" },
      content: "",
    });
    expect(html).not.toContain('x-data="chatWidget(');
  });
});

describe("內嵌對話面板（助手試聊）", () => {
  test("打指定的端點、不查頁面脈絡、帶欽點的助手", () => {
    const html = inlineChatPanel({
      assistant: "order-helper",
      endpoint: "/assistants/ast_1/chat",
      greeting: "這是試聊。",
    });
    expect(html).toContain("/assistants/ast_1/chat");
    expect(html).toContain("&quot;assistant&quot;:&quot;order-helper&quot;");
    expect(html).toContain("&quot;context&quot;:false");
    expect(html).toContain("試聊");
    expect(html).toContain("這是試聊。");
    // 跟右側抽屜共用同一個元件，不另外寫一份串流邏輯。
    expect(html).toContain("chatWidget(");
  });
});
