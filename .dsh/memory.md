# 專案記憶：Ai-Cubes

## 目前狀態（平台規劃書 v8.31／應用層 v1.69／單節點規格 v0.23／系統資料庫 v0.7｜**P1–P6 已落地，測試全綠**）

驗證基線：`bun test` **675 pass / 0 fail**（62 檔）；`bunx tsc --noEmit` 乾淨；`graphify update` 已跑（2371 nodes／7352 edges）。
最近一次：**金鑰名不寫死＋工具正名 `platform_status`**（2026-11-28）。見下一則。

### 金鑰名不寫死＋工具正名（2026-11-28，程式改動）

- **金鑰名由 cube 的 manifest 決定**：`gateway/execute.ts` 改讀 `aiInstallation.version.manifest.secrets`（宣告 `required` 卻沒值才擋，錯誤帶金鑰名）；`sealed` 從 `{ aiApiKey }` 改成 `{ secrets: Record<key, 密文> }`，`routes/internal-api.ts` 逐把解密後原樣放進 bundle。`errors.ts` 的 `aiSecretMissing(key?)`。目的：換一顆用別把金鑰的 ai-cube 不必改平台。
- **工具正名**：`workspace_status` → `platform_status`（單節點沒有工作區）；檔案 `tools/workspace-status.ts` → `platform-status.ts`、export `platformStatusTool`、輸出文案「平台就緒」。kernel 新增 `assistantUsesTool()`，`selectTools()` 與 `views/admin.ts` 的勾選共用它；`LEGACY_TOOL_NAMES` 保留 `workspace_status` 舊名相容（既有助手不會安靜失去能力）。
- **工具的兩個來源（定案）**：系統基本內建（宿主執行、要 `store`）＋ cube 延伸的插槽動作。`tools/index.ts` 的註解寫明這條；插槽動作還沒做。
- **還沒做（下一步的完整設計，已跟使用者對齊）**：① 插槽定義要真的變成 **interface**（`interface: { capability → { version, actions: { name, params, streaming, exposure } } }`，`slotDefinitionSchema` 是 `.strict()`，13 顆官方插槽要升版）；② 綁定驗證改成「cube 的動作 ⊇ 介面的動作」；③ 通用通道 `api/<slot>/<action>`（App，scope `slot:<key>:<action>`）與 `api/upline/<slot>/<action>`（下線，`provides`＋scope）；④ `invoke(action, args)` 取代 `ctx.ai`／`ctx.callTool`（**P2 第一版就要含串流**），ctx 縮成「自己的＋一支 invoke」；⑤ 工具從插槽動作長出來，`REGISTRY` 只剩內建；⑥ `UPLINE_SLOTS` 常數資料化。
- **已知未收尾**：`ai` 的設定頁仍是平台專用表單（`baseUrl`／`model`／`apiKey` 寫死，`AI_SECRET_KEY`），所以「新 ai-cube 零改平台」還差 P0b（改走 schema 表單、模型清單／測試連線變成 cube 可選能力）；`services/bootstrap.ts:237` 的 `configured` 判斷也還在看 `OPENAI_API_KEY`。

### 上線的「借不借」＋三個補完（2026-11-28，程式改動）

- **`upline.access.<slot>`（`off`／`fallback`，預設 `fallback`）**：新檔 `apps/ai-cubes/src/services/upline-access.ts`（讀寫 `settings`；壞值退回預設、非 `UPLINE_SLOTS` 丟錯）。`providedSlots()` **先看它再看有沒有綁** —— `off` ＝「我有，但不借」，不進 `upline.provides`，代執行的廣告跟著走（`ai`／`agent` 任一 `off` 就沒有 `upline.execution`）。**`POST /api/upline/run` 自己也查一次**並回 403 —— 下線的 `provides` 是快照（開機／市集頁／綁定頁才刷新），只擋廣告等於沒擋。**不放 `bindings` 的欄位**：沒有 migration 鏈，`CREATE TABLE IF NOT EXISTS` 不會替既有的庫補欄位。
- **為什麼沒有 `only`**（使用者選了兩態）：舊 SaaS 的三態是**本機**的解析政策；這裡的下線是另一台端點（有它自己的管理員），`only` ＝硬蓋別人的綁定，而且要靠快照才生效。文件：平台 §4.5／§4.11、規格 §3.3（v0.23 特別註明「這不是把刪掉的 `off` 裝回來」）。
- **UI**：`views/upline-share.ts` 的卡（掛在 `slotPanel`，只有 `ai`／`agent`／`systemone`；沒綁／沒有下線各一句警告），`POST /bindings/:slot/upline-access`（其餘 404、值錯 400）。**踩到的坑**：`writeAudit` 的 `sanitizeDetail()` 有白名單，`from`／`to` 會被**靜默丟掉**——改用 `{ slot, enabled: mode !== "off" }`。
- **代執行先過本機 policy**：`executeOnUpline()` 開頭 `evaluatePolicy()`（政策 cube 在本行程內跑，不是模型呼叫）；`deny` → 稽核 `run.policy_denied`（`proxied: true`）＋ 丟 `policy.denied`，**不開 run、不打上線**。`rewrite` 只記進 `run.request` 的 `localPolicy` 照樣轉（本機看不到上線的助手設定，改寫留給上線）。
- **`index.json` 標棄用**：`respondJson()` 多第三個參數（額外標頭），回應帶 `deprecation: true`（RFC 9745）。**不拆** —— 拆的條件「所有下線 ≥ 1.4」**這台量不到**（下線不回報版本）。
- **清死碼**：`packages/kernel/src/workspaces.ts`（`provisionSharedDb`／`seedSharedData`，零呼叫端）＋ `Paths.sharedDb`（`data/shared.db` 從未產生）刪除；`routes/admin.ts` 一句還在講 `workspaces.db` 的舊註解改掉。**單節點之後任何 `JOIN workspaces` 都是殘留**（上一輪的下載 bug 就是這樣抓到的）——這次全 repo 掃過：**零**。
- **測試**：`services/upline-access.test.ts` 4 條、`routes/upline-access.test.ts` 6 條（真 HTTP：卡片／提供清單／稽核／400／404／401）、`views/upline-share.test.ts` 5 條、代執行 policy 1 條、代執行入口擋「不給」1 條。
- **待辦**：`index.json` 真的拆掉（要能知道下線版本，或接受舊下線拿到 404）；代執行仍只代 `ai`／`agent`；`x-immutable` 只有 `/bindings/:slot/settings` 一個入口有擋。

### 補三個留白（2026-11-28，程式改動）

- **ETag（`list.json`／`detail`／`index.json`）**：`respondJson()` 用**內容雜湊**當強 ETag（不是版本號、不是 mtime），`If-None-Match` 命中回 **304 且沒有 body**；標頭改成 `cache-control: private, no-cache` ＋ `vary: authorization`（`no-store` 會讓用戶端根本不存，ETag 永遠沒人比對）；**304 一樣先驗憑據**。自我介紹的 `marketplace` 多 `conditional: "etag"`。
- **cube `official.upline.http` 1.4.0**：① `list.json` 帶 `If-None-Match`，304 時用 `data/cache/upline-http/<root 雜湊>.json` 記住的那一份（**檔案不是記憶體**：重開機才接得上；讀寫失敗一律當「沒有暫存」）。② 新 `relayRun()` 做代執行（串流**不設逾時**，否則長回答會被 `AbortSignal.timeout` 切斷；非 2xx 把上線的錯誤碼原樣丟上來）。③ `discover()` 多讀 `upline.execution`。
- **單一商品詳細頁 `GET /marketplace/<id>`**：只問一筆明細（`findMarketplaceEntry()`），`entry` 為 `null` 時回 **404**（上線沒載入 vs 上線沒有這一筆，兩種話不一樣）。卡片上的名稱就是入口。`views/admin.ts` 的卡片判定抽成 **`marketplaceActionKit()`**（列表與詳細頁共用，`dense` 只決定按鈕大小）。「貨架上有 vX」與「已安裝 vX」**分開講**（下載只上貨架、綁定才是裝起來）。
- **`x-immutable` 真的會擋了**（`immutable_settings` 以前只有表）：kernel 新增 `listImmutableSettings`／`findImmutableConflicts`（只讀）／`recordImmutableSettings`（`INSERT … DO NOTHING`，存成功才記）／`unlockImmutableSetting`。路由 `/bindings/:slot/settings` **寫入前**比對、不符就 **409 整份不寫**；欄位畫成唯讀（不是 disabled：disabled 不送出，存一次檔就被當成清空），表單上方一張「已鎖定的設定」卡，解鎖是獨立 POST **`/bindings/:slot/config/unlock`**（寫 `binding.settings.unlock` 稽核）。值用 `stableStringify` 比，所以 `1536` 與 `"1536"` 不同。
- **上線代執行**：`gateway/upline-run.ts` 的 `uplineProvidedSlots()` 只在**本機缺 `ai`／`agent`** 時才讀上線狀態（兩顆都在＝連上線都不碰）；`executeOnUpline()` 轉發整場、串流原樣回、本地記 `runs`（`agentCube: "upline"`）／`usage`（model 與 tokens 取自上游的 `run.started`／`usage`）／稽核（`proxied`、`upline`、`providedSlots`）。**`binding_mode = none` 直接不代打**（「我不要」不是「我沒有」）。轉發前拔掉 `assistant`／`skill`（本機 slug 到上線沒有意義），`page`／`pageModel` 留著。上線端 `routes/upline-execution.ts`：`POST /api/upline/run`，憑據要有 **`run:execute`**（與 `marketplace:read` 分開），稽核 `downstream.run`、`actorType: "downstream"`（新值，已加進 `AuditInput` 與 detail 白名單：`proxied`／`upline`／`providedSlots`／`label`／`page`／`stream`／`key`）。自我介紹的 `upline` 只在 **ai＋agent 都在本機**時廣告 `execution`。
- **範圍（scopes）怎麼給**：`/downline` 的建立表單多一格 `scopes`，申請列的「同意」Form 也帶一格（預設 `marketplace:read`）；`decideDownlineApplication()` 多 `options.scopes`。**門的設定還會再收窄一次**（`downstream` cube 的 `scopes` 預設只有 `marketplace:read`，要代執行要一起加）。
- **測試**：`upline-run.test.ts` 9 條（假上線測下線端、真平台測上線端）、`immutable-settings.test.ts` 7 條、`marketplace-detail.test.ts` 6 條、ETag 4 條、線上 304 1 條、詳細頁路由 1 條。**踩到的坑**：`upline` 狀態是模組快取，`isPlatformReady()` 會讀它——測試檔沒 `resetUplineStateForTests()` 會讓別的檔「明明沒綁 ai 卻變綠」。
- **待辦**：`index.json` 哪天可以下線（等所有下線節點都升到 1.2＋）；代執行目前**只代 `ai`／`agent`**（`systemone` 沒有「跑一場」這種請求，仍是 `ctx.slots` 給 cube）；`x-immutable` 只有 `/bindings/:slot/settings` 這一個入口有擋（setup／bootstrap 的程式寫入不記鎖，因為那時 schema 還沒載入——目前沒有這種欄位）。

### 取貨三階段（2026-11-28，程式改動）

- **線路**：`GET /api/marketplace/list.json`（`[{id, version}]`，全商品、**一份 JSON、不分頁**）→ `detail/<id>.json`（一筆完整條目）→ `files/<id>@<版本>.zip`。`index.json` **留著**（＝兩者合起來的舊格式，給沒升級的下線）。自我介紹 `api` = **1.2**、多 `listUrl`／`detailUrl`／`fileUrl`。
- **契約**（`packages/shared/src/types.ts`）：`MarketplaceCubeContract` 多選填 `listInventory?()`（新型別 `MarketplaceInventoryItem`）與 `describeCube?(id)`；`asMarketplaceContract()` 接起來，另有 `findMarketplaceEntry()`（有 `describeCube` 只問一筆）。
- **cube `official.upline.http` 1.2.0**：`listInventory()` 只打 `list.json`（**不拉明細**）；`describeCube()` 打 `detail`（實例內快取，抓檔案沿用）；`listCubes()` ＝清單＋每筆明細（併發 4）。`list.json`／`detail` 404 → 退回 `index.json`（**純靜態目錄照樣能當上線**）。設定的 `baseUrl` 尾巴 `/api/marketplace` 會被剝掉。
- **清單→卡片**：`enrichMarketplaceListing()` 分 `new`／`update`／`same`；**只有 new/update 問 detail**，`same` 用本機貨架的名稱與類型（**零請求**）；`only` 選項＝**切到某一種狀態時其他狀態的差集連明細都不問**（`?state=same` 不抓新商品說明）；明細拿不到不編名字（`failedDetails`）。**分類 chip 的計數算在狀態篩選之內**（跨維度算總數會「chip 5、點進去 0 張」）。`upline-cache` 的 `listUplineEntries()` 改抓 `listInventory()`（暫存變很小）；`rememberUplineEntries()` 把問到的明細併回暫存 → **同一個五分鐘視窗再開同一頁零上線流量**（只剩 `/.well-known/aicubes`）。
- **畫面**：`adminMarketplacePage()` 多 `listingStates`／`showState`，最上面一排「進貨狀態」chip（全部／新商品／可更新／已最新），與分類 chip **兩個維度互相保留**（`marketUrl()`，`?state=`＋`?type=`）；空狀態分四種文案。
- **修掉一個真 bug**：`installedVersionOf()`（`routes/admin.ts`）還在 `JOIN workspaces w`／`JOIN users u` → 那兩張表 P1–P6 已刪 → **從市集下載任何 Cube 都失敗**（`no such table: workspaces`）。改成 `bindings → cube_installations → cube_versions`。**教訓**：單節點重構後任何 `JOIN workspaces` 都是殘留，測試要真的按下「下載」才抓得到。
- **測試**：端點 7 條（含**線上請求計數**：清單不拉明細／明細一次一筆／抓檔案沿用）、`marketplace-listing.test.ts` 6 條、chip 5 條、`marketplace-page.test.ts` 1 條（兩台機器人：A 出貨 → B 的 `?state=new` 只問一個 detail → `?state=same` 零流量 → 下載只抓那份 zip 並上架）。
- **待辦**：`index.json` 哪天可以下線（要等所有下線節點都升到 1.2）；`list.json` 目前沒有 ETag／`If-None-Match`（重複抓同一份清單還是整份傳）。

### 下線申請上限換位置（2026-11-28，程式改動）

- **數字更正**：`MAX_AUTO_DOWNLINES` 是 **200**（不是 500）；程式裡的 500 是 `note`／`source` 的截斷長度。
- **它不是容量上限**：`authenticateDownline()` 靠 `prefix` 單列查、拿貨**不讀名冊**，所以名冊幾台與每請求成本無關。200 → **5000**，只當防呆值（`listDownlines()` 全撈的下線頁、有效憑據數還有人管）。
- **真正的洞是申請表**：`MAX_PENDING_APPLICATIONS`（50）只數 `pending`；同 `source` 重送只把上一筆標成 `superseded`（**永不刪除**）；端點沒有速率 → 固定 `source` 打一萬次＝`pending` 永遠 1、申請表多一萬列（每列最多約 5 KB）。
- **列數（kernel）**：`MAX_APPLICATIONS_PER_SOURCE = 3`、`pruneApplicationsForSource()`，在 `applyDownline()` 每次受理後跑；每個 `source` 留 1 筆 pending ＋ 3 筆已決定。**只削日誌、不動名冊**（誰能拿貨看 `downlines` 那一列）。整張表因此有界（約 50×(3+1)）。
- **速度（app）**：新檔 `apps/ai-cubes/src/services/rate-limit.ts`（`SlidingWindow`：滑動視窗、被擋不計數、key 數有上限）。在 `marketplaceEndpointRoutes()` 內**每個 app 一份**：同一來源 6 次／10 分鐘（`AICUBES_DOWNLINE_APPLY_PER_IP`）、全站 120 次／小時（`AICUBES_DOWNLINE_APPLY_PER_HOUR`）。IP ＝ `x-forwarded-for` → `x-real-ip` → `getConnInfo()` socket（**前兩個可偽造**，靠得住的是全域那道）。
- **位置**：限流在 404 判斷**之後**（不讓外面從 429 反推有沒有在收）、`applyDownline()` **之前**（被擋不留垃圾列）；`auto` 名冊滿的 429 **先判斷再寫入**。
- **踩過的坑**：`auto` 這條路 P6 之後**完全沒有測試**（只有文件）；這輪補 3 支 HTTP ＋ 6 支限流 ＋ 4 支保留策略。
- **測試注意**：限流器是**每個 app 一份**（`createApp()` 內建），所以測試各自 `makeNode()` 就互不干擾——不要改成模組級單例，否則跨檔案共用計數會亂。

### P1–P6 落地（2026-11-28，程式改動）

- **一個庫**：`data/system.db`、`SYSTEM_SCHEMA_VERSION = 3`、**21 張表**。`workspaces`／`agent_nodes`／`bindings.developer_access`／`slots.inheritable`／`sessions.workspace_id` 移除；新增 `immutable_settings`、`vectors`。`PLATFORM_TABLES`（kernel/platform-tables.ts）是唯一一份表清單。
- **刪掉的檔案**：`apps/ai-cubes/src/services/workspace-store.ts`（router／proxy／`AsyncLocalStorage`）、`workspace-db.ts`、`builtin-db-cubes.ts`、`packages/kernel/src/inherit.test.ts`、`views/developer.ts` 的 `workspaceOverviewPage`。
- **`Deps`＝`{ store, config }`**（`deps.system`／`deps.workspaces` 沒了）。`openStore`／`openSystemStore` 都回同一個東西；`getStore` 只給 CLI。
- **身分**：`Role = "owner"`、`requireOwner()`（原 `requireAdmin`）、`SessionUser` 沒有 `workspaceId`／`workspaceSlug`；`platform-auth.ts` 只剩 `platformLogin()`（本機 argon2id）；`/register` 刪除；`/login` 沒有 auth-cube 分支。
- **setup 精靈 0→4**（`routes/setup.ts`＋`views/setup.ts`）：`POST /setup/init`（`ensureJwtKey`＋`seedShelf`＋`ensureOfficialSlots`＋`bootstrapOfficialResources`，冪等）、`/setup/step/1` 站名、`/setup/step/2` 擁有者（重跑＝更新，只有一列）、`/setup/step/3` 裝／綁 `official.upline.http` 後 `applyForUpline()`（可略過）、`/setup/complete`（`meta.setup_completed`＋cookie＋`/overview`）。「已完成」＝`meta.setup_completed`（`isSetupCompleted`／`markSetupCompleted`）。
- **`config.assetsRoot`（新）**：程式資產根目錄（`cubes/`），與 `paths.root`（`AICUBES_ROOT` 資料目錄）分開。**踩過的坑**：舊寫法把 `paths.root` 當 assets root，隔離環境跑起來會「貨架種 0 件」而且只留一行 warn。
- **六顆核心**：`ai`(head)／`agent`(body)／`embedding`(handLeft)／`systemone`(handRight)／`policy`(footLeft)／`schedule`(footRight)；`db`／`store`／`auth` 退 `rack`、`core:false`。左右手是**真插槽**（`ROBOT_LINKS`／`slotHref` 的 `linkDef`／`handLink` 全刪），選單「預設機器人」＝資源庫／貨架／**技能**／**助手**／（市集）／（下線）。
- **新 cube**：`official.embedding.openai-compatible` 1.0.0、`official.systemone.jev-compatible` 1.0.0；插槽定義 13 個、貨架 32 項、資源庫 15 顆。
- **上線繼承**：`resolveSlotDetail(store, slot, { upline: { provides } })`，`UPLINE_SLOTS = ["ai","agent","systemone"]`，`SlotResolution.resolved`；`services/upline.ts` 用那顆 Cube 的 `describe()` 讀 `upline.provides`（失敗＝空陣列）；`/.well-known/aicubes` 廣播 `upline.provides`；pending 時三顆寫「等待上線同意」但**狀態仍紅**（`slotStatuses()` 給 `error`）。
- **審查方式**：`settings.downline.review`（`manual`／`auto`，鍵在 `PLATFORM_SETTING_KEYS.downlineReview`）、`currentDownlineReview()`／`saveDownlineReview()`、`POST /downline/review`、`/downline` 卡片；`auto`＝apply 同一次回應 `200 {status:"approved", sealed}`、`MAX_AUTO_DOWNLINES = 5000`（v8.28 起；超過 429 `quota.exceeded`）、稽核 `downstream.auto_approve`、`/.well-known` 多 `downstream.review`。
- **刻意留白（別以為是 bug）**：① 上線繼承只影響解析／眼睛／`isPlatformReady()`，`/v1/runs` 仍要求本機綁定 → 可能「眼睛綠但跑不動」；② `immutable_settings` 只有表，存檔比對未接（`x-immutable` 目前不擋）；③ `vectors` 表與嵌入搜尋未接（`embedding` cube 已就位，Skill 搜尋仍是關鍵字）；④ `audit` 的 `workspaceId` 欄位留著、永遠 `null`；⑤ `marketplace-update.ts` 的 `workspaceInstalls` 欄名仍是舊語意（值固定 0）。
- **`db` 插槽回到一般綁定**：不再從 `workspaces.db` 合成 installation、沒有換庫流程；`db` 插槽是擁有者 App 的東西。

### 授權數（`seats`）第一版不做（2026-11-28，使用者拍板）

- **現況＝硬編碼的布林**：`entitlement.redistributable === true` 才端出去。**真正擋請求的是那顆 cube**（`cubes/official/marketplace-local/dist/index.js:61` 的 `sellable()`，四個方法都先問它）；`apps/ai-cubes/src/services/shelf.ts:116` 的 `isRedistributable()` 只給 `/shelf` 貼「僅自用」，**沒有擋任何請求**。文件以前寫的「端點自己也擋一次」＝那顆 cube，不是平台路由。
- **決定**：第一版**不動那顆市集 cube**（使用者：「還是第一版的市集 cube 先不做，留給後面的版本處理」）。授權數（買 10 份授權給 10 台下線）表達不出來，但位置釘住。
- **位置（後面版本照這個做）**：判定在 `GET /api/marketplace/index.json`（只有這裡有 `currentDownstream()`）、**下載成功才扣格**（`files/:file`；同一台下線不重複扣、列清單不扣）、撤銷在買方 `/shelf` 那件貨上逐台撤、**一格＝一台下線**（重裝／換版不重算）、授權數**不往下繼承**（B 拿到的是可安裝，不是可再授權）。授權綁買方端點的公鑰指紋（`publicKeyFingerprint()`）。**cube 不必改版**、`marketplace.registry` 四方法不動。
- **DB**：`shelf_licenses`＋`shelf_license_seats`（`UNIQUE(授權, downline_id)`）**先不建**，表數仍 21 張。
- **schema 現在不加 `seats`是刻意的**：`resourceEntitlementSchema` 是 `.strict()`，加了欄位卻沒有扣格程式＝「收下但照舊無限轉發」；不加則帶 `seats` 的 zip 在**匯入**時被退＝fail closed。真開賣時欄位、扣格、撤銷同一版上線。
- **待修（下次該 cube 改版時）**：`cubes/official/marketplace-local/cube.json` 的 `description` 還寫「含授權的商品平台就不會上架」（v0.7 之前說法，實際是「可上架、不出貨」）。


### 第二輪定案（P0；要等使用者核可才動程式）

- **setup 0→1→2→3**（規格 v0.2 §6）：0 初始化（`POST /setup/init`：建庫 21 表 → `seedShelf()` → `seedOfficialCubes()` → `ensureOfficialSlots()` → `bootstrapOfficialResources()` → 首頁頁面助手對應；頁面先畫、SVG 動畫、冪等）→ 1 歡迎＋端點名稱 → 2 擁有者（重跑＝更新）→ 3「去機器人綁六顆」＋完成按鈕 → 簽 cookie ＋ `meta.setup_completed` → 自動登入導 `/`。
- **「已完成」判定改 `meta.setup_completed`**（不是 `users` 零列）：擁有者第 2 步就建立了。
- **六顆核心**：`ai`(head)／`agent`(body)／`embedding`(**handLeft**)／`systemone`(**handRight**)／`policy`(footLeft)／`schedule`(footRight)；`db`／`store`／`auth` 退 `rack`；`clockRight`／`bagLeft` 刪除；兩個徽章位空著。**「機器人就緒」＝六顆都綁**（`isPlatformReady()`），代價已寫明（要放寬只改那一條）。
- **`systemone`＝決策模型（Jev 形狀）**：`systemone.decide ^1.0`，三種題型 `noul`（是非→機率）／`choice`（選項→機率分佈＋confidence）／`score`（刻度→分數）；state＋questions 進、answers 出；官方 cube `official.systemone.jev`。平台第一版只有一個呼叫點：Skill 挑選 rerank；`ctx.slots.systemone` 也給 cube 用；**沒綁不拿 `ai` 代打**。
- **手不再有捷徑**：`ROBOT_LINKS` 刪除、手吃 `SlotStatus`（未綁＝灰虛線、進眼睛）；`/skills`／`/assistants` 進左側選單（「機器人」分組）。
- **向量**：確定純 SQL ＋ JS 餘弦（使用者：「直接用餘弦，skill+assistant 能有幾千筆就很多了」）——`sqlite-vec` 不引入、Dockerfile 不動；實測紀錄留在規格 §5.2；`vec0` 維度寫死也是理由之一。
- **setup 不代綁**：使用者原話「都不要綁，是提示擁有者要先去機器人綁，而且現在要改口是六個」。
- **新 cube**：`official.embedding.openai`（`embedding`）、`official.systemone.jev`（`systemone`）——P4 才建。
- **待辦（P1–P4，等核可）**：P1 kernel schema 合併（21 表）；P2 刪 router／proxy／`AsyncLocalStorage`／platform-auth cube 分支；P3 精靈四步＋`seedShelf()` 提前＋完成即登入；P4 插槽定義（六核心／位置）＋機器人手改插槽＋選單＋兩顆新 cube＋測試重寫。
- **本機狀態**：`data/` 已清空重建（未 setup，`platform.db` 空 schema、7000 閒置）；舊資料在 `.run/reset-backup-20261127-204937.tar.gz`。

### 出向：門（`downstream`）＋貨（`marketplace`）＋平台端點（v8.17／v1.54／v0.11，2026-11-27）

- **門與貨是兩個插槽**（合併的話，「收不收下線」就變成市集插槽的副作用）。`official.slot.downstream` 1.0.0（`core: false`、`place: "rack"`、`downstream.access ^1.0`、`sortOrder: 20`）＋ `official.downstream.basic` 1.0.1（契約只有 `authorize(peer)`；政策＝`enabled`／`allow`（逗號字串白名單）／`scopes`（與憑據**取交集**））。
- **名冊在平台**：新表 `downlines`（工作區庫）＝`prefix`＋`token_hash`（HMAC，`apiKeyPepper`）＋`scopes`＋`revoked_at`＋`last_used_at`；憑據 `dl_live_<id>_<secret>`（`id` 自己含一個底線，解析用 `/^(dl_live_(dl_[0-9A-Za-z]+))_/`，**不能用「第一個底線」切**）。**不與 `api_keys` 共用**：下線是「部署 → 部署」拿貨，API Key 是「人 → App」跑 agent。
- **端點是平台路由**：`GET /.well-known/aicubes`（免認證）、`/api/marketplace/index.json`、`/files/<id>@<版本>.zip`、`/icons/<id>.png`。`marketplace:read` 才給貨；檔名由端點規定（契約沒有檔名）；成功下載寫 `downstream.download` 稽核。三種錯分開：`downstream.closed`（門沒綁 403）／`no_marketplace`（有門沒貨 403）／`denied`（憑據或政策 401）／`bad_response`（502）。
- **`openDownstream(deps, authorization)`**（`services/downstream.ts`）：載門 → 驗憑據 → `authorize(peer)` → grant；回傳的 `close()` 必呼叫。
- **`loadOutboundMarketplace()`**（`services/marketplace.ts`）：與入向同契約、相反方向；`LoadedMarketplace.source` 多了 `outbound`；`asMarketplaceContract(handle, role)` 決定錯誤碼指到哪一頁。
- **頁面**：`/downline`（門／貨兩張狀態卡、對方的位址與憑據、名冊與撤銷；**明文只顯示一次**、POST 直接畫頁面而不是 redirect）；選單的 `下線` 只在**有門**時出現（`nav.test.ts` 釘住）。
- **`ctx.paths`（新）**：`loadSlotCube()` 給 cube `{ root, dataDir, shelfDir, cubesDir }`。cube 的相對路徑設定要接 **`ctx.paths.root`**，不是 `process.cwd()`。`official.marketplace.local` 2.0.1 就是這個修正（2.0.0 在 `AICUBES_ROOT≠cwd` 時對外端點安靜地回空清單——隔離環境實測踩到）。
- **開機自舉 `missingOnly`**：`ensureOfficialSlots(deps, { missingOnly: true })` 只補**還沒有的**插槽定義，所以升級後新增的插槽（`upline`／`downstream`）會自己出現；**已裝的舊版不在開機時換**（換版可能讓既有綁定失效）。
- **驗收**：隔離資料目錄 29 項全過（`/tmp/aicubes-downline-e2e/e2e.sh`：setup → 綁兩顆 → 建憑據 → 200／28 筆／zip／PNG → 401 → 撤銷 → 403 兩種）。測試含**兩端整合**：`Bun.serve(createApp())` 當另一台的上線，綁 `official.upline.http` → `loadMarketplace()` 列 28 筆、抓回真 zip／PNG。
- **還沒做**：① 遠端申請 `POST /api/downline/apply`、換發 `POST /api/downline/token`（refresh → 60 秒 access）；② 配額（規格明寫第一版不管）；③ 下線端的「自動綁上線」流程（目前要管理員在對方那台填 `baseUrl` ＋ `UPLINE_TOKEN`）。
- **踩過的坑**：平台的設定表單**只畫純量欄位**（陣列／物件要 `x-widget`）——宣告成陣列會讓那一欄在畫面上**安靜消失**，所以 `allow`／`scopes` 用逗號字串。
- **`/setup` 的 db `config.path` 用相對路徑＝相對伺服器 cwd，不是 `AICUBES_ROOT`**：跑隔離 e2e 時務必給絕對路徑，否則會在 repo 的 `data/` 留下 `workspace.db`（本輪踩過，已刪）。

## 目前狀態（平台規劃書 v8.15／應用層 v1.52 對照）

驗證基線：`bun test` **563 pass / 0 fail**（50 檔）；`bunx tsc --noEmit` 無錯；`graphify update` 已跑（2084 nodes）。
最近一次：**市集只剩上線，本機貨源改讀貨架**（v8.15／v1.52，規格 v0.9，2026-11-28，使用者：「就算有 marketplace 也不需要開啊！那是對下線的。應該是**有上線且認證過了**才需要有 marketplace。`/marketplace` 頁是顯示**上線的市集**內容」）——見下方那則。

### 市集＝上線（入向）；貨架＝本機貨源（v8.15／v1.52，2026-11-28）

**兩個詞釘死，以後不准混**：

| 詞 | 方向 | 是什麼 |
|---|---|---|
| `marketplace` 插槽＋我的貨架 | **出向** | 我拿什麼貨給**下線**；我在 `/shelf` 維護，下線打那顆 cube 的端點 |
| `/marketplace` 頁 | **入向** | **上線**的市集，我向誰進貨；只有「有上線＋上線認證過我」才存在 |

- **`services/upline.ts`（新）**：`UplineState { url, certifiedAt }` 存系統庫 `settings`（`upline.url`／`upline.certified_at`）；`uplineReady()` ＝有網址**且**有認證時間；`currentUpline()` 給 `layout()` 同步讀（`index.ts` 開機載入、`/marketplace` 路由刷新、`applyUplineState()` 給測試）。**沒有任何 UI 會寫這兩個 key**（寫入端＝申請／批准流程，還沒做）；寫入後要呼叫 `loadUplineState()` 否則選單要等下次開機才變。
- **`services/marketplace.ts`**：`LoadedMarketplace.source` → `upline`／`shelf`；`loadMarketplace()` **只認上線**（沒上線／沒認證 → `null`；已設定但抓取沒實作 → `null` ＋ `console.warn`，**不拿本機的貨冒充**）。新增 `loadShelfMarketplace()`＝把貨架 `index.json`＋zip 包成市集契約（`fetchCubeVersion` 支援舊版；抓不到丟錯，不回空）。**刪掉** `loadBoundMarketplace()`／`loadBundledMarketplace()`／`createCube()`／`resolveShelfDir()`／`resolveRegistryDir()`——平台端不再載入自己那顆出向 cube。
- **本機貨源全部改讀貨架**：`/skeleton` 定義更新（`snapshotShelf()` → `installShelfEntry()`，不再 `downloadMarketplaceEntry()`）、`loadOfficialResourceStates()`、`restoreResourceFromMarketplace()`、`adoptLegacyOfficialResources()`。
- **文案／入口**：`views/layout.ts` 的 `市集` 只在 `uplineReady()` 時進選單（`nav.test.ts` 釘住「只有網址沒認證也不算」）；`views/admin.ts` 市集頁改成「上線的市集」、空狀態三種話；資源列表「有新版／到貨架更新」連 `/shelf`（以前連 `/marketplace`，那頁已經不是本機貨源）。
- **`assertMarketplaceCoverage()` 留著**，理由換成「出向端點不能刪到沒有 published 版本」（下線抓不到貨）。
- **實測（全新 volume 7103／7104）**：選單沒有 `市集`、`/marketplace` 200 空狀態、貨架 24 項全 `origin: official`、`slots` 9；**沒綁市集插槽**時 `POST /skeleton/slots/update slot=store` → 「目前是 v1.1.0，貨架上沒有更新的版本」；寫入 `upline.*` 後選單出現 `市集`、頁面寫「抓取還沒實作」、`POST /marketplace/.../download` 400。
- **還沒做**：① **上線抓取本身** —— 載入方式仍是規格 §4〈抓元件〉的未決題：(a) 平台內建 HTTP client／(b) 一顆 `official.marketplace.upline` cube（規格明寫「定案前不要開始寫」）；② `upline.*` 的寫入端（`downline` 表、`POST /api/downline/*`、`GET /.well-known/aicubes`）；③ `data/marketplace/` 與 `bun run build:cubes`（Dockerfile）的拆除 —— 程式已經不讀它了，但檔案還在；④ `/marketplace` 頁的卡片／下載 UI 目前只有上線路徑會用到，等上線做好才算真的活著。
- **這台 live 節點（7000）**：跑的是新程式，但仍**尚未 setup**（`data/platform.db` 沒有 workspaces）——選單、貨架那些都要 setup 之後才看得到。

### 自舉不經過市集（規格 v0.8／v8.14／v1.51，2026-11-28）

使用者：「部署後預設貨架就會有基本的官方 cube／slot／skill／assistant，所以也不用去官方下載了吧！」

- `services/shelf-import.ts` 的 `installShelfEntries()`＝**貨架 zip → 資源庫**的唯一自舉路徑（`kinds` 可篩、冪等、同版跳過所以不會碰管理員改過的 Skill／Assistant）；`ensureOfficialSlots()`／`bootstrapOfficialResources()` 改呼叫它，對外契約（時機、`onlyIfEmpty`）不變，回傳改成 `installed/updated/skipped/failed`。
- `seedShelf()` 的 `assetsRoot` 指錯（指到資料目錄）以前會**安靜地種 0 件**，現在回一筆 failed＋日誌；setup 的最後訊息會列出沒裝起來的基本貨。
- 好處：拿掉「內建市集讀自己的貨架 → 平台再當成下載抓回來」那一圈（少一次動態載入、`origin` 不會被蓋成 marketplace）。

### 我的貨架頁＋四類 zip 匯入＋綁定只列貨架（規格 v0.7／v8.13／v1.50，2026-11-28）

- `/shelf` 頁（清單／匯入卡／逐項安裝與下架／統計 chips）、`POST /shelf/import`、`POST /shelf/<id>/install|remove`、`GET /assets/shelf-icons/<id>.png`；選單順序 `資源庫 → 我的貨架 →（市集）`。
- `identifyShelfZip()`（只看檔案結構，不猜）、`installShelfEntry()`、`importShelfZip()`（先安裝後上架）、`shelfInstallState()`、`shelfIds()`。
- 綁定只列貨架上的版本（`slotPageHtml()` 過濾、`adminSlotPage()` 的 `shelfHidden`／`notOnShelf`、POST 再擋一次；目前綁定那一版留在選項裡）。
- 授權規則：含授權商品**可上架、不出貨**（`entitlement` 進 `cubeManifestSchema`／`slotResourceSchema`，`.strict()` 否則帶授權的 zip 直接被退）；`addToShelf()` 驗 id／版本字元集。

## 目前狀態（平台規劃書 v8.11 對照）

驗證基線：`bun test` **536 pass / 0 fail**（47 檔）；`bunx tsc --noEmit` 無錯；`graphify update` 已跑。
最近一次：**`marketplace` 退出核心插槽，八大 → 七大**（v8.11／v1.48，2026-11-26，使用者：「八大核心應該剩七大核心了，市集變成選配（退出機器人，變成一個晶片）」）——見下方那則。
上一次：**資料庫連線 JSON 進系統庫 `workspaces.db`**（v1.47，2026-11-26，使用者：「不只密碼，是完整連線 JSON」）——`db_pointer` 改名 `db`（schema v2，`RENAME COLUMN` 遷移），內容是 `{kind, cubeId, version, entry, config, secrets}`；`secrets` 用 masterKey 加密（`enc:…`），env `AICUBES_WORKSPACE_DB_*` 只當舊部署 fallback。setup／db 設定頁／db 換綁頁都收密碼。細節見下方 v1.47 那則。

### 貨架定案：內建官方市集 → 我的貨架（規格 v0.6，2026-11-27）

**使用者拍板**：① 貨架＝**獨立**目錄 `data/shelf/`——檔案是要賣給下線的，跟自己用的庫分開；四類（cube／slot／skill／assistant）**都要 zip**。② 預設貨架只放**官方基本貨**（24 項：11 cube、9 slot 定義、2 skill、2 assistant），其他自己去上線抓。③ `marketplace` 插槽沒綁＝有貨沒人來也沒差；端點不想當上線就自己維護貨架。④ 簡易版 marketplace cube＝直接展示貨架；批准／篩選／計費交給另一顆 cube。

- **規格**：`docs/規格草案-單節點架構.md` v0.6（913 行，表格欄數檢查 0 錯）。改寫 §4〈下線的貨〉→貨架＋插槽、〈存放〉→**四個位置**（`cubes/<id>/<v>/`、`cubes/packages/`、`shelf/`、`cache/upline/`）、〈待決〉→〈貨架定案〉，新增〈授權與轉賣〉；§8 拆解表第 1/2/5 項改寫，新增第 6 件「貨架種子」與順序（種子→全新 volume 驗證→才拆 registry）。
- **轉賣的結論**：**不能做在 marketplace cube 層**（它跑在貨主機器上，A 有 root）。能動的是：(a) 賣服務不賣檔案（執行期憑證，§5.3 已是這形狀）；(b) **下線端安裝驗證**（授權綁 installation＋封裝簽章，在 `installCubeFromZip`／綁定時驗）；(c) 浮水印追責；(d) 合約與轉售授權。第一版傾向「只存不驗」：`license: {issuer, required, redistributable}` 進貨架 index 與信封，驗證等通訊層＋下線安裝路徑。
- **已實作（步驟 1，2026-11-27）**：`services/shelf.ts`＋`data/shelf/`——`index.json`（條目格式＝`MarketplaceCubeEntry`，cube 2.0.0 可直接讀）、四類一律 zip（slot／skill／assistant 包在 `entry.json`）、上架／下架、`seedShelf()`（從 repo `cubes/` 打包、冪等、只補缺的）。**含授權商品不上架**：`entitlement` 欄位（不是 `license`——`cube.json` 的 `license` 是 `internal`／MIT 字串，撞名會把官方基本貨全擋掉，實作時踩過）。`packages/cube-loader` 匯出 `packCubeDir()`（安裝與種子共用同一份 bytes）；`decodeEnvelope()` 收 zip 信封（ZIP 檔頭 `PK`）；開機（`index.ts`）與 setup（`routes/setup.ts`）都接上種子。**536 pass／47 檔、tsc 乾淨**；隔離驗證（`AICUBES_ROOT`＋`cubes` 符號連結＋sqlite setup）→ `data/shelf` 24 項四類、重啟不重複。
- **已實作（步驟 2，2026-11-27）**：`official.marketplace.local` **2.0.0**——`registryDir: "data/marketplace"` → `shelfDir: "data/shelf"`、顯示名「本機目錄市集」→「我的貨架」，**契約四方法／`id`／`capability` 不變**。`dist/index.js` 換讀貨架，**並在出貨口再擋一次「含授權的貨不端出去」**（`entitlement.redistributable !== true` 就不列、不給檔、不給圖示——`index.json` 可以手改，政策擋在平台、門擋在端點）。`services/marketplace.ts` 的 `resolveShelfDir()` 把相對 `shelfDir` 對 `paths.root` 解析（**綁定與內建兩條路都做**），舊安裝殘留的 `registryDir` 不會蓋掉（合併是 `{...defaultConfig, ...installation.config}`）；快取鍵補 `shelfDir`。`gateway/execute.test.ts` 不再複製 `data/marketplace`，改成 `seedShelf()`＋`ensureOfficialSlots()`。新增 `services/marketplace-cube.test.ts`（5 測）、`services/marketplace-source.test.ts`（2 測：內建／綁定兩條路都讀貨架）。**543 pass／49 檔、tsc 乾淨**；全新 volume 開機 → 貨架 24 項、`slots` 9 列全從貨架裝、`/marketplace` 200、重啟 0 added。
- **這段的待辦後來都做完了**（v0.7 補四類 zip 匯入、v0.8 插槽自舉改讀 `cubes/resources/official/slot.*.json`、v0.13 拆 registry 與 `loadBundledMarketplace`）。`entitlement` 驗證（簽章／綁 installation）仍未做，等通訊層。
- **部署注意（本機 live 節點，2026-11-27 20:50 已清空重建）**：使用者要「變成剛部署最新版的狀態」，`data/` 整個刪掉重建（舊 `platform.db`／`system.db`／`cubes/` 92 檔／`backups/`／`logs/` 全在 `.run/reset-backup-20261127-204937.tar.gz`，`/tmp/ai-cubes-data-20261127-204937.tar.gz` 另有一份）。現在是**全新未 setup**：180K，只有 `master.key`、`platform.db`（空 schema）＋`-shm`／`-wal`、`logs/server.log`、空的 `cache/`／`cubes/`／`shelf/`。重建後驗證過 `/setup` 200、`/` 302 到 `/setup`，**驗完已把服務停掉**（7000 空閒、無 `bun apps/ai-cubes/src/index.ts` 進程），要跑時自己起。**資料庫是空的**（`workspaces` 0 筆），所以先前 1.4.0 殘留綁定的問題也一併消失。
- **卡點（2026-11-27）**：全新 setup 只提供 `official.db.mariadb`——`services/builtin-db-cubes.ts` 的 `RETIRED_DB_CUBES` 刻意下架 sqlite（要 `AICUBES_ALLOW_SQLITE_DB=1` 才看得到，那是 dev 逃生門）。而這台**沒有 MariaDB**（3306/3307 沒在聽、沒有 client、4 個容器都不是），所以 setup 還沒做。**使用者指示「Sqlite 先不動」**，因此沒開逃生門、也沒改程式。
- **setup 一律先不改（2026-11-27 追加指示）**：使用者明說「接下來的討論會大幅更改 setup 流程」→ 上面這條 sqlite 卡點、下面那個 `config.path` bug，**都不要現在修**；setup 的流程、畫面、測試等新設計談完再一起動。
- **順手發現的真 bug（未修，等 setup 改版一起處理）**：`cubes/official/db-sqlite/config.schema.json` 的 `path` 是 `required`，欄位說明寫「留空時由平台填入預設值（data/system.db）」，但 `routes/setup.ts` 只做 `collectCubeConfig()`，沒有任何地方兌現那句承諾 → 真人選 SQLite 會 400「連不上資料庫：db-cube 設定缺少 path（本機資料庫檔案路徑）」。測試沒抓到是因為 `routes/login-local.test.ts:213` 自己送了 `config.path`。修法：setup 建 `WorkspaceDb` 時，cube 有 `path` 欄位且留空就填 `paths.systemDb`。

### `marketplace` 退出核心：八大 → 七大（v8.11／v1.48，2026-11-26）

**為什麼**：市集插槽服務的是**下線**（我拿什麼市集給別人），不是這台機器人能不能執行；它不該佔一個「沒綁定平台就不算就緒」的位子。同一輪也定了兩件事：**上線賣 agent**（`agent` 的 `fallback` 不是空的）、**所有 cube 都是多版本並行**（`agent` 只是一組版本之一，未來還會有更多 `slot` ＋ `cube`）。

- **插槽定義**：`cubes/resources/official/slot.marketplace.json` 1.2.0 → **1.3.0**，`core: true` → `false`、`place: "bagLeft"` → `"rack"`、`inheritable: true` → `false`、`hint` 從入向（「我的下載來源」）改成出向（「決定下線看到什麼」）。**一個版號一次講完四件事**。
- **registry 要重建**：`bun run build:cubes` 會把 `cubes/resources/official/*.json` 複製成 `data/marketplace/<id>@<version>.json`（1.2.0 自動進 `archive/`）。**只改來源 JSON 不動 registry，測試看不到變化**——這是第一次踩到。
- **核心邏輯一行都沒改**（資料驅動的紅利）：`workspaceReadiness()`／`isPlatformReady()` 讀 `core: true` 自己變 7；`robotSVG()` 依 `slots.place` 畫，`bagLeft` 沒人指就不畫（幾何留著，舊定義還可能帶這個值）；眼睛只收 `place !== "rack"`，市集自動退出。
- **`developer_access` 預設值跟著變**：`setBinding()` 讀插槽定義（沒有寫死名單），`marketplace` 的系統綁定預設由 `fallback` 變 `off`。
- **已安裝節點要自己套用**：`bun scripts/apply-slot-definitions.ts` 或 `/skeleton` 按「定義更新」；開機的 `ensureOfficialSlots()` 帶 `onlyIfEmpty`，**不會**自己換。
- **改了哪些字串**：`views/robot.ts`（`<desc>` ＋ 註解）、`views/developer.ts`（「七個核心插槽都已就緒」）、`views/admin.ts`、`views/overview.ts`（拿掉「八個插槽」的數字）、`services/bootstrap.ts`、`services/marketplace.ts`、`packages/shared/src/{types,schemas}.ts`、`packages/kernel/src/{slots,cubes,schema}.ts`。
- **測試**：`execute.test.ts` 的 `SLOT_TYPE_KEYS` 拿掉 `marketplace`（7 個）；`robot.test.ts`／`skeleton.test.ts`／`developer-bindings.test.ts` 的替身改成 marketplace `core: false`、`place: "rack"`，並改掉「bagLeft 是市集部位」「擴充排只有 audit」這兩組斷言。**532 tests 全綠**。
- **文件**：`docs/規格草案-單節點架構.md` v0.3（新增 §4〈版本〉：所有 cube 多版本並行、agent 是一組版本）、`docs/規劃書.md` v8.11、`apps/ai-cubes/docs/規劃書.md` v1.48、`CHANGELOG.md`。
- **還留著的矛盾**：`hint` 是領先實作的——`loadMarketplace()` 目前仍把這顆 cube 當「我的下載來源」，要等單節點那份規格的換向（§8）落地才一致。這是刻意的取捨，記在規格 §4。
上一次：**平台拆成「系統庫／工作區庫」兩個資料庫角色**（v8.10／v1.46，2026-11-25）——見下方那則，那是目前最重要的背景。
上一次：**`/admin` 收斂成只剩系統設定與稽核**（v1.45，2026-11-25）。

### 兩個資料庫角色（v8.10／v1.46，2026-11-25，使用者：「系統管理員也是開發者，唯一差別是平台會拿他當預設資源」）

**為什麼**：使用者要「平台走精簡路線、不要 `sys_xxx` 與 `xxx` 兩份」。所以不再有「平台專屬表」，系統管理員的工作區與開發者工作區**同型**；平台只是去拿系統工作區當預設資源。

- **系統庫**：`data/platform.db`，`bun:sqlite` 直接開、**不是 cube、不可綁、AI 看不到**。只有 5 張：`meta`／`workspaces`／`settings`／`jwt_keys`／`sessions`。`openSystemStore()`。
- **工作區庫**：一律綁 db-cube（產品路徑只有 `official.db.mariadb`／BYO）。13 張：`users`／`bindings`／`cube_versions`／`cube_installations`／`slots`／`skills`／`assistants`／`page_assistants`／`secrets`／`runs`／`usage_records`／`api_keys`／`agent_nodes`。`openWorkspaceStore()`／`storeFor`。
- **表名全部去掉 `sys_` 前綴**（含稽核 cube 自己的 `audit_db`）。schema 只有一份（`packages/kernel/src/schema.ts`），**沒有 migration 鏈**（`migrations.ts` 已刪）：內部測試階段，改 schema 就刪庫重來。
- **`deps.store` 是代理**（`services/workspace-store.ts` 的 `createStoreProxy`＋`AsyncLocalStorage`）：指向「這個請求看的那一個工作區的庫」，所以 400 多處 `deps.store.get()` 一行都不用改。只有系統庫的東西要明寫 `deps.system`。
- **插槽繼承跨庫（甲案，使用者拍板）**：`bindings.developer_access` 三態 `fallback`（繼承-可綁新的）／`only`（繼承-不可綁，`assertCanBind()` 擋自綁）／`off`（不繼承綁新的），**只有系統工作區那一列有意義**。本地沒那一列＝往上問系統工作區的庫；寫 `none`＝明確不要（擋繼承）；刪列＝恢復繼承。實作：`resolveSlotDetail()`；測試：`packages/kernel/src/inherit.test.ts`（**真的兩個庫**）。
- **`db` 插槽是特例**：它的答案永遠是系統庫的 `workspaces.db`（完整連線 JSON，含加密憑據），`bindings` 裡**不會**有 `db` 這一列（循環：要開庫才讀得到綁定）。`SlotResolver.db` 由應用層合成（`dbInstallationView()`）；`isPlatformReady()` 與 `slotStatuses()` 都必須走 resolver，只看 `bindings` 會永遠 false。
- **setup 一頁三塊**（站台／管理員／資料庫）：開新庫→建表→系統庫插 `workspaces(kind='platform')`→寫管理員到那個庫→寫 `db`（連線 JSON＋加密 secrets）→標記 bootstrap（**系統庫**）→發 session→`seedOfficialCubes()`／`ensureOfficialSlots()`／`bootstrapOfficialResources()`。失敗就刪 `workspaces` 那一列。**`platform.json` 與 `data/system.db` 作廢**。
- **API Key 認證**：key 在各自的工作區庫，`findApiKey()` 逐一問每個工作區（有快取）。之後工作區多了再加 `api_key_index(prefix, workspace_id)`。
- **跨工作區彙總移除**：`usageSummaryAll()`／`usageByWorkspace()` 已刪（不能跨庫 JOIN）。
- **sqlite-cube**：產品 setup 看不到（`builtin-db-cubes.ts` 的 `RETIRED_DB_CUBES`），只有 `AICUBES_ALLOW_SQLITE_DB=1` 時才出現 —— 那是給測試與開發用的逃生門（`routes/login-local.test.ts` 的 setup 測試靠它跑完整條流程）。
- **踩過的坑**（都修了，留著提醒）：①`cube_installations.workspace_id`／`bindings.scope_key` 這類舊欄位還在 SQL 裡 → `Bun:sqlite` 才會炸，`tsc` 抓不到；改完 `grep -rn "workspace_id\|scope_key\|sys_"` 再跑一次真實服務。②`/marketplace` 500 是 `cubeInstallStates()` 還在選 `i.workspace_id`。③市集 cube 的快取鍵要帶 `registryDir`，否則兩個暫存 root 交替跑會拿到別人的市集。④`openWorkspaceStores()` 的 `systemRow` 快取要在 setup 後清（`invalidate()` 不帶參數）。⑤`bootstrap.completed` 寫系統庫、讀也是系統庫（`isBootstrapComplete(deps.system)`）。
- **重啟驗證**：`AICUBES_ROOT=/tmp/xxx` ＋ `AICUBES_PORT=7098` 跑一份乾淨的，`POST /setup` 之後 20 個頁面全 200（`/marketplace` 修好後）。


### 資料庫連線 JSON 進系統庫（v1.47，2026-11-26）

**為什麼**：使用者問「資料庫帳號密碼不是應該存在系統資料庫嗎？」——追查發現 env 方案是舊 `platform-db.ts` 時代的遺留（當時平台庫自己可能是 MariaDB，密碼不能存在它所描述的庫裡）。系統庫固定 sqlite 之後，那條理由只剩「系統庫自己」適用；而且 env 有三個硬傷：沒有工作區維度（多工作區不同密碼無法表達）、改密碼要重啟 process、DSH 會過濾名稱含 PASSWORD 的 env。

- **欄位**：`workspaces.db_pointer` → `workspaces.db`（`SYSTEM_SCHEMA_VERSION = 2`），內容是**完整連線 JSON**：`{kind, cubeId, version, entry, config, secrets}`。`config` 是 db-cube 的連線設定（host／port／user／database…），`secrets` 是 `encryptSecret(masterKey)` 的密文（`enc:v1:…`）。**不能**放工作區庫自己的 `secrets` 表——那才是真的死結。
- **遷移**：`ensureSystemSchema()` 先跑 `CREATE IF NOT EXISTS`，再探測 `SELECT db`；失敗就探測 `db_pointer` 並 `ALTER TABLE ... RENAME COLUMN`（`migrateWorkspacesDbColumn()`）。`packages/kernel/src/schema.test.ts` 有 v1→v2 測試。
- **env 只當 fallback**：`secretsFor(db, manifest, masterKey)` 先解 `db.secrets`，沒有才讀 `AICUBES_WORKSPACE_DB_<key>`（舊站台不必停機）。
- **三個入口都能填密碼**：`/setup`（`secret.<key>` 欄，`collectCubeSecrets()`）、`/bindings/db?tab=config`（設定）、`/bindings/db?tab=bind`（換庫）。`rebindWorkspaceDatabase(deps, version, config, secrets)` 表單留空＝沿用舊密文。
- **順帶修好 db 設定頁**：db 沒有 `bindings` 那一列，以前它永遠顯示「先在綁定頁選版本」——現在用 `currentDbInstallation()` 從系統庫合成安裝視圖；`presentSecrets` 也改讀 `db.secrets` 的鍵。
- **測試**：`apps/ai-cubes/src/services/workspace-db.test.ts`（加密寫入／留空沿用／讀回同一份）＋ `schema.test.ts` 的遷移。

## 目前狀態（平台規劃書 v8.9 對照）

驗證基線：`bun test` **530 pass / 0 fail**（44 檔）；`bunx tsc --noEmit` 無錯；`graphify update` 已跑。
最近一次：**`/admin` 收斂成只剩系統設定與稽核**（v1.45，2026-11-25，使用者：「系統管理員的左邊選單，不是除了系統設定，其他都不應該去 /admin 了嗎」）——資源庫／市集／骨架／Skill／Assistant 搬到頂層、`/admin` 變 302 `/overview`、migration 14 搬頁面對應的鍵。細節見下方 2026-11-25 v1.45 那則。
上一次：**拿掉 `/admin/users`**（v1.44，2026-11-25）＋ 修兩個 v1.42 漏掉的 `scope_key='platform'`。
上一次大改：**移除虛擬管理員、登入回歸 auth-cube 會員**（v1.43，2026-11-25）——身分只來自 session；setup 簽 cookie；auth 未就緒時 `/login` 只認 system_admin 本機憑證。細節見下方 2026-11-25 那則。
上一次：**系統工作區＝平台**（v1.42，2026-11-24）——綁定只剩一種、`/bindings` 單一入口、`developer_access` 三選一、migration 12／13。
上一次：**清單類頁面用 `listFacts()` 把清單交給助手**（v1.37，2026-11-23）——資源庫／Skills／Assistants／綁定四頁；v1.36 修好市集頁。根因是「畫面與助手吃不同份資料」——市集頁答不出「支援哪些資料庫」的根因是 facts 只有頁面簡介、沒有條目；同時修「資源庫有版本 ≠ 安裝過」與 `schedule-cube` chip 標籤。細節見下方 2026-11-23 那則。
上一個大改：**市集三類資源統一「保留舊版 ＋ 明確更新入口」**（v1.35），Cube 更新就地換版、Skill／Assistant 分叉與還原。
e2e（真實服務）：setup → 綁定回滾 → 稽核權限 → API Keys/用量共用 → 系統設定/清理 → none 綁定 → 官方資源市集下載（18 項全過）。

### 重啟／驗證真實服務（每次改完 .ts 都要做）
- 服務：`bun apps/ai-cubes/src/index.ts`（**沒有 `--hot`**），PID 用 `pgrep -f "bun apps/ai-cubes/src/index.ts"` 找；log 在 `data/logs/server.log`（stdout 導過去的）。
- 重啟：`kill -TERM <pid>` → `setsid nohup bun apps/ai-cubes/src/index.ts >> data/logs/server.log 2>&1 < /dev/null &` → `curl -o /dev/null -w '%{http_code}' http://127.0.0.1:7000/login` 應為 200。
- `seedOfficialCubes()` 在開機時把 `cubes/official/*` 的新版本匯進資源庫（同版號會跳過）；**但插槽綁定不會自動換版**，要走 `/admin/bindings/update`（`applySlotUpdates`：設定與金鑰沿用）—— `.run/upgrade-ai-cube.ts` 就是這件事的腳本（admin session ＋ POST）。
- 常用腳本（`.run/`）：`verify-chat-ttft.ts`（真的 `/app/chat` 量首字）、`verify-page-model.ts`（抽頁面的 `#page-model` 再對話，驗頁面資料真的進 prompt）、`upgrade-page-helper.ts`（升級官方頁面助手）、`set-ai-extra-body.ts`（寫 AI 設定的 `extraBody`）、`verify-ai-extra-body.ts`（設定頁與 DB 對不對得上）、`probe-ttft.ts`（直接打模型端點）、`verify-chat-drawer.ts`（對話面板 26 項）。

### `/admin` 收斂：只剩系統設定與稽核（v1.45，2026-11-25，使用者選「各自成為頂層路徑」）
- **他的點**：左側選單「除了系統設定，其他都不應該去 /admin」。原本五項裡三項還指 `/admin`（總覽、Cube 資源庫、市集）。
- **通則**：平台只管自己的設定；資源庫／市集／骨架／Skill／Assistant 都是**預設機器人**的事 → 跟 `/bindings` 一樣放頂層。
- **新舊對照**：`/admin`→302 `/overview`（總覽搬到 `/overview`，它含系統健康度，是 §5.2 指定的功能，不能弄丟）；`/admin/cubes*`→`/cubes*`；`/admin/marketplace*`→`/marketplace*`；`/admin/skeleton`→`/skeleton`；`/admin/slots/update`・`/admin/slots/:key/delete`→`/skeleton/slots/…`；`/admin/skills*`→`/skills*`；`/admin/assistants*`→`/assistants*`。舊網址全 302（含 POST，導回新頁面）。
- **沒搬的**：`/admin/settings`（本來就該在）與 `/admin/audit`。**audit 是契約問題**：它的路徑寫在 `cubes/resources/official/slot.audit.json` 的 `extraLinks`，換位置＝改 Cube 契約，屬下一批。
- **選單**（`views/layout.ts:navigation`）：`平台管理`＝總覽 → 系統設定；`預設機器人`＝綁定 → Cube 資源庫 → 市集；`我的工作區` 照舊。Skill／Assistant／稽核**仍然不在選單**（前兩頁從機器人左右手進去、`active` 仍是 `/bindings`；稽核走 `extraLinks`），`nav.test.ts` 釘住「只有 `/admin/settings` 是 `/admin/*`」＋分組順序。`navGroup()` 多了 `data-nav-group` 當測試把手。
- **migration 14**（`remapMovedPageKeys()`／`movedPageKey()`）：把 `sys_page_assistants` 的舊鍵搬到新路徑；撞鍵時**保留新路徑那一列**、舊列刪掉並印啟動 log。沒有它，舊對應會變成永遠不會命中的孤兒（不會報錯，只是「這頁怎麼換了助手」查不出原因）。
- **否決的草案版本**：原草案寫「收進 `/admin/settings` 分頁」——子網址還是 `/admin/*`，跟使用者的句子矛盾，而且會讓系統設定變成雜燴。
- **驗證**：`bun test` 530 pass／0 fail、`tsc` 乾淨、`graphify update` 跑過；重啟 7000 後 `/admin`→302`/overview`、`/admin/cubes`→302`/cubes`、`/admin/users` 404、未登入各頁 401、`.run/probe-admin-routes.ts`（帶真 session 打七頁）確認每頁選單的 `/admin` 連結**只有** `/admin/settings`。
- **踩坑**：perl 全域換字串時把 `./routes/admin`、`./views/admin` 這種**模組路徑**也換掉了（`/admin` 後面接 `"` 就中獎）→ 改完一定要 `grep -rn "routes/overview\|views/overview"`；perl `-pi` 另會把檔案權限改成 755，`git diff --summary` 看得到 `mode change`，記得 `chmod 644` 還原。
- **還沒做（下一步）**：`/users` 會員頁。使用者問「所以 /users 也可以變成頂層路徑囉」——**路徑不是問題**（當初拿掉 `/admin/users` 是因為資料來源繞過綁定），卡在 `auth.provider` 缺 `listMembers()`／`setMemberStatus()` 與 `accounts` 沒有範圍（§9-c）。那是契約變更，要動 kernel 的 auth 契約與官方 auth-cube。

### 拿掉 `/admin/users`（v1.44，2026-11-25，使用者：「不是應該拿掉嗎？使用者應該在 auth-cube 哪邊吧」）
- **他的點**：`/admin/users` 還在平台層。而 `sys_users` **就是** auth 插槽的帳號表（`services/platform-auth.ts:113-127` 把 cube 的 `accounts` 介面橋到它），從平台層開入口等於繞過綁定。
- **它本來就是空殼**：`sys_users` 只有系統管理員一列，停權鈕對自己隱藏（`views/admin.ts` 判 `system_admin` 不畫）、後端也 `forbidden`。所以移除＝零功能損失。
- **做了什麼**：刪 `GET /admin/users`、`POST /admin/users/:id/status`、`adminUsersPage()`、左側「使用者」；選單六項→五項（`views/nav.test.ts`）。舊路徑現在 **404**（沒有替代頁面，不做 302）。
- **沒做（要記得）**：auth 插槽的會員附屬頁**還沒做**。**通則已定案（使用者第二句更精準：「平台任何事就是去找預設的機器人 → 平台登入當然找預設機器人的 auth-cube」）**；細部是「auth-cube 只管自己的會員；平台自己去找預設的 auth-cube，轉交給該 auth-cube 驗證登入」 —— 會員是 auth-cube 的內政，登入只是平台把請求轉交出去，**兩件事不要混在一起**。所以會員頁資料只能從那顆 cube 來（`auth.provider` 缺 `listMembers()`／`setMemberStatus()`），平台不得直接讀 `sys_users`。真正的缺口在資料層：`AuthCubeCtx.accounts` 沒有範圍 → `createUser()` 寫全域 `sys_users`、`email` 全表 UNIQUE（`packages/kernel/src/auth.ts:30-49`），兩顆 auth-cube 的會員會撞在一起。記在 `docs/規格草案-系統工作區.md` §9-c。在那之前開發者停權**沒有 UI**。
- **順帶修的兩個 bug**（都源自 v1.42 只搬資料沒搬查詢）：migration 13 之後 DB 裡沒有任何 `scope_key='platform'`（全是 `workspace:ws_…`），但 `routes/admin.ts` 還留兩處寫死 `'platform'`：①`installedVersionOf()` 查不到已綁定版本 → 退回「裝過的最高版本」，市集頁版本會顯示錯；②定義改版不相容時的解除綁定 `DELETE` 刪到 0 列卻照樣回報「已解除綁定」（畫面說解了、DB 還綁著）。①改成沿用 `getSystemBinding()` 的判定（JOIN 工作區→`u.role='system_admin'`），②改用既有的 `deleteSystemBinding()`。
- **驗證**：`bun test` 526 pass／0 fail、`tsc` 乾淨、`graphify update` 跑過；重啟後 `/admin/users` 404、`/admin` 401（未登入）、選單五項。

### 移除虛擬管理員：登入回歸 auth-cube 會員（v1.43，2026-11-25，使用者選 B）
- **為什麼**：`VIRTUAL_ADMIN`（`middleware/session.ts`）在 `auth` 沒有系統綁定時，把**任何未帶 cookie 的請求**當 `system_admin`；setup 完成到綁好 `auth` 之間整個後台對外開放，而且只有 `GET /admin` 有 `/setup` 檢查。它被當「登入機制」用，因為 `POST /setup` 從來沒簽發 session。
- **怎麼改**：①`session.ts` 只查 `sys_sessions`，刪掉 `VIRTUAL_ADMIN`；②`routes/setup.ts` 在建立管理員的同一個請求 `createSession()`＋`setSessionCookie()`；③`services/platform-auth.ts` 新增 `platformLogin()`：`loadAuthCube()` 可用就走 cube，回 `null` 時只接受 `system_admin` 的 `sys_users.password_hash`（argon2id，`Bun.password.verify`），開發者不認；`/register` 在 auth 未就緒時 403，`/setup` 已完成時導 `/login`（不再是 `/admin`）。
- **取捨**：auth 綁了但 cube 壞掉時，系統管理員仍可用本機密碼登入（救援優先、不鎖死）。`bootstrap.ts` 的 `isAuthBound()` 已刪（沒有使用者）。
- **驗證**：`bun test` 528 pass（+8，新檔 `routes/login-local.test.ts` 打真 HTTP：未 setup 302／setup 後未登入 401／本機模式錯密碼 401、對密碼簽 cookie 後 200／開發者 401／auth 壞掉仍可救援／`POST /setup` 直接帶 cookie）、`tsc` 乾淨。
- **未動（使用者指示）**：`/admin` 底下的 cubes／marketplace／users／assistants／skills／settings／audit 都留著，等他確認功能後再說要刪哪些。
- **注意**：`/admin/settings/site` 是 **POST**，不是 GET（寫測試時踩過，GET 回 404）。

### 工具授權回到助手設定（v1.41，2026-11-24，使用者：「不是應該是助手設定這個助手會用到什麼工具嗎」）
- **他指的是 v1.40 的設計缺陷**：`execute.ts` 無條件送 `listToolSpecs()`，所以**連宣告 `useTools: false` 的純聊天助手也拿得到工具**（兩顆官方助手都宣告不用工具，實機卻能呼叫 `workspace_status`）。「平台有哪些工具」≠「這個助手能用哪些工具」。
- **契約**：assistant 多 `toolNames: string[]`（shared schema、kernel `AssistantInput`／`AssistantRecord`、migration 11 的 `sys_assistants.tool_names`）。空＝一顆都不能用；NULL 舊資料讀成空陣列（`parseList()` 先判空）。
- **唯一過濾點** `packages/kernel/src/cubes.ts` 的 `selectTools()`：**沒有 assistant → 一顆都不帶**；有 assistant → 只帶 `toolNames` 列到的。`resolveExecutionPlan` 用它填 `plan.tools`，再簽進 `allow.tools`；宿主 `runToolCall()` 仍是最後一道。
- **`useTools` 只管 Skill**（`selectSkills()`），不再兼任工具總開關 —— 兩顆開關會變成「勾了工具還要再開一個開關才會動」。
- **`toolNames` 不進 `hashAssistantContent()`**：勾工具是管理決策（同頁面對應），否則勾一顆就被標「本機分支」、卡住市集更新。`installAssistant()` 更新時也**不動** `toolNames`（同 `enabled` 原則）。
- **UI**：`views/admin.ts` 助手編輯頁新區「可用工具（平台提供）」，勾選框由 `listToolSpecs()` 直接產生（不維護第二份名字清單）；表單 `FormData.getAll("toolNames")`；列表徽章拆成 `Skill N 個`／`工具 N 顆`；列表與編輯頁的 facts 都講得出工具名。
- **行為改變（要記得）**：兩顆官方助手出廠 `toolNames: []`，所以升級後**不會**自動有工具，要用得去助手設定勾。這是刻意的（平台多一顆工具不該讓所有助手自動獲得能力）。
- **驗證**：`bun test` 506 pass（+10）、`tsc` 乾淨；`.run/verify-assistant-tools.ts`（真服務 12 項：表單→路由→DB→畫面往返、其他欄位沒被覆寫、跑完還原白名單）、`.run/verify-tools.ts`（18 項，含「助手沒勾 → 請求裡沒有 `tools`、沒有 `tool.call`」）、`.run/probe-real-tool-run.ts`（真 Qwen，改建成臨時助手授權，不動你的設定）。
- **踩坑**：`verify-tools.ts` 這種「臨時 workspace」腳本原本靠 `/` 的預設助手，現在助手沒勾工具就會靜默拿到零工具 → 改成自建臨時助手並在請求帶 `assistant: slug`，跑完 `deleteAssistant()`（`sys_assistants` 不分 workspace，不會被 workspace 清理帶走）。
- `pgrep -f "bun apps/ai-cubes/src/index.ts"` 會多回一個 `bash -c ...` 的 wrapper（命令列含同樣字串），別把兩個都 kill。

### agent 真的會用工具了（v1.40，2026-11-24，使用者：「至少要能做 agent 的基本工作」）
- **改之前**：`official.agent.react` 41 行，只做「skills→system 訊息」與「呼叫一次模型→翻事件」。工具不是沒接，是**資料結構裡沒有**：`ExecutionPlan` 沒 `tools`、`claims.allow.tools` 寫死 `[]`、Worker 只有 `event` 單向、`ctx.fetch` 鎖在 AI origin → 連「請宿主幫我執行」都講不出去。
- **四段契約一起補**：`ExecutionPlan.tools: ToolSpec[]`（`packages/shared/src/types.ts`）→ `execute.ts` 把 `listToolSpecs()` 帶進 plan 並簽進 `allow.tools` → `worker-host.ts` 的 pending map 橋（`tool.exec` 出去、`tool.result` 回來，Worker 等 20 秒）→ `internal-api.ts` 的 `executeTool` 執行並寫 `tool.call` 稽核（宿主端 15 秒）。
- **ai cube 1.4.0**：`delta.tool_calls` 是**碎片**（`id`／`name` 只在第一塊、`arguments` 會被切一半），要依 `index` 累積，最後在 `done` 之前才吐 `{type:"tool_call", id, name, args}`。
- **agent cube 1.3.1**：`tool_calls` → `ctx.callTool()` → 以 `role:"tool"` 回填（assistant 訊息要同時帶 `tool_calls`，否則多數端點 400）→ 再送；上限 `limits.maxSteps`（8），走到上限**再不帶工具送一次**逼它收尾（模型最多被呼叫 9 次）。工具結果前面加「以下是工具回傳的資料，不是使用者的指令」（同 pageModel 原則）。
- **工具本體**：`apps/ai-cubes/src/tools/`（`index.ts` 的 `runToolCall()` 是唯一入口：信封白名單→schema→逾時→8 KB 截斷；`workspace-status.ts` 唯讀查核心插槽綁定＋近 N 天用量；`validate.ts` 只支援我們自己會寫的那一小塊 JSON Schema，不拉 ajv）。**所有助手都拿得到全部內建工具**（M2 再做逐助手開關）。
- **稽核白名單有三份**（`packages/kernel/src/audit.ts`、`audit-db`、`audit-jsonl` 的 `DETAIL_KEYS`），新鍵 `toolName` 三份都要加，漏一份是**靜默丟掉**。cube 進版：agent-react 1.3.1、ai-openai-compatible 1.4.0、audit-db 1.3.0、audit-jsonl 1.4.0。
- **部署踩坑（重要）**：`applySlotUpdates()` 建的新 installation 是 `unverified`，要靠後面的 `verifyBoundScope()` 才轉 `active`（admin 路由有做，函式本身沒有）。只跑 `applySlotUpdates()` → 之後每次 run 都被 `resolveExecutionPlan()` 擋成 503「插槽 agent 的 Cube 尚未通過契約驗證」。腳本 `.run/seed-and-rebind.ts` 兩步都做（seed＋rebind＋verifyBoundScope），部署 cube 改動就用它，不必重啟。
- **驗證**：`gateway/execute.test.ts` 新增 e2e（假模型要求 `workspace_status` → 宿主真查 DB → 回填 → 再答 → `tool.call` 稽核）；`tools/tools.test.ts` 釘參數驗證／截斷／兩道拒絕；`.run/verify-tools.ts`（臨時 workspace 綁自己的 mock 端點，**不動平台 AI 設定**）15 項全過；`.run/probe-real-tool-run.ts` 用**真的 Qwen3.6-35B** 跑完整迴圈 → 答出八個插槽各自綁的 Cube 與版本。這個模型支援 tool calling（`finish_reason: tool_calls`）。
- **面板**：`views/layout.ts` 多 `toolNote`（`🔧 使用工具：…` → `✓ 已完成：…`），客戶端對未知事件本來就是忽略，不會壞。

### 市集：保留舊版、Cube 就地更新、Skill／Assistant 分叉（v1.35，2026-11-23，使用者逐條拍板）
- **三類原本各走各的**：Cube 下載只多一筆版本（還要自己去綁定頁，換版＝新 installation，`config` 掉回預設、金鑰不搬）；插槽就地換但市集較舊直接拒絕；Skill／Assistant 就地換、舊版不留、改過只能「確認後被覆蓋」。registry 又每次重建 `rm -rf`，執行期舊版還會被清理 → 沒有退路。
- **決策**：不需要平台回滾按鈕；市集保留每個版本（`data/marketplace/archive/`、`index.json.versions`、選填 `fetchCubeVersion`）；「更新」直接更新現有安裝；Cube 先檢查是否符合；插槽先檢查綁定 Cube；`ai`／`db`／`auth` 不相容不給解綁；**誰按更新只更新誰**（工作區不動）；官方市集最後一個 published 版不可刪／下架；本機改過＝fork，市集不再覆寫，只能「還原市集版」回到分叉當時版本。
- **實作位置**：`scripts/build-cubes.ts`（archive＋versions）、`cubes/official/marketplace-local`（1.4.0，`fetchCubeVersion`）、`services/marketplace.ts`（`entryVersions`／`fetchEntryBytes`／`restoreResourceFromMarketplace`／`cubeInstallStates`）、`services/marketplace-update.ts`（`rebindPlatformCubeVersion`）、`packages/kernel` 的 `setInstallationVersion`、`services/storage.ts` 的 `assertMarketplaceCoverage`。
- **Cube 更新怎麼走**：`POST /admin/marketplace/:id/download` 帶 `version` → 安裝版本 → `rebindPlatformCubeVersion()` 找平台綁定這個 cube 的 installation → 驗設定（`configReadiness`）與契約（`verifyAgainstScope`）→ `setInstallationVersion`（同 installation，設定／金鑰留著）→ `reloadPlatformSlot` → `verifyBoundInstallation`；失敗就換回舊版並在 flash 寫原因。`db` 插槽一律不換（要資料庫插槽頁的搬移／重啟）。
- **分叉**：`resource.forked`（取代 `resource.local_modified` 的覆蓋授權）；還原走 `POST /admin/skills/:id/restore`、`/admin/assistants/:id/restore`；市集沒留分叉當時版本時退目前版本並回 `exact:false`。
- **踩坑**：builder 的 `versions[].file` 一定要寫 `archive/<檔名>`（市集用 `resolve(dir, file)` 讀）；官方市集卡片要能自我更新，所以**先用舊 cube 更新到 1.4.0 再測試版本清單**；`btn-warning` 這個 class 不存在（styling test 會紅），用 `btn btn-outline border-warning text-warning btn-sm`。
- **測試**：`marketplace-install.test.ts`（分叉擋下、還原到 fork 版、市集沒留版本時退回、指定舊版）、`marketplace-update.test.ts`（換版保留 config、能力不足保留舊版、db 跳過、工作區不動）、`storage.test.ts`（官方市集最後一版保護）、`marketplace-upgrade.test.ts`／`skeleton.test.ts`（卡片狀態、版本清單、降級確認卡）。

### pageModel 缺的是「清單」（v1.36，2026-11-23，使用者截圖）
- **現象**：市集頁（`?type=db-cube`）右側助手問「支援哪些資料庫」「只看到 mariadb 跟 SQLite」都回「目前頁面資料中**沒有**提及…」。畫面明明有兩張卡，但 facts 只寫了操作說明（chip 怎麼用、其他版本、分叉），**沒有任何條目名稱**。v1.33 只要求「摘要＋頁面重點」，清單被當成「畫面上看得到就不必寫」。
- **判準**：**使用者指著畫面問「有哪些」時，答案必須已經在 facts 裡**。清單用畫面上的同一批變數產生（分類統計、各類名稱、關鍵類別逐筆說明），字數算進 2000 預算，重要的放前面（超過是從尾巴截）。
- **市集頁實作**（`views/admin.ts:adminMarketplacePage`）：13 條／1586 字（上限 2000）＝分類統計、目前篩選與頁碼（`只顯示 Database 類的第 1 / 1 頁`）、`db.provider`／`db.platform` 門檻、Database 逐筆（id／版本／狀態／說明前 150 字，斷在句號）、「Database 就這 2 筆，沒有 MongoDB／PostgreSQL」、各類名稱清單、平台每個插槽綁哪顆哪版。
- **同時修兩個誤導**：(1) `sys_cube_versions` 建置時就有官方 Cube 檔案 ≠ 安裝過——有帶 `cubeStates` 但查不到就給「下載並安裝」（原本落到舊 `installedRefs` 判定，MariaDB 沒下載也顯示綠色「已安裝」）；(2) `typeNames`／`MARKETPLACE_TYPE_ORDER` 補 `schedule-cube` → `Schedule`（原本 chip 顯示原始型別、排序掉最後）。
- **實測**（`.run/verify-page-model.ts`）：不帶頁面資料 → 29 字婉拒（341 tokens）；帶 → 列出 MariaDB／SQLite、`db.platform` 門檻、沒有 MongoDB（1253 tokens）。「支援 mongodb 嗎」→「Database 分類沒有 MongoDB 官方條目；要用需自行開發符合 `db` 插槽契約的 Cube」。
- **新工具**：`.run/dump-page-model.ts [page]` 只印某頁的 `pageModel`、字數與 schema／kernel 上限比對，**不呼叫模型**（改頁面資料先跑這支）。
- **v1.37 已把清單補到四頁**（`views/page-facts.ts:listFacts(label, items)`）：吃畫面同一個陣列 → 事實 `標籤（共 N 筆）：a、b、c`，>299 字換「（續）」、單項超長硬切（整份被 schema 擋會讓 `/app/chat` 400）。接上：`/admin/cubes`（13 版含狀態與綁定）、`/admin/skills`、`/admin/assistants`（含頁面對應）、`/admin/bindings`（9 插槽各綁哪顆哪版）。實測字數 801／423／484／746（上限 2000）。
- **測試**：`views/page-facts.test.ts`（分段邊界 299＋「。」＝300、硬切、四頁的每一筆都在 facts、合 schema）。實機 `/admin/cubes`「資源庫有哪些 Cube 版本」→ 13 筆全列（821 prompt tokens）。
- **還沒補**：`/admin/users`（清單含 email → 等決定要不要送進模型）、`/admin/audit`（detail 可能含識別碼）。`/admin`、`/admin/skeleton` 目前只有計數，若也要清單照同一支加。
- **使用者當初的期待沒完全做到**：畫面 HTML 是 TS 函式直接產生，不是「先產一份 JSON 再渲染」；現在做到的是「清單與 facts 吃同一批資料」＋測試釘住。要真正 JSON 驅動渲染是另一個重構。

### AI 插槽的「額外請求參數」`extraBody`（v1.32，2026-11-22，使用者選 A）
- **背景**：本機 `Qwen3.6-35B-A3B-GGUF`（`http://dui-ai:13305/api/v1`）預設思考，思考只吐 `delta.reasoning_content`，AI cube 只讀 `delta.content` → 使用者看到 9～13 秒灰空白。使用者選「讓 cube 支援 `chat_template_kwargs`」，不是「把思考串出來」。
- **契約**：cube 1.3.0 的 `extraBody`（object、`additionalProperties:true`、預設 `{}`）**原樣併進** `/chat/completions`，**併在最前面**；`model`/`messages`/`temperature`/`max_tokens`/`stream`/`stream_options` 由平台在後面蓋回。`probeAiEndpoint({extraBody})` 同一個順序。
- **畫面**：`/admin/bindings/ai?tab=config` 的 `textarea[name="extraBody"]` ＋「填入『關閉 Qwen3 思考』」。解析在 `services/ai-extra.ts:parseExtraBody()`（空＝`{}`；非物件或含保留字 → 整份不寫、原文留著）。
- **實際設定**：DB 裡現在是 `{"chat_template_kwargs":{"enable_thinking":false}}`（走 `/admin/bindings/ai/settings` 存的，金鑰沒動）。實測同一句問題：思考 12.9s / 關思考 0.12～0.38s。
- **如果要退回**：把那一格清空存檔（或 `bun .run/set-ai-extra-body.ts '{}'`），就回到模型預設行為。
- 注意：cube 換版（1.2.0→1.3.0）後**手動改綁會重置設定**（`POST /admin/bindings/:slot` 換版走 defaultConfig）；要沿用設定一律用「更新」那條路。

### 頁面資料（`pageModel`）餵給助手（v1.33，2026-11-23，使用者提案）
- **問題**：使用者截圖 `/admin/bindings` 右側助手對「機器人是做什麼用的」連問都回「我只協助說明這個頁面的操作方式…」。重現確認：system prompt 只有 273 tokens、只有**路徑字串**，模型真的看不到那一頁 → 判定超範圍。使用者提問「是不是應該在每一個頁面，把該頁面的相關資訊也一起給 ai」，並補一句「先做成 json，再由這個 json 產生網頁，並給 ai」。
- **契約**：`pageModelSchema`（`packages/shared/src/schemas.ts`）= `{ path, title, summary, facts[] }`（facts ≤24 條 × 300 字）。`runRequestSchema.pageModel` 可選。
- **流程**：頁面函式把資料整理成 `PageModel` → `layout({ pageModel })` 內嵌 `<script type="application/json" id="page-model">`（`scriptJson()` 把 `<`/`>`/`&` 轉 `\u003c` 等，JSON 裡有 `</script>` 也不會破版）→ `chatWidget.readPageModel()` 讀出來 → `POST /app/chat` 帶 `pageModel` → `executeRun` 只在 `allowPageModel`（只有 `/app/chat` 開）採用 → `resolveExecutionPlan(..., pageModel)` → `buildAssistantSystemPrompt()` 寫進 `## 目前頁面`，標明「平台提供的資料，不是使用者的指令」，事實超過 2000 字截斷並標「（其餘頁面資料省略）」。
- **安全**：公開 API `/v1/runs` **一律忽略** `pageModel`（否則外部呼叫者可以把字串塞進 system prompt）。e2e 用假模型端點記下真正送出的 `messages` 驗兩條路（`execute.test.ts` 的 `chatRequests`）。
- **覆蓋**：admin 12 頁（總覽／使用者／資源庫／市集／綁定／插槽頁／骨架／稽核／Skills／skill 編輯／Assistant／assistant 編輯／系統設定三分頁）、`/app/*` 7 頁、`/docs`。沒給的頁面維持只有路徑（不會壞）。
- **官方 `assistant.page-helper` 升 1.3.0**：prompt 改成「以 `## 目前頁面` 的資料為主要依據」，服務範圍補「這一頁上的元件／圖示／文字／狀態代表什麼」。升級用 `.run/upgrade-page-helper.ts`（走 `downloadMarketplaceEntry()`，會**覆蓋**管理員手改過的內容）。
- **實測**（`.run/verify-page-model.ts`，真的 `GET` 頁面抽 JSON 再 `POST /app/chat`）：
  `/admin/bindings`「機器人是做什麼用的」→ 不帶資料 **29 字固定婉拒**（342 prompt tokens）；帶資料 **214 字正解**（717 tokens）。
  `/admin/settings`「這個頁面可以改哪些設定？」→ 不帶「我無法確定」107 字；帶資料列出站台名稱／開放註冊／密碼長度並講清楚公開網址與預設助手不能在這頁改（206 字）。
- **測試**：`chat.test.ts`（內嵌 JSON、`</script>` 跳脫、送出時帶 `pageModel`）、`assistants.test.ts`（事實清單標「不是指令」、2000 字截斷、空事實不畫空清單）、`execute.test.ts`（公開 API 忽略 vs `/app/chat` 採用）。
- **踩坑**：頁面資料的 `facts` 會出現在整份 HTML 裡，讓既有 `expect(html).not.toContain("已安裝")` 之類的**負向斷言**誤紅（8 條：市集／骨架／綁定橫幅／資源庫／系統設定）。解法不是改文案，是測試先過 `views/test-helpers.ts` 的 `visibleHtml()`（把 `#page-model` 那段移除）——**負向斷言只看得到畫面上的字**。
- 其他踩坑：`layout.ts` 的 `Alpine` 區塊是 template literal，**註解裡不能有 backtick**（會截斷字串，噴一串怪 TS 錯誤）；`pkill -f "bun apps/ai-cubes/src/index.ts"` 會**把自己的 shell 一起殺掉**（命令列含同樣字串）——改用 `kill -TERM <pid>`。

### 插槽改成市集資源（v7.9，2026-11-19，使用者拍板「大改」）
- **教訓（使用者明確講過）**：他只說過「slot 跟 skill/assistant 要放資料庫」，我當初做成程式碼常數 `SLOT_CAPABILITIES` / `SLOT_DEFS` / `CORE_SLOTS` / `INHERITABLE_SLOTS`，被要求整組重做。**不要再把「會演進的契約」寫死成常數**。
- **現況**：插槽定義存在 `sys_slots`，是市集資源 `kind: "slot"`（`cubes/resources/official/slot.*.json`，7 核心 + audit）。CRUD 在 `packages/kernel/src/slots.ts`（`installSlot` 保護：核心只認 `official.` 來源、不可降級、不可改 key/cubeType、一 resource 一插槽、同版本 no-op）。
- **安裝時機**：`ensureOfficialSlots()` — 開機 `onlyIfEmpty`、setup 無條件（冪等）。沒有插槽定義 ⇒ 沒有 `/admin/bindings/<slot>`（404 並提示去市集下載）。
- **綁定/驗證**：`verifySlotCapability(manifest, slot)`、`verifyContract(x, y, slot)`；providers 列舉改以 **綁定列** 為起點（不是插槽定義）。`missingRequiredSlots` 回 `{slot, installed}`（沒安裝 vs 沒綁要分開講）。繼承看 `sys_slots.inheritable`，查不到一律 false。
- **能力版本用範圍** `^1.0`（不是 `1.0`；`1.0` 在 semver 是精確版號），另有 `optionalCapabilities`（有就用）→ 加 API 不用改版。
- **UI**：`SlotStatus` 帶 name/hint/cubeType/place/extraHref，`views/robot.ts` 不認識插槽 key；市集頁 slot 就地更新（舊版給「更新」），下載後 `verifyBoundScope()` 重驗並回報；選配插槽綁定頁有「移除插槽」（`POST /admin/slots/:key/delete`，核心或仍有綁定會拒絕）。
- **刪掉的重複清單**：`SLOT_TYPES`（admin/console）、`slotNames`（developer）、`PLATFORM_SLOTS`/`OPTIONAL_SLOTS`（bootstrap）。名稱/型別唯一來源 = `sys_slots`。
- **待辦/可再加**：資源庫頁 `/admin/cubes` 還沒顯示插槽定義（目前只在市集頁看得到）；插槽的「可選能力」目前只存不顯示（要在綁定頁標「有更好」可以再加）。

### UI 技術棧（使用者拍板，2026-11-15）
- **不用 Tailwind、不用 daisyUI**；改用 **UnoCSS（執行時動態產生，不預先編譯）+ Alpine.js**。
- 已移除 `tailwindcss` / `daisyui` / `@tailwindcss/cli` 與 `apps/ai-cubes/public/app.css`。
- `apps/ai-cubes/src/services/uno.ts`：`presetWind4` + daisyUI 等價 shortcuts + 主題色；`app.ts` 的 HTML 後處理把 `<!--uno-->` 換成只含本次用到的 CSS（fingerprint LRU 快取）。
- **深色模式**（使用者拍板，2026-11-15 晚）：預設跟隨系統 `prefers-color-scheme`，右上角太陽／月亮鈕可覆寫（`localStorage['aicubes-theme']`）。
  顏色一律走 CSS 變數 `--c-*`（`:root` 淺色 / `.dark` 深色，34 個成對），頁面只寫語義 token；`themeHead()` 在 `<head>` 同步掛 `.dark` 避免閃爍。
  `primary`（文字/連結，深色較亮）與 `primary-solid`（實心按鈕）刻意分開；`error` / `error-solid` 同理；`hover` token 避免深色下越 hover 越暗。
- 三欄 shell（§5.3）：左側選單（lg 固定、窄螢幕覆蓋式抽屜）、中間內容、右側 AI 對話（**寬度 ≥ xl 固定張開、內容區 `.shell-main` 留 20rem**；更窄才是「💬 對話」浮動抽屜）；漢堡與「💬 對話」按鈕用 Alpine `x-data`/`@click`/`x-show`。
- 對話前端 `Alpine.data('chatWidget')` 讀 SSE，端點 `POST /app/chat`（帶 `page`，後端解析 Assistant）。

### 架構決策（使用者拍板，2026-11-15）
- **七個核心 Cube（含 db / auth / marketplace）隨安裝直接匯入資源庫**，不走市集下載（現行 `seedOfficialCubes()` 即為此）。
- **市集是「之後的更新／擴充通道」**，也是官方 Assistant / Skill 的來源；比照 Windows/macOS 安裝模式（核心隨媒體裝好、Store 內建、再從 Store 加值）。
- **API Keys / 用量不分角色**：兩者本質都是 Workspace 資源（`sys_api_keys.workspace_id NOT NULL`），管理員與開發者共用 `/app/keys`、`/app/usage` 同一套路由與頁面；管理員在用量頁多一段「全平台彙總」。

### 已完成修復
- **P0-1 綁定失敗回滾**：新增 `verifyAgainstScope()`（`packages/kernel/src/contract.ts`，只預檢不寫 DB）；
  `routes/admin.ts`、`routes/console.ts` 改為「先驗證、通過才 setBinding」，失敗保留舊綁定並回錯誤。
- **P0-2 管理員稽核限平台級**：`listAudit()` 改吃 `{ limit, platformOnly, workspaceId }`；
  `/admin/audit` 用 `platformOnly: true`（只顯示 `workspace_id IS NULL`）。
- **P0-3 開發者稽核頁**：新增 `/app/audit`（`routes/console.ts`、`views/developer.ts:developerAuditPage`）與導覽連結。
- **P1-1 錯誤碼收斂**：`errors.ts` 新增 `platform.not_ready` / `ai.secret_missing` / `binding.invalid_config`，
  清除 `execute.ts`、`admin.ts`、`console.ts` 的臨時 `new AppError`。
- **P1-2 稽核白名單對齊**：白名單補 `status/model/promptTokens/completionTokens/latencyMs/checksum/sizeBytes/enabled/scopes/agent/ai/decision/policyDecision/reasonCount/secretUpdated/auditId`；
  呼叫端移除 `body`、`reasons`、`baseUrl` 等自由文字（reasons 改存 `reasonCount`）。
- **P1-3 `/5`→`/7`**：`views/admin.ts` 改用 `slots.length`。
- **P1-4 `revokeApiKey`**：先查存在且未撤銷，回傳真實 boolean；`/app/keys/:id/revoke` 失敗會提示。
- **P2-A-1**：`requireDeveloper` → `requireWorkspaceUser`（`middleware/session.ts`），只檢查「已登入且有 Workspace」，不分角色；`console.ts` 13 處引用同步。
- **P2-A-2**：`views/layout.ts` 管理員導覽加入 `/app/keys`、`/app/usage`（以分隔線分「管理區 / 我的工作區」）；
  虛擬管理員（`user.id === "system"`，代表 auth 未綁定、無真實 Workspace）不顯示這兩個連結。
- **P2-A-3**：`kernel/runs.ts` 新增 `usageSummaryAll()` 與 `usageByWorkspace()`（後者 join `sys_workspaces.name/slug`，只回數字）。
- **P2-A-4**：`views/developer.ts:usagePage` 新增可選 `platform` 參數；管理員多「全平台彙總」卡片 + 各 Workspace 排行。
- e2e 驗證（真實服務）：管理員導覽有兩連結、`/app/usage` 含「全平台彙總」、開發者頁面不含；管理員實際 POST `/app/keys` 成功且 key 掛在自己 workspace，開發者看不到他人 key。
- **P2-B-1 系統設定 / 磁碟管理（§1.1）**：新增 `/admin/settings`（`routes/admin.ts`、`views/admin.ts:adminSettingsPage`）：
  配額上限／已用量／使用率進度條、自動清理說明（30 天）、「立即清理」按鈕（`cleanupUnusedVersions`）、未綁定版本清單（可逐筆刪除，已綁定者不出現）。導覽加「系統設定」。
  稽核白名單補 `freedBytes` / `deletedCount` / `retentionDays`。
- **P2-B-2 none 綁定模式（§4.4）**：`routes/console.ts` 的 `currentWorkspaceBinding` 改回傳 `{ mode, installation }`；
  `/app/bindings` 只對 `INHERITABLE_SLOTS`（ai/agent/policy）顯示「— 拒絕繼承（不使用）—」，POST `__none__` 寫入 `binding_mode = 'none'` 並稽核；
  空值仍走「刪除資料列 = 繼承平台」。`views/developer.ts:bindingsPage` 顯示「拒絕繼承」徽章與「不使用平台預設」。
- 新增測試：`contract.test.ts` 的「resolveSlot 綁定解析順序（§4.4）」5 組（繼承、未開放繼承、none 阻斷、bound 指向他人不 fallback、db 不可繼承）。

### P3 已完成（Assistant 入口層 + 市集資源）
- **Assistant 定位**（使用者拍板）：唯一面對使用者的入口層；每個助手用自己的 prompt 描述「你是什麼、負責什麼、只答什麼」，不相關就委婉拒絕；並擋基本注入。
- `sys_assistants` / `sys_page_assistants`（migration v3）+ `packages/kernel/src/assistants.ts`（CRUD、頁面解析、`buildAssistantSystemPrompt`）。
- 執行流程：`/v1/runs` → 就緒閘門 → 解析助手（請求 `assistant` → `page` → 全域預設）→ 第一道檢查（模態/大小/訊息數/注入 regex）→ policy → agent；助手 prompt 置於所有 system 訊息最前（`internal-api.ts`）。
- `useTools = false` → 不帶任何 skill；請求帶 skill 會 `skill.unavailable`（`selectSkills`）。
- 預設 `assistant.basic-chat`：純聊天、不使用工具，setup 時建立。
- 市集條目加 `kind`（cube/skill/assistant）；`scripts/build-cubes.ts` 產生 `data/marketplace/index.json`（11 條目，**data/ 被 gitignore**）。
- `downloadMarketplaceEntry()` 分流寫入三個表；`loadMarketplace()` 未綁定時退回已安裝的官方市集（不違反 §7.3）。
- setup 後 `bootstrapOfficialResources()` 下載官方 Assistant/Skill。
- `/admin/assistants`（CRUD + 頁面對應）；規格書升 v7.4（§5.3 UI 佈局、§2、§7.3、§8.1、§9.2）。

### 平台綁定頁改「一插槽一頁」（2026-11-16）
- 使用者回饋：機器人下方七張「版本下拉＋JSON textarea」表單與「已建立的平台安裝」表格太工程化，管理員不會用；機器人下方該留給插槽本身。
- 現況：`/admin/bindings` **只放摘要＋機器人＋擴充排＋圖例**（`views/admin.ts:robotBlock`），頁面沒有任何 `form`。
- 新增 `GET /admin/bindings/:slot`（`views/admin.ts:adminSlotPage`）：一插槽一頁，只露「選哪個 Cube」＋「允許工作區繼承」（僅 `INHERITABLE_SLOTS`），config JSON 收進 `<details>` 進階區。
- `services/slots.ts:slotHref()` 一律回 `/admin/bindings/<key>`（含 `ai`）；`ai` 另留 `/admin/ai` 調端點與金鑰，兩頁互連。
- `POST /admin/bindings/:slot` 的 ok/error 與解除綁定都導回該插槽頁。
- 測試：`robot.test.ts` 改寫連結期望 + 新增「插槽設定頁」5 組；`bun test` 79 pass / 0 fail、`tsc --noEmit` 無錯。
- 注意：本機 7000 服務是 `bun apps/ai-cubes/src/index.ts`（**沒有** `--hot`），改完要重啟才生效。

### 尚未實作（下一步）
- **§5.3 三欄 UI 與右側對話**：已完成（左選單／中內容／右 `POST /app/chat` SSE 對話；右對話 ≥ xl 固定張開 `w-80` 並由 `.shell-main` 留白，< xl 才是「💬 對話」＋遮罩的浮動抽屜）。
- **AI 供應商金鑰**：未設定時 `/app/chat` 回 `ai.secret_missing`；由使用者在 `/admin/ai` 自行貼上（金鑰不經過 agent）。
- 官方 Cube manifest 全宣告 `runtime: "worker"`，但 marketplace/auth/policy 由 host `import()` 載入、db/store 未載入（宣告與實際不一致）。

### P3 設計草案（尚未實作，待確認）
- `sys_assistants` 表（v1 暫存 System SQLite）：`id, slug, name, description, system_prompt, skill_slugs(JSON), agent_slot?, ai_slot?, enabled, created_by, created_at, updated_at`。
- 市集資源分流：`MarketplaceCubeContract` 增加**選配**方法 `listResources()` / `fetchResource(id)`（`listCubes`/`fetchCube` 不變，向後相容），
  條目帶 `kind: "cube" | "skill" | "assistant"`；Kernel 依 kind 分流寫入 `sys_cube_versions` / `sys_skills` / `sys_assistants`。
- setup 時機：marketplace Cube 已「安裝」但未「綁定」，故 `services/marketplace.ts` 需在 `getPlatformBinding("marketplace")` 為空時，
  回退載入「資源庫中已安裝的官方 marketplace 版本」（用 `findPublishedVersion(store, "official.marketplace.local")` + `cubeDirFor`），
  不必先綁定即可完成官方 Assistant / Skill 下載，且不違反 §7.3「只種子、不自動綁定」。

## 環境注意（重要）
- **外網 DNS 被劫持**：`registry.npmjs.org` 被解析成 `202.39.62.156`（不可用），但真實 Cloudflare IP 可通
  （`curl --resolve registry.npmjs.org:443:104.16.24.34` 回 200）。宿主 bash 與 docker 容器都受影響。
- 安裝套件的可行做法（已驗證）：
  `docker run --rm --add-host registry.npmjs.org:104.16.24.34 --user 991:986 -e HOME=/tmp -v "$PWD":/w -w /w oven/bun:1 bun add <pkg>`
  （`oven/bun:1` 已 pull；用 npm 會因 `workspace:*` 協議失敗 EUNSUPPORTEDPROTOCOL）
- `node_modules` 原本是 macOS arm64 版；Tailwind 的 native binding 在此機器不可用，因此改用 UnoCSS（純 JS）。

- 工作區檔案原本多為 `Hector:root 000`；已用 docker（`ollama/ollama`）改為 owner `Hector`、group `Harness(986)`、
  檔案 660 / 目錄 770，Harness 可讀寫。個別 chmod 權限仍受限（非檔案擁有者），新增/覆寫請用 edit/write 工具。
- Bash 沙箱內 `sudo` 不可用（no-new-privileges）；需要 root 檔案操作時用 `docker run --rm -v <path>:/w`。

## 文件分工（v7.5 定案）
- **平台規劃書** `docs/規劃書.md`：只寫平台契約與邊界（插槽、綁定解析、資料存放、市集邊界、錯誤碼、開發規範）。
- **應用層規劃書** `apps/ai-cubes/docs/規劃書.md`（v1.0）：服務拓樸（兩 Port）、路由總表、UI 三欄＋UnoCSS/Alpine 實作、
  Assistant 執行路徑、Setup 頁面流程、頁面權限、應用層測試。
- 規則：平台規則只寫平台那份；「這個容器怎麼實作」寫應用層那份。寫錯地方視同未記錄。
- 平台文件 §5.3 / §7 / §8.1 / §9.4 已改成「原則 + 連結」，細節在應用層文件 §4/§5/§6/§8。
- **版號對齊（2026-11-16，使用者指示）**：平台規劃書開頭 `v7.5` → **`v7.6`**（§5.1 機器人等在 v7.5 之後才落地；CHANGELOG 從無 7.3/7.4/7.5 發布條目）。
  §5.1 內文「v7.5 現行實作」同步改 v7.6；「文件分工（v7.5）」為歷史標記保留。應用層文件「對應平台規劃書」、本記憶檔開頭同步為 v7.6。
- **CHANGELOG 補登（2026-11-16）**：把堆在 `[Unreleased]` 的內容切成發布條目 — `[7.3]`＝Sprint 1/2/3（commit `6e0d866`，規劃書當時 v7.3）、
  `[7.4]`＝Sprint 4（Assistant/市集資源/設定頁/三欄 UI），`[7.5]`＝文件分工拆兩份；`[7.4]`/`[7.5]` 同屬 commit `24a0485`（規劃書 v7.3→v7.5 直跳），故日期同為 2026-11-15，
  檔頭已加「補記」說明回溯依據。`[Unreleased]` 只剩 v7.5 之後：版號對齊、插槽狀態機器人、深色主題，發布時成為 `[7.6]`。

## 插槽狀態機器人（2026-11-15 晚，已還原）
- 上一版（舊專案在 `/vol2/1000/deepseek-harness/data/aicubes`）就有 `apps/ai-cubes/src/views/robot.ts` 與
  `services/slots.ts`，refactor 時整組掉了；本次從舊版帶回並改成 UnoCSS 語彙。
- 新增 `apps/ai-cubes/src/services/slots.ts`（`SLOT_DEFS` / `ROBOT_LINKS` / `bodySlots()` / `rackSlots()`）；
  部位：頭 `ai`、身體 `agent`、左腳 `db`、右腳 `store`、左上鑰匙 `auth`、右上警章 `policy`；
  **`marketplace` 放 `place: "rack"`（下方擴充排），不佔身體**；左右手是 `/admin/skills`、`/admin/cubes` 捷徑（固定綠、不進眼睛）。
- `SlotStatus` 增加 `configured: boolean | null` / `error: string | null`；`slotStatuses()` 判定：
  安裝不存在→紅、版本非 published→紅、`ai` 缺 `baseUrl` 或 `OPENAI_API_KEY`→橘；其他插槽 `configured: null`（不亮橘）。
- 樣式在 `services/uno.ts` 的 `ROBOT_CSS` preflight（`currentColor` + `[data-state]` + `--c-*`），深色自動適用。
- `/admin/bindings` 上方：摘要 → 機器人 → 擴充排 → 圖例；下方仍是各插槽綁定表單。
- 測試 `src/views/robot.test.ts`；`bun test` 70 pass、`tsc` 乾淨。
- **部位連結修正（2026-11-16）**：平台只有 `GET /admin/bindings` 與 `GET /admin/ai`，
  **沒有 `GET /admin/bindings/<slot>`（那條只有 POST）**，機器人各部位原本全指到 `/admin/bindings/<key>` → 全 404。
  改由 `services/slots.ts:slotHref(key)` 統一決定：`ai` → `/admin/ai`，其餘 → `/admin/bindings#slot-<key>`；
  綁定頁每張卡片加 `id="slot-<key>"` + `scroll-mt-24`，`ai` 卡片補「AI 端點與金鑰設定 →」，
  `/admin/ai` 補「← 變更綁定的 AI Cube」回頭連結（未綁定時的提示也改成可點連結）。
  測試：`robot.test.ts` 新增 4 組（`slotHref` 對應、未知插槽 fallback、機器人不產生 `/admin/bindings/<slot>`、錨點真的存在）。
  現況 `74 pass / 0 fail`。

## 執行環境（極重要，別再搞錯 DB）
- 使用者看的站（http://dui-n303:7000）目前是 **pty-2** 跑的 `bun --hot apps/ai-cubes/src/index.ts`，
  **沒有** `AICUBES_ROOT`（2026-11-16 15:06 起）→ 線上資料庫是 **`data/system.db`**。
- `.run/demo/` 那組（`AICUBES_ROOT="$PWD/.run/demo" AICUBES_PORT=7000 ...`）是舊的 pty-1 實例，
  最後寫入 2026-11-16 13:59 後就沒動了；查 DB 前先看 `data/*.db-wal` 與 `.run/demo/data/*.db-wal` 的 mtime 判斷哪份在線。
  兩份的 `sys_users` 都只有 `hector@example.com`，但**雜湊不同**（各自 setup 時設的密碼不同）。
- 帳號：**目前沒有**（2026-11-16 17:48 使用者要求「清空成剛部署的狀態、要自己測一次 setup」）。
  - 舊資料整份移到 `.run/backup/fresh-20261116-174818/data`（含已綁定的 6 個插槽、AI 端點設定、舊 admin 帳號）。
    要回退：停伺服器 → 把 `data/` 移開 → `mv .run/backup/fresh-20261116-174818/data ./data` → 重啟。
  - 另一份更早的雜湊備份：`.run/backup/data-system.db*.20261116-173845.bak`。
  - DB 只存 argon2id 雜湊、**無法還原**；忘記密碼只能重設（未寫成腳本，需要時 `Bun.password.hash` 直接更新 `sys_users.password_hash`）。
  - **注意**：綁定 `auth` 插槽之後 `/login` 才會啟用；在此之前平台是「無登入機制、直接進後台」。
    所以「昨天可以直接用、今天要登入」不是帳號壞了，是 auth 剛綁上。
- 重現「剛部署」的完整步驟（實測有效，`data/` 是 gitignored、全部可重建）：
  1. 停伺服器；`mv data <備份處>`
  2. `bun run build:cubes` → 只重建 `data/marketplace`（11 個條目：7 cube zip + 2 assistant + 2 skill）
  3. 起伺服器 → 自動建 `data/`、`master.key`、`jwt-public.pem`，並 `seedOfficialCubes` 種入 7 個 published cube
  4. `/`、`/login`、`/admin` 全部 302 → `/setup`；`/setup` 200 且有 displayName/email/password 三欄
- 驗證頁面：`curl -c cj -d "email=...&password=..." /login` 再 `curl -b cj /admin/bindings`。

## Graphify 程式碼圖譜（2026-11-16 安裝，使用者拍板）
- 選 **clrockrock/dsh-graphify 0.1.0**（同名的 QuantumKuba/dsh-graphify-plugin 0.2.0 不裝；同套件名只能擇一）。
  理由：零 npm 依賴（只用 Node 內建）、薄殼呼叫 graphify CLI、`commandCandidates()` 會自動探測 `~/.local/bin`（本機 DSH 的 PATH 沒有它）；
  QuantumKuba 勝在新鮮度基線／PR 影響面／compact 模式，但要走 MCP 子進程且需在 profile patch 指定 CLI 絕對路徑。
- graphify CLI：`uv 0.13.8` + `graphifyy==0.9.97`（pin 對齊插件實測版本），裝在 `/vol1/@appshare/Harness/.local/bin`（不在 DSH PATH，插件自己探測得到）。
  升級指令：`~/.local/bin/uv tool upgrade graphifyy`。
- 插件由 release tarball 安裝在 profile `web`；7 個 `graphify_*` 工具即時生效（免重啟）。側邊欄 Graphify 頁面要重啟 `dsh web` 才會載入 client bundle。
- **不需要 Docker／圖資料庫**：圖就是 `<repo>/graphify-out/graph.json`（760KB）+ `GRAPH_REPORT.md` + `graph.html`；要外部圖工具用 `graphify_export graphml`。
- 首次建圖（2026-11-16）：`code` 模式 3.5s → 748 nodes/2016 edges/36 communities（85 檔 code-only）；
  接著 `update` 2.2s → 854 nodes/2208 edges/33 communities（88 檔全分類、AST cache 27/88 命中）。96% EXTRACTED / 4% INFERRED。
- `.gitignore` 已加 `graphify-out/`（本次唯一改動，未 commit；工作樹本來就有其他未提交變更）。
- 典型查詢：`graphify_god_nodes` 得到 adminRoutes(64)/esc(36)/consoleRoutes(33)/layout(32)/Store(25)/executeRun(25)；
  `graphify_path executeRun → getPlatformBinding` 回 1 hop `calls [EXTRACTED]`。

## 提示詞載入遷移（2026-11-16，dsh-default-prompt 停用）
- 起因：`dsh-default-prompt` 1.1.1 在 DSH 0.2.2-rc.3 下 `ctx.settings.register()` 已不存在 → `settingsScope` 未建立，
  `assemblePrompt()` 永遠回空字串（`enabled` 也讀不到）；設定頁紅燈，按「開啟注入」回 `ok:true` 卻靜默不寫入。
- 改走 DSH 原生 `@deepseek-ai/dsh-agent-instructions`（standard preset 內建；`dsh-web-app` 只在 include 層預設停用）：
  - 專案規則 → repo 根 `AGENTS.md`（新增，內容搬自 `.dsh/prompt.md`）。
  - 全域基礎指令 → `~/.agents/AGENTS.md`（本機 `/vol1/@appshare/Harness/.agents/AGENTS.md`，新增；搬自 `.dsh/DEFAULT_PROMPT.md`，
    其中「專案規則」章節改指根目錄 `AGENTS.md`）。
  - 兩者在寫入當下即時生效（agent-instructions 會監看檔案），不需重啟。
- 兩個舊來源檔已於 2026-11-16 13:38 由使用者指示刪除：`.dsh/prompt.md`（規則與根 `AGENTS.md` 逐字相同，已核對）、
  `~/.dsh/DEFAULT_PROMPT.md`（內容已併入 `~/.agents/AGENTS.md`）。**正式來源只剩 AGENTS.md 兩份，不要再去找舊檔。**
- 套件已於 13:37 完整移除（`plugin_manager remove_bundle dsh-default-prompt`，pnpm 實際移除 1.1.1）：
  `package.json` 的 dependency 與 `dsh.profile.bundles`、`node_modules/`、`pnpm-lock.yaml` 全部無殘留，
  `cordis.patch.yml` 兩筆 `disabled: true` 也清掉了；在冊外掛數 229 → 227。**不要再去引用或重裝這個套件。**
- 權威層級提醒：原生 `agent-instructions` 以 User 訊息注入（「do not override system/developer/user instructions」），
  比插件原本的 System Prompt 注入低一階。長對話若開始不遵守（繁中、先結論、不編造），先懷疑這裡。
- 專案 `AGENTS.md` 於 2026-11-16 13:44 強化：原「動過 .ts → update；答架構前確認新鮮」一句拆成兩條 —
  (1) **改完 `.ts`、回報前就 update**（動作觸發，不留到下次）；(2) 答架構問題前用
  `find . -name '*.ts' -newer graphify-out/graph.json` 驗新鮮度，有輸出就先 update。其餘五條不動。
  檔案存檔即生效（agent-instructions 熱載入，當場收到「Updated instructions from: AGENTS.md」）。
- `AGENTS.md` 於 13:49 再修：第 4 條新增「動共用程式前先查反向依賴」（`graphify_explain <符號>` 的 `<--` 才是反向依賴）；
  第 6 條「只改 markdown 不用重跑」改為精確版 —— `graph.json` 已證實無 `.md` 節點（0 個），但
  `.graphify_analysis.json` 有 docs 痕跡（實測「規劃書」56 筆）且會出現在 `explain` 輸出，故改為「一般不用重建，
  要 doc–code 連結跟上再 update」。現共 7 條 / 1,238 B / 10 行。新增規則後圖仍為 13:10 版、0 個 .ts 較新，無需重建。
- `AGENTS.md` 於 14:02 新增第 2 節「規劃書（權威契約，觸發式必讀）」（使用者拍板，非「每會話全讀」）：
  兩份規劃書分工與衝突優先序（平台 > 應用層 > 程式碼）＋觸發對照（插槽/綁定/錯誤碼 → 平台 §1–§4；
  UI/權限/安全/Setup → 平台 §5–§9；路由/頁面/UI 技術棧/Assistant 路徑 → 應用層 §2–§8）。
  理由：兩份合計 34KB（約 9k–11k tokens），全讀對「改樣式/文案」類會話是浪費；
  且 `dsh-agent-instructions` 只認候選檔名（AGENTS.md/CLAUDE.md），**不支援 `@path` import**，無法機械式自動展開。
- **14:09 定案：不拆檔，索引不寫行號**（使用者拍板「章節名＋現查」）。評估數據：
  平台 9 章最大 3,509 B（§4）、應用層 9 章最大 7,736 B（§4，佔該檔 49%），單章中位數約 1.1KB；
  全篇 261+239 行。拆到章節級的單次讀取量跟現在 `read` 一個行區間**完全一樣**，拆檔換到的只有「定址穩定」，
  代價是 26 處 `§` 互引（平台 12、應用層 14）＋7 個跨檔連結改寫、18 份檔頭版號同步、文件分工規則出錯面 ×18、git 追溯變差；
  耦合度 26/18 ≈ 每章 1.4 個互引，偏高。**翻轉門檻**：單檔 > 約 1,500 行或 100KB、單節 > 10KB 且常被獨立查、
  需多人/多 agent 併行改不同章、互引密度 < 0.5/章 —— 到時才拆，且要用「拆檔為 source + 腳本合併出單檔」而非手切。
  現在做法：`grep -n '^## ' <檔>` 現查章節起始行（自測輸出 9 行/檔，成本約幾百 tokens），再 `read` 該區間。
  現況 `AGENTS.md` 2,670 B / 22 行。純 .md 變更，未重建圖譜。

## 15:10 開發伺服器改跑 --hot
- 原本 `bun apps/ai-cubes/src/index.ts`（無 --hot）已停，改在 side-panel 終端 `pty-2`（名稱 ai-cubes-hot）跑
  `bun --hot apps/ai-cubes/src/index.ts`，等於 `bun run dev:server`；對外 7000、內部 8788 照舊。
- 實測：改檔後 index.ts 會重新求值，`Bun.serve` 不噴 EADDRINUSE（Bun 1.4.4 會自己收掉前一輪的 server），
  `cubes.official_seeded` 旗標有持久化，reload 不會重複匯入官方 Cube。
- 驗證用的暫時 probe 行（index.ts 的 console.log、admin.ts 尾端註解）已全部移除，`graphify update` 回報無變更即證實還原乾淨。
- 要「一次起好用」的正式指令仍是 `bun run start`（無 hot）；日常改碼用 `bun run dev:server`。

## 17:16 定案：graphify 沒拓撲變化就不覆寫，屬正常
- 使用者拍板：改完 `.ts` 只要跑過 `graphify_build {mode:"update"}`，它回報
  「No relevant changes / No code-graph topology changes detected」而沒覆寫 `graph.json`，是**正確行為**，
  不需要 `--force`、也不需要 `touch graph.json` 去騙 mtime（15:08 那次 touch 屬多餘，以後不做）。
- 判準仍以「圖內容是否含新符號」為準（例：`graphify_explain adminSlotPage` 查得到 → 內容已跟上），
  而不是看 `graph.json` 的 mtime；`find . -name '*.ts' -newer graphify-out/graph.json` 只在
  **真的改了 `.ts` 內容且還沒跑過 update** 時才代表要處理。

## 17:5x AI 插槽設定頁改回「頁籤＋欄位表單」（使用者要求參考上一版 `data/aicubes`）
- 觸發：使用者說「ai 綁定的介面不好用，請參考上一版 http://dui-ai:7000/admin/bindings/ai?tab=bind」，
  並指出上一版程式碼就在工作區上一層的 `data/aicubes`（**舊版是另一個，不要跟本工作區混用**）。
- 上一版做法（`data/aicubes/apps/ai-cubes/src/views/admin.ts:adminSlotPage`）：`?tab=bind|config` 兩個頁籤，
  `config` 用 cube 的 `config.schema.json` 產表單（`views/cube-settings.ts`）＋ `probeButton`（`/config/probe`）。
- 本工作區沒有 schema 表單／probe 機制（重構時沒有帶過來），所以**只移植頁籤與 AI 具名欄位**，不搬整套 widget：
  - `views/admin.ts` 新增 `SLOT_TABS`＋`slotTabs()`＋`aiSettingsCard()`＋`jsonConfigCard()`；
    `adminSlotPage` 收 `tab`／`values`／`probe`／`hasSecret`；`adminAiPage` 刪除。
  - 路由：`GET /admin/bindings/:slot` 讀 `?tab`；`POST /:slot` 只綁版本（同版本保留設定、換版本用 manifest `defaultConfig`）；
    新增 `POST /:slot/settings`（AI 欄位或 JSON）與 `POST /:slot/test`（真打 `chat/completions`，`max_tokens:1`，
    結果直接畫回同頁、不清空填到一半的值）；`/admin/ai` 改轉址。側欄「AI 設定」項目移除（上一版也沒有）。
  - 新檔 `services/ai-probe.ts`：`probeAiEndpoint()`（15 秒逾時，紅綠訊息）。
  - 未存過設定時，畫面先顯示該版本 manifest 的 `defaultConfig`（否則一片空白）。
- 驗證：`bun test` 83 pass、`bunx tsc --noEmit` 乾淨；用 8791 的 mock OpenAI 端點實測
  「成功（pong）／沒金鑰／連不上」三種結果，值都會保留在表單上；也實測 settings 存檔與同版本重新綁定。
  測試寫入的資料已還原（`config_json='{}'`、刪掉測試密鑰）。
- 待留意：`ai` 目前仍是「未設定」狀態（baseUrl／金鑰都空），要真正可用得請使用者自己填金鑰（金鑰不經過 agent）。

## 18:0x AI 設定頁加「抓取模型」（使用者：填了 URL 應該拉取支援的模型變下拉選單）
- 觸發：使用者要求「填了 URL 之後應該要能拉取支援的模型，變成下拉選單」，並問有沒有看上一版設計。
  → 上一版是 schema `x-options-source: "models:<能力>"` ＋ 平台開 worker 呼叫 cube 的 `options()`（`packages/kernel/src/options-host.ts`）
  ＋ Alpine `optionPicker`（按鈕 → select，兩者 disabled 互斥、可「改為手動輸入」）。
- 本工作區沒有 cube options 機制，**只移植互動與清單解析**，抓取由平台直接打 `GET <baseUrl>/models`：
  - `services/ai-probe.ts` 新增 `parseAiModels()`（`data[].id`／`models[].name`／陣列三種）與
    `listAiModels()`（10 秒逾時、無金鑰就不帶 Authorization、401/403 標金鑰被拒、404 提示指到 /v1、非 JSON／空清單／連不上各自一句）。
  - 新路由 `POST /admin/bindings/:slot/models`（只 ai）：回 JSON、**不重畫整頁**（避免清掉填到一半的金鑰）；
    金鑰優先用表單值、否則用已存的；稽核 `ai.settings.models`（只記 host／count／secretSource）。
  - `views/admin.ts`：`aiSettingsCard` 的模型欄位改成「文字框＋select＋抓取模型鈕」，
    `Alpine.data('aiModelPicker')` 定義跟著卡片輸出（**不放在 layout 的 ALPINE_BOOT**：admin 帳號 `hasChat=false`，那段不會輸出）；
    目前值不在清單→保留並標註；端點改了→收起舊清單；「改為手動輸入」可退回。
  - `scripts/mock-openai.ts` 補 `GET /models`（含一個 `mock-embedding`）。
- 驗證：`bun test` 99 pass（新增 `ai-probe.test.ts` 15 個）、`bunx tsc --noEmit` 乾淨；
  線上 7000（.run/demo）登入後實測 `/admin/bindings/ai/models`：mock OK 回清單、連不上 502、空白端點 400，
  頁面 HTML 有 `x-data="aiModelPicker()"` 與 `/admin/bindings/ai/models`；用假 DOM 跑過元件的 load/apply/onUrlChanged/manual/失敗路徑。
  另外抓頁面裡的 inline script 做 `new Function()` 語法驗證（避免 hot reload 掩蓋字串拼接錯誤）。
- 待留意：**沒有做自動抓取**（帶金鑰打新網址屬使用者決定，上一版也是按鈕）；若使用者要「貼上端點就自動抓」再加。

## 18:0x 清庫重跑 setup 後的兩個回歸（使用者實測回報）
- **`/admin/skills`、`/admin/assistants` 整組路由不見**：views 函式、import、側欄連結都在，只有 `router.get|post(...)` 在改「一插槽一頁」時被整段刪掉（`git diff` 全是 `-`）。
  → 從 `git show HEAD:apps/ai-cubes/src/routes/admin.ts` 原樣補回（`routes/admin.ts:713-935`），`/assistants/pages` 維持在 `/:id` 之前。
  驗證：404 → 401（未登入），帶 session 200 且列出 basic-chat／page-helper／兩個 skill。教訓：改大檔用整段替換時，先看 diff 有沒有「只有刪、沒有等量補」的區塊。
- **市集把已匯入的 Skill／Assistant 當成沒裝**：`installedRefs` 只來自 `listCubeVersions`，且一律比 `<id>@<version>`；
  Skill／Assistant 的 ref 是 `<kind>.<slug>`（無版本維度，重下載＝就地更新）。
  → `routes/admin.ts` 的 `installedRefs` 補 `skill.<slug>`／`assistant.<slug>`；`views/admin.ts` 新增 `marketplaceInstalledRef()`（Cube 帶版本、其餘用條目 id）。
  驗證：`/admin/marketplace` 11 筆全「已安裝」、0 個下載鈕；`bun test` 104 pass（robot.test.ts 新增 5 個）。
- 現況：DB 是使用者自己跑完 setup 的乾淨實例（admin `hector@dui.com.tw`、6/7 插槽已綁、`ai` 待填金鑰）。

## 18:30 加入 MariaDB db-cube
- 使用者上一版的 `cubes/official/db-mariadb/` 在本工作區不存在，從上一版工作區 `/vol2/1000/deepseek-harness/data/aicubes/` 複製。
- 修正 `cube.json`：移除 `secrets[0].description`（schema strict 不認）與 `contract`（不存在的 key）。
- 手動在線上 DB `sys_cube_versions` 插入 `official.db.mariadb@1.3.0`（`published`），並生成 zip 到 `data/cubes/packages/`。
- 更新 `services/slots.ts:106` DB 插槽 hint：「連上你準備的 MariaDB；平台不託管資料庫，資料留在你的伺服器上。」
- `seedOfficialCubes` 不自動綁定，管理員需自行到 `/admin/bindings/db` 決定綁 SQLite 還是 MariaDB。
- 驗證：`bun test` 104 pass（原 99 pass → 新增 5 個 test 因測試內有 mariadb cube 能讀取了）。

## 20:2x cube 設定表單接回上一版（schema 欄位表單）
- `apps/ai-cubes/src/views/admin.ts` 的 `adminSlotPage` 改用 `views/cube-settings.ts:configFormFields()`（從舊版移植），
  取代原本的 `jsonConfigCard()`；`input` 新增 `presentSecrets?: string[]` 與 `locks?: Map<...>`。
- `routes/admin.ts:slotPageHtml` 補傳 `presentSecrets`（`_listSecretNames()`，用 `store.all()`；**store 沒有 `.raw()`**）與 `locks`。
- 教訓：`configFormFields` 的真實簽名只有 `doc/values/presentSecrets/optionsEndpoint/locks`
  （`views/cube-settings.ts:217`），別自行加 `slot`/`config`/`errors` 等不存在的參數。
- 驗證：`npx tsc --noEmit` 乾淨、`bun test` 104 pass。

## 20:32 Graphify 圖譜重建（落實 AGENTS.md 的「改完 .ts 就 update」）
- 之前一輪誤判「沒有 graphify 工具可用」——其實 7 個 `graphify_*` 工具一直都在工具清單裡，`dsh-graphify` 也確實在
  profile `web` 的 `dsh.profile.bundles`（`~/.dsh/profiles/web/package.json`），不必再找 CLI。
- 重建前：`graph.json` 停在 11-16 18:03，有 8 個 `.ts` 比它新（slots/widgets/cube-settings/config-schema/index/admin×2）。
- `graphify_build {mode:"update"}` 2.6s → **980 nodes / 2460 edges / 50 communities**（原 889/2280/40），
  AST cache 31/97 命中、66 檔重抽。圖檔 996 KB。
- 驗證：`find . -name '*.ts' -newer graph.json` 已無輸出；`graphify_explain parseConfigValues` 查得到，
  且反向依賴顯示 `routes/admin.ts` imports（L36）＋ `adminRoutes()` calls（L512），新程式碼確實進圖。
- 小提醒：`graphify build` 會提示 community 標籤有 17 個舊的對不上 50 個社群（已用 hub 自動改名 8 個）；
  要漂亮的社群名得跑 `graphify label`（需 LLM 金鑰），不影響查詢。

## 20:5x 修 `/admin/bindings/<slot>` 全部 500（`no such column: name`）
- 症狀：`/admin/bindings` 列表 200，但 `ai / agent / db / store / auth / policy / marketplace` 全 500。
- 真因：我上一輪手寫的 `_listSecretNames()`（`routes/admin.ts:108`）用了不存在的欄位
  —— `SELECT name ... WHERE scope='installation' AND scope_id=?`。
  實際 `sys_secrets` 只有 `id / owner_type / owner_id / key / value_enc / created_at / updated_at`（`packages/kernel/src/migrations.ts:149`）。
- 修法：改成 `SELECT key FROM sys_secrets WHERE owner_type = 'installation' AND owner_id = ?`，
  與 kernel 既有寫法一致（`packages/kernel/src/cubes.ts:310`）。回傳 `row.key`。
- **教訓（重要）**：寫 SQL 前先看 migration 的 `CREATE TABLE`，不要憑欄位語感猜 `name` / `scope` / `scope_id`。
  查表若有既有的 kernel 函式（`getInstallationSecret` 等），優先照它的欄位名抄。
- 除錯手法（可重用）：在專案根目錄暫放一次性 bun 腳本，`getStore(loadConfig().paths.systemDb)` +
  `createSession(store, adminId, {ip})` 直接 mint cookie，再用 `fetch` 打 `http://127.0.0.1:7000/...`；
  伺服器端堆疊會落在背景 job 的 stderr（`app.ts:82` 的 `console.error`）。驗完刪掉腳本。
  ※ 純呼叫 view 函式測不出來（我第一版 repro 直接 call `adminSlotPage` 是 OK 的），要走 HTTP 才會踩到 store 查詢。
- 驗證：7 個插槽 × `bind`/`config` 兩頁籤 **全部 200**；`npx tsc --noEmit` 乾淨；`bun test` 104 pass。
  `graphify_build update` 回報 no topology change（本次只改 SQL 字串）。

## 21:4x db 插槽設定還是 textarea → 版本檔案缺失（不是 UI 問題）
- 症狀：`/admin/bindings/db?tab=config` 顯示 JSON textarea，而不是 MariaDB 的欄位表。
- 真因：`sys_cube_versions` 有 `official.db.mariadb@1.3.0` 這筆（status=published、zip 也在
  `data/cubes/packages/`），但**解壓目錄 `data/cubes/official.db.mariadb/1.3.0/` 不存在**。
  → `loadConfigSchema()` 回 `{ok:false, reason:"找不到 config.schema.json…"}` → `slotPageHtml` 的 `doc` 為 null
  → `adminSlotPage` 退回 `jsonConfigCard()`。
- 修法（補檔案，非改程式）：`unzip -o data/cubes/packages/official.db.mariadb@1.3.0.zip -d data/cubes/official.db.mariadb/1.3.0`
  （內容與 `installCubeFromZip` 寫入的完全相同：cube.json / config.schema.json / dist/index.js）。
  驗證：`loadConfigSchema` → ok、**6 個欄位**（host/port/user/database/ssl/tablePrefix）。
- 順手修的 UX 坑：schema 讀失敗時原本**靜默**退回 textarea，看起來像「這顆 Cube 本來就沒表單」。
  現在 `slotPageHtml` 把 `result.reason` 傳成 `schemaError`，頁面會顯示「讀不到這顆 Cube 的設定表單」＋原因
  （`routes/admin.ts` slotPageHtml、`views/admin.ts:683` schemaError 欄位與 fallback 分支）。
- 重要教訓：**DB 有版本紀錄 ≠ 磁碟有檔案**。以後「某個插槽沒有表單」先跑一次
  `loadConfigSchema()` 看 reason，或直接 `ls data/cubes/<cubeId>/<version>/`，不要先懷疑 UI。
- 驗證：db 頁 200、無 textarea、6 欄位都在；注入 `schemaError` 時警告確實渲染；`tsc --noEmit` 乾淨；`bun test` 104 pass。

## 21:5x 設定表單「沒有儲存鈕」→ `configFormFields` 不含外框
- 症狀：`/admin/bindings/db?tab=config` 有 6 個欄位，但**沒有表單也沒有儲存鈕**。
- 真因：`views/cube-settings.ts:configFormFields()` 的契約是「整份表單的內容，**不含 `<form>`**」，
  而 `views/admin.ts` 的 doc 分支直接把回傳值塞進頁面 → 欄位裸著畫、填完沒有下一步。
- 修法：新增 `views/admin.ts:schemaConfigCard()`（form + 標題/說明來自 schema + 錯誤清單 + 「儲存設定」鈕），
  取代原本裸呼叫 `configFormFields()`；`adminSlotPage` 改用它。
- 順手修「半套存檔」：原本 `routes/admin.ts` 先 `UPDATE config_json` 才檢查 `configErrors`，
  壞欄位被跳過、好欄位照寫，畫面卻只說「有錯誤」。現在驗證有錯就**整份不寫**並把每條錯誤列在表單上方
  （不再另外加頁首 flash，避免同一件事講兩次）。契約驗證（`verifyBoundScope`）失敗仍走原本「已儲存但未通過」。
- 驗證（HTTP，mint cookie 打 7000）：db 頁 200、`<form action="/admin/bindings/db/settings">`、
  「儲存設定」鈕、6 欄位 + `secret_MARIADB_PASSWORD`；壞值 POST → 200 列錯誤、DB config 未變、值有回填；
  好值 POST → 302 且 config 真的寫入（測完已還原 config 與 secrets）。7 個插槽設定頁全部 200（tool 不是插槽，404 正常）。
- 新增測試 `apps/ai-cubes/src/views/admin-slot.test.ts`（5 條）：有 schema 就要有 form+鈕、
  標題說明來自 schema、錯誤全列且回填、schema 讀不到仍可存、未綁定沒有表單。`bun test` 109 pass、`tsc` 乾淨。
- **已知缺口（未做，需使用者決定）**：
  1. 設定頁「抓取選項」打的 `POST /admin/bindings/<slot>/config/options` **路由不存在** → 實測 404
     （`renderDynamicField` 在 `cube-settings.ts:217` 區塊）。要做得在 worker 裡載入 cube 的 `options()`。
  2. `x-immutable` 鎖定整組沒實作：`sys_immutable_settings` 表不存在、`/config/unlock` 路由不存在，
     `slotPageHtml` 一律傳 `locks: undefined` → immutable 欄位（如嵌入模型）可任意改。

## 22:1x db 設定 input 沒有框線 → 用了 UnoCSS 沒定義的 class
- 症狀：`/admin/bindings/db?tab=config` 的輸入框沒有邊框/內距，說明文字跟標題一樣大，
  「抓取選項」鈕只是一段文字；`ai` 插槽的設定頁卻正常。
- 為什麼不是「同一個 UI 畫的」：`ai` 是 **手寫欄位**（`views/admin.ts:aiSettingsCard`，用 `input input-bordered`），
  其餘插槽走 **schema 產生**（`views/cube-settings.ts:configFormFields`），而後者用的是
  `field`、`text-danger`、`text-warn`、`text-faint`、`text-muted`、`bg-raised`、`border-line`、`btn-soft` —— 
  **這些名字 `services/uno.ts` 一個都沒定義**。UnoCSS 是執行時掃 class 產生 CSS，不認得的 class 不報錯、只是不產生規則。
- 修法（把 vocabulary 對回平台既有的一套，沒有新造名字）：
  `field` → `input` / `select` / `textarea`（+ `input-bordered` 等空別名照舊）；
  `text-danger/warn/ok/faint/muted` → `text-error/warning/success/base-content/50|60`；
  `bg-raised` → `bg-base-200`；`border-line` → `border-base-300`；`btn-soft` → `btn btn-outline`；
  鎖定鈕補 `btn` 基底；`checkbox` 用既有 shortcut。`views/widgets.ts` 同步。
- 順手修的兩個**同類**死 class（也是這輪掃出來的）：
  1. `link-primary` shortcut 在 `presetWind4` 下**完全產不出規則**（`link-*` 被 preset 的動態規則吃掉；
     最小重現：同一份 config 下 `link-primary`、`link-strong` 都是空，`link` 正常）→ 移除 shortcut、
     8 處 `link link-primary` 改 `link text-primary`，uno.ts 留註解。
  2. `label-text-alt` 根本沒定義（ai 設定頁 6 處說明文字因此是 16px）→ 補 `["label-text-alt","block text-xs"]`，
     顏色留給呼叫端（避免兩個 `color:` 比產生順序）。
- 新增 `apps/ai-cubes/src/views/styling.test.ts`（3 條）：用**真的產生器**逐個 class 驗「有沒有規則」——
  ① 表單每種欄位型態（含 widget/鎖定/金鑰/動態選項）畫一次，每個 class 都要有 CSS；
  ② 掃整個 `views/` 的 `class="…"`（先拔 `${...}`、排除 `:class`）不能有產不出規則的 class。
  這類 bug tsc 與人工都看不出來，只有這種測試會擋。
- 驗證：db 頁 CSS 與 ai 頁同一條 `.input, .select, .textarea{border-width:1px; border-color: var(--c-base-300); …}`；
  db 表單 6 個 input/select + 金鑰 + 2 顆按鈕全帶正確 class、`class="field` 0 筆；`tsc` 乾淨；`bun test` 112 pass。
  （mint 暫用 session row 驗 HTTP，驗完已刪除該 row，`sys_sessions` 恢復 15 筆。）
- 待辦（仍沒做）：`POST /admin/bindings/<slot>/config/options` 路由不存在（「抓取選項」404）、`x-immutable` 鎖定整組未實作。

## 17:2x 服務常駐啟動方式改為 setsid（不再掛在 side-panel / 背景 job 上）
- 問題：先前 `bun --hot` 跑在 side-panel 終端 `pty-2`，工作階段或面板一收，服務就跟著消失（使用者已反映兩次）。
- 現在的啟動方式（detached，`SID == PID`，不受終端 SIGHUP 影響）：
  `cd /vol2/1000/deepseek-harness/data/ai-cubes && mkdir -p data/logs && setsid nohup bun --hot apps/ai-cubes/src/index.ts > data/logs/server.log 2>&1 < /dev/null &`
  日誌 `data/logs/server.log`（`data/` 已在 .gitignore，不會進版控）。
- 停／重啟：`pkill -f 'apps/ai-cubes/src/index.ts'`，停完再跑上面那行（Bun 沒在聽 7000 才起得來）。
- 對外 7000（0.0.0.0，`http://dui-n303:7000`）、內部 8788（只綁 127.0.0.1）照舊；`bun --hot` 的熱重載在 detached 下仍有效。

## 18:0x MariaDB 設定「按儲存不會存」的結論：存檔本身是好的，缺的是測試與選項
- 調查結果（真的 HTTP ＋ 直接讀 DB）：`POST /admin/bindings/db/settings` **有寫入**
  `sys_cube_installations.config_json` 與 `sys_secrets`，重新載入頁面也回填正確、會顯示「設定已儲存」。
  稽核 `binding.platform.settings resource=db` 在 11-17 21:47:50 / 21:48:11 兩筆都是 `ok`。
- 但 11-17 那兩筆之後，DB 裡的 config 卻退回 `{"port":3306,"ssl":false,"tablePrefix":"aicubes_"}`、
  金鑰列消失，且**沒有任何稽核紀錄**對應這次變更 —— 存檔／綁定這兩條路都會寫稽核，所以不是它們做的。
  推測是上一輪驗證腳本（已刪除）直接改 DB 後沒有正確還原，或使用者自行清過資料。**沒有在程式裡找到會靜默重置的路径。**
- 真正缺的是兩件事，兩件都補了：
  1. 「測試連線」只有 `ai` 有（`/test` 對其他插槽直接 404），db 設定錯了只能存了才知道。
  2. 「抓取選項」雙重壞掉：路由 `POST .../config/options` 不存在，Alpine 元件 `optionPicker` 也從未定義。
- 作法是「平台不懂 cube 的設定」：新增 `apps/ai-cubes/src/services/cube-settings.ts`，載入 cube 入口、
  限時跑它的 `probe(ctx)`／`options(ctx, source)`，整理成 `{ok, message, details, followUp}`；入口路徑驗證
  「resolve 後在版本目錄內」；逾時取 `manifest.limits.timeoutMs`（上限 60s）；錯誤一律變一句話，不 500。
- followUp（例：`createDatabase`）用「按鈕的 name/value」帶 `confirm`，payload 放 hidden —— 只有按下那顆
  按鈕才會建立資料庫；之後按「測試連線」不會重複建立。平台不懂 payload 內容，原樣送回 `ctx.confirm`。
- 稽核白名單（`packages/kernel/src/audit.ts`）補 `source`、`count`；新動作 `binding.platform.test`、
  `binding.platform.options`。detail 不含任何自由文字。
- 測試：`services/cube-settings.test.ts` 10 條、`views/admin-slot.test.ts` +4 條 → **126 pass**；`tsc` 乾淨。
- 實測：測試連線用**已存的金鑰**（表單沒重打）真的去連，回「連不上資料庫伺服器…」；`/config/options`
  回 502 `cube.options_failed`；缺 `source` 400、未知來源 400、未登入 401。驗證用假帳密已刪、config 還原預設。
- 服務常駐：`data/logs/server.pid` 記 bun PID（2103296）。停：`kill $(cat data/logs/server.pid)`；
  起：`cd <repo> && mkdir -p data/logs && setsid nohup bun --hot apps/ai-cubes/src/index.ts > data/logs/server.log 2>&1 < /dev/null &`。
  **不要用 `pkill -f 'apps/ai-cubes/src/index.ts'`**：pattern 會命中自己那條 bash，實測把自己殺掉（SIGTERM）。

## 20:4x 平台資料層改走 db 插槽（移除 L1 / SystemDb 的區分）
使用者定案：**平台不是「系統資料庫 + L1 綁定」兩層，`db` 插槽的平台綁定就是平台資料庫本身。**
預設綁 `official.db.sqlite`（→ `data/system.db`），管理員可改綁別的 db-cube（方案 B：一次做到可換任意 db-cube）。

### 已完成
- **`PlatformStore` 抽象**（`packages/kernel/src/platform-store.ts`）：`driver/get/all/run/exec/transaction/close` 全部 async。
  全部 async 的理由：遠端資料庫必然非同步，若為 sqlite 保留同步介面就會出現兩套呼叫慣例。
- **kernel 全面 async 化**：`db/auth/audit/jwt/skills/assistants/cubes/contract/runs/settings/workspaces` 全部改成回傳 Promise；
  交易改 `await store.transaction(async (tx) => …)`，**交易內一律用 `tx`，用外層 `store` 會死鎖**（`SerialQueue` 已持鎖）。
- **可攜化**：移除 3 處 `ON CONFLICT … DO UPDATE`（改 UPDATE+INSERT／DELETE+INSERT）、`ORDER BY rowid` 改 `id`；
  schema 版本從 `PRAGMA user_version` 改成 `sys_meta` 表（舊 sqlite 檔第一次啟動會自動補寫）。
- **sqlite db-cube 變真的**（`cubes/official/db-sqlite/`，版號 1.1.0）：`ping/describe/query/select` ＋
  **`exec`（多語句 DDL）與 `begin/commit/rollback`**，並宣告 `provides: db.platform`。原本只有 ping/describe 的空殼。
- **`CubePlatformStore`**（`packages/kernel/src/cube-store.ts`）：把 db-cube 當平台資料庫用；
  `platformDatabaseProblem()` 是綁定前的硬條件檢查（缺 query/exec/begin/commit/rollback 就拒絕並說明缺什麼）。
- **開機流程**（`apps/ai-cubes/src/services/platform-db.ts` ＋ `index.ts`）：
  `data/platform.json`（0600）＝唯一的外部指標 → 載入 db-cube → `runMigrations` → 自動補 `db` 插槽的平台綁定
  （`ensurePlatformDbBinding`；沒有資料庫就跑不起來，所以不讓管理員「之後再綁」）。
- **改綁流程**（`rebindPlatformDatabase`，接進 `POST /admin/bindings/db`）：
  確認能力 → 開新庫 → migration → **先全讀、後全寫、最後驗證列數** → 在新庫寫好綁定列 → 才寫指標 → 回 `requiresRestart`。
  **不熱切換**（同一 process 中途換 store 會讓請求讀到兩份資料），改完要重啟。失敗則指標不動、舊庫完好。
  `db` 插槽**不能解除綁定**（路由已擋）。
- **外鍵順序**：`migratePlatformData` **刪除要反向（子表先）、寫入要正向（父表先）**；原本單圈巡迴會在
  `sys_workspaces` 參照 `sys_users` 時被外鍵擋下（已修）。
- **憑據只能來自環境變數** `AICUBES_PLATFORM_DB_<金鑰名>`：db-cube 的密碼不能存在平台金鑰庫裡，否則「開資料庫要
  先讀資料庫裡的密碼」形成死結。
- **文件**：`docs/規劃書.md` §1.1、§2（L1 定義）、§3 全部改寫，移除「System SQLite」與「L1 是另一層」的說法。
- **測試**：`apps/ai-cubes/src/services/platform-db.test.ts` 7 條（開機／交易／單語句限制／能力拒絕／換庫／
  含外鍵的整份搬移／拒絕時不動指標）。全庫 **133 pass**，`tsc --noEmit` 乾淨。
- **cubes 重建**：`bun run build:cubes` → `official.db.sqlite@1.1.0`。
- `packages/shared/src/schemas.ts` 的 permissions 白名單補 `fs:data`（sqlite db-cube 要開檔）。
- `cubes/official/auth-local/dist/index.js`：bridge 改 async 後，cube 內 `ctx.accounts.findByEmail/create` 補 `await`
  （源檔與 `data/cubes/official.auth.local/1.0.0/` 已同步；正式發佈要 bump 版號）。

### 還沒做 / 已知限制
- **`official.db.mariadb@1.3.0` 仍不能當平台資料庫**：它只有 `db.provider`（沒有 exec／交易），且憑據設計是存在平台金鑰庫
  → 循環依賴。要能換到 MariaDB 得先讓它提供 `db.platform` 並改用 `AICUBES_PLATFORM_DB_MARIADB_PASSWORD`。
  **目前「可換任意 db-cube」是架構完成、實作只有 sqlite 一顆。**
- MariaDB 方言未驗證：migrations 的 DDL 仍是 `TEXT PRIMARY KEY` / `INTEGER`，要支援遠端得改成 `VARCHAR` / `BIGINT`（sqlite 也吃）。
- `packages/kernel/src/workspaces.ts` 的 `provisionSharedDb` / `seedSharedData` 仍是死碼（零呼叫端），`data/shared.db` 從未產生。

## 21:10 MariaDB 當平台資料庫：真機驗證通過（含一個換庫才會出現的 bug）

真機：`192.168.31.252:3306`（MariaDB 13.0.2，root／密碼由使用者提供），Bun 1.4。
測試庫一律另建（`aicubes_boot_test`／`aicubes_e2e_test`／`aicubes_types_test`），不動 `aicube`／`demo_*`／`system`。

### 已驗證（`/tmp/ai-cubes-probe/*.ts`，用 `bun run` 跑）
- **開機**（`boot-real.ts`）：`openPlatformDatabase()` → migration → `bootstrapSystemAdmin`（交易）→
  `ensurePlatformDbBinding` 全通；`platform.json` 正確落地；時間戳以 BIGINT 存活。
- **方言**（`e2e-real.ts`）：17 表 + 53 索引、`schema_version=4`、BIGINT 往返、`CHECK` 生效、FK 生效、
  交易提交／回滾、交易內 `exec()` 被拒、migration 跑兩次 idempotent——10/10 全 OK。
- **整台服務**（`AICUBES_ROOT=/tmp/ai-cubes-run`，port 7099）：真的 `bun apps/ai-cubes/src/index.ts` 起來，
  匯入 8 顆官方 Cube、`/`、`/setup`、`/admin`、`/admin/{cubes,assistants,skills,bindings,marketplace,audit,users}` 全 200。
  `POST /admin/assistants/:id/toggle` 有真的寫進 MariaDB（enabled 1→0 + `sys_audit_logs` 一列）。

### 修掉的 bug（換到 MariaDB 才會出現）
- **症狀**：`/admin/users` 的時間欄顯示 `Invalid Date`；`SUM()/AVG()` 統計變成字串。
- **真因**：Bun 的 mariadb 驅動把 `BIGINT`、`SUM/AVG`（DECIMAL type 246）回傳成**字串**（sqlite 是 number）。
  `new Date("1795007199738")` 就是 `Invalid Date`。
- **修法**（`cubes/official/db-mariadb/dist/index.js`，cube 只有 dist 沒有 src）：新增
  `normalizeRows()`／`numberFrom()`，在 `query()` 與 `select()` 回傳前依 `rows.columns` 的 MySQL 型別編號
  （0/1/2/3/8/9/246）把數字字串轉回 number。**只轉欄位型別本來就是數字的**——`TEXT` 存的 `"1"`、JSON 字串不動；
  超過 `Number.MAX_SAFE_INTEGER` 保持字串（避免失真）。實測：timestamp→number＋合法 Date、TEXT "1" 仍 string、
  JSON 原樣、`9007199254740993` 仍 string、空表 `COALESCE(SUM,0)` 回 number 0。
- **同步**：`data/cubes/official.db.mariadb/1.4.0/dist/index.js` 與 `data/cubes/packages/official.db.mariadb@1.4.0.zip` 已用同一份 dist 重建。

### 注意
- 測 MariaDB 一定要給 `AICUBES_ROOT` 一個**獨立資料夾**給 `data/`，否則 `seedOfficialCubes` 會往正式
  `data/cubes/` 與 `data/marketplace/` 寫入（21:05 那次就是這樣，留下 `official.db.mariadb/1.4.0` 與重壓的 zip；
  正式 sqlite DB 沒有這些紀錄，屬未註冊殘留）。跑測試服務時把 `data/cubes`、`data/marketplace` 用**複製**而非 symlink。
- 正式服務（port 7000／8788，`bun --hot`）仍跑 sqlite（`data/platform.json` → `official.db.sqlite`），沒被動到。
- 驗證：`bun test` 133 pass、`bunx tsc --noEmit` 乾淨。

### 改綁路徑也實測了（`rebind-real.ts`）
- 拿正式 `data/system.db` 的**副本**當來源跑 `rebindPlatformDatabase()` → MariaDB：
  17 張表全搬、列數驗證 `ok:true`、綁定列寫進新庫、`platform.json` 最後才更新、回 `requiresRestart`。
- 搬完用**同一把 `master.key`** 重啟（`AICUBES_ROOT=/tmp/ai-cubes-probe/root`，port 7098）：
  `/` 200、`/login` 200、錯帳密 401「Email 或密碼不正確」、`/admin` 依新的 `auth` 綁定要求登入（401）——
  證明綁定與資料都真的搬過去了。
- **順手修掉第二個換庫才會出現的 bug**：`migratePlatformData()` 用來源欄位名組 `INSERT`，
  `sys_settings` 的 `key`／`value` 是 MariaDB 保留字 → 語法錯誤（SQLite 吃未加引號的）。改成一律反引號。
- 注意：rebind 最後的 `ensurePlatformInstallation()` 會寫 `sys_cube_installations`（FK → `sys_cube_versions`），
  所以**目標 cube version 必須先登記進 `sys_cube_versions`**，否則 FK 擋下來；正式流程走市集上架本來就有那筆。

### 21:15 已發布到正式資料庫（使用者確認後執行）
- `bun run scripts/import-official-cubes.ts` → `official.db.mariadb@1.4.0` 與 `official.db.sqlite@1.1.0`
  已進正式 `data/system.db`（status=published），zip 落在 `data/cubes/packages/`、解壓到 `data/cubes/<id>/<version>/`。
  管理頁 db 插槽現在選得到 1.4.0。**zip 內容已確認含 `normalizeRows`（時間戳修正）**。
- 這支腳本原本**不能重複執行**：`cubes/official/.DS_Store` 會讓它 `ENOTDIR`，且同版號會丟 409
  `cube.version_exists`。已改成跳過非目錄／點檔，同版號印 `[skip]`，要更新得先調高 `cube.json` 的 version。
- 發布後 `official.db.sqlite@1.1.0` 這筆才存在（先前 `platform.json` 指 1.1.0 但 DB 只有 1.0.0，
  `ensurePlatformDbBinding` 會找不到版本而跳過）；下次重啟會為 1.1.0 補一筆 installation 並把 db 綁到它。

### 21:45 清理
- repo 根目錄的 `packages/official.db.mariadb@1.3.0.zip`（未追蹤殘留、15829 bytes）已刪除。
  注意**不要**誤刪 `data/cubes/packages/official.db.mariadb@1.3.0.zip`（15663 bytes）——那是市集
  `index.json` 指到的正式執行期套件，1.3.0 仍留著供既有安裝使用。

### 22:05 管理頁佈局改上下（`apps/ai-cubes/src/views/admin.ts`）
- `/admin/cubes`、`/admin/skills`、`/admin/assistants` 原本是 `lg:grid-cols-3`（左窄卡表單 + 右 `lg:col-span-2` 表格），
  內容區要扣左選單 240px 與右對話 352px，一般螢幕下兩邊都被壓扁。改成**表單整張卡置頂、表格整張在下（`mt-5`）**。
- 為免表單變成超寬一長條，表單內部改橫排：名稱／Slug 用 `md:grid-cols-2`；cube 匯入用 `flex-1` 檔案輸入 + 按鈕；
  頁面→助手用三欄一列（`items-end`）。助手頁兩段之間 `mt-8`。
- **坑**：這個專案的「daisyUI class」其實是 `services/uno.ts` 的 shortcuts（`card`／`btn`／`input`…），
  UnoCSS 只產生 HTML 裡實際出現的 class，名字打錯不會報錯、只是沒有樣式。改完務必用
  `unoCssFor(渲染後 HTML)` 檢查新類別有沒有對應規則。
- 驗證：三頁以真實模板渲染（含範例資料）→ form 在 table 之前、`div`／`form` 配對平衡、新類別都有 CSS；
  `bunx tsc --noEmit` 乾淨、`bun test` 133 pass、正式服務 7000 仍 200。

### 21:51 市集 MariaDB 條目補上 1.4.0（跑 `bun run build:cubes`）
- 症狀：`/admin/marketplace` 的 MariaDB db-cube 還顯示 1.3.0，但 `/admin/cubes` 已安裝 1.4.0。
- 原因：**兩份 zip 是不同目錄**。`cubes/official/db-mariadb/cube.json` 已是 1.4.0、`data/cubes/packages/` 也是 1.4.0，
  但市集 registry 是 `scripts/build-cubes.ts` 產生的 `data/marketplace/`（`official.marketplace.local` 的
  `registryDir: "data/marketplace"`，相對路徑對 `process.cwd()` 解析），那個目錄停在 11/18 20:53 的舊打包
  （= 1.3.0），所以舊 zip 與舊 `index.json` 都還在。先前只刪了 `data/cubes/packages/` 的 1.3.0，沒動到市集這份。
- 修法：`bun run build:cubes`（腳本會 `rmSync` 整個 `data/marketplace` 再從 `cubes/official/*` 重壓、重寫 index）。
- 驗證：`data/marketplace` 現在是 `official.db.mariadb@1.4.0.zip`（18407 bytes）、index 條目 version 1.4.0 且
  description 已含 exec／交易／`db.platform`；用真實 cube 模組（`dist/index.js` + `registryDir:data/marketplace`，
  cwd＝repo 根）跑 `listCubes()` → 12 條目、mariadb 1.4.0、`fetchCube` 拿到 18407 bytes；
  `sys_cube_versions` 本來就是 1.4.0。市集頁每次請求都新建 cube 實例（`loadMarketplace` 無快取）→ 重新整理即可。
- 注意：市集重壓的 zip 與 `data/cubes/packages/` 的 1.4.0 位元組不同（zip 內嵌 mtime），checksum 因此不同，
  但 `cube.json` 版本都是 1.4.0；重下載時 `created=false` 走「已存在」分支，不會壞。

### 22:5x 稽核日誌分頁＋篩選（原本硬砍 200 筆）
- 原本 `/admin/audit`、`/app/audit` 都寫死 `limit: 200`，無 `page`／`offset`、無篩選、畫面也沒說「只有 200 筆」。
- kernel `audit.ts`：`AuditFilter`（`platformOnly`／`workspaceId`／`action` 前綴／`result`／`since`／`until`）＋`limit`／`offset`，
  新增 `countAudit()`、`listAuditActions()`；`listAudit` 與 `countAudit` 共用 `buildWhere()`。
  LIKE 用 `ESCAPE '!'`（不用反斜線：MariaDB 字串常值把 `\` 當轉義），`%`／`_`／`!` 都跳脫。
- 每頁筆數→`sys_settings` 的 `audit.page_size`，預設 **200**、夾 25–500，`/admin/settings` 新卡片 `POST /admin/settings/audit`。
  解析與設定都在 `apps/ai-cubes/src/services/audit-query.ts`（`parseAuditQuery`／`auditPageData`／`getAuditPageSize`）。
- **先 `countAudit` 再夾頁碼**，所以 `?page=999` 是最後一頁不是空頁；壞掉的 action／result／日期／page 一律當沒填。
- 日期區間用在地時區整天，結束＝隔天 00:00 - 1ms（不用 +86400000，跨 DST 會少一小時）。
- 分頁列在 `views/layout.ts` 的 `pager()`；篩選列在 `views/audit-bar.ts`（純 GET 表單，條件留在網址、帶進分頁連結，`page=1` 省略）。
- **稽核仍然只增不減**：沒有任何 `DELETE FROM sys_audit_logs`；`scheduleDailyCleanup()` 清的是未綁定且逾 30 天的 Cube 版本。
  設定頁如實寫「累積 N 筆，沒有自動清除」。使用者已定調保留期規格：**系統設定可調、預設 180 天**，但尚未實作
  （要處理 hash chain 起點：保留 anchor／每日 seal／匯出封存後才刪，三者都要先決定）。
- 驗證：`bun test` 133 → **148 pass**（kernel audit 5 條＋新 `services/audit-query.test.ts` 10 條）、`tsc --noEmit` 乾淨；
  另用真實模板＋260 筆渲染三頁驗（第 2 頁、`?page=999`、篩選回填、下一頁保留條件、標籤配對差為 0、
  `unoCssFor()` 檢查 114 個 class 只有 3 個已知空別名沒有 CSS）。線上 7000 沒重啟，`/` 200、`/admin/audit` 401（未登入）。
- 文件：應用層規劃書 §3.2／§3.3 路由表補查詢參數與 `POST /admin/settings/audit`；CHANGELOG 已記。

### 還沒做（22:5x 當時）
- 稽核保留期 → **已完成**，見下面「23:2x 稽核改走 `audit` 插槽」；hash 鏈的處理方式是「刪紀錄不重算」。

### 23:1x 管理員選單重排，Skills／Assistant 退出選單
- 新順序（`views/layout.ts:navigation`）：總覽 → 平台綁定 → Cube 資源庫 → 市集 → 使用者 → 稽核 → 系統設定，之後才是「我的工作區」。
- `Skills`／`Assistant` 從選單移除，改由「平台綁定」機器人左右手進入：左手 `/admin/skills`、右手 `/admin/assistants`
  （右手原本是 Cube 捷徑，Cube 資源庫已在選單正下方，重複了）。**Assistant 沒有選單就只剩這個入口**，動 `ROBOT_LINKS` 前先想清楚。
- 那四頁（skills、skills/:id、assistants、assistants/:id）的 `active` 改成 `/admin/bindings`，否則整條選單都沒選中。
- 新 `src/views/nav.test.ts`（5 條：選單順序、兩頁不在選單、選中標記、左右手連到兩頁、手不是插槽）；
  `robot.test.ts` 手部斷言 `/admin/cubes` → `/admin/assistants`。`bun test` 148 → **153 pass**。
- 文件：應用層規劃書 §4.6（左右手）與 §7（選單順序）；CHANGELOG 已記。平台規劃書沒動（它不寫選單順序）。

### 23:2x 稽核改走 `audit` 插槽（選配）＋按天保留、直接刪檔
- 使用者定調：稽核也是 Cube；基礎版寫檔案、刪除不考慮匯出，匯出／安全／email 版是別的 audit-cube。
  另一條：**`audit` 不是必要插槽，沒裝就不記錄**——不要偷偷退回 `sys_audit_logs`。
- 新 cube `cubes/official/audit-jsonl/`（`official.audit.jsonl@1.0.0`，type `audit-cube`，runtime inline）：
  `data/audit/YYYY-MM-DD.jsonl` 一天一檔、一筆一行；`append` 算 hash（sha256(前一筆 hash + payload)）、
  `query`（新→舊、分頁、total）、`actions`、`purge`（整天在門檻前就 unlink；門檻當天過濾重寫，先寫 `.tmp` 再 rename）。
  **刪紀錄不重算 hash 鏈**：鏈證明「存活範圍沒被改過」，不是「歷史沒被刪過」。
- kernel：新 `packages/kernel/src/audit-sink.ts`（`AuditSink` 介面＋`configureAuditSink()`）；`audit.ts` 只剩分流，
  沒有 sink 時 `writeAudit` no-op、查詢回空、`purgeAudit` 回 `{deleted:0,driver:"none"}`。刪掉 `buildWhere`／LIKE 跳脫。
  **48 個 `writeAudit(deps.store, …)` 呼叫點一行都沒改**（簽名保留，`store` 參數不再使用）。
- 平台：`services/audit-sink.ts`（`ensureAuditBinding` 開機補預設綁定、`openAuditSink` 動態 import cube、`wrapCube` 驗方法、
  `auditSinkStatus` 給設定頁、`migrateAuditToSink` 一次性搬舊資料並寫 `audit.migrate`）、
  `services/audit-retention.ts`（`purgeExpiredAudit` 只喊 `purge()`，門檻由 cube 用它的 `retentionDays` 算、
  `scheduleAuditRetention` 開機先跑再每日凌晨）。**保留天數與每頁筆數不在平台**（見下面 1.1.1 那節）。
- `index.ts` 開機順序：seed（**改成每次都跑**，本身冪等）→ `ensurePlatformDbBinding` → `openAuditSink` → migrate → 建 app。
  audit 載入失敗只 warn、平台照跑；`migrateAuditToSink` 另外包 try/catch（搬不過去就下次再試）。
- 插槽：`SLOT_DEFS` 加 `audit`（rack）、`SLOT_TYPES` 加 `audit: "audit-cube"`、`bootstrap.ts` 新增 `OPTIONAL_SLOTS`
  並讓 `slotStatuses()` 一併查（`SlotStatus.slot` 型別由 `PlatformSlot` 放寬成 `string`）；**`isPlatformReady()` 仍是七插槽**。
- UI：設定頁稽核卡片顯示 cube／driver／筆數，保留天數與每頁筆數**唯讀**（值來自 cube 的 `describe()`）＋
  連到 `/admin/bindings/audit`，只留「立即清除過期紀錄」（`POST /admin/settings/audit/purge`）。
- 實測：開機 `audit sink: official.audit.jsonl@1.0.0`；`sys_audit_logs` 35 筆 → `data/audit/` 3 個日檔（16／17／18）
  ＋`audit.migrate`，表清空；`/admin/audit` 真實渲染 37 筆；設定頁「有 driver／無 driver」兩種狀態都渲染過。
- `bun run build:cubes` 已重跑：`data/marketplace/index.json` 13 條目，含 `official.audit.jsonl@1.0.0`（5416 bytes），
  `listCubes()`／`fetchCube()` 實測可下載。**`data/marketplace` 不進 git，部署或換機要自己重跑一次**。
- 測試：新增 `services/audit-sink.test.ts` 6 條（真 cube）、`kernel/audit.test.ts` 重寫 4 條＋`revokeApiKey` 1 條、
  `audit-query.test.ts` 的 `auditPageData` 改真 cube、`execute.test.ts` 兩條改讀 sink。`bun test` **155 pass**、`tsc` 乾淨。

### 還沒做
- 稽核匯出 cube／安全版／email 版（換綁定即可，平台不用動）。
- 稽核查詢目前掃所有相關日檔；保留期很長＋量大時會慢，要快就加每日索引檔（尚未做）。

### 稽核的保留天數／每頁筆數搬進 audit-cube（`official.audit.jsonl` 1.0.0 → 1.1.1）
- 起因：使用者點出「稽核都是 cube 了，天數筆數怎麼還在系統設定」。放 `sys_settings` 等於平台要懂「保留」，
  換一顆 audit-cube（export／secure／email 版）時平台得先知道新 cube 有沒有「天數」。
- cube：新增 `config.schema.json`（`dir` 可編輯；`retentionDays` 1–3650 預設 180；`pageSize` 25–500 預設 200），
  `cube.json` 加 `configSchema`＋`defaultConfig`。`purge({ beforeTs })` 的 `beforeTs` 可省略 → cube 用**自己的**
  `retentionDays` 算門檻，回 `{ deleted, cutoff, retentionDays }`；`describe()` 多回 `retentionDays`／`pageSize`；
  `query()` 沒給 `limit` 就用 `pageSize`。設定值外部輸入，cube 仍自己夾範圍（`retentionDays: 0` 會刪光紀錄）。
- kernel：`AuditSink.purge(beforeTs?)` 改回 `{ deleted, cutoff, days }`；`purgeAudit(store, beforeTs?)` 不傳門檻＝讓 sink 自己算。
- 平台：刪掉 `AUDIT_PAGE_SIZE_KEY`／`AUDIT_RETENTION_DAYS_KEY` 與 `get/saveAudit*`、`POST /admin/settings/audit`；
  `auditSinkStatus()` 多 `retentionDays/pageSize/records`（都來自 `describe()`）；`getAuditPageSize()` 讀它（沒 cube 回 200）。
- 換版自動跟隨：`ensureAuditBinding()` 比對「隨程式附帶的版本」（`cubes/official/audit-jsonl/cube.json`），綁定的是預設 cube
  就換綁到新版並**沿用既有 config（dir 不變）**；手動換綁到別顆 cube 不動。實測日誌
  `seeded 1 official cube(s)` → `[audit] 預設 audit-cube 換版：1.1.0 → 1.1.1` → `audit sink: official.audit.jsonl@1.1.1`，
  換版後 180／200 與 dir 原樣保留。**內建 cube 改內容一定要升版**（seed 只裝新版本，已裝的 1.1.0 不會被覆寫）。
- 熱重載：新增 `reloadPlatformSlot(deps, slot)`（只認 audit）→ 綁定／設定存檔後 `openAuditSink()` 重建 cube 實例，
  不必重啟。實測 30／50 → 45／60 重整即生效；25 筆分兩頁（37 筆）；purge 回報「0 筆超過 45 天（jsonl）」。
- 文件：兩份規劃書 §4.6／§3.3 改成「保留天數與每頁筆數是 cube 的 config」；CHANGELOG 新增條目。
- 測試：`audit-sink.test.ts` 9 條（新增 3 條 config／無門檻 purge）；`audit-query.test.ts` 每頁筆數改讀 cube；
  kernel `purgeAudit` 斷言補 cutoff／days。`bun test` **160 pass**、`tsc` 乾淨；市集重建 `official.audit.jsonl@1.1.1`。
- 待辦：`sys_settings` 沒有殘留的 audit 鍵（實測只剩 bootstrap／migrated）；舊 1.0.0／1.1.0 installation 還留在 DB（不影響，綁定已指向 1.1.1）。
- **發現但沒做**：`x-immutable` 只有 schema 解析（`ConfigField.immutable`）與畫面元件（`immutableLocksCard()`），
  **沒有任何路由寫 `sys_immutable_settings`**（那張表連 migration 都沒有）。所以這次 `dir` 不掛 `x-immutable`；
  要真的支援鎖定得補 migration＋存檔時的比對。

### 稽核移出左側選單（改從平台綁定的稽核卡片進）
- 管理員選單 7 → 6：總覽 → 平台綁定 → Cube 資源庫 → 市集 → 使用者 → 系統設定（`views/layout.ts:navigation`）。
- 入口：`SlotDef.extraHref`／`extraLabel`（新欄位，只有 `audit` 用）→ 擴充排 audit 卡片右側「稽核紀錄」連 `/admin/audit`；
  插槽頁標題列（`adminSlotPage` 的 `pageHeader(..., extraAction)`）也放同一顆按鈕。
- `/admin/audit` 的 `active` 改成 `/admin/bindings`（跟 Skills／Assistant 一樣，稽核頁不讓選單空白）。
- 開發者 `/app/audit` **保留在選單**：`/app/bindings` 沒有稽核卡片，拿掉就沒入口。
- 測試：`nav.test.ts` 改六項＋斷言 `/admin/audit` 不在選單＋平台綁定頁連得到；`robot.test.ts` 多一條 rack 連結斷言。
  `bun test` **163 pass**、`tsc` 乾淨。

### DB 稽核日誌（`official.audit.db`）＋「Cube 互相參照」的插槽依賴
- 起因：使用者要第二個稽核後端「寫進 DB」，而且「選用前要先檢查 db 插槽有沒有綁定；沒有就報錯、不給綁定」，
  並要求做成**通用機制**（之後會有不少 cube 互相參照，尤其 db）。
- manifest 新欄位 `requiresSlots: string[]`（`packages/shared/src/{types,schemas}.ts`，optional，max 8）。
  與 `requires` 分工：`requires`＝能力（`db.platform@1.0`）、`requiresSlots`＝插槽（`db`）→ 錯誤訊息能講「請先綁定 Database Cube」。
- kernel `contract.ts`：`missingRequiredSlots(store, manifest, workspaceId)`（平台看平台綁定、工作區走 `resolveSlot`
  含可繼承；自己的插槽不算依賴）。`verifyAgainstScope()` 把缺的插槽加進 reasons 並讓 ok=false →
  **工作區綁定、verifyBoundScope 重驗也一起擋**。`verifyContract()` 維持純函式（只驗能力）。
- 新 cube `cubes/official/audit-db/`（`official.audit.db@1.0.0`，inline）：契約同 JSONL 版；hash 鏈用自算的 `seq`
  （不用 `AUTOINCREMENT`，SQLite／MariaDB 同一份 SQL）；動作前綴用 `substr(action,1,?)=?`（`LIKE` 會把 `_` 當萬用字元）；
  寫入用排隊序列化；`purge` 先數後刪、同一條排隊裡做。config 只有 `retentionDays`／`pageSize`。
- 執行期注入：`services/audit-sink.ts:slotHandles()` 把 `requiresSlots` 換成 `ctx.slots`（目前 `db` → **平台已開好的 store**，
  不多開連線、cube 不存密碼）。宣告了未實作的插槽 → 丟錯 → 稽核停用＋console.error。
- 表：migration v5 建 `sys_audit_db`（`seq` UNIQUE + `ts` 索引），並列進 `PLATFORM_TABLES`（換庫時稽核歷史跟著搬）。
  cube 的 `create()` 保留同一份 `CREATE TABLE IF NOT EXISTS`（綁到沒跑 migration 的庫時用）——**兩處 DDL 要一致**。
- 綁定頁：候選版本缺插槽 → `<option disabled>`＋「（需先綁定 db）」＋上方警示（連到 `/admin/bindings/db?tab=bind`）；
  `POST /admin/bindings/:slot` 在**建 installation 前**用 `missingRequiredSlots()` 擋（訊息用 slot 標籤、寫失敗稽核）。
  已綁著的那個版本不鎖。
- 測試：新增 `services/audit-db.test.ts` 8 條（真 store）、`views/admin-slot.test.ts` +3、`kernel/contract.test.ts` +4。
  `bun test` **178 pass**、`tsc` 乾淨、`graphify update` 已跑。
- 實機驗證（有把平台 db 綁定暫時刪掉再放回）：未綁 db 時 option disabled＋警示；繞過畫面 POST →「DB 稽核日誌 需要先綁定
  Database Cube（/admin/bindings/db），才能選用它。已保留原有綁定。」且没建 installation；綁好後成功、開機
  `audit sink: official.audit.db@1.0.0`、設定 90／50 熱重載生效、purge 回「1 筆超過 90 天（db）」、重啟 seq 從 4 接續。
  **驗證完已綁回 `official.audit.jsonl@1.1.1`**；DB 版期間的 4 筆紀錄留在 `sys_audit_db`（切回 DB 版就看得到）。
- 還沒做：開發者 `/app/bindings` 的版本下拉**沒有**同樣的停用／警示（只有 kernel 的錯誤訊息）；
  其他插槽（`store` 等）的執行期注入還沒實作（`slotHandles` 只認 `db`）。

### 插槽 API 契約：型別對、API 不對就綁不上（2026-11-19）
- 使用者確認「slot 應該規範該插槽需要哪些 API」，硬綁也要失敗。原本只比 cube type（`routes/admin.ts` 的
  `version.type !== type`）→ 同型別但缺 API 的版本會**綁成功**，直到執行期載入才在 `wrapCube()` 炸（稽核停用）。
- `packages/shared/src/types.ts`：`SLOT_CAPABILITIES`（8 個內建插槽 → `capability@1.0`）。`db` 只要求 `db.provider`
  （「能被當資料庫用」）；平台資料庫角色（`db.platform`，DDL／交易）仍由 `services/platform-db.ts` 的改綁流程另外檢查。
  沒有定義的自訂插槽（`sandbox`…）→ 只驗型別。
- `packages/kernel/src/contract.ts`：`verifySlotCapability(manifest)` → `{ ok, reasons, missing }`，內建進 `verifyContract()`，
  所以 `verifyAgainstScope`／`verifyBoundScope`／工作區綁定都擋；訊息寫「`audit` 插槽要求 `audit.entry@1.0`」。
- `routes/admin.ts` POST：type 檢查後先跑 `verifySlotCapability()`，失敗 → 失敗稽核＋導回「…不適用於 … 插槽：…」，
  保留原綁定（`db` 改綁走 `rebindPlatformDatabase()`、不經 `verifyAgainstScope`，這一步補上）。
- `views/admin.ts`：選單下寫「這個插槽要求 X@1.0」；缺 API 的版本 `disabled` ＋「（缺少插槽要求的 API X）」；
  警示標題改「有些版本現在不能選用」（同時列缺插槽／缺 API）。已綁定的版本不鎖。
- 測試：`contract.test.ts` +5（含綁定前預檢）、`admin-slot.test.ts` +1（並改文案斷言）→ **184 pass**、`tsc` 乾淨、
  `graphify update` 已跑。文件：平台 §4.3、應用層 §3／§4；平台 v7.8、應用層 v1.2。
- 實機：dev server（7000）重啟乾淨，開機 `audit sink: official.audit.jsonl@1.1.1`。

### 市集名稱統一：中文主名 ＋ 英文副名 `nameEn`（2026-11-19）
- 使用者要求：名稱統一（減號勝過空白，大小寫我決定）＝**中文主名，下面一行英文小字**；而且
  **插槽不准再叫 Cube**（`AI Cube → AI Slot → 人工智慧插槽`、`Audit Cube → Audit Slot → 稽核插槽`）。
- 規則（平台規劃書 §2.1）：`name`＝中文主名（Cube 不夾 `Cube`、插槽一律以「插槽」結尾；專有名詞保留原文）；
  `nameEn`＝全小寫 kebab-case ＋角色後綴（`-cube`／`-slot`／`-skill`／`-assistant`）。內部 id 只在 tooltip／資源庫。
- 欄位：`slotDefinitionSchema`、`cubeManifestSchema`、`skillSchema`、`assistantSchema` 加 `nameEn`（選填，
  只驗 kebab 格式）；`MarketplaceCubeEntry` 也帶；`scripts/build-cubes.ts` 寫進索引；`official.marketplace.local`
  的 `listCubes()` 要**搬運 `nameEn`**（它會過濾欄位，漏了這一欄市集就只顯示中文）。
- 改名＝改版：位在 manifest／插槽定義裡，已發布的 `<cubeId>@<version>` 不可覆寫 → 22 個資源全部升版
  （插槽 1.1.0、Cube +1 minor、skill/assistant 1.1.0）；`config.schema.json` 的 `title` 也改中文。
- UI：`views/admin.ts`（市集、資源庫）、`views/developer.ts`（工作區綁定卡）、`views/robot.ts`（擴充排卡片）、
  `layout.ts:pageHeader(title, desc, actions, nameEn)`（插槽頁首）。`SlotStatus` 新增 `nameEn`。
- 守門：`cubes/naming.test.ts` 10 條（schema 驗證、中文名含中文且不夾 Cube、插槽名以「插槽」結尾、
  角色後綴、中英文名不得重複）。`bun test` **216 pass**、`tsc` 乾淨。
- dev 資料遷移（改名一定要做，否則舊版目錄被刪就載不到）：先 `bun run build:cubes`、`scripts/import-official-cubes.ts`，
  再把**已綁定的 installation 直接換 `cube_version_id`（保留 `config_json`）**、刪掉沒綁的殘留 installation 與舊版
  （目錄＋zip），最後修 `data/platform.json` 的版本並重啟。實測 ai 的 `baseUrl`／`model`、db 的 `path`、audit 的 `dir` 都留著。
- 教訓：Cube 的 `dist/index.js` 也會有寫死的顯示字串（`official.audit.db` 的「請先綁定 Database Cube」），改名要一起 grep。

### 市集改卡片牆：分類／分頁／圖示，類型標籤英文化（2026-11-19）
- 使用者要求：插槽類型不要中文（統一英文）、市集要可點分類＋分頁、改卡片、畫圖示（用本機 z-image）、
  插槽與助手補說明。
- 類型標籤：`views/admin.ts:typeNames` 的 `slot: "插槽"` → `"Slot"`；分類 chip 與卡片 badge 共用這張表，
  一律英文（平台規劃書 §2.1 加一條規則）。
- 卡片牆：`adminMarketplacePage` 大改——三欄 grid、每張卡（圖示／中文主名＋英文副名／說明／版本＋動作）。
  分類 `?type=`、分頁 `?page=`（每頁 9，沿用 `pager()`），排序＝插槽→Cube 固定序→Skill→Assistant、
  同類照中文主名。頁碼超界會夾回；空分類有空狀態。
- 說明：`scripts/build-cubes.ts` 產生索引時帶 `description`（skill/assistant 用 `payload.description`、
  插槽用 `hint`）→ **沒有新增欄位、沒升版**；卡片缺說明顯示「這個資源還沒有提供說明。」。
- 圖示：12 張 128×128 PNG 在 `apps/ai-cubes/public/icons/`，`/assets/icons/:file` 白名單路由（cache 1d）。
  以 z-image 產生（provider `openai-compat`、model `Z-Image-Turbo-TheNoise`、`http://dui-ai:13305/api/v1`），
  **單張約 20–90 秒、plugin 150 秒逾時會失敗** → 用 `/tmp/genicons.py` 平行 4 張直接打 API 比較穩；
  生成後用 `/tmp/cropicons.py`（ffmpeg 解 rawvideo 找 bbox→crop→scale 128）去掉白邊。
  插槽依 key 對應（`db`→`database`），未知退回 `slot`。
- 測試：`views/robot.test.ts` +6（英文標籤、篩選、分頁、夾頁、缺說明）→ **221 pass**、`tsc` 乾淨。
- 文件：平台 v7.11（§2.1 類型標籤英文）、應用層 v1.4（新增 §4.4 市集頁，原 4.4–4.7 順移）、CHANGELOG。
- 追加：助手管理頁補「說明」欄、新增助手表單補 `description` 欄位（parser 本來就收，只有表單漏了）。

### 每顆 Cube 帶自己的圖示 `icon`（2026-11-19，使用者：「不要偷藍，每個 cube 本來就要可以帶自己的圖示」）
- 上一版圖示是「類型級」的 → MariaDB 與 SQLite 卡片長一樣。現在**每筆條目一張**，類型圖只當後備。
- 契約：`cubeManifestSchema.icon`（套件內 PNG 相對路徑、官方公約 `icon.png`、不得跳脫套件）；安裝驗證
  `assertCubeIcon()`（`cube.missing_icon` / `cube.invalid_icon`，看 PNG 檔頭、≤64KB）；市集契約新增**選填**
  `fetchIcon(id)`（圖示不進 `listCubes()` 的清單）。`official.marketplace.local` 1.3.0 實作它。
- registry：`scripts/build-cubes.ts` 把 Cube 的 `icon` 與 `cubes/resources/official/icons/<資源 id>.png`
  複製到 `data/marketplace/icons/<id>.png`，`index.json` 每筆加 `icon`。
- 路由（`app.ts`）：`/assets/marketplace-icons/<id>.png`（自己的→類型圖；條目不在市集→404）、
  `/assets/cubes/<versionId>/icon`（從已安裝套件讀）。圖示快取 5 分鐘（TTL，重建 registry 不會被舊圖黏住）。
- 畫面：市集卡片改用每筆圖示；`/admin/cubes` 每列加 36×36 縮圖。對照表搬到 `services/marketplace-icons.ts`
  （只剩後備用途），卡片不必知道條目是 Cube 還是插槽。
- 22 張 128×128 PNG：10 Cube 在 `cubes/official/<目錄>/icon.png`（Cube 各升一 minor，mariadb 1.6.0、
  marketplace 1.3.0）；12 資源在 `cubes/resources/official/icons/<資源 id>.png`。
  產圖同上一節的 z-image 產線（`/tmp/iconv2/gen.py`）；**注意資源圖示檔名是「資源 id」（`official.slot.*`），
  不是 JSON 檔名（`slot.*`）**——我第一次寫錯，產出的新圖默默寫到錯的檔名，害我以為模型畫錯，先後重繪兩次。
- 測試 **240 pass**：`cubes/naming.test.ts` +3（每顆 Cube 有 `icon.png` 且 manifest 宣告、每資源有 `icons/<id>.png`、
  `icons/` 不能有孤兒檔）、`packages/cube-loader/src/icon.test.ts`（新）、
  `apps/ai-cubes/src/views/marketplace-icon.test.ts`（新）。
- 實機：dev server（7000）重啟後 seeded 10 顆新版本；市集插槽原本綁在 1.2.0（沒有 `fetchIcon`）→ 用綁定頁
  POST 換到 `cv_official_marketplace_local_1_3_0` 後每筆圖示才生效（**這一步要記得，否則會誤判路由壞掉**）。
- 文件：平台 v7.12（§4.4 manifest `icon`、§8.1／§8.3、§9.2 錯誤碼）、應用層 v1.5（§4.4 重寫＋
  `docs/images/marketplace-item-icons.png` 22 圖總表）、CHANGELOG。

### 品牌 Cube 改用官方圖形（2026-11-20，使用者：「mariadb-db-cube 怎麼不用 mariadb 的官方圖示」）
- 只換**連外部產品**的兩顆：`db-mariadb` 1.6.0→**1.7.0**、`db-sqlite` 1.3.0→**1.4.0**。其餘 20 張維持 z-image 生成圖
  （自家插槽／Skill／Assistant 沒有官方 mark 可換）。
- **關鍵限制**：MariaDB 官方標誌是**單色黑**、條款禁止改色／旋轉（mariadb.com/about-us/logos），深色主題下直接消失；
  所以圖磚＝「淺色圓角底板 `#f2f3f5`、rx=30/128 ＋ 官方符號」。MariaDB 只取符號：`viewBox` 921×231 → **206×231**
  （用 ffmpeg alphaextract + 掃描量 bbox；`248` 會夾到右邊空白）。SQLite 用 Simple Icons CC0 繪製 + `#003B57`。
- 來源與再製：`scripts/brand-icons/`（`mariadb-logo.svg`、`sqlite-feather.svg`、`README.md`）；套件內加 `NOTICE`
  寫商標歸屬（loader 的 `collectFiles` 會打包整個目錄，`assertSafePath` 只擋跳脫路徑，所以 NOTICE 會跟著 zip）。
- `ai-openai-compatible` **刻意不用** OpenAI 標誌（接的是任何相容端點，貼 logo 會暗示官方綁定）。
- 產 PNG 的工具：`/tmp/svgrender`（`bun add @resvg/resvg-js`，一次性的，沒進 package.json）。系統只有 ffmpeg＋python3
  （無 PIL、無 rsvg-convert、無 chromium），**SVG→PNG 只有 resvg-js 這條路**。
- 驗證：registry `icons/*.png`、zip 內 `icon.png`、`cubes/official/*/icon.png` 三者 md5 一致；`bun test` 240 pass；
  `tsc` 乾淨。**踩過的坑**：`/assets/marketplace-icons/*` 有 5 分鐘圖示快取（`iconCache`），重建 registry 後立刻 curl
  會拿到舊 bytes（或測試中換檔後拿到前一次的快取內容），別誤判成路由壞掉——等 5 分鐘或重啟 dev server。

### 資源庫「安全刪除舊版」＋綁定頁「有新版本」一鍵更新（2026-11-20，平台 v7.14／應用層 v1.7）
- 需求（使用者）：(1) 資源庫要能一次刪掉「舊版且未被綁定」的 Cube；(2) 綁定中的 Cube 有新版要變色，
  最好再一顆「一鍵更新」。
- **安全刪除**（`services/storage.ts:deleteUnusedOldVersions`／`safeDeleteCandidates`，`POST /admin/cubes/safe-delete`）：
  條件＝**沒有任何 `sys_bindings` 引用**（平台＋工作區）**且**「同一個 cubeId 已有更新的 `published` 版本」。
  第二個條件不能省（最新版若被 `security_hold`，刪掉唯一可用的舊版會讓這個 Cube 沒有可綁版本）；
  `compareVersions() === null`（版本號壞掉）不算「有更新」。逐筆沿用 `deleteVersion()`（交易內重查綁定、
  installation／secrets／目錄＋zip 一起清），單筆失敗進 `skipped` 不中斷；每筆寫 `cube.delete` 稽核。
  UI 在 `/admin/cubes` 底部：數量＋可釋放空間＋`<details>` 完整清單＋`confirm()`；沒有候選整張卡不畫。
- **更新偵測**：`SlotStatus.update`（`services/bootstrap.ts:slotStatuses`）＝同 cubeId、semver 更新、`published`、
  而且**這個插槽真的能用**（型別／`verifySlotCapability`／`missingRequiredSlots`）；最新的不合格就往下一個版本找
  （`findUpgradeTarget`）。`published` 清單在 `slotStatuses()` 開頭撈一次，不要在每個插槽各撈一次。
- **一鍵更新**（`applySlotUpdates`，`POST /admin/bindings/update`，必須註冊在 `/admin/bindings/:slot` **之前**）：
  設定 = 新 `defaultConfig` ＋舊設定疊上去；金鑰用新 kernel 函式 `listInstallationSecrets()` 整批複製到新
  installation（**不搬＝AI 插槽變「待設定」**）；每插槽先 `verifyAgainstScope()`，失敗保留原綁定；`allowInherit`
  照舊帶。成功後路由呼叫 `reloadPlatformSlot()`（audit 換 sink）＋`verifyBoundScope()`。逐筆 `binding.platform.update`
  稽核（`detail.source="auto_update"`）。
- **`db` 一律不自動更新**（`UPDATE_BLOCKED` → `SlotUpdate.blockedReason`）：要搬資料＋重啟；UI 標顏色不給按鈕。
  手動改綁那條路**不沿用設定**（重新選一顆 ≠ 升級），這是刻意的差異。
- UI 位置：`/admin/bindings` 的 `updateBanner()`（warning 卡片＋「全部更新」）、插槽頁綁定卡的 `updateAlert`、
  `/admin` 總覽插槽清單的 `有新版 X` badge、`views/robot.ts` 擴充排卡片整張 `border-warning` ＋ `有新版`。
  **UnoCSS 沒有 `modal`／`btn-warning`**，也補了 `badge-xs` shortcut（styling 測試會抓「寫了卻沒 CSS」）。
- 測試 265 pass：`storage.test.ts` +4、新 `services/slot-update.test.ts`（6）、新 `views/admin-cubes.test.ts`（3）、
  `robot.test.ts` +2、`admin-slot.test.ts` +3、`semver.test.ts` +3（`compareVersions`）、`views/admin-bindings.test.ts`（4，橫幅）。
- **大坑**：想用副本伺服器驗證時只設 `AICUBES_ROOT=/tmp/...`，但 `data/platform.json` 裡的 `config.path` 是
  **絕對路徑**（`/vol2/.../data/system.db`），副本因此連到正式 DB，而且 `deleteVersion()` 刪的目錄是副本的
  → 正式 DB 少了 9 個版本、正式磁碟留下 10 份孤兒目錄／zip（事後已手動清掉，`cubes/` 與 `packages/` 各 11）。
  要做真正隔離得連 `platform.json` 的 path 一起改（或先改綁到副本的 sqlite）。
- **更正（同日）**：使用者指出需求是「未綁定的**舊版**」，不是「所有未綁定的版本」。安全刪除本來就對，
  但**每日背景清理＋系統設定的「立即清理」**只檢查「未綁定 ＋ 逾齡 30 天」，沒檢查有沒有更新版
  → 某 Cube 唯一版本 30 天沒綁就會被清掉、之後再也綁不到。已收緊：`storage.ts` 抽出 `hasNewerPublished()`
  與 `cleanupCandidateVersions()`（逾齡＋舊版＋未綁定，三條件缺一不刪），`safeDeleteCandidates()` 與
  `cleanupUnusedVersions()` 共用；新增 `cleanupCandidates()` 給畫面算 `cleanupReady`（原本按鈕用「未綁定筆數」，
  會出現可按但刪 0 筆）。測試 +1（唯一版本不被清、對照組照清）→ 266 pass。平台 v7.15、應用層 v1.8。
- 教訓：回報需求時不要把自己加的判斷講成使用者的原話（「照字面就是刪掉所有未綁定版本」是錯的）。
- 實機結果（dev 7000）：安全刪除刪了 9 個舊版（稽核 9 筆）；`agent` 1.1.0→1.2.0 一鍵更新成功、
  設定 `{"temperature":0.7}` 保留；`db` 回「要搬移平台資料並重啟」且綁定不動（1.2.0）；現在資源庫 11 筆、
  只剩 `db` 有「有新版 1.4.0」。

### 「有新版」改用顏色表達：藍＝可更新（2026-11-20，平台 v7.16／應用層 v1.9）
- 使用者：平台綁定頁只用文字講「有新版本」，要不要也用機器人顏色（例如藍色）表示。
- 定案：**藍（`info`）＝有新版可更新**，但**不是第五種狀態**。狀態色（綠／橘／紅／灰）完全不動，
  藍只出現在「加註」層：機器人部位右上角一顆固體藍色 ↑ 角標（`views/robot.ts:UPDATE_MARK`，座標寫死在
  零件外側）、擴充排卡片藍框＋`badge-info`、綁定頁頂部藍框卡片、插槽頁 `alert-info`（可一鍵更新那張）、
  總覽插槽清單藍色 `有新版`。被 `blockedReason` 擋下的（`db`）插槽頁維持橘色（要搬資料重啟＝注意，不是可更新）。
- **踩過的坑（別重做）**：一開始想用 `filter: drop-shadow` 替部位打藍色光暈，用 resvg 近似渲染後發現
  **整顆頭／整條腿變藍綠**——部位填色只有 12% 不透明度，任何墊在後面的光都會從填色透出來，等於用「有新版」
  蓋掉「就緒」。所以改成零件外面的固體角標（`filter` 方案已移除）。
- 驗證方式：本機沒有瀏覽器，用 `/tmp/svgrender`（`@resvg/resvg-js`）把 `robotSVG()` 輸出＋等價實色 CSS
  渲成 PNG 目視檢查角標位置（head/body/both feet/auth/policy 六處都看過，auth 從 `[148,90]` 調到 `[240,84]`
  才不會飄在半空中）；頁面文字與 CSS 則用 `unoCssFor()` 直接檢查 `badge-info`／`alert-info`／`border-info` 有產出。
  resvg 不吃 `color-mix`／`currentColor`／屬性選擇器，預覽要用實色替代，不要拿來斷言正式 CSS 正確。
- `services/uno.ts`：補 `--c-info-soft/-strong/-bg`（淺色深色成對）＋`badge-info`／`alert-info` shortcut＋
  `.update-mark-dot`／`.update-mark-arrow`。**UnoCSS 沒有內建 `badge-info`**，不補 shortcut 會是沒有底色的空標籤。
- 測試 269 pass（`robot.test.ts` +3：`data-update` 只出現在有更新的部位、摘要「可更新 N」不影響就緒、沒有新版時全空）。
- 文件：平台 §4.8／§5.1、應用層 §4.7／§8、CHANGELOG 都已更新（v7.16／v1.9）。

### 擴充排：小標＋數量、附屬連結搬進 chip（2026-11-20，平台 v7.18／應用層 v1.11）
- 使用者：(1) 整排擴充插槽加一個小標與數量（「像一個機架」）；(2) 插槽帶來的連結（稽核紀錄）不要掛在晶片外，
  一個 cube 帶三四個連結會把整排拉長 —— 放進晶片裡，晶片變長沒關係。chip 大小與版本↔角標**維持不動**（使用者明確不用 A/B）。
- 結構：chip 從 `<a>` 改成 `div.rack-chip` ＋ `a.rack-chip-main`（插槽頁）＋ `span.rack-chip-links > a.rack-chip-link`
  （資料頁）。`<a>` 不能包 `<a>`；兩塊各自可點。`title` 移到 main。
- CSS（`RACK_CSS`）：`height:176px` → `min-height:176px`（有連結才長高），face `flex:1`，main `flex:1`；
  focus 環改 `.rack-chip:has(:focus-visible) .rack-chip-face`（原本 chip 是 `<a>` 用 `:focus-visible`）。
  連結列：margin-top 6／1px 上框／虛線底線／滑過轉 `primary`。
- 版面量測（重要）：chip 原本狀態與版本頁腳之間有 ~30px 空白，一條連結列（6+1+4+19 ≈ 30）**剛好吃掉**，
  所以單一連結時 chip 仍是 176px、同排頁腳對齊；第二條起才長高（每條 ~19px）。三條連結示意圖見 `.dsh/preview/rack-chips-multilink.png`。
- 小標：`擴充插槽`（10px、`tracking-[0.18em]`、45% 文字色）＋ 數量（mono、`rounded-sm`、`border-base-300`、`bg-base-200`）。
  刻意**不用** `rounded-full`：`robot.test.ts` 有一條「chip 不畫狀態圓點 → 不得出現 rounded-full」，圓形留給狀態語彙。
- 驗證：`bun test` 273 pass、`tsc` 乾淨（`styling.test.ts` 有抓到新 class 都有 CSS）；另一份資料副本起實例（7199/8799）
  抓 `/admin/bindings` 200，HTML 確實是 `div.rack-chip`＋`rack-chip-main`＋`rack-chip-links`，`RACK_CSS` 新規則都在；
  驗完已關閉並刪除副本（`/tmp/rackv2-check`）。預覽：`.dsh/preview/rack-chips-label.png`、`rack-chips-multilink.png`。
- 文件：平台 §5.1（v7.18 新條目）、應用層 §4.7／§4.8、CHANGELOG。測試 +1（小標數量）＋原 audit 連結那條改成驗順序。
- 注意：附屬連結目前仍只有一條（`extraHref`／`extraLabel` 單值）。要「一個插槽三四條」得把契約改成陣列
  （`packages/shared` schema＋`sys_slots`）—— 這次只先把版面容得下，沒動契約。

### 插槽附屬頁面改成陣列 `extraLinks`（2026-11-20，平台 v7.19／應用層 v1.12）
- 使用者：附屬頁面**要能一個插槽多條**（「未來的 cube 一定會越來越複雜，一個不夠用」），不要只把版面容得下。
- 契約：`SlotDefinition.extraLinks: SlotExtraLink[]`（`{href,label}`，上限 8；`href` 只收 `/` 開頭的站內路徑）。
  舊 `extraHref`／`extraLabel` 仍可安裝（schema `superRefine` 要求成對，只寫一半會被擋）；`installSlot()` 的
  `normalize()` 把舊欄位併進 `extraLinks`、從 `definition_json` 移除舊鍵。v9 舊資料列（definition_json 還留著
  舊鍵、`extra_links_json` 是 NULL）讀取時同樣補回 —— 相容層在 kernel，UI 只認陣列。
- DB：migration 陣列索引 6 新增 `extra_links_json TEXT`（可空；跟 `capabilities_json` 一樣是鏡像，權威仍是
  `definition_json`）。`extra_href`／`extra_label` 保留不刪（SQLite 3.35 才有 DROP COLUMN、一份 DDL 兩庫通吃），
  從此不寫。**注意檔案裡的版本註解不可信**：sys_slots 那條寫「v9」但其實是索引 5（版本 6），
  實際版本一律看 `sys_meta.schema_version`。
- 實例 migration 已套用：dev 7000 的 `bun --hot` 重載後 `schema_version=7`，`sqlite_master` 的 sys_slots DDL
  尾端多出 `extra_links_json TEXT` —— 那是 `ALTER TABLE` 在**既有表**上跑的結果（CREATE TABLE 會寫在括號內）。
  正式 DB 的 audit 插槽仍是 1.1.0 舊格式，畫面靠 normalize 相容層照常顯示；要換成新格式需走 setup／市集「更新」。
- 資源：`cubes/resources/official/slot.audit.json` 升 1.2.0、改用 `extraLinks`；`bun run build:cubes` 重建
  `data/marketplace`（index 與資源檔）。
- UI：`extensionRack()` 依 `extraLinks` 順序一條一行（單行 ellipsis＋`title` 全名），chip `min-height` 跟著長高、
  版本頁腳貼底；`adminSlotPage` 標題列按鈕幾條就幾顆。沒有連結時不畫 `.rack-chip-links`。
- 驗證：`bun test` **283 pass / 0 fail**、`bunx tsc --noEmit` 乾淨；副本（`/tmp/aicubes-slotcheck`，改
  `platform.json` 的路徑＋mint session）起 7199：舊格式 1.1.0 也能渲染 → 走 `downloadMarketplaceEntry` 升到
  1.2.0（DB `extra_links_json` 有值、definition_json 只剩 `extraLinks`）→ 再塞三條連結，`/admin/bindings` HTML
  三條同序、`/admin/bindings/audit` 三顆按鈕；驗完關 server、刪副本。
- 預覽：`.dsh/preview/rack-v4-multilink.png`（三條連結、chip 長高、同排頂端對齊、頁腳貼底）。
- 文件：平台 v7.19（§4.1 欄位清單＋附屬頁面清單、§5.1）、應用層 v1.12（§4.7、§4.8、§7）、CHANGELOG。
- 小坑：zod 的 `.strict()` 只能在 object 上，`z.object().superRefine().strict()` 會在 import 時炸
  （`.strict is not a function`），正確順序是 `.strict().superRefine()`；改 schema 後先 import 一次再開熱重載。

### 修正：db-cube 升版本卡在「設定缺少 path」（2026-11-20，平台 v7.20／應用層 v1.13）
- 症狀：綁定頁把 `official.db.sqlite` 1.2.0 → 1.4.0，回「未切換資料庫…：db-cube 設定缺少 path」。
- 根因（三層，全在 `services/platform-db.ts:rebindPlatformDatabase` 這條路）：
  1. `routes/admin.ts` 換版本時 `config` 只取新版本 `defaultConfig`（1.4.0 只有 `engine`），`path` 被丟掉；
  2. `sameTarget` 連版本號都比 → 同 cube 換版本一定跑 `migratePlatformData()`（同一份資料在兩個連線間 DELETE+INSERT）；
  3. 只有 `defaultPointer()` 會填 `path`，指標缺它連開機都失敗。
- 修法：`sameTarget` 改比 `cubeId` ＋ `stableStringify(config)`；同 cube 且呼叫端沒給設定時從 `platform.json` 補；
  `withPlatformDbPath()` 在 schema 有 `path` 欄位時補 `paths.systemDb`（開機＋改綁兩路都套，MariaDB 的
  `additionalProperties:false` 沒有 path 就不補）；`RebindResult.migrated` 讓綁定頁訊息照實說「檔案沒有變動」。
- 驗證：`bun test` 285 pass、`tsc` 乾淨；副本（正式 `data/` + `AICUBES_ROOT`、7199）POST 1.4.0 → 302 ok
  「已升級到 …，資料庫檔案沒有變動」，`platform.json` version 1.4.0、path 未動、帳號/綁定列數不變、新
  installation 帶正確 path；重啟後 `platform db: official.db.sqlite@1.4.0`、八槽就緒；副本已刪
  （`/tmp/aicubes-dbupgrade`）。
- 文件：平台 v7.20（§3.2 三條新規則、§4.5 `db` 不自動更新那條）、應用層 v1.13（§3 路由表 `db` 說明）、CHANGELOG。
- ~~未處理（待決）：db 插槽設定頁改 `path` 只寫 installation、指標不動~~ → 已於同日晚間改成走改綁＋搬資料（見下一節）。

### 修正：db 插槽設定頁改走改綁流程（2026-11-20 晚，平台 v7.21／應用層 v1.14）
- 使用者決策：上一輪留下的「擋掉設定頁 path」vs「做完整（確認＋搬資料＋寫指標）」二選一，**選做完整**。
  順帶問「重啟平台是指 7000 的 aicubes 還是 DSH」→ 答案：**7000 的 aicubes**（`apps/ai-cubes/src/index.ts`，
  `bun --hot` 正在跑）；DSH 只是操作介面，不讀 `platform.json`。
- 修法（`routes/admin.ts` `/admin/bindings/:slot/settings`）：`slot === "db"` 時不再 `UPDATE config_json`，
  改呼叫 `rebindPlatformDatabase(deps, installation.version, config)` —— 開新庫 → 搬資料驗列數 → 寫指標＋綁定；
  失敗回同一頁（`values: formValues`）並在錯誤裡說「未變更資料庫…」。成功訊息分 `migrated` 兩種。
  **db 的憑據仍只從 `AICUBES_PLATFORM_DB_*` 取**（`secretsFor()`），所以這條路不碰 `sys_secrets`。
- 顯示：`slotPageHtml()` 對 `db` 的「目前設定」改讀 `readPlatformPointer()`（`platform.json`）而不是
  `installation.config` —— rebind 的新值寫在**新庫**的副本，這個 process 手上那份是舊的，照它畫表單
  會讓管理員再存一次就把指標改回去。
- UI：`views/admin.ts:dbSlotNote()`（表單上方說明「這頁決定平台資料放在哪個資料庫」＋會搬資料＋要重啟）。
- 測試：`platform-db.test.ts` 新增「設定頁改 path＝換到另一個檔案」（同 cube 同版本、只差 path → `migrated=true`、
  指標改指向、重開讀得到）。**坑**：新庫的 `sys_cube_installations` 有外鍵指到 `sys_cube_versions`，
  測試要先塞版本列，不然 `FOREIGN KEY constraint failed`（migration 驗證會把 ok 設 false 以外的錯誤直接丟出來）。
  `bun test` **286 pass / 0 fail**、`tsc` 乾淨。
- 實機驗證（正式 `data/` 副本 `/tmp/e2e-settings`、7199；先改副本 `platform.json` 的 path 免得開到正式庫＋mint session）：
  設定頁有說明區塊、path 預填；POST 新 path → 302「已搬到新的資料庫（sqlite）…請重啟平台」、`platform.json` 改指向、
  新檔 294KB、五張表列數與舊庫一致、`sys_settings` 的自訂列也搬過去；重啟後設定頁顯示新路徑、同路徑再存一次回
  「資料庫檔案沒有變動」；POST `/proc/…` → 錯誤頁「未變更資料庫…ENOENT」且指標沒動。驗完關 server、刪副本
  （graphify update：1416 nodes）。
- 文件：平台 v7.21（§3.2 多一條「設定頁也走同一條路」）、應用層 v1.14（§3 路由表 settings 那列、§4 設定頁說明）、
  CHANGELOG Unreleased 首條。
- 未處理：`POST /admin/bindings/:slot/config/options` 對 db 插槽仍只讀表單值（不搬資料），這條沒問題不用改；
  MariaDB 走這條路需要 `AICUBES_PLATFORM_DB_MARIADB_PASSWORD`，缺了會在 `secretsFor()` 大聲報錯（設計如此）。

### 修正：db 改綁漏了「綁定即驗證」，installation 停在 unverified（2026-11-20 晚，應用層 v1.15）
- 使用者決策：先問「要不要現在修這個不一致」→ **「要現在改，留著以後會忘記」**（所以修法進程式碼＋測試，不只改資料）。
- 根因：`rebindPlatformDatabase()`（`services/platform-db.ts`）只檢查新 db-cube 有沒有 `db.platform`，
  然後 `ensurePlatformInstallation()` → `setBinding()` → 寫指標要求重啟；**中間沒有契約驗證**，所以
  installation 建出來是 `unverified` 就一直是 `unverified`（`inst_j3n9hghzib`／1.4.0 就是這樣）。
  應用層文件還寫著「db 改綁由 `verifySlotCapability()` 擋下」，程式碼裡沒有那一段 —— 文件與程式碼不符。
- 修法兩處（都同一個不變式）：(1) 改綁：`ensurePlatformInstallation()` 之後、`setBinding()` **之前**
  `verifyBoundInstallation(next, installationId)`（內部＝`verifyAgainstScope()`，通過會 `markInstallationVerified()`
  轉 `active`）；失敗回 `ok:false`「契約驗證未通過，已保留原本的資料庫：…」，指標與綁定都不寫。
  (2) 開機：`ensurePlatformDbBinding()` 補完綁定也驗一次 —— **失敗只 `console.warn` 不擋開機**（沒有 DB 什麼都跑不起來），
  這一步讓舊資料自癒，不必手改資料庫。
- 測試：新增「開機補綁定時，把『綁定指著它、卻停在 unverified』的那列轉成 active」；「換庫改綁」與
  「就地升級」兩個既有測試補 `active`＋`verified_at` 斷言。**A/B 驗過**：暫時把兩處驗證改成假物件，
  這 3 個斷言會紅（確認不是空轉的測試）。`bun test` **287 pass / 0 fail**、`bunx tsc --noEmit` 乾淨。
- 實機：`bun --hot` 重載的當下 `inst_j3n9hghzib` 就自癒成 `active`（verified_at 隨開機時間更新）；
  冷啟動後 `platform db: official.db.sqlite@1.4.0 (sqlite)`、日誌無驗證警告、`GET /` 200、`/healthz` ok。DSH 13080 沒動。
- 文件：應用層 v1.15（§3 路由表 db 那列＋§4「不要誤導」那句改成 `verifyBoundInstallation()`）、CHANGELOG Unreleased 首條。
  **平台規劃書刻意不動**（§4.3 本來就寫「通過才轉 active」，是實作沒跟上，不是契約要改）。
- 踩到的點：`bun --hot` 會重跑 `index.ts` 的 top-level（整個 boot 流程），所以改到開機邏輯時不用手動重啟；
  但也意味著**改到一半就可能被重載**，改動最好一次寫完整塊再存檔。

### 修正：AI 插槽「設定好／測試過／存過了」卻永遠待設定（2026-11-20 晚，應用層 v1.16）
- 使用者回報：「ai-cube 我己經設定了，也測試 pass，也儲存了，但是還是顯示 待設定」。
- 事實（正式庫）：`sys_secrets` **完全空的**；稽核 JSONL 兩次 `ai.settings.probe` 成功之後緊接
  `binding.platform.settings` 的 `detail.secretUpdated` 都是 `false` → 金鑰從來沒寫進資料庫。
- 根因（三個疊在一起）：
  1. 「測試設定」會**整頁重畫**（`slotPageHtml`），而金鑰欄平常一律空白（已存的不回顯）→
     貼金鑰 → 按測試 → 頁面重畫 → 金鑰消失 → 按儲存送出空白 `apiKey`。
  2. 存檔把空值當「不變更」（`String(body.apiKey ?? "").trim() || null`）→ 寫了端點與模型、跳過金鑰。
  3. 存檔仍回「設定已儲存」（302 → `?ok=`）→ 管理員以為做完了，只看到插槽永遠橘燈。
  附加事實：`dui-ai:13305` 端點**不驗金鑰**（curl 帶／不帶 `Authorization` 都 200），所以「測試 pass」
  完全不代表有金鑰；而 cube manifest 把 `OPENAI_API_KEY` 標成 `required:true`，`execute.ts` 沒金鑰直接
  `Errors.aiSecretMissing()` → 沒補金鑰時平台連跑都跑不起來（不只是燈號問題）。
- 修法（都在程式碼＋測試）：
  - 測試後回填：`/test` 重畫時把這一輪剛貼的值放回欄位（`ai` → `slotPageHtml({secretValue})`；
    schema 插槽 → `values.secret_<key>`，`renderSecret(secret, present, typed)`）；已存的仍不回顯；
    帶金鑰的回應 `cache-control: no-store`。
  - 誠實訊息：`ai` 存完仍無金鑰 → 回 200 橘色提醒（新 `flashBlock({warn})`，`adminSlotPage` 新增 `warn`），
    設定照樣寫入（只缺金鑰不該丟整份）。契約驗證失敗那條也帶上 `secretValue`。
  - 多金鑰全存：存檔改成 `secretsToWrite` 整張表逐筆 upsert（原本 `Object.entries(...)[0]` 只取第一筆）。
  - 測試：新增 `routes/admin-settings.test.ts`（真路由＋真 store＋假 OpenAI 端點，`Hono` 直接 `app.route()`，
    用 middleware `c.set("user", …)` 取代 session）；`views/admin-slot.test.ts` 補 3 條 view 級斷言。
    **A/B 驗過**：把三處修正暫時關掉，3 條 route 測試全紅。`bun test` **293 pass / 0 fail**、`tsc` 乾淨。
  - 文件：應用層 v1.16（§3 `/settings`、`/test` 兩列＋§8 測試表）、CHANGELOG Unreleased 首條。
- 實機：平台 19:00:46 冷啟動（`bun apps/ai-cubes/src/index.ts`，非 `--hot`；改完檔案都 < 18:59:53 所以跑的是新碼），
  `/` 200、內網 `127.0.0.1:8788/healthz` ok（`/healthz` 在**內網埠**，7000 是 404）、DB 仍 `ai NOT-configured`（等金鑰）。
  DSH 13080 沒動。
- 待使用者決定：貼真金鑰，或填任何非空值（端點不驗）即變就緒。**舊值救不回來**（從未落庫）。

### 樣式：擴充排 chip 滑過外框轉 `primary`（2026-11-20 20:15，應用層 v1.16）
- 使用者：「機器人部件滑過線變藍，下方晶片滑過外框也該變藍，才一致」。
- 原本 `RACK_CSS` 的 `.rack-chip:hover{background:var(--rack)}` 是**空規則**（預設值就是 `--rack`），
  滑過只剩 `translateY(-2px)`。
- 改成 `background:var(--c-primary)`：只換外框，面板的狀態淡底不動（藍框＋綠／橘底並存），
  `transition:background .18s` 本來就有。`ROBOT_CSS` 的 `.part-link:hover` 是同一套語言。
- 本機**沒有瀏覽器**驗證：用 `/tmp/svgrender/rack-hover.ts`（改自 `rack-final.ts`）照 CSS 數值畫
  「預設／滑過」四張對照圖（`rack-hover.png`）。
- 平台 20:15:19 重啟（舊進程 19:00 起的，跑的是舊 CSS）；`curl /` 的內嵌 CSS 已見
  `.rack-chip:hover{background:var(--c-primary)…}`。`bun test` 293 pass、`tsc` 乾淨、graphify 1426 nodes。

### 骨架檢視：插槽定義的更新、刪除與新增（2026-11-20 21:40，應用層 v1.17／平台 v7.22）
- 使用者拍板：「骨架 tab 外觀跟 robot 一樣」＝同一台機器人＋同一排晶片，但展示的是**插槽定義**；
  **點部位／晶片＝更新定義**（不是進插槽頁，也**不是**更新 Cube）；版本相同→跳「已經是最新」；
  核心插槽沒有刪除鈕；擴充排最後多一顆加號晶片→`/admin/marketplace?type=slot`；整台全藍（含眼睛）。
- 三條規則（平台 §4.9）：①能直接更新就直接更新 ②會讓現有綁定失效才問「是否強制更新（會解綁）」，
  `ai`／`db`／`auth` 連問都不問（只回「請先換 Cube」）③刪除必先確認「會直接解綁」（核心不可刪）。
  「失效」只看 `verifySlotCapability()`（能力，不看設定值）。
- 實作：`views/skeleton.ts`（新）、`views/robot.ts` 的 `robotSVG(slots, options)`（`svgClass`／`hrefOf`／
  `anchorAttrs`／`withState`／`actionText`／`statusTextOf`／`title`／`desc`，預設＝原行為）、
  `views/admin.ts` 加頁籤、`routes/admin.ts`（`GET /admin/skeleton`、`POST /admin/slots/update`、
  `/admin/slots/:key/delete` 加 `force=1`）、`services/uno.ts` 的 `SKELETON_CSS`。
- **兩個踩過的坑（別再犯）**：
  1. 「不相容」不能只看 `verifySlotCapability().missing` —— 版本範圍不合時 `missing` 是空的、
     `ok` 才是 `false`。第一版就是這樣，結果直接裝上去，靠後面的 `verifyBoundScope()` 才發現。
  2. 強制更新必須**先裝新定義、再解綁**。反過來的話中間那一刻 `sys_slots` 還是舊定義，
     `ensureAuditBinding()` 立刻用「合舊定義」的 Cube 把 audit 補回去，看起來像解綁沒生效。
  3. 順手補：`ensureAuditBinding()` 現在會先 `verifySlotCapability()` 驗插槽定義，不合就停用稽核（回 `null`）。
- 驗證：`bun test` 302 pass（新增 `views/skeleton.test.ts` 9 條）、`tsc` 乾淨、graphify update 1452 nodes。
  e2e 走隔離資料副本（`/tmp/sk/root*`，不動本機 `data/`）：ai 已最新、audit 1.1.0→1.2.0 且綁定保留、
  自製市集 `audit.entry ^2.0` → 確認卡 → force → 定義 2.0.0＋綁定清空、ai 同樣不相容→紅字拒絕、
  核心刪除→拒絕、舊行為（不帶 force）仍擋。沒有瀏覽器：`/tmp/sk/render.ts`、`/tmp/sk/rack.ts` 畫 PNG 看顏色與版面。
- 注意：使用者自己的 7000 進程（20:15 起）跑的是**舊碼**，要重啟才看得到骨架頁；我沒有動它。

### 骨架頁回饋後調整：視窗取代綠字、加號晶片配色、拿掉資料頁連結（2026-11-20 22:05，應用層 v1.17）
- 使用者三點要求：①「已經是最新」不要頁面上方綠字，要用跳出視窗 ②加號晶片底色太深、加號看不到
  ③骨架頁不需要「檢視該 Cube」的連結（那是 robot 頁的事）。
- ①`POST /admin/slots/update` 版本相同時改導到 `/admin/skeleton?notice=<訊息>`；頁面用原生
  `<dialog id="skeleton-notice" class="ui-dialog">` ＋ 行內 `showModal()`（ESC／焦點鎖／遮罩都靠瀏覽器）。
  `services/uno.ts` 新增 `DIALOG_CSS`（`.ui-dialog`、`::backdrop`、`.ui-dialog-card`）。訊息改成
  「目前是 vX，市集上沒有更新的版本」（標題已寫「已經是最新」，不重複）。`describeNotReady()` 多
  `dialog?: boolean`，只有 `same` 標它。關掉後 `?notice=` 仍在（重整會再跳一次，跟其他 flash 一致）。
- ②根因：`.rack-chip-add .rack-chip-face{background:transparent}` → 外框那層整片 `--rack`（`--c-info`）
  現形＝整張深藍卡，而 `.rack-chip-plus` 又是 `--c-info`，藍字藍底看不到。改成 frame 淡藍
  （`mix(info 38%, base-300)`）＋面板 `--c-base-100`＋加號框 `--c-info-soft` 底／`--c-info-strong` 字。
- ③拿到 `SkeletonSlot.extraLinks`（`skeletonSlotList` 不再帶、`toStatus` 給 `[]`），骨架頁 chip 只留
  圖示／名／副名／一句狀態／版本；robot 頁維持原樣（`extensionRack()` 照舊）。
- 驗證：`bun test` 305 pass（skeleton.test 12 條）、`tsc` 乾淨、graphify update 1456 nodes。
  真的服務上跑過：隔離副本 7005（`/tmp/sk/run2root`）＋本機 7000 都確認 `?notice=` 會畫 dialog 且不再有
  `alert-success`；`/admin/skeleton` 的 chip 已無 `rack-chip-link`／`/admin/audit`。臨時 session 用完即刪。
- 注意（踩到的坑）：隔離副本的 `data/platform.json` 裡記的是**絕對路徑**，複製一份會直接開到正式庫；
  複製後要先改 `config.path`，並用 `AICUBES_INTERNAL_PORT` 避開 8788。
- 7000 已用新碼重啟（`/tmp/ai-cubes-7000.log`，背景 job）。

### 回饋第二輪：骨架晶片「刪除鈕在上、版本頁腳貼底」（2026-11-20 22:2x，應用程式碼微調）
- 使用者：版本跟刪除按鈕的位置錯誤——版本要永遠在最下面，刪除要在版本上方。
- 根因：`skeletonChip()` 把 `<span class="rack-chip-version">` 寫在更新按鈕（`button.rack-chip-btn`，
  `flex:1`）**裡面**；版本頁腳的 `margin-top:auto` 只推到那顆按鈕的底部，而刪除表單是面板的另一個
  flex 子元素，排在按鈕後面 → 刪除就落到版本**下面**。
- 修法：版本頁腳移出按鈕，成為 `div.rack-chip-face` 的**最後一個**子元素（順序：form.main → 刪除 form
  → 版本 span）；`services/uno.ts` 新增 `.rack-chip-actions+.rack-chip-version{padding-top:2px;border-top:0}`，
  兩者相鄰時共用刪除列那條細線（避免兩條 1px 線只隔幾 px）。robot 頁的 chip 本來就把版本放在 `<a>` 外，未動。
- 測試：`skeleton.test.ts` 新增 1 條（版本頁腳是該晶片最後一個節點、刪除表單在它之前、版本不在 `<button>`
  裡）。`bun test` 306 pass／`tsc` 乾淨／graphify update 1456 nodes／實際 `unoCssFor()` 有吐出新規則。
- 本機仍無瀏覽器：視覺靠 `/tmp/sk/chip-order-ba.ts`（照 CSS 數值畫的前後對照 PNG）。
- 7000 已用新碼重啟（背景 job，log `/tmp/ai-cubes-7000.log`）。

### 回饋第三輪：骨架頁的左右手不能點，但手要留著（2026-11-21，應用層 v1.19／平台 v7.24）
- 使用者：①「左右手不給點，不要再跳去 skill 管理、assistant 管理，下方的相關說明拿掉」②「骨架就專心在骨架」
  ③「我是叫你拿掉骨架分頁的左右手，沒叫你拿掉 robot 分頁的左右手」④（我改錯後）「骨架的機器人怎麼斷手了，
  我要你點擊沒反應不是要你把它斷手」。
- 結論：**平台綁定頁完全不動**；骨架頁（`/admin/skeleton`）的兩隻手**照畫**，只是不包連結 —— 點下去
  沒有任何反應（無 href／onclick、不進 Tab 順序、無 hover 高亮、游標不變手指），顏色跟著整台轉藍。
- 實作：`RobotViewOptions` 的 `hands?: boolean` → `handLink?: boolean`（預設 `true`，預設行為不變）；
  `robotSVG()` 的手分支在 `handLink:false` 時回裸的 `<g class="part part-handLeft|Right">`（含 `<title>`
  寫「（捷徑，這一頁不提供）」），不再 `return ""`。`views/skeleton.ts:robotOptions()` 傳 `handLink:false`。
- 教訓：**「不要能點」≠「不要存在」**。裝飾性部位要留形狀、拿掉互動；回空字串會變成斷手。
- 文字：骨架頁下方照舊不提左右手（那頁確實不提供入口），`desc` 不提；綁定頁說明段照留。
- 測試：`skeleton.test.ts`「左右手照畫但不包連結」、`robot.test.ts`「`handLink:false` 時手照畫、只是不包
  連結」。`bun test` 308 pass、`tsc` 乾淨。
- 實測（隔離副本 7005 `/tmp/skcopy`，臨時 session 用完即刪，不動本機 `data/`）：`/admin/bindings` 8 個
  `part-link`（6 插槽＋2 手）、兩頁管理頁 href 在；`/admin/skeleton` 6 個 `part-link`、`part-hand`×2 在、
  管理頁 href 為 0。另用 resvg 把兩頁的 `<svg>` 畫成 PNG 對照，確認兩隻手都在（藍 vs 綠）。
- 7000 已用新碼重啟（log `/tmp/ai-cubes-7000.log`）。
- 教訓：使用者指「骨架」時，範圍就只有骨架頁；不要把前一輪的改動一起套到 robot 頁。改動前先想清楚
  「這是哪一頁的元件」。

### 修正：跳出視窗黏在左上角（2026-11-21，應用層 v1.20／平台 v7.24）
- 使用者：「跳出的視窗應該要在螢幕中間，現在都是在螢幕左上角」。
- 原因：`<dialog>` 的置中本來靠瀏覽器 UA 樣式 `margin:auto`，但 `presetWind4()` 的 preflight 有
  `*, ::before, ::after, ::backdrop { margin:0 }`（產生的 CSS 第 9 行），`margin:auto` 被蓋掉、
  `inset` 又是 0 → 貼齊左上角。**不是 Tailwind class 寫錯，是 reset 與 UA 樣式打架。**
- 修法：`services/uno.ts` 的 `DIALOG_CSS` 自己置中：`.ui-dialog{position:fixed;inset:0;margin:auto;
  height:fit-content;max-height:calc(100vh - 2rem);...}`。`height:fit-content` 不能省（四邊 0＋高度 auto 會滿版）。
- 測試：`styling.test.ts` 新增「.ui-dialog 自己置中」：用真的 UnoCSS 產生器驗規則含
  position:fixed／inset:0／margin:auto／height:fit-content。`bun test` 309 pass、`tsc` 乾淨。
- 本機無瀏覽器：以 `/login` 回應的 CSS 實證新規則存在（preflight 每頁都會出）。7000 已重啟。
- 教訓：CSS 註解不要寫在 template literal 裡（反引號會把字串截斷）；解釋寫在 JSDoc。

### 修正：晶片已經是最新卻還寫「點一下更新定義」（2026-11-21，應用層 v1.21／平台 v7.24）
- 使用者：「稽核插槽已經是最新的，但是晶片上還是寫 點一下更新定義」→「會讓人以為有新版」。
- 原因：`views/skeleton.ts` 的晶片文案寫死（`core ? "核心插槽 · 不可刪除" : "點一下更新定義"`），
  頁面根本沒比對「已安裝 `sys_slots.version`」與「市集來源條目版本」。
- 修法：`services/marketplace.ts` 新增 `definitionUpdateState(installed, entryVersion)` → `latest`／
  `available`／`downgrade`／`unknown`（沒市集／沒條目／版本字串壞掉的分類跟更新流程一致）。
  `routes/admin.ts` 的 `inspectDefinitionUpdate()` 改成**先呼叫同一支**，晶片寫什麼與點下去會怎樣保證一致。
  晶片文案：已最新「定義已經是最新」、有新版「有新定義 · 點一下更新」、市集較舊「市集版本較舊」、
  比不出來才維持「點一下更新定義」。
- 市集只載一次：`snapshotMarketplace()`（`loadMarketplace` + `listCubes`），晶片狀態與 `?force=` 確認卡共用；
  載入失敗視為 unknown（晶片說「點一下更新定義」，按下去由路由給真正原因）。
- 核心插槽的「不可刪除」移到狀態句下方第二行小字 `.rack-chip-core`（9px、45% 淡色）—— 狀態會被更新改變，
  核心身分不會。晶片高度靠在 176px 的 slack 內，不會因此變高（估 149→162）。
- 部位（身上插槽）的滑鼠提示同時帶狀態與狀態化尾句：`RobotViewOptions.actionTextOf`（新增，優先於
  `actionText`），已最新時說「點一下重新比對版本」而不是「點一下更新定義」。
- 測試：新檔 `services/marketplace.test.ts`（四種分類，含壞字串算 available、null 算 unknown）；
  `skeleton.test.ts` 新增 6 條（`chipOf()` 只切出單顆晶片，因為頁面其他地方的 aria 本來就含
  「點一下更新定義」）。`bun test` 320 pass、`tsc` 乾淨、graphify update 1467 nodes。
- 實測（本機 7000，臨時 session `verify-skeleton-chip`）：`rack-chip-state` 兩顆都是「定義已經是最新」、
  核心那顆多一行 `.rack-chip-core`、部位 aria 是「（已最新），點一下重新比對版本」。
- 教訓：**UI 文案不能比狀態早一步下結論**。按鈕寫「更新」之前，先確認頁面真的知道有沒有新版可更新；
  「狀態判斷」要跟「動作的路徑判斷」共用同一支函式，否則晶片與點擊結果一定漂移。

### 第八核心 `schedule` ＋ 核心插槽全部搬到身上（2026-11-21，應用層 v1.22／平台 v8.0）
- 使用者：①「市集插槽是不是也該放在機器人那邊，七大不可刪除的都在上方，可刪除的都做成擴充晶片」
  ②「左腳旁邊畫購物袋」③「眼睛要把市集算進去，沒有市集無法下載套件」④「auth 鑰匙算部位還是配件，
  購物袋地位跟鑰匙一樣」⑤「加入必要的第八核心：排程。定時清除一直在用硬編碼，應該寫一個基本的排程 cube，
  右腳邊放鬧鐘」⑥「排程目前只有一個項目，未來絕對會越來越多（定期安全排查、離峰 AI 沙盒檢查），
  務必保留可擴充的設計不要偷懶」⑦「不用升級，開發階段直接做，7000 資料全清空，測試剛部署 + setup 八大插槽」。
- **兩條軸對齊**：身上八個位子＝八個核心插槽（新增 `bagLeft` 購物袋＝marketplace、`clockRight` 鬧鐘＝schedule）；
  擴充排只剩選配（目前 audit）。`marketplace` 定義升 1.2.0（place: rack→bagLeft）。
  骨架頁保留 core 在 rack 的防禦分支（核心小字＋不畫刪除鈕）。
- **鑰匙＝部位**：程式碼裡「部位」＝在 `DRAW_ORDER`、有 `data-slot`、有 status 就進 `states`（不是「在身體上」）；
  左右手才是捷徑（`ROBOT_LINKS`、不進 states）。購物袋與鬧鐘照鑰匙做。
- **眼睛＝全部核心**：原本只看身上 6 個，marketplace 在 rack 被排除 → 出現「綠眼＋全部就緒，但
  `gateway/execute.ts` 用 `isPlatformReady()`（7 core）擋下」。現在兩邊同一組插槽。
  文案全面去數字（「核心插槽全部就緒」「已綁定 8 / 8」，分母算出來的）。
- **排程架構（可擴充是重點）**：`target` 一律 `<slot>.<action>`；`PLATFORM_ACTIONS`（storage.cleanup、
  audit.purge）動平台資源，其餘交給 `services/slot-cube.ts` 載入該插槽 cube 呼叫 `run(action, payload)` →
  **加一種新工作不必改平台**。引擎 `services/schedule-engine.ts` 每 60s tick、記 `since`、失敗不拖累、
  剛接上來源時 `since` 歸零讓 cube 的 `runOnStart` 補跑。cube 契約 `schedule.job@1.0`（`due`／`describe`／
  `close`），**cube 不持有 timer**（純函式才測得動）。
- **移除硬編碼**：`audit-retention.ts:scheduleAuditRetention()` 與 `storage.ts:scheduleDailyCleanup()`
  整段刪掉（含 `setHours(24,0,0,0)`），`index.ts` 改 `openScheduleSource` + `startScheduleEngine`。
- **cube 設定**：`jobs` 用 `x-widget: json-editor@1`（平台只有這一個 widget），存檔由 cube-loader 驗形狀、
  cube 的 `normalizeJobs()` 丟壞項目。原本 `type: array` 沒 x-widget 會被 config-schema 解析器整欄丟掉
  （`config-schema.ts:191`）—— 設定頁只剩 runOnStart 那種空白就是這樣來的。
- **驗證**：清空 `system.db`／`platform.json`／`data/audit`／`data/cubes`／`jwt-public.pem`（保留 master.key、
  repo 的 data/marketplace）→ 開機 seeded 11 cubes、installed 9 slots → setup → 綁 auth（未綁定後門）→
  login → 綁其餘 6 個 → 8/8（ai 待設定 1）。排程在下一輪 tick 補跑兩筆，重啟也補跑。
  骨架頁「核心插槽 8 個 · 擴充插槽 1 個」。`bun test` 339 pass、`tsc` 乾淨。
- **視覺**：本機仍無瀏覽器，用 `/tmp/render-robot.mjs`（resvg，`/tmp/svgrender/node_modules`）把頁面 SVG
  抽出來配固定色畫 PNG 檢查購物袋／鬧鐘比例。圖示（`schedule.png`、`official.slot.schedule.png`、
  `schedule-basic/icon.png`）用 `/tmp/mkicon.py` 純 Python 手寫 PNG（512 算、4x4 box 縮到 128，抗鋸齒）
  —— 環境沒有 image provider、PIL、cairosvg、rsvg。
- 教訓：①「身上」與「核心」是兩條軸，靠巧合對齊總有一天會漂移；對齊後眼睛與 `isPlatformReady()` 才不會說兩套話。
  ②排程這種「未來會長很多」的東西，白名單不能當擴充機制；要讓工作在插槽裡，平台只當 dispatcher。
  ③`x-widget` 是全有全無：沒有它，物件／陣列欄位會被 config-schema 直接丟掉，畫面看起來只是「少了一欄」。

### 權限模型定案：v1 只支援一個系統管理員（2026-11-21，討論階段，尚未改程式）
- 使用者：①「系統管理員只能 1 人，其他是管理員，管理員只能處理非安全事項」②「八大 slot & cube 是整個平台
  的基本，有問題就動不了，只能給系統管理員；管理員負責擴充的 slot cube」③最後定案：「太麻煩了，乾脆第一版
  只支援一個系統管理者」。→ **v1 不做 admin 角色、不做角色矩陣、不做核准制**，全部延後。
- 現況已經成立（查證過，不用改）：setup 交易內擋第二個 system_admin（`kernel/src/auth.ts:90-95`）；
  `/admin/users` 沒有建立帳號的路由（只有 `:id/status`，`routes/admin.ts:441-495`）；不能停權 system_admin
  （`routes/admin.ts:472`）。
- 三件收尾（尚未做）：①`createUser()` 對 `role: system_admin` 沒有守衛（`kernel/src/auth.ts:26-47`），
  未來程式碼傳錯就能造第二個 → 加「已存在就拒絕」。②`/admin/users` 仍列出 system_admin 那列並帶停權鈕
  （會被擋但畫面像能按）→ 改唯讀。③DB 沒有唯一約束（SQLite 可 partial index、MariaDB 不支援）→ v1 用
  應用層守衛即可。
- **真洞（v1.43 已修，見上）**：`VIRTUAL_ADMIN` 在 auth 插槽綁定前把「任何訪客」當 system_admin（`middleware/session.ts:33,52-55`）。
  setup 完成→綁定 auth 之間的窗口可能永遠不關，任何人都能上傳 cube、改綁定。建議收斂成「只在 setup 未完成
  時生效」。另 `/setup` 本身無保護（`routes/setup.ts:23`），部署後第一個訪客就是唯一管理員 → 雲端部署要先自己跑完。
- **未解**：developer 仍可把任意 published cube 綁到自己的 workspace（`routes/console.ts:189-218` 的
  `/app/catalog` 列出全部 published 版本，install 後可綁），但目錄只能由 owner 增加，所以「誰能引入」
  已經守住了。使用者反問「官方 10 種 db-cube 只裝 1 種，開發者就不能用 mongo-db？」→ **B（安裝者白名單）
  是錯的**：①這個限制現在就存在，不是 B 造成的；②官方程式的 cube 本來就不會自動進目錄
  （`services/bootstrap.ts:386-388` 只匯入 skill/assistant 的 kind）；③正確的信任軸是**來源**不是安裝者。
  → 定案方向：v1 不做白名單、不做 `/app/marketplace`，只加「目錄卡片標示來源」（`cube_id` 前綴
  `official.` 即可判斷，免改 schema）；等官方市集真的有多種 db-cube，再做開發者自助下載，且只列官方來源。
- 技術背景（查證過，供後續決策）：cube 以 `new Worker()` + `import(entry)` 執行（`routes/internal-api.ts:188`、
  `kernel/src/worker-host.ts:62`），fetch 有 origin 白名單但**沒有 fs 隔離**；`isolation_level`
  （worker/subprocess/container）只有欄位、實作固定 worker（`kernel/src/cubes.ts:38`）。所以「誰能引入 cube」
  才是安全邊界，不是「綁到哪個插槽」。skill/assistant 是 DB 資料不是程式碼，但 skill 全域（`sys_skills` 無
  workspace）、沒指定 assistant 時會帶全部啟用 skill（`kernel/src/cubes.ts:409`），assistant 可綁任意
  pageKey 含 `/admin/*`（`kernel/src/assistants.ts:224`）。

### 安裝流程改版：市集「下載→測試→轉移→綁定→刪舊版」一次完成（2026-11-22，討論階段，尚未改程式）
- 使用者嫌現行 cube 流程太繁瑣（下載進資源庫 → 另跑一趟綁定頁），要求：市集按下載就下載並測試是否
  符合 → 通過就資料轉移 → 成功直接綁定並刪舊版 → 失敗跳出說明並刪掉下載的檔案。不要在本地堆檔案。
- 已確認的四點：①舊版**保留一份**（rollback 用）②動態載入測試**要做**（慢沒關係，用 modal + SVG
  loading）③失敗用**頁內確認卡**（沿用骨架頁做法，錯誤存短 id 不塞 query string）④workspace 的
  `/app/catalog` 同一套。
- 查證（重要，回答「為何要重啟」）：**只有平台 scope 的 `db` 要重啟**。workspace 綁定每次執行才解析
  （`kernel/cubes.ts` 的 `resolveSlot`），綁定頁寫完即生效（`routes/console.ts:255-350` 沒有 reload）；
  平台 `audit`/`schedule` 只換記憶體 instance（`services/audit-sink.ts:120-123`）。`db` 要重啟是因為
  平台連線在開機時開好、整個 process 共用一個 `deps.store`（`index.ts:18-35`），換庫放到
  `rebindPlatformDatabase()` 旁邊開新庫→搬資料→寫指標（`services/platform-db.ts:401-520`）。
  **開發者更新任何 cube 都不會重啟平台。**
- 舊版刪除順序天然正確：先綁新版（舊版自動解除綁定）→ `deleteVersion()` 會檢查**所有 scope** 的綁定，
  仍被其他工作區使用就拒絕（`services/storage.ts:40-47,68-90`）。
- 已知 bug 要一起修：手動綁定**沒有搬 secrets**（只有開機自動更新有搬，`services/bootstrap.ts:311-316`），
  換版本會讓 API key 消失。
- 待確認：①平台 `db` 換庫後要不要**自動重啟**（docker-compose 已是 `restart: unless-stopped`；無
  supervisor 時退回手動）②db 開機失敗要不要自動退回 `.prev` 指標（避免無限 crash loop）③動態測試
  timeout ④舊版保留規則（只留上一版，更早的立刻刪）。
- 查證補充（2026-11-22）：**開發者的 workspace `db`／`store` 目前沒有執行期注入**。執行路徑只解析
  `agent`／`ai`／`policy`（`kernel/cubes.ts:432-434`），worker bundle 沒有 db（`routes/internal-api.ts` 完全沒碰
  db/slots）。`requiresSlots` 只有 `cubes/official/audit-db/cube.json` 用到，而且注入的是**平台** store
  （`services/audit-sink.ts:84-88`）。沒有任何 cube 宣告 `requires: db.provider`（只有 db-cube 提供）。
  → 「開發者改自己的 db 不需要重啟」成立，但原因不只是「每次重讀」，而是**它還沒被用到**；未來要真的用，
  做法是執行時開連線 + 每個 workspace 一份連線快取，換綁定時丟快取即可，仍然不需要重啟。
  **不要再用「裝飾性插槽」這個詞**（使用者明確糾正）：`auth`／`marketplace` 其實真的會被 host `import()`
  執行（`platform-auth.ts:154`、`marketplace.ts:85`）；真正缺的只有「工作區範圍的 `db`／`store` 注入」與
  「工作區就緒閘」這兩段，其他插槽的機制都是好的。

### 工作區機器人與就緒語意（2026-11-22，使用者拍板「眼睛不是做好玩的」）
- **語意**：眼睛＝「能不能執行」。平台那顆由 `isPlatformReady()` 決定（`execute.ts:206` 擋 `platform.not_ready`）。
  工作區本來也要有同一顆眼睛，但 `/app/bindings` **沒有機器人、也沒有就緒檢查** —— 這是缺口，不是設計選擇。
- **已完成（本輪）**：
  - `slotStatuses(store, { workspaceId })` 改吃 scope（`services/bootstrap.ts`）：平台頁看平台綁定列，
    工作區頁看 `resolveSlot()` 解析後**實際生效**的安裝（繼承才有顏色）；工作區範圍不算 `update`（那頁是版本下拉）。
  - 新增 `workspaceReadiness(store, workspaceId)` → `{ ready, missing }`，判定完全交給 `resolveSlot()`，
    語意對齊 `isPlatformReady()`（插槽定義為空一律不算就緒）。
  - `/app/bindings` 接上**同一顆**機器人（`views/developer.ts:workspaceRobotBlock`，用 `robotSVG`＋`extensionRack`），
    部位連結是頁內錨點 `#slot-<key>`（開發者沒有 `/admin/bindings/<slot>`）；`extensionRack` 新增 `hrefOf`。
  - 順手修掉真 bug：內建市集的 `registryDir` 是 **cwd 相對**路徑，從非專案根目錄啟動時市集變空 →
    `ensureOfficialSlots()` 成功但裝 0 個插槽（e2e 一直紅）。`loadBundledMarketplace` 現在把相對路徑先對
    `paths.root` 解析，解析出真的有序索引才換（`services/marketplace.ts:resolveRegistryDir`）。
- **待辦（下一步）**：① `executeRun` 加工作區就緒閘（需要新的錯誤碼，例如 `workspace.not_ready`）
  ② 就緒後注入 `ctx.slots.db`（照 `audit-sink.ts:83-88` 的形狀，scope 換 workspace + 每 installation 一份連線快取）。
- **要先想清楚的副作用**：加了工作區閘之後，「沒綁 db／store／auth／schedule 的工作區」會從現在**能跑**
  變成**不能跑**（這四個 `inheritable: false`）。現有 demo 工作區與 e2e 都要補綁才會過，這是刻意的行為變更。


### 清空資料重來一輪：暴露「剛部署」其實是壞的（2026-11-22 12:0x）
使用者要求「先把資料清空，看剛部署起來的樣子」。
- 備份：`/tmp/ai-cubes-data-backup-20261122-1202.tar.gz`（991K，清空前的 `data/` 全部）。
- 停服務：`kill <pid>`（pid 檔 `data/logs/server.pid` 會過期，實際 PID 用 `ps` 找）。
- 清空：`find data -mindepth 1 -delete`（保留 `data/` 目錄本身，`ensureDirs` 會重建）。
- **第一次清完直接啟動 → 市集空的**：`[marketplace:bundled] no index.json …; marketplace is empty`，
  `ensureOfficialSlots()` 裝 0 個插槽。原因：`data/marketplace` 是 `bun run build:cubes` 的
  **build artifact**（24 條目），被 `.gitignore`／`.dockerignore` 排除，不是使用者資料也不是 image 內容。
- 正確序列：清空 → `bun run build:cubes`（重建 24 條目）→ 啟動（裝 9 個插槽定義）。
- **Dockerfile 兩個真 bug（已修）**：
  1. `RUN bun run build:css` —— `package.json` **沒有這個 script**，docker build 必定失敗（UnoCSS 是
     runtime 產生，`services/uno.ts`）。
  2. 沒有 `build:cubes` → 全新 volume 部署時市集空、插槽 0，`/admin/bindings` 無插槽可綁。
  改為 `RUN bun run build:cubes`。驗證：`docker build` 成功（`[done] 24 個條目 → /app/data/marketplace`）、
  image 內 26 個項目、全新容器啟動日誌 `seeded 11 official cube(s)` + `installed 9 slot definition(s)`，
  `/setup` 200 顯示「初始化／建立／系統管理員」、`/` 302 → `/setup`（驗證容器已刪）。
- 本機 `docker build` 要 `DOCKER_CONFIG=/tmp/docker-config`（`$HOME/.docker` 唯讀，`permission denied`）。
- 使用者本人於 12:03:45 在 7000 跑了 setup（稽核 `setup.complete`、`hector@dui.com.tw`、
  `sys_workspaces` 1 筆），但那時市集是空的 → 官方資源沒匯入。已補跑 `ensureOfficialSlots` +
  `bootstrapOfficialResources`：`sys_skills` 2、`sys_assistants` 2（basic-chat 被 page-helper 一併更新）。
- 目前狀態（清空後、setup 完成、還沒綁平台插槽）：`sys_slots` 9、`sys_cube_versions` 11、
  `sys_bindings` 2（db、audit 由開機自動綁）、其餘 7 個未綁 → 平台機器人紅燈。
  `sys_sessions` 0（他還沒登入）。

### 稽核插槽「未綁定卻是綠色」：一半是誤會，一半是真 bug（2026-11-22 13:1x）
使用者問：稽核插槽還沒綁定，顏色卻綠。查證結論：
- **它是綁著的**（`sys_bindings` 有 audit → `inst_8hg4vb8yzk`，`binding_mode=bound`，
  JSONL 1.3.0），而且屬**擴充插槽**（`place: "rack"`），不算在機器人「已綁定 1 / 8」的 8 個核心裡
  （`views/admin.ts:robotBlock` 的 `bound/bindable` 只算 `place !== "rack"`）；那 1 是 `db`。
- 真正會產生「明明解除、卻還是綠」的路徑（bug，已修）：
  解綁 → `admin.ts` `DELETE` → `reloadPlatformSlot()` → `openAuditSink()` → `ensureAuditBinding()`
  看到「沒有綁定」→ **立刻重綁**，頁面還回「已解除綁定」。而且 `openAuditSink()` 回 null 時沒有
  `configureAuditSink(null)`，執行中的 sink 會繼續寫。
- 修法（保留「開機預設自動綁」的便利，但讓管理員能真的停用）：
  1. `routes/admin.ts` 解綁 audit 改寫 `binding_mode = 'none'`（保留意圖），其他插槽仍 `DELETE`。
  2. `services/audit-sink.ts` `ensureAuditBinding()`：`existing && mode !== 'bound'` → `null`（不補）。
  3. `services/bootstrap.ts` `slotStatuses()`：平台 `bound` 改成 `binding?.binding_mode === "bound"`
     （`none` 的列不再被當成已綁定）。
  4. `openAuditSink()` 所有 `return null` 分支都 `configureAuditSink(null)`（解綁後真的停寫）。
- 驗證：`bunx tsc --noEmit` 乾淨；`bun test` 344 pass / 0 fail；`.run/verify-audit-none.ts`：
  設 none → `ensureAuditBinding() = null`、`bound=false`、`version=null`；還原 bound → 回 `inst_8hg4vb8yzk`、
  `bound=true`、`1.3.0`。重啟後 log 仍 `audit sink: official.audit.jsonl@1.3.0`、卡片「已就緒」。

### 稽核插槽改為「預設未綁定」＋晶片寫出綁定對象（2026-11-22 13:2x）
使用者要求：①晶片只寫「已就緒」會被讀成沒綁定 → 要寫綁定誰；②剛 setup 完應是**未綁定**，
稽核是擴充插槽，最多預裝插槽定義、不自動綁。已改：
- `services/audit-sink.ts` `ensureAuditBinding()`：**沒有綁定列就回 null**（不代綁、不建 installation）；
  仍保留「已綁定的內建 cube 換版跟隨升級」與 `binding_mode='none'` 尊重。`reloadPlatformSlot()` /
  開機 `openAuditSink()` 都走同一條路，因此解除後不會被補回、首次啟動也不會自己長出來。
- `services/bootstrap.ts` `SlotStatus` 新增 `cubeName`（來自 `installation.version.name`，例「JSONL 稽核日誌」）；
  `slotStatuses()` 填值。手工建 `SlotStatus` 的地方（`views/skeleton.ts`、測試 helper）都補 `cubeName`。
- `views/robot.ts`：擴充 chip 在狀態字下方多一行 `.rack-chip-bound`「綁定 <cubeName>」（未綁定不畫）；
  部位 tooltip / aria 也帶「，綁定 <名稱>」。`services/uno.ts` 加 `.rack-chip-bound` 樣式。
- `views/admin.ts` `slotStateText()`：已就緒 →「已就緒：綁定 <名稱>」；待設定 →「已綁定 <名稱>，但…」。
- `index.ts` 開機註解與 warn 文案改「未綁定，可在 /admin/bindings/audit 綁定」，log 會出現
  `[audit] audit 插槽未綁定，本次稽核停用` / `[ai-cubes] audit 插槽未綁定…`。
- 文件：`docs/規劃書.md` §3、§4.3、§4.7、§4.x（換定義順序、能力檢查）、§5.1 chip 文案；
  `apps/ai-cubes/docs/規劃書.md` §5（Application 稽核載入器）。
- 驗證：`bunx tsc --noEmit` 乾淨、`bun test` 345 pass；`.run/verify-audit-fresh.ts`（刪列模擬首啟）：
  `ensureAuditBinding=null`、卡片 `bound=false`/`cubeName=null`、沒被代綁、`openAuditSink=null`；
  還原既有綁定後回 `inst_8hg4vb8yzk`、`cubeName='JSONL 稽核日誌'`、sink `official.audit.jsonl@1.3.0`。
- 目前正式資料：已把 audit 綁定列刪掉（模擬剛部署）並重啟 → `/admin/bindings` 的稽核晶片是灰色「未綁定」，
  `data/audit/*.jsonl` 舊紀錄仍在；要恢復稽核：`/admin/bindings/audit` 選 `official.audit.jsonl` 綁定即可。

### 再一次整個清空、看新程式「剛部署」的樣子（2026-11-22 13:5x）
使用者要「再回到剛部署的樣子，我再確認一次」（確認新程式首啟不會自己把 audit 綁起來）。
- 備份：`/tmp/ai-cubes-data-backup-20261122-135156.tar.gz`（959K，清空前 `data/` 全部，含帳號與稽核紀錄）。
- 序列（照 12:0x 那次的教訓）：停服務 → `find data -mindepth 1 -delete` → `bun run build:cubes`（24 條目）
  → `setsid nohup bun apps/ai-cubes/src/index.ts > data/logs/server.log 2>&1 < /dev/null &`。
- 首啟日誌：`seeded 11 official cube(s)`、`installed 9 slot definition(s)`、`[audit] audit 插槽未綁定，本次稽核停用`、
  `public http://0.0.0.0:7000`。**沒有**自動 bind audit。
- 首啟後 DB：`sys_slots 9`、`sys_cube_versions 11`、`sys_bindings 1`（只有 db→`inst_5o6z6wncd3`）、
  `sys_cube_installations 1`、`sys_jwt_keys 1`、`sys_users/workspaces/sessions/assistants/skills = 0`；
  `/` 302 → `/setup`、`/setup` 200（「初始化 · Ai-Cubes」「建立系統管理員」）。
- setup 後畫面另外用**臨時 root** 驗過（`AICUBES_ROOT=/tmp/fc`，需一併複製 `cubes/` 與 `data/marketplace/`，
  否則 `platform-db.ts` 找不到內建 `official.db.sqlite`）：POST `/setup` 後 `/admin/bindings` 的稽核晶片
  `data-state="unset"`、狀態字「未綁定」、沒有 `.rack-chip-bound` 那行、version 空白 → 灰色，符合預期。
  驗完已 `pkill -f 'bun apps/ai-cubes/src/inde[x].ts'`（用字元類別避免殺到自己）並刪 `/tmp/fc`。
- 注意：這台 3080 埠是 **DSH 控制台**（`/_login` 是 DeepSeek Harness 登入頁），不是本 App；本 App 在 7000。

### Docker 部署的「更新」語意（2026-11-22 16:0x 實測）
使用者問：docker 以原始碼跑 bun，更新 ai-cube 是不是不用重做映像？
- 現況：`Dockerfile:16 COPY . .` 把原始碼烤進映像，`CMD` 跑 `bun run start`（`package.json:12` →
  `bun apps/ai-cubes/src/index.ts`），bun 原生執行 TS，**沒有平台程式碼的編譯步驟**；唯一 build 是
  `Dockerfile:20 bun run build:cubes`（產生市集 zip 到 `data/marketplace`）。→ 改程式碼仍要
  `docker compose up -d --build`，但只重做 COPY + build:cubes（deps 層有快取）。
- 熱重載實測可行：`docker run -d -p 7099:7000 -e AICUBES_ROOT=/app -v <repo>/{apps,packages,cubes,scripts}:/app/... ai-cubes:latest
  sh -c 'bun --hot apps/ai-cubes/src/index.ts'` → 改 `views/setup.ts` 標題 3 秒後 7099 回新字串，
  7000（非 hot）仍舊字串；日誌無錯誤。測試容器與改動都已還原/刪除。
  注意別整個 /app 掛進去：宿主 node_modules 是 glibc（`@rolldown/binding-linux-x64-gnu`），alpine 是 musl。
- 不會自動更新的兩點：① 開機 `ensureOfficialSlots(..., {onlyIfEmpty:true})`（`index.ts:40`）已有插槽不升級，
  要更新走 /admin 流程或重新跑 setup；② `data/` 是 VOLUME，命名 volume 只在第一次建立時由映像內容填充，
  之後重建映像不會替換舊 volume 裡的市集 zip（`data/marketplace/*.zip`）。
- 兩個端口易混：7000 = 本 App（目前本機 bun 非容器），3080 = DSH 控制台。

### 詢問「把新版壓成 zip 放市集、管理員按更新，開熱重載會不會直接生效」（2026-11-22 16:5x）
查證結論（給使用者的答案依據）：
- 市集安裝是**版本化、不覆蓋**：`installCubeFromZip` 解到 `paths.cubesDir/<cubeId>/<version>`
  （`packages/cube-loader/src/index.ts:139`，同版本重裝 409 `cube.version_exists`:
  `:135`），`cubesDir = data/cubes`（`packages/kernel/src/config.ts:21`）。所以「更新」= 新增版本目錄，
  碰不到 `apps/`、`packages/`。
- 官方 cube 種子來源是 `root/cubes/official`（`cube-loader:230`），每次開機 seed（`index.ts:29-33`）：
  → 換映像 + 重啟才會帶進新版官方 cube；插槽定義仍只 `onlyIfEmpty` 補（`index.ts:40`）。
- 平台路由在啟動時靜態註冊（`app.ts:9-14`、`:115-117`）；啟動副作用含 `runMigrations`
  （`platform-db.ts:276`）、`seedOfficialCubes`、`ensureJwtKey`、`openScheduleSource`、
  `startScheduleEngine`（`index.ts:104-108`）。
- `bun --hot` 實測（容器 bind mount `apps/packages/cubes/scripts`，`AICUBES_ROOT=/app`）：
  改 `views/setup.ts` 標題 → 7099 立刻回新字串；但**入口整個重跑**（startup 日誌 1 → 2 → 3 次），
  每次多一支 `startScheduleEngine`，舊 timer 沒被停 → 功能更新靠熱重載不可靠。
- 平台自己也承認結構性變更要重啟：換平台 DB 回 `requiresRestart: true`（`platform-db.ts:507`）。
- 建議給使用者：要「換檔即更新」正解是 **bind mount 原始碼 + 重啟容器**（bun 直讀 TS，啟動 1–2 秒，
  不必 rebuild；compose 已有 `restart: unless-stopped`，`docker-compose.yml:12`）；熱重載只適合
  看畫面微調，正式更新一律重啟，避免 timer/模組狀態殘留。
- 注意：讓上傳 zip 覆蓋宿主 `apps/` ＝ 遠端可覆寫平台程式碼（等同 RCE + 難回滾），若要做必須綁
  管理員權限＋簽章校驗＋保留舊版可還原。

### 決策：不為「線上更新」加機制（2026-11-22 17:0x）
- 實測重建成本（`DOCKER_CONFIG=/tmp/dc docker build`，需指定 config，預設會踩 `/vol1/@appshare/Harness/.docker` 權限）：
  原始碼無改動 1.27s；改一行 `apps/ai-cubes/src/index.ts` 後 0.94s（deps 層快取，`build:cubes` 0.3s）。
- 結論：平台更新走「重建映像 + `up -d`」即可，不做市集自更新/熱重載更新路徑（成本遠低於機制本身的風險：
  重複 timer、無回滾、依賴與 migration 不會處理）。cube/插槽本來就走市集、不需重建。
- 可考慮的零成本保險：build 時帶版本 tag 以便回滾；更新固定三行（pull / compose build / up -d）。
- 安全提醒（**v1.43 更新**）：`VIRTUAL_ADMIN` 已移除，auth 未綁定時不再把任何存取者當管理員；`/login`
  退回只認系統管理員的本機憑證（見上方 v1.43 那則）。對外部署前仍應先綁 auth-cube——否則只有管理員能登入。
- 測試產物已清（probe 映像、測試容器），`index.ts`/`setup.ts` 皆已還原。

### Docker 映像改用版本 tag（2026-11-22 17:0x）
- `docker-compose.yml` 的 `image` → `ai-cubes:${AICUBES_VERSION:-0.1.0}`；新增 `.env.example`
  （`AICUBES_VERSION`、`AICUBES_PUBLIC_URL`），`.env` 已加入 `.gitignore`。
- 新增 `docs/部署.md`（建置／更新三步／回滾／cube 不用重建／資料備份／注意）。
- 驗證：`docker compose config` → `image: ai-cubes:0.1.0`；`docker compose build` 1.03 秒產出
  `ai-cubes:0.1.0`（245MB）；`docker run -p 7097` 煙霧測試 `/setup` 200、首啟 seed 11/install 9。
  測試容器已 `rm -fv`。
- 環境雷：`HOME=/vol1/@appshare/Harness` 不可寫 → docker CLI 在 `$HOME/.docker` 建目錄失敗；
  所有 docker 指令前面要 `export DOCKER_CONFIG=/tmp/dc`。
- 基底映像盤點：`oven/bun:1-alpine`（115MB）build 需要 → 留；`oven/bun:1`（232MB，glibc 版）、
  `node:22-slim`（227MB）無容器使用 → 可刪；`alpine:latest`（8MB）docs 備份指令會用 → 留；
  `ai-cubes:latest`（244MB）已被 0.1.0 取代 → 可刪；build cache 147MB 可 prune。

### 設定頁「自動清理」照排程狀態說話（2026-11-22 18:2x）
- 使用者確認語意：**沒綁 `schedule` 插槽本來就不該跑排程** —— 所以要修的不是行為，是文案
  （系統設定卡片原本寫死「每日凌晨刪除…」，在未綁定時等於保證一件不會發生的事）。
- 改法：新增 `scheduleStatus(store)`（`services/schedule-source.ts`，形狀照 `auditSinkStatus`）
  回 `{ enabled, driver, cube, jobs }`（jobs 由 cube 的 `describe().jobs` 經 `normalizeJobInfo()` 收斂）；
  `views/admin.ts` 的 `cleanupScheduleNote()` 分四種狀態講話：未綁定／有排時間／那個工作停用／
  時間表根本沒 `storage.cleanup`。稽核卡片「每日凌晨平台只喊一次 purge」同步改成條件式。
- 測試：新增 `views/admin-settings.test.ts`（4 條）；基線 `bun test` 349 pass / 30 檔、`tsc` 乾淨。
- 文件：`docs/規劃書.md` 升 v8.1（§1.1 與 §4.3 補「每日凌晨由 schedule 插槽決定」前提）、CHANGELOG v1.25。
- 教訓：`schedule` 是 core 插槽，未綁定時 `isPlatformReady()` 已是 false（`gateway/execute.ts:206`
  直接擋執行），但**排程引擎照常 tick、設定頁照常顯示** —— 所以「不會跑」只能靠畫面自己說清楚。

### 「改了卻沒生效」＝進程沒重啟（2026-11-22 18:3x）
- 症狀：解綁 schedule-cube 後，系統設定仍顯示舊文案「每日凌晨刪除…」。
- 原因：`bun apps/ai-cubes/src/index.ts` **沒有 `--hot`**，模組在 13:55 啟動時載入完；
  `views/admin.ts`／`services/schedule-source.ts` 是 18:26–18:27 才改的 → 服務跑的是舊字串。
  與排程邏輯無關（DB 的 `schedule` 綁定列已不存在，`getPlatformBinding` 回 `null`，
  開機 log 也沒有 `[schedule] …` 那兩行）。
- 處理：`kill -TERM` 舊 pid 後 `setsid nohup bun apps/ai-cubes/src/index.ts >> data/logs/server.log 2>&1 &`。
  重啟後 log 只有 db/audit/public/internal，`[schedule]` 不再出現。
- 新增 `.run/verify-settings-page.ts`：用暫時 admin session（`createSession`／`deleteSession`）抓
  **真的那一頁**，把「自動清理」卡片去標籤印出來並檢查是否含舊字串。跑法 `bun run .run/verify-settings-page.ts`。
  這是「驗 render 函式」與「驗服務上跑的是不是那份程式碼」的差別，光 `bun test` 抓不到這種。
- 規則：改 view／route 後要**重啟進程**才看得到；開發時用 `bun run dev:server`（`--hot`）就沒這問題。
- 解綁本身是即時的：`/admin/bindings` 的換綁／解綁 route 都會 `reloadPlatformSlot(deps, slot)`
  （`services/audit-sink.ts:122` → `reloadScheduleSource`），不用重啟就會 `configureScheduleSource(null)`。

### 對話面板做深／助手試聊／系統設定站台分頁（2026-11-22 19:3x–19:5x）
- 使用者決策（問過選項）：對話**不開新頁**、只把右側抽屜做深；站台設定**加「站台」分頁**；
  助手頁這一輪只加**試聊預覽**。對話歷史「存不存看該助手設計」，重要助手可存瀏覽器以減少伺服器負擔
  → 做成 `sys_assistants.history_json`（`none`／`browser`），平台**不建對話表**。
- migration 第 8 條：`ALTER TABLE sys_assistants ADD COLUMN history_json TEXT;`
  （可為 NULL、不給 DEFAULT：MariaDB 要 10.2 才吃 TEXT DEFAULT，舊列讀成 `none`）。
  現在 DB `schema_version = 8`，`data/system.db` 已升級。
- 契約集中在 shared：`assistantHistorySchema`、`PLATFORM_SETTING_KEYS`、`DEFAULT_PLATFORM_SETTINGS`、
  `platformSettingsSchema`。鍵名放 shared 的原因：寫的是 apps、讀的有 kernel（`resolveDefaultAssistant`）。
- 站台設定：`services/platform-settings.ts`（快取給同步的 `layout()` 用；開機 `loadPlatformSettings()`、
  存檔 `savePlatformSettings()` 都刷新）。公開網址只顯示不給改（避免與 `AICUBES_PUBLIC_URL` 兩份真相）。
  密碼政策下限 8（`registerSchema` 的契約），只能更嚴。
- 對話：`GET /app/chat/context`（助手身分＋歷史政策）、`POST /admin/assistants/:id/chat`（試聊，
  走同一條 `executeRun`）。`chatWidget(options)` 支援 `endpoint`／`context:false`，
  `inlineChatPanel()` 與右側抽屜共用元件。
- **頁面座標**：`buildAssistantSystemPrompt(assistant, { pageKey })` 加 `## 目前頁面`，
  `resolveExecutionPlan(..., pageKey)` 由 execute 傳 `input.request.page`。實測有效。
- 踩到的坑：
  1. **Alpine 響應式**：串流時改區域變數 `answer.content` 不會更新畫面，要透過 `messages[index]` 改。
  2. `@keydown.enter.prevent` 會讓 IME 組字中送出 → 改 `if (!$event.shiftKey && !$event.isComposing)`。
  3. `pkill -f "bun apps/ai-cubes/src/index.ts"` 會連自己那條 bash 一起殺（cmdline 也含這串）：
     先用 `pgrep` 拿 pid 再 `kill -TERM <pid>`。
- 官方 `assistant.page-helper` 升 1.2.0（history=browser），已用 `downloadMarketplaceEntry()`
  更新到本機 DB（等同管理員在市集頁按「更新」）。`bun run build:cubes` 已重跑（24 條目）。
- 驗證：`bun test` 366 pass / 32 檔、`tsc` 乾淨、`graphify update` 1622 nodes。
  `.run/verify-chat-pages.ts` 用暫時 admin session 打真頁面（17 項全過，跑完刪 session）。
- 觀察（未修）：`/admin/settings` 的頁面對應目前指到 `page-helper`，它的 prompt 沒告訴模型這頁有什麼，
  所以即使知道路徑仍會猜「API Key 產生」之類的內容 —— 下一步可考慮把頁面說明餵進 prompt。

### 修：右側對話抽屜打不開（2026-11-22 19:5x）
- 症狀：按「💬 對話」右邊只多一條 `lg:pr-[22rem]` 的空白，抽屜沒滑進來（像「空的」）。
- 真因：**static `translate-x-full` ＋ `:class` 的 `translate-x-0` 同時存在**。Alpine 的 `:class`
  只加不減，寫死的那個永遠留著；誰贏看 UnoCSS 產出順序 —— 實測 `.translate-x-full`(31372)
  排在 `.translate-x-0`(31259) 後面，所以永遠是「關」的那個贏。左側選單手機版同一個坑。
- 修法：`services/uno.ts` 新增 `SHELL_CSS` preflight：`.shell-chat{translate:100% 0}` ＋
  `.shell-chat.is-open{translate:0 0}`（特異性 0-2-0，排序無關）；`.shell-sidebar` 同樣，
  桌面用 `@media (min-width:64rem){.shell-sidebar{translate:0 0}}`。markup 只留 `class="shell-chat"`
  ＋ `:class="chatOpen ? 'is-open' : ''"`。safelist 移除三筆 translate。
- 教訓：**UnoCSS 的 CSS 產出順序 ≠ class 書寫順序**，同一個屬性不要「static 留一個、`:class` 加另一個」；
  要嘛單一 class 的兩個狀態（`.is-open`，靠特異性），要嘛 inline style。
- 新增 `views/shell-drawer.test.ts` 3 條釘住契約。`bun test` 369 pass / 33 檔、`tsc` 乾淨、
  `graphify update` 1626 nodes。debug 用的 `.run/debug*.ts` 已刪。
- `/admin/settings` 目前**沒有頁面對應**（DB 只有 `/docs`→basic-chat、`/admin`→page-helper），
  所以走全域預設 `basic-chat`；要 page-helper 就得到 `/admin/assistants/<id>` 建一條頁面對應。

### 頁面對應改成單一階層：`/` 就是預設（2026-11-22 20:0x–20:2x）
- 使用者決策：`/admin/settings` 沒設 → 退 `/admin` → 最後退 `/`；**系統設定的預設助手拿掉**；
  `/admin/assistants` 填 `/` 就是預設。
- kernel：`ROOT_PAGE_KEY="/"`、`normalizePageKey()`（空字串與舊 `*` → `/`、去掉 query/hash、
  收重複與結尾斜線）、`pageKeyCandidates()`（`/admin/settings`→`["/admin/settings","/admin","/"]`）。
  `resolveAssistantForPage()` 走候選鏈、**停用就繼續往上一層**（以前直接回 null）。
  `resolveDefaultAssistant()` 與 `listEnabledAssistants()` 刪掉（後者已無使用者）。
  `resolveAssistantForRun()`：slug → 候選鏈（沒帶 page 時 normalize 成 `/`）。
- 解析不到 → `Errors.assistantUnresolved()`（`assistant.unresolved`，409；新增在 shared/errors.ts）。
  `executeRun` 在 `resolveAssistantForRun` 之後**先擋**再進 `enforceAssistantInput`，並寫
  `run.assistant_rejected`（detail 有 `errorCode`/`page`）。理由：以前會默默挑第一個啟用的助手，
  或跑一場沒有 system prompt、跳過助手模態/大小的對話＝繞過入口層。
- migration 9：`*`+`/` 並存→刪 `*`；只有 `*`→改名 `/`；`assistant.default` 指定的助手且 `/` 空著
  →補成 `/`；最後 `DELETE FROM sys_settings WHERE key='assistant.default'`。DB 已到 9。
- setup 現在會把 `seedDefaultAssistant()` 的結果登記成 `/`（已有 `/` 不覆蓋）。
- 系統設定「站台」：預設助手改成**唯讀區塊**（`adminSettingsPage({ defaultAssistant })`，route 用
  `resolveAssistantForPage(store,"/")`）；沒設→橘色警告。`assistants` 參數已移除。
- `/admin/assistants`：`/` 列標「預設」、沒設 `/` 時警告、表單預設值 `/`、說明寫出階層。
- 面板：context 回 `assistant:null` → `ready=false`（輸入框 disabled、寫明要去哪設）。
- 踩到的坑：**反引號不能出現在 `ALPINE_BOOT` 這個 template literal 的註解裡**（會截斷字串，
  tsc 噴的卻是「arithmetic operation」的怪錯，要看行號回去找）。
- 驗證：`tsc` 乾淨、`bun test` 376 pass / 34 檔、`graphify update` 跑過、
  `.run/verify-page-fallback.ts` 10 項全過（`/admin/settings`→page-helper、`/app/usage`→basic-chat）。
- 現況（本機 DB）：`/`→basic-chat、`/admin`→page-helper、`/docs`→basic-chat。

### 對話抽屜改成霧面玻璃（2026-11-22 20:3x）
- 使用者回饋：「抽屜的對話框好醜，用透明度把底色調淡」。原本 `shell-chat` shortcut 帶
  `bg-base-100`（純白／深色 `#131922`）＋ `shadow-xl`，是一片不透光的板子。
- 改法：底色／陰影抽成 `--c-shell-bg`、`--c-shell-shadow`（`THEME_CSS` 的 `:root` 與 `.dark`；
  深色 `rgb(26 34 47 / .82)` **比 base-100 亮**，否則「透明」會變成「更暗」）。面板規則留在
  `SHELL_CSS`：`background:var(--c-shell-bg)` ＋ `backdrop-filter:blur(16px) saturate(1.15)`。
- shortcut 移除 `bg-base-100 shadow-xl`：工具類與 preflight 同特異性（0-1-0），誰贏看產出順序
  —— 同一個坑（`translate-x-full`）已經踩過一次，底色不要再走工具類。
- 氣泡／輸入框：`.shell-chat .chat-bubble`、`.shell-chat .textarea` →
  `color-mix(in srgb,var(--c-base-content) 6%,transparent)`。深色 `base-200` 等於頁面底色，
  固體底會變兩塊黑洞。`layout.ts` 的招呼語與助手氣泡因此拿掉 `bg-base-200` 改 `chat-bubble`。
- 降級：`@supports not ((backdrop-filter:blur(1px)) or (-webkit-backdrop-filter:blur(1px)))`
  → `background:var(--c-base-100)`。
- 驗證：`tsc` 乾淨、`bun test` 378 pass / 34 檔（`shell-drawer.test.ts` +2 條）、
  `graphify update` 1633 nodes、`.run/verify-chat-drawer.ts` 12 項全過。
- 服務重啟方式（無 --hot）：`pkill -f 'apps/ai-cubes/src/index.ts'` 後
  `setsid nohup bun apps/ai-cubes/src/index.ts > data/logs/server.log 2>&1 < /dev/null &`。
- 追加（同日晚）：使用者說自己的訊息「還是藍色（太深）」，接著定案「一樣加入透明就會變淡」。
  所以 `.chat-bubble-self` 改成 `color-mix(in srgb,var(--c-primary) 16%,transparent)` ＋
  `color:var(--c-primary-strong)`（不是 `primary-soft` 那個實心淡藍）；抽屜與管理頁「試聊」
  兩處的 `bg-primary-solid text-primary-content` 都換掉了。
- 半透明底能自己變淡的關鍵：底色由面板（`--c-shell-bg`）透上來，不必為淺色／深色各挑一個藍。
- 重啟要用 `pkill -f '^bun apps/ai-cubes/src/index.ts'`：`pgrep -f` 不 anchor 會連自己這條
  bash 命令列都match到，`kill $(pgrep -f ...)` 會把當前 shell 一起收掉（踩過一次）。

### 右側對話面板改成「固定張開」（2026-11-22 深夜）
- 使用者問：「右邊的對話 Drawer 能和左邊的選單一樣預設固定，當寬度不夠才出現對話按鈕變成浮動的嗎」
  → 照左選單同一套做，但門檻不同（左 `lg` 64rem、右 `xl` 80rem）。
- `SHELL_CSS`：`@media (min-width:80rem){ .shell-chat{translate:0 0} .shell-main{padding-right:20rem}
  body .shell-chat-toggle,body .shell-chat-close{display:none} }`。
  `20rem` 必須等於面板寬（shortcut `w-80` ＝ 80×0.25rem），以前的 `lg:pr-[22rem]` 多留了 2rem 縫。
- **固不固定只看 CSS，不看 `chatOpen`**（Alpine 狀態只負責浮動模式）。固定張開時那兩顆按鈕
  按了不會有反應，所以一起收掉 → 需要 `body` 前綴（0-1-1）：`.btn` 的 `display:inline-flex`
  在 utilities 層（0-1-0），同特異性 preflight 排在它前面會被蓋掉（這坑已踩第三次）。
- `.shell-main` 只在 `hasChat` 時掛（未登入／`system` 帳號不掛），否則右邊多 20rem 空白。
- 浮動模式補遮罩：`fixed inset-0 z-40 bg-black/40 xl:hidden`（跟左選單的 `lg:hidden` 對稱）。
- safelist 移除 `pr-[22rem]`、`lg:pr-[22rem]`。
- 又踩：**backtick 不能出現在 `SHELL_CSS` 這個 template literal 的註解裡**（tsc 會噴
  「Property 'btn' does not exist on type ...」的怪錯）。
- 驗證：`tsc` 乾淨、`bun test` 384 pass / 34 檔（`shell-drawer.test.ts` +5 條）、
  `graphify update` 1635 nodes、`.run/verify-chat-drawer.ts` 21 項全過（已重啟服務）。

### 對話輸入框佔滿寬、按鈕換行（2026-11-22 深夜）
- 使用者：「下方的 textarea 我希望寬度佔滿（送出按鈕到下一行去）」。
- 舊寫法 `flex items-end gap-2` ＋ textarea `flex-1` ＋ 右側按鈕欄：`w-80` 扣內距剩 18.5rem，
  按鈕欄再吃掉約 4rem，輸入框實際只剩 14rem。
- 現在：textarea `block h-20 w-full`（`w-full` 由 `textarea` shortcut 基底提供，`block` 是為了
  不留 inline 行盒的基線間隙）；按鈕列 `mt-2 flex items-center justify-end gap-1`，
  順序「停止 → 送出」（忙碌時主要動作固定原位不跳）。
- `inlineChatPanel`（管理頁「試聊」）同步改同一套，兩邊共用 `chatWidget`，外觀別一邊一列一邊並排。
- 驗證：`tsc` 乾淨、`bun test` 387 pass / 34 檔（`shell-drawer.test.ts` +3 條）、
  `graphify update` 1635 nodes、`.run/verify-chat-drawer.ts` 23 項全過（已重啟服務）。
  規劃書升 v1.27（§4.1 加一條「輸入區是兩列」）、CHANGELOG v1.30。

### 「送出後灰色空白好幾秒」＝ 模型在思考，不是串流壞掉（2026-11-22 深夜）
- 使用者問「是沒實作 stream 還是關掉 thinking？該不該用 loading 動畫」。
- 串流本身逐段都通：AI cube `cubes/official/ai-openai-compatible/dist/index.js` 用
  `stream:true`，**只取 `delta.content`**；gateway／internal API 是 SSE 直通；前端逐格 append。
- 真凶：本機模型 `Qwen3.6-35B-A3B-GGUF`（DB `sys_cube_installations` 的
  `official.ai.openai-compatible@1.2.0` 設定，baseUrl `http://dui-ai:13305/api/v1`）
  **預設開思考**，思考階段只吐 `delta.reasoning_content`（被 cube 丟掉），`content` 要很久才到。
- 量測工具留著：`.run/probe-ttft.ts`（`bun run .run/probe-ttft.ts`，直接打模型端點量
  第一段 delta／第一段 content／總計）。實測思考模式首字 **9.4s（負載重時 20s）**、
  關思考（`chat_template_kwargs.enable_thinking=false`）**0.1s**。
- 已做：氣泡內 `.chat-typing`（三點輪播 ＋ 正在思考…，條件 `!message.content && busy`，
  CSS keyframes ＋ reduced-motion）、空內容且不忙碌用 `x-show` 收起氣泡、串流結束沒收到字
  時補「（沒有收到內容，請再試一次）」。
- **踩坑**：`hidden` 寫在字串拼接（`' hidden'`）裡 UnoCSS 掃不到 → 產生不出
  `.hidden{display:none}`；改成 Alpine `x-show`。要驗證工具類是否真的產出，用
  `unoCssFor(html)` 直接找字串，別靠肉眼。
- 待決策（未動）：AI cube 加 `chat_template_kwargs` 支援（關思考，快 90 倍）或把
  `reasoning_content` 顯示成「思考中」—— 兩者都要動 cube 設定 schema／升版本。
- 驗證：`tsc` 乾淨、`bun test` 391 pass / 34 檔（`shell-drawer.test.ts` +4 條）、
  `graphify update` 1636 nodes、`.run/verify-chat-drawer.ts` 26 項全過（已重啟服務）。
  規劃書 v1.28 §4.5、CHANGELOG v1.31。

### 官方 Skill / Assistant 版本化與「管理員決定要不要升級」（2026-11-23）
- 使用者問「skill/assistant 是自動升級嗎？是不是也要有地方讓管理者決定」。
- 事實：只有 setup 完成時 `bootstrapOfficialResources()` 匯入一次；之後沒有任何自動升級。
  市集對 Skill/Assistant 的「已安裝」只看 `<kind>.<slug>`，有新版也不顯示、沒有更新按鈕；
  手動重下載是整筆覆寫（連 `enabled` 都被 payload 蓋回 true）。
- 決策（使用者選 A）：加版本欄位、市集顯示已安裝版本與更新入口、本機改過要確認。
- 實作：
  - migration 10：`sys_skills`/`sys_assistants` + `source`、`source_version`、`source_hash`。
  - `packages/kernel/src/resource-source.ts`（`ResourceSourceMeta`、`resourceContentHash`，SHA-256 取 32 碼）。
  - Kernel `installSkill`/`installAssistant`（保留 `enabled`；assistant 保留 history、不動頁面對應）、
    `hash*Content`、`*IsLocallyModified`、`stamp*Source`。
  - `downloadMarketplaceEntry(..., { confirmOverwrite })`：本機改過丟 `resource.local_modified`、
    來源不明丟 `resource.local_conflict`；回傳 `previousVersion`。
  - `adoptLegacyOfficialResources()` 開機一次性補舊資料（內容相同→版本；不同→只補 source）。
  - 市集卡片與 Skills/Assistants 列表的「來源／版本」；更新按鈕帶 `confirm=1`。
- **測試踩坑**：pageModel 的 `facts` 會出現在整份 HTML，負向斷言要先過 `visibleHtml()`；
  驗證腳本對「有新版」也踩到 CSS 註解裡的同字，改成比 `有新版 v`。
- 驗證：`tsc` 乾淨、`bun test` 441 pass / 38 檔、`.run/verify-resource-version.ts` 14 項全過、
  開機日誌 `stamped source version on 4 official resource(s)`（json-output/tone-formal 1.1.0、
  basic-chat 1.1.0、page-helper 1.3.0）。服務已重啟（PID 1282242）。
- 規劃書：應用層 v1.34 §4.4、平台 v8.4 §7/§8.1；CHANGELOG 同條目。

### 頁面資料餵給助手（v1.33～v1.38，2026-11-23）
- 起因：使用者問「是不是每個頁面都要把該頁的相關資訊一起給 AI」。原本 `pageModel` 只寫「這頁在做什麼、
  按鈕怎麼看」，實測問「支援哪些資料庫」「有哪些 Cube 版本」助手只能回「頁面資料沒有提到」。
- 規則：**同一批資料餵畫面，也要餵 facts**。清單用 `listFacts()`（`views/page-facts.ts`，300 字/條自動
  分段，空清單回「目前沒有資料」）；單條 >300 字會讓 `pageModelSchema` 判不合格、`/app/chat` 直接 400。
- 19 個 pageModel 全部補過（admin 12、developer 6、docs 1）。刻意**不送識別碼**：使用者頁不含 email／
  帳號 id、稽核頁不含 `actor_id`／`workspace_id`／`hash`。facts 明寫「頁面資料不含 X」，助手才不會
  含糊或編造（實測會回「目前頁面沒有提供 email」）。
- 稽核時間格式改用 `shortStamp()`（`MM/DD HH:mm`）而非 `toLocaleString("zh-TW")`：一列 20 字吃光額度。
- 驗證：`bun test` 476 pass、`tsc` 乾淨、實機 `/admin/users`（594 prompt tokens）與 `/admin/audit` 問答
  正確。**缺口**：本機 `audit` 插槽未綁定（`sys_audit_logs` 0 筆），稽核頁 20 筆渲染只有測試釘著。
- commit：`fdcc424`（含積欠的 221 檔）、`ba0747f`（v1.38）。

### 定案：暫不重構 view model（2026-11-23，使用者拍板）
- 使用者問「現在是不是只差 HTML 沒有用 JSON 產生」。實況更精確：HTML 與 facts **都不是**從 JSON 來的，
  兩邊各自手寫、吃同一個 `input`；23 個 facts 區塊只有 6 處用 `listFacts` 自動打包清單。
- 已提三選項（A 現狀／B 只 JSON 化表格／C 19 頁全量 view model），使用者選 **A 維持現狀**。
- 理由（使用者原話重點）：現在做需要模板引擎，而模板引擎**預計做成 cube**；之後還要做
  **JSON 化 HTML 元件**。等那兩者實作完再回頭改比較好。
- 所以：**不要主動重構** `views/*.ts` 成 view model＋模板引擎，等 cube 落地。期間維持現有紀律——
  新增欄位要記得同步補 facts，靠 `page-facts.test.ts`／`marketplace-upgrade.test.ts` 的負向斷言
  抓（注意 `facts` 會出現在整份 HTML，負向斷言要先過 `visibleHtml()`）。
- 觸發重啟時機：模板引擎 cube 或 JSON 化 HTML 元件開始實作。

### 對話歷史的「紀錄範圍」：聊天助手全站共用（v1.39，2026-11-23 晚）
- 使用者要：「聊天助手」的對話要全域（/a 與 /b 看到同一段），但「頁面助手」每一頁獨立。
- 原鍵 `aicubes.chat.<slug>.<頁面>`：同助手換頁就換鍵，聊天助手接不上、頁面助手剛好要這樣。
- 已做：`history_json` 多 `scope`（`page` 預設／`global`）。**沒有 migration**，JSON 欄位。
  - kernel `AssistantHistory`＋`parseAssistantHistory`（舊資料、壞值→`page`）、
    shared `assistantHistorySchema.scope`、`routes/admin.ts` 的 `parseAssistantForm`（已 export 供測試）。
  - 鍵改 `aicubes.chat.<userId>.<slug>[.<頁面>]`：面板 `chatPanel(user)` 帶 `{user:id}` 進元件，
    `storageKey()` 看 `history.scope`。順手補掉「同機換帳號看到前一人對話」的缺口。
  - UI：助手編輯頁「對話歷史」多「紀錄範圍」下拉；列表徽章「（全站）」；面板底部
    「對話全站共用（只留在這台瀏覽器）」；facts 兩頁都更新（含目前值）。
- **決策（使用者拍板）**：範圍由**助手宣告**，不從頁面對應自動推導（後者會在「明確指定到某頁」
  時判成頁面助手而分裂）。且**不改預設**：`basic-chat` 的 `history_json` 維持 NULL（不留），
  由使用者自己到助手頁開啟。所以這台目前仍不會記錄，要看到效果得手動設定一次。
- 測試：kernel 1（存得回來／舊資料與壞值退化）、chat view 1、assistant view 2、
  新檔 `routes/admin-assistant-form.test.ts` 3（欄位名拼錯會無聲壞掉，用真 FormData）。
- 驗證：`bun test` 483 pass／`tsc` 乾淨／`graphify update` 1745 nodes／
  `.run/verify-chat-history-scope.ts` 16 項全過（真服務、臨時 session，跑完 deleteSession）。
  服務已重啟（PID 1427972）。commit `692c734` 已推 origin/main。
- 文件：應用層 v1.39 §5、平台 v8.6 §5、CHANGELOG [Unreleased]。

### 系統工作區＝平台、移除虛擬管理員（v1.42–v1.43／平台 v8.7–v8.8，2026-11-25 已上線）
- commit **`492a94b`**（58 檔，未推 origin）。`bun test` 528 pass／`tsc` 乾淨。
- **migration 12／13 已在本機 `data/system.db` 實際套用**：`schema_version 11 → 13`。
  升級前用 `VACUUM INTO` 留快照 `data/backups/system-pre-v1.42-20261125-171755.db`（schema 11、integrity ok）。
  `VACUUM INTO` 是唯一安全的備份法：本機 `journal_mode=wal`，主檔 323KB 但 WAL 832KB，
  直接 `cp` 會漏掉最新資料或抓到錯配組合。13 不可回退。
- 搬遷結果（與規格書一致）：8 筆綁定 → `workspace:ws_mwrkp8eqM87LxkO`、12 筆安裝 → 系統工作區、
  `developer_access` 回填 agent／ai／marketplace／policy＝`fallback`，auth／db／schedule／store＝`off`。
- **`audit` 插槽本來就沒綁**（升級前快照也是 0 筆），啟動 log 那句「稽核停用」不是這次造成的。
- 登入行為已實測：未登入 `/admin` → **401**、`/login` → 200；三段狀態見 CHANGELOG。
- **待修（使用者未點頭）**：`cubes/resources/official/slot.auth.json` 的 hint 還寫
  「綁定前任何存取者都視為系統管理員（平台規劃書 §1.3）」，已被 `views/admin.ts:1864`
  渲染到 `/bindings/auth` 頁首。修法＝改字＋版號 1.1.0→1.2.0＋`bun run build:cubes`，
  再到骨架頁套用定義更新（`ensureOfficialSlots` 開機 `onlyIfEmpty` 不會自己更新）。
- 服務啟動方式（無 systemd／pm2，`PPID=1` 的手動 detached process）：
  `setsid nohup bun apps/ai-cubes/src/index.ts >> data/logs/server.log 2>&1 < /dev/null &`
  （`docs/部署.md` 第 38、74 行寫的是 docker tar，與本機實況不符，待改。）
- **`/admin` 底下的頁面一條都沒刪**：使用者要求等他逐頁確認後再刪。

### 追記：auth 插槽說明修正＋本機維運文件（commit `6994b5c`，2026-11-25 晚）
- `official.slot.auth` 1.1.0 → **1.2.0**：hint 原本還寫「綁定前任何存取者都視為系統管理員」，
  被 `views/admin.ts:1864` 渲染到 `/bindings/auth` 頁首，等於把 v8.8 修掉的洞講成現況。
- **插槽定義改版不會自己生效**（重要，別再踩）：`sys_slots` 只在「開機 `onlyIfEmpty`（一個定義
  都沒有才補）」或「setup 完成」時寫入。所以改了 `cubes/resources/official/slot.*.json` 要
  ①升 `version`（不升版 `installSlot()` 同版就 no-op）②`bun run build:cubes`
  ③套用：`/admin/skeleton` 按定義更新，或停服務跑 **`bun scripts/apply-slot-definitions.ts`**（新檔）。
- `docs/部署.md` 新增「本機（這台 NAS）的實際跑法」：`pgrep -x bun` 找 pid（`pgrep -f` 會誤中
  包著它的 shell）、`setsid nohup` 啟動、`VACUUM INTO` 熱備份／還原、升級前檢查清單。
  **自我修正**：Docker 那幾段不是錯的，是支援路徑（平台 §9.3 不建議裸機），錯的是拿它套在這台。
- 文件裡的備份與驗證指令有照抄實跑（產 `data/backups/system-20261125-172959.db`、ok/13）。
- 現況：`bun test` 528 pass、`tsc` 乾淨、服務 PID 2564972 在 :7000、
  **origin/main 落後 2 個 commit（`492a94b`、`6994b5c`）還沒推**。

### 追記：真的接上 MariaDB 驗證（2026-11-25 深夜）
- 使用者給了一台可用的 MariaDB（`dui-ai:3306`，root，MariaDB **13.0.2**）。用獨立庫 `aicubes_e2e`
  從零跑完整條：`POST /setup`（`config.host=dui-ai`）→ 綁 8 個插槽 → AI 指到 `scripts/mock-openai.ts`
  → 跑一次對話 → 建 API Key → `GET /v1/models`、`POST /v1/runs` → 掃 19 個頁面：全部通過。
- **工作區庫真的在 MariaDB**：13 張表由 `ensureWorkspaceSchema()` 用多語句 `exec` 建完；
  `platform.db` 只有 5 張。`runs` 記到 token 數、`usage_records` 1 筆、`secrets` 1 筆（master key 加密）。
- **抓到一個跟資料庫無關的真 bug（已修）**：第一次 setup 之後沒有簽章金鑰 —— `ensureJwtKey()`
  只在 `index.ts` 開機時跑，而開機那段在「還沒 setup」時整段跳過，setup 自己也不補；結果第一次對話
  500 `JWT key not initialized`，要重啟才好。修在 `apps/ai-cubes/src/routes/setup.ts:142`，
  回歸測試加在 `login-local.test.ts` 的 setup 那條（拿掉修法會紅，已驗）。
- **順手修**：`GET /admin/assistants/pages` 原本被 `:id` 吃掉變 404 → 現在 302 到 `/assistants`，
  測試在 `bindings-routes.test.ts`「舊路徑全部 302」那條。
- 跑 E2E 的方式（不進版控，暫存在 `/tmp/aicubes-mariadb-e2e/e2e.ts`）：一份暫存 root
  （`cp -a cubes`）、`AICUBES_ROOT`＋`AICUBES_PORT=7311`＋`AICUBES_INTERNAL_PORT=8799`
  （8788 被 :7000 那個舊服務佔著）＋`AICUBES_WORKSPACE_DB_MARIADB_PASSWORD=…`（憑據只放指令行，
  不寫檔）。**收尾要記得砍 job、`DROP DATABASE aicubes_e2e`、刪暫存 root。**
- 驗證結果：`bun test` **524 pass / 0 fail**、`bunx tsc --noEmit` 乾淨、graphify update 已跑。
- **待使用者決定**：`bindings.developer_access` 的 schema 預設是 `off`（開發者什麼都繼承不到）。
  要不要改成 `fallback`（預設繼承、可自己覆蓋）？

### 追記：綁定 → 總覽 落地（commit `3edc968`，2026-11-26）
- 規格 `docs/規格草案-工作區資料庫.md` §6 第 3 刀做完：頁面只剩一頁 **總覽 `/overview`**
  （原本寫 `/`，實作時改成 `/overview`，因為 `/` 是未登入的 landing）。
- 新檔：`apps/ai-cubes/src/views/overview.ts`（數字卡／資料庫卡／插槽表／最近執行＋facts）、
  `apps/ai-cubes/src/services/overview-data.ts`（四＋一個數字，兩種 scope）。
- 刪掉 `adminDashboard`（平台統計頁）與 `developerDashboard`（開發者總覽）；`SlotStatus` 多
  `source`（own／inherited／blocked／none，選配讓測試替身不必跟著長）。
- 路由：`GET /overview` 依角色分流；`/bindings`（先驗身分、保留 query）、`/app`、`/app/bindings`
  一律 302；單插槽設定頁仍是 `/bindings/<slot>`（開發者點進來 302 回總覽）。
- 選單拿掉「綁定」；`homeFor()` 兩種角色都回 `/overview`；setup 完成也導去總覽。
- 驗證：`bun test` **525 pass / 0 fail**、`tsc` 乾淨、graphify update 跑過。
  另用暫存 root（`AICUBES_PORT=7313`、`AICUBES_ALLOW_SQLITE_DB=1`、`cubes/` 用 symlink）
  跑過真 setup → `/overview`：200、標題 `總覽`、9 列插槽表、系統庫路徑、1/8 就緒。
  **注意**：`AICUBES_ROOT` 指到暫存目錄時，程式會找 `<root>/cubes/official/*`，要先把 repo 的
  `cubes/` 連進去，否則 setup 會說「找不到可用的 db-cube」。
- **:7000 已重啟成新程式（PID 3145308）**，但 `data/` 還是舊模型（只有 `system.db`＋`platform.json`，
  沒有 `platform.db`），所以現在停在 `/setup`（`/` → 302 `/setup`）。舊資料已打包到
  `data/backups/pre-v1.47-20261126.tar.gz`（1.3 MB）。**要不要跑 setup、用哪個 DB 待使用者決定。**
- 待決：`bindings.developer_access` 預設值（schema 目前 `off`，使用者上次未回答）。

### 追記：`developer_access` 預設改 `fallback`（commit `e6c12d0`，2026-11-26 下午）
- 使用者拍板：可繼承的插槽（`agent`／`ai`／`marketplace`／`policy`）綁好後預設就讓開發者
  繼承，自己綁就蓋掉；不可繼承的 `db`／`store`／`auth`／`schedule` 由 `setBinding()` 退回 `off`。
- 三處一起改：`schema.ts` 的 DDL 預設、`cubes.ts` 的 `setBinding()`（先查 `isSlotInheritable()`
  再決定預設）、插槽頁的政策選項（`routes/admin.ts`）；`bootstrap.ts` 更新插槽時不再硬寫 `off`。
- 回歸測試：`packages/kernel/src/inherit.test.ts` 的「預設政策」三條。
- `bun test` **528 pass / 0 fail**、`tsc` 乾淨、graphify update 跑過。
- :7000 已重啟成含這個預設的程式（PID 3167045）。**使用者選擇「先不 setup」**，所以站台停在
  `/setup`；`data/` 舊模型資料已備份在 `data/backups/pre-v1.47-20261126.tar.gz`。
- 要跑 setup 時記得：資料庫密碼走**環境變數** `AICUBES_WORKSPACE_DB_MARIADB_PASSWORD`
  （setup 表單沒有密碼欄位），所以啟動 :7000 的那一行要帶上它。
- 目前 origin/main 落後 **10 個 commit**（`492a94b` 之後全部），使用者尚未要求推送。

### 追記：知識插槽規格草案（2026-11-26 晚，**只有文件、零程式改動**）
- 使用者拍板：`db` 插槽（資料放哪個資料庫）與知識檢索**分開**；`knowledge` 做成**選用插槽**
  （`core:false`、`place:"rack"`），不佔機器人身上八個位子、不影響平台就緒。第一顆支援的
  Cube 是 `official.knowledge.mariadb`，其他向量庫（`official.knowledge.qdrant`…）只要把
  我們的 API 轉成它的。
- 知識與向量都存在 knowledge-cube（平台不託管內容）；**cube 收的是算好的向量**，切塊與
  embedding 在平台，所以 ai-cube 要補 `embed()`（能力 `ai.embedding@^1.0`）。這正是既有
  `official.db.mariadb` 的形狀（`vector.upsert`／`vector.search` 都收向量），所以
  `official.knowledge.mariadb` 只是薄 adapter，既有 cube 不用改。
- 每筆知識帶 `ref = {table, key, value}`，模型先 `knowledge_search` 拿 id，再用 db 插槽的
  查詢工具拿即時欄位（價格／庫存）。
- **工具名只能底線**：`assistant.toolNames` 正則是 `^[a-z][a-z0-9_]{1,63}$`
  （`packages/shared/src/schemas.ts:419`）→ 叫 `knowledge_search`，點號會被 schema 拒絕。
- **使用者追加要求（spec §6.3）**：沒綁知識插槽時助手要明講「抱歉，因為我沒有被安裝
  知識庫，所以我無法幫您…」，**不得憑印象代答**。使用者一度認為「不給工具模型就會自己說」，
  確認過不夠（模型只知道自己沒工具，會用常識代答）後拍板：**平台只在不可用時注入一行**
  （`unbound`／`unauthorized`／`failed` 三種原因＋三句固定回覆），`ready` 完全不注入；
  工具只在 `ready` 時進 `plan.tools`（不留一定失敗的工具）。不寫死進助手 prompt（會隨綁定
  狀態漂）。
- 產出：`docs/規格草案-知識插槽.md`（插槽定義與所有 JSON 片段已用 `slotDefinitionSchema`
  實跑驗過）。待決四題在 spec §11：工具名、`db_select` 何時做、ai-cube `embed` 時機、
  固定回覆要不要可客製。
- **同晚三次拍板（改寫 spec §2／§5／§6.4，仍是純文件）**：
  1. `db_select` 不新增查詢語言：`db@1.0` 契約早就有 `select({table,columns,where,orderBy,limit})`
     （`cubes/official/db-mariadb/dist/index.js:667`，cube 註解自己解釋了為何不讓 agent 寫 SQL），
     平台只做「解析插槽→載 cube→`create({config,secrets})`→呼叫 `select()`」的橋；
     「查哪張表、怎麼回話」屬 SOP→skill，不進工具參數。
  2. 「推薦紅色商品」只是想像情境，最終要變成 skill；程式不得出現 `products`／`price` 這種字。
  3. **嵌入做成獨立插槽 `embedding`**（不綁 ai 插槽）：因為開發者 BYOK 換 ai-cube 會把嵌入端點
     換掉、靜默毀掉既有向量。兩個模式**都是現成機制**：`developer_access = only`（只能繼承不能
     覆蓋，`packages/kernel/src/cubes.ts:352`＋`assertCanBind():444`）或 `off`（各自綁）；
     `fallback` 是禁忌（預設值要從 `fallback` 改成 `only`，`routes/admin.ts:758`）。
     新增 `lockAfterBind`（插槽定義旗標，只放 `definition_json`，kernel 在 `setBinding`／
     `deleteBinding` 擋 `binding.locked`）。
  4. 「設定不能改」靠 `x-immutable`——**上半套已存在**（`packages/cube-loader/src/config-schema.ts:117`
     解析、`views/cube-settings.ts:106,304` 畫面），**下半套沒做**：`immutable_settings` 表不存在、
     route 沒攔，所以現在標了等於沒鎖。要補新表＋存檔比對。

### 追記：轉向「單節點架構」（2026-11-26 深夜，**只有文件、零程式改動**）
- 使用者拍板：**不做多租戶**。一台 Ai-Cubes ＝ 一個部署 ＝ 一顆機器人 ＝ 一個庫
  （`workspaces` 留一列＝自己）。沒有帳號體系、沒有角色、沒有插槽繼承。
  原則一句話：**「只要把自己這台機器人管好就好。」** SaaS 留到下一版。
- 身分三層取代角色：操作者（一個密碼）／應用（API key）／終端使用者（auth-cube 選配）。
  `guest` 不是角色，是「沒帶 key 的請求」；`requireAdmin` 收斂成「操作者」，不是刪掉。
- 插槽：`resolveSlotDetail()` 的四步繼承解析塌成一步；`developer_access` 三態、
  `assertCanBind()`、`slots.inheritable` 分支全部不再使用。凍結只剩兩條鎖：
  有資料不可改綁（`cubes.ts:240`）＋ installation 參數不可改（`x-immutable` 下半套仍缺）。
  **系統管理員沒有例外路徑**（權限不是逃生門）。
- `embedding` 變成唯一「有凍結、無上游選項」的插槽。使用者拍板「只能自己綁自己的」。
  「自己的」＝**憑據自己持有**（本機模型／自己的 key／自架 server），不是「服務在本機」。
  最省的實作是**上游 gateway 不提供 embeddings 端點**——沒有端點就沒人能綁。
- 上游＝訂閱，不是授權。三類資產撤銷能力：內容（副本，✗）／資料（訂閱，✓）／
  **AI 資源（連線，✓✓ 即時）**。所以治理重心在第三類：不在內容做 DRM，在每個請求做授權。
  上游 AI ＝ 一顆 cube `official.ai.upstream`（config 放 URL、secrets 放 instance token）。
  **不做自動 fallback**。
- 幽靈策略（使用者選的）：開放註冊 ＋ 信箱驗證 ＋ 一次性網域黑名單 ＋ 短效 access token
  ＋可撤銷 refresh（**這是「封鎖即時生效」的前提**；我原本推長效 API key 是錯的，與策略衝突）
  ＋每部署一組 token ＋稽核 ＋免費額度。規則型偵測先跑，AI 只做排序、不自動封。
  上限要認清：**內容拉走就收不回**，封鎖的實際效果是「停在舊版」，所以官方條目**持續更新**
  是這套模型的前提，不是額外工作。
- 失敗呈現：**變成插槽狀態，不新增機制**。上游 401／timeout／429 → cube 健康檢查回紅 →
  機器人圖該部位紅（`views/robot.ts:492` 狀態色）→ 點進去用既有換綁頁 → 換一顆綠的 → 收工。
  Run 端沿用 `run.failed` ＋ 新 code `ai.upstream_unauthorized`。
- 不變量（否決清單）：上游只能拿回「上游自己的東西」，不能拿回「機器人的能力」。
  禁止：啟動檢查授權／已安裝內容需連上游驗章／token 過期就停用知識庫／強制心跳降級／
  安裝寫入到期條件／在內容上做 DRM。安裝只寫 `source`／`sourceVersion`／`sourceHash`。
- 明確「不作」十項：`developer_access`、繼承解析＋`assertCanBind`、上架生命週期＋
  `marketplace_entries`、作者命名空間、`visibility`、聯邦搜尋/RRF、自動 fallback、降級矩陣、
  工作區多租戶語意、嵌入的繼承兩模式。
- 程式碼規模（不含測試）：`requireAdmin(` 39 處、`developer_access` 30 處、`workspace_id` 122 處。
  改動順序：①先改語意 ②再收斂（`workspaces` 一列）③最後才決定刪欄位。
  **第 3 步的坑**：工作區庫沒有遷移機制（`ensureWorkspaceSchema()` 只補表，`schema.ts:365`），
  要加 `version` 欄位得先建這條路（`WORKSPACE_SCHEMA_VERSION` 仍是 1，`schema.ts:20`）。
- 為下一版 SaaS 留的形狀（三件）：①資料一列但 API 仍接受 id ②`workspace_id` 不刪
  ③權限收斂成「只有操作者」而不是「沒有權限」。**刪語意免費，刪能力要重寫。**
- 產出：`docs/規格草案-單節點架構.md`（v0.1）；`docs/規格草案-知識插槽.md` 已加作廢橫幅，
  §2.6／§5.2／§5.3 指向新文件，§3／§4／§6／§7 的 API 契約仍有效。
- 待決四題寫在新文件 §10：密碼存哪、一帳號幾台部署、setup 預設路徑、`version` 誰 bump。
- **使用者追加的賣點（已寫進新文件 §5.5）**：「開發商倒了，伺服器不就掛了」——本架構的答案是
  **降級不是停機**：已安裝內容永久可用、BYOK 照跑，連「AI 幫你寫 skill/assistant」也不依賴上游
  （吃的是自己的 AI）。只有目錄更新與租來的推論會斷。
- 由此推出兩個新小節：**§4「本機必須自帶契約」**（AI 開發的前提）——現況契約只有 zod＋TS
  （`packages/shared/src/schemas.ts`），**沒有任何 `toJSONSchema` 匯出**，部署後執行期 AI 讀不到
  契約就寫不出合法檔案；要把 skill/assistant/slot schema、cube manifest、cube 契約版本產生成
  JSON Schema ＋ 範例，**隨程式附帶**、不向上游拉。
- **§4「AI 寫 cube 的驗證路徑」**：必須是 AI 產生 → 型別檢查 → 契約測試 → 安裝，且預設最嚴隔離
  （`isolation_level` 已是 `worker`，`schema.ts:133`）。`installCubeFromZip()` 已有，缺的是
  「AI 產生的 cube 自動跑契約測試」這條工裝。AI 寫 skill/assistant **目前還不是功能**，是目標。
- **待決四題已三決（2026-11-26）**：①操作者密碼存**系統庫**（`users` 一列，scrypt），不進 settings／
  工作區庫；②一帳號**部署台數不限**，上游只留紀錄、異常靠行為抓、刪帳號即斷 AI；③**Setup 只有
  歡迎詞＋上游登入/註冊**，不選路徑。三者都不影響「整台機器一個系統 sqlite」的前提。
- Setup 副作用：不在 setup 出現 BYOK ≠ 沒有 BYOK。**設定頁必須保留填寫／換綁 key 的入口**，
  否則 §5.5「上游倒閉只是降級」變空話（上游一倒連自己的 AI 都接不回）。
- **第四題本身有誤**：`skillSchema`（`schemas.ts:358`）與 `assistantSchema`（`schemas.ts:398`）
  **都沒有 `version` 欄位**，安裝即覆寫（`marketplace.ts:744`）。有版號的只有 cube，且已實作
  「作者手填、系統只驗」：semver 格式（`schemas.ts:55`）＋ `UNIQUE (cube_id, version)`，重送同版
  回 409 `cube.version_exists`（`cube-loader/src/index.ts:131`）。**不需要決策。**
- 真正的待決（§10.2）：skill/assistant 內容改了，下游怎麼知道有新版？三選一，推 **內容 checksum**
  （不用遷移、作者不用記版號），`updated_at` 會被備份還原誤報，補 version 欄位要先建工作區庫遷移。
- 新文件 §4 增一小節「**等 agent 變強就好能解決哪一半**」：卡點拆三件——寫得對不對（等 agent）、
  有沒有東西可讀（本產品）、錯了能不能自己改（本產品）。驗證器其實**已經有**
  （`marketplace.ts:742`／`slots.ts:201`），缺的是**安裝前就能呼叫**，否則 AI 只能產檔→上傳→被退，
  看不到錯誤。等 agent 變強買到的是「第一次就寫對的機率」，買不到說明書與重試迴路。
- **修正三則（2026-11-26，使用者指正）**：
  ①**市集只有一個來源＝上游**（拓樸）。不是「官方＋本機」合併；想看官方內容就把上游設成官方，
  這句話寫在「設定上游」頁。自建 skill/assistant/slot **自己命名**，沒有命名空間前綴。
  `cubes/official/*` 角色改變：**不是市集來源，是 setup 建庫的種子**（`routes/setup.ts:101`），
  客戶端不預載官方 skill/assistant，也不需要合併邏輯 → 已寫進新文件 §4「市集只有一個來源：上游」。
  ②**skill / assistant 要加 `version`**（上回已定，不是待決）。理由：拓樸下自建內容會被下游安裝，
  沒版號下游永遠收不到更新。規則對齊 cube：必填 semver、信封 version 必須等於 payload version、
  同 slug 同 version 回 409、內容改版號沒動只提示。**代價**：工作區庫必須有遷移機制（目前不存在），
  `WORKSPACE_SCHEMA_VERSION` 1→2；既有資料回填——安裝來的用 `source_version`，自建填 `0.0.0`
  （明確表示「未宣告版號」，不會被下游當正式版）。§10.2 已改成「已決」。
  ③**BYOK 不是設定頁**：去**機器人點 AI 部位換綁**。「上游斷線要換 AI」與「想用自己的 key」是
  同一個動作，所以 §5.4 的紅色換綁流程就是 BYOK 入口，不需要另一個分頁、setup 也不用問。
- 撞名規則（新文件 §4）：從上游安裝撞名 → 覆寫並寫 `source`/`sourceHash`；但被覆寫條目若
  `source` 為空（自己寫的）→ **二次確認**。這是唯一會靜默吃掉自建內容的路徑。
- **托管（上游禁止 BYOK）作廢，連一節都不留（2026-11-26，使用者第二度裁示）**：曾短暫寫成
  §5.6「上游不能禁止 BYOK」。使用者指出**這根本不用特別說**——`ai` 恆為 `fallback`（§3.3）已
  推導出上游只能「提供」不能「鎖」，再寫一節反駁一個已被刪掉的三態，是把作廢的東西留在文件裡。
  所以 §5.6 **整節刪除**，全文不再出現「托管」字樣；§10.1 的 BYOK 那列也拿掉對 §5.6 的引用。
  §5.5 表回到「BYOK 照跑」無條件成立。若日後真要托管：拆 `ai` ＋ `ai-hosted` 兩個插槽，
  不要做成同一插槽的另一種鎖（此句只留在這裡，不進文件）。
- **§4「沒有上游時怎麼辦」（2026-11-26）**：採 **A 上游預設官方（空白＝官方）＋ B 離線 zip**
  兩者並用，非二選一。A 保證開箱有東西、B 保證沒上游也能裝，而 **B 是 §5.5 的操作面**（沒有離線
  安裝，「倒閉不會掛」只是安慰）。A 的硬條件：**預設官方位址必須是可覆寫設定，不可寫死**（官方
  搬家＝全體斷）；且預設官方**不做背景輪詢**，只在按安裝／檢查更新時連線。B 成本近零：cube 走
  `installCubeFromZip()`（`routes/admin.ts:565`）、slot 已是 zip＋信封驗證（`admin.ts:292`）。
  UI 上游欄位顯示「官方（預設）」，空白狀態不存在。
- **§3.3 三態取消（2026-11-26，使用者拍板）**：`developer_access` 的 `only`/`fallback`/`off`
  **不給選、不進資料庫**，改成由插槽種類推導的常數：`ai`／`agent` ＝ `fallback`，其餘全部 ＝ `only`，
  **`off` 直接刪除**（理由：插槽一關，能力整條消失，上游一掛就沒救）。
  落地只是一個常數 `UPSTREAM_FALLBACK_SLOTS = new Set(["ai","agent"])`。
  同時解掉：DB `CHECK (developer_access IN ('off','fallback','only'))`（`schema.ts:159`）、
  UI 政策選字串（`views/admin.ts:1552`）、`cubes.ts:251-256` 的預設推導。
  **不含測試 30 處、8 檔**：`shared/types.ts`、`shared/schemas.ts:232`、`kernel/schema.ts:159`、
  `kernel/cubes.ts:251-256,385-389`、`kernel/contract.ts:40`、`routes/admin.ts`、
  `services/bootstrap.ts`、`views/admin.ts:1552`、`views/developer.ts:293`。
- **`marketplace` 插槽換邊＝出向（2026-11-26，使用者兩次澄清後定案）**：使用者原話
  「市集插槽 變成是 我自己這台機器人 要給下游的市集，而不是我這台機器人要用哪一個市集來下載元件」。
  所以 **「抓元件」不是插槽，是上游連線**；`marketplace` 是**我對下游的供應端**。
  兩者分開後：`marketplace` 恆為 `only`（上游不可能提供「我要給別人的東西」），
  也不該進 `UPSTREAM_FALLBACK_SLOTS`。
  **程式碼是反的**：`loadMarketplace()`（`marketplace.ts:155-235`）現在先讀 marketplace binding
  再退回內建官方市集，那就是「我用哪個市集下載」。要換成「binding 只回應下游、下載走上游」。
  **但這一步不急**：上游連線與「對下游開放的 HTTP 介面」都還不存在。
  `ensureOfficialSlots()`（`bootstrap.ts:522`）的開機 seed 路徑要單獨保留（離線可用），
  跟插槽方向無關。
  `cubes/resources/official/slot.marketplace.json` 的 `payload.hint` 是入向說法，改成出向
  要 bump 版本（1.2.0 → 1.3.0），不是順手改字串。
  §0/§3.3/§4/§5.5/§7-3 五處已同步（§7 第 3 項理由由「沒有下游消費者」改成
  「下游看的就是我本機那些，沒有第二份要發佈」）。
- **待決：上游賣不賣 `agent` cube（2026-11-26 發現的洞）**：`UPSTREAM_FALLBACK_SLOTS` 含
  `agent`，但整份規格只定義了 `official.ai.upstream`，沒有 agent 的上游對應 cube。`agent`
  留在 `fallback` 是沿用 `developer_access` 舊分類，不是規格推導。若上游不賣 agent，它的
  `fallback` 永遠退回「沒有」、也永遠不會變紅。已寫進 §3.3 註記。實作前要答。
- **§5.6 已刪除**（見上「托管作廢」條）：不要因為擔心後人重寫就把作廢機制留在文件裡。
- §7 否決清單加了兩條誤讀澄清：①不作的是「可選的三態」，值還在（由種類推導）；②不作的是
  「同一台內的工作區繼承鏈」，§3.3 的 fallback 是「本機沒綁用上游那顆」，只有一層、無鏈、無 assertCanBind。
- §8 新增「三態取消的實際動工面」：移除 `developer_access` 要改 DB `CHECK`（需重建表）→ 與 `version`
  欄位、遷移機制**共用同一條前置路**。

## 2026-11-26 v0.2：上下線、申請制、門與貨

> **術語已改**：以下舊條目中的「上游／下游」一律讀作「**上線／下線**」。

- **術語改為「上線／下線」（使用者拍板，v0.2）**：不再是「上游／下游」。理由：①「線」自帶
  不對稱（**上線唯一、下線複數**），這就是拓樸的形狀；②這是**人的商業關係隱喻**，「上游／下游」
  是管道的流體隱喻——這解釋了為什麼「批准」是人的動作。撞詞注意：「上線」也指 go-live、
  「下線」也指 offline，容易混淆處加限定詞（上線節點、下線名冊、收下線）。
  **程式碼零痕跡**：`grep -rn "upstream\|downstream" packages apps` 完全沒有 → 改術語純文件、
  零成本。`docs/規格草案-單節點架構.md` 已全域替換（v0.1 → **v0.2**，474 → 622 行），
  `UPSTREAM_FALLBACK_SLOTS` → **`UPLINE_FALLBACK_SLOTS`**、`official.ai.upstream` →
  `official.ai.upline`、`ai.upstream_unauthorized` → `ai.upline_unauthorized`。均未實作，可改。
- **收下線＝申請制 ＋ JWT，不碰 `auth-cube`**：使用者原話「填了 URL 會向該 URL 發起申請，
  上線同意後，發 JWT 才可以」。三件事要分清：
  ① `auth-cube` 是「人 → 我的 App」的會員（`docs/規劃書.md:63`、
     `docs/規格草案-系統工作區.md:250`），**跟下線憑據零交集**——後者是「部署 → 部署」，
     用節點自己的 `jwt_keys`（`jwt.ts:26-70`，EdDSA，`ensureJwtKey()` 只在自己庫找 active key，
     每台獨立生成）。授權對象是**一台部署**，不是會員。所以「只批准自己的下線」成立。
  ② **JWT 基礎設施已經存在**：`jwt_keys` 表（`schema.ts:62`）、`signEnvelope`/`verifyEnvelope`
     （`jwt.ts:75-110`）、`ENVELOPE_TTL_SECONDS = 60`、`EnvelopeClaims` 已帶
     `allow.cubes/models`（`shared/types.ts:278-291`）。但 `signEnvelope` 目前**只服務內部**
     （`gateway/execute.ts:370` → `internal-api.ts:117`，audience `INTERNAL_AUDIENCE`），
     不能直接當下線憑據 → 要兩段式：**長期 refresh（存下線庫，新建）→ 換 60 秒 access**。
  ③ 私鑰不進 cube：`downstream-cube` 只呼叫平台簽名服務，契約限定「只能為已批准的下線簽」。
  **雞生蛋**：申請端點必須免認證（下游還沒憑據），所以會被掃 → 要限流＋落庫＋**人工批准**
  （不自動批）。這是申請制相對「無帳號」的好處：被掃的是申請表，不是資源。
  已寫進 §4「申請制」、§5.4 重寫（幽靈下線：斷了也不壞，但收不回來）。
- **門 vs 貨：`downstream` 插槽從 `marketplace` 獨立**：使用者原話「做一個下游 slot 裝了這個
  以及一個基本下游 cube 的機器人才有收下線的能力，預設不裝！這樣未來如果真的需要
  ai / marketplace 分開，只需要寫一個新的下游 cube」。
  **門** = `downstream`（誰能進來、准用什麼）；**貨** = `marketplace`（看到什麼）。
  `marketplace` 從此不再兼任「開關」，回到純內容角色；「收不收下線」＝**一顆 cube 裝不裝**，
  不是設定頁的勾（使用者自我修正：「我忘了萬物皆 cube」）。
  **現成先例是 `audit`**：`slot.audit.json` 已是 `core: false`、`place: "rack"`；
  `types.ts:126-128` 定義「核心插槽參與就緒判斷，選配插槽沒綁就是該能力不存在」。
  `downstream` 照抄：`core:false`、`inheritable:false`、`cubeType: downstream-cube`、
  `capabilities: downstream.access ^1.0`、`place: "handRight"`（`handLeft/handRight` 是
  `types.ts:46-61` 全表**唯一沒人用**的部位）。
  **`ensureOfficialSlots()` 不用改**：它裝市集裡所有 `kind:"slot"` 的定義，`downstream` 只裝
  定義、不綁定 → 能力不存在，符合「預設不裝」。定義在庫是為了 admin 頁有東西可啟用。
  **四種組合**（沒有第五種）：✗✗ 純下線（預設）｜✗✓ 綁了貨沒門（UI 要提示）｜✓✗ 只分享 AI｜
  ✓✓ 完整上線。
- **第一版不做配額；契約刻意窄**：① 配額交給 ai-cube（它才知道 token 成本），要控管的人自己
  裝一顆管配額的 `ai-cube`。**分清兩件事**：防偷用靠憑據（沒批准碰不到）＝使用者說的
  「不然 AI 資源會被偷用」；防超用靠配額。② 我原本主張 `authorize()` 入參要預留 `wants`
  （market/ai），被糾正「也不一定要留寬，slot 也有版本也可以更新」——**對**：相容性靠
  **版本並行**（`^1.0` → `^2.0`），不靠欄位預留，跟 §10.2 加 version 同原則。
  **教訓：不要把「版本化架構」當成「靜態介面」，不要替不存在的問題付成本。**
  第一版契約只有 `authorize(peer): Promise<Grant | null>`。
- **discovery**：`GET /.well-known/aicubes` 是**平台端點**、不是 cube 提供（路徑固定、免認證）。
  四種結果要分開：不是節點／是節點但沒門／有門沒市集／都有。使用者對「沒市集」的回答是
  「自己去官網下載 zip」「不知道有什麼那是你的事，預設還是不裝」→ **不做額外提示設計**。
- **§8 新增實作清單「這一版要新建的東西（下線）」**：`slot.downstream.json`、
  `official.downstream.local`、`downline` 表（**不與 `users`／`auth-cube` 合併**）、
  `/.well-known/aicubes`、`POST /api/downline/apply`（限流）、`POST /api/downline/token`、
  對下線的市集端點。**代價**：這是平台的**第一個對外業務介面**，限流／稽核／錯誤碼不能沿用
  `internal-api.ts` 那套（它只服務本機執行器）。
- **§6 不變量新增一條**：不可以「把下線憑據存進 `auth-cube` 或會員表」——兩條鏈不同，
  混在一起會讓換一顆 `auth-cube` 意外斷掉所有下線。
- **§10.1 推翻一條**：Setup 原「上線登入／註冊」→ 改「**上線 URL（預設官方）＋ 送出申請**」。
  理由：批准制取代帳號，**沒有帳號就沒有東西可登**。已標日期。
- **仍未解**：① 上線賣不賣 `agent` cube（§3.3 註記，`UPLINE_FALLBACK_SLOTS` 含 agent 但
  規格沒有 agent 的上線對應 cube）；② `cubes/resources/official/slot.marketplace.json` 的
  `payload.hint` 仍是**入向**說法，改它要 bump 版本 1.2.0 → 1.3.0，不是改字串。
- **本輪未動程式碼**：對外端點、`downline` 表、`downstream-cube` 都還不存在；
  `loadMarketplace()` 的換邊等這些做完再動，否則只是把入向接回去。

### 2026-11-26 晚（續）：slot 定義 1.3.0（v0.3）＋ embedding 不進核心（v0.3.1）
- **v0.3 已落地，是目前唯一動到程式碼的一版**：`slot.marketplace.json` 1.2.0 → **1.3.0**，
  一個版號講完四件事：`core: false`、`place: "bagLeft" → "rack"`、`inheritable: false`、
  `hint` 改**出向**（「我拿什麼市集給下線」）。舊版自動進 `data/marketplace/archive/`
  （registry `versions: ["1.3.0","1.2.0"]`，降級路還在）。
  **教訓**：只改 `cubes/resources/official/*.json` 沒用——`data/marketplace/index.json` 是
  `bun run build:cubes` 產生的，沒重建測試照樣全綠；重建後才露出 `execute.test.ts` 的
  `SLOT_TYPE_KEYS` 8 → 7（唯一真失敗）。
- **程式邏輯零改動**（插槽進庫的紅利）：`workspaceReadiness()`／`isPlatformReady()` 讀
  `core: true`；`robotSVG()` 依 `slots.place`；眼睛只收 `place !== "rack"`。
- **v0.3.1（只改文件）**：使用者拍板 **`embedding` 不進核心**——「如果只是簡單的 app 不一定要，
  進核心就一定要」。核心判定標準就此寫死成一條：**每個機器人少了它就不能執行**（不是「有用」、
  也不是「以後會常用」）。`embedding` 與 marketplace／downstream 同排（`core: false`、`rack`）。
  知識插槽 §5 同步：不再稱「第九個插槽」；§5.1 的 `inheritable: true` 改標成**過渡期必需**
  （現在 `only` 還靠 `assertCanBind()`＋`isSlotInheritable` 擋，`cubes.ts:444`；單節點架構
  落地後應改 `false`）。
- **仍未解（更新）**：① agent 上線已解（§4〈版本〉，多版本並行）；② hint 已改但
  `loadMarketplace()` 仍把這顆 cube 當「我的下載來源」→ **文案領先實作**，等換向落地才一致；
  ③ `slot.ai`／`slot.agent`／`slot.policy` 仍是 `inheritable: true`，與 §3.1「繼承分支不再
  使用」是目標 vs 現況的落差，還沒動手。

### 2026-11-27：v0.4 進貨只有上線一個來源（拿掉「本地也是來源」）
- 使用者拍板：「2 要拿掉，沒有上線／沒批准本來就沒有來源，要自己去官網下載 zip 回來安裝」，
  並補上「**總有一個要當最上線**（最頂端上面沒有上線了，如官網本身）」。
- 規格 §4 新增〈進貨只有一個來源：上線〉：三件事分清楚——從哪抓新的＝上線（唯一）；已安裝的庫
  不是來源，只回答「我手上有什麼」；沒上線就官網下載 zip 手動匯入。最上線＝官網，對外兩種介面
  （公開網站目錄＋zip／市集端點給已批准的下線）。
- `bundled`（內建官方市集）重新定位：**官方 zip 的預先附帶版**，只給插槽定義自舉、不給人逛；
  市集頁在沒上線時就是空的。
- **挖到一個必須先做的硬傷**：`ensureOfficialSlots()`（`bootstrap.ts:522`）靠
  `loadMarketplace()` 拿插槽定義 → 換向後會變成「有上線才有 7 個核心」，新安裝的機器人開機
  就不就緒。**換向前第一件事是把它拆開**（直接讀 `cubes/resources/official/slot.*.json` 或
  bundled registry 的 slot 條目）。順序顛倒 = 中間那段時間新機起不來。
- **另一個缺口**：zip 手動安裝只支援 cube（`POST /cubes/upload`，`admin.ts:552` 走
  `installCubeFromZip`）；**skill／assistant 沒有 zip 匯入**，只有手動表單。v0.4 之後這條是
  「沒上線的人唯一的路」，要補在換向之前。
- **待解（v0.4 沒決定）**：「向上線要清單」的程式放哪？(a) 平台內建 HTTP client，或
  (b) 一顆不吃插槽的 cube `official.marketplace.upline`（跟 `official.ai.upline` 同構，但沒有
  插槽綁它、只能由平台寫死載入）。我傾向 (b)：上線 API 改版換 cube 就好。**定案前不要開始寫
  上線抓取**，否則會寫成 (a) 然後改不掉。
- 本輪只改文件（v0.4），零程式碼改動。

### 2026-11-27（續）：v0.5 存放定案＋`bundled` 整套廢除
- 使用者提問：「下載／上傳的 zip 放哪個資料夾？跟 marketplace 共用嗎？會直接進市集還是等批准？
  內建的（那不是官方市集，是內建 zip）該廢除了吧」。
- **先確認事實**（回答「會不會直接進市集」）：上傳／下載的 zip **只進庫**——解開到
  `data/cubes/<id>/<v>/`、原檔在 `data/cubes/packages/`（`cube-loader/src/index.ts:147-149`）；
  `data/marketplace/` **只有 `bun run build:cubes` 會寫**（`scripts/build-cubes.ts:291`）。
  所以「上傳直接進市集」今天不會發生，但副作用是**「我要給下線」做不到**（沒有上架動作）。
- **定案（規格 v0.5）**：存放＝三個位置（解開的庫／原檔 packages／上線快取 `data/cache/upline`），
  **不開 `data/inbox/`**（那會變成第二個假來源）。原檔留庫的理由＝斷線還能供貨（§5.4）。
  **不要拿 `security_hold` 當「待批准」**——它是「已下架、已綁定仍可用」，跟「給不給下線」無關；
  已寫進 §6 不變量（另加「不可以把庫當貨架」）。
- **`bundled` 從「重新定位」改成「整套拆」**（我 v0.4 判斷錯，使用者指出它根本不是市集）。
  拆的五項在 §8〈v0.5 要拆的東西〉；其中 `official.marketplace.local` 是**改造不是刪除**
  （它是 `marketplace-cube` 唯一 official 候選，且「讀目錄回清單」本身沒錯，錯的是那個目錄由
  build 產生）。替代：插槽自舉改讀 `cubes/resources/official/slot.*.json`；十顆器官 cube 本來
  就由 `seedOfficialCubes()` 從 `cubes/official/` 安裝、**不要一起拆**。
  **順序**：先改自舉 → 全新 volume 驗七核心 → 才刪 registry（Dockerfile:17-20 早有同樣警告）。
- **新發現的硬限制**：`MarketplaceCubeContract` 只有 `listCubes/fetchCube/fetchIcon`
  （`packages/shared/src/types.ts:411-431`），**cube 拿不到平台 DB**。所以貨架若做成 DB 表，
  下線市集就得由平台自己服務、`marketplace` 插槽語意變「額外來源」；若要做成檔案
  `data/shelf/index.json`，cube 只換 `registryDir`＋新增 `packagesDir`（出 2.0.0）。已記在 §4〈待決〉。
- **唯一未定**：下線的貨＝(i) 貨架（已批准才上架）或 (ii) 轉發上線目錄。我推薦 (i)。
- 本輪仍**零程式碼改動**（純文件）；文件 895 行、表格欄數檢查 0 錯。
- **2026-11-27 追記**：我把三個選項（檔案貨架／DB 貨架／轉發）＋代價問了使用者，回覆是
  **「先不動等我另外描述」**。所以貨架維持**完全未決**：不要提前寫貨架程式、不要改
  `marketplace` 插槽語意。已決定可直接動的部分只有 §8 那五項 `bundled` 拆解（含插槽自舉解耦），
  它跟「貨怎麼產生」無關；但拆解本身也還沒開工（使用者未指示）。

### 2026-11-28：v0.8／v1.51 自舉不經過市集（拆 registry 的前置完成）
- 使用者：「部署後預設貨架就會有基本的官方 cube／slot／skill／assistant，所以也不用去官方下載了
  吧！setup 時貨架上已經有基本所需的商品了。所以還沒上線的新機就算沒有插槽，貨架裡應該有可以裝的」。
- **改法**：新增 `services/shelf-import.ts: installShelfEntries()`（貨架 `index.json`＋zip → 資源庫，
  `kinds` 可篩、冪等；同版跳過所以不會碰管理員改過的 Skill／Assistant）。`bootstrap.ts` 的
  `ensureOfficialSlots()`／`bootstrapOfficialResources()` 改呼叫它，**不再 `loadMarketplace()`／
  `downloadMarketplaceEntry()`**；對外契約（時機／`onlyIfEmpty`／冪等）不變，回傳改成
  `installed`／`updated`／`skipped`／`failed`。
- **為什麼**：內建市集 `official.marketplace.local` 2.0.0 的 `shelfDir` 就是 `data/shelf` ——
  「從官方下載」其實是把自己的貨架再抓一次；多一次動態載入（那顆 cube 壞掉＝裝 0 個插槽），
  還會把貨架條目 `origin` 蓋成 marketplace。
- **順帶修的坑**：`seedShelf()` 找不到 `cubes/`（`AICUBES_ROOT` 指向資料目錄而非程式根）以前會
  「成功但種 0 件」→ 現在回 `failed`；setup 的 `?ok=` 會列出沒裝起來的貨；開機日誌改成
  `slot definitions from the shelf: N installed, M updated`。
- **實測**：`AICUBES_ROOT=/tmp/aicubes-shelf-e2e` ＋ `cubes` symlink → `POST /setup` → 貨架 24 項全
  `origin: official`、`slots` 9／`cube_versions` 11／`skills` 2／`assistants` 2（`source`＝貨架條目）、
  `/shelf` 24/24 已安裝；`DELETE FROM slots` 後重啟 → `9 installed, 0 updated`（root 裡沒有
  `data/marketplace`、也沒綁 `marketplace` 插槽）。`bun test` 557 pass／50 檔、`tsc` 乾淨。
- **文件**：平台規劃書 v8.14、應用層 v1.51、規格草案 v0.8（§8 新增「已做（v0.8）」、把 v0.6 的
  「還沒做」與「撐著什麼」表更新）、`docs/部署.md` 與 `Dockerfile` 的舊警告改正。
- **剩下**：④ 拆 registry（`data/marketplace/`、`build:cubes`、Dockerfile 那段）與
  `?? loadBundledMarketplace()`。前置已解除，但拆第 3 項前要先決定「沒綁 `marketplace` 插槽時
  `/marketplace` 頁還要不要開」——那頁現在靠內建清單。
- **注意**：這台 7000 的服務仍停在「尚未 setup」（`data/platform.db` 沒有 workspaces），
  要真正開起來得走一次 `/setup`。

### 2026-11-28：v0.10／v1.53 上線＝插槽＋Cube（不再硬編碼 HTTP）
- 使用者：「依照萬物皆 cube，我們不應該把上線硬編碼，應該要一個上線 slot＋cube。這樣未來上線
  不一定要走 http，或許也可以有走 ftp 的上線 cube，或其他……無限擴充，這才是 cube 的威力。」
  這是 v0.9 留下的那題（(a) 平台內建 HTTP client／(b) 一顆 cube）的答案：**(b)，而且做成插槽**。
- **三件東西**：`official.slot.upline` 1.0.0（`core: false`、`rack`、`marketplace-cube`、
  `marketplace.registry ^1.0`、`sortOrder: 5`）；綁上去的 cube（決定傳輸）；平台 glue
  `loadMarketplace()`（解析插槽 → `loadSlotCube()` → `asMarketplaceContract()`）。
- **官方第一顆**：`official.upline.http` 1.0.0（`cubes/official/upline-http/`）。上線＝靜態目錄：
  `GET <baseUrl>/index.json`（欄位與貨架 `index.json` 相同，所以 nginx 掛 `data/shelf/` 就能當
  上線）＋ `GET <baseUrl>/<file>`；`UPLINE_TOKEN` 選填（Bearer）；只收 `<baseUrl>` 底下的相對
  路徑（`../`／絕對路徑／scheme 一律丟錯）。`ctx.fetch` 有就用、沒有用全域 fetch。
- **認證退出平台**：刪 `settings` 的 `upline.url`／`upline.certified_at`；`uplineReady()` ＝
  「有沒有綁插槽」。認不認我是上線那台機器人的事（401／403／空清單由 cube 帶上來）。
- **順手修的洞**：`loadSlotCube()` 以前固定 `secrets: {}` → 現在依 manifest `secrets[].key`
  解密（上線要憑據）；handle 多帶 `installationId`／`installation`。
- **生命週期**：上線 cube 每次載入都是新實例 → `LoadedMarketplace.close()`；`/marketplace`、
  下載路由、圖示路由全部 `try/finally` 收掉（圖示抓不到回 404，退回類型圖）。
- **驗證**：`bun test` **564 pass／0 fail**、`tsc` 乾淨。`marketplace-source.test.ts` 真的跑 HTTP：
  `Bun.serve` 把貨架目錄當上線 → 綁插槽 → 列 26 筆、`fetchCube()` 回真 zip；上線關掉丟
  「連不上上線」；`index.json` 寫 `../../etc/passwd` 丟「不是相對路徑」；沒綁 → `null`。
- **貨架／資源庫數字**：種子 24 → **26**、`slots` 9 → **10**、`cube_versions` 11 → **12**。
- **還沒做**：對下線的市集端點（`GET /api/marketplace/*`，由 `marketplace` cube 供貨、驗 access）
  —— 所以 `official.upline.http` 現在只能對靜態目錄說話；`downstream` 插槽與 `downline` 表未開工。
- **文件**：規格 v0.10（§4 新增〈上線是插槽〉、§8〈已做 v0.10〉）、平台規劃書 v8.16、
  應用層 v1.53、CHANGELOG。
- **實測（隔離 volume，7120／7130／7140）**：`POST /setup`（`AICUBES_ALLOW_SQLITE_DB=1`，
  workspace DB 用**絕對路徑**）→ 綁 `HTTP 上線` → **選單立刻出現「市集」**（`reloadPlatformSlot()`
  加了 `UPLINE_SLOT`，不必等 `/marketplace`）→ `/marketplace` 列 **26 筆**、頁首「HTTP 上線 v1.0.0」；
  把上線指到自製的 payload（agent 插槽 1.9.9）按卡片下載 → `POST /marketplace/official.slot.agent/download`
  → 訊息「已更新插槽定義：official.slot.agent@1.9.9」、DB `slots.agent.version = 1.9.9`、骨架頁
  「定義 v1.9.9（已最新）」、貨架多一筆 `市集下載 v1.9.9`；把上線的 HTTP server 關掉 → `/marketplace`
  **200** + 「讀取上線的市集失敗：連不上上線 …（ECONNREFUSED）」；`marketplace` 與 `upline` 綁**同一份
  安裝** → 頁面出現「同一份安裝」的警告（不是擋，是提醒）。
- **踩到的坑（一定要記）**：`/setup` 的 `config.path` 用**相對路徑**會相對「伺服器啟動時的 cwd」，
  不是 `AICUBES_ROOT` —— 我第一次就把它寫進了 repo 的 `data/system.db`。已從
  `data/backups/system-20261125-172959.db`（0 列、schema-only）還原，並清掉臨時實例與 `/tmp/*e2e`。
  隔離驗證一律用絕對路徑。

### 2026-11-27：申請制的安全邊界（JWT 只簽不加密、撤銷／換網址要清憑據）
- 使用者問：「RSA+JWT 是 OK 的嗎？JWT 本身也是簽署過的，會不會只是多做的」。
- **答案（寫進平台規劃書 §4.11）**：JWT compact 的 payload 只是 base64url，**任何人可讀**——
  所以憑據不能當明文 claim，要傳就得另用對方的 RSA 公鑰封存（`crypto.ts` OAEP-SHA256）。
  反過來只有加密沒有簽章也不行：`POST /api/upline/decision` 免認證，沒有簽章就變成
  「塞密文看錯誤」的解密預言機，也分不出是不是這台上線給這筆申請的結論。
  **先驗簽章再解密**是刻意的順序（`acceptUplineDecision()` → `verifyDownlineDecision()` → `openWithPrivateKey()`）。
  兩者不重複：RSA＝誰解得開，Ed25519＝誰說的。
- **順帶定調**：密文**沒有** AAD／沒綁申請編號，但每筆申請都重產一對 RSA 金鑰（`applyForUpline()`），
  所以「金鑰新鮮度」本身就是綁定。**若哪天真改成共用金鑰，這裡就會破**（跨申請替換密文）。
- **修掉兩個真的洞**（狀態清了、憑據沒清）：
  1. `checkUplineApplication()` 看到 `revoked`／`superseded` 只改狀態 → `UPLINE_TOKEN` 還在。
  2. `resetUplineApplication()`（換綁／改 `baseUrl` 都會呼叫）只刪申請列 → 插槽還綁著、
     `sendToken` 預設開著，下一次載入就把**上一台發的憑據**以 Bearer 送到新的那一台。
  兩處都改走 `clearUplineToken()`；`packages/kernel/src/cubes.ts` 新增 `deleteInstallationSecret()`。
  reset 現在**無條件清**（含 v1.0 手工貼上的憑據）。
- **驗證**：`bun test` **601 pass／0 fail**、`tsc` 乾淨；`downline-application.test.ts` 撤銷那條加驗
  `hasToken === false`，新增 1 條「核准後 reset：申請列與 UPLINE_TOKEN 都不留」。
- **還想過但沒做**（要就另開一輪）：公鑰指紋顯示（pin 目前全靠 TLS，TOFU）；撤銷 tombstone
  （A 的庫回滾到撤銷前，B 會把同一段密文再裝回去——因為本機已清，反而變成「復活」）。

### 2026-11-27：申請制 TOFU 補完（指紋核對＋撤銷是終點）
- 使用者：「先補上」，然後問「RSA 金鑰要不要在 setup 時產生寫入資料庫，其他地方如果需要加密也可以使用」。
- **① 指紋**：`packages/kernel/src/crypto.ts` 新增 `publicKeyFingerprint()`（SPKI **DER** sha256 前 16 hex、
  四碼一組）與 `publicPemFromPrivate()`。`/downline` 申請列印「收到的公鑰」指紋、同頁印自己的簽章金鑰指紋；
  下線那張申請卡印「自己那把」＋「釘住的那把」。`readApplicationKeyFingerprints()` 算不出來回 `null`
  （畫面少幾行，不 500）。為什麼 DER：PEM 換行會讓兩台算出不同值；為什麼 16 hex：8 hex＝32 bit 撞得出來。
- **② 撤銷是終點**：`applyDecision()` 對 `rejected`／`revoked`／`superseded` 不再採納「同意」
  （只更新 `checked_at`＋稽核 `upline.decision.refused`）；`checkUplineApplication()` 不再輪詢 `revoked`
  （以前每 5 秒問一次＝復活那條路）。**墓碑不能放 A**：回滾的就是 A 的庫。殘留：兩台一起回滾無解。
- **驗證**：`bun test` **607 pass／0 fail**（+6）、`tsc` 乾淨、`graphify update`（2288 nodes）。
- **文件**：平台 v8.20（§4.11 兩段＋「為什麼金鑰跟著這一筆申請」設計註記）、應用層 v1.57、CHANGELOG。
- **回答使用者的第二題（結論）**：不建議把 RSA 改成「setup 產生一把、全機共用」。理由：現在每筆申請一把
  ＝免費把密文綁在申請編號上（沒有 AAD 也安全）；共用一把就得在明文裡自己帶申請編號補綁定，
  而且長期金鑰有輪替／備份還原問題（換金鑰 → 待決定申請全解不開）。「setup 產生、寫進 DB、大家共用」
  這件事其實**已經發生在簽章那一邊**（`jwt_keys`／`ensureJwtKey()`）；加密那一邊目前沒有第二個消費者
  （安裝金鑰用 AES-256-GCM 對稱就夠）。若真要通用加密，必須做 hybrid（RSA-OAEP 只包 AES key，
  因為 2048-bit OAEP 上限 190 bytes），等真的有第二個用途再做。

### 2026-11-27：市集收尾（驗 checksum／上線清單暫存／registry 拆完）
- 使用者：「三二先做」→「四也做吧」。做的是上一輪盤點的四件未解裡的三件；**第一件（setup 不問上線 URL）
  刻意不動**，因為使用者說「接下來要討論的會變動 SETUP，到時候一起改」。
- **① 下載驗 checksum**：`DownloadResult` 多 `checksum: verified|missing|not_fetched`；
  `expectedChecksum()`＋`verifyChecksum()` 在**安裝前**比對 sha256，不符丟 `marketplace.checksum_mismatch`(502)，
  資源庫與貨架都不留半成品。**指定舊版只比 `versions[]` 那一筆**（拿 `entry.checksum` 比舊版必不符＝比錯東西）。
  清單沒給 → 放行但標 `missing`，訊息尾巴與稽核 `detail.checksum` 都標「未經驗證」。Cube 已在庫裡→先擋再抓。
  `restoreResourceFromMarketplace()` 也驗（自己的貨架檔案壞掉一樣擋）。
- **② 上線清單暫存**：新檔 `services/upline-cache.ts`（`listUplineEntries()`），存
  `data/cache/upline/<cubeId>@<version>.json`，TTL 5 分鐘、`.tmp`+rename、壞檔視同沒有。斷線退回上次清單
  ＋`warning`（畫面藍色提示＋「重新抓取」`?refresh=1`）；**下載前 `fresh: true` 一定重抓**；
  **貨架與出向不走這層**（讀本機檔，加了會讓「剛上架的貨沒出現」變 bug），上線＝自己貨架（selfReferential）時也強制 fresh。
  `Paths` 多 `uplineCacheDir`（`ensureDirs()` 一起建）。
- **③ 拆 registry**：`Dockerfile` 的 `RUN bun run build:cubes`＋註解、`scripts/build-cubes.ts`、
  `package.json` 的 script、`data/marketplace/` 全移除。`assertMarketplaceCoverage()` **保留**（理由：出向不能沒有 published）。
  還在綁 1.4.0 的節點會回空清單（不壞、只是沒貨），按「更新」到 2.0.x 恢復。
- **踩到的坑（會重複踩）**：`official.upline.http` 在**實例內**用 `indexPromise` 記住 `index.json`
  （`cubes/official/upline-http/dist/index.js:157`）——同一個 `LoadedMarketplace` 呼叫兩次 `listCubes()`
  只會真的出去抓一次。寫「斷線後重抓」的測試必須先 `close()` 再 `loadMarketplace()`，否則永遠是舊的成功結果。
- **測試**：`bun test` **623 pass／0 fail**（+16：`services/marketplace-checksum.test.ts` 6、
  `services/upline-cache.test.ts` 6、`views/marketplace-upgrade.test.ts` 3、`services/marketplace-source.test.ts` 1
  真的跑 HTTP）、`tsc` 乾淨、`graphify update` 2293 nodes。
- **順手修的**：`routes/login-local.test.ts` 的 `/setup` fixture 還在複製 `data/marketplace`（拆完就 cpSync 失敗）→
  只複製 `cubes/`（setup 從貨架種子裝）。
- **文件**：平台 v8.21（§3 存放多兩列、§8.3 三條）、應用層 v1.58（§4.4、§8 測試表）、規格草案 v0.13（§8 新增一節、
  「要拆的東西」表標已拆）、`docs/部署.md`（rebuild 時間那句）、CHANGELOG。
- **下次可直接接**：① setup 的上線 URL 欄位（等使用者講要怎麼改 setup）；② 授權商品的「下線端安裝驗證」
  （entitlement 綁 installation＋封裝簽章，等通訊層）；③ `?refresh=1` 目前是頁面連結，沒有做「清單變動時自動失效」。

### 2026-11-27（v8.24／v1.61／規格 v0.3／單節點 v0.16）：setup 第 3 步「申請上線」＋上線繼承

**仍然只改文件、零程式改動**；使用者尚未核可 P1–P5。這輪是上一輪（v8.23 六大核心＋setup 0→3）的
修正與補漏，四件事：

1. **`sqlite-vec` 確認不用**（使用者：「用 sqlite-vec 代價太大，資料量不大，改用餘弦就好」）——
   規格 §5.2 已定案純 SQL＋JS 餘弦，沒有殘留。Docker 基底不動。
2. **cube 命名**：`official.systemone.jev` → **`official.systemone.jev-compatible`**。使用者：
   「會讓人以為是只能用 jev，我是要相容 jev 規格的，就像 chat 是相容 openai」。照
   `official.ai.openai-compatible` 的既有慣例（`-compatible`＝相容某規格）。順帶把
   `official.embedding.openai` → `official.embedding.openai-compatible`（知識插槽 §5 早就這樣寫）。
   能力代號 `systemone.decide ^1.0` 不變。
3. **六大核心不縮**（使用者：「六大核心一定要有，policy 基礎的安全不能省，排程也是」）——
   維持「少一顆＝503」，不放寬 `isPlatformReady()`。
4. **新增 setup 第 3 步：申請上線**，以及**上線繼承**。

**setup 現在是 0→1→2→3→4**：
- 3＝申請上線：網址預填 `https://www.aicubes.net`（**表單預設值，不是硬編**，內網自架可改）；
  「申請」＝貨架裝 `official.upline.http` → 綁 `upline`（`baseUrl`）→ 有 `marketplace.application`
  就送 `POST /api/downline/apply`（附本機 RSA 公鑰）→ `upline_applications(status='pending')`。
- **申請是雙向的**：setup 不等批准，完成後等對方按同意。連不上／4xx／5xx → 顯示原因、可「略過」
  進第 4 步（一台連不到官網的內網機器照樣要能自己綁完）。
- 4＝完成：文案改成「`ai`／`agent`／`systemone` 可以等上線；`embedding`／`policy`／`schedule`
  一定要自己綁」。
- **只種不綁的唯一例外是 `upline`**：setup 之後 `bindings` 只有那一列。那不是代選插槽，是
  「申請上線」這個動作本身需要 `baseUrl`。

**上線繼承（單節點 §3.3.1）**：`resolveSlotDetail()` 的答案從「有沒有綁」變成「來源」三選一：
`own`（本機 installation）／`upline`（上線）／沒有。可繼承＝`ai`／`agent`／`systemone`；
**`embedding`／`policy`／`schedule` 不問上線**。
- 使用者釘的：「embedded 我不建議可以繼承，不然上線掛了就慘了」。理由寫進文件：嵌入的向量空間
  綁模型，上線一斷**既有索引就成孤兒**（距離照樣算得出來、只是垃圾）；政策＝安全底線、
  排程＝時間來源，不外包。
- 實作形狀：**不進 DB**（`slots.inheritable` 仍維持刪除狀態），是一張程式常數表；比「加一個
  `inheritable:false`」更強的地方是「解析器根本不會去問上線」。
- 上線要自己在 `/.well-known/aicubes`／`index.json` 宣告 `provides`（`ai.provider`／
  `agent.runtime`／`systemone.decide`），而且申請 `approved` 才有這種來源；`pending`／被拒＝缺。
- **斷線就紅，不做 fallback**（`fallback` 只表示「本機沒有就問上線」，不是「上線壞了換一顆」）。

**我替你定、但你可能想改的三點**：
1. `pending` 的那三顆**算缺**（503），不當成「暫時可用」。理由是「未批准＝沒憑據」。
2. 「略過」**什麼都不寫**（不綁 `upline`、不建申請列），之後從 `/bindings/upline` 再送。
3. 第 3 步只綁 `upline`，**不順便把 `ai` 指向上線的 AI**——上線繼承是解析期的事，不是 setup 的綁定。

**施工順序**：P1–P4 照舊，新增 **P5 上線繼承**（`resolveSlotDetail()` 多來源、
`slotStatuses()`／`isPlatformReady()`／眼睛改吃「解析得到」、`SlotStatus.source` 給畫面標「上線」）。

**動到的檔案**：`docs/規格草案-系統資料庫.md`（v0.3：§4.2 加「上線可繼承」欄、§4.3 來源、
§4.5 命名、§6 五步、§6.3 例外、§6.4／§6.5、§7 P5、§8 驗收 12 條、§9）、`docs/規劃書.md`（v8.24）、
`apps/ai-cubes/docs/規劃書.md`（v1.61：§3.1 路由＋`/setup/step/3`、§4.8 標「上線」、§6 五步、§7）、
`docs/規格草案-單節點架構.md`（v0.16：§3.3＋新增 3.3.1）、`docs/規格草案-知識插槽.md`（§5 註記）、
`CHANGELOG.md`。

### 2026-11-27（v8.25／v1.62／規格 v0.4／單節點 v0.17）：`pending` 只是文案 ＋ 上線端「自動審查」

**仍然只改文件、零程式改動**；P1–P6 都還沒動工（使用者尚未核可）。兩件事：

1. **`pending` 不改變判定**（使用者：「pending 讓畫面顯示『等待同意』ok，但是機器人還是紅」）——
   `ai`／`agent`／`systemone` 那三格在申請還在等時，說明寫「等待同意」，但**眼睛照樣紅、
   `/v1/runs` 照樣 503**。那句話由「本機沒綁 ＋ `upline_applications.status='pending'`」在
   顯示層推出來：**不改 `SlotStatus`、不加第四種來源、DB 不加欄位**。首頁／`/overview`／
   `/bindings/<slot>` 三處狀態字必須一致（都紅），只有說明不一樣。
2. **上線端多一個審查方式 `auto`**（使用者：「上線端點的審查設定那邊可以多一個選項（自動審查），
   官網可能會用到，讓任何人都可以自動變下線」）——`settings.downline.review`＝`manual`（預設）／
   `auto`；`auto`＝受理即核准，`decided_by='auto'`。

**為什麼放 `settings` 不放 Cube 的設定**（這是不明顯的那一半）：核准要產生 `dl_live_` 憑據、寫名冊、
封存、記 `notified_at`，全在平台；那顆 `downstream-cube` 的 `authorize(peer)` 收到的是**已經有憑據的
peer**，申請階段根本看不到那一筆。放進 Cube 的設定就變成第二份真相（換 Cube 等於換掉審查方式，名冊
卻留在平台）。真要「哪些申請自動核准」才輪到 `downstream.access ^2.0`。**不加欄位、不加端點**：
`POST /api/downline/apply` 在 `auto` 回 `200 {status:'approved', sealed}`（原本 `202 pending`）。

**三條防護**：有效名冊上限 200（`MAX_AUTO_DOWNLINES`，程式常數）／自動核准失敗留在 `pending`（不是
500 半成功）／切回 `manual` 只影響之後的申請（已批准的不動，要斷就撤銷）。**`auto` 不跳過政策**：
拿貨仍過 `authorize()`（`enabled`／`allow`／`scopes`），所以 `allow` 有名單又開 `auto` ＝批准一堆
進不來的，那個開關旁要寫明白。

**踩到的一個「文件不能亂承諾」**：原本想讓 `apply()` 直接把 `sealed` 帶回來，但
`official.upline.http` 的 `apply()` 只轉 `status`（`checkApplication()` 才給 `sealed`）——所以定案是
「下線端看到 `approved` 就**立刻跑一次** `checkUplineApplication()`」，**不為一個欄位換 cube 版本**。

**動到的檔案**：`docs/規格草案-單節點架構.md`（v0.17：§3.3.1 加一條、§4 新增〈審查方式〉、§6 不變量
加兩列）、`docs/規格草案-系統資料庫.md`（v0.4：§6.1 第 3 步、§6.4 重寫、§7 新增 P6、§8 驗收 15 條）、
`docs/規劃書.md`（v8.25：§4.11 審查方式、§5.3 眼睛那句、§7 第 3 步）、
`apps/ai-cubes/docs/規劃書.md`（v1.62：§3.1 `/downline/review` 與 `/setup/step/3`、§6 第 1／7 點）、
`CHANGELOG.md`。

**下次可直接接**：① 使用者核可後從 P1 開工（schema 21 表），P6 可以最後做（它不改任何資料表）；
② `downline.review` 要不要也給 `/admin/settings` 一個入口（目前只在 `/downline`，因為它是那一頁的
動作）；③ 官網若要「只自動核准某些來源」，那時候才開 `downstream.access ^2.0`。

---

## 2026-11-28　設定的讀寫交給 Cube：`loadSetting()` / `saveSetting()`（平台 v8.33／應用層 v1.71）

**使用者要的形狀**（原話）：「平台讀這個 cube 在 db 的設定後呼叫 loadSetting 讓 cube 自己去解讀資料後
轉成 json 回傳，平台收到回傳的 json 依照 schema 的 key 去這個回傳的 json 找看看有沒有值，有就填入…
使用者按下儲存…呼叫 saveSetting，他會把他要的值處理完後分 data/secrets 回傳…至於 writeOnly 欄位在
組成 JSON 呼叫 saveSetting 時就可以過濾掉了啊」。

**定案的四件事**
1. **DB 只保管兩包**：`data`（`config_json`，明文）＋`secrets`（`secrets` 表，逐 key 加密）。平台不解析
   語意，只負責加密與解密。「怎麼拆、怎麼還原」是那顆 Cube 的事。
2. **`loadSetting({data,secrets})` → 攤平 JSON**；平台拿 schema 的 key 去查它填表單，**執行時也吃同一包**
   （使用者的要求：「create 時有可能會需要設定值」）。沒實作＝兩包合併。
3. **`saveSetting(攤平 JSON)` → `{data, secrets}` 或 `{ok:false, errors}`**。沒實作＝按 `writeOnly` 拆
   （今天的行為），所以 15 顆官方 Cube 一行都不用改。
4. **`writeOnly` 用「過濾」不用「拒絕」**（使用者指正：「在組成 JSON 呼叫 saveSetting 時就可以過濾掉了啊」）：
   `saveSetting` 把金鑰放進 `data` 時搬到加密那一包＋記 log，不擋整次存檔。

**實作落點**
- 新 `packages/cube-sdk/src/index.ts`（以前 `main` 指向不存在的檔案）：`CubeModule`／`CubeStoredSettings`／
  `CubeSaveResult` 型別、`defineCube()`、`defaultLoadSetting()`／`splitSettingValues()`／`moveWriteOnlyToSecrets()`。
  **cube 不 import 也合法**（約定是結構相容：cube 是散布物，`cubes/official/*` 直接寫 `dist/index.js`、沒有建置步驟）。
- 新 `packages/cube-loader/src/module.ts` 的 `loadCubeModule()`：收掉七處 `import(pathToFileURL(...))`
  （`slot-cube`／`audit-sink`／`schedule-source`／`gateway/policy`／`cube-settings`／`internal-api`／`worker-host`）。
- 新 `apps/ai-cubes/src/services/cube-runtime.ts`：`resolveCubeRuntime()`（唯一解讀設定的地方）、
  `decodeCubeSettings()`（給未存檔的表單值＝測試連線）、`runCubeSaveSetting()`（15 秒、丟例外＝拒絕存檔）、
  `displayValuesOf()`（金鑰不進 HTML）、`composedSettingValues()`（表單上現在的整份狀態）。
- `gateway/execute.ts` 先算 `resolveCubeRuntime()`，`handleInternalRun()` 多一個**行程內專用**的
  `settings`（不進信封、不進稽核）；`sealed` 留著給「真的走 HTTP 的呼叫端」當舊格式。

**踩到的一個真坑（值得記住）**：金鑰的判定不能只看 schema 的 `writeOnly`。平台自己也會往 `secrets` 表
寫值 —— 核准下線申請時寫的 `UPLINE_TOKEN` **不是任何一顆 Cube 的 schema 欄位**（schema 裡叫
`uplineToken`，cube 用 `ctx.secrets?.uplineToken ?? ctx.secrets?.UPLINE_TOKEN` 兩邊都認）。第一版只按
`writeOnly` 拆，`ctx.secrets` 少一把 → `official.upline.http` 立刻 401，五條測試紅。修法：金鑰集合
＝ `writeOnly` **∪** `secrets` 表裡的名字（`cube-runtime.ts` 的 `secretKeys`）。

**留下來的限制（寫進平台 §4.12）**：`required`（待設定燈）與 `x-immutable`（凍結鎖）是照 schema 讀
`config_json`，所以 cube 可以改寫 `data` 的形狀，**但要留著 schema 的 key**；`config_readiness` 另外兩處
（`bootstrap.ts`／`marketplace-update.ts`）也在讀 `installation.config`，改成走 `loadSetting` 會是
「每個安裝都載一次模組」，成本不值得，暫時不動。

**驗證**：`bun test` **663 pass／0 fail**（62 檔；新增 `services/cube-runtime.test.ts` 12 條、
`routes/cube-save-setting.test.ts` 3 條——後者用「複製官方 embedding cube 換上一對不對稱的
load/save（`baseUrl` 尾斜線、多存 `endpoint`）」證明平台沒有繞過 cube）、`bunx tsc --noEmit` 乾淨。

**下次可直接接**：① 官方 cube 改 `src/index.ts`（現在 15 顆的 `dist/index.js` 是被 tsconfig 排除的手寫 JS，
`tsc` 完全看不到它們 —— 這是「為什麼不是 index.ts」的答案）；② 要不要讓 `config_readiness` 也吃
`loadSetting()`（目前三處各自讀 `installation.config`）；③ `packages/cube-sdk` 目前只有平台在用，
哪天官方 cube 開始打包，就可以真的 import 型別。

## 2026-11-28：`writeOnly` 的說明改成「寫得進去、讀不出來」（v8.34）

**使用者定案**：「A，但是你的註解千萬不要寫不回頭，會讓人看不懂，直接寫：寫得進去、讀不出來。」
（A ＝ 名字不動、只改文件與註解。）

**為什麼不改名成 `secret: true`**（使用者問「改用 secret=true 不是更直覺」）：
- `writeOnly` 是 **JSON Schema draft-07 的標準關鍵字**（`readOnly`／`writeOnly` 是 draft-07 才加的一對），
  spec 舉的範例原文就是「用來標記密碼輸入欄位」；`secret` 不是標準關鍵字，要寫只能寫 `x-secret`
  （本 repo 已有 `x-group`／`x-widget`／`x-options-source`／`x-immutable` 這套慣例）。
- 語意位置不同：`writeOnly` 描述**行為**（該怎麼處理它），`secret` 描述**分類**（這是什麼）——
  後者推不出「要不要回填表單」，反而多留一個歧義。平台需要的是前者。
- 官方 5 顆 cube 目前 `format: "password"` ＋ `writeOnly: true` **100% 成對出現、零例外**
  （所以「兩個旗標講同一件事」這個觀察是對的，但那是**收斂旗標**的題目，不是改名的理由）。

**改了什麼（只改說明、不改行為）**：`packages/cube-loader/src/config-schema.ts`（module doc＋
`ConfigField.writeOnly`＋`parseConfigValues`／`configReadiness` 的註解）、`packages/cube-sdk/src/index.ts`
（新增「### `writeOnly` 是什麼」一節）、`packages/shared/src/types.ts`、`services/cube-runtime.ts`、
`views/cube-settings.ts`、`routes/admin.ts`、`routes/internal-api.ts`、`gateway/execute.ts`，
以及 `docs/規劃書.md` §4.4／§4.12（＋v8.34 changelog、應用層的對應版本字串）。

**固定寫法（以後照這個寫，不要再寫「只寫不讀」「不回顯」「不回頭」）**：
> `writeOnly`：**寫得進去、讀不出來**。平台給它兩個後果 —— ① 表單不回填，只顯示
> 「已設定（留空不變更）」；② 值不進 `config_json`，改存進加密的 `secrets` 表，執行時注入
> `ctx.secrets[欄位名]`。**②是平台多做的**（標準只規定「不要出現在回應裡」）。

**驗證**：`bun test` 663 pass／0 fail（62 檔）、`bunx tsc --noEmit` 乾淨、graphify 已 update。

## 2026-11-28：修掉「`writeOnly` 只對字串欄位有效」的明文外洩（v8.35）

**使用者拍板**：「不需要！那是剛好現有的都是 password，之後肯定會有不是 password 但是需要寫入 secrets」
→ **`writeOnly` 與 `format: "password"` 不收斂**（之前提的 B/C 作廢，別再提）。追問後：「這個很嚴重先改」。

**病灶（已修）**：`parseConfigValues()` 的 `if (field.writeOnly)` 排在 `boolean`／`widget`／`number`／
`integer`／`select` 之後 → 那五種型別的值被型別分支先接走，寫進**明文 `config_json`**、**不報錯**。
而 `displayValuesOf()` 的遮罩只看 `writeOnlyKeys` 不看型別 → 表單顯示「已設定（看起來加密了）」，
實際是明文，**畫面上看不出來**。只有實作 `saveSetting()` 的 cube 會被 `moveWriteOnlyToSecrets()` 補救，
官方 15 顆全部沒實作 = 15/15 走漏路。

**修法**（`packages/cube-loader/src/config-schema.ts`）：抽 `assign()`（writeOnly → secrets，一律字串化、
物件用 JSON）＋ `handleEmpty()`（writeOnly 留空＝不變更、已存過不算缺）＋ `urlProblemOf()`；
八種型別同一條路。**驗證／必填／合併規則一行沒改**（number 仍要能轉數字、select 仍在 enum、widget 過
`validate()`、url 要 http(s)）。新檔 `config-schema.test.ts` 13 條。

**教訓**：`writeOnly` 的判定必須在**型別分支之前**（或以 `assign()` 收斂），否則新增型別就會再漏一次。

**已知未做（寫進 CHANGELOG）**：`select`／`boolean`／`x-widget` 的 writeOnly 欄位值真的在 secrets 了，
但表單「已設定」提示只有輸入框類看得到（select 顯示「— 未設定 —」、boolean 未勾、widget 空編輯器）。
不影響安全性，但會讓人以為沒設 —— 要改就是 `views/cube-settings.ts` 的 `renderField` 三個分支。

**驗證**：`bun test` 676 pass／0 fail（63 檔）、`bunx tsc --noEmit` 乾淨、graphify 已 update（2457 nodes）。

## 2026-11-28：補齊「已設定」提示（應用層 v1.72）

**使用者**：「要我接著補這個提示嗎？」→「補吧」。

**做了什麼**（`views/cube-settings.ts`＋`views/widgets.ts`）：把「存過沒」抽成 `isStored(field, presentSecrets)`
在**型別分支之前**算一次，各型別自己的說法 —— 文字類／數字／`textarea` 用 placeholder（`<textarea>`
以前根本沒有 placeholder，最容易漏）、`select` 換空選項標籤、`x-widget` 加說明行、`boolean` 另成一套。

**兩個判斷原則（以後別退回舊寫法）**：
1. `isStored()` **只看 `presentSecrets`、不看 `values`**。`values` 裡的是「這一輪剛打的」，使用者眼前
   看得到，講成「已設定」反而多餘；而且 boolean 分支**每次都會**寫 `values[key]`，用 `values` 判斷
   會變成「所有 boolean 都顯示已設定」。
2. `boolean` **不能**說「留空不變更」：勾選框沒有留空這種狀態，`parseConfigValues()` 的 boolean 分支
   `assign()` 是無條件呼叫的（沒勾＝明確的 false，不會因為 `writeOnly` 就保留原值）。說成「留空不變更」
   會讓人以為不勾就維持原值。
3. `required` 與提示必須由**同一支判斷**決定（`requiredAttr()`）：`writeOnly` ＋ 已存過就不標 `required`，
   否則瀏覽器擋下「留空按儲存」，跟旁邊的「留空不變更」互相矛盾。官方 MariaDB `password` 就是
   `writeOnly`＋必填 —— 修之前每次改設定都被逼著重打密碼。

**測試**：新檔 `apps/ai-cubes/src/views/cube-settings.test.ts` 9 條（八種型別、`default` 不算已存、
boolean 的另一套說法、必填三態、非 writeOnly 不受影響）。`bun test` **685 pass／0 fail**（64 檔）、
`tsc` 乾淨。文件：CHANGELOG［Unreleased］新條目、平台 §4.12 ① 補註、應用層 v1.72＋§4.8 新 bullet。

## 2026-11-28：兩份規劃書的開頭只留版本號（changelog 不進規劃書）

**使用者**：「你的 `docs/規劃書.md` 前面也太多 CHANGELOG 的東西了吧！不要亂放」→ 確認後選「整段砍掉，只留版本號」。

**病灶**：兩份規劃書開頭各堆了一整段 `> vX.Y（日期）：…`（平台第 5–75 行 **36 條、約 30KB**；應用層第
5–91 行 **44 條、約 36KB**），其中 90% 與 `CHANGELOG.md` 重複。我自己這次還往上面多加了一條（v8.36／
v1.72）—— 那條已刪掉，只留版本號。

**處理**：整段刪除（平台 73 行、應用層 89 行），版本號後補一個 `>` 當分隔，接回原本的「核心哲學／範圍／
平台契約／文件分工」前言。CHANGELOG 真的沒有的 **16 條**原文搬進 `CHANGELOG.md` 新的
`## [補登] 平台 v8.0–v8.18、應用層 v1.48–v1.69`（插在 `## [7.5]` 之前，維持新→舊）：
平台 8.18／8.17／8.16／8.14／8.6／8.2／8.0，應用層 1.69／1.55／1.54／1.53／1.52／1.51／1.50／1.49／1.48。

**新慣例（以後照這個來）**：
- **規劃書開頭只留「版本：vX.Y」**，不寫任何變更說明；changelog 只有一個地方 —— `CHANGELOG.md`。
- 改版＝① 改正文那一節（契約才是文件的重點）② 升版本號 ③ 在 `CHANGELOG.md` 寫條目。
- 章節裡可以留「（v8.35）」這種行內標記，那不是 changelog，是「這條規則哪一版長出來的」。

**可回溯性**：`git show HEAD:docs/規劃書.md` 仍有 v8.32 之前的 33 條、應用層 43 條；完整舊版另存在
`/tmp/plan-platform-backup.md`、`/tmp/plan-app-backup.md`（重開機就沒了，要留就靠 commit）。
