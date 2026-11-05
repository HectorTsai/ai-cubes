import { html, SafeHtml, raw } from "../html.ts";
import type { User } from "../auth.ts";
import { levelFromXp } from "../gamify.ts";
import type { Ctx } from "../router.ts";

export interface LayoutOptions {
  title: string;
  user: User | null;
  active?: string;
  body: SafeHtml;
  flash?: { ok?: string; err?: string };
}

export const BRAND = "LinguaLoop";

function navItem(href: string, label: string, icon: string, active?: string, key?: string) {
  const on = active === key ? " active" : "";
  return html`<a class="nav-link${on}" href="${href}"><span class="nav-icon">${icon}</span>${label}</a>`;
}

export function layout(opts: LayoutOptions): SafeHtml {
  const { title, user, active, body, flash } = opts;
  const lvl = user ? levelFromXp(user.xp) : null;

  return html`<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${title} · ${BRAND}</title>
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="stylesheet" href="/assets/app.css" />
  <link rel="icon" href="data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'><text y='.9em' font-size='90'>🌐</text></svg>" />
</head>
<body>
  <header class="app-header">
    <div class="header-inner">
      <a class="brand" href="/">
        <span class="brand-mark">🌐</span>
        <span class="brand-name">${BRAND}</span>
      </a>
      <nav class="nav">
        ${navItem("/", "首页", "🏠", active, "home")}
        ${navItem("/courses", "课程", "📚", active, "courses")}
        ${navItem("/learn", "学习", "🎯", active, "learn")}
        ${navItem("/dashboard", "进度", "📈", active, "dashboard")}
        ${navItem("/community", "社区", "💬", active, "community")}
      </nav>
      <div class="header-right">
        ${user
          ? html`<a class="xp-chip" href="/dashboard" title="经验值">
                <span class="xp-lvl">Lv.${lvl!.level}</span>
                <span class="xp-bar"><span style="width:${lvl!.progress}%"></span></span>
                <span class="xp-num">${user.xp} XP</span>
              </a>
              <a class="user-chip" href="/me">
                <span class="avatar">${user.avatar || "🙂"}</span>
                <span class="uname">${user.username}</span>
              </a>`
          : html`<a class="btn btn-ghost" href="/login">登录</a>
              <a class="btn btn-primary" href="/register">免费注册</a>`}
      </div>
    </div>
  </header>

  ${flash?.ok ? html`<div class="flash ok">✅ ${flash.ok}</div>` : null}
  ${flash?.err ? html`<div class="flash err">⚠️ ${flash.err}</div>` : null}

  <main class="page">${body}</main>

  <footer class="app-footer">
    <div class="footer-inner">
      <span>🌐 ${BRAND} · 沉浸式多语种学习平台</span>
      <span class="muted">英语 · 日语 · 韩语 · 西班牙语 · 法语</span>
    </div>
  </footer>

  <script src="/assets/app.js" defer></script>
</body>
</html>`;
}

/** 便捷渲染：自动带上当前用户与来自查询串的提示信息。 */
export function renderPage(
  ctx: Ctx,
  opts: { title: string; active?: string; body: SafeHtml },
): SafeHtml {
  return layout({
    title: opts.title,
    user: ctx.user,
    active: opts.active,
    body: opts.body,
    flash: {
      ok: ctx.query.get("ok") ?? undefined,
      err: ctx.query.get("err") ?? undefined,
    },
  });
}

/** 404 / 错误页。 */
export function errorPage(status: number, message: string, user: User | null): SafeHtml {
  return layout({
    title: `${status}`,
    user,
    body: html`<section class="container empty-state">
      <div class="empty-emoji">${status === 404 ? "🧭" : "🛠️"}</div>
      <h1>${status}</h1>
      <p class="muted">${message}</p>
      <a class="btn btn-primary" href="/">返回首页</a>
    </section>`,
  });
}

export { raw };
