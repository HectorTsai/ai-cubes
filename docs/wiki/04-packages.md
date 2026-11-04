# 04 · 核心套件（packages）

本章逐一說明 `packages/*` 的職責與關鍵類別／函式。所有函式皆以 `@cubeforge/<pkg>` 匯出。

---

## 1. `@cubeforge/shared`

**定位**：純型別與契約層，無執行期依賴（除 `zod`）。所有跨層共用的資料形狀都定義在此。

### `types.ts` — 型別契約

| 型別 | 用途 |
|------|------|
| `Role` | `"system_admin" \| "developer" \| "guest"` |
| `CubeType` | `"db-cube" \| "ai-cube" \| "agent-cube" \| "auth-cube" \| "policy-cube" \| "tool-cube"` |
| `Slot` | `"ai" \| "agent" \| "db" \| "auth" \| "policy"` |
| `CubeManifest` | Cube manifest 的完整形狀（見 [07-cube-system.md](07-cube-system.md)） |
| `CubeVersionRecord` | 已註冊的 cube 版本（含 `zipPath`、`checksum`、`status`） |
| `CubePlanRef` | 執行計畫中的單一 cube 參照（`id/version/checksum/type/entry/config`） |
| `SkillPlan` | 執行計畫中的 skill（`id/slug/name/content`） |
| `ExecutionPlan` | `resolveExecutionPlan` 的產物：`runId/tenantId/agent/ai/policy/skills/limits` |
| `EnvelopeClaims` | JWT 信封 claims（`iss/aud/sub/jti/iat/nbf/exp/tenant/keyId/allow/limits/policy`） |
| `RunEvent` | SSE 事件聯集型別 |
| `SessionUser` | 登入者（含 `workspaceId` / `workspaceSlug`） |
| `BindingRecord` / `InstallationRecord` | 綁定與安裝的對外形狀 |

### `schemas.ts` — Zod 驗證

| Schema | 說明 |
|--------|------|
| `cubeManifestSchema` | **`.strict()`**：未知欄位一律拒絕。檢查 `schemaVersion=1.0`、id 為小寫點分、版本為 semver、`type` 白名單、`entry`/`configSchema` 為相對路徑且不含 `..`、`permissions` 白名單（`net:https`、`db:own`、`log:write`、`audit:write`、`secret:read:<KEY>`）、`limits` 範圍。 |
| `registerSchema` | 註冊：`displayName`(2–60)、`email`、`password`(8–128) |
| `loginSchema` | 登入：`email`、`password` |
| `apiKeyCreateSchema` | 建立 Key：`name`、`scopes`(enum)、`expiresInDays`(0 表示永久) |
| `runRequestSchema` | 執行請求：`agent?`、`skill?`、`input.messages[]`(1–50 則，每則 ≤20000 字)、`stream`(預設 true)、`metadata?` |
| `workspaceBindingSchema` / `platformBindingSchema` | 綁定：`slot`(enum)、`versionId`、`config`(JSON 字串) |
| `skillSchema` | Skill：slug 規則 `^[a-z0-9][a-z0-9-]{1,40}$`、`name`、`description`、`content`(≤40000)、`enabled` |

### `errors.ts` — 錯誤碼

- `class AppError extends Error`：欄位 `code`、`status`、`details`。
- `Errors` 工廠：`unauthorized`(401)、`forbidden`(403)、`notFound`(404)、`badRequest`(400)、
  `invalidKey`(401)、`quota`(429)、`policy`(403，附 reasons)、`agentUnavailable`(502)、`internal`(500)。

### `ids.ts` — ID／工具

| 函式 | 說明 |
|------|------|
| `newId(prefix)` | `prefix_<base36 時間><8 碼隨機>`，如 `usr_`、`ws_`、`ak_`、`run_`、`jti_`、`au_`、`skill_` |
| `randomToken(bytes=32)` | `base64url` 隨機字串（session / API Key secret） |
| `now()` | `Date.now()` |
| `slugify(input)` | 轉小寫、非英數轉 `-`、裁切 24 字；fallback `"workspace"` |

---

## 2. `@cubeforge/kernel`（Kernel Floor）

**定位**：不可 cube 化的核心。涵蓋路徑、DB、遷移、設定、加密、帳號／API Key、JWT、稽核、
Cube 綁定解析、Skill、Run／用量，以及 Worker 執行主機。

`index.ts` 以 `export * from ...` 匯出全部子模組。

### 2.1 `config.ts` — 路徑

