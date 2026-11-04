# 06 · 執行流程

本章說明一次 `/v1/runs`（或 Playground）從請求進入到 SSE 回傳的完整鏈路。

## 1. 請求時序

```mermaid
sequenceDiagram
  autonumber
  participant D as 開發者應用
  participant A as 公開區
  participant DB as System SQLite
  participant I as 內部區
  participant W as Cube Worker
  participant M as AI Provider

  D->>A: POST /v1/runs (API Key + Accept: text/event-stream)
  A->>DB: authenticateApiKey（prefix 查 → HMAC 比對 → 到期/撤銷/workspace 檢查）
  A->>A: evaluatePolicy（policy cube 或 fallback）
  A->>A: resolveExecutionPlan（agent/ai/policy 插槽 + skills）
  A->>DB: 讀 AI 安裝的加密 OPENAI_API_KEY
  A->>A: 簽發 JWT（exp=iat+60、單次 jti、aud=ai-cubes:internal、planHash）
  A->>DB: startRun（status=running）
  A->>I: handleInternalRun(token, plan, sealed, input)
  I->>I: 驗簽 / exp-iat≤120 / jti 重放 / tenant / planHash / allow.cubes / checksum / 併發
  I->>I: 解密 sealed.aiApiKey
  I->>W: new Worker(worker-host) + postMessage(init bundle)
  W->>M: streamChat（ctx.fetch 白名單 origin）
  M-->>W: token stream
  W-->>I: postMessage(event: message.delta / usage)
  I-->>A: SSE frames
  A-->>D: SSE（同時解析 usage/completed 落帳）
  A->>DB: finishRun + recordUsage + writeAudit
```

## 2. 公開區：`executeRun`

（完整說明見 [05-app-modules.md](05-app-modules.md) §6）

| 階段 | 位置 | 失敗時的錯誤碼 |
|------|------|----------------|
| 解析 actor | `resolveActor` | `auth.invalid_key`(401) / `auth.unauthorized`(401) |
| 第一道稽核 | `evaluatePolicy` | `policy.denied`(403) |
| 解析執行計畫 | `resolveExecutionPlan` | `request.bad_request` / `platform.not_ready`(503) |
| AI 密鑰解析 | `getInstallationSecret` | `ai.secret_missing`(503) |
| 稽核 + 簽發信封 | `signEnvelope` | — |
| 呼叫內部區 | `handleInternalRun` | `agent.unavailable`(502) |

## 3. 內部區：`handleInternalRun` 驗證清單

依序（任一失敗即中斷）：

| # | 檢查 | 失敗回應 |
|---|------|----------|
| 1 | 公鑰檔 `jwt-public.pem` 存在 | 503 `internal.key_missing` |
| 2 | `verifyEnvelope`（簽章 / iss / aud / exp，時鐘容差 5s） | 401 `internal.invalid_token` |
| 3 | `0 < exp - iat ≤ 120` | 401 `internal.invalid_token` |
| 4 | `jti` 未被使用 | 409 `internal.replay` |
| 5 | `plan` 與 `input.messages` 齊備 | 400 `internal.bad_request` |
| 6 | `plan.tenantId === claims.tenant` | 403 `internal.tenant_mismatch` |
| 7 | `sha256(stableStringify(plan)) === claims.policy.planHash` | 403 `internal.plan_tampered` |
| 8 | 三個 cube ref ∈ `claims.allow.cubes` | 403 `internal.cube_not_allowed` |
| 9 | 各 cube zip checksum 相符（結果快取） | 403 `internal.cube_checksum` |
| 10 | 併發未超限 | 429 `internal.busy` |
| 11 | 解密 `sealed.aiApiKey` | 500 `internal.secret_error` |
| 12 | cube 目錄、entry、entry 不逃出目錄 | 503 / 403 `internal.cube_*` |

通過後：`usedJti.set(jti, exp*1000)`、`activeRuns.count += 1`，建立 SSE 串流並啟動 Worker。

## 4. Worker bundle 內容

`postMessage({ type:"init", bundle })`（[worker-host.ts](../../packages/kernel/src/worker-host.ts)）：

```jsonc
{
  "runId": "run_...",
  "tenantId": "ws_...",
  "agent": { "id":"official.agent.react", "entry":"<abs path>", "config":{...}, "secrets":{} },
  "ai":    { "id":"official.ai.openai-compatible", "entry":"<abs path>", "config":{...},
             "secrets":{ "OPENAI_API_KEY":"<decrypted>" } },
  "skills":[{ "id":"skill_...", "slug":"general", "name":"通用助理", "content":"# 通用助理..." }],
  "input": { "messages":[{"role":"user","content":"你好"}] },
  "limits":{ "maxSteps":8, "maxTokens":8192, "timeoutMs":120000 }
}
```

