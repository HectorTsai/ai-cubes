# 專案記憶：Ai-Cubes

> 這份**只寫現在還成立的事**。歷史逐則紀錄（2,619 行、約 320KB、2026-11-15～11-28）在 `.dsh/memory-archive.md` —— 要查「當初為什麼這樣決定」再去 grep 那個檔，平常不要讀。
>
> 寫入規則：① 只寫結論，不寫過程（「我先改 X 再跑測試」不要）；② 被後來的版本推翻就**整條刪掉**，不要留「以前是…」；③ 一則工作做完，把過程砍掉、只留仍然有效的契約／教訓／待辦；④ 超過 400 行就先砍再寫。
> 換版三件事：改正文那一節（契約才是重點）→ 升版號 → 在 `CHANGELOG.md` 寫條目。規劃書開頭**只留版號**，不寫任何變更說明。

## 目前狀態

- 版本：平台規劃書 **v8.38**、應用層 **v1.76**、單節點架構規格 **v0.23**、系統資料庫規格 **v0.7**。
- 驗證基線（2026-11-29）：`bun test` **810 pass / 0 fail（73 檔）**；`bunx tsc --noEmit` 乾淨；`.run/verify-ai-settings.ts` 13/13、`.run/verify-cube-settings.ts` 34/34。
- 架構：單節點＝一台部署＝一顆機器人＝一個擁有者。只有一個庫 `data/system.db`（`SYSTEM_SCHEMA_VERSION = 3`、**21 張表**；名單唯一來源 `packages/kernel/src/platform-tables.ts` 的 `PLATFORM_TABLES`）。**沒有 migration 鏈**：改 schema ＝ 刪庫重跑 setup，版本落後只補表並示警。
- **cube 的相對路徑一律接 `ctx.paths.root`（＝`AICUBES_ROOT`），不是 `process.cwd()`**：`marketplace.local` 2.0.1、`store.local` 1.3.1 修的都是這個（換過資料目錄之後，前者對外回空清單、後者把檔案寫到別的地方）。`loadSetting()` 拿不到 `paths`（`CubeSettingContext` 只有 `id`／`version`／`log`），所以這種修法只能在 `create()`。
- 六顆核心插槽（`core: true`）：`ai`(head)、`agent`(body)、`embedding`(handLeft)、`systemone`(handRight)、`policy`(footLeft)、`schedule`(footRight)；`db`／`store`／`auth`／`downstream`／`marketplace`／`audit`／`upline` 皆 `core: false`（rack 選配）。插槽定義共 13 份 `cubes/resources/official/slot.*.json`。
- 服務現況（2026-11-29 00:25）：**跑在 `:7000`**（`pid 522829`、PPID=1、內部 8788 只綁 127.0.0.1），`AICUBES_PUBLIC_URL=http://DUI-N303:7000`；**setup 已完成**（00:14，擁有者 `hector@dui.com.tw`／`Hector`、站台名稱 `Ai-Cubes`、`meta.setup_completed=1`），**六顆核心都還沒綁**（`bindings` 空）→ `/overview` 會是九宮格全灰。`/setup` → 302 `/login`、`/` 與 `/login` 200、未登入 `/overview` 401。資料：15 顆 cube ＋ **22 筆版本**（`ai.openai-compatible`、`db.mariadb`、`embedding.openai-compatible`、`downstream.basic`、`schedule.basic`、`store.local`、`systemone.jev-compatible` 各有新舊兩版，貨架 index 的 `versions` 陣列兩版都留）＋13 份插槽定義。起法：`AICUBES_PORT=7000 AICUBES_PUBLIC_URL=http://DUI-N303:7000 setsid nohup bun apps/ai-cubes/src/index.ts >> data/logs/server.log 2>&1 < /dev/null &`（開機日誌要看到 `seeded 6 official cube(s) into the library`）。

## 待辦

