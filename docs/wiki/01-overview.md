# 01 · 專案概覽

## 1. 這是什麼

Ai-Cubes 是一個面向開發者的 **AI Agent 平台**。開發者註冊、登入、建立 API Key 後，
即可呼叫平台上已被管理員核准的 Agent。平台**不預先寫死任何 AI 模型、Agent 策略或資料庫**，
而是把它們全部做成可插拔的 **Cube**（zip 套件）：

- 管理員決定「平台預設」要用哪一組 Cube（五個插槽：ai / agent / db / auth / policy）。
- 開發者決定「自己工作區」要用哪一組 Cube（可覆寫未被鎖定的插槽）。

## 2. 要解決的問題

1. 開發者不想自己維運模型接入、Agent 編排、資料庫與權限系統。
2. 平台營運方不想把模型／框架／資料庫寫死在程式碼裡，能透過 Cube 資源庫持續替換演進。
3. 不同開發者需要各自的租戶隔離；管理員需要平台級設定與稽核能力。
4. 對外服務與實際執行 AI 的路徑必須有明確邊界，避免公開端點被繞過、避免模型金鑰外洩。

## 3. 三個區域（單一程序、三個職責）

程式碼上是**一個服務**，但邏輯上切成三個區域，`apps/ai-cubes/src/index.ts` 用
**兩個 `Bun.serve`** 落實這個邊界：

| 區域 | 網路位置 | 職責 | 對應程式碼 |
|------|----------|------|-----------|
| **主網站** | 對外 | 產品首頁、API 文件、登入／註冊 | [routes/website.ts](../../apps/ai-cubes/src/routes/website.ts)、[views/public.ts](../../apps/ai-cubes/src/views/public.ts) |
| **公開區** | 對外 | 開發者控制台、管理後台、公開 API、API Key 驗證、**第一道稽核**、解析 binding、簽發短效 JWT、串流代理 | [routes/console.ts](../../apps/ai-cubes/src/routes/console.ts)、[routes/admin.ts](../../apps/ai-cubes/src/routes/admin.ts)、[routes/public-api.ts](../../apps/ai-cubes/src/routes/public-api.ts)、[gateway/](../../apps/ai-cubes/src/gateway) |
| **內部區** | 只監聽 `127.0.0.1` | 驗簽 JWT、載入並隔離執行 cube、串流回傳、回報用量 | [routes/internal-api.ts](../../apps/ai-cubes/src/routes/internal-api.ts)、[kernel/worker-host.ts](../../packages/kernel/src/worker-host.ts) |

**關鍵原則**：內部區不信任任何來自公網的請求；公開區簽發的 JWT 是一張「單次、短效、只減不增」的通行證。

## 4. 核心概念與名詞

| 名詞 | 定義 |
|------|------|
| **Cube** | 一個可獨立版本化、壓縮成 zip 的可插拔能力單元：含 manifest（`cube.json`）、程式碼（`dist/index.js`）、設定 schema、選用遷移。 |
| **Cube 類型** | `db-cube`、`ai-cube`、`agent-cube`、`auth-cube`、`policy-cube`、`tool-cube`。見 [types.ts](../../packages/shared/src/types.ts)。 |
| **安裝（Installation）** | 某個範圍（平台或工作區）實際安裝的一個 cube 版本實例，含設定（`sys_cube_installations`）。 |
| **綁定（Binding）** | 「某個插槽要使用哪個安裝」的對應（`sys_bindings`）。 |
| **插槽（Slot）** | 平台預先定義的五個可替換位置：`ai`、`agent`、`db`、`auth`、`policy`。 |
| **工作區（Workspace / Tenant）** | 開發者的隔離單位，擁有自己的 API Key、cube 綁定與用量。 |
| **信封（Envelope）** | 公開區簽發的 JWT，內含本次執行允許的 cube、skill、模型參數、預算與稽核結果。見 [EnvelopeClaims](../../packages/shared/src/types.ts)。 |
| **Kernel Floor** | 為了啟動與隔離而必須存在、不可 cube 化的極小核心（見下）。 |
| **Skill** | 存在 System SQLite 的任務能力紀錄（slug、名稱、說明、Markdown 內容、啟用狀態）；**不是 cube**、不佔插槽，由公開區選用後隨信封傳給執行層。 |
| **第一道稽核** | 公開區在簽發信封前執行的輸入／權限／政策檢查（見 [gateway/policy.ts](../../apps/ai-cubes/src/gateway/policy.ts)）。 |

