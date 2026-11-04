# 05 · 應用模組（apps/ai-cubes）

`@cubeforge/ai-cubes` 是唯一的應用，同時扮演主網站、公開區與內部區。
本章逐一說明 `apps/ai-cubes/src` 下的每個模組與其關鍵函式。

---

## 1. 入口 `index.ts`

```ts
const config = loadConfig();
ensureDirs(config.paths);
const store = getStore(config.paths.systemDb);
await ensureJwtKey(store, config.masterKey, config.paths.jwtPublicPem);

const deps = { store, config };
const publicApp   = createApp(deps);
const internalApp = createInternalApp(deps);

Bun.serve({ port: config.port,         hostname: config.hostname, fetch: publicApp.fetch,   idleTimeout: 0 });
Bun.serve({ port: config.internalPort, hostname: "127.0.0.1",     fetch: internalApp.fetch, idleTimeout: 0 });
```

責任：載入設定 → 確保目錄 → 開啟 System SQLite → 確保 JWT 金鑰 → 建立兩個 app → 監聽兩個 port。
`idleTimeout: 0` 是為了讓 **SSE 長連線**不被中斷。

---

## 2. `config.ts`

- `interface AppConfig`：`port`、`hostname`、`publicUrl`、`internalPort`、`nodeId`、`paths`、
  `masterKey`、`apiKeyPepper`、`masterKeyFile`。
- `interface Deps`：`{ store, config }`（注入到所有 route/service）。
- `loadConfig(): AppConfig`：
  - `masterKey = getMasterKey(paths.masterKeyFile)`
  - `apiKeyPepper = deriveSubkey(masterKey, "api-key-pepper")`

環境變數與預設值：

| 變數 | 預設 | 用途 |
|------|------|------|
| `CUBEFORGE_PORT` | `8787` | 對外埠 |
| `CUBEFORGE_HOST` | `0.0.0.0` | 對外綁定位址 |
| `CUBEFORGE_PUBLIC_URL` | `http://localhost:8787` | JWT `iss`、cookie `secure` 判斷 |
| `CUBEFORGE_INTERNAL_PORT` | `8788` | 內部區埠 |
| `CUBEFORGE_NODE_ID` | `node-01` | 節點標識 |
| `CUBEFORGE_ROOT` | `process.cwd()` | `data/` 根目錄（於 `resolvePaths` 讀取） |
| `CUBEFORGE_MASTER_KEY` | — | base64 32 bytes；有值時優先於 `master.key` |
| `CUBEFORGE_INTERNAL_MAX_CONCURRENCY` | `32` | 內部區併發上限 |

---

## 3. `app.ts`

- `createApp(deps)`：對外 app。掛載 session middleware、`/assets/app.css`、
  四個路由群、`notFound`、`onError`。
- `createInternalApp(deps)`：內部 app，只掛 `internalApiRoutes`（無 session middleware）。
- 錯誤分流邏輯見 [02-architecture.md](02-architecture.md) §7。

`/assets/app.css` 若檔案不存在會回傳註解字串提示執行 `bun run build:css`。

---

## 4. `middleware/session.ts`

| 匯出 | 說明 |
|------|------|
| `SESSION_COOKIE = "cf_session"` | session cookie 名稱 |
| `VIRTUAL_ADMIN` | `{ id:"system", role:"system_admin", ... }`，auth 未綁定時代表存取者 |
| `setSessionCookie(c,token,expiresAt,publicUrl)` | `httpOnly`、`sameSite:Lax`、`secure` 依 `publicUrl` 是否 https |
| `clearSessionCookie(c)` | 登出 |
| `interface AppEnv` | `Variables: { user: SessionUser \| null }` |
| `sessionMiddleware(deps)` | 讀 cookie → `getSessionUser`；若無 user **且平台未綁定 auth** → 設為 `VIRTUAL_ADMIN` |
| `requireUser(c)` | 未登入丟 `unauthorized` |
| `requireAdmin(c)` | 角色需為 `system_admin` |
| `requireDeveloper(c)` | 需有 `workspaceId` |

> **關鍵行為**：`if (!user && !getPlatformBinding(store, "auth")) user = VIRTUAL_ADMIN;`
> 這是規劃書 §10.2「auth 綁定前任何存取者視為系統管理員」的實作。

---

## 5. `gateway/policy.ts` — 第一道稽核