- **插槽動作還沒長成工具**：工具的兩個來源只有①系統內建（目前只有 `platformStatusTool`）②cube 插槽動作（未做）；`tools/index.ts` 的 `REGISTRY` 仍只有內建那顆。
- **知識插槽整條未實作**（`docs/規格草案-知識插槽.md` v0.1 仍「討論中」）：`knowledge_search`、`db_select` 橋接 db-cube 的 `select()`、ai／embedding 的 `embed()` 都還沒動；`vectors` 表建了但沒有任何程式寫入，Skill 搜尋仍是關鍵字比對。
- 知識插槽 spec §11 三題未決：`db_select` 表白名單走「skill 宣告」或執行期 `describe()` 快取、embedding 與 knowledge 的順序、固定回覆可否客製。
- `reasoning_content` 未處理：`ai` cube 只取 `delta.content`，遇到只吐思考的模型（Qwen3）畫面會空白好幾秒；目前靠 `extraBody` 送 `enable_thinking=false` 手動解。
- 授權數 `seats` 第一版不做（位置已定，見〈市集／上下線〉）；`entitlement` 只存不驗，安裝端驗章未做。
- 稽核匯出／安全版／email 版 audit-cube 未做（換綁定即可，平台不用動）；查詢仍掃全部日檔、沒有每日索引，保留期長＋量大會慢。
- `requiresSlots` 執行期只注入 `db`（`services/audit-sink.ts` 的 `slotHandles()`），其餘插槽還沒做；宣告了未實作的插槽會丟錯→稽核停用。
- 舊版 Cube 沒有「只留上一版」：`deleteVersion()` 只由手動刪除與背景清理候選觸發（三條件：逾齡 30 天＋舊版＋未綁定）。
- `config_readiness` 另兩處（`services/bootstrap.ts`／`marketplace-update.ts`）仍直接讀 `installation.config`；改走 `loadSetting()` 等於每個安裝都載一次模組，成本不值得，**刻意不動**。
- **`loadSetting()`／`saveSetting()` 有 6 顆實作**：`ai.openai-compatible` 2.2.0（範本）、`embedding.openai-compatible` 2.2.0、`systemone.jev-compatible` 1.2.0、`db.mariadb` 2.2.0（只有 `saveSetting()`，它沒有東西要收斂）、`downstream.basic` 1.2.0、`schedule.basic` 1.2.0。其餘 9 顆刻意不實作 —— 設定是純量／路徑／枚舉，`required`／型別／`format`／`enum`／`min`／`max` 就表達完了，硬加只是空殼。
- **判準（往後遇到新 cube 直接套）**：平台**不支援 `pattern`／`minLength`**（`config-schema.ts` 只讀 `minimum`／`maximum`），`x-widget` 的值只驗「是物件或陣列」（`widgets.ts`，`items` 底下完全不看）。所以「字串的形狀」與「陣列的內容」只能由 cube 在 `saveSetting()` 說；平台已經 `trim()` 過文字欄位，別重複做。
- **`writeOnly` 一定要原樣交回 `secrets`**：表單留空＝不變更，平台交給 `saveSetting()` 的是**舊值**；只回 `data` 不回 `secrets` 會把金鑰／密碼清掉（`ai`／`embedding`／`systemone` 的 API Key、`db.mariadb` 的 `password` 都靠這條）。
- `index.json` 舊格式要等所有下線更新才能拆；下線不回報版本、這裡量不到，只能一直標 `Deprecation: true`。
- `cubes/official/marketplace-local/cube.json` 的 `description` 還寫「含授權就不上架」（實際可上架、只是不出貨），等它下次改版修。
- **改 setup 的路徑＝會讓「停在舊分頁」的人撞 404**，而 404 頁面只說「找不到這個頁面」，看不出是版本落差（2026-11-29 真的發生一次：使用者開著改版前的 `/setup`，按「下一步」送 `POST /setup`，新路由沒了 → 404）。已留導回入口（見〈setup 契約〉）。**往後動 `/setup*` 的路徑或欄位，同一個入口要跟著改，並補一條「舊路徑不是 404」的測試**。
- **第 3 步的申請結果沒有回寫畫面**：`applyForUpline()` 回 `{ id, status }`，但 `routes/setup.ts`
  只 `redirect('/setup?step=4')`，`SetupViewState.notice` 只在失敗時走錯誤提示。所以規劃書 §6 說的
  「`approved`＝已接通／`pending`＝等對方同意」兩種字**目前看不到**（要接就在 route 設 `notice`，不必改 view）。
- 貼上端點不會自動拉模型清單，仍要按「抓取選項」（由 cube 的 `options()` 提供）。
- 契約 JSON Schema 匯出（`toJSONSchema`）不存在；「AI 產生的 cube 自動跑契約測試、且能在安裝前呼叫」的工裝也缺。

## 環境與維運

### 服務

- 程式＝`bun apps/ai-cubes/src/index.ts`（**沒有 `--hot`**）。常駐：`setsid nohup bun apps/ai-cubes/src/index.ts >> data/logs/server.log 2>&1 < /dev/null &`（PPID=1）。
- `bun run start` 正式（無 hot）、`bun run dev:server` 才是 `--hot`、`bun run dev` 另起 `scripts/mock-openai.ts`（`AICUBES_MOCK_AI=0` 關掉）。
- 停：先 `pgrep -x bun` 確認剛好一支，再 `kill -TERM <pid>`；**不要** `pkill -f 'apps/ai-cubes/src/index.ts'`（會連自己那條 bash 一起殺），必要時 pattern 寫成 `inde[x].ts`。
- 對外 `:7000`（`http://DUI-N303:7000`）；內部埠 8788 只綁 127.0.0.1（`AICUBES_INTERNAL_PORT`）。DSH Web GUI 在 `127.0.0.1:13080`，它的 `/_login` **不是**本 App。
- `AICUBES_PUBLIC_URL` 只在開機讀一次（`apps/ai-cubes/src/config.ts:48`，預設 `http://localhost:7000`）。它不是「顯示用」：登入 cookie 的 `secure` 看它、setup 第 3 步把 `source: publicUrl` 送給上線當「我這台在哪」（`services/upline-application.ts:167`）。**正式機一定要設成上線打得到的網址**，改它要重啟。
- 改了 `views/`／`routes/` 沒生效＝進程沒重啟；`bun test` 抓不到「跑的是不是新碼」，要打真服務（例：`.run/verify-settings-page.ts`）。
- 隔離實例：`AICUBES_ROOT=/tmp/xxx AICUBES_PORT=7098`。**`AICUBES_ROOT` 只管資料目錄，程式資產根是 `config.assetsRoot`（`cubes/`）**，混用會「貨架種 0 件」（現在 `seedShelf()` 回 `failed`，不再靜默）。
- 任何臨時／測試實例都要給獨立 `AICUBES_ROOT`，否則安裝與 seed 會寫進正式 `data/`。
- 備份一律 `VACUUM INTO`（WAL 模式下 `cp` 會漏最新資料），還原前先 `integrity_check`。備份 `data/system.db` **必須連 `data/master.key` 一起**。
- `data/master.key`＝32 bytes（base64，0600），由 `packages/kernel/src/crypto.ts:19` 的 `getMasterKey()` 在開機時「檔案不存在就產生、存在就讀」，也可用 `AICUBES_MASTER_KEY`（base64）覆寫。它加密 `sys_jwt_keys.private_pem_enc`、cube `secrets`、上線申請私鑰，並衍生 API key 的 pepper（`config.ts:54`）→ **換一把，舊庫所有密文全解不開、所有 API key 全失效**（`docs/規格草案-系統資料庫.md:95`）。刪掉 `system.db` 後它保護的東西一起消失，此時刪它零損失。

