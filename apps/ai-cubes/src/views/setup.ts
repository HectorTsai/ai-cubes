import { esc, localeSwitcher, themeHead, themeToggle } from "./layout";
import { currentLocale, t } from "../i18n";

/**
 * setup 精靈：**0 → 1 → 2 → 3 → 4**。
 *
 * - 0 初始化：建庫（24 表）＋種貨架＋裝插槽定義＋官方 Skill／Assistant（畫面跑動畫）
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

/**
 * 每一步在「步驟列」上的樣子（`services/uno.ts` 的 `SETUP_CSS`）。
 *
 * `desc` 是**步驟列裡那一行小字**，不是正文：5 欄並排時一欄只有 126px 上下
 * （卡片 672 − 左右 40，除以 5），所以一律 ≤ 6 個全形字；更長的說明放 `blurb`
 * ——它排在 H1 底下、整張卡片寬，可以好好斷行。全部放進步驟列會變成一排螞蟻字。
 */
interface StepMeta {
  title: string;
  desc: string;
  /** H1 底下的一段說明；第 0 步沒有（那一步只有等待動畫）。 */
  blurb: string;
  icon: string;
}

/** heroicons 2.2.0 outline（24×24，`stroke="currentColor"`），只需要 path。 */
const ICON = {
  // circle-stack
  database:
    "M20.25 6.375c0 2.278-3.694 4.125-8.25 4.125S3.75 8.653 3.75 6.375m16.5 0c0-2.278-3.694-4.125-8.25-4.125S3.75 4.097 3.75 6.375m16.5 0v11.25c0 2.278-3.694 4.125-8.25 4.125s-8.25-1.847-8.25-4.125V6.375m16.5 0v3.75m-16.5-3.75v3.75m16.5 0v3.75C20.25 16.153 16.556 18 12 18s-8.25-1.847-8.25-4.125v-3.75m16.5 0c0 2.278-3.694 4.125-8.25 4.125s-8.25-1.847-8.25-4.125",
  // sparkles
  sparkles:
    "M9.813 15.904 9 18.75l-.813-2.846a4.5 4.5 0 0 0-3.09-3.09L2.25 12l2.846-.813a4.5 4.5 0 0 0 3.09-3.09L9 5.25l.813 2.846a4.5 4.5 0 0 0 3.09 3.09L15.75 12l-2.846.813a4.5 4.5 0 0 0-3.09 3.09ZM18.259 8.715 18 9.75l-.259-1.035a3.375 3.375 0 0 0-2.455-2.456L14.25 6l1.036-.259a3.375 3.375 0 0 0 2.455-2.456L18 2.25l.259 1.035a3.375 3.375 0 0 0 2.456 2.456L21.75 6l-1.035.259a3.375 3.375 0 0 0-2.456 2.456ZM16.894 20.567 16.5 21.75l-.394-1.183a2.25 2.25 0 0 0-1.423-1.423L13.5 18.75l1.183-.394a2.25 2.25 0 0 0 1.423-1.423l.394-1.183.394 1.183a2.25 2.25 0 0 0 1.423 1.423l1.183.394-1.183.394a2.25 2.25 0 0 0-1.423 1.423Z",
  // user
  user: "M15.75 6a3.75 3.75 0 1 1-7.5 0 3.75 3.75 0 0 1 7.5 0ZM4.501 20.118a7.5 7.5 0 0 1 14.998 0A17.933 17.933 0 0 1 12 21.75c-2.676 0-5.216-.584-7.499-1.632Z",
  // cloud-arrow-up
  uplink:
    "M12 16.5V9.75m0 0 3 3m-3-3-3 3M6.75 19.5a4.5 4.5 0 0 1-1.41-8.775 5.25 5.25 0 0 1 10.233-2.33 3 3 0 0 1 3.758 3.848A3.752 3.752 0 0 1 18 19.5H6.75Z",
  // rocket-launch
  rocket:
    "M15.59 14.37a6 6 0 0 1-5.84 7.38v-4.8m5.84-2.58a14.98 14.98 0 0 0 6.16-12.12A14.98 14.98 0 0 0 9.631 8.41m5.96 5.96a14.926 14.926 0 0 1-5.841 2.58m-.119-8.54a6 6 0 0 0-7.381 5.84h4.8m2.581-5.84a14.927 14.927 0 0 0-2.58 5.84m2.699 2.7c-.103.021-.207.041-.311.06a15.09 15.09 0 0 1-2.448-2.448 14.9 14.9 0 0 1 .06-.312m-2.24 2.39a4.493 4.493 0 0 0-1.757 4.306 4.493 4.493 0 0 0 4.306-1.758M16.5 9a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0Z",
} as const;