- `loadPolicy(deps, workspaceId)`：解析 `policy` 插槽 → 從 `data/cubes/.../entry` 動態 `import` →
  `factory.create({ id, config, log })` → 要求有 `evaluate(input)` 方法；結果**快取**（key 為 `instId@version`）。
- `fallbackEvaluate(input)`：內建規則。payload > 32768 bytes → `payload_too_large`；
  命中 prompt-injection 正則（中英文）→ `prompt_injection_suspected`。
- `evaluatePolicy(deps, workspaceId, input): Promise<{decision, reasons}>`：
  優先使用政策 cube，失敗或不存在時退回 fallback。決策只會是 `allow` / `rewrite` / `deny`。

> 目前**只做內容政策**；配額、rate limit、PII 遮罩、`rewrite` 的實作尚缺。

---

## 6. `gateway/execute.ts` — 執行協調（核心）

`executeRun(deps, { apiKey?, user?, request }): Promise<{ runId, response }>`

流程：

1. `resolveActor`：以 API Key 或 session user 決定 `workspaceId` 與 `actor`。無效 → `Errors.invalidKey()` / `unauthorized`。
2. `evaluatePolicy` → 若 `deny`：寫 `run.policy_denied` 稽核並丟 `Errors.policy`。
3. `resolveExecutionPlan`：缺 skill → `badRequest`；缺 cube → `platform.not_ready`(503)。
4. 解析 AI 插槽與其 `OPENAI_API_KEY`（工作區無則回退平台安裝）；缺密鑰 → `ai.secret_missing`(503)。
5. 計算 `planHash = sha256(stableStringify(plan))`，寫 `run.request` 稽核。
6. 組 `EnvelopeClaims`（`iss=publicUrl`、`aud=ai-cubes:internal`、`iat/nbf=now`、`exp=now+60`、
   `tenant`、`keyId`、`allow.cubes=[agent,ai,policy 的 id@version#checksum]`、`allow.models=[model]`、
   `limits`、`policy={decision,reasons,auditId,planHash}`）→ `signEnvelope`。
7. `startRun`。
8. 呼叫內部區 `handleInternalRun(deps, { token, plan, sealed:{aiApiKey}, input })`（**程序內呼叫**）。
   失敗 → `finishRun(failed, internal.unreachable)` + 稽核 + 丟 `agentUnavailable`。
9. 非串流（`stream:false`）：讀完整 SSE 文字 → 解析出 `message.delta` 串接為 `output` → 回 JSON。
10. 串流：建立 `ReadableStream`，邊轉發 `agentResponse.body` 給 client，邊 `readSseFrame` 解析
    `usage`／`run.completed`／`run.failed` 更新 `state`；結束或取消時呼叫 `finalize()`。

輔助函式：

- `createFinalizer(deps, ctx, state)`：**冪等**收尾——只執行一次，`finishRun` + `recordUsage` + `run.execute` 稽核。
- `readSseFrame(frame, state)`：解析單一 SSE frame 的 `data:` 行，抽取 tokens 與狀態。

因此一次執行至少產生三筆稽核：`run.request`、`run.execute`（以及被拒時的 `run.policy_denied`）。

---

## 7. `routes/website.ts` — 主網站與登入

| 路由 | 說明 |
|------|------|
| `GET /` | `landingPage()` |
| `GET /docs` | `docsPage(user)` |
| `GET /login` | 若 auth 未綁定 → 轉 `/admin`；已登入 → 轉對應首頁；否則 `loginPage()` |
| `POST /login` | `loginSchema` → `authLogin` → 設 cookie → 稽核 `auth.login` → 轉對應首頁 |
| `GET/POST /register` | `registerSchema` → `authRegister` → `createWorkspace` → `authIssueToken` → 設 cookie → 轉 `/app` |
| `POST /logout` | `deleteSession` + 清 cookie → 轉 `/` |

- `homeFor(role)`：`system_admin → /admin`，其餘 `→ /app`。
- `errorPage(status, message)`：獨立的 HTML 錯誤頁（供 app.ts 的 onError 使用）。

登入流程依賴 auth 插槽已綁定；`authLogin` 會呼叫 auth cube 的 `login`。

---

## 8. `routes/console.ts` — 開發者控制台 `/app/*`