### 這台機器

- `uid=991(Harness)`、另有 `docker` 群組；`data/` 檔案 660、目錄 770，Harness 可讀寫。
- `HOME`（`/vol1/@appshare/Harness`）不可寫 → 所有 docker 指令前 `export DOCKER_CONFIG=/tmp/dc`；要 root 的檔案操作走 docker（`--user 991:986 -e HOME=/tmp`），`sudo` 不可用（no-new-privileges）。
- 沒有 systemd／pm2（服務就靠上面那行 `setsid`）。
- 本機沒有瀏覽器：UI 用 `bun test` ＋ `unoCssFor()` 驗 class，用 `@resvg/resvg-js` 渲 PNG 目視（一次性工具，未進 `package.json`）。resvg 不吃 `color-mix`／`currentColor`／屬性選擇器，別拿它斷言正式 CSS。
- 測 db-cube／MariaDB 一律另建 `aicubes_*` 測試庫，不動 `aicube`／`demo_*`／`system`。
- 外網正常（DNS 劫持已解除，`registry.npmjs.org` 直連 200）；舊的 `--add-host registry.npmjs.org:…` 安裝法不用了。

### 憑據

- 唯一來源 `~/.dsh/.credentials.yaml`（0600）；**同一條指令內**取值使用，不要 `echo`／不要 `cat` 整檔。
- Harness 會過濾名稱含 `KEY`／`TOKEN`／`SECRET`／`PASSWORD` 的環境變數，所有子進程都看不到——這是設計，不要 debug。
- `env.yml` 與提示詞只放變數**名稱**，永不放值。`memory.md` 也一樣。

### Graphify

- CLI `~/.local/bin/graphify`（uv tool `graphifyy`，不在 DSH PATH）；插件 7 個 `graphify_*` 工具。
- 改完 `.ts` 就跑 `graphify_build {mode:"update"}`；回「No topology changes」而不覆寫 `graph.json` 是正常，判準是 `graphify_explain <符號>` 查得到。
- 產物在 `graphify-out/`（已 gitignore）。只改 markdown 一般不用重建（`graph.json` 沒有 `.md` 節點）。

### 文件在哪

- 平台契約 `docs/規劃書.md`；應用層實作 `apps/ai-cubes/docs/規劃書.md`；單節點架構 `docs/規格草案-單節點架構.md`；系統資料庫 `docs/規格草案-系統資料庫.md`；知識插槽（只有討論）`docs/規格草案-知識插槽.md`；部署 `docs/部署.md`；逐版變更 `CHANGELOG.md`。
- 兩者衝突以平台為準；與程式碼不符以程式碼為準，並回頭修文件。
- 兩份規劃書**不拆檔、不寫索引行號**：`grep -n '^## '` 現查章節再 read 區間（行號會漂）。理由：兩份合計 34KB，整份讀對「改樣式／文案」類的會話是浪費；拆檔反而讓索引失效、更容易不同步。拆檔門檻＝單檔 >1500 行／100KB 且單節 >10KB 又常被獨立查。

## 架構硬事實

### 單節點與身分

- 一台 Ai-Cubes＝一個部署＝一顆機器人＝一個庫。`users.role` 的 CHECK 只有 `'owner'`（欄位留著供未來擴充）；`requireOwner()` 是唯一的身分守衛，`VIRTUAL_ADMIN`／`requireDeveloper`／`requireWorkspaceUser`／`developer_access`／插槽繼承全部不存在。
- 身分三層：操作者（密碼，`requireOwner()`）／應用（`api_keys`）／終端使用者（`auth-cube` 選配）。`guest` 不是角色，是「沒帶 key 的請求」。
- setup 0→4：歡迎／端點名稱／擁有者帳號／申請上線／完成。第 3 步裝 `official.upline.http` → 綁 `upline`（`baseUrl` 預設 `https://www.aicubes.net`）→ `POST /api/downline/apply`；按「略過」什麼都不寫。
- **表單路徑是 `/setup/init` ＋ `/setup/step/1..3` ＋ `/setup/complete`**（`6d1c3a0` 拆五步時改的；在那之前整頁只有一張表單送 `POST /setup`）。兩個相容入口保留下來，不要刪：`POST /setup` → 302 `/setup`（停在舊分頁的人按「下一步」不再撞 404），`GET /setup/step/:n` → 302 `/setup?step=n`（重整／書籤）。`app.notFound` 會把 `method path referer` 寫進 `server.log`，404 一律先看那一行再猜。
- `ensureJwtKey()` 原本只跑在開機路徑 → 第一次 setup 後對話 500 `JWT key not initialized`；現由 `routes/setup.ts`（step1 與完成）補呼叫。

### 路由與頁面

