# 02 · 系統架構

## 1. 服務邊界

```mermaid
flowchart LR
  U[開發者 / 訪客] -->|HTTPS| W[主網站<br/>Hono SSR]
  U -->|HTTPS| P[公開區<br/>Hono SSR + 公開 API]
  P --> S[(System SQLite)]
  P --> R[(Cube Store<br/>data/cubes)]
  P -->|"程序內呼叫 / JWT 信封"| I[內部區<br/>127.0.0.1:8788]
  I -->|驗簽 + 驗 checksum| J[JWT 公鑰 / Ed25519]
  I -->|"new Worker 執行"| C1[ai-cube]
  I -->|"new Worker 執行"| C2[agent-cube + skills]
  C1 -->|"白名單 origin 的 fetch"| M[AI Provider]
  P -->|用量 / 稽核事件| S
```

> 圖中「內部區」與「公開區」在 `apps/ai-cubes/src/index.ts` 中是同一支程序、
> 但綁在不同 port（對外 `8787`／對內 `127.0.0.1:8788`）。

## 2. 兩個 `Bun.serve`

入口 [index.ts](../../apps/ai-cubes/src/index.ts) 建立兩個 Hono app：

```text
createApp(deps)          → 對外 :8787   主網站 + 公開區 + 控制台
createInternalApp(deps)  → 127.0.0.1:8788 內部區 /internal/v1/*
```

`createApp`（[app.ts](../../apps/ai-cubes/src/app.ts)）掛載順序：

1. `app.use("*", sessionMiddleware(deps))` — 每個請求先解析 session / 虛擬管理員。
2. `GET /assets/app.css` — 回傳建置後的 Tailwind CSS。
3. 路由：`websiteRoutes` → `consoleRoutes` → `adminRoutes` → `publicApiRoutes`。
4. `notFound` / `onError` — 依 `Accept` 標頭決定回 HTML 錯誤頁或 JSON 錯誤。

`createInternalApp` 僅掛載 `internalApiRoutes`，不經 session middleware。

## 3. 公開區內部模組

| 模組 | 檔案 | 職責 |
|------|------|------|
| 網站 | [routes/website.ts](../../apps/ai-cubes/src/routes/website.ts) | `/`、`/docs`、`/login`、`/register`、`/logout`，並處理 auth 未綁定時的行為 |
| 開發者控制台 | [routes/console.ts](../../apps/ai-cubes/src/routes/console.ts) | `/app/*`：儀表板、API Keys、目錄、綁定、Playground、用量 |
| 管理後台 | [routes/admin.ts](../../apps/ai-cubes/src/routes/admin.ts) | `/admin/*`：使用者、Cube 資源庫、Skills、平台綁定、AI 設定、稽核 |
| 公開 API | [routes/public-api.ts](../../apps/ai-cubes/src/routes/public-api.ts) | `/v1/runs`、`/v1/models`（API Key 驗證） |
| 第一道稽核 | [gateway/policy.ts](../../apps/ai-cubes/src/gateway/policy.ts) | 載入政策 cube 或 fallback 規則，回傳 `allow` / `rewrite` / `deny` |
| 執行協調 | [gateway/execute.ts](../../apps/ai-cubes/src/gateway/execute.ts) | 解析 actor、稽核、Resolver、簽發信封、呼叫內部區、SSE 代理、落帳 |
| Session | [middleware/session.ts](../../apps/ai-cubes/src/middleware/session.ts) | Cookie session 解析、`VIRTUAL_ADMIN`、`requireUser/Admin/Developer` |
| 平台就緒 | [services/bootstrap.ts](../../apps/ai-cubes/src/services/bootstrap.ts) | 插槽清單、平台安裝、就緒判斷 |
| 平台登入 | [services/platform-auth.ts](../../apps/ai-cubes/src/services/platform-auth.ts) | 載入 auth cube 並橋接 `ctx.accounts` / `ctx.sessions` |

