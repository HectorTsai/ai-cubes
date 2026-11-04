# 11 · 運行與設定

## 1. 前置需求

- **Bun ≥ 1.2**（使用 `bun:sqlite`、`Bun.password`、`Bun.serve`、`Worker`、`bun test`）。
- 首次啟動需可寫入 `data/`（產生 DB、金鑰）。

## 2. 指令

| 指令 | 說明 |
|------|------|
| `bun install` | 安裝 workspace 依賴 |
| `bun run build:css` | 以 Tailwind CLI 建置 `apps/ai-cubes/public/app.css`（含 DaisyUI） |
| `bun run dev` | 啟動 [scripts/dev.ts](../../scripts/dev.ts)：可選啟動 Mock OpenAI + `ai-cubes`（`--hot`） |
| `bun run dev:server` | 只啟動 `apps/ai-cubes/src/index.ts`（`--hot`） |
| `bun run typecheck` | `bunx tsc --noEmit` |
| `bun test` | 執行測試（**目前尚無測試檔**） |
| `bun run build:cubes` | 建置官方 Cube（**`scripts/build-cubes.ts` 不存在，執行會失敗**） |

> **執行順序建議**：`bun install` → `bun run build:css` → `bun run dev`。
> 若未建置 CSS，`/assets/app.css` 會回傳提示字串（頁面無樣式）。

## 3. 開發模式（`scripts/dev.ts`）

- 讀取 `CUBEFORGE_MOCK_AI`（預設啟用；設 `0` 可關閉）。
- 若啟用且未設 `OPENAI_BASE_URL`，會設定
  `OPENAI_BASE_URL=http://127.0.0.1:8790/v1`、`OPENAI_MODEL=mock-1`。
- `Bun.spawn` 啟動子程序（`stdout/stderr` 繼承）：
  1. `mock-openai`（可選）
  2. `ai-cubes`（`bun --hot apps/ai-cubes/src/index.ts`）
- 收到 `SIGINT` / `SIGTERM` 時統一 `kill` 所有子程序。

### Mock OpenAI（`scripts/mock-openai.ts`）

- 監聽 `127.0.0.1:8790`（`MOCK_OPENAI_PORT`）。
- `GET /healthz` → `{ ok: true }`。
- `POST .../chat/completions`：
  - `stream:false` → 一次性 JSON（含 `usage`）。
  - 串流 → 分塊送出 `chat.completion.chunk`，最後送 usage 與 `data: [DONE]`。

## 4. 環境變數

| 變數 | 預設 | 用途 |
|------|------|------|
| `CUBEFORGE_MASTER_KEY` | — | base64 32 bytes；優先於 `data/master.key`。遺失即無法解密 secrets |
| `CUBEFORGE_ROOT` | `process.cwd()` | `data/` 的根目錄 |
| `CUBEFORGE_PORT` | `8787` | 對外埠 |
| `CUBEFORGE_HOST` | `0.0.0.0` | 對外綁定位址 |
| `CUBEFORGE_PUBLIC_URL` | `http://localhost:8787` | JWT `iss`、cookie `secure` 判斷 |
| `CUBEFORGE_INTERNAL_PORT` | `8788` | 內部區埠（固定綁 `127.0.0.1`） |
| `CUBEFORGE_NODE_ID` | `node-01` | 節點標識 |
| `CUBEFORGE_INTERNAL_MAX_CONCURRENCY` | `32` | 內部區併發上限 |
| `CUBEFORGE_MOCK_AI` | `1`（dev） | `0` 關閉 Mock AI |
| `OPENAI_BASE_URL` | `http://127.0.0.1:8790/v1`（dev） | dev 時指向 mock（會被寫入 AI cube config） |
| `OPENAI_MODEL` | `mock-1`（dev） | dev 時的模型名稱 |
| `MOCK_OPENAI_PORT` | `8790` | Mock 伺服器埠 |

> 注意：`OPENAI_BASE_URL` / `OPENAI_MODEL` 只在 `scripts/dev.ts` 中作為環境變數傳遞；
> 真正被 AI cube 使用的 `baseUrl` / `model` 來自**安裝設定**（在 `/admin/ai` 設定）。

## 5. 首次啟動與就緒

### 5.1 啟動時自動完成