- 總覽只有 `/overview`（`views/overview.ts`＋`services/overview-data.ts`）；`/bindings`、`/app`、`/app/*`、舊 `/admin/*` 全部 302。單插槽頁是 `/bindings/<slot>?tab=bind|config`。
- 機器人（摘要 → `robotSVG` → `extensionRack` → 圖例）畫在 `/overview` 與 `/skeleton`；插槽設定頁只負責綁定與設定。
- 頂層：`/overview`、`/cubes`、`/skills`、`/assistants`、`/marketplace`、`/shelf`、`/skeleton`、`/setup`、`/login`。稽核頁只從插槽的 `extraLinks` 進，不在選單。
- 三欄 shell：≥80rem 右側對話固定張開佔 20rem（`.shell-main{padding-right:20rem}`），更窄才是浮動抽屜＋遮罩。
- 頁面對應單一階層：`ROOT_PAGE_KEY = "/"`，`pageKeyCandidates()` 逐層退（`/admin/settings` → `/admin` → `/`）；解析不到回 409 `assistant.unresolved` 並記 `run.assistant_rejected`。

### 插槽與綁定

- 插槽＝路由：`packages/shared/src/slot-api.ts` 的 `AI_SLOT_API` 只有 `POST /api/ai-slot/chat` 與 `/api/ai-slot/stream`；**Cube 的方法名＝路徑最後一段**；`create(ctx)` 只給 `ctx.config`／`secrets`／`fetch`／`log`。
- 插槽的 API 要求住在 DB 的插槽定義（`slots.capabilities`／`optionalCapabilities`）。綁定時 `verifySlotCapability()` 先擋：型別對、API 不對也**綁不上**，失敗保留原綁定；沒宣告能力的自訂插槽只驗型別。
- `requires` ＝能力；`requiresSlots` ＝插槽依賴（`official.audit.db` 宣告 `["db"]`）。缺插槽在建立 installation **之前**由 `missingRequiredSlots()` 擋，訊息用插槽標籤。
- 就緒只看核心插槽：`isPlatformReady()` 要求每個 `core:true` 都 `resolveSlotDetail().resolved`，否則 `/v1/runs` 回 503 `platform.not_ready`。
- 插槽定義改版**不自動生效**：升 `version`（同版 `installSlot()` no-op）→ 進貨架 → `/skeleton` 按「更新定義」，或停服務跑 `bun scripts/apply-slot-definitions.ts`。開機 `ensureOfficialSlots({ missingOnly: true })` 只補缺的。
- 強制更新必須**先裝新定義、再解綁**：反過來 `ensureAuditBinding()` 會拿舊定義把 audit 補回去，看起來像解綁沒生效。
- 保護：核心插槽不可刪；`ai`／`db`／`auth` 不給解綁；`official.` 來源不可降級、不可改 key／cubeType、一 resource 一插槽。

### Cube 與設定

- 四類資源 cube／slot／skill／assistant，一律以 zip 在貨架流通。
- 設定是**兩包**：`config_json`（明文）＋ `secrets`（逐 key 加密）。平台不解析語意、只負責加解密；「怎麼拆、怎麼還原」是該顆 Cube 的事。
- **官方 cube 就是 TypeScript 原始碼（2026-11-28 起，15 顆全部）**：住 `cubes/official/<name>/src/index.ts`，`cube.json` 的 `entry` 指它（Bun 直接 `import()` `.ts`，不需要建置）。cube 端**只能用** `import type { CubeContext, CubeModule } from "@aicubes/cube-sdk"` ＋ `} satisfies CubeModule;` —— **不能匯入執行期程式碼**：cube 是 zip 散布物，裝到別台機器上沒有 `node_modules` 可解析（平台端 import 它的只有 `cube-runtime`／`cube-settings`／`cube-loader`）。
- 搬一顆的固定步驟：寫 `src/index.ts` → 刪 `dist/` → `cube.json` 改 `entry` 並**升版本**（已發布版本不可覆寫）→ `bunx tsc --noEmit`（`cubes` 已在 `include`，cube 程式碼從此真的被檢查）→ `bun test` → `bun .run/verify-cube-ts.ts`（裝到 repo 外的暫存 root，證明沒有執行期依賴）。測試若寫死 `cubes/official/<x>/dist/index.js` 要一起改成 manifest 的 entry（`routes/cube-save-setting.test.ts` 已改成照 manifest 找入口）。
- 進度：**15/15 全部搬完**（2026-11-28），`cubes/official/*/dist` 已不存在，所有 `entry` 都是 `src/index.ts`，版本各升一個 minor。驗證方式（改任何一顆都重跑）：`bunx tsc --noEmit` → `bun test` → `bun .run/verify-cube-ts.ts`（裝到 repo 外的暫存 root 再載入）→ 必要時起隔離實例看貨架 zip 內容。`scripts/import-official-cubes.ts` 已改用 `packCubeDir()`（以前只認 `dist/`，`src/` 會被當檔案讀）。
- 兩個選配鉤子：`loadSetting({data, secrets})` → 攤平 JSON（5 秒）／`saveSetting(攤平 JSON)` → `{data, secrets}` 或 `{ok:false, errors}`（15 秒）。沒實作＝按 `writeOnly` 拆（舊行為，15 顆官方 cube 不用改）。唯一入口 `services/cube-runtime.ts` 的 `resolveCubeRuntime()`。
- `writeOnly` ＝**寫得進去、讀不出來**（不要寫「只寫不讀」「不回顯」「不回頭」）。後果：① 表單不回填、只顯示「已設定（留空不變更）」；② 值不進 `config_json`、改存加密 `secrets`、執行時注入 `ctx.secrets[欄位名]`。第②點是平台多做的，標準只要求「不出現在回應」。
- **`writeOnly` 的判定必須在型別分支之前**：v8.35 前 `boolean`／`number`／`select`／`x-widget` 的值先被型別分支接走 → 明文寫進 `config_json` 且不報錯，畫面卻顯示「已設定」（只有實作 `saveSetting()` 的 cube 會被補救，官方 15 顆全沒實作＝15/15 走漏）。現由 `packages/cube-loader/src/config-schema.ts` 的 `assign()`／`handleEmpty()` 收斂八種型別。**新增型別就會再漏一次，這是本專案最容易重犯的錯。**
- 金鑰集合＝schema 的 `writeOnly` **∪** `secrets` 表裡已有的名字。平台自己也寫 secrets（例如核准下線申請寫的 `UPLINE_TOKEN`，schema 叫 `uplineToken`），只看 `writeOnly` 會讓 `ctx.secrets` 少一把、`official.upline.http` 立刻 401。
- `required` 與「已設定」提示必須由**同一支**判斷決定（`requiredAttr()`／`isStored(field, presentSecrets)`）：`writeOnly` ＋已存過就不標 `required`，否則瀏覽器會擋「留空按儲存」、跟旁邊「留空不變更」矛盾。
- `isStored()` **只看 `presentSecrets`、不看 `values`**（`values` 是這輪剛打的；`boolean` 分支每次都寫 `values`，用它判斷會全部誤判已設定）。`boolean` **不能**說「留空不變更」——勾選框沒有留空狀態，沒勾＝明確 `false`。
- `x-immutable`：存過一次就鎖，改要獨立的 `POST /bindings/:slot/config/unlock`（稽核 `binding.settings.unlock`）；不符回 409 **整份不寫**；比對用 `stableStringify`（`1536` 與 `"1536"` 不同）。目前只有 `/bindings/:slot/settings` 這個入口有擋（setup／bootstrap 的程式寫入不記鎖，那時 schema 還沒載入）。
- 設定頁的動作由 cube 提供：`probe(ctx)`／`options(ctx, source)`；入口 `POST /bindings/:slot/test`、`POST /bindings/:slot/config/options`；逾時取 `manifest.limits.timeoutMs`（上限 60s），失敗回一句話不 500。
- `configFormFields()` 只回表單內容、**不含 `<form>`**；要外框與儲存鈕用 `schemaConfigCard()`。
- `x-widget` 全有全無：沒有它，`config-schema.ts` 直接跳過 `object`／`array` 欄位（畫面像少一欄）；名字不合法會顯示錯誤、不靜默丟棄。
- 設定存檔只要有一項驗證錯＝整份不寫並列出錯誤。
- 已發布的 `<cubeId>@<version>` **不可覆寫**：`installCubeFromZip()` 丟 409 `cube.version_exists`；改內容一定要升 `cube.json` 的 version。