- `interface Paths`：`root/dataDir/systemDb/cubesDir/packagesDir/sharedDb/masterKeyFile/jwtPublicPem`。
- `resolvePaths(root = process.env.CUBEFORGE_ROOT || process.cwd()): Paths`
- `ensureDirs(paths)`：建立 `dataDir/cubesDir/packagesDir`。
- `ensureParent(file)`：建立檔案父目錄。

### 2.2 `db.ts` — SQLite 存取

- `class Store`：包裝 `bun:sqlite` 的 `Database`。
  - `get<T>(sql, ...params)` / `all<T>(sql, ...params)` / `run(sql, ...params)` / `exec(sql)`
  - `transaction<T>(fn)`、`close()`
- `openStore(path)`：`mkdir` 父目錄 → `new Database(path,{create:true})` →
  設定 `PRAGMA journal_mode=WAL`、`foreign_keys=ON`、`busy_timeout=5000` → 執行 `migrate`。
- `getStore(path)`：以 `Map` 快取 Store 實例（同路徑回傳同一實例）。
- `migrate(store)`（內部）：以 `PRAGMA user_version` 為版本號，逐一套用 `MIGRATIONS`。

### 2.3 `migrations.ts` — 遷移

- `MIGRATIONS: string[]`：
  - `[0]` 建 `sys_settings`、`sys_users`、`sys_sessions`、`sys_workspaces`、`sys_api_keys`、
    `sys_cube_versions`、`sys_cube_installations`、`sys_bindings`、`sys_agent_nodes`、
    `sys_audit_logs`、`sys_runs`、`sys_usage_records`、`sys_secrets`、`sys_jwt_keys`。
  - `[1]` 建 `sys_skills` 與索引 `idx_skills_enabled`。

> 表結構細節見 [08-data-model.md](08-data-model.md)。

### 2.4 `settings.ts` — 設定

`getSetting<T>(store,key,fallback)`、`setSetting(store,key,value)`（UPSERT，值為 JSON）、
`isBootstrapComplete(store)`、`markBootstrapComplete(store)`。

> 注意：`isBootstrapComplete` / `markBootstrapComplete` 目前未被任何路由或服務呼叫。

### 2.5 `crypto.ts` — 密碼學工具

| 函式 | 說明 |
|------|------|
| `getMasterKey(masterKeyFile)` | 依序取 `CUBEFORGE_MASTER_KEY`(base64, 32 bytes) → 讀檔 → 否則**隨機產生並以 0600 寫入** |
| `encryptSecret(plain,key)` | AES-256-GCM，格式 `v1:<iv>:<tag>:<ciphertext>`（base64url） |
| `decryptSecret(sealed,key)` | 對應解密 |
| `sha256Hex(data)` | SHA-256 hex（audit hash chain、planHash、checksum） |
| `hashToken(token)` | session token 的 SHA-256 |
| `hmacApiKey(plain,key)` | API Key 的 HMAC-SHA256 |
| `deriveSubkey(key,label)` | `HMAC(key,label)`，用於推導 API Key pepper |
| `safeEqualHex(a,b)` | 定時比較 |
| `stableStringify(value)` | 物件鍵排序的穩定序列化（用於 planHash） |

### 2.6 `auth.ts` — 帳號、工作區、Session、API Key

| 函式 | 說明 |
|------|------|
| `createUser(store,{email,displayName,passwordHash,role})` | email 唯一；回傳 `UserRow` |
| `createWorkspace(store,ownerId,displayName)` | slug 由 `slugify` 產生，衝突時加隨機後綴 |
| `findUserByEmail(store,email)` | 供 auth cube 使用 |
| `createSession(store,userId,meta,ttlMs=7d)` | 產生隨機 token，存 `hashToken(token)`；更新 `last_login_at` |
| `deleteSession` / `getSessionUser` / `purgeExpiredSessions` | session 生命週期；`getSessionUser` 會 join workspace |
| `generateApiKey()` | 格式 `sk_live_<keyId>_<secret>`；prefix 取前 22 字 |
| `createApiKey(store,workspaceId,createdBy,{name,scopes,expiresAt},pepper)` | 存 `hmacApiKey(plain,pepper)` |
| `authenticateApiKey(store,plain,pepper)` | 檢查 `sk_live_` 前綴 → 以 prefix 查 → 定時比較 hash → 檢查撤銷／到期／workspace 狀態；更新 `last_used_at` |
| `revokeApiKey(store,workspaceId,id)` | 以 `revoked_at` 標記 |
| `listApiKeys(store,workspaceId)` | 回傳不含明文的 `ApiKeyView[]` |

### 2.7 `audit.ts` — 稽核（hash chain）

