# 08 · 資料模型

本專案的資料存放分三類：**System SQLite**（Kernel 啟動資料庫）、**Cube Store**（檔案）、
**開發者自備資料庫**（BYO DB，平台不託管）。本章聚焦 System SQLite。

> 資料表定義於 [migrations.ts](../../packages/kernel/src/migrations.ts)（兩個遷移）。`openStore` 會開啟
> WAL、`foreign_keys=ON`、`busy_timeout=5000`。

## 1. 資料存放策略（哪種資料放哪裡）

| 資料 | 存放位置 |
|------|----------|
| 平台帳號（管理員／開發者／訪客） | System SQLite（`sys_users`） |
| Session、API Key、角色 | System SQLite |
| 平台設定、啟動狀態 | System SQLite（`sys_settings`） |
| Cube 註冊表、版本、checksum、審核狀態 | System SQLite（本體在 Cube Store） |
| 安裝、綁定、插槽鎖定 | System SQLite |
| 稽核、用量、run metadata | System SQLite（payload 不落地） |
| 管理員／開發者的業務資料 | 對應的 **db-cube**（BYO DB；SQLite 僅供平台自用） |
| 開發者應用終端使用者帳號 | 開發者選擇的 app-auth-cube + 其 db-cube |
| Cube 設定與密鑰 | System SQLite（AES-256-GCM 加密） |

**界線**：System SQLite 是 Kernel 的啟動資料庫，不是「所有 cube 的共用資料庫」。

## 2. 資料表總覽

### 遷移 `[0]`

| 表 | 主要欄位 | 用途 |
|----|----------|------|
| `sys_settings` | `key`(PK), `value`(JSON), `updated_at` | 平台 key/value 設定 |
| `sys_users` | `id`(PK), `email`(UNIQUE), `display_name`, `password_hash`, `role`, `status`, `created_at`, `last_login_at` | 平台帳號（密碼為 argon2id hash，由 auth cube 產生） |
| `sys_sessions` | `id`(PK), `user_id`(FK), `token_hash`(UNIQUE), `expires_at`, `created_at`, `ip`, `user_agent` | Session（只存 token hash）；索引 `idx_sessions_token` |
| `sys_workspaces` | `id`(PK), `owner_id`(FK), `name`, `slug`(UNIQUE), `status`, `created_at` | 開發者工作區 |
| `sys_api_keys` | `id`(PK), `workspace_id`(FK), `created_by`(FK), `name`, `prefix`, `key_hash`(UNIQUE), `scopes`, `created_at`, `last_used_at`, `expires_at`, `revoked_at` | API Key（存 HMAC-SHA256）；索引 `idx_api_keys_prefix` |
| `sys_cube_versions` | `id`(PK), `cube_id`, `version`, `type`, `name`, `manifest_json`, `zip_path`, `checksum`, `size_bytes`, `status`, `published_at`, `created_at`，`UNIQUE(cube_id,version)` | Cube 版本註冊表；索引 `idx_cube_versions_type` |
| `sys_cube_installations` | `id`(PK), `workspace_id`(FK, nullable), `cube_version_id`(FK), `config_json`, `status`, `isolation_level`, `created_at` | 安裝實例（`workspace_id=null` 為平台級） |
| `sys_bindings` | `id`(PK), `scope`(`platform`\|`workspace`), `scope_key`, `workspace_id`, `slot`, `installation_id`(FK), `locked`, `priority`, `created_at`，`UNIQUE(scope_key,slot)` | 插槽綁定 |
| `sys_agent_nodes` | `id`(PK), `name`, `base_url`, `public_key`, `status`, `last_heartbeat_at`, `created_at` | Agent 節點（多節點預留） |
| `sys_audit_logs` | `id`(PK), `ts`, `actor_type`, `actor_id`, `workspace_id`, `action`, `resource`, `result`, `detail_json`, `hash` | 稽核（hash chain）；索引 `idx_audit_ts` |
| `sys_runs` | `id`(PK), `workspace_id`, `api_key_id`, `agent_cube`, `ai_cube`, `model`, `status`, `error_code`, `prompt_tokens`, `completion_tokens`, `latency_ms`, `started_at`, `finished_at` | 執行紀錄（**不存完整 prompt**）；索引 `idx_runs_workspace` |
| `sys_usage_records` | `id`(PK), `ts`, `workspace_id`, `run_id`, `model`, `prompt_tokens`, `completion_tokens`, `latency_ms`, `status` | 用量；索引 `idx_usage_ws` |
| `sys_secrets` | `id`(PK), `owner_type`, `owner_id`, `key`, `value_enc`, `created_at`, `updated_at`，`UNIQUE(owner_type,owner_id,key)` | 加密密鑰（`owner_type='installation'`） |
| `sys_jwt_keys` | `id`(PK), `kid`(UNIQUE), `alg`, `public_pem`, `private_pem_enc`, `active`, `created_at` | JWT Ed25519 金鑰（私鑰加密） |

### 遷移 `[1]`