### 市集／貨架／上下線

- **兩個詞不准混**：`/marketplace` 頁＝**上線**的市集（入向）；`/shelf` ＋ `marketplace` 插槽＝我給下線的貨（出向）。`loadMarketplace()` 只認上線，`loadShelfMarketplace()` 才是本機貨源。
- 自舉不經市集：`seedShelf()`（repo `cubes/` → `data/shelf/`）＋`installShelfEntries()`（冪等、同版跳過）是唯一路徑。`bundled`／`build:cubes`／`data/marketplace` 都已廢除。
- 貨架＝`data/shelf/` 的 zip ＋ `index.json`；四類一律 zip；`identifyShelfZip()` 只看檔案結構。
- 只改 `cubes/resources/official/*.json` 不會生效：`seedShelf()` 只補沒見過的 `id@version`，改內容要升版或清 `data/shelf/`。
- 進貨只有一個來源＝上線；已安裝的庫只回答「我手上有什麼」；沒上線就是官網下載 zip 再匯入貨架（最上線＝官網）。
- 取貨三階段：`GET /api/marketplace/list.json`（`[{id, version}]`、不分頁）→ `detail/<id>.json` → `files/<id>@<版本>.zip`。`index.json` 舊格式留著（＝list＋detail），標 `Deprecation: true`，自我介紹 `api: 1.2`。
- 上線是靜態目錄，**只收 `<baseUrl>` 下的相對路徑**：`../`、絕對路徑、帶 scheme 一律丟錯（拼錯會打到外站）。
- 上線清單快取 TTL 5 分鐘、`.tmp` ＋ rename、壞檔視同沒有；斷線退回上次清單＋`warning`；`?refresh=1` 走 `fresh: true` 一定重抓。
- 下載驗 checksum：不符丟 `marketplace.checksum_mismatch`(502)，資源庫與貨架都不留半成品。
- `enrichMarketplaceListing()` 分 `new`／`update`／`same`，只有前兩者問 detail（`same` 用本機貨架的名稱與類型、**一個請求都不發**）。
- 市集「已安裝」判定：Cube 比 `<id>@<version>`；Skill／Assistant 比 `skill.<slug>`／`assistant.<slug>`（無版本維度，重下載＝就地更新）。
- 官方 Skill／Assistant 版本化：`source`／`source_version`／`source_hash`。本機改過＝分叉，市集回 `resource.forked`（**不覆寫**）；沒有 `source` 的同名丟 `resource.local_conflict`；回官方版只能按「還原市集版」。
- 一鍵更新沿用設定與金鑰：設定＝新 `defaultConfig` ＋舊設定，金鑰用 `listInstallationSecrets()` 整批複製（不搬＝AI 插槽變「待設定」）；每槽先 `verifyAgainstScope()`，失敗保留原綁定。`db` 一律不自動更新（`UPDATE_BLOCKED`）。
- 「有新版」判定＝同 cubeId、semver 更新、`published`、**且插槽真的能用**；最新一版不合格就往下一個版本找。藍（`info`）＝可更新，**不是第五種狀態**（綠／橘／紅／灰不動）；別用 `filter: drop-shadow` 打光（部位填色只有 12% 不透明度，會整顆染藍綠）。
- 安全刪除＝沒有任何 `bindings` 引用**且**同 cubeId 已有更新的 `published` 版本；`compareVersions()` 回 `null`（版本號壞掉）不算有更新。
- 收下線＝申請制＋JWT，**不碰 `auth-cube`**：後者是「人→我的 App」，下線憑據是「部署→部署」，混用會讓換一顆 `auth-cube` 斷光所有下線。
- 門 vs 貨：`downstream` 插槽＝誰能進來（`authorize(peer)`）；`marketplace` 插槽＝看到什麼（`listCubes()`）。「收不收下線」是裝不裝一顆 cube，不是設定勾選。
- 上線繼承只有 `ai`／`agent`／`systemone`；`settings` 的 `upline.access.<slot>` ＝ `fallback`（預設）／`off`（我有但不借）。`off` 不進 `upline.provides`，`ai`／`agent` 任一 `off` 就沒有 `upline.execution`。**不做 `only`**：對等拓樸下等於硬蓋另一台管理員的決定，而且要等快照才生效。
- `POST /api/upline/run` **自己再查一次** access 並回 403：下線手上的 `provides` 是快照（開機／市集頁／綁定頁才刷新），只擋廣告等於沒擋。
- 代執行只在「本機缺 `ai`／`agent`」時發生（`gateway/upline-run.ts`）；轉發前拔掉 `assistant`／`skill`（本機 slug 對上線沒意義）、保留 `page`／`pageModel`；先過本機 `evaluatePolicy()`（deny 不開 run、不轉發）；`binding_mode = none` 不代打。
- 申請端點**必須免認證**（對方還沒憑據）→ 靠限流＋落庫＋人工批准；被掃的是申請表，不是資源。端點 `/api/downline/apply`、`/api/downline/status`（`status` 不受申請閘門限制）。
- 下線憑據 `dl_live_<id>_<secret>`，解析用 `/^(dl_live_(dl_[0-9A-Za-z]+))_/` —— **不能用第一個底線切**（`id` 自己含一個底線）；名冊只存 HMAC（`token_hash`、`apiKeyPepper`），不與 `api_keys` 共用。
- 上限：`MAX_AUTO_DOWNLINES = 5000`（防呆值，不是容量；拿貨不讀名冊）、`MAX_PENDING_APPLICATIONS = 50`、`MAX_APPLICATIONS_PER_SOURCE = 3` ＋ `pruneApplicationsForSource()`；限流 `AICUBES_DOWNLINE_APPLY_PER_IP`（預設 6 次／10 分）、`AICUBES_DOWNLINE_APPLY_PER_HOUR`（預設 120 次／時）。
- 限流位置：404 判斷之後、`applyDownline()` 之前；名冊滿的 429 也要先判斷再寫入（被擋不留垃圾列）。限流器每個 app 一份（`createApp()` 內建）。
- `settings.downline.review` ＝ `manual`（預設）／`auto`；`auto` 受理即核准（`decided_by='auto'`），但不跳過 `authorize()`。
- `pending` 只是**文案**：`ai`／`agent`／`systemone` 顯示「等待同意」但仍紅、`/v1/runs` 仍 503；不改 `SlotStatus`、不加第四種來源、DB 不加欄位。
- 授權數 `seats` 第一版不做：現在只有 `entitlement.redistributable === true` 才端出去；**真正擋請求的是市集 cube 的 `sellable()`**，平台的 `isRedistributable()` 只貼「僅自用」標籤。`resourceEntitlementSchema` 是 `.strict()`，現在刻意不加 `seats`（加了欄位卻沒扣格程式＝收下但照舊無限轉發，不如 fail closed）。位置已定：判定在清單端點、下載才扣格、撤銷在買方 `/shelf`、一格＝一台下線、授權不往下繼承。

