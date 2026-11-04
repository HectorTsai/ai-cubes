# 09 · 路由與 API

## 1. 路由總表

### 主網站（公開）

| 方法 | 路徑 | 驗證 | 說明 |
|------|------|------|------|
| GET | `/` | 無 | 產品首頁 |
| GET | `/docs` | 無 | API 文件頁 |
| GET | `/login` | 無 | auth 未綁定時轉 `/admin`；已登入轉首頁 |
| POST | `/login` | 無 | 登入，成功設 session cookie |
| GET | `/register` | 無 | 註冊頁 |
| POST | `/register` | 無 | 註冊後建立工作區並登入 |
| POST | `/logout` | Session | 登出 |
| GET | `/assets/app.css` | 無 | Tailwind 建置產物 |

### 開發者控制台 `/app/*`（Session + `requireDeveloper`）

| 方法 | 路徑 | 說明 |
|------|------|------|
| GET | `/app` | 儀表板 |
| GET | `/app/keys` | API Key 列表 |
| POST | `/app/keys` | 建立 Key（回一次性明文） |
| POST | `/app/keys/:id/revoke` | 撤銷 Key |
| GET | `/app/catalog` | Cube 目錄 |
| POST | `/app/catalog/:id/install` | 安裝到工作區 |
| GET | `/app/bindings` | 工作區綁定 |
| POST | `/app/bindings/:slot` | 設定／清除工作區綁定 |
| GET | `/app/playground` | Playground |
| POST | `/app/playground/run` | 以 session 身分執行（回 SSE 或 JSON） |
| GET | `/app/usage` | 用量 |

### 管理後台 `/admin/*`（Session + `requireAdmin`）

| 方法 | 路徑 | 說明 |
|------|------|------|
| GET | `/admin` | 平台總覽 |
| GET | `/admin/users` | 使用者列表 |
| POST | `/admin/users/:id/status` | 停權／恢復 |
| GET | `/admin/cubes` | Cube 資源庫 |
| POST | `/admin/cubes/upload` | 上傳並發布 zip |
| POST | `/admin/cubes/:id/status` | 切換版本狀態 |
| GET | `/admin/bindings` | 平台插槽綁定 |
| POST | `/admin/bindings/:slot` | 設定／清除平台綁定 |
| GET | `/admin/ai` | 平台 AI 設定 |
| POST | `/admin/ai` | 更新 AI 設定與金鑰 |
| GET | `/admin/skills` | Skill 列表 |
| POST | `/admin/skills` | 新增 Skill |
| GET | `/admin/skills/:id` | 編輯頁 |
| POST | `/admin/skills/:id` | 更新 Skill |
| POST | `/admin/skills/:id/toggle` | 啟停 Skill |
| GET | `/admin/audit` | 稽核日誌 |

### 公開 API `/v1/*`（API Key）

| 方法 | 路徑 | Scope | 說明 |
|------|------|-------|------|
| POST | `/v1/runs` | `runs:create` | 建立執行；SSE 或 JSON |
| GET | `/v1/models` | `models:list` | 列出目前工作區的 AI 模型 |

### 內部區（只監聽 `127.0.0.1:8788`）

| 方法 | 路徑 | 驗證 | 說明 |
|------|------|------|------|
| GET | `/healthz` | 無 | `{ ok, node, activeRuns }` |
| POST | `/internal/v1/runs` | Bearer JWT 信封 | 執行；實際由公開區程序內呼叫 `handleInternalRun` |

> 規劃書列出的部分端點（`/v1/auth/*`、`/v1/api-keys/*`、`/v1/me`、`/v1/catalog`、
> `/v1/workspace/*`、`/v1/runs/:id`、`/v1/usage`、`/v1/chat/completions`）在**目前程式碼中尚未實作**——
> 對應功能改以控制台 HTML 路由（`/app/*`、`/admin/*`）提供。

## 2. `POST /v1/runs` 規格

請求：

```http
POST /v1/runs HTTP/1.1
Authorization: Bearer sk_live_<keyId>_<secret>
Content-Type: application/json
Accept: text/event-stream

{
  "agent": "default",
  "skill": "general",
  "input": { "messages": [ { "role": "user", "content": "你好" } ] },
  "stream": true,
  "metadata": { "traceId": "..." }
}
```

驗證：`runRequestSchema`（strict）。`messages` 1–50 則、每則 ≤20000 字、role ∈ {system,user,assistant}。

### SSE 事件