- `writeAudit(store, input): string`：取上一筆 `hash`，計算 `sha256(prevHash + payload)` 寫入。
  欄位 `actor_type/actor_id/workspace_id/action/resource/result/detail_json/hash`。
- `listAudit(store, limit=100)`：由新到舊列出。

### 2.8 `jwt.ts` — 信封簽發與驗證

| 函式 | 說明 |
|------|------|
| `ensureJwtKey(store,masterKey,publicPemPath)` | 若無 active 金鑰，產生 Ed25519 keypair，私鑰以 `encryptSecret` 存入 `sys_jwt_keys`，公鑰寫入檔案 |
| `getActiveJwtKey(store)` | 取最新 active key |
| `signEnvelope(store,masterKey,claims)` | 解密私鑰 → `new SignJWT(claims).setProtectedHeader({alg:"EdDSA",kid,typ:"JWT"})` |
| `verifyEnvelope(token,publicPem,issuer,audience)` | `jwtVerify`（`algorithms:["EdDSA"]`、`clockTolerance:5`） |

> **實作註記**：`signEnvelope` 只設定 protected header 與 claims，**並未透過 `SignJWT` 設定 `exp`／`iat`／`nbf`**；
> 這些值由呼叫端（[execute.ts](../../apps/ai-cubes/src/gateway/execute.ts)）直接放入 claims。
> `verifyEnvelope` 的 `issuer`/`audience`/`clockTolerance` 驗證仍會生效。

### 2.9 `cubes.ts` — 版本、安裝、綁定、解析

| 函式 | 說明 |
|------|------|
| `listCubeVersions(store,{type?,status?})` / `getCubeVersion(store,id)` / `getCubeVersionByRef(store,cubeId,version)` | 版本查詢（`mapVersion` 會 `JSON.parse` manifest） |
| `createInstallation(store,{workspaceId,versionId,config?,isolationLevel?})` | 建立安裝實例（`workspaceId=null` 代表平台級） |
| `getInstallation` / `listInstallations(store,workspaceId\|null)` | 安裝查詢（`InstallationView` 內含 `version`） |
| `setBinding(store,{scope,workspaceId?,slot,installationId,locked?})` | UPSERT（`UNIQUE(scope_key, slot)`）；`scopeKey = "platform"` 或 `workspace:<id>` |
| `getPlatformBinding` / `getWorkspaceBinding` | 讀取綁定 |
| `resolveSlot(store,workspaceId,slot)` | **解析順序**見下 |
| `getInstallationSecret` / `upsertInstallationSecret` | 安裝層級的加密密鑰（`owner_type='installation'`） |
| `resolveExecutionPlan(store,workspaceId,runId,policyDecision,skillSlug?)` | 產生 `ExecutionPlan`；缺少 agent／ai／policy 時丟錯 |

`resolveSlot` 決策：

```text
platform.locked ? 平台安裝
  : 工作區安裝（需屬於該工作區）
  : 平台安裝
  : null
```

`resolveExecutionPlan` 的 `limits`：`maxSteps=8`、`maxTokens`（AI 安裝 config，預設 8192）、
`timeoutMs`（agent manifest，預設 120000）。

### 2.10 `skills.ts` — Skill 儲存

`listSkills` / `listEnabledSkills` / `getSkill` / `getSkillBySlug` / `createSkill` / `updateSkill` /
`setSkillEnabled`。

- `DEFAULT_SKILL`：內建「通用助理」skill（slug `general`，繁體中文行為準則）。
- `seedDefaultSkill(store, createdBy)`：若不存在則建立（**目前未被呼叫**）。

### 2.11 `workspaces.ts` — BYO DB 輔助（預留）

- `provisionSharedDb(paths)`：建立 `data/shared.db` 與 `shared_kv`、`shared_notes` 表。
- `seedSharedData(paths)`：寫入一筆平台公告。

> 兩者目前皆**未被呼叫**；開發者資料庫採 BYO DB，平台不代建。

### 2.12 `runs.ts` — 執行與用量

| 函式 | 說明 |
|------|------|
| `startRun(store,{id,workspaceId,apiKeyId,agentCube,aiCube,model})` | 寫入 `sys_runs`，狀態 `running` |
| `finishRun(store,runId,{status,errorCode,promptTokens,completionTokens,latencyMs})` | 更新狀態與 token／延遲 |
| `recordUsage(store,{...})` | 寫入 `sys_usage_records` |
| `usageSummary(store,workspaceId,days=30)` | 彙總 runs / tokens / latency |
| `recentRuns(store, workspaceId?, limit=20)` | 最近執行 |

