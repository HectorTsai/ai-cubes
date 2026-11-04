# 03 · 技術棧與目錄結構

## 1. 技術選型

| 領域 | 選擇 | 說明 |
|------|------|------|
| Runtime | **Bun ≥ 1.2** | Worker、`bun:sqlite`、`Bun.password`、測試器一次到位 |
| Web | **Hono 4** | 輕量、型別友善、SSR、中介層完整 |
| UI | **Tailwind CSS 4 + DaisyUI 5** | 自訂 `cubeforge` 主題，透過 `@tailwindcss/cli` 建置 |
| DB | **`bun:sqlite`** | 同步 API 簡單；目前未使用 ORM，直接下 SQL |
| 驗證 | **Zod 3** | manifest、API、設定 schema 共用 |
| JWT | **jose 5**（EdDSA / Ed25519） | 標準、可輪替、易驗證 |
| Zip | **fflate** | 純 JS、串流處理、無原生依賴 |
| 密碼雜湊 | **`Bun.password`（argon2id）** | 由 `auth-local` cube 使用 |
| 日誌 | 自建 `console.log` JSON-ish logger | 欄位固定、避免額外依賴 |
| 測試 | `bun test`（目前尚無測試檔） | — |

第三方執行期依賴（[根 package.json](../../package.json)）：`fflate`、`hono`、`jose`、`zod`。

## 2. Bun Workspaces

根 `package.json` 定義 workspaces 為 `apps/*` 與 `packages/*`。
套件之間以 `workspace:*` 互相引用；**實際解析由 `tsconfig.json` 的 `paths` 直接指向 TS/JS 原始檔**：

```jsonc
"paths": {
  "@cubeforge/shared":       ["packages/shared/src/index.ts"],
  "@cubeforge/kernel":       ["packages/kernel/src/index.ts"],
  "@cubeforge/cube-loader":  ["packages/cube-loader/src/index.ts"],
  "@cubeforge/cube-sdk":     ["packages/cube-sdk/src/index.ts"]   // 檔案尚未存在
}
```

- `tsconfig` 開啟 `strict`、`moduleResolution: bundler`、`noEmit`、`allowJs`、`resolveJsonModule`。
- `include`: `apps`, `packages`, `scripts`, `tests`（`tests` 目前不存在）。

## 3. 目錄樹

```text
/workspace
├─ apps/
│  └─ ai-cubes/                     # 唯一的應用（@cubeforge/ai-cubes）
│     ├─ public/app.css             # 建置產物（由 build:css 產生，目前 repo 內有檔案）
│     ├─ package.json
│     └─ src/
│        ├─ index.ts                # 程序入口：兩個 Bun.serve
│        ├─ app.ts                  # createApp / createInternalApp / 錯誤處理
│        ├─ config.ts               # AppConfig、Deps、loadConfig
│        ├─ gateway/
│        │  ├─ execute.ts           # executeRun：稽核→解析→信封→呼叫內部區→SSE 代理
│        │  └─ policy.ts            # evaluatePolicy：政策 cube 或 fallback
│        ├─ middleware/
│        │  └─ session.ts           # session middleware、VIRTUAL_ADMIN、require*
│        ├─ routes/
│        │  ├─ website.ts           # / /docs /login /register /logout
│        │  ├─ console.ts           # /app/*
│        │  ├─ admin.ts             # /admin/*
│        │  ├─ public-api.ts        # /v1/*
│        │  └─ internal-api.ts      # /internal/v1/* + handleInternalRun
│        ├─ services/
│        │  ├─ bootstrap.ts         # 插槽清單、平台安裝、就緒判斷
│        │  └─ platform-auth.ts     # 載入 auth cube、login/register/issueToken
│        └─ views/
│           ├─ layout.ts            # esc/badge/layout/pageHeader/statCard/table
│           ├─ public.ts            # landing/login/register/docs
│           ├─ admin.ts             # 管理後台各頁
│           └─ developer.ts         # 開發者控制台各頁（含 Playground SSE script）
├─ packages/
│  ├─ shared/    src/{types,schemas,errors,ids,index}.ts   # 型別 / Zod / 錯誤 / ID
│  ├─ kernel/    src/{config,db,migrations,settings,crypto,auth,audit,jwt,
│  │                 cubes,skills,workspaces,runs,worker-host,index}.ts
│  ├─ cube-loader/ src/index.ts                            # zip 安裝 / 驗證 / checksum
│  ├─ cube-sdk/  package.json（尚無 src/）                  # SDK 空殼
│  └─ ui/        src/app.css                               # Tailwind 入口 + DaisyUI 主題
├─ cubes/
│  └─ official/                                            # 五個第一方 Cube
│     ├─ ai-openai-compatible/{cube.json,config.schema.json,dist/index.js}
│     ├─ agent-react/…
│     ├─ db-sqlite/…
│     ├─ auth-local/…
│     └─ policy-basic/…
├─ scripts/
│  ├─ dev.ts             # 啟動器：可選啟動 mock-openai + ai-cubes(--hot)
│  └─ mock-openai.ts     # 離線 OpenAI 相容 stub（SSE 串流）
├─ docs/
│  ├─ 規劃書.md
│  └─ wiki/              # 本 Wiki
├─ data/                 # 執行期產生（gitignored）：system.db、cubes/、master.key、jwt-public.pem
├─ package.json          # 根：scripts、依賴、workspaces
├─ tsconfig.json         # 路徑別名與編譯設定
└─ bun.lock
```

## 4. 各層定位速覽

| 層 | 位置 | 是否 Kernel Floor | 執行位置 |
|----|------|------------------|----------|
| 型別 / schema / 錯誤碼 | `packages/shared` | 是（純資料） | 全部 |
| System DB / 遷移 / 加密 / JWT / 稽核 | `packages/kernel` | 是 | 公開區（同程序） |
| Worker 執行主機 | `packages/kernel/worker-host.ts` | 是 | 內部區 Worker |
| Cube zip 安裝 / 驗證 | `packages/cube-loader` | 是 | 公開區（上傳時） |
| Cube SDK | `packages/cube-sdk` | — | 尚未實作 |
| 前端主題 | `packages/ui` | — | 建置期 |
| Web / 路由 / 視圖 | `apps/ai-cubes` | — | 公開區 |
| 官方 Cube | `cubes/official` | 可替換 | Worker / 公開區 |

## 5. 執行期產物（`data/`）

`resolvePaths()`（[kernel/config.ts](../../packages/kernel/src/config.ts)）以 `CUBEFORGE_ROOT`（預設 `process.cwd()`）
為根，產生：

| 路徑 | 用途 |
|------|------|
| `data/system.db` | System SQLite |
| `data/cubes/<cubeId>/<version>/` | 解壓後的 Cube 目錄（entry 由此載入） |
| `data/cubes/packages/<cubeId>@<version>.zip` | 原始 zip（checksum 由此外算） |
| `data/shared.db` | 平台共用資料庫（預留，目前未啟用） |
| `data/master.key` | AES-256-GCM master key（0600） |
| `data/jwt-public.pem` | 目前有效的 JWT 公鑰（SPKI PEM） |
