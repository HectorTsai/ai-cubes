/**
 * 助手回覆的 Markdown → HTML（`views/chat-markdown.ts`）。
 *
 * 這裡**真的把那段瀏覽器腳本跑起來**（`new Function`，跟 `model-test.test.ts` 的
 * `runBoot()` 同一個做法）：比對字串只能證明「這段 code 還在」，比對輸出才能證明
 * 「模型吐 `**粗體**` 時畫面上不會看到星號」。
 *
 * 兩個不能退讓的點：
 * 1. **XSS**：`x-html` 接的是模型的輸出。整段先跳脫再組標籤，回覆裡的 HTML 只能是文字；
 *    連結不給 `javascript:`。任何一條測試紅了，就代表面板多了一個注入點。
 * 2. **串流**：每一段 delta 都重跑一次，所以未收尾的 `**` 與沒關的圍籬都要能安全度過
 *    （不能拋錯、不能把整段吃掉）。
 */

import { describe, expect, test } from "bun:test";
import { CHAT_MARKDOWN_BOOT } from "./chat-markdown";

/** 把內嵌到 `<script>` 的那一段真的編譯起來，拿到 `chatMarkdown()`。 */
function renderer(): (raw: string | null) => string {
  return new Function(`${CHAT_MARKDOWN_BOOT}\nreturn chatMarkdown;`)() as (raw: string | null) => string;
}

