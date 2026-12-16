/**
 * 兩側抽屜的「打得開」。
 *
 * 這一條驗的不是文案，是**當初真的壞掉的東西**：右側對話抽屜的 markup 把
 * `translate-x-full` 寫死在 `class` 上，再用 `:class` 加 `translate-x-0`。
 * Alpine 的 `:class` 只會加 class、不會移除寫死的，於是兩個 translate 同時存在；
 * 誰贏取決於 UnoCSS 的產出順序（實測 `.translate-x-full` 排在 `.translate-x-0`
 * 後面），所以永遠是「關」的那個贏 —— 按了「💬 對話」，抽屜滑不進來，只看到
 * `lg:pr-[22rem]` 讓出來的一條空白直欄，看起來就像「抽屜是空的」。
 *
 * 現在的契約：抽屜的開關只由 `SHELL_CSS` 的 `.is-open`（特異性 0-2-0）決定，
 * markup 裡不准再出現 translate 工具類。
 */

import { describe, expect, test } from "bun:test";
import type { SessionUser } from "@aicubes/shared";
import { unoCssFor } from "../services/uno";
import { layout } from "./layout";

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

/** 抓某個 `<aside class="X"` 開頭到 `>` 為止的標籤。 */
function openingTag(html: string, marker: string): string {
  const start = html.indexOf(marker);
  expect(start).toBeGreaterThan(-1);
  return html.slice(start, html.indexOf(">", start) + 1);
}

describe("抽屜的開關不靠 translate 工具類", () => {
  test("對話抽屜與左側選單都用 .is-open，標籤裡沒有任何 translate-x", () => {
    const html = page();
    const chat = openingTag(html, '<aside class="shell-chat"');
    const sidebar = openingTag(html, '<aside class="shell-sidebar"');
    expect(chat).toContain(":class=\"chatOpen ? 'is-open' : ''\"");
    expect(sidebar).toContain(":class=\"sidebarOpen ? 'is-open' : ''\"");
    for (const tag of [chat, sidebar]) {
      expect(tag).not.toContain("translate-x");
    }
  });

  test("產出的 CSS 有 .is-open，而且它排在基底規則後面（特異性也更高）", async () => {
    const css = await unoCssFor(page());
    const closedChat = css.indexOf(".shell-chat{translate:100% 0");
    const openChat = css.indexOf(".shell-chat.is-open{translate:0 0}");
    const closedSidebar = css.indexOf(".shell-sidebar{translate:-100% 0");
    const openSidebar = css.indexOf(".shell-sidebar.is-open{translate:0 0}");
    expect(closedChat).toBeGreaterThan(-1);
    expect(openChat).toBeGreaterThan(closedChat);
    expect(closedSidebar).toBeGreaterThan(-1);
    expect(openSidebar).toBeGreaterThan(closedSidebar);
  });

  test("桌面版左側選單固定張開（lg 斷點），不靠 lg:translate-x-0 的排序", async () => {
    const css = await unoCssFor(page());
    expect(css).toContain("@media (min-width:64rem){.shell-sidebar{translate:0 0}}");
    // 舊寫法的工具類不該再被產生（有人改回去就會在這裡亮燈）。
    expect(css).not.toContain(".translate-x-full{");
  });
});

/**
 * 右側面板跟左側選單同一套：寬度夠就固定張開、佔版面一欄；更窄才是浮動抽屜。
 *
 * 以前是「預設收起、開啟時推擠」：`chatOpen` 一關就甚麼都沒有，1280px 的大螢幕上也一樣，
 * 想看助手得先按一次「💬 對話」。現在固定張開的判斷**只交給 CSS 的 media query**
 * （`xl`＝80rem），不看 `chatOpen` —— Alpine 的狀態只負責浮動模式。
 */