### 2.13 `worker-host.ts` — Cube Worker 執行主機

**此檔本身即 Worker 腳本**（被 `new Worker(url)` 載入，透過 `globalThis.onmessage` 接收 `init`）。

- `interface CubeRuntimeSpec`：`{ id, entry, config, secrets? }`
- `interface WorkerBundle`：`{ runId, tenantId, agent, ai, skills[], input, limits }`
- `makeGuardedFetch(baseUrl)`：**白名單 origin 的 fetch**。只允許 `ctx.config.baseUrl` 的 origin，
  其他網域一律丟 `net:https denied`。
- `run(bundle)` 流程：
  1. 動態 `import` agent entry 與 ai entry。
  2. 建立 `aiCtx`（`config/secrets/fetch/log/tenantId`），呼叫 `aiFactory.create(aiCtx)`。
  3. 建立 `agentCtx`（`config/skills/ai/log/tenantId/limits`），呼叫 `agentFactory.create(agentCtx)`。
  4. 呼叫 `agent.run(input)`；若回傳 async iterable，逐一 `postMessage({type:"event",event})`。
  5. 完成後 `postMessage({type:"done"})`；錯誤則 `postMessage({type:"error",message})`。
- 腳本載入時立即 `postMessage({type:"ready"})`。

> **安全註記**：ai cube 的 `ctx.fetch` 已被 origin 白名單約束；`ctx.secrets` 只含本次允許的 key。
> 但 Worker 仍可存取檔案系統與網路，屬非沙箱隔離。

---

## 3. `@cubeforge/cube-loader`

**定位**：Cube 套件的安全檢查、安裝、checksum 與官方 Cube 種子。位於 Kernel Floor。

常數：`MAX_ZIP_BYTES = 50MB`、`MAX_UNZIPPED_BYTES = 80MB`、`RATIO_LIMIT = 200`。

| 函式 | 說明 |
|------|------|
| `readManifestFromDir(dir)` | 讀 `<dir>/cube.json` 並以 `cubeManifestSchema` 驗證 |
| `installCubeFromZip(store,paths,bytes,options?)` | 主安裝流程：大小／解壓比／路徑安全檢查 → manifest 驗證 → entry/configSchema 存在性 → 版本唯一性 → 解壓到 `data/cubes/<id>/<version>/`、原 zip 存 `packages/` → 計算 checksum → 寫 `sys_cube_versions` |
| `installCubeFromDir(store,paths,dir,options?)` | 收集目錄所有檔案 → `zipSync` → 交由 `installCubeFromZip` |
| `seedOfficialCubes(store,paths,root)` | 掃描 `cubes/official/*` 逐一安裝（已存在則略過）。**目前未被呼叫** |
| `zipPathFor` / `cubeDirFor` | 路徑輔助 |
| `verifyCubeChecksum(paths,cubeId,version,expected)` | 對 `packages/<id>@<ver>.zip` 重算 SHA-256 並比對 |

內部：`assertSafePath(path)`（拒絕絕對路徑、`\`、`../`、`/..`、`..` 開頭、`\0`）、
`checksum(bytes)`、`collectFiles(dir)`。

`InstallOptions`：`status?: "published"|"security_hold"|"deprecated"`、`publishedAt?: number|null`。

---

## 4. `@cubeforge/cube-sdk`

**現況：尚未實作**。僅有 `package.json`（`main: src/index.ts`），沒有 `src/` 目錄，
`tsconfig` 的 `@cubeforge/cube-sdk` 別名指向不存在的檔案。

規劃書中的設計樣式為 `defineCube({ type, async create(ctx) {...} })` 與 Host 注入的
`ctx.secrets` / `ctx.assertPermission` / `ctx.fetch` / `ctx.sse`。目前的官方 Cube
（見 [cubes/official](../../cubes/official)）改用**純物件 `export default { async create(ctx) }`** 的形式，
不依賴此 SDK。

---

## 5. `@cubeforge/ui`

僅一個 Tailwind 入口 [app.css](../../packages/ui/src/app.css)：

- `@import "tailwindcss";`
- `@source "../../../apps/ai-cubes/src/**/*.ts";` — 掃描 app 的 TS 檔以產生樣式。
- `@plugin "daisyui" { themes: light --default, dark --prefersdark; }`
- `@plugin "daisyui/theme" { name: "cubeforge"; ... }` — 自訂 OKLCH 配色與圓角。

建置：`bun run build:css` → 輸出到 `apps/ai-cubes/public/app.css`（`--minify`）。