### 安全紅線（動這幾條前先想清楚）

- **JWT 只簽不加密**：payload 只是 base64url、任何人都能讀。憑據不可當明文 claim，要另用對方 RSA 公鑰封存（OAEP-SHA256）。
- **先驗簽章再解密**（`verifyDownlineDecision()` → `openWithPrivateKey()`）。只加密不先驗，免認證的 `POST /api/upline/decision` 就變成解密預言機。
- **撤銷／換綁／改 `baseUrl` 一定清憑據**：`clearUplineToken()` ＋ `deleteInstallationSecret()`；`resetUplineApplication()` 無條件清（含手工貼上的）。
- **TOFU 指紋**：`publicKeyFingerprint()` 取 SPKI **DER** 的 sha256 前 16 hex（四碼一組）。用 DER 才兩台一致、16 hex 才撞不出來；算不出來回 `null`，不要 500。
- 撤銷是終點：`rejected`／`revoked`／`superseded` 不再採納「同意」（只記 `checked_at` ＋稽核 `upline.decision.refused`），也不再輪詢。墓碑不放上線那台。
- 每筆申請重產一對 RSA 當綁定；密文沒有 AAD、沒綁申請編號 → 改成共用金鑰就破（可跨申請替換密文）。
- 殘留風險：兩台同時回滾到撤銷前無法分辨，這一層解不了。
- 公開路徑 `POST /v1/runs` 一律**忽略 `pageModel`**（否則外部可塞 system prompt）；只有 `/app/chat` 採用。
- 稽核 `detail` 有**三份**白名單（`packages/kernel/src/audit.ts`、audit-db、audit-jsonl 的 `DETAIL_KEYS`），新鍵漏一份就是**靜默丟掉**；`sanitizeDetail()` 也會靜默丟非白名單欄位（例如 `from`／`to`），要改用白名單內的鍵。

### 助手／工具／頁面資料