## 5. Kernel Floor（不可替換內核）

「完全萬物皆 cube」在工程上不可行——載入器本身不能是動態載入的。因此有一個最小、穩定、不可替換的核心：

| 層 | 內容 | 是否可替換 |
|----|------|-----------|
| **Kernel Floor** | 程序啟動、設定載入、System SQLite 連線與遷移、Cube Loader、Worker 啟動、JWT 金鑰管理、Skill 儲存、稽核寫入 | 否 |
| **Platform Cube** | 平台插槽的 auth / policy / db / ai / agent | 是 |
| **Tenant Cube** | 開發者工作區的 db / ai / agent / auth 綁定 | 是 |
| **Presentation** | 後台外觀主題 | 第一版固定 DaisyUI 主題 |

（見 [規劃書 §4.1](../規劃書.md)）

## 6. 已確認的架構取捨

1. **接受 Kernel Floor**：loader、Worker、System SQLite、JWT 金鑰管理不可 cube 化；其餘全部可替換。
2. **初期僅第一方 Cube**：不開放第三方上傳；管理員匯入官方 zip → 自動驗證 → 通過即可發布。
3. **單一程序**：主網站、公開區、內部區合併為單一 Ai-Cubes 服務；內部區端點只監聽本機。
4. **開發者資料庫自備（BYO DB）**：平台不提供、不託管開發者資料庫；SQLite 僅供平台自用。
5. **開發者開放註冊**：註冊後立即建立工作區，無需人工核准。
6. **首發僅 OpenAI 相容 AI Cube**。
7. **首次啟動插槽全空**：不預設任何 cube；五個插槽由管理員手動綁定後平台才算正式就緒。
8. 介面語言為繁體中文，專案代號 Ai-Cubes。

## 7. MVP 完成定義

一位新開發者可自由註冊 → 登入 → 建立 API Key → 在目錄選擇官方 AI/agent cube →
用 SSE 呼叫得到回覆 → 在後台看到用量。管理員可以：匯入並發布 cube、替換平台 AI cube、
查看稽核、停權使用者。以上全程**不需修改程式碼或重啟服務**。

## 8. 實作現況與規劃書的落差（重要）

本 Wiki 依實際程式碼撰寫，以下為與規劃書描述不同、或尚未實作的項目：

| 項目 | 規劃書描述 | 實際程式碼現況 |
|------|-----------|----------------|
| Worker 管理 | Supervisor 併發池、健康檢查、崩潰重啟、熱切換、`quarantined` | 每次執行在 [internal-api.ts](../../apps/ai-cubes/src/routes/internal-api.ts) **即時 `new Worker(...)`**，執行完即 `terminate`；無常駐池與自動重啟 |
| 公開區 → 內部區 | 透過 HTTP 呼叫 `/internal/v1/*` | 公開區以**程序內函式呼叫** `handleInternalRun(...)`（仍完整驗證 JWT／planHash／checksum）；HTTP 端點同時保留 |
| 配額／限流 | 月 token 預算、併發、每分鐘請求數 | **尚未實作**（僅有內部區併發上限與內容政策） |
| policy / auth cube 執行方式 | 皆在內部區 Worker 執行 | policy 與 auth cube 由**公開區程序內直接 import 執行**（見 [gateway/policy.ts](../../apps/ai-cubes/src/gateway/policy.ts)、[services/platform-auth.ts](../../apps/ai-cubes/src/services/platform-auth.ts)） |
| Cube SDK | `defineCube`、Host API 型別 | `packages/cube-sdk` 目前**只有 package.json，尚無 `src/`** |
| Cube 建置腳本 | `scripts/build-cubes.ts` | 根 `package.json` 有 `build:cubes` 指令，但**該檔案不存在** |
| 測試 | `bun test` | 尚無 `tests/` 目錄 |
| 啟動種子 | 首次啟動建立框架與必要資料 | `seedOfficialCubes`、`seedDefaultSkill`、`provisionSharedDb`、`seedSharedData` 皆已實作但**目前未被呼叫**（見 [10-dependencies.md](10-dependencies.md)） |

> 這些落差是後續開發的主要切入點，詳見對應章節。