## 4. 內部區模組

| 模組 | 檔案 | 職責 |
|------|------|------|
| 內部路由 | [routes/internal-api.ts](../../apps/ai-cubes/src/routes/internal-api.ts) | `GET /healthz`、`POST /internal/v1/runs`；以及核心函式 `handleInternalRun` |
| Worker 主機 | [kernel/worker-host.ts](../../packages/kernel/src/worker-host.ts) | 在 Worker 內載入 agent-cube 與 ai-cube、注入能力物件、串流事件回傳 |

`handleInternalRun` 的驗證／執行責任：

1. 讀取 `data/jwt-public.pem` 公鑰，`verifyEnvelope` 驗簽（iss / aud / exp / 時鐘容差）。
2. 檢查 token 壽命 `exp - iat ≤ 120s`。
3. `jti` 重放檢查（記憶體 Map）與過期清理。
4. `plan.tenantId === claims.tenant` 租戶比對。
5. `planHash = sha256(stableStringify(plan))` 與信封中的 `policy.planHash` 比對（防竄改）。
6. 信封 `allow.cubes` 必須包含計畫中的 3 個 cube ref。
7. 以 `verifyCubeChecksum` 驗證本地 zip checksum（結果快取）。
8. 併發上限（`CUBEFORGE_INTERNAL_MAX_CONCURRENCY`，預設 32）。
9. 解密 `sealed.aiApiKey`，以 `new Worker(worker-host.ts)` 執行並回傳 SSE。

## 5. Resolver：角色 → 工作區 → 插槽 → 實際 Cube

解析順序定義於 [kernel/cubes.ts `resolveSlot`](../../packages/kernel/src/cubes.ts)：

```text
1. 平台綁定存在且 locked=true      → 直接用平台安裝（開發者不可覆寫）
2. 否則查工作區綁定（且安裝屬於該工作區）→ 用工作區安裝
3. 否則回退平台綁定
4. 都沒有                            → null（視為 cube.unavailable）
```

`resolveExecutionPlan` 依序解析 agent / ai / policy 三個插槽，附上啟用中的 skill，
產生一份 `ExecutionPlan`（含每個 cube 的 `id@version#checksum`、entry、config）。

## 6. 事件與串流

執行事件以 SSE 從 Worker → 內部區 → 公開區 → client 逐層轉發：

```text
Worker.postMessage({type:"event", event:{...}})
   → internal-api emit()  格式化為 "event: <type>\ndata: <json>\n\n"
   → execute.ts 一邊 enqueue 給 client，一邊 readSseFrame() 解析 usage / completed / failed 以落帳
   → client
```

事件型別定義於 [RunEvent](../../packages/shared/src/types.ts)：
`run.started`、`message.delta`、`tool.started`、`tool.completed`、`usage`、`run.completed`、`run.failed`。

## 7. 請求層的錯誤處理

`createApp` 的 `onError`（[app.ts](../../apps/ai-cubes/src/app.ts)）：

- `AppError`（含 `code` 與 `status`，定義於 [errors.ts](../../packages/shared/src/errors.ts)）→
  **API 請求**（路徑以 `/v1` 開頭或 `Accept` 不含 `text/html`）回 JSON
  `{ error: { code, message, details } }`；否則回 HTML `errorPage`。
- 非預期錯誤 → `console.error`，API 回 `system.internal`，否則回 500 頁。

## 8. 邊界與信任模型（一句話）

- **公開區**：唯一對外入口；做身分、內容政策、binding 解析、信封簽發。
- **內部區**：只信信封；信封之外的能力一律拒絕；不信任任何「執行期再查權限」的設計。
- **Cube**：以能力物件（`ctx.fetch`、`ctx.secrets`、`ctx.db`、`ctx.log`）治理，而非以 sandbox 治理。
  Bun Worker **不是安全沙箱**（見 [07-cube-system.md](07-cube-system.md) §隔離等級）。