| 路由 | 說明 |
|------|------|
| `GET /app` | 儀表板：用量摘要、最近執行、目前 agent/ai 綁定、啟用中的 skills |
| `GET /app/keys` / `POST /app/keys` / `POST /app/keys/:id/revoke` | API Key 建立（一次性顯示明文）、列出、撤銷 |
| `GET /app/catalog` / `POST /app/catalog/:id/install` | 瀏覽已發布 Cube、安裝到工作區 |
| `GET /app/bindings` / `POST /app/bindings/:slot` | 檢視／設定工作區插槽綁定（平台 locked 時禁止）；空值代表「使用平台預設」 |
| `GET /app/playground` / `POST /app/playground/run` | Playground；`run` 直接呼叫 `executeRun(deps,{user,...})` |
| `GET /app/usage` | 用量頁（近 30 天彙總 + 最近 40 筆） |

輔助：`parseConfig`（驗證 config 為 JSON 物件）、`workspaceInstallationId`（找或建安裝）、
`currentWorkspaceBinding`。所有寫入操作都寫稽核。

---

## 9. `routes/admin.ts` — 管理後台 `/admin/*`

| 路由 | 說明 |
|------|------|
| `GET /admin` | 總覽：users / workspaces / published cubes / runs 計數、最近執行、插槽狀態、是否就緒 |
| `GET /admin/users` / `POST /admin/users/:id/status` | 使用者列表；停權／恢復（不能停權 `system_admin`） |
| `GET /admin/cubes` | Cube 資源庫（列表 + 已建立平台安裝） |
| `POST /admin/cubes/upload` | 上傳 zip → `installCubeFromZip`（status `published`）→ 稽核 |
| `POST /admin/cubes/:id/status` | 切換 `published` / `security_hold` / `deprecated` |
| `GET /admin/bindings` / `POST /admin/bindings/:slot` | 平台五插槽綁定（可含 `locked`）；版本 type 必須匹配插槽 |
| `GET /admin/ai` / `POST /admin/ai` | 設定平台 AI：`baseUrl`、`model`、`temperature`、`maxTokens`；可更新 `OPENAI_API_KEY`（`encryptSecret`） |
| `GET /admin/skills` / `POST /admin/skills` / `GET /admin/skills/:id` / `POST /admin/skills/:id` / `POST /admin/skills/:id/toggle` | Skill CRUD 與啟停 |
| `GET /admin/audit` | 稽核日誌（最近 200 筆） |

- `SLOT_TYPES`：`ai→ai-cube`、`agent→agent-cube`、`db→db-cube`、`auth→auth-cube`、`policy→policy-cube`。
- `publishedVersionOrThrow`：只允許綁定 `published` 版本。
- `readConfig`：驗證表單 config 為合法 JSON 物件。
- 全部操作皆 `writeAudit`。

---

## 10. `routes/public-api.ts` — 公開 API `/v1/*`

- `bearer(c)`：從 `Authorization: Bearer` 取 token。
- `POST /v1/runs`：驗 API Key → 檢查 scope `runs:create` → `runRequestSchema` → `executeRun` → 回 SSE 或 JSON。
- `GET /v1/models`：驗 Key → 檢查 scope `models:list` → 解析工作區 `ai` 插槽 → 回 OpenAI 風格的模型清單。

> 注意：`/v1/*` 也在 `createApp` 中掛載，因此外層仍有 session middleware（但不影響 API Key 驗證邏輯）。

---

## 11. `routes/internal-api.ts` — 內部區

- `INTERNAL_AUDIENCE = "ai-cubes:internal"`（公開區簽發與內部區驗證共用）。
- `internalApiRoutes(deps)`：
  - `GET /healthz` → `{ ok, node, activeRuns }`
  - `POST /internal/v1/runs` → 需 `Bearer` → 解析 body → `handleInternalRun`
  - `notFound` → JSON 404
- `handleInternalRun(deps, { token, plan?, sealed?, input? })`：**核心驗證與執行**（步驟見
  [02-architecture.md](02-architecture.md) §4）。要點：
  - 公鑰檔不存在 → 503；驗簽失敗 → 401；`exp-iat` 超出 120s → 401；`jti` 重放 → 409。
  - 缺 plan/input → 400；`tenant` 不符 → 403；`planHash` 不符 → 403；cube 不在信封 → 403；
    checksum 不符 → 403；併發超限 → 429。
  - `assertInside(base,target)`：確保 entry 不逃出 cube 目錄。
  - 以 `new Worker(new URL("../../../../packages/kernel/src/worker-host.ts", import.meta.url))` 執行，
    監聽 `ready/event/error/done`，逾時 `Math.min(timeoutMs, 300000)` 後 `terminate`。
  - `usedJti`（Map<jti,expMs>）與 `verifiedCubes`（checksum 快取）為模組級狀態；`activeRuns` 計數併發。