const STEPS: readonly StepMeta[] = [
  {
    title: "初始化",
    desc: "建庫與貨架",
    blurb: "",
    icon: ICON.database,
  },
  {
    title: "歡迎",
    desc: "端點名稱",
    blurb:
      "歡迎。這台機器人只屬於你：一個擁有者、一個資料庫、沒有其他租戶。先幫它取個名字。",
    icon: ICON.sparkles,
  },
  {
    title: "擁有者",
    desc: "帳號與密碼",
    blurb:
      "擁有者就是部署這台機器人的人。之後所有登入都用這組帳密（argon2id）；重跑這一步等於更新。",
    icon: ICON.user,
  },
  {
    title: "上線",
    desc: "申請元件",
    blurb:
      '這台機器人要向哪一台拿元件？填上線的網址就好，申請會在同一顆上線 Cube 上送出。' +
      '沒有上線也可以：按「略過」直接用貨架上的官方基本貨，之後到 <span class="font-mono">/bindings/upline</span> 再送。',
    icon: ICON.uplink,
  },
  {
    title: "完成",
    desc: "進入總覽",
    blurb: "按下面的按鈕即完成 setup 並自動登入。",
    icon: ICON.rocket,
  },
];

/**
 * 步驟列（`SETUP_CSS`）。
 *
 * 版型取自 HyperUI 的 Steps「Grouped with title and description, with highlighted
 * current step」（MIT）：每一格是一個圖示＋標題＋一行說明，當前那格上底色，
 * 左右各伸一個箭頭切角。狀態只用 class 標（`is-current`／`is-done`），不用
 * `:nth-child` 之類的順序選擇器 —— 步數以後若增減，這裡不必跟著算索引。
 *
 * `aria-current="step"` 只掛在當前那格；已走過的在標題前補一句 sr-only
 * 「已完成」，否則「走過」與「還沒到」只差一點顏色深浅，讀螢幕的人看不出來。
 */
