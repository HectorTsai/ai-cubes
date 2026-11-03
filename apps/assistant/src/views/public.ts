import type { SessionUser } from "@cubeforge/shared";
import { esc, layout, pageHeader } from "./layout";

export function landingPage(): string {
  return `<!doctype html>
<html lang="zh-Hant" data-theme="cubeforge">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>CubeForge · 開發者的 AI Agent 平台</title>
  <link rel="stylesheet" href="/assets/app.css" />
</head>
<body class="min-h-screen bg-base-200">
  <div class="mx-auto max-w-6xl px-4 py-10">
    <header class="flex items-center justify-between">
      <div class="flex items-center gap-2">
        <span class="grid h-10 w-10 place-items-center rounded-xl bg-primary text-xl font-black text-primary-content">C</span>
        <span class="text-xl font-semibold">CubeForge</span>
      </div>
      <div class="flex gap-2">
        <a class="btn btn-ghost btn-sm" href="/login">登入</a>
        <a class="btn btn-primary btn-sm" href="/register">免費註冊</a>
      </div>
    </header>

    <section class="grid items-center gap-10 py-16 md:grid-cols-2">
      <div>
        <span class="badge badge-primary badge-outline">Bun + Hono + SQLite</span>
        <h1 class="mt-4 text-4xl font-semibold leading-tight tracking-tight md:text-5xl">
          把 AI Agent<br />當成積木來組裝
        </h1>
        <p class="mt-4 max-w-xl text-base text-base-content/70">
          CubeForge 讓開發者只要註冊、取得 API Key，就能呼叫平台提供的 Agent。
          模型、Agent 策略、技能與資料庫都是可替換的 Cube，由管理員在後台自由選用。
        </p>
        <div class="mt-6 flex flex-wrap gap-3">
          <a class="btn btn-primary" href="/register">建立工作區</a>
          <a class="btn btn-outline" href="/login">登入控制台</a>
        </div>
        <p class="mt-3 text-xs text-base-content/50">開放註冊 · 立即取得 API Key · 內建 OpenAI 相容 AI Cube</p>
      </div>
      <div class="grid gap-4">
        <div class="card border border-base-300 bg-base-100 shadow-sm">
          <div class="card-body">
            <div class="flex items-center justify-between">
              <h3 class="font-semibold">ai-cube</h3>
              <span class="badge badge-success badge-sm">published</span>
            </div>
            <p class="text-sm text-base-content/60">OpenAI 相容端點，可換模型、換供應商，不用改程式。</p>
            <pre class="mt-2 overflow-x-auto rounded-lg bg-base-200 p-3 text-xs">POST /v1/runs
Authorization: Bearer sk_live_...
Accept: text/event-stream</pre>
          </div>
        </div>
        <div class="grid grid-cols-2 gap-4">
          <div class="card border border-base-300 bg-base-100">
            <div class="card-body p-4">
              <div class="text-xs text-base-content/50">agent-cube</div>
              <div class="mt-1 font-medium">ReAct</div>
            </div>
          </div>
          <div class="card border border-base-300 bg-base-100">
            <div class="card-body p-4">
              <div class="text-xs text-base-content/50">db-cube</div>
              <div class="mt-1 font-medium">SQLite</div>
            </div>
          </div>
        </div>
      </div>
    </section>

    <section class="grid gap-4 pb-16 md:grid-cols-3">
      <div class="card border border-base-300 bg-base-100"><div class="card-body">
        <h3 class="font-semibold">第一道稽核</h3>
        <p class="text-sm text-base-content/60">所有公開請求先經 Assistant 的身分、配額與內容政策檢查，通過才簽發短效 JWT。</p>
      </div></div>
      <div class="card border border-base-300 bg-base-100"><div class="card-body">
        <h3 class="font-semibold">內網執行</h3>
        <p class="text-sm text-base-content/60">Agent 不對外開放，只接受 Assistant 的 JWT；Cube 在 Worker 中隔離執行。</p>
      </div></div>
      <div class="card border border-base-300 bg-base-100"><div class="card-body">
        <h3 class="font-semibold">萬物皆 Cube</h3>
        <p class="text-sm text-base-content/60">AI、Agent、DB、Auth、Policy、Skill 都是可替換的版本化套件。</p>
      </div></div>
    </section>
    <footer class="border-t border-base-300 pt-6 text-xs text-base-content/50">
      CubeForge · 萬物皆 Cube · Bun + Hono + Tailwind + DaisyUI + SQLite
    </footer>
  </div>
</body>
</html>`;
}