describe("右側對話面板：寬度夠就固定張開", () => {
  test("CSS 在 xl 把面板 translate 歸零，並讓內容區留出 20rem", async () => {
    const css = await unoCssFor(page());
    const block = css.slice(css.indexOf("@media (min-width:80rem){"));
    expect(block).toContain(".shell-chat{translate:0 0}");
    // 20rem 必須等於面板寬（shortcut 的 w-80），否則會多一條縫或蓋到內容。
    expect(block).toContain(".shell-main{padding-right:20rem}");
    // 20rem 必須等於面板寬：shortcut 的 w-80 → 80 × 0.25rem = 20rem。
    expect(css).toContain("width:calc(var(--spacing) * 80)");
  });

  test("固定張開時藏掉「💬 對話」與 ✕（那兩顆只對浮動模式有意義）", async () => {
    const html = page();
    expect(html).toContain('class="btn btn-outline btn-sm shell-chat-toggle"');
    expect(html).toContain('class="btn btn-ghost btn-xs shell-chat-close"');
    const css = await unoCssFor(html);
    // body 前綴是刻意的：.btn 的 display 在 utilities 層（0-1-0），同特異性的 preflight
    // 排在它前面會被蓋掉。0-1-1 才跟產出順序無關。
    expect(css).toContain(
      "body .shell-chat-toggle,body .shell-chat-close{display:none}",
    );
  });

  test("內容區的留白跟著面板存在：沒有對話面板的頁面不多一塊空白", () => {
    expect(page()).toContain("lg:pl-60 shell-main");
    const guest = layout({ title: "訪客", user: null, content: "<p>x</p>" });
    expect(guest).not.toContain("shell-main");
    expect(guest).not.toContain("shell-chat-toggle");
    const system: SessionUser = { ...USER, id: "system", role: "owner" };
    const adminPage = layout({ title: "設定", user: system, content: "<p>x</p>" });
    expect(adminPage).not.toContain("shell-main");
  });

  test("浮動模式有半透明遮罩（點一下就關），xl 以上不顯示", () => {
    const html = page();
    expect(html).toContain(
      'x-show="chatOpen" x-cloak\n    @click="chatOpen = false"></div>',
    );
    expect(html).toContain('class="fixed inset-0 z-40 bg-black/40 xl:hidden"');
  });

  test("舊的推擠寫法（pr-[22rem]）不再出現", async () => {
    const html = page();
    expect(html).not.toContain("pr-[22rem]");
    const css = await unoCssFor(html);
    expect(css).not.toContain("padding-right:22rem");
  });
});

/**
 * 面板底色是「霧面玻璃」而不是一塊板子。
 *
 * 原本是 shortcut 上的 `bg-base-100`（純白／純深）＋ `shadow-xl`：蓋在頁面上像硬紙板，
 * 深色模式尤其明顯。底色改由 `--c-shell-bg` 提供，淺色白霧、深色略亮的藍灰 ——
 * 「半透明」在深色模式如果混到比面板更暗的頁面底色，會變成「更暗」而不是「更淡」。
 */
describe("對話抽屜的底色是半透明的霧面", () => {
  test("面板走 --c-shell-bg ＋ backdrop-filter，不是不透明的 bg-base-100", async () => {
    const css = await unoCssFor(page());
    expect(css).toContain(
      ".shell-chat{translate:100% 0;transition:translate .2s;background:var(--c-shell-bg)",
    );
    expect(css).toContain("backdrop-filter:blur(16px)");
    // 深淺兩套都要有，否則切主題就變回一塊不透光的板子。
    expect(css).toContain("--c-shell-bg:rgb(255 255 255 / .78)");
    expect(css).toContain("--c-shell-bg:rgb(26 34 47 / .82)");
    // 不支援背景模糊時退回不透明底：半透明底上的字會浮在頁面內容上。
    expect(css).toContain("@supports not ((backdrop-filter:blur(1px))");
    // shadow-xl 拿掉了，陰影改走 --c-shell-shadow（比較淡）。
    expect(css).toContain("box-shadow:var(--c-shell-shadow)");
  });

  test("氣泡與輸入框用「內容色的 6%」，不用固體的 base-200／base-100", async () => {
    const html = page();
    expect(html).toContain('class="chat-bubble rounded-lg p-3 text-xs');
    expect(html).toContain("'chat-bubble mr-6'");
    expect(html).not.toContain("bg-base-200 p-3 text-xs");
    const css = await unoCssFor(html);
    expect(css).toContain(
      ".shell-chat .chat-bubble,.shell-chat .textarea{background:color-mix(in srgb,var(--c-base-content) 6%,transparent)}",
    );
  });

  test("自己的訊息是半透明的藍（chat-bubble-self），不是實心 primary-solid", async () => {
    const html = page();
    expect(html).toContain("'ml-6 chat-bubble-self'");
    expect(html).not.toContain("bg-primary-solid text-primary-content");
    const css = await unoCssFor(html);
    expect(css).toContain(
      ".chat-bubble-self{background:color-mix(in srgb,var(--c-primary) 16%,transparent);color:var(--c-primary-strong)}",
    );
    // 半透明的底是靠面板底色透上來變淡的，所以 primary 兩套主題的值都要在。
    expect(css).toContain("--c-primary:#2563eb");
    expect(css).toContain("--c-primary:#60a5fa");
  });
});

