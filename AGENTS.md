# 專案規則：Ai-Cubes

## 版本與發佈節奏（2026-12-16 使用者約定）
- **平常的小改不 commit、不動版號**：改完直接本機 build 部署到自己的 Docker（`docker compose build && docker compose up -d`），工作目錄就留著改動，累積到一個階段再一起 commit。
- **本機自部署用 dev 標籤**：本機 `.env` 設 `AICUBES_VERSION=0.1.0-dev`（`.env` 不進 git）→ 映像 `ai-cubes:0.1.0-dev`、首頁與頁尾顯示 `v0.1.0-dev`。正式發佈的 `ai-cubes:0.1.0` 因此不會被本機 build 覆蓋，出事可以指回舊 tag。`.env.example`／`docker-compose.yml` 的預設值仍是**正式版號**（`version.test.ts` 釘著），不要改成 `-dev`。
- **一個階段才發版**：一組功能做完且 `bun test`／`bunx tsc --noEmit` 綠 → 一起 commit ＋ 升版號 → 打 tag → GitHub Release（有了 GHCR 之後一併推映像）。
  - patch（`0.1.0 → 0.1.1`）：修 bug、加小功能、文件與部署調整。
  - minor（`0.1.0 → 0.2.0`）：新的對外能力，或既有部署得動手改的變更。
- **升版號要一起改**：根與各 workspace 的 `package.json`、`.env.example`、`docker-compose.yml` 兩處預設、README 的設定表（`version.test.ts` 會抓）。發完版把本機 `.env` 改成下一個 `-dev`（例如 `0.1.1-dev`）。

## Graphify（clrockrock/dsh-graphify）
- **動共用程式前先查反向依賴**：改到被多處引用的函式／型別／路由／schema 前，先 `graphify_explain <符號>` 看 `<--` 有誰在用（必要時 `graphify_path` 追鏈），確認影響面再動手；單檔局部小改略過。字串契約（事件名、DB 欄位、env 變數、路由字面值）圖看不到，仍要 grep。
- **改完 `.ts` 就把圖跟上**：同一批修改做完、回報結果前跑一次 `graphify_build {mode:"update"}`（現在約 6 秒，全量重建較久），不要留到下次。
- 回答架構問題前先確認圖比原始碼新：圖不存在、或 `find . -name '*.ts' -newer graphify-out/graph.json` 有輸出，就先 `update` 再答。
- 只改 markdown 不會改變程式圖（`graph.json` 無 `.md` 節點），一般不用重建；但 docs 仍被分析（`.graphify_analysis.json`）且會出現在 `explain` 輸出，要 doc–code 連結也跟上時再跑 `update`。
- 邊標 `INFERRED` 的要回檔案確認才下結論；`EXTRACTED` 才算原始碼實證。
- 圖只給關係，正確性以 `bun test`、`bunx tsc --noEmit` 為準。
- 改樣式、改文案、查設定值這類小事直接 read/grep，不要繞圖。

## 規劃書（權威契約，觸發式必讀）
- 平台契約 → `docs/規劃書.md`（v8.73）；應用層實作 → `apps/ai-cubes/docs/規劃書.md`（v2.11.29）。兩者衝突以平台為準；與程式碼不符以程式碼為準，並回頭修文件。
- **規格只有這兩份**：`docs/` 原本的五份 `規格草案-*.md` 已於 2026-12-04 全部刪除（它們是變更過程的中間草案，不是正式規格）。**不要再另開「草案／設計文件」**——要定案就直接改正文、升版號、寫 `CHANGELOG.md`；查舊主張用 `git log --diff-filter=D --oneline -- 'docs/規格草案-*'`。
- **不要每次新會話整份讀**（合計 261KB ≈ 8 萬 tokens；`CHANGELOG.md` 另有 400KB、3,700 行，一樣別整份讀；也不拆檔，理由見 `.dsh/memory.md`）。先 `grep -n '^## ' <檔>` 現查章節起始行，再 `read` 該行區間；讀進來只當背景，結論仍要 grep/read 程式碼確認才算數。
- 觸發對照：
  - 插槽／綁定解析／市集邊界／錯誤碼／稽核白名單／資料存放 → 平台 §1–§4
  - UI 佈局與顏色／權限邊界／執行流程與安全／Setup 原則／開發規範 → 平台 §5–§9
  - 路由／頁面／UnoCSS‧Alpine／Assistant 執行路徑／Setup 實作／應用層測試 → 應用層 §2–§8
  - 只改樣式、文案、設定值、修 typo → 不用讀。
- 章節清單（**刻意不寫行號**：行號會隨改稿漂移，用上面的 grep 現查）：
  - 平台：§1 架構邊界｜§2 名詞｜§3 資料存放｜§4 Cube/插槽｜§5 UI/權限｜§6 執行流程｜§7 Setup｜§8 資源庫｜§9 開發規範
  - 應用層：§1 文件分工｜§2 服務拓樸｜§3 路由總表｜§4 UI 佈局與技術棧（最大節，約 900 行）｜§5 Assistant 執行路徑｜§6 Setup 精靈實作｜§7 頁面與權限｜§8 測試｜§9 變更紀錄