export function setupPage(input: {
  defaults: { baseUrl: string; model: string };
  error?: string;
}): string {
  return layout({
    title: "初始化平台",
    user: null,
    content: `
      ${pageHeader("初始化平台", "第一次啟動需要建立系統管理員，並安裝官方預設 Cube。")}
      <div class="grid gap-5 lg:grid-cols-3">
        <form method="post" action="/setup" class="card border border-base-300 bg-base-100 lg:col-span-2">
          <div class="card-body gap-4">
            <h2 class="text-lg font-semibold">1. 系統管理員</h2>
            <label class="form-control"><span class="label-text">名稱</span>
              <input class="input input-bordered" name="displayName" required minlength="2" maxlength="60" placeholder="Platform Admin" />
            </label>
            <label class="form-control"><span class="label-text">Email</span>
              <input class="input input-bordered" type="email" name="email" required placeholder="admin@example.com" />
            </label>
            <label class="form-control"><span class="label-text">密碼（至少 8 碼）</span>
              <input class="input input-bordered" type="password" name="password" required minlength="8" placeholder="••••••••" />
            </label>

            <div class="divider"></div>
            <h2 class="text-lg font-semibold">2. 官方 AI Cube</h2>
            <label class="form-control"><span class="label-text">OpenAI 相容 Base URL</span>
              <input class="input input-bordered" name="openaiBaseUrl" required value="${esc(input.defaults.baseUrl)}" />
            </label>
            <label class="form-control"><span class="label-text">Model</span>
              <input class="input input-bordered" name="openaiModel" required value="${esc(input.defaults.model)}" />
            </label>
            <label class="form-control"><span class="label-text">API Key（可留空，之後在 AI 設定補上）</span>
              <input class="input input-bordered" type="password" name="openaiApiKey" placeholder="sk-..." />
            </label>
            <div class="alert alert-info text-sm">
              <span>系統會自動安裝：db-sqlite、auth-local、agent-react、skill-general、policy-basic，並建立平台綁定。</span>
            </div>
            <button class="btn btn-primary" type="submit">完成初始化並登入</button>
          </div>
        </form>
        <div class="card h-fit border border-base-300 bg-base-100">
          <div class="card-body text-sm text-base-content/70">
            <h3 class="font-semibold text-base-content">初始化會做什麼？</h3>
            <ul class="list-disc space-y-2 pl-4">
              <li>建立 System SQLite 與遷移</li>
              <li>產生 Ed25519 JWT 金鑰與 master key</li>
              <li>匯入並發布六個官方 Cube</li>
              <li>建立平台插槽綁定</li>
              <li>建立管理員 session</li>
            </ul>
          </div>
        </div>
      </div>
    `,
    flash: input.error ? { error: input.error } : null,
  });
}

export function loginPage(error?: string): string {
  return layout({
    title: "登入",
    user: null,
    content: `
      <div class="mx-auto max-w-md">
        ${pageHeader("登入 CubeForge")}
        <form method="post" action="/login" class="card border border-base-300 bg-base-100">
          <div class="card-body gap-4">
            <label class="form-control"><span class="label-text">Email</span>
              <input class="input input-bordered" type="email" name="email" required autofocus />
            </label>
            <label class="form-control"><span class="label-text">密碼</span>
              <input class="input input-bordered" type="password" name="password" required />
            </label>
            <button class="btn btn-primary" type="submit">登入</button>
            <p class="text-sm text-base-content/60">還沒有帳號？<a class="link link-primary" href="/register">免費註冊</a></p>
          </div>
        </form>
      </div>
    `,
    flash: error ? { error } : null,
  });
}