| event | data 範例 |
|-------|-----------|
| `run.started` | `{"type":"run.started","runId":"run_...","agent":"official.agent.react","model":"gpt-4.1-mini"}` |
| `message.delta` | `{"type":"message.delta","delta":"你好"}` |
| `tool.started` | `{"type":"tool.started","tool":"web_search","argsSummary":"..."}` |
| `tool.completed` | `{"type":"tool.completed","tool":"web_search","ok":true}` |
| `usage` | `{"type":"usage","promptTokens":123,"completionTokens":45}` |
| `run.completed` | `{"type":"run.completed","finishReason":"stop","latencyMs":1234}` |
| `run.failed` | `{"type":"run.failed","code":"policy.denied","message":"..."}` |

### 非串流回應（`stream:false`）

```json
{
  "id": "run_...",
  "object": "run",
  "status": "completed",
  "model": "gpt-4.1-mini",
  "output": "串接後的回覆",
  "usage": { "promptTokens": 12, "completionTokens": 30 },
  "error": null
}
```

## 3. `GET /v1/models`

```json
{ "object": "list", "data": [ { "id": "gpt-4.1-mini", "object": "model", "owned_by": "ai-cubes" } ] }
```

模型 id 取自工作區 `ai` 插槽安裝的 config `model`。

## 4. 信封 JWT 規格

```jsonc
{
  "iss": "http://localhost:8787",
  "aud": "ai-cubes:internal",
  "sub": "ws_01J...",
  "jti": "jti_...",
  "iat": 1767225600,
  "nbf": 1767225600,
  "exp": 1767225660,          // iat + 60
  "tenant": "ws_01J...",
  "keyId": "ak_01J...",       // 使用者身分執行時為 null
  "allow": {
    "cubes": [
      "official.agent.react@1.0.0#<sha256>",
      "official.ai.openai-compatible@1.0.0#<sha256>",
      "official.policy.basic@1.0.0#<sha256>"
    ],
    "models": ["gpt-4.1-mini"],
    "tools": []
  },
  "limits": { "maxSteps": 8, "maxTokens": 8192, "timeoutMs": 120000 },
  "policy": { "decision": "allow", "reasons": [], "auditId": "au_...", "planHash": "<sha256>" }
}
```

驗證規則見 [06-execution-flow.md](06-execution-flow.md) §3。

## 5. 錯誤碼

`AppError.code` 使用穩定字串；HTTP 狀態與錯誤碼分離，方便客戶端處理。

| code | HTTP | 來源 |
|------|------|------|
| `auth.unauthorized` | 401 | `requireUser`、`Errors.unauthorized` |
| `auth.forbidden` | 403 | `requireAdmin` / scope 不足 |
| `auth.invalid_key` | 401 | API Key 無效／撤銷／過期 |
| `resource.not_found` | 404 | `Errors.notFound`、`app.notFound` |
| `request.bad_request` | 400 | schema 驗證失敗 |
| `quota.exceeded` | 429 | `Errors.quota`（目前未被觸發） |
| `policy.denied` | 403 | 第一道稽核 deny |
| `agent.unavailable` | 502 | 內部區不可用 |
| `system.internal` | 500 | 未預期錯誤／`Errors.internal` |
| `platform.not_ready` | 503 | 插槽未綁定齊全 |
| `ai.secret_missing` | 503 | AI 金鑰未設定 |
| `cube.*` | 400/409 | cube-loader 驗證／安裝錯誤 |
| `internal.*` | 依情況 | 內部區驗證與執行錯誤（見 §6） |

## 6. 內部區錯誤碼

| code | HTTP | 意義 |
|------|------|------|
| `internal.missing_token` | 401 | 缺 Bearer |
| `internal.bad_request` | 400 | JSON 無效或缺 plan/input |
| `internal.key_missing` | 503 | 公鑰不存在 |
| `internal.invalid_token` | 401 | 簽章／aud／iss／exp／壽命不合規 |
| `internal.replay` | 409 | jti 重放 |
| `internal.tenant_mismatch` | 403 | tenant 不符 |
| `internal.plan_tampered` | 403 | planHash 不符 |
| `internal.cube_not_allowed` | 403 | cube 不在信封 allowlist |
| `internal.cube_checksum` | 403 | checksum 不符 |
| `internal.cube_path` | 403 | entry 逃出目錄 |
| `internal.cube_missing` | 503 | 目錄／entry 不存在 |
| `internal.secret_error` | 500 | 解密失敗 |
| `internal.busy` | 429 | 併發超限 |
| `internal.not_found` | 404 | 未知內部路徑 |

## 7. 回應格式慣例

- **JSON 錯誤**：`{ "error": { "code", "message", "details" } }`。
- **HTML 錯誤**：`errorPage(status, message)`（轉義後輸出）。
- **SSE**：`content-type: text/event-stream`，並帶
  `cache-control: no-cache, no-transform`、`connection: keep-alive`、`x-accel-buffering: no`。
