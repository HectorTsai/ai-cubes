# Changelog

本檔案記錄 Ai-Cubes 規格書與實作的所有變更。

格式參考 [Keep a Changelog](https://keepachangelog.com/zh-TW/1.1.0/)，版本號遵循 [SemVer](https://semver.org/lang/zh-TW/)。

## [Unreleased]

### Sprint 1：可啟動的應用層與部署

#### Setup 精靈
- 新增 `/setup`（`routes/setup.ts`、`views/setup.ts`）：空資料庫時建立第一個 `system_admin`，頁面頂端固定顯示「⚠️ 請確保此服務尚未對公網暴露」。
- 管理員憑證使用 `argon2id`（`Bun.password`，參數與 official `auth-local` 一致），之後綁定 auth cube 即可直接登入。
- 初始化完成後 `/setup` 一律 302 至 `/admin`，重複提交不會建立第二個管理員。
- 未初始化時，`/`、`/login`、`/register`、`/admin` 一律導向 `/setup`。

#### 與 Schema v2 對齊
- 移除 UI 與路由中的 `locked`：平台綁定改為 `allowInherit`，僅 `ai` / `agent` / `policy` 可勾選。
- 開發者端不再顯示「平台鎖定」；workspace 綁定一律可覆寫平台預設。
- `installation_id` 可為 NULL 後，所有讀取點補上防護（admin、execute、platform-auth）。

#### 部署
- 新增 `start` script（`bun apps/ai-cubes/src/index.ts`）。
- 新增 `Dockerfile`（`oven/bun:1-alpine`、`/app/data` volume、僅對外 7000）。
- 新增 `docker-compose.yml` 與 `.dockerignore`。

### Sprint 2：契約驗證、市集與容量治理

#### 契約驗證
- 新增 `packages/kernel/src/contract.ts`：`verifyContract()` 檢查 `apiVersion` 相容性與 `requires` 能力是否由其他插槽 `provides` 滿足。
- 「綁定即驗證」：`verifyBoundInstallation()` / `verifyBoundScope()` 於綁定後重驗整個 scope，通過則 `markInstallationVerified()` 轉為 `active`，失敗維持 `unverified` 並回報原因。
- `semver` 支援部分版本宣告（`1` / `1.0` / `1.0.0`），相容 Cube capability 常見寫法。

#### 市集插槽
- `slot` / `type` 對應擴及七插槽（含 `store`、`marketplace`）；UI 下拉選單僅列出對應型別。
- 新增 `apps/ai-cubes/src/services/marketplace.ts`：載入 platform marketplace 插槽綁定的 Cube，提供 `listCubes()` / `fetchCube(id)`。
- 新增官方 `cubes/official/marketplace-local`：從本機 registry 目錄（`index.json` + zip）提供列表與下載，含路徑逃逸防護。
- 新增 `/admin/marketplace` 與 `/admin/marketplace/:id/download`：Kernel 負責解壓、驗證與寫入 System DB；頁面顯示「⚠️ 此 Cube 尚未經過沙盒測試，請確認來源安全」。

#### 容量治理
- 新增 `apps/ai-cubes/src/services/storage.ts`：
  - 總容量上限（預設 5 GB，可用 `AICUBES_STORAGE_QUOTA_BYTES` 覆寫）；下載與匯入前檢查，滿載拒絕並提示清理。
  - 每日凌晨背景清理：刪除「未被任何 platform / workspace 綁定」且「安裝超過 30 天」的版本；刪除前（含交易內）重查 `sys_bindings` 避免競態。
  - 刪除版本時一併移除其 installation、secrets 與實體目錄 / zip。
- Cube 資源庫新增「刪除」按鈕；正被綁定的版本停用刪除並提示先解除綁定。

### Sprint 3：首次啟動引導、就緒閘門、健康度與測試

#### 首次啟動引導
- 新增官方 `cubes/official/store-local`（`store-cube`）：本機檔案儲存 provider，含路徑逃逸防護，補齊第七插槽。
- 啟動時自動種子官方 Cube：`seedOfficialCubes()` 於首次啟動匯入 `cubes/official/*` 至資源庫，以 `cubes.official_seeded` 一次性旗標保護；**不自動綁定**，插槽仍由管理員於 `/admin/bindings` 手動選擇。
- `/setup` 完成後導向 `/admin/bindings`，並提示官方 Cube 已匯入、請綁定七個核心插槽。

#### 平台就緒閘門
- `isPlatformReady()`（七插槽全部綁定）由顯示用途提升為硬約束：`/v1/runs` 未就緒時回 `platform.not_ready`（503）。

#### 匿名系統健康度
- 新增 `cubeHealth()` / `errorCodeBreakdown()`（`packages/kernel/src/runs.ts`）：以 `sys_runs` 聚合各 agent / ai Cube 的成功與失敗次數、錯誤碼分布。
- 管理員 dashboard 新增「系統健康度」卡片；僅呈現匿名統計，不含任何訊息內容。

#### 自動化測試（`bun test`）
- 新增 `packages/shared/src/semver.test.ts`：`satisfies` / `validRange` / `satisfiesVersion` / `verifyCapabilities`（含 `^` / `~`、`0.x` 上界、部分版本、prerelease）。
- 新增 `packages/kernel/src/contract.test.ts`：`verifyContract`（apiVersion、缺少能力、版本不相容）與 DB 關聯式「綁定即驗證」。
- 新增 `apps/ai-cubes/src/services/storage.test.ts`：配額 `assertQuota`、`isVersionBound`、`deleteVersion` 綁定保護與檔案移除、`cleanupUnusedVersions` 逾齡清理。
- 新增 `apps/ai-cubes/src/gateway/execute.test.ts`：就緒閘門與 `/v1/runs` 執行路徑 e2e（種子官方 Cube → 綁定七插槽 → 契約驗證 → mock OpenAI → 完整 run）。

#### 命名統一（舊名 cubeforge 移除）
- 套件 scope 由 `@cubeforge/*` 改為 `@aicubes/*`（含 `package.json`、`tsconfig.json` paths、所有 import、`bun.lock`）。
- 環境變數前綴由 `CUBEFORGE_*` 改為 `AICUBES_*`（`PORT`、`HOST`、`PUBLIC_URL`、`INTERNAL_PORT`、`NODE_ID`、`ROOT`、`MASTER_KEY`、`STORAGE_QUOTA_BYTES`、`INTERNAL_MAX_CONCURRENCY`、`MOCK_AI`）。舊變數不再讀取，部署時請同步更新。
- DaisyUI 主題名由 `cubeforge` 改為 `aicubes`（`packages/ui/src/app.css` 與各頁 `data-theme`）。
- 預設對外 port 改為 `7000`（內部區維持 `8788`）。

## [7.2] - 2026-11-14

### Sprint 0：Schema v2 與架構裁決

#### 插槽與 Cube 型別
- `Slot` 擴充為七大核心插槽：`marketplace`、`ai`、`agent`、`policy`、`db`、`store`、`auth`；另允許市集下載的選配插槽。
- `CubeType` 改為開放式 `<slot>-cube`（`CoreCubeType | \`${string}-cube\``）；`CORE_CUBE_TYPES` 僅為內建常數與 autocomplete，不是白名單。
- loader 改以 `runtime === "worker"` 判斷是否必須宣告 `entry`，不再依賴型別清單。
- 新增 `CORE_SLOTS`、`NON_INHERITABLE_SLOTS`、`INHERITABLE_SLOTS`、`isCoreSlot()`。
- 定義 `MarketplaceCubeContract`：`listCubes()` / `fetchCube(id)`；Kernel 負責解壓、驗證與寫入 System DB。

#### 綁定模型（binding_mode）
- `sys_bindings` 以 `binding_mode`（`bound` / `inherit` / `none`）取代 `locked`。
- `installation_id` 改為可 NULL，並以 CHECK 約束「`bound` 必須有 installation」；不使用 sentinel。
- 新增 `allow_inherit`；只有 `marketplace` / `ai` / `agent` / `policy` 可開放繼承。
- 解析順序：workspace `bound` → workspace `none` → `db`/`store`/`auth` 拒絕 → 平台 `allow_inherit` → 未綁定。Workspace `bound` 找不到 installation 時不 fallback。
- 修正：`db` / `store` / `auth` 不再 fallback 到平台 L1。

#### Installation 狀態
- 新增 `unverified` 狀態；下載或建立 installation 預設 `unverified`。
- 新增 `verified_at`；`markInstallationVerified()` 於契約驗證通過後轉為 `active`。
- `resolveExecutionPlan` 對 `unverified` installation 回傳 `cube.unverified`。

#### 執行模型
- Worker 改為 **per-run**：每次 `/v1/runs` 建立專屬 Worker，run 結束即終止；v1 不實作跨請求 Pool 與動態 TTL。
- JWT `iat` / `nbf` / `exp` 由伺服器端寫死 60 秒（`ENVELOPE_TTL_SECONDS`）。
- Setup 改為單一交易：檢查 `bootstrap.completed` → 建立 `system_admin` → 標記完成（`bootstrapSystemAdmin`）。

#### 過渡決策（v1）
- Skill / Assistant 暫存 System SQLite，僅 `system_admin` 可建立與修改；v2 才下放至 db-cube。
- 稽核日誌先寫 System SQLite；`detail_json` 採欄位白名單，禁止寫入 prompt 與模型輸出。

#### 錯誤碼與 SemVer
- 新增 `cube.unavailable`、`cube.unverified`、`cube.contract_mismatch`、`skill.unavailable`、`db.connection_failed`、`setup.disabled`。
- 服務層 `throw new Error` 改為 `AppError`（auth、skills、cubes）。
- 新增 `packages/shared/src/semver.ts`，提供 `satisfies()` / `validRange()`（支援 `^` / `~`）；因建置環境無網路，暫以同介面實作替代 `semver` 套件，之後可無痛替換。
- 新增 `verifyCapabilities()`，用於 `provides` / `requires` 契約比對。

### 變更
- 規劃書狀態改為「架構定案，實作中」，版本升為 v7.2。
- 4.4 改寫為「綁定模式與解析順序」；4.5 改寫為「Worker 生命週期」；4.6 改為稽核 v1 過渡方案。
- 8.3 更名為「市集機制與 Cube 邊界」，補上 marketplace 契約。

## [7.1] - 2026-11-14

### 定案（開發實作備忘錄）

#### 核心架構與邊界
- 第一版（v1.0）明確只支援單一 Docker 容器、單一 Bun 程序；不考慮分散式或多實例架構。
- System SQLite 開啟 WAL (Write-Ahead Logging) 模式以提升讀取效能。
- 空資料庫放行機制維持「誰先進來誰是老大」，不實作限流或 IP 白名單（屬 Infra 責任）。
- `/setup` 頁面新增紅色警告標語：「⚠️ 請確保此服務尚未對公網暴露」。

#### 權限邊界
- 系統管理員無權查看開發者的 Prompt 與日誌內容。
- 管理員後台僅提供匿名系統健康度（各 Cube 成功/錯誤率統計）；開發者遇錯自行至 GitHub 發 Issue。

#### Cube 生命週期與 Worker
- 契約版本採用 SemVer，驗證時檢查 `^` 或 `~` 的相容性範圍。
- 綁定即驗證：新下載 Cube 為 `unverified`，僅在綁定時驗證；驗證失敗不影響系統，維持 `unverified`。
- Worker Pool 以 Instance ID（Workspace + Slot + Version）建立，確保租戶隔離。
- 動態 TTL 改用滑動窗口（Sliding Window）統計頻率：基礎 5 分鐘／高頻（>100 次/小時）30 分鐘／低頻 1 分鐘。
- 第一版不提供自動沙盒預檢；下載 `unverified` Cube 時顯示警告：「此 Cube 尚未經過沙盒測試，請確認來源安全」。
- 磁碟清理避免競態：刪除前必須重新查詢 `sys_bindings`，確認當下無任何 Workspace 綁定，才執行 `fs.unlink()`。

#### 執行流程與資料寫入
- JWT 效期 60 秒僅作為公開區到內部區的敲門磚；載入 Worker 後，長時間 SSE 串流由 `runId` 與連線維持，不受 JWT 效期限制。
- 綁定全新 `db-cube` 時，由該 Cube 執行 Schema Migration 建立應用表。
- 稽核日誌非同步寫入使用者 DB；失敗暫存 `sys_pending_logs`，連續失敗 5 次標記為死信並在後台警告。

#### 市集與 Roadmap
- 第一版 Kernel 僅支援基本市集（免費資源下載），不實作金流、訂閱、抽成邏輯。
- 未來收費由第三方 `official.marketplace.paid` 市集 Cube 自行處理金流與授權驗證。
- 選配插槽（`sandbox`、`backup`、`comms`）不設定 Roadmap 優先級，由社群需求決定實作順序；開發團隊負責核心系統穩定並開源契約文件。

#### 開發規範
- 建立並維護 `CHANGELOG.md`。
- 於 `packages/shared/src/errors.ts` 定義標準錯誤碼。
- 第一版強制提供 `Dockerfile` 與 `docker-compose.yml`，不建議裸機部署。

### 變更
- 規劃書新增第 4.3 節「契約驗證與版本管理」。
- 規劃書原 4.4、4.5 節順延為 4.5「Worker Pool 與動態 TTL」、4.6「稽核與死信佇列」。
- 規劃書新增第 8.3 節「市集機制與金流 (Out of Scope)」。
- 規劃書新增第 9 章「開發規範」。