- **只有 ai cube 拿得到密鑰**；agent cube 的 `secrets` 為空（最小揭露）。
- agent cube 透過 `ctx.ai` 呼叫 ai cube，而非自行持有模型金鑰。

## 5. Worker 內部執行

```mermaid
flowchart LR
  init[onmessage init] --> importAi[import ai entry]
  importAi --> createAi[aiFactory.create aiCtx]
  createAi --> importAgent[import agent entry]
  importAgent --> createAgent[agentFactory.create agentCtx]
  createAgent --> runAgent[agent.run input]
  runAgent -->|async iterable| post[postMessage event]
  post --> done[postMessage done]
```

- `aiCtx`：`{ id, config, secrets, fetch(白名單), log, tenantId }`
- `agentCtx`：`{ id, config, skills, ai, log, tenantId, limits }`
- `agent-react` 的行為：把每個 skill 的 `content` 作為 `system` message 前綴，接上使用者 messages，
  呼叫 `ctx.ai.streamChat(...)`，把 `delta` 轉為 `message.delta`、把 `done.usage` 轉為 `usage` 事件。

## 6. SSE 事件序列（正常情況）

```text
event: run.started
data: {"type":"run.started","runId":"run_...","agent":"official.agent.react","model":"mock-1"}

event: message.delta
data: {"type":"message.delta","delta":"（Mock）"}

event: usage
data: {"type":"usage","promptTokens":12,"completionTokens":30}

event: run.completed
data: {"type":"run.completed","finishReason":"stop","latencyMs":1234}
```

失敗時：

```text
event: run.failed
data: {"type":"run.failed","code":"run.timeout","message":"執行逾時"}
```

可能的失敗碼：`run.timeout`（逾時）、`cube.runtime_error`（cube 拋錯）、`cube.worker_error`（Worker 崩潰）。
`execute.ts` 端另有 `stream.error`、`run.cancelled`。

## 7. 落帳與稽核

`finalize()`（冪等，只跑一次）在串流結束／取消／錯誤時觸發：

1. `finishRun` → 更新 `sys_runs`（status、tokens、latency）。
2. `recordUsage` → 寫 `sys_usage_records`。
3. `writeAudit`（`action="run.execute"`）→ 含 model、status、tokens、latency、auditId。

加上請求階段的 `run.request` 稽核，一次成功執行會有 **2 筆**稽核；被政策拒絕時為 `run.policy_denied`。

## 8. 非串流模式

請求帶 `"stream": false` 時：

- 內部區仍以 SSE 回傳，但公開區一次讀完整個 body。
- 解析所有 `message.delta` 串接為 `output`，回傳：

```json
{
  "id": "run_...",
  "object": "run",
  "status": "completed",
  "model": "mock-1",
  "output": "（Mock）收到你的訊息：...",
  "usage": { "promptTokens": 12, "completionTokens": 30 },
  "error": null
}
```

## 9. 併發與逾時

- 內部區：`activeRuns.max`（`CUBEFORGE_INTERNAL_MAX_CONCURRENCY`，預設 32）；
  超限回 429。`cancel()` 與 `closeOnce()` 確保計數歸還。
- 執行逾時：`Math.min(plan.limits.timeoutMs, 300000)`；逾時送出 `run.failed` 並 `terminate()` Worker。
- 每次執行都是**一次性 Worker**：`done` / `error` / 逾時後即 `terminate`，不重用、無池化。

## 10. 時序重點整理（給除錯用）

| 症狀 | 可能原因 | 對應位置 |
|------|----------|----------|
| `auth.invalid_key` | Key 格式錯／已撤銷／已過期／workspace 非 active | `authenticateApiKey` |
| `platform.not_ready` | 五插槽未綁定齊全 | `resolveExecutionPlan` |
| `ai.secret_missing` | 平台／工作區 AI 安裝未設 `OPENAI_API_KEY` | `execute.ts` step 4 |
| `internal.invalid_token` | 簽章／aud／iss／exp 不符或壽命 > 120s | `handleInternalRun` |
| `internal.replay` | 同 `jti` 二次使用 | `usedJti` |
| `internal.plan_tampered` | plan 與信封 planHash 不符 | `sha256(stableStringify(plan))` |
| `internal.cube_checksum` | 本地 zip 與信封 checksum 不符 | `verifyCubeChecksum` |
| `cube.runtime_error` | cube 於 Worker 內拋錯 | `worker.onmessage` |
| `run.timeout` | 超過 `timeoutMs` | 內部區計時器 |
