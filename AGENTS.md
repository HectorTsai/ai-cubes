# 專案規則：Ai-Cubes

## Graphify（clrockrock/dsh-graphify）
- **動共用程式前先查反向依賴**：改到被多處引用的函式／型別／路由／schema 前，先 `graphify_explain <符號>` 看 `<--` 有誰在用（必要時 `graphify_path` 追鏈），確認影響面再動手；單檔局部小改略過。字串契約（事件名、DB 欄位、env 變數、路由字面值）圖看不到，仍要 grep。
- **改完 `.ts` 就把圖跟上**：同一批修改做完、回報結果前跑一次 `graphify_build {mode:"update"}`（2–4 秒），不要留到下次。
- 回答架構問題前先確認圖比原始碼新：圖不存在、或 `find . -name '*.ts' -newer graphify-out/graph.json` 有輸出，就先 `update` 再答。
- 只改 markdown 不會改變程式圖（`graph.json` 無 `.md` 節點），一般不用重建；但 docs 仍被分析（`.graphify_analysis.json`）且會出現在 `explain` 輸出，要 doc–code 連結也跟上時再跑 `update`。
- 邊標 `INFERRED` 的要回檔案確認才下結論；`EXTRACTED` 才算原始碼實證。
- 圖只給關係，正確性以 `bun test`、`bunx tsc --noEmit` 為準。
- 改樣式、改文案、查設定值這類小事直接 read/grep，不要繞圖。

## 規劃書（權威契約，觸發式必讀）
- 平台契約 → `docs/規劃書.md`（v7.6）；應用層實作 → `apps/ai-cubes/docs/規劃書.md`（v1.0）。兩者衝突以平台為準；與程式碼不符以程式碼為準，並回頭修文件（`docs/規劃書.md:9`）。
- **不要每次新會話整份讀**（合計 34KB ≈ 1 萬 tokens；也不拆檔，理由見 `.dsh/memory.md`）。先 `grep -n '^## ' <檔>` 現查章節起始行，再 `read` 該行區間；讀進來只當背景，結論仍要 grep/read 程式碼確認才算數。
- 觸發對照：
  - 插槽／綁定解析／市集邊界／錯誤碼／稽核白名單／資料存放 → 平台 §1–§4
  - UI 佈局與顏色／權限邊界／執行流程與安全／Setup 原則／開發規範 → 平台 §5–§9
  - 路由／頁面／UnoCSS‧Alpine／Assistant 執行路徑／Setup 實作／應用層測試 → 應用層 §2–§8
  - 只改樣式、文案、設定值、修 typo → 不用讀。
- 章節清單（**刻意不寫行號**：行號會隨改稿漂移，用上面的 grep 現查）：
  - 平台：§1 架構邊界｜§2 名詞｜§3 資料存放｜§4 Cube/插槽｜§5 UI/權限｜§6 執行流程｜§7 Setup｜§8 資源庫｜§9 開發規範
  - 應用層：§1 文件分工｜§2 拓樸｜§3 路由總表｜§4 UI 技術棧（最大節）｜§5 Assistant 路徑｜§6 Setup 實作｜§7 頁面權限｜§8 測試｜§9 變更紀錄