/**
 * 輸入框佔滿面板寬，按鈕換到下一行。
 *
 * 原本是 `flex items-end` ＋ textarea `flex-1` ＋ 右側一欄按鈕：20rem 的面板扣掉
 * 左右 0.75rem 內距只剩 18.5rem，按鈕欄再吃掉約 4rem，輸入框只剩 14rem 左右 ——
 * 打一句話就看到游標在中間換行。現在輸入框自己一列（`block w-full`），
 * 按鈕列獨立靠右。
 */
describe("輸入框佔滿整個面板寬、送出按鈕在下一行", () => {
  test("textarea 是 block w-full，不再靠 flex-1 撐開", () => {
    const html = page();
    expect(html).toContain('class="textarea textarea-bordered textarea-sm block h-20 w-full"');
    expect(html).not.toContain("textarea-sm h-20 flex-1");
  });

  test("按鈕列排在 </textarea> 之後，label 不再與輸入框同一個 flex 列", () => {
    const html = page();
    const end = html.indexOf("</textarea>", html.indexOf('x-model="input"'));
    const row = html.indexOf('class="mt-2 flex items-center justify-end gap-1"');
    const submit = html.indexOf(">送出<", end);
    expect(end).toBeGreaterThan(-1);
    expect(row).toBeGreaterThan(end);
    expect(submit).toBeGreaterThan(row);
    // 舊寫法：輸入框與按鈕被包在同一個 `flex items-end gap-2` 裡。
    expect(html).not.toContain("flex items-end gap-2");
  });

  test("textarea 的基底規則本身就有 width:100%（UnoCSS 的 textarea 縮寫類）", async () => {
    const css = await unoCssFor(page());
    // 面板內距是 0.75rem，寬度由 100% 決定，所以面板多寬輸入框就多寬。
    expect(css).toMatch(/\.textarea\{[^}]*width:100%/);
  });
});

/**
 * 送出後的「正在思考」指示。
 *
 * 實測（`.run/probe-ttft.ts`，Qwen3.6-35B-A3B）思考模式下**首字要 9 至 20 秒**才到：
 * 那之前模型只吐 `delta.reasoning_content`，AI cube 只讀 `content`，所以前端什麼都
 * 收不到。assistant 訊息早就 push 成空字串，畫面就是一個灰色空氣泡 —— 看起來像壞掉。
 */
describe("送出後先顯示「正在思考」的動畫", () => {
  test("氣泡裡是三個點 ＋ 一行字，只在「還沒有內容」且忙碌時出現", () => {
    const html = page();
    expect(html).toContain('class="chat-typing" x-show="!message.content && busy"');
    expect(html).toContain('<i></i><i></i><i></i><span>正在思考…</span>');
    // 使用者訊息：原樣顯示（`whitespace-pre-wrap` ＋ `x-text`）；助手訊息走
    // `chatMarkdown()` → `x-html`（v2.11.7），兩者用 role 分開。
    expect(html).toContain('class="block whitespace-pre-wrap break-words"');
    expect(html).toContain("x-show=\"message.content && message.role !== 'assistant'\"");
    expect(html).toContain('x-html="chatMarkdown(message.content)"');
    // whitespace-pre-wrap 只能放在「裝文字的那個 span」上：放在氣泡 div 上會把
    // markup 的換行與縮排一起保留下來，每個氣泡開頭都多一條空行。
    expect(html).not.toContain('class="whitespace-pre-wrap break-words rounded-lg p-3"');
    expect(html).toContain('role="status" aria-label="助手正在思考"');
  });

  test("空內容又不忙碌時整個氣泡收起來（用 x-show，不用 hidden 工具類）", () => {
    const html = page();
    expect(html).toContain('x-show="message.content || busy"');
    // `hidden` 寫在字串拼接裡不會被 UnoCSS 掃到 → 產生不出 .hidden{display:none}。
    expect(html).not.toContain("' hidden'");
  });

  test("CSS 有三點動畫與 reduced-motion 退路", async () => {
    const css = await unoCssFor(page());
    expect(css).toContain(".chat-typing{display:inline-flex");
    expect(css).toContain("@keyframes chat-typing-bounce");
    expect(css).toContain(".chat-typing i:nth-child(2){animation-delay:.15s}");
    expect(css).toContain("@media (prefers-reduced-motion:reduce){.chat-typing i{animation:none");
  });

  test("串流結束卻一個字都沒收到時補一句說明，不留空氣泡", () => {
    expect(page()).toContain("（沒有收到內容，請再試一次）");
  });
});