- 助手是唯一面對使用者的入口層；它的 prompt 置於所有 system 訊息最前。
- 助手能用哪些工具只看 `assistant.toolNames`，唯一過濾點是 `packages/kernel/src/cubes.ts` 的 `selectTools()`（沒有 assistant＝一顆都不帶）；`useTools = false` → 不帶任何 skill，請求帶 skill 回 `skill.unavailable`。
- `toolNames` 不進 `hashAssistantContent()`、`installAssistant()` 更新時不動它；官方助手出廠 `toolNames: []`，升級不會自動獲得工具。
- 工具名只能是底線：`^[a-z][a-z0-9_]{1,63}$`。`workspace_status` 已正名 `platform_status`（`tools/platform-status.ts`、`platformStatusTool`），`LEGACY_TOOL_NAMES` 保留舊名相容，`assistantUsesTool()` 與 `selectTools()` 共用同一判斷。
- `pageModel` ＝ `{ path, title, summary, facts[] }`（facts ≤24 條 × 300 字）；`layout({ pageModel })` 內嵌 `<script type="application/json" id="page-model">`。刻意不送 email／帳號 id／`actor_id`。
- 頁面 facts 會出現在 HTML 裡 → 負向斷言要先過 `views/test-helpers.ts` 的 `visibleHtml()`（移除 `#page-model`），否則「不該看到某字」的測試誤紅。
- 對話歷史由助手宣告：`history_json` 的 `mode`／`maxMessages`／`scope`（`page` 預設／`global` 全站共用）；平台不建對話表；localStorage 鍵 `aicubes.chat.<userId>.<slug>[.<page>]`。
- 沒綁知識插槽時平台注入一行「沒有被安裝知識庫」＋三句固定回覆（`unbound`／`unauthorized`／`failed`）；工具只在 `ready` 進 `plan.tools`。
- `embedding` 是獨立插槽（不綁 `ai`）：BYOK 換掉 ai-cube 就會換掉嵌入端點、靜默毀掉既有向量。它與 `policy`／`schedule` 一樣只有本機一種來源。

### 排程與稽核

- 排程：`services/schedule-engine.ts` 每 60s tick（`SCHEDULE_TICK_MS`），`target` ＝ `<slot>.<action>`；`PLATFORM_ACTIONS`（`storage.cleanup`／`audit.purge`）動平台，其餘交 `services/slot-cube.ts` 呼叫 cube 的 `run()`。契約 `schedule.job@1.0`，**cube 不持有 timer**。
- 未綁 `schedule` 時引擎照樣 tick、只是問不到工作；設定頁「自動清理」的文案必須跟 `scheduleStatus()` 的四種狀態說話，不能寫死「每日凌晨」。
- 稽核走選配的 `audit` 插槽：沒綁時 `writeAudit()` no-op、查詢回空、`purgeAudit()` 回 `{deleted:0, driver:"none"}`，**不退回平台表**（「沒裝就不記錄」是定調）。`openAuditSink()` 回 null 時必須 `configureAuditSink(null)`，否則解綁後還在寫。
- `audit` 不代綁：`ensureAuditBinding()` 沒有綁定列就回 `null`，`binding_mode = 'none'` 視為明確不要。
- 保留天數／每頁筆數是 audit-cube 的 config（`retentionDays` 1–3650 預設 180、`pageSize` 25–500 預設 200），平台只讀 `describe()`；`purge()` 不給門檻就由 cube 自己算。換一顆 audit-cube 平台不用改。
- 稽核刪舊紀錄**不重算 hash 鏈**：鏈證明的是「存活範圍沒被改過」，不是「歷史沒被刪過」。
- 分頁先 `countAudit()` 再夾頁碼（`?page=999` 拿最後一頁），篩選同時餵 `listAudit()` 與 `countAudit()`；日期用在地整天、結束＝隔天 00:00 減 1ms（不要 `+86400000`，跨 DST 會少一小時）。

### 前端（UnoCSS ＋ Alpine）

- 專案講的「daisyUI class」其實是 `services/uno.ts` 的 shortcuts（`card`／`btn`／`input`…）。UnoCSS **執行時**掃真的出現在 HTML 的 class：沒定義的 class 不報錯、只是不產生規則（tsc 與肉眼都看不出）。
- 改完用 `unoCssFor(渲染後 HTML)` 檢查（`views/styling.test.ts` 就是這樣驗）；`link-*` 在 `presetWind4` 產不出規則，用 `link text-primary`。
- 曾漏的實例：`field`／`text-danger`／`bg-raised`／`border-line`／`btn-soft`／`label-text-alt` 未定義（輸入框因此沒框線）。
- 顏色走 `--c-*` CSS 變數（`:root` 淺色／`.dark` 深色成對，現 40 個）；`localStorage['aicubes-theme']`；`themeHead()` 在 `<head>` 同步掛 `.dark` 避免閃爍。
- `primary`（文字／連結）與 `primary-solid`（實心按鈕）刻意分開；`error`／`error-solid` 同理；`hover` token 避免深色下越 hover 越暗。
- Alpine 的 `:class` 只加不減、UnoCSS 產出順序 ≠ 書寫順序 → 狀態改用 `SHELL_CSS` 的 `.is-open`（靠特異性決勝）；要壓過 utilities 的 `.btn` 得用 `body` 前綴（0-1-1）。
- **setup 精靈的步驟列是 `SETUP_CSS` 的 `.setup-steps`／`.setup-step`**（`views/setup.ts` 的 `stepper()`）：
  版型抄 HyperUI Steps 的「分組＋當前步驟高亮」（MIT），五格、當前那格底色＋左右箭頭切角，
  `is-current`／`is-done` 用特異性決勝（跟 `.shell-chat.is-open` 同一招）。三個坑：
  ① 當前格底色 `--c-setup-current` **必須實色**，半透明會被箭頭疊成更深的三角形；
  ② 5 欄一欄約 120px，`grid-template-columns` 要 `minmax(0,1fr)`（純 `1fr` 會被中文標題撐破卡片），
  說明限 6 個全形字；③ 手機（<40rem）是直的五行單行版，40rem 以上才並成五欄並畫箭頭
  （五列各兩行會讓 380px 螢幕的步驟列吃掉 260px）。箭頭只在 `:first-child`／`:last-child` 收邊。
