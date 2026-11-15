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
  const isActive = active === href;
  return `<a href="${href}" class="rounded-lg px-3 py-2 text-sm font-medium ${
    isActive ? "bg-primary text-primary-content" : "text-base-content/70 hover:bg-base-200"
  }">${esc(label)}</a>`;
}

function navigation(user: SessionUser | null, active: string): string {
  if (!user) {
    return `
      <nav class="hidden items-center gap-1 md:flex">
        ${navLink("/", "首頁", active)}
        ${navLink("/docs", "API 文件", active)}
      </nav>`;
  }
  if (user.role === "system_admin") {
    return `
      <nav class="hidden items-center gap-1 md:flex">
        ${navLink("/admin", "總覽", active)}
        ${navLink("/admin/users", "使用者", active)}
        ${navLink("/admin/cubes", "Cube 資源庫", active)}
        ${navLink("/admin/marketplace", "市集", active)}
        ${navLink("/admin/skills", "Skills", active)}
        ${navLink("/admin/bindings", "平台綁定", active)}
        ${navLink("/admin/ai", "AI 設定", active)}
        ${navLink("/admin/audit", "稽核", active)}
      </nav>`;
  }
  return `
    <nav class="hidden items-center gap-1 md:flex">
      ${navLink("/app", "總覽", active)}
      ${navLink("/app/keys", "API Keys", active)}
      ${navLink("/app/catalog", "Cube 目錄", active)}
      ${navLink("/app/bindings", "我的綁定", active)}
      ${navLink("/app/playground", "Playground", active)}
      ${navLink("/app/usage", "用量", active)}
    </nav>`;
}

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
  return `<!doctype html>
<html lang="zh-Hant" data-theme="aicubes">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${esc(title)} · Ai-Cubes</title>
  <link rel="stylesheet" href="/assets/app.css" />
  <link rel="icon" href="data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'><text y='.9em' font-size='90'>🧊</text></svg>" />
</head>
<body class="min-h-screen bg-base-200">
  <header class="border-b border-base-300 bg-base-100">
    <div class="navbar mx-auto max-w-6xl px-4">
      <div class="flex-1 items-center gap-3">
        <a href="${user ? (user.role === "system_admin" ? "/admin" : "/app") : "/"}" class="flex items-center gap-2">
          <span class="grid h-9 w-9 place-items-center rounded-xl bg-primary text-lg font-black text-primary-content">A</span>
          <span class="text-lg font-semibold tracking-tight">Ai-Cubes</span>
        </a>
        ${navigation(user, active)}
      </div>
      <div class="flex items-center gap-2">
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
      </div>
    </div>
  </header>
  <main class="mx-auto max-w-6xl px-4 py-6">
    ${flashBlock(flash)}
    ${content}
  </main>
  <footer class="mx-auto max-w-6xl px-4 pb-8 pt-4 text-xs text-base-content/50">
    Ai-Cubes · 萬物皆 Cube · Bun + Hono + SQLite
  </footer>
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
  return `<div class="card border border-base-300 bg-base-100 shadow-sm">
    <div class="card-body p-5">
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
  return `<div class="overflow-x-auto rounded-xl border border-base-300 bg-base-100">
    <table class="table">
      <thead><tr>${headers.map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead>
      <tbody>${rows.join("")}</tbody>
    </table>
  </div>`;
}