describe("Markdown → HTML", () => {
  const chatMarkdown = renderer();

  test("粗體、斜體、刪除線、行內程式碼都變成標籤，星號與反引號不留", () => {
    const html = chatMarkdown("**重點**、*強調*、~~刪掉~~、`binding_mode`");
    expect(html).toContain("<strong>重點</strong>");
    expect(html).toContain("<em>強調</em>");
    expect(html).toContain("<del>刪掉</del>");
    expect(html).toContain("<code>binding_mode</code>");
    // 畫面上不該再有 markdown 符號：星號、波浪號、反引號一個都不能露出來。
    expect(html).not.toContain("*");
    expect(html).not.toContain("~~");
    expect(html).not.toContain("`");
  });

  test("行內程式碼裡的星號與直線是內容，不會被當成 markup", () => {
    const html = chatMarkdown("用 `a**b` 跟 `x|y` 表示");
    expect(html).toContain("<code>a**b</code>");
    expect(html).toContain("<code>x|y</code>");
    expect(html).not.toContain("<strong>");
  });

  test("標題從 h3 起算（面板是頁面裡的一塊，不是文件大綱）", () => {
    expect(chatMarkdown("# 一")).toContain("<h3>一</h3>");
    expect(chatMarkdown("## 二")).toContain("<h4>二</h4>");
    expect(chatMarkdown("###### 六")).toContain("<h6>六</h6>");
    // `##` 後面沒有空白的不是標題（維基式寫法），原樣顯示。
    expect(chatMarkdown("##沒有空白")).toBe("<p>##沒有空白</p>");
  });

  test("清單：- 與 1. 各自成分，換一種就開新的一份", () => {
    const unordered = chatMarkdown("- 第一名\n- 第二名");
    expect(unordered).toBe("<ul><li>第一名</li><li>第二名</li></ul>");
    const ordered = chatMarkdown("1. 先補測\n2. 再存檔");
    expect(ordered).toBe("<ol><li>先補測</li><li>再存檔</li></ol>");
    const mixed = chatMarkdown("- 項目\n1. 步驟");
    expect(mixed).toBe("<ul><li>項目</li></ul><ol><li>步驟</li></ol>");
    // 項目裡的行內格式照樣要處理。
    expect(chatMarkdown("- **粗**：說明")).toContain("<li><strong>粗</strong>：說明</li>");
  });

  test("段落：單換行斷在同一段，空白行才分段", () => {
    expect(chatMarkdown("第一行\n第二行")).toBe("<p>第一行<br>第二行</p>");
    expect(chatMarkdown("第一段\n\n第二段")).toBe("<p>第一段</p><p>第二段</p>");
    // 只有空白的行也算是空白行（模型常常留一整行空白）。
    expect(chatMarkdown("a\n   \nb")).toBe("<p>a</p><p>b</p>");
  });

  test("程式碼圍籬：語言標記不吃進內容、裡面的 HTML 只當文字", () => {
    const html = chatMarkdown("```js\nconst a = 1 < 2;\n```");
    // 語言標記那一行是圍籬的一部分，不是程式碼的內容。
    expect(html).toBe("<pre><code>const a = 1 &lt; 2;</code></pre>");
    expect(html).not.toContain("js\n");
    // 圍籬裡的標籤也是文字：不可能在 <pre> 裡被瀏覽器當成元素。
    const dangerous = chatMarkdown("```html\n<script>alert(1)</script>\n```");
    expect(dangerous).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(dangerous).not.toContain("<script");
  });

  test("串流中途的半成品不會拋錯，也不會吃掉內容", () => {
    // 還沒關的圍籬：後面全部當程式碼，收尾那次 delta 到了自然補上。
    expect(chatMarkdown("```\n還沒關")).toBe("<pre><code>還沒關</code></pre>");
    // 還沒收尾的粗體：照原樣顯示（下一次 delta 收到 ** 才會變粗體）。
    const partial = chatMarkdown("**重點還沒收");
    expect(partial).toBe("<p>**重點還沒收</p>");
  });

  test("表格：表頭、分隔列、資料列，對齊冒號與單欄都認得", () => {
    const html = chatMarkdown("| 模型 | 分數 |\n|---|---|\n| Qwen4 | 100 |\n| Ornith | 99 |");
    expect(html).toContain("<table>");
    expect(html).toContain("<th>模型</th><th>分數</th>");
    expect(html).toContain("<td>Qwen4</td><td>100</td>");
    expect(html).toContain("<td>Ornith</td><td>99</td>");
    // 分隔列本身不該出現在畫面上。
    expect(html).not.toContain("---");
    // 對齊用的冒號與欄位間距都是分隔列的一部分，只認欄數。
    expect(chatMarkdown("模型 | 分數\n:--- | ---:\nQwen4 | 100")).toContain("<th>模型</th>");
    expect(chatMarkdown("| 名稱 |\n|---|\n| Qwen4 |")).toContain("<td>Qwen4</td>");
    // 表格結束後的一般段落要回到 <p>，不能被吃掉。
    expect(chatMarkdown("| a | b |\n|---|---|\n| 1 | 2 |\n\n說明")).toContain("<p>說明</p>");
  });

  test("連結：外部開新視窗、站內不加 target、危險 scheme 不給 href", () => {
    const external = chatMarkdown("[範例](https://example.com/a?b=1&c=2)");
    expect(external).toContain('href="https://example.com/a?b=1&amp;c=2"');
    expect(external).toContain('target="_blank"');
    expect(external).toContain('rel="noreferrer noopener"');

    const inside = chatMarkdown("[模型測試](/model-tests)");
    expect(inside).toContain('href="/model-tests"');
    expect(inside).not.toContain("target=");

    // javascript: / data: 這種留在原地當純文字（不給 href，就不可能被點）。
    const dangerous = chatMarkdown("[點我](javascript:alert(1))");
    expect(dangerous).toBe("<p>[點我](javascript:alert(1))</p>");
    expect(dangerous).not.toContain("href=");
    expect(chatMarkdown("[x](data:text/html,<script>)")).not.toContain("href=");

    // 連結文字裡的行內格式照樣要處理（先組連結、再處理粗體）。
    expect(chatMarkdown("[**粗**](/a)")).toContain("<strong>粗</strong>");
  });

  test("回覆裡的 HTML 一律當文字（x-html 的注入面）", () => {
    const html = chatMarkdown('<script>alert(1)</script> <img src=x onerror="alert(1)">');
    expect(html).not.toContain("<script");
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    // 引號也跳脫：就算哪天有人把輸出放進屬性裡，也斷不開字串。
    expect(html).toContain("&quot;alert(1)&quot;");
  });

  test("引用與分隔線", () => {
    expect(chatMarkdown("> 提醒：先補測")).toBe("<blockquote>提醒：先補測</blockquote>");
    expect(chatMarkdown("> 第一行\n> 第二行")).toBe("<blockquote>第一行<br>第二行</blockquote>");
    expect(chatMarkdown("---")).toBe("<hr>");
    expect(chatMarkdown("***")).toBe("<hr>");
  });

  test("沒有內容時不吐任何東西（氣泡留給「正在思考」動畫）", () => {
    expect(chatMarkdown("")).toBe("");
    expect(chatMarkdown(null)).toBe("");
  });
});
