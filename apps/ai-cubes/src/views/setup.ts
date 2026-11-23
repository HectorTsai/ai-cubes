import { esc, themeHead, themeToggle } from "./layout";

/** 初次啟動的精靈頁；只在資料庫為空時顯示。 */
export function setupPage(error?: string): string {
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
  <div class="mx-auto max-w-xl px-4 py-12">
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
      <div class="card-body gap-4">
        <div>
          <h1 class="text-2xl font-semibold">建立系統管理員</h1>
          <p class="mt-2 text-sm text-base-content/70">
            資料庫目前是空的，第一個建立帳號的人將成為系統管理員。
            建立完成後，請到後台綁定核心 Cube。
          </p>
        </div>

        ${error ? `<div class="alert alert-error"><span>${esc(error)}</span></div>` : ""}

        <form method="post" action="/setup" class="grid gap-3">
          <label class="form-control">
            <span class="label-text mb-1">名稱</span>
            <input class="input input-bordered" name="displayName" required maxlength="40" autocomplete="name" />
          </label>
          <label class="form-control">
            <span class="label-text mb-1">Email</span>
            <input class="input input-bordered" type="email" name="email" required autocomplete="email" />
          </label>
          <label class="form-control">
            <span class="label-text mb-1">密碼</span>
            <input class="input input-bordered" type="password" name="password" required minlength="8" autocomplete="new-password" />
            <span class="mt-1 text-xs text-base-content/50">至少 8 個字元</span>
          </label>
          <button class="btn btn-primary mt-2" type="submit">建立管理員</button>
        </form>
      </div>
    </div>

    <p class="mt-4 text-xs text-base-content/50">
      此頁僅在資料庫尚未初始化時可用；完成後會自動關閉。
    </p>
  </div>
</body>
</html>`;
}
