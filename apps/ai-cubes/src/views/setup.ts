import { esc, themeHead, themeToggle } from "./layout";

/**
 * setup 精靈：**0 → 1 → 2 → 3 → 4**（`docs/規格草案-系統資料庫.md` §6）。
 *
 * - 0 初始化：建庫（21 表）＋種貨架＋裝插槽定義＋官方 Skill／Assistant（畫面跑動畫）
 * - 1 歡迎＋端點名稱
 * - 2 擁有者（email ＋ 密碼；重跑＝更新）
 * - 3 去申請上線（可略過，之後到 `/bindings/upline` 重送）
 * - 4 完成：告知接下來要綁六顆，按完成即自動登入 `/`
 *
 * 只種不綁：六顆核心一律由擁有者自己在 `/overview` 綁（唯一例外是 `upline`，
 * 第 3 步的「申請」本身就是那個動作）。
 */
export interface SetupViewState {
  step: number;
  siteName: string;
  ownerEmail: string;
  baseUrl: string;
  /** 第 3 步上一次申請的結果（`pending`／`approved`／錯誤訊息）。 */
  notice?: string;
}

const STEPS = ["初始化", "歡迎", "擁有者", "上線", "完成"] as const;

function stepper(step: number): string {
  return `<ol class="steps steps-horizontal w-full text-xs">
    ${STEPS.map(
      (label, index) => `<li class="step ${index <= step ? "step-primary" : ""}">${esc(label)}</li>`,
    ).join("")}
  </ol>`;
}

function field(
  label: string,
  input: string,
  hint = "",
): string {
  return `<label class="form-control">
      <span class="label-text mb-1">${esc(label)}</span>
      ${input}
      ${hint ? `<span class="mt-1 text-xs text-base-content/50">${esc(hint)}</span>` : ""}
    </label>`;
}

function stepBody(state: SetupViewState): string {
  switch (state.step) {
    case 0:
      return `<div class="flex flex-col items-center gap-4 py-6">
        <svg class="h-16 w-16 animate-spin text-primary" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <circle cx="12" cy="12" r="9" stroke="currentColor" stroke-opacity="0.2" stroke-width="3"></circle>
          <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" stroke-width="3" stroke-linecap="round"></path>
        </svg>
        <p class="text-sm text-base-content/70">正在建立資料庫、貨架與基本插槽……</p>
        <form method="post" action="/setup/init" id="setup-init" class="w-full max-w-xs">
          <button class="btn btn-primary w-full" type="submit">開始初始化</button>
        </form>
        <script>
          setTimeout(function () { document.getElementById("setup-init").requestSubmit(); }, 1200);
        </script>
      </div>`;
    case 1:
      return `<form method="post" action="/setup/step/1" class="grid gap-4">
        <p class="text-sm text-base-content/70">
          歡迎。這台機器人只屬於你：一個擁有者、一個資料庫、沒有其他租戶。
          先幫它取個名字。
        </p>
        ${field(
          "端點名稱",
          `<input class="input input-bordered" name="siteName" required maxlength="60"
                  value="${esc(state.siteName)}" autofocus />`,
          "顯示在頁首與瀏覽器標題",
        )}
        <button class="btn btn-primary" type="submit">下一步：擁有者</button>
      </form>`;
    case 2:
      return `<form method="post" action="/setup/step/2" class="grid gap-4">
        <p class="text-sm text-base-content/70">
          擁有者就是部署這台機器人的人。之後所有登入都用這組帳密（argon2id）；
          重跑這一步等於更新。
        </p>
        ${field(
          "名稱",
          `<input class="input input-bordered" name="displayName" required maxlength="40" autocomplete="name" />`,
        )}
        ${field(
          "Email",
          `<input class="input input-bordered" type="email" name="email" required
                  autocomplete="email" value="${esc(state.ownerEmail)}" />`,
        )}
        ${field(
          "密碼",
          `<input class="input input-bordered" type="password" name="password" required minlength="8"
                  autocomplete="new-password" />`,
          "至少 8 個字元",
        )}
        <button class="btn btn-primary" type="submit">下一步：上線</button>
      </form>`;
    case 3:
      return `<form method="post" action="/setup/step/3" class="grid gap-4">
        <p class="text-sm text-base-content/70">
          這台機器人要向哪一台拿元件？填上線的網址就好，申請會在同一顆上線 Cube 上送出。
          沒有上線也可以：按「略過」直接用貨架上的官方基本貨，之後到
          <span class="font-mono">/bindings/upline</span> 再送。
        </p>
        ${state.notice ? `<div class="alert alert-info"><span>${esc(state.notice)}</span></div>` : ""}
        ${field(
          "上線網址（根目錄）",
          `<input class="input input-bordered" type="url" name="baseUrl"
                  value="${esc(state.baseUrl)}" placeholder="https://www.aicubes.net" />`,
          "例如 https://www.aicubes.net（不要填 /api/marketplace）",
        )}
        <div class="flex gap-2">
          <button class="btn btn-primary" type="submit">送出申請</button>
          <button class="btn btn-ghost" type="submit" name="skip" value="1" formnovalidate>略過</button>
        </div>
      </form>`;
    default:
      return `<form method="post" action="/setup/complete" class="grid gap-4">
        <div class="alert alert-info">
          <span>
            接下來到總覽把六顆核心綁一綁就可以開始用：頭 <b>ai</b>、身體 <b>agent</b>、
            左手 <b>embedding</b>、右手 <b>systemone</b>、左腳 <b>policy</b>、右腳 <b>schedule</b>。
            沒綁的插槽會是灰的，少了它平台就不會執行。
          </span>
        </div>
        <p class="text-sm text-base-content/70">
          按下面的按鈕即完成 setup 並自動登入。
        </p>
        <button class="btn btn-primary" type="submit">完成，進入總覽</button>
      </form>`;
  }
}

export function setupPage(state: SetupViewState, error?: string): string {
  return `<!doctype html>
<html lang="zh-Hant">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>初始化 · Ai-Cubes</title>
  ${themeHead()}
  <!--uno-->
</head>
<body class="min-h-screen bg-base-200">
  <div class="mx-auto max-w-2xl px-4 py-12">
    <div class="mb-6 flex items-center justify-between gap-2">
      <div class="flex items-center gap-2">
        <span class="grid h-10 w-10 place-items-center rounded-xl bg-primary-solid text-xl font-black text-primary-content">A</span>
        <span class="text-xl font-semibold">Ai-Cubes</span>
      </div>
      ${themeToggle()}
    </div>

    <div class="alert alert-error mb-6" role="alert">
      <span class="text-base font-semibold">⚠️ 請確保此服務尚未對公網暴露</span>
    </div>

    <div class="card border border-base-300 bg-base-100 shadow-sm">
      <div class="card-body gap-5">
        ${stepper(state.step)}
        <div>
          <h1 class="text-2xl font-semibold">${esc(STEPS[state.step] ?? STEPS[0])}</h1>
        </div>
        ${error ? `<div class="alert alert-error"><span>${esc(error)}</span></div>` : ""}
        ${stepBody(state)}
      </div>
    </div>

    <p class="mt-4 text-xs text-base-content/50">
      此頁僅在平台尚未初始化時可用；完成後會自動關閉。失敗會停下來並顯示原因，可以改完再送。
    </p>
  </div>
</body>
</html>`;
}
