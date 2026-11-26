import { esc, themeHead, themeToggle } from "./layout";
import type { BuiltinDbCube } from "../services/builtin-db-cubes";

/**
 * setup：**一頁三次到位** —— 站台、管理員、資料庫。
 *
 * 舊版分兩段（先建管理員、之後才綁資料庫），中間那個「管理員存在但沒有庫」的
 * 狀態要靠 `pending_admin` 之類的東西撐著。現在既然沒有資料要保
 * （`docs/規格草案-工作區資料庫.md` §5），就一次寫完：任一步失敗就回頭重來。
 */
export function setupPage(
  cubes: BuiltinDbCube[],
  options: { error?: string; values?: Record<string, string> } = {},
): string {
  const values = options.values ?? {};
  const selected = values.dbCube || cubes[0]?.cubeId || "";
  const fieldInput = (cube: BuiltinDbCube, key: string, label: string, kind: string, value: string) =>
    `<label class="form-control">
       <span class="label-text mb-1">${esc(label)}</span>
       <input class="input input-bordered" name="config.${esc(key)}" value="${esc(value)}"${
         kind === "password" ? ' type="password"' : ""
       } />
     </label>`;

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
        <div>
          <h1 class="text-2xl font-semibold">建立平台</h1>
          <p class="mt-2 text-sm text-base-content/70">
            一頁填完就好：站台名稱、系統管理員、資料庫。系統管理員的工作區就是平台本身，
            它的資料庫由你指定（平台不再提供內建 sqlite）。
          </p>
        </div>

        ${options.error ? `<div class="alert alert-error"><span>${esc(options.error)}</span></div>` : ""}

        <form method="post" action="/setup" class="grid gap-5">
          <fieldset class="grid gap-3">
            <legend class="mb-1 text-sm font-semibold">站台</legend>
            <label class="form-control">
              <span class="label-text mb-1">站台名稱</span>
              <input class="input input-bordered" name="siteName" required maxlength="60"
                     value="${esc(values.siteName ?? "Ai-Cubes")}" />
            </label>
          </fieldset>

          <fieldset class="grid gap-3">
            <legend class="mb-1 text-sm font-semibold">系統管理員</legend>
            <label class="form-control">
              <span class="label-text mb-1">名稱</span>
              <input class="input input-bordered" name="displayName" required maxlength="40"
                     autocomplete="name" value="${esc(values.displayName ?? "")}" />
            </label>
            <label class="form-control">
              <span class="label-text mb-1">Email</span>
              <input class="input input-bordered" type="email" name="email" required
                     autocomplete="email" value="${esc(values.email ?? "")}" />
            </label>
            <label class="form-control">
              <span class="label-text mb-1">密碼</span>
              <input class="input input-bordered" type="password" name="password" required minlength="8"
                     autocomplete="new-password" />
              <span class="mt-1 text-xs text-base-content/50">至少 8 個字元（argon2id）</span>
            </label>
          </fieldset>

          <fieldset class="grid gap-3">
            <legend class="mb-1 text-sm font-semibold">資料庫</legend>
            <p class="text-xs text-base-content/60">
              這是你自己的資料庫：帳號、綁定、資源庫、Skill、Assistant 全部存在那裡。
              平台只保存連線設定與密碼（加密存在系統資料庫），不會留一份資料副本。
            </p>
            ${
              cubes.length === 0
                ? `<div class="alert alert-warning"><span>找不到任何內建的 db-cube（cubes/official/*），無法建立平台。</span></div>`
                : ""
            }
            ${cubes
              .map(
                (cube) => `<div class="rounded-lg border border-base-300 p-3">
                  <label class="flex items-start gap-2">
                    <input class="radio radio-sm mt-1" type="radio" name="dbCube" value="${esc(cube.cubeId)}"
                           ${cube.cubeId === selected ? "checked" : ""} />
                    <span>
                      <span class="font-mono text-sm">${esc(cube.cubeId)}</span>
                      <span class="ml-1 text-sm text-base-content/70">${esc(cube.name)}</span>
                      <span class="block text-xs text-base-content/50">${esc(cube.description).slice(0, 160)}</span>
                    </span>
                  </label>
                  <div class="mt-3 grid gap-2">
                    ${cube.fields
                      .map((field) =>
                        fieldInput(
                          cube,
                          field.key,
                          field.label || field.key,
                          field.kind,
                          String(values[`config.${field.key}`] ?? field.default ?? ""),
                        ),
                      )
                      .join("\n")}
                    ${cube.secrets
                      .map(
                        (secret) => `<label class="form-control">
                          <span class="label-text mb-1">${esc(secret.key)}${
                            secret.required ? "" : "（選填）"
                          }</span>
                          <input class="input input-bordered" type="password" name="secret.${esc(secret.key)}"
                                 autocomplete="new-password"
                                 value="${esc(values[`secret.${secret.key}`] ?? "")}" />
                          <span class="mt-1 text-xs text-base-content/50">加密存在系統資料庫（workspaces.db），不會寫進 log</span>
                        </label>`,
                      )
                      .join("\n")}
                  </div>
                </div>`,
              )
              .join("\n")}
          </fieldset>

          <button class="btn btn-primary" type="submit">建立平台</button>
        </form>
      </div>
    </div>

    <p class="mt-4 text-xs text-base-content/50">
      此頁僅在平台尚未初始化時可用；完成後會自動關閉。失敗會停下來並顯示原因，可以改完再送。
    </p>
  </div>
</body>
</html>`;
}
