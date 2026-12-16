import type { PageModel, SessionUser } from "@aicubes/shared";
import { currentPlatformSettings } from "../services/platform-settings";
import { currentDownstream, downstreamReady } from "../services/downstream";
import { currentUpline, marketplaceMenuVisible } from "../services/upline";
import { CHAT_MARKDOWN_BOOT } from "./chat-markdown";
import { currentLocale, t, availableUiLocales, uiLocaleName } from "../i18n";
import { versionLabel } from "../version";

export function esc(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * 把 JSON 塞進 `<script type="application/json">`。
 *
 * 一定要跳脫 `<`、`>`、`&`：頁面資料裡只要出現一個 `</script>`，瀏覽器就會把
 * 標籤提早收掉，剩下的 JSON 變成 HTML —— 這是最典型的一種 XSS 入口。
 */
export function scriptJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

/**
 * `onsubmit="return confirm(...)"` 的屬性字串。
 *
 * 不要自己用 `confirm('${esc(message)}')`：HTML 實體解碼之後，訊息裡的單引號
 * 會跑進 JS 字串，輕則壞掉、重則變成程式碼。這裡把訊息交給 `JSON.stringify`
 * （正確跳脫所有引號與換行）再 HTML 跳脫一次，訊息是資料不是程式碼。
 */
export function confirmAttr(message: string): string {
  return ` onsubmit="return confirm(${esc(JSON.stringify(message))})"`;
}

export function badge(text: string, kind: "success" | "warning" | "error" | "neutral" | "primary" = "neutral"): string {
  return `<span class="badge badge-${kind} badge-sm">${esc(text)}</span>`;
}

export function flashBlock(
  flash?: { ok?: string; error?: string; warn?: string } | null,
): string {
  if (!flash) return "";
  if (flash.error) {
    return `<div class="alert alert-error mb-4"><span>${esc(flash.error)}</span></div>`;
  }
  // 「存了，但還沒完成」：不是錯誤（東西真的存進去了），也還不能算成功（插槽會
  // 一直是待設定）。用橘色另外講，免得管理員看到綠字就以為結束了。
  if (flash.warn) {
    return `<div class="alert alert-warning mb-4"><span>${esc(flash.warn)}</span></div>`;
  }
  if (flash.ok) {
    return `<div class="alert alert-success mb-4"><span>${esc(flash.ok)}</span></div>`;
  }
  return "";
}

function navLink(href: string, label: string, active: string): string {
  // 子頁面（`/bindings/ai`）也要點亮父項，否則點進插槽之後左邊看起來像
  // 「不在任何一頁」。只對「總覽」開前綴比對：插槽的設定頁仍是 `/bindings/<slot>`，
  // 但它們屬於總覽（v1.47）；`/app` 這種項目用前綴會在 `/app/keys` 時連總覽一起亮。
  const isActive =
    active === href ||
    (href === "/overview" && (active.startsWith("/overview") || active.startsWith("/bindings")));
  return `<a href="${href}" class="${isActive ? "nav-link-active" : "nav-link"}">${esc(label)}</a>`;
}

function navGroup(title: string, links: string): string {
  // `data-nav-group` 只是給測試用的把手（選單分組與順序是契約，改壞了畫面不會報錯）：
  // 有了它，測試不必去猜 Tailwind 的樣式字串長什麼樣子。
  return `<div class="mb-4" data-nav-group="${esc(title)}">
    <div class="mb-1 px-3 text-[11px] font-semibold uppercase tracking-wider text-base-content/40">${esc(title)}</div>
    <div class="space-y-0.5">${links}</div>
  </div>`;
}

/** 左側主選單（規劃書 §5.3）。 */
function navigation(user: SessionUser | null, active: string): string {
  if (!user) {
    return navGroup(t("選單"), `${navLink("/", t("首頁"), active)}${navLink("/docs", t("API 文件"), active)}`);
  }
  if (user.role === "owner") {
    return (
      navGroup(
        t("平台管理"),
        [
          navLink("/overview", t("總覽"), active),
          navLink("/admin/keys", "API Key", active),
          navLink("/admin/settings", t("系統設定"), active),
        ].join(""),
      ) +
      // `系統設定` 以外的 `/admin/*` 全部搬到頂層（v1.45）：那些是「預設機器人」的
      // 事 —— 插槽、資源庫、貨架、市集、Skill、Assistant —— 不是平台自己的設定。
      // 插槽不再有自己的選單項：總覽頁就是插槽狀態（v1.47）。
      //
      // 貨架排在資源庫之後（v0.7）：`資源庫` 是「裝進來的版本」、`我的貨架` 是「我有的貨」。
      //
      // `市集` 只有**有上線**才出現（v1.53）：上線是一個插槽（`upline`），綁了才有
      // 進貨對象。使用者兩次定案兜在一起：「就算有 marketplace 也不需要開，那是對
      // 下線的；`/marketplace` 頁是顯示上線的市集內容」、「上線不該硬編碼，要一個
      // 上線 slot ＋ cube」。自己的市集是出向的（`marketplace` 插槽＋貨架），跟這一
      // 頁無關；沒上線就沒有來源，不給一個點進去什麼都沒有的入口。
      navGroup(
        t("預設機器人"),
        [
          // `技能`／`助手` 進左側選單（v0.3）：它們本來就不用綁定，左右手改成真插槽
          // 之後更不該靠手當入口。順序照「資源 → 貨 → 內容」。
          navLink("/cubes", t("Cube 資源庫"), active),
          navLink("/shelf", t("我的貨架"), active),
          // `題庫` 排在「模型測試」之前（v2.02）：測試要從題目來，先看有哪些題、
          // 加了哪些題，再談怎麼測。自訂題目只存在資料庫，不動任何綁定。
          navLink("/question-banks", t("題庫"), active),
          // `模型測試` 排在「我的貨架」之後（v2.01）：貨架是「我有的貨」，模型測試是
          // 「這顆模型值不值得用」——先有東西，再判斷好壞。它不動任何綁定，所以
          // 不是插槽頁、也不屬於平台設定。
          navLink("/model-tests", t("模型測試"), active),
          navLink("/skills", t("技能"), active),
          navLink("/assistants", t("助手"), active),
          marketplaceMenuVisible(currentUpline()) ? navLink("/marketplace", t("市集"), active) : "",
          // `下線` 只有**有門**（`downstream` 插槽綁了）才出現：門就是「我收下線」
          // 這件事本身。沒門還給入口，等於開一頁「你還沒有資格」的空白頁 ——
          // 要收下線的人第一步是去 `/bindings/downstream` 綁一顆，不是來發憑據。
          downstreamReady(currentDownstream()) ? navLink("/downline", t("下線"), active) : "",
        ].join(""),
      )
    );
  }
  return navGroup(t("選單"), `${navLink("/", t("首頁"), active)}${navLink("/docs", t("API 文件"), active)}`);
}

/**
 * 右側 AI 對話面板（平台規劃書 §5.3、應用層規劃書 §4.5）。
 *
 * 跟左側選單同一套規則：寬度 ≥ `xl`（80rem）時**固定張開，佔版面一欄**（內容區
 * `.shell-main` 讓出 20rem），更窄才退回「💬 對話」＋浮動抽屜（`.is-open`、半透明遮罩）。
 * 固不固定完全由 `SHELL_CSS` 的 media query 決定，不看 `chatOpen` —— 面板被鎖開時
 * 那顆 ✕ 沒有任何意義，所以它在 xl 一併被收起來（`body .shell-chat-close`）。
 *
 * 助手由後端依目前頁面路徑解析（精確頁面 → `*` → 全域預設）。面板只做三件事：
 * 把助手的身分講清楚、把串流顯示乾淨、**照助手宣告的政策**對待對話歷史
 * （`none` 關掉即清空；`browser` 只留在這台瀏覽器，平台不存）。
 */
function chatPanel(user: SessionUser | null): string {
  if (!user || user.id === "system") return "";
  // 使用者 id 進 localStorage 的鍵：同一台電腦換帳號登入時，不會讀到上一個人的對話。
  const options = esc(JSON.stringify({ user: user.id }));
  return `
    <aside class="shell-chat"
      :class="chatOpen ? 'is-open' : ''"
      x-data="chatWidget(${options})">
      <div class="flex items-start justify-between gap-2 border-b border-base-300 px-4 py-3">
        <div class="min-w-0">
          <div class="text-sm font-semibold">${esc(t("AI 對話"))}</div>
          <div class="truncate text-[11px] text-base-content/50" x-text="assistantName || __t("正在確認這個頁面的助手…")"></div>
        </div>
        <div class="flex shrink-0 items-center gap-1">
          <button type="button" class="btn btn-ghost btn-xs" x-show="messages.length > 0" @click="clear()"
            :title="history.mode === 'browser' ? '清除對話，並刪掉這台瀏覽器留下的紀錄' : '清除對話'">${esc(t("清除"))}</button>
          <button type="button" class="btn btn-ghost btn-xs shell-chat-close" @click="chatOpen = false" aria-label="${esc(t("關閉對話"))}">✕</button>
        </div>
      </div>
      <div class="flex-1 space-y-3 overflow-y-auto px-4 py-4 text-sm" x-ref="log" aria-live="polite">
        <div class="chat-bubble rounded-lg p-3 text-xs leading-5 text-base-content/70" x-text="greeting"></div>
        <template x-for="(message, index) in messages" :key="index">
          <div class="rounded-lg p-3"
            :class="message.role === 'user' ? 'ml-6 chat-bubble-self' : 'chat-bubble mr-6'"
            x-show="message.content || busy">
            <!-- 使用者的字照原樣（x-text）；助手回的是 Markdown，渲染成 HTML（x-html）。
                 分開是刻意的：使用者輸入不該被當成 markup 解析（打 ** 就該看到 **）。 -->
            <span class="block whitespace-pre-wrap break-words"
              x-show="message.content && message.role !== 'assistant'"
              x-text="message.content"></span>
            <div class="chat-md break-words"
              x-show="message.content && message.role === 'assistant'"
              x-html="chatMarkdown(message.content)"></div>
            <span class="chat-typing" x-show="!message.content && busy" role="status" aria-label="${esc(t("助手正在思考"))}">
              <i></i><i></i><i></i><span>${esc(t("正在思考…"))}</span>
            </span>
          </div>
        </template>
      </div>
      <form class="border-t border-base-300 p-3" @submit.prevent="send()">
        <textarea class="textarea textarea-bordered textarea-sm block h-20 w-full" x-model="input"
          @keydown.enter="if (!$event.shiftKey && !$event.isComposing) { $event.preventDefault(); send(); }"
          placeholder="${esc(t("輸入訊息…（Enter 送出、Shift+Enter 換行）"))}" maxlength="4000"></textarea>
        <div class="mt-2 flex items-center justify-end gap-1">
          <button class="btn btn-ghost btn-xs" type="button" x-show="busy" @click="stop()">${esc(t("停止"))}</button>
          <button class="btn btn-primary btn-sm" type="submit" :disabled="busy || !ready">${esc(t("送出"))}</button>
        </div>
        <div class="mt-1 text-[11px] text-base-content/40" x-show="toolNote" x-text="toolNote"></div>
        <div class="mt-1 flex items-center justify-between gap-2 text-[11px] text-base-content/40">
          <span x-text="meta"></span>
          <span x-show="history.mode === 'browser'" class="shrink-0"
            x-text="history.scope === 'global' ? __t("對話全站共用（只留在這台瀏覽器）") : __t("對話只留在這台瀏覽器")"></span>
        </div>
      </form>
    </aside>`;
}

/**
 * Alpine 元件：串流對話（SSE）。
 *
 * `chatWidget({ assistant: "slug" })` 可指定助手（管理後台「試聊」就是這樣用），
 * 其餘情況由 `GET /app/chat/context` 依頁面解析。歷史政策也從那裡來：
 * `browser` 才寫 localStorage，`none` 連寫都不寫。
 *
 * 助手回的是 Markdown，氣泡用 `x-html` ＋ `chatMarkdown()` 畫（見
 * `views/chat-markdown.ts`）；使用者的訊息仍然是 `x-text`，輸入的字不當 markup 解析。
 */
const ALPINE_BOOT = `
  <script>
    ${CHAT_MARKDOWN_BOOT}
    document.addEventListener('alpine:init', function () {
      Alpine.data('chatWidget', function (options) {
        var config = options || {};
        return {
          page: config.page || window.location.pathname,
          // localStorage 的鍵要帶使用者 id，否則同一台電腦換帳號會讀到前一個人的對話。
          // 匿名（沒有 id）時用 anon：寧可共用，也不要把鍵算成空字串。
          userId: config.user || 'anon',
          endpoint: config.endpoint || '/app/chat',
          hasContext: config.context !== false,
          assistantSlug: config.assistant || '',
          assistantName: '',
          greeting: config.greeting || __t("你好，我是這個頁面的助手。有操作或設定上的問題都可以問我。"),
          history: { mode: 'none', maxMessages: 20, scope: 'page' },
          messages: [],
          input: '',
          busy: false,
          // 解析不到助手（連根路徑的對應都沒設）時 false：輸入框鎖住並把原因寫清楚，
          // 不要讓使用者送出後才在對話裡看到一串錯誤。
          // 注意：這段字串會原樣送進瀏覽器，反引號會直接截斷這個 template literal。
          ready: true,
          meta: '',
          // 工具呼叫的進度（「🔧 使用工具：…」）；沒有工具就一直是空的。
          toolNote: '',
          controller: null,
          // 這一頁的資訊（script#page-model，由 layout() 內嵌）。
          // 有它助手才知道「這一頁有什麼」，不然只知道路徑。
          pageModel: null,
          // 助手訊息用的 Markdown → HTML（定義在上面，見 views/chat-markdown.ts）。
          // 掛進資料物件：模板的 x-html 才找得到（Alpine 的運算式先看元件自己的資料）。
          chatMarkdown: chatMarkdown,
          async init() {
            this.pageModel = this.readPageModel();
            if (this.hasContext) await this.loadContext();
            this.restore();
          },
          readPageModel() {
            if (!this.hasContext) return null;
            try {
              var el = document.getElementById('page-model');
              if (!el || !el.textContent) return null;
              var parsed = JSON.parse(el.textContent);
              return parsed && parsed.path ? parsed : null;
            } catch (error) {
              // 壞掉的頁面資料只影響助手看得到多少，不該讓對話框打不開。
              return null;
            }
          },
          storageKey() {
            if (this.history.mode !== 'browser' || !this.assistantSlug) return '';
            // aicubes.chat.<使用者>.<助手>[.<頁面>]
            // 頁面助手每一頁各自一份；聊天助手（scope=global）全站共用一份 ——
            // 從 /app 換到 /app/keys 接得下去，同一段對話不會被切成兩半。
            var key = 'aicubes.chat.' + this.userId + '.' + this.assistantSlug;
            if (this.history.scope === 'global') return key;
            return key + '.' + (this.page || '/');
          },
          async loadContext() {
            try {
              var query = '?page=' + encodeURIComponent(this.page);
              if (this.assistantSlug) query += '&assistant=' + encodeURIComponent(this.assistantSlug);
              var res = await fetch('/app/chat/context' + query, { headers: { accept: 'application/json' } });
              if (!res.ok) return;
              var data = await res.json();
              var assistant = data && data.assistant;
              if (!assistant) {
                this.ready = false;
                this.meta = __t("尚未設定預設助手");
                this.greeting =
                  __t("這個頁面沒有對應的助手，預設助手（頁面對應 /）也還沒設定。") +
                  __t("請系統管理員到「Assistant → 頁面 → 助手」填一條 /，這裡就會有人回答。");
                return;
              }
              this.assistantSlug = assistant.slug;
              this.assistantName = assistant.name;
              if (assistant.description) this.greeting = assistant.description;
              if (assistant.history) this.history = assistant.history;
            } catch (error) {
              // 脈絡抓不到不影響使用：送出時後端仍會自己解析助手。
            }
          },
          restore() {
            if (this.history.mode !== 'browser') return;
            try {
              var raw = localStorage.getItem(this.storageKey());
              if (!raw) return;
              var stored = JSON.parse(raw);
              if (Array.isArray(stored)) this.messages = stored.slice(-this.history.maxMessages);
            } catch (error) {
              // 壞掉的本機資料就當沒有，不要讓面板打不開。
            }
          },
          persist() {
            if (this.history.mode !== 'browser') return;
            var key = this.storageKey();
            if (!key) return;
            try {
              var keep = this.messages.filter(function (message) { return message.content; }).slice(-this.history.maxMessages);
              localStorage.setItem(key, JSON.stringify(keep));
            } catch (error) {
              this.meta = __t("本機儲存空間已滿，這次對話不會被保留");
            }
          },
          clear() {
            this.stop();
            this.messages = [];
            this.meta = '';
            try { if (this.storageKey()) localStorage.removeItem(this.storageKey()); } catch (error) {}
          },
          stop() {
            if (!this.controller) return;
            try { this.controller.abort(); } catch (error) {}
          },
          async send() {
            var text = (this.input || '').trim();
            if (!text || this.busy || !this.ready) return;
            var that = this;
            this.input = '';
            this.busy = true;
            this.meta = '';
            this.toolNote = '';
            this.messages.push({ role: 'user', content: text });
            var index = this.messages.length;
            this.messages.push({ role: 'assistant', content: '' });
            this.scroll();
            this.controller = new AbortController();

            // 一定要透過 this.messages[index] 改：直接改區域變數不會觸發 Alpine 的響應式更新。
            function append(delta) {
              var message = that.messages[index];
              if (message) message.content += delta;
            }
            function fail(message) {
              var target = that.messages[index];
              if (target && !target.content) target.content = message;
            }

            try {
              var res = await fetch(this.endpoint, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                signal: this.controller.signal,
                body: JSON.stringify({
                  assistant: this.assistantSlug || undefined,
                  page: this.page,
                  pageModel: this.pageModel || undefined,
                  input: { messages: this.messages.filter(function (m) { return m.content; }).slice(-20) },
                  stream: true
                })
              });
              if (!res.ok) {
                var detail = 'HTTP ' + res.status;
                try { var body = await res.json(); detail = body.message || body.error?.message || detail; } catch (error) {}
                fail(__t("錯誤：") + detail);
                return;
              }
              var reader = res.body.getReader();
              var decoder = new TextDecoder();
              var buffer = '';
              while (true) {
                var read = await reader.read();
                if (read.done) break;
                buffer += decoder.decode(read.value, { stream: true });
                var parts = buffer.split('\\n\\n');
                buffer = parts.pop();
                for (var i = 0; i < parts.length; i++) {
                  var line = parts[i].split('\\n').filter(function (row) { return row.indexOf('data:') === 0; })[0];
                  if (!line) continue;
                  var data;
                  try { data = JSON.parse(line.slice(5).trim()); } catch (error) { continue; }
                  if (data.type === 'run.started') {
                    if (!this.assistantName && data.assistant) this.assistantName = data.assistant;
                  } else if (data.type === 'message.delta') {
                    append(data.delta);
                    this.scroll();
                  } else if (data.type === 'tool.call') {
                    // 工具是「agent 真的去查了什麼」的證據，不是雜訊：
                    // 使用者看到這一行才知道那一句答案不是憑空生出來的。
                    this.toolNote = __t("🔧 使用工具：") + data.name;
                  } else if (data.type === 'tool.result') {
                    this.toolNote = (data.ok ? __t("✓ 已完成：") : __t("⚠ 工具回報問題：")) + data.name;
                  } else if (data.type === 'usage') {
                    this.meta = 'tokens ' + data.promptTokens + ' / ' + data.completionTokens;
                  } else if (data.type === 'run.failed') {
                    this.meta = data.code || __t("執行失敗");
                  }
                }
              }
            } catch (error) {
              if (error && error.name === 'AbortError') {
                fail(__t("（已停止）"));
                this.meta = __t("已停止");
              } else {
                var raw = error && error.message ? error.message : String(error);
                // 瀏覽器對「連線被拒／中途斷線」只丟 TypeError 的幾句原文
                // （Failed to fetch、network error、Load failed），照抄給使用者看等於沒說。
                var dropped = /failed to fetch|networkerror|network error|load failed|network connection was lost|terminated/i.test(raw);
                fail(__t("錯誤：") + (dropped ? __t("連線中斷（伺服器可能正在重啟或連不上），請再送一次") : raw));
              }
            } finally {
              this.busy = false;
              this.controller = null;
              // 串流結束卻一個字都沒收到（例如模型把 token 全花在思考階段）：
              // 留著一個看不見的空氣泡會讓人以為壞掉，補一句看得懂的說明。
              var last = this.messages[index];
              if (last && !last.content) last.content = __t("（沒有收到內容，請再試一次）");
              this.persist();
              this.scroll();
            }
          },
          scroll() {
            this.$nextTick(function () {
              const log = this.$refs.log;
              if (log) log.scrollTop = log.scrollHeight;
            }.bind(this));
          }
        };
      });
    });
  </script>`;

/**
 * 內嵌版對話面板（管理後台的「試聊」）。
 *
 * 跟右側抽屜共用同一個 `chatWidget` 元件 —— 兩邊各寫一份串流邏輯，遲早會有一邊
 * 漏掉錯誤處理。差別只有兩個參數：`endpoint`（試聊打管理員專用路由）與
 * `context: false`（助手是欽點的，不需要再問後端「這一頁配到誰」）。
 */
export function inlineChatPanel(input: {
  assistant: string;
  endpoint: string;
  greeting: string;
}): string {
  const options = esc(
    JSON.stringify({
      assistant: input.assistant,
      endpoint: input.endpoint,
      context: false,
      greeting: input.greeting,
    }),
  );
  return `
    <div class="card border border-base-300 bg-base-100" x-data="chatWidget(${options})">
      <div class="card-body gap-3">
        <div class="flex items-start justify-between gap-2">
          <div>
            <h2 class="font-semibold">${esc(t("試聊"))}</h2>
            <p class="mt-1 text-xs text-base-content/60">
              ${esc(t("用這個助手目前的設定真的跑一次（"))}<strong>${esc(t("會計入用量，也會寫 run.request 稽核"))}</strong>${esc(t("）。\n              不經過頁面對應，也不受其他助手的設定影響。"))}
            </p>
          </div>
          <button type="button" class="btn btn-ghost btn-xs" x-show="messages.length > 0" @click="clear()">${esc(t("清除"))}</button>
        </div>
        <div class="h-64 space-y-2 overflow-y-auto rounded-lg bg-base-200/40 p-3 text-sm" x-ref="log" aria-live="polite">
          <div class="text-xs leading-5 text-base-content/50" x-text="greeting"></div>
          <template x-for="(message, index) in messages" :key="index">
            <div class="rounded-lg p-2"
              :class="message.role === 'user' ? 'ml-6 chat-bubble-self' : 'mr-6 bg-base-100'"
              x-show="message.content || busy">
              <!-- 跟右側面板同一套規則：使用者 x-text、助手 x-html（見 chatPanel）。 -->
              <span class="block whitespace-pre-wrap break-words"
                x-show="message.content && message.role !== 'assistant'"
                x-text="message.content"></span>
              <div class="chat-md break-words"
                x-show="message.content && message.role === 'assistant'"
                x-html="chatMarkdown(message.content)"></div>
              <span class="chat-typing" x-show="!message.content && busy" role="status" aria-label="${esc(t("助手正在思考"))}">
                <i></i><i></i><i></i><span>${esc(t("正在思考…"))}</span>
              </span>
            </div>
          </template>
        </div>
        <form @submit.prevent="send()">
          <textarea class="textarea textarea-bordered textarea-sm block h-16 w-full" x-model="input"
            @keydown.enter="if (!$event.shiftKey && !$event.isComposing) { $event.preventDefault(); send(); }"
            placeholder="${esc(t("輸入訊息…（Enter 送出、Shift+Enter 換行）"))}" maxlength="4000"></textarea>
          <div class="mt-2 flex items-center justify-end gap-1">
            <button class="btn btn-ghost btn-xs" type="button" x-show="busy" @click="stop()">${esc(t("停止"))}</button>
            <button class="btn btn-primary btn-sm" type="submit" :disabled="busy || !ready">${esc(t("送出"))}</button>
          </div>
        </form>
        <div class="text-[11px] text-base-content/40" x-text="meta"></div>
      </div>
    </div>`;
}

export function themeHead(): string {
  return `<script>
  (function () {
    var KEY = 'aicubes-theme';
    var root = document.documentElement;
    var media = window.matchMedia('(prefers-color-scheme: dark)');
    function stored() { try { return localStorage.getItem(KEY); } catch (e) { return null; } }
    function apply(dark) {
      root.classList.toggle('dark', dark);
      root.style.colorScheme = dark ? 'dark' : 'light';
    }
    var saved = stored();
    apply(saved ? saved === 'dark' : media.matches);
    // 使用者沒有手動選擇時，系統切換就跟著切。
    var onChange = function (event) { if (!stored()) apply(event.matches); };
    if (media.addEventListener) media.addEventListener('change', onChange);
    else if (media.addListener) media.addListener(onChange);
    document.addEventListener('click', function (event) {
      var target = event.target;
      if (!target || !target.closest || !target.closest('[data-theme-toggle]')) return;
      var dark = !root.classList.contains('dark');
      apply(dark);
      try { localStorage.setItem(KEY, dark ? 'dark' : 'light'); } catch (e) {}
    });
  })();
  </script>`;
}

/**
 * 介面語言切換（cookie 優先於 Accept-Language，見 `i18n.ts`）。
 *
 * 畫「語言插槽說支援」的語言；v2.11.26 起不再要求該語言先有出廠語言檔 ——
 * 新語言第一次用時缺的字會由背景自動翻譯補進 `data/locales`。只有一種時整個
 * 控制項不畫，免得出現一顆按了也不會變的按鈕。
 * 選擇後用 POST 寫 cookie 再導回同一頁，所以所有頁面（含 setup、登入頁）都能用。
 */
export function localeSwitcher(): string {
  const locales = availableUiLocales();
  if (locales.length < 2) return "";
  const current = currentLocale();
  const options = locales
    .map(
      (tag) =>
        `<option value="${esc(tag)}"${tag === current ? " selected" : ""}>${esc(uiLocaleName(tag))}</option>`,
    )
    .join("");
  return `<form method="post" action="/locale" class="flex items-center gap-1">
    <select name="locale" class="select select-bordered select-sm" aria-label="${esc(t("介面語言"))}"
      onchange="this.form.submit()">${options}</select>
    <noscript><button class="btn btn-ghost btn-xs" type="submit">${esc(t("切換"))}</button></noscript>
  </form>`;
}

/** 右上角太陽／月亮切換鈕；圖示由 CSS 依 `.dark` 決定，不需要 JS 改 DOM。 */
export function themeToggle(): string {
  return `<button type="button" data-theme-toggle class="btn btn-ghost btn-sm" aria-label="${esc(t("切換深色／淺色主題"))}" title="${esc(t("切換深色／淺色主題"))}">
            <span class="theme-icon-moon">🌙</span><span class="theme-icon-sun">☀️</span>
          </button>`;
}

export function layout(input: {
  title: string;
  user: SessionUser | null;
  active?: string;
  content: string;
  flash?: { ok?: string; error?: string } | null;
  /**
   * 這一頁的中繼資料（`pageModelSchema`）：同一份資料餵給右側助手。
   *
   * 頁面自己把它需要的資料整理成 JSON，畫頁面用它、跟助手說話也用它 ——
   * 助手就不必猜「這一頁有什麼」，也不必從 DOM 抓文字（那會夾帶表格與金鑰）。
   */
  pageModel?: PageModel;
}): string {
  const { title, user, active = "", content, flash, pageModel } = input;
  // 單節點只有擁有者；沒登入就是訪客（沒有第三種角色）。
  const roleLabel = user ? t("擁有者") : t("訪客");
  // 站名來自系統設定（`services/platform-settings.ts`）；測試與尚未載入時是 "Ai-Cubes"。
  const siteName = currentPlatformSettings().siteName;
  // `<html lang>` 宣告的是**這份文件實際使用的語言**：`currentLocale()` 是這個請求
  // 經 cookie／`Accept-Language` 協商後的語言，介面字串也真的用那個語言輸出。
  const locale = currentLocale();
  const hasChat = Boolean(user && user.id !== "system");
  return `<!doctype html>
<html lang="${esc(locale)}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${esc(title)} · ${esc(siteName)}</title>
  <script src="/assets/i18n/${esc(locale)}.js"></script>
  ${themeHead()}
  <!--uno-->
  <link rel="icon" href="data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'><text y='.9em' font-size='90'>🧊</text></svg>" />
  <script defer src="/assets/alpine.js"></script>
</head>
<body class="min-h-screen" x-data="{ sidebarOpen: false, chatOpen: false }">

  <aside class="shell-sidebar"
    :class="sidebarOpen ? 'is-open' : ''">
    <div class="mb-5 flex items-center gap-2 px-2">
      <a href="${user ? "/overview" : "/"}" class="flex items-center gap-2">
        <span class="grid h-9 w-9 place-items-center rounded-xl bg-primary-solid text-lg font-black text-white">${esc(siteName.slice(0, 1).toUpperCase())}</span>
        <span class="text-lg font-semibold tracking-tight">${esc(siteName)}</span>
      </a>
    </div>
    <nav>${navigation(user, active)}</nav>
  </aside>

  <div class="fixed inset-0 z-40 bg-black/40 lg:hidden" x-show="sidebarOpen" x-cloak
    @click="sidebarOpen = false"></div>

  ${
    hasChat
      ? `<div class="fixed inset-0 z-40 bg-black/40 xl:hidden" x-show="chatOpen" x-cloak
    @click="chatOpen = false"></div>`
      : ""
  }

  <div class="min-h-screen transition-[padding] duration-200 lg:pl-60${hasChat ? " shell-main" : ""}">
    <header class="sticky top-0 z-30 border-b border-base-300 bg-base-100">
      <div class="mx-auto flex max-w-6xl items-center gap-3 px-4 py-3">
        <button type="button" class="btn btn-ghost btn-sm lg:hidden" @click="sidebarOpen = true" aria-label="${esc(t("開啟選單"))}">☰</button>
        <div class="flex-1"></div>
        ${
          user
            ? `<div class="hidden text-right text-xs leading-4 sm:block">
                 <div class="font-medium">${esc(user.displayName)}</div>
                 <div class="text-base-content/60">${esc(roleLabel)}</div>
               </div>
               <form method="post" action="/logout"><button class="btn btn-ghost btn-sm" type="submit">${esc(t("登出"))}</button></form>`
            : `<a class="btn btn-ghost btn-sm" href="/login">${esc(t("登入"))}</a>`
        }
        ${
          hasChat
            ? `<button type="button" class="btn btn-outline btn-sm shell-chat-toggle" @click="chatOpen = !chatOpen" aria-label="${esc(t("開啟 AI 對話"))}">${esc(t("💬 對話"))}</button>`
            : ""
        }
        ${localeSwitcher()}
        ${themeToggle()}
      </div>
    </header>
    <main class="mx-auto max-w-6xl px-4 py-6">
      ${flashBlock(flash)}
      ${content}
    </main>
    <footer class="mx-auto max-w-6xl px-4 pb-8 pt-4 text-xs text-base-content/50">
      ${esc(siteName)} · ${esc(t("萬物皆 Cube"))} · Bun + Hono + SQLite · <span class="font-mono">${esc(versionLabel())}</span>
    </footer>
  </div>

  ${pageModel ? `<script type="application/json" id="page-model">${scriptJson(pageModel)}</script>` : ""}
  ${chatPanel(user)}
  ${hasChat ? ALPINE_BOOT : ""}
</body>
</html>`;
}

/**
 * 頁首。`nameEn` 是那個資源的英文副名（全小寫 kebab-case），畫在標題下面
 * 那一行小字 —— 命名公約是「中文主名 + 英文副名」，非中文使用者靠那一行
 * 認出這是什麼（見 `cubes/naming.test.ts`）。
 */
export function pageHeader(
  title: string,
  description?: string,
  actions?: string,
  nameEn?: string,
): string {
  return `<div class="mb-5 flex flex-wrap items-end justify-between gap-3">
    <div>
      <h1 class="text-2xl font-semibold tracking-tight">${esc(title)}</h1>
      ${nameEn ? `<div class="mt-0.5 font-mono text-xs text-base-content/50">${esc(nameEn)}</div>` : ""}
      ${description ? `<p class="mt-1 text-sm text-base-content/60">${esc(description)}</p>` : ""}
    </div>
    ${actions ? `<div class="flex max-w-full flex-wrap justify-end gap-2">${actions}</div>` : ""}
  </div>`;
}

export function statCard(label: string, value: string | number, hint?: string): string {
  return `<div class="card border border-base-300 shadow-sm">
    <div class="card-body">
      <div class="text-xs font-medium uppercase tracking-wide text-base-content/50">${esc(label)}</div>
      <div class="mt-1 text-3xl font-semibold">${esc(value)}</div>
      ${hint ? `<div class="mt-1 text-xs text-base-content/50">${esc(hint)}</div>` : ""}
    </div>
  </div>`;
}

export function table(headers: string[], rows: string[], emptyText = t("目前沒有資料")): string {
  if (rows.length === 0) {
    return `<div class="rounded-xl border border-dashed border-base-300 bg-base-100 p-8 text-center text-sm text-base-content/50">${esc(emptyText)}</div>`;
  }
  return `<div class="overflow-x-auto rounded-xl border border-base-300">
    <table class="table bg-base-100">
      <thead><tr>${headers.map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead>
      <tbody>${rows.join("")}</tbody>
    </table>
  </div>`;
}

export interface PagerInput {
  basePath: string;
  /** 1-based 的目前頁；呼叫端負責夾在 1..pageCount。 */
  page: number;
  pageCount: number;
  /** 符合篩選條件的總筆數（不是本頁筆數）。 */
  total: number;
  perPage: number;
  /** 分頁連結要保留的篩選參數。 */
  params?: Record<string, string>;
}

function pagerHref(basePath: string, params: Record<string, string>, page: number): string {
  const search = new URLSearchParams(params);
  if (page > 1) search.set("page", String(page));
  else search.delete("page");
  const query = search.toString();
  return query ? `${basePath}?${query}` : basePath;
}

/**
 * 分頁列：左邊「共 N 筆 · 第 x / y 頁」，右邊第一頁／上一頁／下一頁／最後一頁。
 *
 * 邊界時不給連結（用 `<span>`），避免出現「點了沒反應」的按鈕。
 */
export function pager(input: PagerInput): string {
  const { basePath, page, pageCount, total, perPage, params = {} } = input;
  const pages = Math.max(1, pageCount);
  const current = Math.min(Math.max(1, page), pages);
  const link = (target: number, label: string): string =>
    current === target
      ? `<span class="btn btn-outline btn-sm opacity-40 cursor-not-allowed" aria-disabled="true">${esc(label)}</span>`
      : `<a class="btn btn-outline btn-sm" href="${esc(pagerHref(basePath, params, target))}">${esc(label)}</a>`;
  const next = current >= pages ? current : current + 1;
  const previous = current <= 1 ? 1 : current - 1;
  // 只有一頁時只留摘要：四個全部反灰的按鈕只是噪音。
  const nav =
    pages > 1
      ? `<div class="flex flex-wrap items-center gap-2">
      ${link(1, t("« 第一頁"))}
      ${link(previous, t("‹ 上一頁"))}
      ${link(next, t("下一頁 ›"))}
      ${link(pages, t("最後一頁 »"))}
    </div>`
      : "";
  return `<div class="mt-4 flex flex-wrap items-center justify-between gap-3 text-xs text-base-content/60">
    <div>
      ${esc(t("共"))} <span class="font-semibold text-base-content">${esc(total)}</span> ${esc(t("筆 ·\n      第"))} ${esc(current)} / ${esc(pages)} ${esc(t("頁（每頁"))} ${esc(perPage)} ${esc(t("筆）"))}
    </div>
    ${nav}
  </div>`;
}