export function registerPage(error?: string): string {
  return layout({
    title: "註冊開發者",
    user: null,
    content: `
      <div class="mx-auto max-w-md">
        ${pageHeader("註冊開發者", "註冊後會自動建立你的工作區與 API Key 管理權限。")}
        <form method="post" action="/register" class="card border border-base-300 bg-base-100">
          <div class="card-body gap-4">
            <label class="form-control"><span class="label-text">名稱</span>
              <input class="input input-bordered" name="displayName" required minlength="2" maxlength="60" autofocus />
            </label>
            <label class="form-control"><span class="label-text">Email</span>
              <input class="input input-bordered" type="email" name="email" required />
            </label>
            <label class="form-control"><span class="label-text">密碼（至少 8 碼）</span>
              <input class="input input-bordered" type="password" name="password" required minlength="8" />
            </label>
            <button class="btn btn-primary" type="submit">建立帳號</button>
            <p class="text-sm text-base-content/60">已經有帳號？<a class="link link-primary" href="/login">登入</a></p>
          </div>
        </form>
      </div>
    `,
    flash: error ? { error } : null,
  });
}

export function docsPage(user: SessionUser | null): string {
  return layout({
    title: "API 文件",
    user,
    active: "/docs",
    content: `
      ${pageHeader("API 文件", "使用 API Key 呼叫平台提供的 Agent。")}
      <div class="grid gap-5 lg:grid-cols-2">
        <div class="card border border-base-300 bg-base-100">
          <div class="card-body">
            <h2 class="font-semibold">建立執行（SSE）</h2>
            <p class="mt-1 text-sm text-base-content/60">在開發者控制台建立 API Key 後，即可呼叫。</p>
            <pre class="mt-3 overflow-x-auto rounded-lg bg-base-200 p-3 text-xs">curl -N http://localhost:8787/v1/runs \\
  -H "Authorization: Bearer sk_live_..." \\
  -H "Content-Type: application/json" \\
  -d '{"input":{"messages":[{"role":"user","content":"你好"}]}}'</pre>
            <p class="mt-3 text-sm text-base-content/60">事件：<code>run.started</code>、<code>message.delta</code>、<code>usage</code>、<code>run.completed</code>、<code>run.failed</code>。</p>
          </div>
        </div>
        <div class="card border border-base-300 bg-base-100">
          <div class="card-body">
            <h2 class="font-semibold">非串流模式</h2>
            <p class="mt-1 text-sm text-base-content/60">加上 <code>"stream": false</code> 會回傳一次性 JSON。</p>
            <pre class="mt-3 overflow-x-auto rounded-lg bg-base-200 p-3 text-xs">curl http://localhost:8787/v1/runs \\
  -H "Authorization: Bearer sk_live_..." \\
  -H "Content-Type: application/json" \\
  -d '{"stream":false,"input":{"messages":[{"role":"user","content":"你好"}]}}'</pre>
            <h2 class="mt-5 font-semibold">列出模型</h2>
            <pre class="mt-3 overflow-x-auto rounded-lg bg-base-200 p-3 text-xs">curl http://localhost:8787/v1/models \\
  -H "Authorization: Bearer sk_live_..."</pre>
          </div>
        </div>
      </div>
      <div class="mt-5 rounded-xl border border-dashed border-base-300 bg-base-100 p-5 text-sm text-base-content/60">
        <p>每個請求都會先經過第一道稽核（Policy Cube），再由 Assistant 解析目前工作區的 Agent / AI / Skill 綁定，簽發 60 秒單次 JWT 交給內網 Agent 執行。</p>
      </div>
    `,
  });
}