function stepper(step: number): string {
  const items = STEPS.map((item, index) => {
    const classes =
      index === step ? "setup-step is-current" : index < step ? "setup-step is-done" : "setup-step";
    const flag = index === step ? ' aria-current="step"' : "";
    const done = index < step ? `<span class="setup-step-flag">${esc(t("已完成，"))}</span>` : "";
    return `<li class="${classes}"${flag}>
      <span class="setup-step-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="${item.icon}" /></svg></span>
      <span class="setup-step-text">
        <strong class="setup-step-title">${done}${esc(t(item.title))}</strong>
        <span class="setup-step-desc">${esc(t(item.desc))}</span>
      </span>
    </li>`;
  }).join("");
  return `<ol class="setup-steps">${items}</ol>`;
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
      return `<div class="flex flex-col items-center gap-4 py-2 text-center">
        <svg class="h-12 w-12 animate-spin text-primary" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <circle cx="12" cy="12" r="9" stroke="currentColor" stroke-opacity="0.2" stroke-width="3"></circle>
          <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" stroke-width="3" stroke-linecap="round"></path>
        </svg>
        <p class="text-sm text-base-content/60">${esc(t("正在建立資料庫、貨架與基本插槽……"))}</p>
        <form method="post" action="/setup/init" id="setup-init" class="w-full max-w-xs">
          <button class="btn btn-primary w-full" type="submit">${esc(t("開始初始化"))}</button>
        </form>
        <script>
          setTimeout(function () { document.getElementById("setup-init").requestSubmit(); }, 1200);
        </script>
      </div>`;
    case 1:
      return `<form method="post" action="/setup/step/1" class="grid gap-4">
        ${field(
          t("端點名稱"),
          `<input class="input input-bordered" name="siteName" required maxlength="60"
                  value="${esc(state.siteName)}" autofocus />`,
          t("顯示在頁首與瀏覽器標題"),
        )}
        <div class="flex">
          <button class="btn btn-primary" type="submit">${esc(t("下一步：擁有者"))}</button>
        </div>
      </form>`;
    case 2:
      return `<form method="post" action="/setup/step/2" id="setup-owner" class="grid gap-4">
        ${field(
          t("名稱"),
          `<input class="input input-bordered" name="displayName" required maxlength="40" autocomplete="name" />`,
        )}
        ${field(
          "Email",
          `<input class="input input-bordered" type="email" name="email" required
                  autocomplete="email" value="${esc(state.ownerEmail)}" />`,
        )}
        ${field(
          t("密碼"),
          `<input class="input input-bordered" type="password" name="password" required minlength="8"
                  autocomplete="new-password" />`,
          t("至少 8 個字元"),
        )}
        ${field(
          t("確認密碼"),
          `<input class="input input-bordered" type="password" name="passwordConfirm" required minlength="8"
                  autocomplete="new-password" />`,
          t("請再輸入一次，兩次必須相同"),
        )}
        <div class="flex">
          <button class="btn btn-primary" type="submit">${esc(t("下一步：上線"))}</button>
        </div>
      </form>
      <script>
        (function () {
          var form = document.getElementById("setup-owner");
          if (!form) return;
          var password = form.querySelector('input[name="password"]');
          var confirm = form.querySelector('input[name="passwordConfirm"]');
          if (!password || !confirm) return;
          function validate() {
            confirm.setCustomValidity(
              confirm.value !== "" && confirm.value !== password.value ? __t("兩次輸入的密碼不相同") : "",
            );
          }
          password.addEventListener("input", validate);
          confirm.addEventListener("input", validate);
          validate();
        })();
      </script>`;
    case 3:
      return `<form method="post" action="/setup/step/3" class="grid gap-4">
        ${state.notice ? `<div class="alert alert-info"><span>${esc(state.notice)}</span></div>` : ""}
        ${field(
          t("上線網址（根目錄）"),
          `<input class="input input-bordered" type="url" name="baseUrl"
                  value="${esc(state.baseUrl)}" placeholder="https://www.aicubes.net" />`,
          t("例如 https://www.aicubes.net（不要填 /api/marketplace）"),
        )}
        <div class="flex gap-2">
          <button class="btn btn-primary" type="submit">${esc(t("送出申請"))}</button>
          <button class="btn btn-ghost" type="submit" name="skip" value="1" formnovalidate>${esc(t("略過"))}</button>
        </div>
      </form>`;
    default:
      // v8.62：Setup 不再產生 API Key（金鑰是識別碼，真正的憑證是 App 的裝置私鑰）。
      // 完成後把擁有者導去「API Key」頁自己產生並配對 —— 那是刻意的動作。
      return `<form method="post" action="/setup/complete" class="grid gap-4">
        <div class="alert alert-info">
          <span>
            ${esc(t("接下來到總覽把六顆核心綁一綁就可以開始用：頭"))} <b>ai</b>${esc(t("、身體"))} <b>agent</b>${esc(t("、\n            左手"))} <b>embedding</b>${esc(t("、右手"))} <b>systemone</b>${esc(t("、左腳"))} <b>policy</b>${esc(t("、右腳"))} <b>schedule</b>${esc(t("。\n            沒綁的插槽會是灰的，少了它平台就不會執行。"))}
          </span>
        </div>
        <div class="alert alert-info">
          <span>
            ${esc(t("Setup 不再自動產生 API Key。完成後到「平台管理 → API Key」自己按「產生」，\n            再跟你的 App 後端配對 —— 在那之前這台機器人的"))} <code>/v1/*</code> ${esc(t("都是 404。"))}
          </span>
        </div>
        <div class="flex">
          <button class="btn btn-primary" type="submit">${esc(t("完成，進入總覽"))}</button>
        </div>
      </form>`;
  }
}