- `<dialog>` 置中要 `.ui-dialog{position:fixed;inset:0;margin:auto;height:fit-content}` —— `fit-content` 不能省（`presetWind4()` 的 `*{margin:0}` 會蓋掉）。
- template literal 裡不能出現反引號（`ALPINE_BOOT`／`SHELL_CSS`／`DIALOG_CSS` 都因此被截斷，`tsc` 噴的卻是無關的怪錯）。
- 晶片文案與點擊結果共用 `definitionUpdateState()`（`latest`／`available`／`downgrade`／`unknown`），不許文案先於狀態下結論。
- 骨架頁的左右手照畫但不包連結（`hrefOf: () => "#"`）、不進 Tab：「不要能點」≠「不要存在」，回空字串會變斷手。
- 對話輸入區兩列：textarea `block h-20 w-full`，按鈕列 `mt-2 flex items-center justify-end gap-1`（停止→送出）；抽屜與管理頁「試聊」共用 `chatWidget`。
- 霧面玻璃＝`--c-shell-bg`（深色比 base-100 亮）＋ `backdrop-filter:blur(16px)`，不支援才退回不透明。
- 清單頁（`/cubes`／`/skills`／`/assistants`）是「表單整張卡置頂、表格在下」，不採左右分欄（內容區兩側還有選單與對話欄）。
- 市集是卡片牆：`?type=` ＋ `?page=`（一頁 9 張，沿用 `pager()`），排序插槽→Cube→Skill→Assistant、同類照中文主名；類型標籤一律英文（`typeNames`）。

### 命名

- `name` ＝中文主名（Cube 不夾「Cube」、插槽以「插槽」結尾）；`nameEn` ＝全小寫 kebab ＋角色後綴（`-cube`／`-slot`／`-skill`／`-assistant`）；內部 id 只在 tooltip／資源庫露臉。
- 每顆 Cube 自帶 `icon`（套件內 PNG 相對路徑，上限 64KB）；安裝時 `assertCubeIcon()` 擋 `cube.missing_icon`／`cube.invalid_icon`；市集契約用選填 `fetchIcon(id)`，沒帶就退回類型圖。
- 品牌圖示只有真的接外部產品那兩顆用官方 mark：MariaDB 是單色黑且條款禁改色（淺色圓角底板 `#f2f3f5`）；SQLite 用 Simple Icons（CC0）＋`#003B57`；`ai-openai-compatible` 刻意不用 OpenAI 標誌（它接的是任何相容端點）。

## 踩過的坑（同型的錯別再犯）

- **「DB 有版本紀錄 ≠ 磁碟有檔案」**：`data/cubes/<cubeId>/<version>/` 缺檔 → `loadConfigSchema()` 失敗、頁面退回 JSON textarea。先看 `schemaError` 或 `ls`，不要先懷疑 UI。
- 寫 SQL 前先看 `packages/kernel/src/schema.ts` 的 `CREATE TABLE`：曾把 `secrets` 的欄位猜成 `name`／`scope`，讓 `/bindings/<slot>` 全部 500。
- 大檔整段替換後先看 `git diff` 有沒有「只有刪、沒有等量補」：曾把 `/skills`、`/assistants` 整組路由刪掉（views 還在，只有路由不見）。
- 「改了卻沒生效」照這個順序查：進程重啟了嗎 → 插槽定義升版了嗎 → 快取（`data/cache/upline/`、`listingPromise`）清了嗎 → 最後才懷疑程式。
- 測試會寫到正式 `data/`：任何臨時實例都要 `AICUBES_ROOT=/tmp/...`。
- 送出後灰色空白好幾秒不是串流壞掉，是模型在思考（Qwen3 只吐 `delta.reasoning_content`，cube 只取 `delta.content`）。
- Bun 的 mariadb 驅動把 `BIGINT` 與 `SUM()`／`AVG()`（DECIMAL，型別 246）回傳成**字串**，`new Date("…")` 會變 `Invalid Date`；`db-mariadb` 的 `normalizeRows()` 依欄位型別轉回 number，但只轉數字型別（`TEXT` 的 `"1"`、JSON、超過 `Number.MAX_SAFE_INTEGER` 都保持字串）。
- 匯入腳本會被 `.DS_Store` 之類的點檔弄成 `ENOTDIR`；版本目錄大小寫也要一致。

## 這份檔案自己的規矩

- 想查「這個決策當初怎麼吵出來的」→ `grep -n '<關鍵字>' .dsh/memory-archive.md`（2,619 行原文，含已被推翻的版本）。
- 要砍東西之前先 commit：`.dsh/memory.md` 已納入版控（`.gitignore` 是 `.dsh/*` ＋`!.dsh/memory.md`），`git show <commit>:.dsh/memory.md` 取得任何舊版。
- `memory.md` 不寫過程與逐版流水帳（那些屬於 `CHANGELOG.md`），也不寫「以後可能」的猜測。
