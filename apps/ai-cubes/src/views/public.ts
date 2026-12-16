import type { PageModel, SessionUser } from "@aicubes/shared";
import { esc, layout, localeSwitcher, pageHeader, themeHead, themeToggle } from "./layout";
import { currentLocale, t } from "../i18n";
import { versionLabel } from "../version";

/** 想要自己部署一台的人從這裡下載。外部連結，固定放常數。 */
const REPO_URL = "https://github.com/HectorTsai/ai-cubes";

export function landingPage(): string {
  // 跟 `layout()` 同一個來源：`lang` 標的是這份文件實際的語言。
  const locale = currentLocale();
  return `<!doctype html>
<html lang="${esc(locale)}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${esc(t("Ai-Cubes · 自架的 AI Agent 機器人"))}</title>
  ${themeHead()}
  <!--uno-->
</head>
<body class="min-h-screen bg-base-200">
  <div class="mx-auto max-w-6xl px-4 py-10">
    <header class="flex items-center justify-between">
      <div class="flex items-center gap-2">
        <span class="grid h-10 w-10 place-items-center rounded-xl bg-primary-solid text-xl font-black text-primary-content">A</span>
        <span class="text-xl font-semibold">Ai-Cubes</span>
      </div>
      <div class="flex gap-2">
        ${localeSwitcher()}
        ${themeToggle()}
        <a class="btn btn-ghost btn-sm" href="/login">${esc(t("登入"))}</a>
      </div>
    </header>

    <section class="grid items-center gap-10 py-16 md:grid-cols-2">
      <div>
        <span class="badge badge-primary badge-outline">${esc(t("單機自架"))} · Bun + Hono + SQLite</span>
        <span class="badge badge-ghost badge-sm font-mono" data-app-version>${esc(versionLabel())}</span>
        <h1 class="mt-4 text-4xl font-semibold leading-tight tracking-tight md:text-5xl">
          ${esc(t("一台自架的"))}<br />${esc(t("AI Agent 機器人"))}
        </h1>
        <p class="mt-4 max-w-xl text-base text-base-content/70">
          ${esc(t("Ai-Cubes 是一台可以自己部署的 AI Agent 機器人。模型、Agent 策略、技能與資料庫都是可替換的 Cube；只有擁有者能登入控制台，取得 API Key 後透過 API 呼叫。"))}
        </p>
        <div class="mt-6 flex flex-wrap gap-3">
          <a class="btn btn-primary" href="/login">${esc(t("登入控制台"))}</a>
          <a class="btn btn-outline" href="${REPO_URL}" target="_blank" rel="noopener noreferrer">${esc(t("到 GitHub 下載部署"))}</a>
        </div>
        <p class="mt-3 text-xs text-base-content/50">${esc(t("單機自架 · 擁有者專屬 · 沒有公開註冊"))}</p>
      </div>
      <div class="grid gap-4">
        <div class="card border border-base-300 bg-base-100 shadow-sm">
          <div class="card-body">
            <div class="flex items-center justify-between">
              <h3 class="font-semibold">POST /v1/runs</h3>
              <span class="badge badge-success badge-sm">SSE</span>
            </div>
            <p class="text-sm text-base-content/60">${esc(t("呼叫這台機器人的 Agent：送出訊息，事件一條一條流回來。"))}</p>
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
        <h3 class="font-semibold">${esc(t("先驗身分"))}</h3>
        <p class="text-sm text-base-content/60">${esc(t("對外請求先驗 API Key 或短期權杖，再由 policy 插槽檢查；通過才簽發短效 JWT 交給內部區執行。"))}</p>
      </div></div>
      <div class="card border border-base-300 bg-base-100"><div class="card-body">
        <h3 class="font-semibold">${esc(t("內網執行"))}</h3>
        <p class="text-sm text-base-content/60">${esc(t("Agent 執行不對外開放，只接受平台簽發的短效 JWT；Cube 在 Worker 中隔離執行。"))}</p>
      </div></div>
      <div class="card border border-base-300 bg-base-100"><div class="card-body">
        <h3 class="font-semibold">${esc(t("萬物皆 Cube"))}</h3>
        <p class="text-sm text-base-content/60">${esc(t("AI、Agent、DB、Auth、Policy、Skill 都是可替換的版本化套件。"))}</p>
      </div></div>
    </section>

    <section class="card mb-10 border border-base-300 bg-base-100">
      <div class="card-body items-start gap-3 md:flex-row md:items-center md:justify-between">
        <div>
          <h2 class="text-lg font-semibold">${esc(t("想要自己的一台？"))}</h2>
          <p class="mt-1 max-w-2xl text-sm text-base-content/70">
            ${esc(t("原始碼在 GitHub：clone 下來、照部署文件起服務與 setup 精靈，就會拿到這台機器人自己的 API Key。沒有公開註冊，也不會有別人登入你的站台。"))}
          </p>
        </div>
        <a class="btn btn-primary btn-sm shrink-0" href="${REPO_URL}" target="_blank" rel="noopener noreferrer">${esc(t("到 GitHub 看原始碼"))}</a>
      </div>
    </section>
    <footer class="border-t border-base-300 pt-6 text-xs text-base-content/50">
      ${esc(t("Ai-Cubes · 萬物皆 Cube · Bun + Hono + UnoCSS + Alpine.js + SQLite"))} · <span class="font-mono">${esc(versionLabel())}</span>
    </footer>
  </div>
</body>
</html>`;
}