/**
 * 整頁。
 *
 * 只有一張卡：**步驟列 → 第幾步 → 標題 → 說明 →（錯誤）→ 表單**。標題與說明原本
 * 散在各步的表單第一行，統一搬到卡片抬頭（`blurb`），五步讀起來才是同一個節奏；
 * 表單裡只剩「要填什麼」。
 *
 * 紅色警語是平台契約（`docs/規劃書.md` §1.3：`/setup` 頁面務必加上紅色警告標語），
 * 文字不可改；這裡只是把 `text-base font-semibold` 的大紅塊收成一行小字，
 * 免得它比標題還搶眼 —— 它要一直在，但不是這一頁的主角。
 */
export function setupPage(state: SetupViewState, error?: string): string {
  const current = STEPS[state.step] ?? STEPS[0];
  // setup 進行中也有介面語言（cookie／Accept-Language 協商）；見 `i18n.ts`。
  const locale = currentLocale();
  return `<!doctype html>
<html lang="${esc(locale)}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${esc(t("初始化 · Ai-Cubes"))}</title>
  <script src="/assets/i18n/${esc(locale)}.js"></script>
  ${themeHead()}
  <!--uno-->
</head>
<body class="min-h-screen bg-base-200">
  <header class="sticky top-0 z-30 border-b border-base-300 bg-base-100">
    <div class="mx-auto flex w-full max-w-6xl items-center justify-between gap-2 px-4 py-3">
      <div class="flex items-center gap-2.5">
        <span class="grid h-9 w-9 place-items-center rounded-xl bg-primary-solid text-base font-black text-primary-content">A</span>
        <span class="text-base font-semibold tracking-tight">Ai-Cubes</span>
      </div>
      ${localeSwitcher()}
      ${themeToggle()}
    </div>
  </header>

  <div class="mx-auto w-full max-w-2xl px-4 py-10">
    <div class="alert alert-error items-center rounded-xl px-3.5 py-2.5 text-xs font-medium" role="alert">
      <span>${esc(t("⚠️ 請確保此服務尚未對公網暴露"))}</span>
    </div>

    <div class="card mt-4 border border-base-300 shadow-sm">
      <div class="card-body gap-6">
        ${stepper(state.step)}
        <div class="grid gap-1.5">
          <p class="setup-kicker">${esc(t("第"))} ${state.step + 1} ${esc(t("步，共"))} ${STEPS.length} ${esc(t("步"))}</p>
          <h1 class="text-xl font-semibold tracking-tight">${esc(t(current.title))}</h1>
          ${current.blurb ? `<p class="text-sm leading-relaxed text-base-content/60">${t(current.blurb)}</p>` : ""}
        </div>
        ${error ? `<div class="alert alert-error"><span>${esc(error)}</span></div>` : ""}
        ${stepBody(state)}
      </div>
    </div>

    <p class="mt-4 px-1 text-xs leading-relaxed text-base-content/45">
      ${esc(t("此頁僅在平台尚未初始化時可用；完成後會自動關閉。失敗會停下來並顯示原因，可以改完再送。"))}
    </p>
  </div>
</body>
</html>`;
}
