# 品牌圖示的來源與再製方式

只有**連到外部產品**的 Cube 用官方圖形；自家做的資源（插槽、Skill、Assistant、平台自帶 Cube）
仍然用同一套生成的圖示。目前有兩顆：

| Cube | 圖磚 | 來源 |
| --- | --- | --- |
| `official.db.mariadb` | `cubes/official/db-mariadb/icon.png` | `mariadb-logo.svg`（MariaDB 官方標誌，取自 <https://mariadb.com/about-us/logos/>）的**符號部分** |
| `official.db.sqlite` | `cubes/official/db-sqlite/icon.png` | `sqlite-feather.svg`（Simple Icons 的 sqlite 圖示，CC0 1.0） |

`ai-openai-compatible` 刻意**不用** OpenAI 的標誌：那顆 Cube 接的是「任何 OpenAI 相容端點」，
不是 OpenAI 本身，貼上 OpenAI 的 mark 會讓人以為綁定的是官方服務。

## 為什麼要自己加底板

MariaDB 現行官方標誌是**單色黑**（`#000`，條款禁止改色），直接貼會消失在深色主題的卡片上；
官方也沒有提供「符號」單獨一版。所以圖示是：淺色圓角底板 + 官方符號，
符號本身未改色、未旋轉、等比縮放（只有從橫式鎖圖裁掉文字部分）。

底色板 `#f2f3f5`、圓角 30/128、符號佔短邊 62%（MariaDB）／60%（SQLite）。

## 再製步驟

1. MariaDB：把 `mariadb-logo.svg` 的 `viewBox` 改成 `0 0 206 231`（實測的符號範圍，
   用 alpha 掃描量出來的；原檔是 `0 0 921 231` 的橫式鎖圖），即得符號。
2. 開一張 128×128 畫布，畫 `rx=30` 的圓角矩形、填 `#f2f3f5`。
3. 把符號等比縮到「短邊 × 0.62」（MariaDB）或「短邊 × 0.60」（SQLite），置中疊上。
4. 匯出 PNG（透明底、128×128、< 64KB——上限見 [cube-loader](../../packages/cube-loader/src/index.ts)）。

本次是用 `@resvg/resvg-js` 做的（一次性工具，沒有進 package.json 的依賴）。

## 商標

兩個名字都是各自公司的商標／註冊商標，這裡只用來辨識「這個 Cube 連到什麼」，
不代表對方對 Ai-Cubes 的背書。各 Cube 的套件內另附 `NOTICE` 說明。
