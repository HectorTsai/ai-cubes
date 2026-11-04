# 07 · Cube 系統

## 1. Cube 是什麼

Cube 是一個可獨立版本化、壓縮成 zip 的可插拔能力單元，包含 manifest、程式碼或宣告式內容、
設定 schema，以及選用的遷移腳本。

### Cube 類型與 capability

| 類型 | 提供的 capability | 核心介面（概念） | 使用者 |
|------|------------------|------------------|--------|
| `db-cube` | `db.provider` | `ping()`、`describe()` | 平台共用資料（BYO DB 由開發者自備） |
| `ai-cube` | `ai.provider` | `streamChat(req, signal)`（可選 `listModels`/`embed`） | agent cube |
| `agent-cube` | `agent.runtime` | `run(input) → AsyncIterable<RunEvent>` | 內部區 Runner |
| `auth-cube` | `auth.provider` | `verify`、`login`、`register`、`issueToken`、`describe?` | 公開區（平台登入） |
| `policy-cube` | `policy.hook` | `evaluate(input) → {decision, reasons}` | 公開區（第一道稽核） |
| `tool-cube` | `tool.provider` | `invoke()` | 後續版本 |

### 套件結構

```text
my-cube-1.0.0.zip
├─ cube.json                 # manifest（必要）
├─ config.schema.json        # 設定 JSON Schema（必要，須與 manifest.configSchema 一致）
├─ dist/index.js             # entry（程式型 cube 必要）
├─ migrations/               # 選用
├─ assets/                   # 選用
└─ README.md
```

## 2. Manifest schema

定義於 [schemas.ts `cubeManifestSchema`](../../packages/shared/src/schemas.ts)，**`.strict()` 拒絕未知欄位**：

| 欄位 | 規則 |
|------|------|
| `schemaVersion` | 必須是字面值 `"1.0"` |
| `id` | `^[a-z0-9][a-z0-9.-]{2,80}$`（小寫點分，如 `official.ai.openai-compatible`） |
| `name` | 1–120 字 |
| `version` | semver（可帶 `-`/`+` 後綴） |
| `type` | `CubeType` 白名單 |
| `apiVersion` | `^\^?[0-9]+(\.[0-9]+){0,2}$` |
| `runtime` | `"worker"` \| `"inline"` |
| `entry` | 選用；相對路徑（非 `/` 開頭、不含 `..`） |
| `configSchema` | 選用；同上限制 |
| `provides` / `requires` | `{capability, version}[]`，各 ≤16 |
| `permissions` | 白名單：`net:https`、`db:own`、`log:write`、`audit:write`、`secret:read:<KEY>`，≤16 |
| `secrets` | `{key: ^[A-Z0-9_]{2,64}$, required: boolean}[]`，≤16 |
| `limits` | `{timeoutMs(1s–10min), maxConcurrency(1–128), memoryMb(16–4096)}` |
| `owner` / `license` / `description` | 選用 |
| `defaultConfig` | 選用；任意物件 |

### Manifest 範例（官方 AI Cube）

```json
{
  "schemaVersion": "1.0",
  "id": "official.ai.openai-compatible",
  "name": "OpenAI 相容 AI Cube",
  "version": "1.0.0",
  "type": "ai-cube",
  "apiVersion": "^1.0.0",
  "runtime": "worker",
  "entry": "dist/index.js",
  "configSchema": "config.schema.json",
  "provides": [{ "capability": "ai.provider", "version": "1.0" }],
  "requires": [],
  "permissions": ["net:https", "secret:read:OPENAI_API_KEY", "log:write", "audit:write"],
  "secrets": [{ "key": "OPENAI_API_KEY", "required": true }],
  "limits": { "timeoutMs": 120000, "maxConcurrency": 8, "memoryMb": 256 },
  "owner": "Ai-Cubes",
  "license": "internal",
  "description": "支援任何 OpenAI Chat Completions 相容端點。",
  "defaultConfig": { "baseUrl": "https://api.openai.com/v1", "model": "gpt-4.1-mini", "temperature": 0.7, "maxTokens": 4096 }
}
```

## 3. 生命週期