1. `ensureDirs`：建立 `data/`、`data/cubes/`、`data/cubes/packages/`。
2. `getStore(systemDb)`：開啟 SQLite 並**自動套用遷移**（`PRAGMA user_version`）。
3. `ensureJwtKey`：若無 active 金鑰，產生 Ed25519 keypair，私鑰加密入庫，公鑰寫 `data/jwt-public.pem`。
4. `getMasterKey`：無 `CUBEFORGE_MASTER_KEY` 且無 `master.key` 時，**自動產生並以 0600 寫入**。

### 5.2 啟動後**不會**自動完成的事

- **不安裝、不綁定任何 Cube**（五插槽全空）。
- **不建立 admin 帳號**。
- 官方 cube 的 seed（`seedOfficialCubes`）與預設 skill（`seedDefaultSkill`）**未被自動呼叫**。

### 5.3 由空到可用的操作路徑

```text
1. 啟動服務
2. 直接進 /admin（auth 未綁定 → 存取者視為系統管理員）
3. /admin/cubes：上傳五個官方 zip（或手動使用 installCubeFromDir）
4. /admin/bindings：逐一綁定 ai / agent / db / auth / policy 五個插槽
5. /admin/ai：設定 baseUrl、model 與 OPENAI_API_KEY
6. （auth 綁定後）登入機制生效；開發者於 /register 註冊
7. 開發者：/app/keys 建立 API Key → /v1/runs 呼叫
```

### 5.4 就緒條件

- `isPlatformReady`：**五個插槽都綁定完成**，平台才算正式就緒。
- 未就緒時：`/v1/runs` 會回 `platform.not_ready`(503)；`/admin` 儀表板會顯示 `n/5` 並引導至綁定頁。

## 6. 手動產生官方 Cube zip

目前沒有 `build-cubes.ts`，可用 `cube-loader` 的 `installCubeFromDir` 以程式方式安裝，
或將 `cubes/official/<name>/` 打包為 zip 後經 `/admin/cubes/upload` 上傳。

`installCubeFromDir(store, paths, dir)` 會：收集目錄檔案 → `zipSync(level:6)` →
交給 `installCubeFromZip`（同一套驗證）。

範例（`bun run` 一段腳本）：

```ts
import { getStore, resolvePaths, ensureDirs, getMasterKey } from "@cubeforge/kernel";
import { installCubeFromDir } from "@cubeforge/cube-loader";

const paths = resolvePaths();
ensureDirs(paths);
const store = getStore(paths.systemDb);
installCubeFromDir(store, paths, "cubes/official/ai-openai-compatible", { status: "published" });
```

## 7. 部署形態（MVP）

- **單一服務**：主網站 + 公開區（`:8787`）+ 內部區（`127.0.0.1:8788`）同一程序、單一容器。
- 對外僅發布 `8787`；`8788` 只綁本機，**不對外發布 port**。
- 對 AI Provider 的出網由 `ctx.fetch` 的 origin 白名單限制（規劃書另要求白名單代理，尚未實作）。
- `data/` 需持久化（DB、金鑰、cube 檔案）。
- 規劃書後續階段：每 cube 升級為子程序／容器（B/C 級隔離）、多節點。

## 8. 健康檢查與觀測

| 端點 | 說明 |
|------|------|
| `GET /healthz`（內部區，`:8788`） | `{ ok, node, activeRuns }` |
| `/admin`（總覽） | 使用者／工作區／Cube／執行計數、最近執行、插槽狀態 |

> 規劃書提到的對外 `/healthz`、`/readyz` 與指標端點尚未實作；目前僅內部區提供 `/healthz`。

## 9. 常見問題

| 症狀 | 解法 |
|------|------|
| 頁面沒有樣式 | 執行 `bun run build:css` |
| `/v1/runs` 回 `platform.not_ready` | 到 `/admin/bindings` 綁定五個插槽 |
| `/v1/runs` 回 `ai.secret_missing` | 到 `/admin/ai` 設定 `OPENAI_API_KEY` |
| `/admin` 打不開、被當管理員 | 這是 auth 未綁定的預期行為；綁定 auth 插槽後即恢復正常 |
| AI 回覆內容固定是 Mock | `CUBEFORGE_MOCK_AI` 未設 `0`，或 AI cube 的 `baseUrl` 指向 `:8790` |
| 上傳 zip 被拒 | 檢查 manifest strict 驗證、entry 存在、路徑安全、壓縮比（見 [07-cube-system.md](07-cube-system.md) §4） |
