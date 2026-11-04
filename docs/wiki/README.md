# Ai-Cubes Code Wiki

> 專案代號：**Ai-Cubes**（內部套件命名空間 `@cubeforge/*`）
> 版本：v0.1.0　｜　技術基線：Bun + Hono + Tailwind CSS + DaisyUI + SQLite
> 本 Wiki 依據**實際程式碼**撰寫，並在實作與規劃書（[規劃書.md](../規劃書.md)）不一致處明確標註。

Ai-Cubes 是一個「萬物皆為 Cube」的開發者 AI Agent 平台：平台把模型接入（ai-cube）、
Agent 策略（agent-cube）、資料庫（db-cube）、登入（auth-cube）、內容政策（policy-cube）
全部做成可插拔、可版本化的 **Cube** 套件，由管理員在後台逐一綁定到平台插槽，
開發者只要取得 API Key 就能呼叫已被核准的 Agent。

---

## 目錄

| # | 文件 | 說明 |
|---|------|------|
| 0 | **README（本頁）** | 索引、專案一句話簡介、快速上手 |
| 1 | [專案概覽](01-overview.md) | 目標、核心概念與名詞、已確認的架構取捨 |
| 2 | [系統架構](02-architecture.md) | 三區分離（主網站／公開區／內部區）、模組邊界、資料流 |
| 3 | [技術棧與目錄結構](03-tech-and-layout.md) | 技術選型、Bun workspaces、目錄樹與各層定位 |
| 4 | [核心套件（packages）](04-packages.md) | shared / kernel / cube-loader / cube-sdk / ui 的職責與關鍵函式 |
| 5 | [應用模組（apps）](05-app-modules.md) | 入口、config、routes、gateway、middleware、services、views |
| 6 | [執行流程](06-execution-flow.md) | 一次 `/v1/runs` 的完整時序、JWT 信封、內部區驗證、SSE 事件 |
| 7 | [Cube 系統](07-cube-system.md) | Cube 類型、manifest schema、生命週期、官方 Cube、驗證管線 |
| 8 | [資料模型](08-data-model.md) | System SQLite 資料表、角色權限矩陣、資料存放策略 |
| 9 | [路由與 API](09-api-and-routes.md) | HTTP 端點總表、公開 API 規格、錯誤碼 |
| 10 | [依賴關係](10-dependencies.md) | 套件依賴圖、模組耦合關係、執行期第三方依賴 |
| 11 | [運行與設定](11-running-and-config.md) | 環境變數、開發/建置指令、首次啟動與就緒條件、部署形態 |

---

## 快速上手（30 秒）

```bash
# 1. 安裝依賴（需 Bun >= 1.2）
bun install

# 2. 產生前端樣式（Tailwind + DaisyUI）
bun run build:css

# 3. 開發模式：同時啟動 AI-Cubes 與內建 Mock OpenAI
bun run dev
#   ai-cubes   http://localhost:8787
#   internal   http://127.0.0.1:8788
#   mock AI    http://127.0.0.1:8790/v1
```

首次啟動時的關鍵行為（見 [11-running-and-config.md](11-running-and-config.md)）：

1. 建立 `data/`、System SQLite（`data/system.db`）並自動執行遷移。
2. 產生 Ed25519 JWT 金鑰與 master key（`data/master.key`，0600）。
3. **五個插槽（ai / agent / db / auth / policy）全部為空**，需管理員在 `/admin/bindings` 手動綁定。
4. **auth 插槽綁定前，任何存取者都視為系統管理員**（規劃書 §10.2 的刻意取捨）。

---

## 一句話理解每個目錄

```
apps/ai-cubes   →  單一程序：主網站 + 公開區 + 內部區（Hono，兩個 Bun.serve）
packages/shared →  共用型別、Zod schema、錯誤碼、ID 工具（無執行期依賴）
packages/kernel →  Kernel Floor：System SQLite、遷移、設定、加密、auth、JWT、稽核、cube 綁定解析、Worker 腳本
packages/cube-loader → Cube 的 zip 驗證、安裝、checksum、官方 Cube 種子
packages/cube-sdk    → Cube 撰寫 SDK（目前為空殼，尚未實作）
packages/ui          → Tailwind 入口 + DaisyUI 自訂主題 cubeforge
cubes/official       → 五個第一方 Cube（ai / agent / db / auth / policy）
scripts              → dev 啟動器、Mock OpenAI 相容伺服器
docs                 → 規劃書與本 Wiki
```

---

## 閱讀建議

- 想理解**整體設計理念** → 從 [01-overview.md](01-overview.md) 開始。
- 想**接手改程式碼** → [03-tech-and-layout.md](03-tech-and-layout.md) → [04-packages.md](04-packages.md) → [05-app-modules.md](05-app-modules.md)。
- 想理解**一次請求怎麼跑完** → [06-execution-flow.md](06-execution-flow.md)。
- 想**部署上線** → [11-running-and-config.md](11-running-and-config.md) 與 [08-data-model.md](08-data-model.md)。