export function loginPage(error?: string): string {
  // 單機自架只有 setup 建立的那個擁有者帳號；這件事要寫在畫面上，否則使用者會
  // 以為自己「帳號打錯」或「忘了去註冊」。
  const localNote = t("\u003cp class=\"text-sm text-base-content/60\">單機自架：只有安裝時建立的擁有者帳號可以登入，沒有公開註冊。\u003c/p>");
  return layout({
    title: t("登入"),
    user: null,
    content: `
      <div class="mx-auto max-w-md">
        ${pageHeader(t("登入 Ai-Cubes"))}
        <form method="post" action="/login" class="card border border-base-300 bg-base-100">
          <div class="card-body gap-4">
            <label class="form-control"><span class="label-text">Email</span>
              <input class="input input-bordered" type="email" name="email" required autofocus />
            </label>
            <label class="form-control"><span class="label-text">${esc(t("密碼"))}</span>
              <input class="input input-bordered" type="password" name="password" required />
            </label>
            <button class="btn btn-primary" type="submit">${esc(t("登入"))}</button>
            ${localNote}
          </div>
        </form>
      </div>
    `,
    flash: error ? { error } : null,
  });
}

export function docsPage(user: SessionUser | null): string {
  const pageModel: PageModel = {
    path: "/docs",
    title: t("API 文件"),
    summary:
      t("公開 API 的用法：用機器人 API Key 換一張短期存取權杖，再呼叫 POST /v1/runs（SSE 串流或非串流）、GET /v1/models 與 POST /v1/slots/:slot/:method。"),
    facts: [
      t("POST /v1/token 用機器人 API Key 換一張短期權杖（預設 900 秒，可收窄 scopes）；權杖不能用來換權杖。"),
      t("建立執行是 POST /v1/runs，標頭帶 Authorization: Bearer sk_live_... 或那張短期權杖，事件有 run.started、message.delta、usage、run.completed、run.failed。"),
      t("加上 stream: false 會改回一次性 JSON，不串流。"),
      t("列出模型是 GET /v1/models；機器人 API Key 在「平台管理 → API Key」產生（/admin/keys），一支只顯示一次。"),
      t("**金鑰只放後端**：前端、手機、repo 裡都不要出現根金鑰，讓瀏覽器只拿短期權杖。"),
      t("每個請求都先經過 policy 插槽的政策檢查，再由平台依插槽綁定簽一張 60 秒單次 JWT 交給內部區執行。"),
      t("這個頁面是公開的，沒登入也看得到；右側助手只登入後才會出現。"),
    ],
  };
  return layout({
    title: t("API 文件"),
    user,
    active: "/docs",
    pageModel,
    content: `
      ${pageHeader(t("API 文件"), t("使用 API Key 呼叫平台提供的 Agent。"))}
      <div class="grid gap-5 lg:grid-cols-2">
        <div class="card border border-base-300 bg-base-100">
          <div class="card-body">
            <h2 class="font-semibold">${esc(t("建立執行（SSE）"))}</h2>
            <p class="mt-1 text-sm text-base-content/60">${esc(t("在開發者控制台建立 API Key 後，即可呼叫。"))}</p>
            <pre class="mt-3 overflow-x-auto rounded-lg bg-base-200 p-3 text-xs">curl -N http://localhost:7000/v1/runs \\
  -H "Authorization: Bearer sk_live_..." \\
  -H "Content-Type: application/json" \\
  -d '{"input":{"messages":[{"role":"user","content":"你好"}]}}'</pre>
            <p class="mt-3 text-sm text-base-content/60">${esc(t("事件："))}<code>run.started</code>${esc(t("、"))}<code>message.delta</code>${esc(t("、"))}<code>usage</code>${esc(t("、"))}<code>run.completed</code>${esc(t("、"))}<code>run.failed</code>${esc(t("。"))}</p>
          </div>
        </div>
        <div class="card border border-base-300 bg-base-100">
          <div class="card-body">
            <h2 class="font-semibold">${esc(t("換一張短期權杖"))}</h2>
            <p class="mt-1 text-sm text-base-content/60">
              ${esc(t("根金鑰留在後端；前端與手機只拿這張票（預設 900 秒，可用"))} <code>scopes</code> ${esc(t("收窄、"))}
              <code>ttl</code> ${esc(t("調整 60–3600 秒）。權杖洩漏只到到期為止，根金鑰一撤銷就全部失效。"))}
            </p>
            <pre class="mt-3 overflow-x-auto rounded-lg bg-base-200 p-3 text-xs">curl http://localhost:7000/v1/token \
  -H "Authorization: Bearer sk_live_..." \
  -H "Content-Type: application/json" \
  -d '{"scopes":["runs:create"],"ttl":900}'</pre>
            <p class="mt-3 text-sm text-base-content/60">
              ${esc(t("回應"))} <code>{ access_token, token_type, expires_in, scope }</code>${esc(t("；之後把它當 Bearer 用。"))}
            </p>
            <h2 class="mt-5 font-semibold">${esc(t("非串流模式"))}</h2>
            <p class="mt-1 text-sm text-base-content/60">${esc(t("加上"))} <code>"stream": false</code> ${esc(t("會回傳一次性 JSON。"))}</p>
            <pre class="mt-3 overflow-x-auto rounded-lg bg-base-200 p-3 text-xs">curl http://localhost:7000/v1/runs \\
  -H "Authorization: Bearer sk_live_..." \\
  -H "Content-Type: application/json" \\
  -d '{"stream":false,"input":{"messages":[{"role":"user","content":"你好"}]}}'</pre>
            <h2 class="mt-5 font-semibold">${esc(t("列出模型"))}</h2>
            <pre class="mt-3 overflow-x-auto rounded-lg bg-base-200 p-3 text-xs">curl http://localhost:7000/v1/models \\
  -H "Authorization: Bearer sk_live_..."</pre>
          </div>
        </div>
      </div>
      <div class="mt-5 rounded-xl border border-dashed border-base-300 bg-base-100 p-5 text-sm text-base-content/60">
        <p>${esc(t("每個請求都會先經過第一道稽核（政策插槽），再由平台解析這台機器人的插槽綁定，簽發 60 秒單次 JWT 交給內部區執行。"))}</p>
        <p class="mt-2">${esc(t("憑證有兩種："))}<strong>${esc(t("機器人 API Key"))}</strong>${esc(t("（"))}<code>sk_live_...</code>${esc(t("，永久、全權限，只放後端）與"))}<strong>${esc(t("存取權杖"))}</strong>${esc(t("（"))}<code>/v1/token</code> ${esc(t("換得，短期、可收窄）。兩者都走同一組"))} <code>/v1/*</code>${esc(t("。"))}</p>
      </div>
    `,
  });
}