> **設計註記**：`worker-host.ts` 透過相對 URL 直接指向 `packages/kernel/src/` 的原始 TS 檔，
> 由 Bun 直接載入，而非使用已建置的 cube entry。這是 MVP 簡化做法。

---

## 12. `services/bootstrap.ts` — 就緒狀態

| 匯出 | 說明 |
|------|------|
| `PLATFORM_SLOTS = ["ai","agent","db","auth","policy"]` | 平台插槽固定順序 |
| `findPublishedVersion(store,cubeId)` | 找已發布的指定 cube |
| `ensurePlatformInstallation(deps,version,config)` | 建立或更新 `workspace_id IS NULL` 的安裝 |
| `slotStatuses(store)` | 每個插槽的 `{slot,bound,installationId,locked}` |
| `isAuthBound(store)` | auth 插槽是否已綁定（決定是否啟用登入驗證） |
| `isPlatformReady(store)` | 五插槽是否全部綁定 |

---

## 13. `services/platform-auth.ts` — 平台登入橋接

- `interface AuthProviderCube`：`auth.provider v1.0` 介面——`describe?`、`verify`、`login`、
  `register`、`issueToken`。
- `buildCtx(deps,installation)`：注入 `ctx.accounts`（`findByEmail` / `create`）與
  `ctx.sessions.issue`（皆接 System SQLite），讓 auth cube 掌握**憑證方案**而非資料儲存位置。
- `loadAuthCube(deps)`：取平台 `auth` 綁定 → 載入 cube 並呼叫 `create(ctx)` → `isAuthProvider` 守衛 → 快取。
- `authLogin` / `authRegister` / `authIssueToken`：對 cube 的薄包裝，失敗時轉為 `AppError`。
- `assertUser` / `assertSession`：驗證 cube 回傳值形狀。

---

## 14. `views/` — SSR 視圖（純字串模板）

| 檔案 | 匯出 | 說明 |
|------|------|------|
| [layout.ts](../../apps/ai-cubes/src/views/layout.ts) | `esc`、`badge`、`flashBlock`、`layout`、`pageHeader`、`statCard`、`table` | 共用版面與元件；`layout` 依角色產生導覽列 |
| [public.ts](../../apps/ai-cubes/src/views/public.ts) | `landingPage`、`loginPage`、`registerPage`、`docsPage` | 主網站頁面 |
| [admin.ts](../../apps/ai-cubes/src/views/admin.ts) | `adminDashboard`、`adminUsersPage`、`adminCubesPage`、`adminBindingsPage`、`adminAiPage`、`adminAuditPage`、`adminSkillsPage`、`adminSkillEditPage` | 管理後台 |
| [developer.ts](../../apps/ai-cubes/src/views/developer.ts) | `developerDashboard`、`keysPage`、`catalogPage`、`bindingsPage`、`playgroundPage`、`usagePage` | 開發者控制台 |

實作要點：

- **完全以字串拼接 HTML**，所有動態內容一律經 `esc()` 轉義，避免 XSS。
- `layout()` 依 `user.role` 產生不同導覽；未登入顯示登入／註冊。
- Playground 頁內嵌 `<script>` 以 `fetch` + `ReadableStream` 解析 SSE 並即時輸出（`message.delta` / `usage` / `run.failed` / `run.completed`）。
- 空狀態（尚未發布 Cube、尚未綁定）皆有引導文案。

---

## 15. 模組協作一覽

```mermaid
flowchart TD
  index[index.ts] --> app[app.ts]
  app --> website & console & admin & publicApi
  console --> execute[gateway/execute.ts]
  publicApi --> execute
  execute --> policy[gateway/policy.ts]
  execute --> cubeLoader
  execute --> internal[internal-api.ts handleInternalRun]
  admin --> cubeLoader
  website --> platformAuth[services/platform-auth.ts]
  website --> bootstrap[services/bootstrap.ts]
  admin --> bootstrap
  execute --> kernelK[(kernel)]
  internal --> workerHost[worker-host.ts]
```

（`kernel` 為所有模組共用的下層依賴，詳見 [10-dependencies.md](10-dependencies.md)。）