| 表 | 主要欄位 | 用途 |
|----|----------|------|
| `sys_skills` | `id`(PK), `slug`(UNIQUE), `name`, `description`, `content`, `enabled`, `created_by`, `created_at`, `updated_at` | Skill 紀錄；索引 `idx_skills_enabled` |

## 3. 實體關係

```mermaid
erDiagram
  sys_users ||--o{ sys_sessions : "has"
  sys_users ||--o{ sys_workspaces : "owns"
  sys_workspaces ||--o{ sys_api_keys : "has"
  sys_cube_versions ||--o{ sys_cube_installations : "installed as"
  sys_cube_installations ||--o{ sys_bindings : "bound by"
  sys_workspaces ||--o{ sys_cube_installations : "workspace scope"
  sys_cube_installations ||--o{ sys_secrets : "has secrets"
  sys_workspaces ||--o{ sys_runs : "runs"
  sys_runs ||--o| sys_usage_records : "aggregated"
```

## 4. 綁定與解析的資料流

```text
sys_cube_versions (cube_id@version#checksum)
        │  安裝
        ▼
sys_cube_installations (workspace_id=null → 平台；否則 → 工作區)  ──►  sys_secrets (加密設定／密鑰)
        │  綁定
        ▼
sys_bindings (scope_key='platform' | 'workspace:<id>', slot, locked)
        │  resolveSlot(workspaceId, slot)
        ▼
InstallationView ──► resolveExecutionPlan ──► ExecutionPlan ──► EnvelopeClaims
```

解析規則（[cubes.ts `resolveSlot`](../../packages/kernel/src/cubes.ts)）：
`platform.locked` → 平台；否則工作區綁定；否則平台；否則 null。

## 5. 角色與權限矩陣

角色定義於 `sys_users.role`（CHECK 白名單）：`system_admin`、`developer`、`guest`。
程式碼中的強制點為 `requireAdmin` / `requireDeveloper`（[middleware/session.ts](../../apps/ai-cubes/src/middleware/session.ts)）。

| 能力 | system_admin | developer | guest |
|------|:---:|:---:|:---:|
| 管理平台使用者／角色 | ✅ | ❌ | ❌ |
| 匯入／發布／下架 cube | ✅ | ❌ | ❌ |
| 瀏覽／安裝已發布 cube | ✅ | ✅ | 僅瀏覽 |
| 設定平台級綁定 | ✅ | ❌ | ❌ |
| 設定工作區級綁定 | ✅（可代管） | ✅（僅自己） | ❌ |
| 建立／撤銷 API Key | ✅ | ✅（自己的） | ❌ |
| 呼叫 Agent API | ✅ | ✅（依 scopes） | 僅 Demo（未實作） |
| 檢視全平台稽核與用量 | ✅ | ❌ | ❌ |
| 檢視自己工作區用量 | ✅ | ✅ | ❌ |
| 設定工作區 db-cube / app-auth-cube | ✅ | ✅ | ❌ |

> **auth 未綁定時的例外**：`sessionMiddleware` 會把任何存取者設為 `VIRTUAL_ADMIN`（`system_admin`），
> 因此五插槽就緒前，所有 `/admin/*` 操作皆可用。這是刻意的引導部署流程。

## 6. API Key 規格

| 項目 | 實作 |
|------|------|
| 格式 | `sk_live_<keyId>_<secret>`（`generateApiKey`），prefix 取前 22 字 |
| 儲存 | `hmacApiKey(plain, apiKeyPepper)`；`apiKeyPepper = HMAC(masterKey, "api-key-pepper")` |
| 查詢 | 以 `prefix` 定位，再 `safeEqualHex` 定時比較 |
| Scopes | `runs:create`、`runs:read`、`models:list`（`apiKeyCreateSchema` 白名單） |
| 到期 | `expires_at`（可為 null）；`expiresInDays=0` 表示永久 |
| 撤銷 | `revoked_at` 標記，撤銷後 `authenticateApiKey` 直接拒絕 |
| 顯示 | 僅建立當下回傳一次明文，之後只顯示 prefix |

> `rotate`（輪替）端點在規劃書中有描述，但**目前程式碼尚未提供**。

## 7. 稽核 hash chain

`writeAudit`：`hash = sha256(prevHash + payloadJSON)`，`prevHash` 取最新一筆的 `hash`。
`payloadJSON` 為 `{id, ts, actorType, actorId, workspaceId, action, resource, result, detail}`。
任何中間紀錄被竄改都會導致後續 hash 不一致（可用於驗證）。

## 8. 索引重點

| 索引 | 目的 |
|------|------|
| `idx_sessions_token` | 以 token hash 快速查 session |
| `idx_api_keys_prefix` | 以 prefix 快速查 API Key |
| `idx_cube_versions_type(type,status)` | 依類型／狀態列 Cube |
| `idx_audit_ts` | 依時間列稽核 |
| `idx_runs_workspace(workspace_id, started_at)` | 工作區執行歷史 |
| `idx_usage_ws(workspace_id, ts)` | 工作區用量彙總 |
| `idx_skills_enabled(enabled, updated_at)` | 列啟用中的 skill |

SQLite 以 WAL 模式與 `busy_timeout` 降低多租戶下的鎖競爭；目前無獨立 writer 佇列。