```mermaid
stateDiagram-v2
  [*] --> Validating: 上傳 zip
  Validating --> Rejected: manifest / 路徑 / 壓縮比失敗
  Validating --> Published: 通過並發布
  Published --> SecurityHold: 安全下架
  SecurityHold --> Published: 重新發布
  Published --> Deprecated: 下架
```

- 版本**不可變**：`sys_cube_versions` 有 `UNIQUE(cube_id, version)`，重複上傳同號版本會被拒（`cube.version_exists`, 409）。
- 安裝狀態（`sys_cube_installations.status`）：`active` / `disabled` / `quarantined`。
- 版本狀態（`sys_cube_versions.status`）：`published` / `security_hold` / `deprecated`。
- 隔離等級（`isolation_level`）：`worker` / `subprocess` / `container`（MVP 皆 `worker`）。

## 4. 驗證管線（`installCubeFromZip`）

對應規劃書 §9.2，實際實作於 [cube-loader/src/index.ts](../../packages/cube-loader/src/index.ts)：

| 步驟 | 實作 | 錯誤碼 |
|------|------|--------|
| ZIP 大小 | `> 50MB` 拒絕 | `cube.too_large` |
| 解壓 | `unzipSync` 失敗 | `cube.invalid_zip` |
| 路徑安全 | `assertSafePath`：拒絕對路徑、`\`、`../`、`/..`、`..` 開頭、`\0` | `cube.invalid_path` |
| 壓縮炸彈 | 解壓總量 > 80MB 或比率 > 200 | `cube.zip_bomb` |
| Manifest 存在 | 必須有 `cube.json` | `cube.missing_manifest` |
| Manifest 驗證 | `cubeManifestSchema`（strict） | `cube.invalid_manifest` |
| 程式型 entry | `ai/agent/db/auth/policy-cube` 必須宣告 `entry` 且檔案存在 | `cube.missing_entry` |
| config schema | 若宣告 `configSchema`，檔案必須存在 | `cube.missing_schema` |
| 版本唯一 | `getCubeVersionByRef` 不得已存在 | `cube.version_exists` |
| 落地 | 解壓到 `data/cubes/<id>/<version>/`，zip 存 `data/cubes/packages/<id>@<ver>.zip` | — |
| checksum | `sha256(zip)` 寫入 `sys_cube_versions.checksum` | — |

> 規劃書提到的**靜態掃描（`child_process` / `eval` 偵測）與沙箱冒煙測試尚未實作**；
> 目前保護來自「只載入第一方、管理員匯入的 Cube」＋路徑／manifest 嚴格驗證。

## 5. 動態載入與執行位置

| Cube 類型 | 由誰載入 | 位置 | 載入方式 |
|-----------|----------|------|----------|
| `agent-cube` | 內部區 | Worker | `new Worker(worker-host)` → Worker 內 `import(entry)` |
| `ai-cube` | 內部區 | Worker | 同上（由 agent cube 透過 `ctx.ai` 使用） |
| `policy-cube` | 公開區 | 主程序 | `gateway/policy.ts` 直接 `import(entry)` 並快取 |
| `auth-cube` | 公開區 | 主程序 | `services/platform-auth.ts` 直接 `import(entry)` 並快取 |
| `db-cube` | （MVP 未接線） | — | 目前僅有 `ping`/`describe` 殼 |

## 6. 隔離等級與安全邊界（重要）

| 等級 | 做法 | 適用 | MVP |
|------|------|------|-----|
| A. Worker | 同程序內 Worker，能力以 host API 注入 | 官方或已審核 cube | ✅ 目前採用 |
| B. 子程序 | 獨立程序 + 專屬 UID + 唯讀掛載 + 白名單代理 | 第三方未審核 cube | 第二階段 |
| C. 容器 | 一 cube 一容器、網路／檔案系統隔離 | 公開市集 | 後續 |

**必須明確承認：Bun Worker 不是安全沙箱。** 安全性來自：

1. 只載入已審核的第一方 cube。
2. 不暴露危險 API（`Bun.file`、`child_process`），改以能力物件注入。
3. `ctx.fetch` 以 origin 白名單約束出網（見 `makeGuardedFetch`）。
4. `ctx.secrets` 只含本次允許的密鑰（AI 金鑰只給 ai cube）。
5. 信封 `allow.cubes` + checksum 驗證。
6. entry 路徑不得逃出 cube 目錄（`assertInside`）。

若未來要允許任意開發者上傳可執行程式碼，**B 級子程序隔離是上線前的必要條件**。

## 7. 官方 Cube 一覽

| Cube | id | 類型 | entry | 主要設定 |
|------|----|------|-------|----------|
| [ai-openai-compatible](../../cubes/official/ai-openai-compatible) | `official.ai.openai-compatible` | ai-cube | `dist/index.js` | `baseUrl`、`model`、`temperature`、`maxTokens`；密鑰 `OPENAI_API_KEY` |
| [agent-react](../../cubes/official/agent-react) | `official.agent.react` | agent-cube | `dist/index.js` | `temperature` |
| [db-sqlite](../../cubes/official/db-sqlite) | `official.db.sqlite` | db-cube | `dist/index.js` | `engine`（`sqlite`） |
| [auth-local](../../cubes/official/auth-local) | `official.auth.local` | auth-cube | `dist/index.js` | `mode`(`password`)、`sessionTtlHours`(預設 168) |
| [policy-basic](../../cubes/official/policy-basic) | `official.policy.basic` | policy-cube | `dist/index.js` | `maxInputBytes`、`blockInjection`、`maskPii` |

### 官方 Cube 行為摘要

- **ai-openai-compatible**：`create(ctx)` 回傳 `streamChat(req, signal)`；以 `ctx.fetch` 呼叫
  `${baseUrl}/chat/completions`（`stream:true`、`stream_options.include_usage`），
  解析 SSE，`yield {type:"delta",text}` 與最終 `{type:"done",usage}`。無 usage 時以字數估算。
- **agent-react**：`create(ctx)` 回傳 `run(input)`（async generator）。把 `ctx.skills[].content`
  作為 system prompt，接上使用者的 messages，呼叫 `ctx.ai.streamChat`，轉為 `message.delta` 與 `usage`。
- **auth-local**：以 `Bun.password`（argon2id，memoryCost 65536、timeCost 3）處理憑證；
  帳號資料透過 `ctx.accounts`（System SQLite），session 透過 `ctx.sessions.issue` 簽發。
- **policy-basic**：`evaluate(input)` 檢查 payload 大小與 prompt-injection 正則（中英文），
  回傳 `{decision, reasons}`。
- **db-sqlite**：MVP 殼，`ping()` 與 `describe()`，宣告 `db:own` 權限；平台共用資料用（BYO DB 由開發者自備）。

## 8. Skill（不是 Cube）

Skill 以 System SQLite 的 `sys_skills` 保存，**不進資源庫、不壓縮、不佔插槽、不參與 checksum**。

| 欄位 | 說明 |
|------|------|
| `id` / `slug` | 內部 ID 與 API 選用名稱（`^[a-z0-9][a-z0-9-]{1,40}$`） |
| `name` / `description` | 後台顯示名稱與說明 |
| `content` | Markdown 指令內容（角色、行為準則、回覆格式） |
| `enabled` | 是否納入執行計畫 |
| `created_by` / `created_at` / `updated_at` | 維護資訊 |

流程：

1. 管理員在 `/admin/skills` 維護 skill（新增／編輯／啟停）。
2. 公開區解析執行請求時，以 `request.skill`（slug）選用單一 skill；未指定則帶入**所有啟用中**的 skill。
3. skill 的 `id/slug/name/content` 放入執行計畫，隨信封交給內部區。
4. 內部區只把內容注入 agent cube 的 system prompt，不讀檔、不載入程式碼。

內建預設 skill：`general`（「通用助理」，繁體中文）。

## 9. Cube 儲存與路徑

| 路徑 | 內容 |
|------|------|
| `data/cubes/<cubeId>/<version>/...` | 解壓後的完整目錄（entry 由此 `import`） |
| `data/cubes/packages/<cubeId>@<version>.zip` | 原始 zip（`verifyCubeChecksum` 由此外算） |
| `sys_cube_versions` | metadata：id、type、manifest_json、zip_path、checksum、size、status |
| `sys_cube_installations` | 安裝實例：workspace_id（null=平台）、config_json、status、isolation_level |
| `sys_bindings` | 插槽 → 安裝 對應（`UNIQUE(scope_key, slot)`） |
| `sys_secrets` | 安裝層級密鑰（`owner_type='installation'`，AES-256-GCM） |
