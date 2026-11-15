import type { SessionUser } from "@aicubes/shared";

export function esc(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function badge(text: string, kind: "success" | "warning" | "error" | "neutral" | "primary" = "neutral"): string {
  return `<span class="badge badge-${kind} badge-sm">${esc(text)}</span>`;
}

export function flashBlock(flash?: { ok?: string; error?: string } | null): string {
  if (!flash) return "";
  if (flash.error) {
    return `<div class="alert alert-error mb-4"><span>${esc(flash.error)}</span></div>`;
  }
  if (flash.ok) {
    return `<div class="alert alert-success mb-4"><span>${esc(flash.ok)}</span></div>`;
  }
  return "";
}

function navLink(href: string, label: string, active: string): string {
  return `<a href="${href}" class="${active === href ? "nav-link-active" : "nav-link"}">${esc(label)}</a>`;
}

function navGroup(title: string, links: string): string {
  return `<div class="mb-4">
    <div class="mb-1 px-3 text-[11px] font-semibold uppercase tracking-wider text-base-content/40">${esc(title)}</div>
    <div class="space-y-0.5">${links}</div>
  </div>`;
}

/** 左側主選單（規劃書 §5.3）。 */
function navigation(user: SessionUser | null, active: string): string {
  if (!user) {
    return navGroup("選單", `${navLink("/", "首頁", active)}${navLink("/docs", "API 文件", active)}`);
  }
  if (user.role === "system_admin") {
    const workspaceLinks =
      user.id === "system"
        ? ""
        : navGroup(
            "我的工作區",
            `${navLink("/app/keys", "API Keys", active)}${navLink("/app/usage", "用量", active)}`,
          );
    return (
      navGroup(
        "平台管理",
        [
          navLink("/admin", "總覽", active),
          navLink("/admin/users", "使用者", active),
          navLink("/admin/cubes", "Cube 資源庫", active),
          navLink("/admin/marketplace", "市集", active),
          navLink("/admin/skills", "Skills", active),
          navLink("/admin/assistants", "Assistant", active),
          navLink("/admin/bindings", "平台綁定", active),
          navLink("/admin/ai", "AI 設定", active),
          navLink("/admin/audit", "稽核", active),
          navLink("/admin/settings", "系統設定", active),
        ].join(""),
      ) + workspaceLinks
    );
  }
  return navGroup(
    "我的工作區",
    [
      navLink("/app", "總覽", active),
      navLink("/app/keys", "API Keys", active),
      navLink("/app/catalog", "Cube 目錄", active),
      navLink("/app/bindings", "我的綁定", active),
      navLink("/app/playground", "Playground", active),
      navLink("/app/usage", "用量", active),
      navLink("/app/audit", "稽核", active),
    ].join(""),
  );
}

/**
 * 右側 AI 對話抽屜（規劃書 §5.3）。
 * 依目前頁面路徑由後端解析助手（精確頁面 → `*` → 內建預設）。
 */
function chatPanel(user: SessionUser | null): string {
  if (!user || user.id === "system") return "";
  return `
    <aside class="shell-chat translate-x-full transition-transform duration-200"
      :class="chatOpen ? 'translate-x-0' : 'translate-x-full'"
      x-data="chatWidget()">
      <div class="flex items-center justify-between border-b border-base-300 px-4 py-3">
        <div>
          <div class="text-sm font-semibold">AI 對話</div>
          <div class="text-[11px] text-base-content/50" x-text="assistant || '這個頁面的助手'"></div>
        </div>
        <button type="button" class="btn btn-ghost btn-xs" @click="chatOpen = false" aria-label="關閉對話">✕</button>
      </div>
      <div class="flex-1 space-y-3 overflow-y-auto px-4 py-4 text-sm" x-ref="log">
        <div class="rounded-lg bg-base-200 p-3 text-xs text-base-content/60">
          你好，我是這個頁面的助手。有操作或設定上的問題都可以問我。
        </div>
        <template x-for="(message, index) in messages" :key="index">
          <div class="rounded-lg p-3"
            :class="message.role === 'user' ? 'ml-6 bg-primary text-primary-content' : 'mr-6 bg-base-200'"
            x-text="message.content"></div>
        </template>
      </div>
      <form class="border-t border-base-300 p-3" @submit.prevent="send()">
        <div class="flex items-end gap-2">
          <textarea class="textarea textarea-bordered textarea-sm h-20 flex-1" x-model="input"
            @keydown.enter.prevent="send()" placeholder="輸入訊息…（Enter 送出）" maxlength="4000"></textarea>
          <button class="btn btn-primary btn-sm" type="submit" :disabled="busy">送出</button>
        </div>
        <div class="mt-1 text-[11px] text-base-content/40" x-text="meta"></div>
      </form>
    </aside>`;
}

/** Alpine 元件：串流對話（SSE）。 */
const ALPINE_BOOT = `
  <script>
    document.addEventListener('alpine:init', function () {
      Alpine.data('chatWidget', function () {
        return {
          messages: [],
          input: '',
          busy: false,
          meta: '',
          assistant: '',
          async send() {
            const text = (this.input || '').trim();
            if (!text || this.busy) return;
            this.input = '';
            this.busy = true;
            this.meta = '';
            this.messages.push({ role: 'user', content: text });
            const answer = { role: 'assistant', content: '' };
            this.messages.push(answer);
            this.scroll();

            try {
              const res = await fetch('/app/chat', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({
                  page: window.location.pathname,
                  input: { messages: this.messages.filter(function (m) { return m.content; }).slice(-20) },
                  stream: true
                })
              });
              if (!res.ok) {
                let detail = 'HTTP ' + res.status;
                try { const body = await res.json(); detail = body.message || body.error?.message || detail; } catch (e) {}
                answer.content = '錯誤：' + detail;
                return;
              }
              const reader = res.body.getReader();
              const decoder = new TextDecoder();
              let buffer = '';
              while (true) {
                const read = await reader.read();
                if (read.done) break;
                buffer += decoder.decode(read.value, { stream: true });
                const parts = buffer.split('\\n\\n');
                buffer = parts.pop();
                for (const part of parts) {
                  const line = part.split('\\n').find(function (row) { return row.startsWith('data:'); });
                  if (!line) continue;
                  let data;
                  try { data = JSON.parse(line.slice(5).trim()); } catch (e) { continue; }
                  if (data.type === 'run.started') this.assistant = data.assistant || data.agent || '';
                  else if (data.type === 'message.delta') { answer.content += data.delta; this.scroll(); }
                  else if (data.type === 'usage') this.meta = 'tokens ' + data.promptTokens + ' / ' + data.completionTokens;
                  else if (data.type === 'run.failed') this.meta = data.code || '執行失敗';
                }
              }
            } catch (error) {
              answer.content = answer.content || ('錯誤：' + error.message);
            } finally {
              this.busy = false;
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

export function layout(input: {
  title: string;
  user: SessionUser | null;
  active?: string;
  content: string;
  flash?: { ok?: string; error?: string } | null;
}): string {
  const { title, user, active = "", content, flash } = input;
  const roleLabel =
    user?.role === "system_admin" ? "系統管理員" : user?.role === "developer" ? "開發者" : "訪客";
  const hasChat = Boolean(user && user.id !== "system");
  return `<!doctype html>
<html lang="zh-Hant">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${esc(title)} · Ai-Cubes</title>
  <!--uno-->
  <link rel="icon" href="data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'><text y='.9em' font-size='90'>🧊</text></svg>" />
  <script defer src="/assets/alpine.js"></script>
</head>
<body class="min-h-screen" x-data="{ sidebarOpen: false, chatOpen: false }">

  <aside class="shell-sidebar -translate-x-full transition-transform duration-200 lg:translate-x-0"
    :class="sidebarOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'">
    <div class="mb-5 flex items-center gap-2 px-2">
      <a href="${user ? (user.role === "system_admin" ? "/admin" : "/app") : "/"}" class="flex items-center gap-2">
        <span class="grid h-9 w-9 place-items-center rounded-xl bg-primary text-lg font-black text-white">A</span>
        <span class="text-lg font-semibold tracking-tight">Ai-Cubes</span>
      </a>
    </div>
    <nav>${navigation(user, active)}</nav>
  </aside>

  <div class="fixed inset-0 z-40 bg-black/40 lg:hidden" x-show="sidebarOpen" x-cloak
    @click="sidebarOpen = false"></div>

  <div class="min-h-screen transition-[padding] duration-200 lg:pl-60"
    :class="chatOpen ? 'lg:pr-[22rem]' : ''">
    <header class="sticky top-0 z-30 border-b border-base-300 bg-base-100">
      <div class="mx-auto flex max-w-6xl items-center gap-3 px-4 py-3">
        <button type="button" class="btn btn-ghost btn-sm lg:hidden" @click="sidebarOpen = true" aria-label="開啟選單">☰</button>
        <div class="flex-1"></div>
        ${
          user
            ? `<div class="hidden text-right text-xs leading-4 sm:block">
                 <div class="font-medium">${esc(user.displayName)}</div>
                 <div class="text-base-content/60">${esc(roleLabel)}</div>
               </div>
               <form method="post" action="/logout"><button class="btn btn-ghost btn-sm" type="submit">登出</button></form>`
            : `<a class="btn btn-ghost btn-sm" href="/login">登入</a>
               <a class="btn btn-primary btn-sm" href="/register">註冊</a>`
        }
        ${
          hasChat
            ? `<button type="button" class="btn btn-outline btn-sm" @click="chatOpen = !chatOpen" aria-label="開啟 AI 對話">💬 對話</button>`
            : ""
        }
      </div>
    </header>
    <main class="mx-auto max-w-6xl px-4 py-6">
      ${flashBlock(flash)}
      ${content}
    </main>
    <footer class="mx-auto max-w-6xl px-4 pb-8 pt-4 text-xs text-base-content/50">
      Ai-Cubes · 萬物皆 Cube · Bun + Hono + SQLite
    </footer>
  </div>

  ${chatPanel(user)}
  ${hasChat ? ALPINE_BOOT : ""}
</body>
</html>`;
}

export function pageHeader(title: string, description?: string, actions?: string): string {
  return `<div class="mb-5 flex flex-wrap items-end justify-between gap-3">
    <div>
      <h1 class="text-2xl font-semibold tracking-tight">${esc(title)}</h1>
      ${description ? `<p class="mt-1 text-sm text-base-content/60">${esc(description)}</p>` : ""}
    </div>
    ${actions ? `<div class="flex gap-2">${actions}</div>` : ""}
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

export function table(headers: string[], rows: string[], emptyText = "目前沒有資料"): string {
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
