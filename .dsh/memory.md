# 專案記憶：Ai-Cubes

> 這份**只寫現在還成立的事**。歷史逐則紀錄（2,619 行、約 320KB、2026-11-15～11-28）在 `.dsh/memory-archive.md` —— 要查「當初為什麼這樣決定」再去 grep 那個檔，平常不要讀。
>
> 寫入規則：① 只寫結論，不寫過程（「我先改 X 再跑測試」不要）；② 被後來的版本推翻就**整條刪掉**，不要留「以前是…」；③ 一則工作做完，把過程砍掉、只留仍然有效的契約／教訓／待辦；④ 超過 400 行就先砍再寫。
> 換版三件事：改正文那一節（契約才是重點）→ 升版號 → 在 `CHANGELOG.md` 寫條目。規劃書開頭**只留版號**，不寫任何變更說明。

## 目前狀態

- 版本：平台規劃書 **v8.73**、應用層 **v2.11.30**；對外產品版本 **0.1.0**（git tag `v0.1.0`）。
- **Docker 部署（2026-12-16 18:28）**：平台由 Docker 跑——容器 `ai-cubes`、image `ai-cubes:0.1.0`、host `0.0.0.0:7000->7000/tcp`；此次重建已含首頁改版與 GitHub 下載入口（v2.11.29）、公開註冊殘留清理（v2.11.28）與介面語言一次性預熱（v2.11.27）。資料是**全新**的主機資料夾 `/vol2/1000/aicubes`（bind mount `/app/data`；`.env` 的 `AICUBES_DATA_DIR`），`.env` 的 `AICUBES_UID/GID=1000/1001`；容器內 `id`＝1000(bun):1001，資料檔屬於主機 1000:1001。**setup 已完成**（`/setup` 302 → `/login`、`/` 200）；正式資料 **locale 插槽未綁定**（`bindings` 沒有 locale 列、也沒有 `data/locale/config.json`），介面目前用內建三語，所以沒有非內建語言在跑預熱。舊裸機資料（含 `master.key`／`system.db`）仍在 `/vol1/1000/deepseek-harness/data/ai-cubes/data/`，沒有搬過來；舊裸機 pid 1617062 已 SIGTERM。`.env` 的 `AICUBES_PUBLIC_URL` 仍是 `http://localhost:7000`（要走對外網域要改成實際網址再重啟）。重啟：`cd /vol1/1000/deepseek-harness/data/ai-cubes && DOCKER_CONFIG="$PWD/.run/docker-config" docker compose up -d`（改程式要加 `--build`）。
- **介面語言三語＋自動成長（2026-12-15～16，平台 v8.73／應用層 v2.11.25、v2.11.26、v2.11.27）**：固定 UI 文案走出廠三語（`src/locales/{zh-Hant,en,zh-Hans}.json`）＋執行期補丁：`data/locales/<locale>.json`（自動）與 `data/locales/overrides/<locale>.json`（後台人工）。查表順序人工＞出廠＞自動＞繁中原文；`t()` 同步、缺 key 當次先回原文，背景由 `services/ui-translation-runtime.ts` 送 `translation` 插槽（沒綁就用內建 Google，受 `translation.external` 控制），通過 placeholder／HTML／空白驗證才寫檔。**語言插槽宣告的語言直接可選**（`availableUiLocales()` 不再與出廠檔取交集）。**新語言第一次出現時一次性預熱當下缺的整份字典**（v2.11.27；觸發：啟動、語言插槽新增／刷新；完成記號 `data/locales/.prewarmed.json`，重啟不重跑；內建三語不預熱；服務整批不可用不記完成），之後才只長被用到的 key；換翻譯模型不洗掉已補的譯文。背景翻譯來源用繁中出廠原文（不是 key 本身）。後台「系統設定 → 翻譯」（`?tab=translations`）可搜尋、篩選、編輯與重設人工覆寫；繁中原文 key 不能在後台改。Cube 名稱／描述仍走動態翻譯快取，不進這層；RTL、市集語言包、換引擎後整批重翻未做。固定 UI 的三語初稿由本機模型產生、人工修過；`src/i18n.ts` 是唯一入口。
- **Setup 擁有者密碼要確認（2026-12-15，應用層 v2.11.24）**：第 2 步有必填的「確認密碼」（`passwordConfirm`，至少 8 字元）。前端 `setCustomValidity` 即早擋，後端 `POST /setup/step/2` 不一致回 400、**在寫入使用者之前**，所以不會留下打錯的擁有者。平台 §7 本來就列了確認密碼，這次補實作；應用層規劃書 §6。
- **排程逾時契約（2026-12-15，v8.72）**：`settings.schedule.queue.timeoutMinutes`（1–10080 分鐘，預設 360＝6 小時；排程分頁第七欄）。worker 從 `started_at` 起算，到期 abort `run()` 的 `AbortSignal`、把那一列標 `failed`（摘要「工作逾時（…）」）、釋放 queue 名額並 kick 下一個；晚到的結果只記警告、不覆寫。`run()` 的 payload 是 `{ jobId, scheduledFor, signal, timeoutMs, deadlineAt }`（cube-sdk `ScheduleRunPayload`）；期限在載入插槽期間到時不呼叫 `run()`。**取消是合作式**：不理 signal 的 cube 仍會在背景跑完，但平台不再等它、也不佔名額；真正強制終止要等可終止 worker（未做）。已部署 2026-12-15 19:15：pid **1617062**（schema 14），後端 log `timeoutMinutes=360`；`/`、`/login` 200，未登入 `/admin/settings?tab=queue` 401（正常）。
- **排程佇列歷史／保留／重跑（2026-12-15，v8.71）**：系統設定 → 排程分頁顯示最近 50 筆執行紀錄（狀態、queue、target、排定／開始／結束、耗時、摘要；`services/schedule-queue-history.ts`）。失敗／中斷可手動「重跑」：原失敗列留著，另插一筆同 `schedule_id`、新的 `scheduled_for` 的 queued（`POST /admin/settings/queue/retry`；不自動重試；`succeeded` 不給重跑）。`settings.schedule.queue` 多 `retentionDays`（1–3650，預設 30）；平台週期工作每天把 `platform.queue-prune → schedule.prune` 排進 `system` queue（同日去重），只刪 terminal 且逾期的列，`queued`／`running` 不動；不依賴 schedule 插槽。
- **排程佇列（2026-12-15，v8.70）**：排程引擎到點只把工作寫進 `schedule_queue` 就返回，不再 `await` 插槽的 `run()`。四條 queue：`system`（平台動作，獨立並發）／`high`／`medium`／`low`（插槽動作按 `priority`，缺省 medium）；高／中／低固定 3:2:1 輪替，空或已達自己的並發上限就跳過。並發設定在系統設定 → 排程（`settings.schedule.queue`，五個 1–64 整數，預設 system 2／high 3／medium 2／low 1／testGlobal 6；system 不計入測試全域）。佇列主鍵 `(schedule_id, scheduled_for)` 去重；重啟把上次 `running` 改 `interrupted`（不自動重跑），`queued` 保留；失敗只記摘要、不互相拖累；（v8.71 補了歷史 UI、保留與手動重跑，見上）官方 `official.schedule.basic` 1.3.0 多 `priority` 並修正 `runOnStart` 不提前跑今天還沒到的工作。平台規劃書 §4.16、應用層 §4.8.1／§4.10。
- **開發階段不留相容層**（2026-12-04 使用者定調：「不需要管跟舊的相容，直接修改現有的 slot／cube／assistant／skill」）：改規格就**直接改資源檔與資料**，不要寫 `normalize()`／`migrate*()`／舊欄位接受器／開機回收舊資料的函式。判準：這個值只有一種合法形狀，第二種（舊值、別名、舊欄位）不該活著。已清掉的七個：`place` 舊值轉換、`extraHref`／`extraLabel`、`LEGACY_TOOL_NAMES`（`workspace_status`）、`adoptLegacyOfficialResources()` 與 `stamp*Source()`、頁面鍵 `*`、`reasoning` 的 `auto`／`off`、`assistants` 表的 `DEFAULT 'auto'`（DDL 與 `ensureColumn()` 都要改；`installAssistant()` 也改成自己寫 `reasoning`，不靠欄位預設值）。
- **`AGENTS.md`（專案規則）可以改事實**（2026-12-04 使用者授權：「`AGENTS.md` 是給你（DSH）看的，你自己改」，並選擇把全域規則放寬）：`~/.agents/AGENTS.md` 現在寫的是「可改事實（版號、路徑、章節清單），**不得自行刪改約束條款**，改動要在回覆說明」；`.dsh/prompt.md` 仍唯讀（這個專案沒有這個檔）。優先級不變：專案規則 > 專案記憶 > 全局記憶。
- **權威文件只有兩份規劃書**（平台契約 `docs/規劃書.md`、應用層實作 `apps/ai-cubes/docs/規劃書.md`）＋`docs/部署.md`＋`CHANGELOG.md`。2026-12-04 依使用者指示刪掉五份 `docs/規格草案-*.md`（單節點架構／系統資料庫／系統工作區／工作區資料庫／知識插槽）：它們是變更過程的中間草案，不是正式規格，留著只會跟規劃書搶「哪份才算數」。要找回：`git log --diff-filter=D --oneline -- docs/規格草案-*` 再 `git show <commit>:<path>`。**平台規劃書 §1.1／§1.2／§1.3 三處舊單節點前敘述已於 2026-12-04 改成「一個 `data/system.db`、21 張表、`meta.setup_completed`」（v8.47）；應用層 §3 路由表還有十餘處「工作區」字樣（`views`／`routes` 的說明與舊『允許工作區繼承』UI）尚未掃，屬待辦。**
- **公開註冊的殘留清掉了（2026-12-16，應用層 v2.11.28）**：首頁／未登入版面不再有「免費註冊」「建立工作區」與 `/register` 連結；登入頁明說單機自架、只有 setup 建立的擁有者帳號；站台設定的「開放註冊」與「密碼最短長度」兩個死設定（含 `PlatformSettings` 欄位、schema、稽核 detail、頁面說明）已移除；`registerPage()` 死碼刪除。`/register` 仍 404（本來就不是路由）。驗證：`/` 200、`/login` 200、`/register` 404。出廠語系檔 2047 條（移除 24、新增 4）。
- **首頁改版（2026-12-16，應用層 v2.11.29）**：首頁主視覺改成「一台自架的 AI Agent 機器人」，文案明說單機自架、只有擁有者能登入；拿掉「開發者平台」與不準確的「OpenAI 相容端點」（對外不做 OpenAI 相容）。首屏與下方各一個 GitHub 連結（`https://github.com/HectorTsai/ai-cubes`，新分頁外開）給想自己部署的人。三份出廠語系檔 2052 條（移除 8、新增 13）。驗證：`/` 200（中英文都有 2 個 repo 連結）、`/register` 404。
- **對外發佈 P0（2026-12-16）**：GitHub 原本停在 2026-11-24（v1.41，比本機少 47 個 commit），已推 50 個 commit 到 `origin/main`（遠端 tip 11a4e10；`b6b1d79` 同步 v2.01–v2.11.29、`e4e3197` README＋AGPL-3.0）。`README.md`（快速開始／設定表／上線前注意／開發）與 `LICENSE`（AGPL-3.0，使用者選的）都在 GitHub 上了，GitHub 也辨識為 AGPL-3.0；README 已明說目前沒有預建映像。**推送憑據＝repo 的 SSH deploy key**（使用者到 GitHub 加的，有 write 權限）：遠端已改成 `git@github.com:HectorTsai/ai-cubes.git`，推送要帶
  `GIT_SSH_COMMAND="ssh -i $PWD/.run/gitkey/github_deploy -o IdentitiesOnly=yes -o UserKnownHostsFile=$PWD/.run/gitkey/known_hosts -o StrictHostKeyChecking=accept-new"`（金鑰在 `.run/gitkey/`，gitignored；`HOME` 不可寫，放不了 `~/.ssh`）。這台仍然沒有 `gh`、token、credential helper，`https://` remote 推不了。repo description 已由使用者更新為「一台可以自己架設的 AI Agent 機器人（單一容器、單一擁有者）」，topics 已設（`agpl`／`ai-agent`／`bun`／`docker`／`hono`／`self-hosted`／`sqlite`，2026-12-16）。
- **產品版本 0.1.0 與 tag（2026-12-16）**：對外版本＝根 `package.json` 的 `version`（所有 workspace 同一個號）；首頁首屏徽章＋頁尾、登入後頁尾由 `apps/ai-cubes/src/version.ts` 顯示（`appVersion()` 先讀容器的 `AICUBES_VERSION`，沒設才用 `package.json`），`docker-compose.yml` 已把 `AICUBES_VERSION` 傳進容器。git tag **`v0.1.0`** 已推上 GitHub（推送同樣走 SSH deploy key）。這台仍然沒有 `gh`／token，所以 **GitHub Release 頁面要手動建**（tag 與 source tarball 已經在）。規劃書版號（平台 v8.73／應用層 v2.11.x）是另一組號，不跟產品版本對齊。改版號要一起動：各 `package.json`、`.env.example`、`docker-compose.yml` 兩個預設、README 設定表（`src/version.test.ts` 釘住）。
- **GitHub 發佈憑證（2026-12-16）**：`GITHUB_TOKEN`（fine-grained PAT，有 admin 權限，使用者自建）由使用者在 設定→插件配置→環境變數／密鑰管理 存入，值落在 `~/.dsh/.credentials.yaml` 的 `refs`。**agent 的 bash 工具 `printenv` 看不到 `GITHUB_TOKEN`／`GH_TOKEN`**（其他環境變數也看不到），要用時直接讀 `~/.dsh/.credentials.yaml` 的 `refs`（解析 YAML 後只在記憶體裡用，**不要印出值**）。已用它建立 GitHub Release `v0.1.0`（2026-12-16T14:06Z、<https://github.com/HectorTsai/ai-cubes/releases/tag/v0.1.0>）、補 repo description 與 topics。release body 自己寫（含快速開始與文件連結），沒有用 `generate_release_notes`。要撤銷時到 GitHub 刪 token，不影響 release。
- 驗證基線（2026-12-16，應用層 v2.11.30 之後）：`bun test` **1747 pass / 0 fail（129 檔）**；`bunx tsc --noEmit` 乾淨；容器 `ai-cubes` 已重建（image `ai-cubes:0.1.0`，2026-12-16 21:53，`AICUBES_VERSION=0.1.0`），`/` 200、首頁徽章與頁尾出現 `v0.1.0`。之前 v2.11.29 之後的基線：`bun test` **1740 pass / 0 fail（128 檔）**；`bunx tsc --noEmit` 乾淨；容器 `ai-cubes` 已重建（v2.11.29，2026-12-16 18:28，資料 `/vol2/1000/aicubes`、setup 已完成、介面目前內建三語）。之前 v2.11.26 另以暫存 in-memory 實例 + 真 Google 驗過：`ja` 渲染 `/setup` 會補 21 條進 `data/locales/ja.json`，第二次渲染為日文。之前的基線（2026-12-04，清掉相容層之後）：`bun test` **1101 pass / 0 fail（90 檔）**；`bunx tsc --noEmit` 乾淨；`:7000` 重啟（pid 437084）後 `/login` 200、未登入 `/overview` 401；14 個 `/bindings/<slot>` 全 200、`/overview` 有三組字樣（來源：`.run/verify-new-schema.ts` 全過）。之前的基線（同日，分層＋決策插槽接上執行路徑之後）：`bun test` **1103 pass / 0 fail（90 檔）**；`.run/verify-slot-layers.ts` 全過（真的資料庫：`ask_coder`＝agent、`decide`＝兩層、`plan.systemone`＝`official.systemone.jev-compatible@1.8.0`、`allow` 4 顆 cube／2 個模型；真的叫一次 `decide`→`d3:mini` 879 ms 回「正面 0.999」）。之前的基線（同日上午，插槽分組之後）：`bun test` **1074 pass / 0 fail（87 檔）**；`.run/verify-slot-groups.ts` 全過（14 顆插槽的 `place` 都是新群組）。再之前（改動前）：`bun test` **1069 pass / 0 fail（87 檔）**。
- 驗證基線（2026-12-03，v1.97.7 之後）：`bun test` **1038 pass / 0 fail（85 檔）**；`bunx tsc --noEmit` 乾淨；`:7000` 重啟（21:13:51，pid 52233）後 `/login` 200；`.run/verify-ai-test-page.ts ai` **10/10 通過**；`.run/verify-svg-reason.ts`（真打 quality-deep）連三輪畫圖題都 ✗，三次都印「y 直接填了資料值，圖會上下顛倒…」、都沒有 SVG 原文。**畫圖題判分不變（仍是 ×），改的只是答錯時說得出原因**：`svgChartIssue()` 回原因、`AiQualityQuestion.explain` 是新欄位、`gradeOf()` 用它當 `item.answer`。實測 `Qwen3.6-35B-A3B-MTP`（medium）三輪都回 `points="0,10 66.67,90 133.33,30 200,70"`（把資料值當 y，上下顛倒），`Qwen3.5-122B`（none）則正確回 `0,180 66.67,20 133.33,140 200,60` —— 同一題兩顆模型的差別是「懂不懂 SVG 的 y 往下長」。
- 驗證基線（2026-12-03，v1.97.5 之後）：`bun test` **1035 pass / 0 fail（85 檔）**；`bunx tsc --noEmit` 乾淨；`:7000` 重啟後 200（`/login` 200）；`.run/verify-ai-test-page.ts ai`（真登入打執行中的服務）8/8 —— 設定頁 HTML 已無 `data-test-save`、無 `defaultEl.value =`，有「不會自動改掉你的選擇」／「推理強度選哪一級都不影響速度」／「這次測試用的推理強度」／「你選的是 none（不思考）」／「推理型模型的算術與多步推理靠思考鏈」／`isThinkingModel`。之前的基線（v1.97.3 之後）：`bun test` **1032 pass / 0 fail（85 檔）**；HTML 有「1024 個 token 額度吃光」、「秒都在思考」，`thoughtOnly` 改看 `firstTokenMs`；對已存設定真跑 `throughput`＝`gpt-oss-120b-GGUF` 186 token／46.9 token/s（4.0 秒）。
- **「預設推理強度」是測試條件，程式不得替使用者改**（v1.97.4）：能力偵測回的 `recommendedDefault` 只在對話框顯示一行提示，**不寫回**下拉。以前會寫回，而能力偵測是第一步，使用者先選的 `none` 被改成 `medium`，之後首字／速度／品質全用有思考的方式量。結論會列出「這次測試用的推理強度」；選了 `none` 仍看到思考時要分辨「模型關不掉（profile 說無法完全關閉）」與「端點忽略關閉參數」，且已 `none` 就不再叫人「關掉思考再測一次」。GLM-4.7-Flash-GGUF 實測：`none` → 送 `chat_template_kwargs.enable_thinking=false`、119 token／1.8 秒不思考；`medium` → `enable_thinking=true`、想 1024 個 token 還沒吐答案。
- **關掉思考答錯，要解釋是「代價」不是「模型爛」**（v1.97.5）：推理型模型的算術與多步推理走思考鏈，關掉就掉分。結論在「有答錯 ＋ 推理強度 `none` ＋ 能力偵測說這顆會思考」時多一段，指路「把推理強度改回 medium 再按再測一次」。觸發看的是**這顆模型會不會思考**，不是 `thinking` —— 關掉就是為了不想，用 `thinking` 判斷永遠不觸發（Qwen3.6-35B 在 `none` 下 `thinking=false`，第一版就踩到）。Qwen3.6-35B-A3B-GGUF 實測同一題 `17×23+29×7`：`none` 0.12 秒／4 token／答 **570**（錯），`medium` 13–19 秒／483 token／答 **594**（對）；兩輪各 2 次都穩定。之前的基線（v1.97.2 之後）：`bun test` **1031 pass / 0 fail（85 檔）**。更早的基線（2026-12-02 晚）：`bun test` **999 pass / 0 fail（82 檔）**；`bunx tsc --noEmit` 乾淨；`.run/verify-ai-settings.ts` 13/13、`.run/verify-cube-settings.ts` 34/34、`.run/verify-ai-key-error.ts`（壞金鑰 502＋人話、正常金鑰 6 個模型）、`.run/verify-embedding-options.ts`（同上，3 個模型：`qwen3-embedding:0.6b`／`qwen3.5:2b`／`translategemma:4b`）、`.run/verify-embedding-dimension.ts`（維度實測 1024、測試連線 1024 通過／1536 失敗、換版後鎖還在）、`.run/verify-systemone-options.ts`（決策插槽設定頁有「抓取選項」、壞金鑰 502 含 U+3109、Ollama 3 個模型、沒有 /models 時說出「只定義了 /decisions」；驗完還原綁定）、`.run/try-systemone-decide-live.ts`（活端點三題 735 ms、抓取選項 1 個＝`d3:mini`、少 /v1 的 404 人話、壞題目送出前擋下）、`.run/try-systemone-four-types-live.ts`（四種題型：noul／choice／score 200、影像走 assets→422→images 換手、box 被擋翻成人話）、`.run/verify-systemone-live.ts`（執行中的服務 1.8.0：設定頁 200、抓取選項 200／1 顆；`SYSTEMONE_BASE_URL`／`SYSTEMONE_MODEL` 可換端點）、`.run/verify-systemone-sources-live.ts`（FastFlowLM；ollama 用 `SYSTEMONE_OLLAMA_URL` opt-in）、`.run/probe-systemone-source.ts`（形狀＋清單＋速度＋GPU 佔比）、`.run/bind-systemone-local.ts`（抓取選項 200 → 存檔 302 → 設定頁看得到）、`.run/verify-systemone-test.ts`（決策測試按鈕：`dui-ai` 四步 622／494／483／492 ms 判「適合」、本機 `d3:2b` 3334／3655／3736／4197 ms 判「太慢」、壞端點回人話）、`.run/verify-ai-test.ts`（AI 測試按鈕：思考開首字 6.26 s 判「思考型模型」、關思考 0.15 s 判「適合」、壞端點回人話）PASS。
- **決策插槽「抓取選項」的活端點實測（2026-12-01）**：`dui-ai:52626` 的 `GET /v1/models` 回 49 個 FLM 模型（48 個型錄名），按鈕 4 ms 回清單；`dui-ai:52625` 沒開（ECONNREFUSED）→ 「連不到端點（…）：連線被拒絕」那句人話。`.run/try-systemone-options-live.ts <baseUrl>` 用表單候選值打真的 HTTP、不動已存設定，跑完刪 session。
- **決策端點的真實線路形狀（2026-12-02 二次更正，以官方 OpenAPI 為準）**：`https://api.typesafe.ai/openapi.json` 只有兩條路徑 —— `GET /v1/models` 與 `POST /v1/systemone`；請求 `{ model, state, questions: {「題號」: { type, instructions, criteria } } }`（題目文字叫 `instructions`，雲端不認 `text`）、回應 `{ model, answers: {「題號」: {noul | choice+probabilities+confidence | score}}, usage }`。`questions` 是**物件不是陣列**；choice 的 `criteria` 是 `{key: 說明}`、score 是 1–10 個說明字串（位置＝分數）。本機 `dui-ai:52626`（同一個埠也有 OpenAI Chat 相容）另有 `GET /v1/systemone/models` → `{object:"list", data:[{id:"d3:mini", api:"systemone", max_input_tokens, modalities}]}`；**`/v1/models` 是另一個後端**（FastFlowLM 49 顆，`d3:mini` 不在裡面）。`/v1/decisions` 只是這台機器的**別名**（仍回 200，不在 OpenAPI 裡）；`model` 會被忽略、固定算 `d3-mini`（回 620–740 ms、`output_tokens:0`，讀 logits）；`state` 沒給也回 200。沒有 `/decide`。**影像與 `box`（2026-12-02 實測）**：官方收 `assets:{佔位符:{type,format,data_base64}}`＋佔位符要出現在字串裡＋標頭 `TypeSafe-Danger-Zone-Images: true`；本機收 `images:["data:image/png;base64,…"]`、不認佔位符（按順序看圖）、送 `assets` 回 422「'assets' not understood」。cube 1.6.0 先照官方送、只認那一句 422 才換 `images` 重打。`box` 本機**沒實作**（`unsupported question type 'box' (choice, noul or score)`）；`score` 本機要求 ≥2 級（OpenAPI 寫 minItems 1）、`choice` 上限 255 兩邊一致、`state` 缺席本機照收。 **第三台：ollama 0.40.17（`127.0.0.1:11434`，`d3:4b`，capabilities `["decision","vision"]`；`d3` 已於 2026-12-02 卸載，形狀事實仍有效）**：三種題型都通（0.972／`calm` 0.63／1.89）；影像**只收純 base64 的 `images`**（data URL 400 `illegal base64 data`），而 `assets` **回 200 但圖根本沒進去**（送 assets 與完全沒給圖答案一樣：`blue` 0.67 vs 0.65；純 base64 才是 `red` 0.9995）—— 唯一不報錯的錯。`box` 也沒實作（`"type" must be one of: choice, score, noul`）。模型清單：`/v1/systemone/models` 404、`/v1/models` 4 顆（含嵌入／翻譯）、只有 `/api/tags` 的 `capabilities` 分得出 `d3:4b`；FastFlowLM 的 `/api/tags` 沒有這個欄位、雲端沒有這條路徑。cube 1.7.0 的判定：`/api/tags` 有 `capabilities` 且含 `decision` → 直接送純 base64；否則照 1.6.0 的 `assets`→422→data URL→base64 階梯。**本機 `d3` 已卸載、只接 `dui-ai:52626`／`d3:mini`（2026-12-02）**：本機 ollama 是純 CPU（`i3-N305`、`size_vram=0`），`d3:4b` 三題 30 s、`d3:2b` 12 s，都貼在或超過 cube 的 20 s 上限；`d3:mini` 走 NPU（單題 0.5 s、三題 0.6 s、三題＋一張圖 1.5 s）。量測數據與邊界（`usage.output_tokens` 永遠 0、`d3:2b` 的 `context_length` 4096、慢在讀輸入而不是影像）記在 `CHANGELOG.md` 的 v1.87–v1.89 條目。**端點形狀判斷保留三種**（`/api/tags` 有 `capabilities`＝ollama 形狀），同一個 ollama 換到有 GPU 的機器就快一個數量級。GPU 由端點自己說：`GET /api/ps` 的 `size_vram`（0＝純 CPU）；`.run/probe-systemone-source.ts <baseUrl> <model>` 一次印形狀＋清單＋速度＋GPU 佔比。cube 1.8.0 另修一個誤導：有 `capabilities` 但 0 顆 `decision`（卸載後的本機 ollama）時不再把嵌入／翻譯模型列成選項，而是說「這台沒有決策模型，名稱直接填」。**平台目前沒有 `decide()` 的消費端**，接第一個呼叫端時要決定逾時與題數（工具路徑 `TOOL_TIMEOUT_MS` 15 s，`apps/ai-cubes/src/tools/index.ts:87`）。
- **決策模型插槽的「測試決策模型」（2026-12-02，應用層 v1.92）**：只有綁的 cube 宣告 `systemone.decide` 才出現（能力判斷，不看插槽 key），取代一次性的「測試連線」。按鈕開原生 `<dialog>`，依序 `POST /bindings/<slot>/decision-test` 四次（`step=warmup|noul|choice|score`，一次一步、JSON），每次只呼叫 cube 的 `decide()`；用**表單上的值**、不存檔。暖機不算速度；三題中位數 > `DECISION_TEST_SLOW_MS`（3 s）→ 紅字「太慢了：這個模型不適合當決策模型」，> 1.5 s 偏慢。每步上限 = manifest `limits.timeoutMs`（最多 30 s），Client 關窗會 abort。稽核 `binding.decision.test`（白名單 `step`＋`latencyMs`）。本機 `d3:2b` 已裝回當**慢速樣本**（正式插槽仍只接 `dui-ai`）；量到的純 CPU 速度約 3.7–4.2 s／題。
- **AI 插槽的「測試 AI 模型」（2026-12-02，應用層 v1.96；v1.97 品質分兩段）**：六步（`warmup|capabilities|first-token|throughput|quality|quality-deep`），一步一個 JSON，只呼叫 cube 的 `capabilities()`／`chat()`／`stream()`；用表單上的值，**測試本身不寫 DB**。能力偵測（cube 有 `capabilities()` 才出現）用行為探測：`reasoning_content`／`reasoning_tokens`，同題不同參數、扣掉兩次基準的自然變異，判「會不會思考、能不能關、支援哪幾級」；結果放表單隱藏欄位，**存檔才寫進 `config_json._capabilities`**（含 `forConfig` 指紋），表單一改就清掉並鎖住儲存鈕，後端也擋。品質是 11 題固定題庫、**分兩段**：`quality`＝基礎 6 題（算術／邏輯／指令／JSON／常識／工具選擇，約 40 秒），跑完停下來問「要不要深入」；`quality-deep`＝深入 5 題（質數／三位數乘法／寫程式／畫 SVG 折線圖／看圖，1–2 分鐘）。只跑基礎的門檻 ≥5/6 良好、≤2 不建議；跑完 11 題 ≥9/11 良好、≤6 不建議（兩套都在 `services/ai-quality.ts`，由伺服器用 `data-*` 帶給前端）。速度＋品質合成成績單。各模型實測見〈模型評測基線〉；`qwen3.5:2b` 純 CPU 128 tokens 28 秒、不回報 reasoning，能力偵測逾時。決策模型測試仍是獨立對話框（`slot-test-*` 共用）。**儲存入口只有頁面下方那顆**（v1.97.2）：對話框不再放第二顆「儲存設定」（原本只是替頁面那顆 `requestSubmit`），測完只解鎖頁面那顆並提示「關掉視窗再按」；`data-capability-lock` 常駐、由前端填兩種話（還沒測／改了設定）；改任何欄位都重測（只有 `defaultReasoning` 例外）；`canCapabilityTest` 另要求 `aiTestSupported()`，否則「有 capabilities() 沒 ai.provider」會死鎖。**兩顆詢問按鈕的 click 綁定有測試釘住**（v1.97.1：`answerDeep(` 至少三處＝定義／關窗取消／按鈕點擊；只斷言「按鈕存在」抓不到「按了沒反應」）。
- **模型評測（2026-12-04，重置後使用者實測，Lemonade `http://dui-ai:13305/api/v1`）**：`Ornith-1.5-35B-A3B-Loom` 首字 0.9 s／86.1 tok/s／品質 **11/11**（含看圖看得懂）、會思考可關、**不支援分級（只認開／關）**、`_capabilities.platform.vision = "ok"`；`K2-Horizon-MoVA-36B-A4B-GGUF` 首字 1.4 s／48.4 tok/s／品質 **10/10**（看圖量不到→`unsupported`、不計分）、會思考可關、支援 low/medium/high。兩顆結論都是「適合」，建議預設 `medium`（Ornith 的 medium/high 實際都等於「開」，分級是空陣列）。**看圖失敗不是模型問題**：端點回「不收圖片」通常是 llama-server 沒載 mmproj，要看圖得在端點載入時掛上去；測試頁照規格記 `unsupported` 並排除該題分母。
- **`Sage-A1.5-Loom` 淘汰（2026-12-04 23:50，使用者定案）**：同一台 `dui-ai:13305`、開思考（medium）——速度看起來沒問題（91.3 token/秒），但**思考不收斂**：首字那一步 1024 個 token 全在想、一個答案字都沒吐（9.8 秒）；品質 **8/11**，其中三題是**逾時不是答錯**（指令遵循 25 秒、寫程式／畫圖 60 秒），換算下來它在一句「只輸出小寫英文」上想了 2,300+ 個 token。關掉思考很快（首字 146 ms、80.7 token/秒）但品質 **9/11**：多步算術答 570（正解 594）、SVG 折線 5 個頂點（要 4 個）——「關掉思考的 Sage」補不上推理位置。同題對照 `Qwen3.6-35B-A3B-MTP-GGUF`（medium）：首字 6.4 秒、96.0 token/秒、**11/11**（基礎 6 題 37 秒、深入 5 題 48 秒，指令遵循 14.4 秒、寫程式 21.1 秒）。**結論：Sage 不適合 agent（指令遵循一步就吃掉 25 秒上限）、也不適合當推理模型（思考鏈停不下來）；`ai` 維持 Ornith。** 不要再拿它重測。
- **`Nanbeige4.3-33B-Loom` 淘汰（2026-12-05 00:14，使用者定案：這台 AMD Halo 395+ Max 不適合稠密模型）**：同一台 `dui-ai:13305`、medium —— 首字 **9.9 秒**、生成 **11.3 token/秒**（232 tokens，其中 113 是思考）、暖機 17 秒；品質 **9/11**：推理／數學那幾題（多步算術、邏輯、計數、三位數乘法）全過，掛的是**畫 SVG 逾時 60 秒**與**看圖答錯**（端點有掛 mmproj，看得到圖但答錯）。9.9 秒首字＝113 思考 token ÷ 11.3 ≈ 10 秒，**關思考可降到約 0.2 秒**（品質未測）。慢是**架構**造成：稠密 33B 每個 token 都要讀滿權重，同機 A3B（只啟用 3B）的 Ornith 86.1、Qwen3.6 96.0 —— **差 7–8 倍，換設定救不回來**。結論：**不留**（統一記憶體的 iGPU 機器適合 MoE A3B／A4B，不適合稠密 27B＋）。不要再重測。
- **Qwen 系（2026-12-04～05 併記，同一台 `dui-ai:13305`）**：`Qwen3.6-35B-A3B-MTP-GGUF` 首字 6.4 s／**96.0 tok/s**／**11/11**（medium，思考 483 tokens）；`Qwen3.8-27B-Loom` 首字 2.9 s／32.3 tok/s／**11/11**（思考只 61 tokens、可關、不分級，慢而準）；`Qwen3-Next-80B-A3B-Instruct-GGUF` 首字 **0.2 s**／51.2 tok/s／**10/10**（**不支援圖片**、思考關不掉、暖機 21 s；`reasoning_effort` 端點忽略→實測判為非推理模型）。三顆的中文常識／中文表達全過。**A3B 家族才適合這台**；`ai` 仍維持 Ornith（11/11 且含看圖、86.1 tok/s）。`GLM-4.7-Flash-GGUF`（2026-12-05 實測，同 11 題題庫）：暖機 0.2 s（模型已在記憶體）、首字 **7.3 s**、生成 **64.7 tok/s**（760 tokens，其中 475 是思考）、品質 **10/10**（看圖 `unsupported` 不計分）、會思考可關、不分級、建議 medium —— **品質與 Ornith 同級、速度排第三，中文是強項；但首字 7.3 秒全是思考造成（475 ÷ 64.7 ≈ 7.3），而且關思考會掉分（2026-12-03 舊 8 題實測 6/8：多步算術 448、837×294 算成 245898），所以只能開著 medium、不適合 agent。** 「首字延遲 ≈ 思考 token 數 ÷ 生成速度」是這批模型的通則（GLM／Qwen3.6／Nanbeige 三顆都對得上），不是端點慢。
- **`Qwen3-Coder-30B-A3B-Instruct-Loom`（2026-12-05 實測，同 11 題題庫）**：暖機 10 s、首字 **0.1 s**、生成 **99.5 tok/s**（111 tokens，全批最快）、品質 **8/11**、測不到思考（**真的非推理模型**，`reasoning_effort` 不送——與 Qwen3-Next 的「端點忽略」不同）。掛三題：**三位數乘法算錯**（837×294 寫成 246,378）、**SVG 折線 x 只跨 150**（門檻 160，差幾何精度）、**看圖答錯**。但它是 coder 模型，題庫只有一題程式（寫程式 ✓），**指令遵循／格式／工具選擇也全過** —— 8/11 不該當淘汰依據，而是「這個題庫不對口」。定位：`coder` 插槽候選（速度第一、無思考、每步都便宜），**不要放 `ai`**（推理位置弱、看圖錯）；真的要選 `coder` 得另外用多檔案修 bug／tool calling 的題組驗。
- **`Devstral-Small-2507-GGUF` 淘汰（2026-12-05 實測，同 11 題題庫）**：暖機 12 s、首字 0.2 s、生成 **14.6 tok/s**、品質 **6/10**（看圖 `unsupported` 不計分）、測不到思考（**真非推理模型**）。錯：多步算術 1117、邏輯 19、**工具選擇（回了 `bash export TZ=…` 而不是挑工具）**、三位數乘法 245,778；對：指令遵循、格式、中文常識、質數計數、寫程式、畫圖。**稠密 24B 的頻寬預測命中**：Q4 約 15 GB → 上限 256÷15 ≈ 17，實測 14.6 ＝ 86% 天花板（與 Nanbeige 稠密 33B 的 88% 一致）。結論：**不留**——品質 6/10 已到門檻下緣，而且它是 agentic coding 模型卻連 tool choice 都掛，`coder` 候選由 `Qwen3-Coder` 勝出。不要再重測。
- **`Qwen3-Coder-Next-GGU`（2026-12-05 實測，同 11 題題庫）**：暖機 20 s、首字 **0.2 s**、生成 **43.1 tok/s**、品質 **10/10**（全部答對，看圖 `unsupported` 不計分）、測不到思考（真非推理）。**`coder` 插槽候選定案：Coder-Next 勝過 Coder-30B**（10/10 vs 8/11，代價 43.1 vs 99.5 tok/s；coder 的輸出短，43 tok/s 夠用，首字 0.2 s 才是關鍵）。與 `Qwen3-Next-80B-A3B` 同族，速度 43.1 vs 51.2 合理。
- **清單類 UI 不要再交 `<datalist>`**（2026-12-06 使用者實測踩到）：模型測試頁「抓清單」顯示「抓到 21 個」卻按不出東西 —— datalist 只在打字或按方向鍵時才展開，滑鼠點一下在 Chrome 沒反應。做法改成抓完才顯示的 `<select>`（`data-mt-model-select`，第一列「從清單挑（共 N 個）」、選一顆寫回輸入框、輸入框不再綁 `list=`）。新增 `.run/verify-model-select.ts` 從登入後的 HTML 驗 11 項。**教訓：寫在 `MODEL_TEST_BOOT` 這類 template literal 裡的 JS，註解不可以出現反引號**（整段字串會提早結束，`tsc` 報 `Cannot find name` 一串怪名字）。
- **左側「模型能力」卡與 DB 不一致（2026-12-05 查證，待修）**：截圖上卡片寫「會思考／無法完全關閉／支援分級 low/medium」，但 `data/system.db` 的 `cube_installations.config_json._capabilities` 存的是 Ornith 的「會思考／可以關閉／**不支援分級**」。卡片讀的是 `apps/ai-cubes/src/views/admin.ts:1585` 的 `input.values._capabilities`（表單隱藏欄位／已存 profile），**不是即時探測**。先前以為是「catalog 宣告 vs 實測」的矛盾，已更正為「卡片顯示的 profile 可能不是 DB 那一份」（換模型後沒重繪／顯示到別份）。要修再查 `values._capabilities` 在 GET 時怎麼填。
- **稠密模型的頻寬速算法（本機實測校準，2026-12-05）**：實測 tok/s ≈ 0.85 × (256 GB/s ÷ 權重 GB)；33B Q4≈20 GB→11.3（預測 12.8）、24B Q4≈15 GB→14.6（預測 17）。MoE A3B 每 token 只讀約 1.8 GB，上限跳一個數量級（Ornith 86.1、Qwen3.6 96.0）。**看到「稠密 20B＋」就能先判 15 tok/s 級，不必測。**
- **模型評測基線（2026-12-03，Lemonade `dui-ai:13305`）**：現行 6 題題庫全部 6/6 —— 35B、gpt-oss-20b、Gemma-4-E4B、MiniCPM-V-4.6、GLM-4.7-Flash（1.5–4.9 s／題）。思考行為：35B 會想可關不分級；gpt-oss 會想**關不掉**、分級 low/medium/high；Gemma-4 會想可關不分級（catalog 沒 reasoning 標籤）；MiniCPM 會想關不掉不分級；GLM-4.7-Flash 會想可關不分級（catalog 標籤只有 chat/tool-calling）。候選加題（品質步驟 20 s 上限內）：1–100 質數＝25（MiniCPM 空答 4.7 s、GLM 13.8 s 過）；837×294＝246078（Gemma 錯、GLM 6.8 s 過）；strawberry r＝3（Gemma 錯、GLM 3.8 s 過）。**關思考實測（同 8 題，`reasoning=none`；gpt-oss 關不掉、none 會退到 low）**：35B 7/8（多步算術錯：570）、GLM 6/8（算術 448、837×294 算成 245898）、Gemma-4 6/8（算術 610、837×294 算成 245658）、gpt-oss 8/8（low 也全過，4.2 s）。**結論：預設不能關思考**（三個能關的模型關掉後全部錯多步算術）；分級模型維持 medium。**11 題題庫（2026-12-03，Qwen3.6-35B-A3B-GGUF）**：關思考 10/11（只錯多步算術 570；首字 0.1 秒、55.6 token/s），開思考同題答對 594 但要 13–19 秒。**已決（v1.97）**：題庫 6 → 11 題、分兩段（見上），不再用 8 題方案。新題型的評分全部機械化：寫程式在 `node:vm` 空 context 真的跑 4 個案例（含空白邊界；`codeGeneration` 關字串產生＋原始碼黑名單擋 `constructor`／`Function`／`import(`／`process` —— **vm 不是安全邊界，Bun 1.4.4 實測 `this.constructor.constructor('return process')()` 仍可跳脫**）；畫圖只看折線座標結構（頂點數／x 遞增且橫跨 ≥160／y 與資料反向／在 viewBox 內／無 `<script>`）；看圖是程式畫的 240×240 PNG（3 個黑圓、832 bytes，`ai-vision-image.ts` 自己組 PNG＋CRC，不進 repo 二進位檔），端點回「不收圖片」記 `unsupported`，結果寫進 `_capabilities.platform.vision`，設定頁顯示「👁 看得懂圖片」。**每題 `maxTokens` 必須 8192**：思考型模型回答程式題會把 2048 全花在推理、`content` 回空字串（35B 實測），那會誤判成「不會寫」。每題上限一般 25 秒、程式／畫圖 60 秒。
- **「關思考」沒有統一參數（2026-12-06 實測）**：Ollama `/v1` 只認 `reasoning_effort:"none"`，送 `chat_template_kwargs.enable_thinking=false` 會被忽略（`qwen3.5:2b` 照樣想 460 token／45.9 秒）；llama.cpp（Lemonade）／vLLM／SGLang 認 `chat_template_kwargs`（本機 Lemonade 實測 146 ms 關掉）。cube `ai-openai-compatible` **2.4.4** 的能力偵測：關閉機制兩種都試（有效的記進 `_capabilities.disableVia`，執行時只送有效的；沒有這個欄位的舊 profile 沿用 `chat_template_kwargs`）；**基準探測逾時就降成 128 token 有界重試**（純 CPU 的 2b 不帶參數會想滿 1024 token、20 秒回不來，128 token 則 12.7 秒回來且 `finish_reason=length`＝預設就在想），走這條路就不跑 low/medium/high 分級取樣（每一級都可能想超過 20 秒），`efforts=[]`、`recommendedDefault` 給 `none`。實測 n305 的 `qwen3.5:2b` 一次偵測 34 秒就回得出 profile（`disableVia:["reasoning_effort"]`）。`qwen3.5:2b` 關思考 0.58 秒但算術答錯（561，正解 594）——只適合簡單聊天。
- **助手的「推理強度」（2026-12-02 晚，應用層 v1.96；v8.69 上限規則）**：助手只宣告四級 `reasoning: none|low|medium|high`（預設 medium；其他值／缺值一律 medium，沒有舊名別名）。`ExecutionPlan.reasoning` → `worker-host` 附在每個 AI 插槽請求 → **AI Cube 依 `_capabilities` 換算**：非推理模型不送；只認開關的 none/low→關、medium/high→開；支援分級送 `reasoning_effort`；none 關不掉退最低級。平台只認四級意圖，不認識端點參數。**助手設的是期望值，AI 插槽的 `defaultReasoning` 是上限**：`planReasoning()` 取助手期望與 AI 插槽較低的一級放進計畫（沒有助手時用 AI 插槽的預設）；助手頁四級照列、不改寫儲存值——助手可能從市集下載、AI 模型隨時可能更換，只在執行時收斂。`defaultReasoning` 也是新助手預設；有 `capabilities()` 的 AI Cube 存檔前必須先完成能力偵測。
- 架構：單節點＝一台部署＝一顆機器人＝一個擁有者。只有一個庫 `data/system.db`（`SYSTEM_SCHEMA_VERSION = 14`、**27 張表**；名單唯一來源是 `packages/kernel/src/schema.ts` 的 `SYSTEM_SCHEMA_STATEMENTS`，`platform-tables.ts` 已刪）。**沒有 migration 鏈**：改 schema ＝ 刪庫重跑 setup，版本落後只補表並示警。
- **cube 的相對路徑一律接 `ctx.paths.root`（＝`AICUBES_ROOT`），不是 `process.cwd()`**：`marketplace.local` 2.0.1、`store.local` 1.3.1 修的都是這個（換過資料目錄之後，前者對外回空清單、後者把檔案寫到別的地方）。`loadSetting()` 拿不到 `paths`（`CubeSettingContext` 只有 `id`／`version`／`log`），所以這種修法只能在 `create()`。
- 六顆核心插槽（`core: true`）：`ai`(head)、`agent`(head)、`embedding`(platform)、`systemone`(platform)、`policy`(platform)、`schedule`(platform)；`db`／`store`／`auth`／`coder` 是 `dev`，`downstream`／`marketplace`／`audit`／`upline` 是 `platform` 的選配（`core: false`）。插槽定義共 14 份 `cubes/resources/official/slot.*.json`。**`place` 必填、只有三組**（`head`／`platform`／`dev`）：沒有舊值對照表，身體部位那一套已從程式與資源檔一起刪掉（2026-12-04）。**核心數的唯一事實來源是 `slots.is_core`**（現查 6 列），程式與文件裡殘留的「七個／七大／八個／四核心」字樣已清（`views/admin.ts` 兩句、`services/marketplace.ts`／`services/bootstrap.ts`／`gateway/execute.ts`／`packages/shared/src/types.ts`／`views/robot.test.ts` 註解、應用層文件 `OPTIONAL_SLOTS` 那句；`OPTIONAL_SLOTS` 這個常數本身已不存在）。就緒判定是六顆全解析得到安裝（`isPlatformReady()`），`/v1/runs` 與 `/app/chat` 都被它擋；要放寬成「先能聊（`ai`＋`agent`）再補其餘」是改那一條，不是改插槽數。
- 服務現況（2026-12-04 12:07 **重置後重啟**，pid **443701**）：資料目錄 `data/` 整個刪掉（`system.db`／`master.key`／`jwt-public.pem`／`shelf`／已裝 cube／日誌）後重開，回到**剛部署、setup 未完成**的狀態：開機日誌 `seeded 34 basic item(s) onto the shelf`／`seeded 16 official cube(s) into the library`／`slot definitions from the shelf: 14 installed`；庫內 `users` 0、`cube_installations` 0、`bindings` 0、`cube_versions` 16、`slots` 14、`meta.setup_completed` 不存在；`/setup` 200（初始化精靈）、`/login` 302 → `/setup`。**擁有者 `hector@dui.com.tw`、站台名稱與所有插槽綁定都隨舊庫消失**，等使用者手動再跑一次 setup。**2026-12-04 23:40 使用者已手動跑完 setup**：`meta.setup_completed=1`、擁有者 `蔡宗庭`／`hector@dui.com.tw`（`usr_mx953axeX3V96IyX`）、`skills` 2／`assistants` 2／`slots` 14／`cube_versions` 16、`cube_installations` 1（`official.ai.openai-compatible@2.4.1`，端點 `http://dui-ai:13305/api/v1`、模型 `Ornith-1.5-35B-A3B-Loom`、`_capabilities` 已存）、`bindings` 只有 `ai`；`/setup` → 302 `/login`、`/login` 200、`/` 公開首頁 200、未登入 `/overview`／`/bindings/*`／`/marketplace`／`/admin/settings` 401；**六顆核心只綁 1 顆，`/app/chat` 與 `/v1/runs` 仍是 503 `platform.not_ready`**（未帶金鑰先 401），其餘五顆要自己到市集安裝 cube 再綁。開機日誌正常（`seeded 34`／`16`／`14 installed`），只有 `/favicon.ico` 404（無害，還沒補 icon）。起法不變：`AICUBES_PORT=7000 AICUBES_PUBLIC_URL=http://DUI-N303:7000 setsid nohup bun apps/ai-cubes/src/index.ts >> data/logs/server.log 2>&1 < /dev/null &`（`data/logs` 不在 `ensureDirs()` 內，重啟前要先 `mkdir -p data/logs`）。以下為重置前的舊狀態，留著查歷史：舊 pid 426867／437084，`ai` 2.3.0、`embedding` 2.3.0、`agent` 1.4.0、`systemone` 1.8.0、`policy` 1.3.0、`schedule` 1.2.0 曾綁定；`/app/chat` 助手 `reasoning=medium` 首字 8.2–11.1 秒、`none` 首字 0.18 秒；庫內曾有 16 顆 cube＋30 筆版本。

- **程式碼插槽（2026-12-03，應用層 v1.98 Stage 1）**：`coder` 是**選配插槽**（`core:false`、`place: "dev"`、`coder-cube`、要 `coder.provider@^1.0`），沒綁不影響 `isPlatformReady()`。官方 `official.coder.openai-compatible` 走**插槽動作**那條（`SLOT_APIS` 不列它）：`run("generate", {task,prompt,constraints})` → `{text,model,usage,finishReason}`，固定「只回程式碼」提示詞、溫度 0.2、上限 8192、剝 ``` 圍籬。工具 `ask_coder`（`tools/coder.ts`）放寬 `timeoutMs` 180s／`maxResultBytes` 32KB（其餘工具仍 15s／8KB）；**`requiresSlot:"coder"`：插槽沒綁定時 `listRunnableToolSpecs()` 在簽信封前就把它篩掉（模型看不到→自己做完，不是叫了才回錯）**，簽完才解綁的競態回 `ok:true`＋「請你自己完成」；設定頁仍列出並標「要先綁 `coder` 插槽」。**助手的 `toolNames` 沒勾就沒有**。開機 `ensureOfficialSlots(missingOnly)` 會自動補插槽定義，**cube 要自己去市集下載**。驗證：`bun test` 1069 pass／`tsc` 乾淨／`.run/verify-coder-tool.ts`（貨架→安裝→綁定→`loadSlotCube`→工具→mock 端點＋沒綁定不列入清單）。**還沒做**：品質測試把 SVG 題標 `delegated`（Stage 3）、通用插槽動作通道（Stage 2）。
- **SVG 題的定調（2026-12-03）**：固定 4 點折線會過關 **不代表**會畫圖（加色彩、動畫、複雜圖形會壞），所以正解不是加題目，是**把生成外包給 coder 插槽**；在那之前 SVG 題測的仍是 AI 模型自己，失敗要解讀成「建議綁 coder 插槽」。

## 一台機器人 ＝ 一個 App（2026-12-10 定案，v8.60／v2.09）

- **核心＝機器人**：頭（`ai`＋`agent`）／身體（核心插槽＋平台組選配）／對外 `/v1/runs`＋`/v1/models`。**沒有開發台**（v8.58 從核心拿掉），也**沒有 app cube**（v8.59 想做，v8.60 決定不要）：App 要的東西原本就有了 —— 資料是 `db` 插槽、入口是 `/v1/slots/:slot/:method`、對話是 `/v1/runs`。
- **端點由「裝了什麼」決定，不是由程式碼的頁面決定**：決策插槽裝了才有 `/v1/decide`、embedding 裝了才有 `/v1/embeddings`（都還沒開）。想在核心加一條網址之前先問「這是機器人的身體，還是某一顆 cube 的事」。
- **一台機器人 ＝ 一個 App**：庫、助手、貨、金鑰都是「這台」的。第二個 App＝再部署一台，不要在同一台上開第二把金鑰／第二池助手。
- **金鑰一把、Setup 時產生**（v8.60）：`api_keys` 只有一列（`getRobotApiKey()`／`ensureRobotApiKey()`，`ROBOT_API_KEY_SCOPES` 五條全開）。`/setup/complete` 簽發並**在完成頁顯示一次**（回 200，不 redirect、不走查詢字串），之後到 `/admin/keys` 重新產生（舊的立刻失效）。`/dev`、`/app/keys` 都 302 到 `/admin/keys`。
- **不要重複設定 AI**：第一台當上線，其他台（下線）沒有 `ai`／`agent` 也能跑 —— 執行交上線代跑（`gateway/upline-run.ts`），本機自己記 run／用量／稽核。這是「多機器人」不必多填一次模型金鑰的機制。
- **已刪除的清單**：`routes/dev.ts` 與三頁、`views/developer.ts` 的 `keysPage`、`views/admin.ts` 的 `devAssistantsPage`、`views/layout.ts` 的 `appCubeNotice()`、`api_keys.default_assistant_slug`、`Errors.devAssistantUnresolved`、`resolveAssistantForApiKey()`、`apiKeyCreateSchema`、`views/admin-keys.ts` 舊的多把金鑰版。**留下的是插槽的 `place: "dev"`**（對外開放的旗標，跟助手無關）。
- **助手只有一池**：`assistant.place !== "platform"` 仍是 `assistant.place_mismatch`，但 v8.60 之後已經沒有任何入口能建立別池的助手，那只是舊資料的防禦。

## 對外憑證：根金鑰 ＋ 短期權杖（2026-12-10，v8.61／v2.10.0）

- **兩層憑證**：`sk_live_` 根金鑰（永久、五條 scopes 全開、**只放後端**）→ `POST /v1/token` 換 JWT 權杖（60–3600 秒、預設 900、scopes 只能是子集）。同一組 `/v1/*` 都吃兩種。
- **撤銷機制就是短壽命**：無狀態 JWT 不能個別撤銷；但每張票都會回頭查根金鑰（`findApiKey()`），所以根金鑰撤銷／到期 → 已發出的票全部失效。scopes 取交集（只降不升）。
- **擋「用票換票」**（403 `auth.token_exchange_forbidden`）：不擋＝15 分鐘的票可以無限續命，短期就變成裝飾。長得像 JWT 的垃圾仍是 401 `auth.invalid_key`，別用 403 誤導呼叫端。
- **沒做的**：到期強制、IP 綁定、速率配額、異常來源告警；也沒有 OAuth／PKCE（那解的是「第三方代終端使用者」，這裡只有一個擁有者）。

## 對外不做 OpenAI 相容（2026-12-10 定案）

- **對外就三條**：`/v1/runs`（機器人本體）、`/v1/models`、`/v1/slots/:slot/:method`（v8.66 移掉 `/v1/translations`）。**不追 OpenAI 標準**：`chat/completions`／`responses`／`agents`／`conversations`／`realtime`／`audio`／`images`／`files`／`batch`／`fine_tuning`／`evals` 全部不做；組織與管理段（§6）連討論都不必。使用者定案語：「**我們的路跟 OpenAI 不完全相同**」。
- **理由**（別再重做一次盤點）：① 每一條 OpenAI 端點都是「這台會 X」的承諾，而能力來自綁定的插槽／Cube —— 沒綁就只能是 503，硬開等於假承諾；② SSE 是 Cube 的 frame **原樣透傳**（`message.delta`…），相容要加一整層轉譯，換一顆 Cube 就可能壞；③ OpenAI 生態預期多金鑰／組織／專案，我們定的是一台一鑰；④ `files`／`batch`／`fine_tuning`／`vector_stores` 是模型供應商或插槽的責任，不是平台的。
- **`/v1/runs` 保留**（不是 OpenAI 形狀，但它能精確表達指定 assistant／skill／`page`，OpenAI 沒有對應位置）。若哪天真的要做相容外殼，最小可行片是 `chat/completions`＋`completions`＋`models`＋`embeddings`＋`moderations`（約 1.5 天）；`responses` 必須先有 conversations／threads 持久化 —— **DB 目前沒有這兩張表**。

## 分層與決策插槽（2026-12-04 已完成）

- **判準＝輸出空間**：封閉輸出（機率／向量／固定格式）兩層都能用；開放輸出（自由文字＝`ai.provider`、開放動作且可迴圈＝`agent.runtime`、整份程式碼＝`coder`）只有 agent 能用。
- **`SLOT_AUDIENCE` 是程式常數**（`packages/kernel/src/cubes.ts`，跟 `UPLINE_SLOTS` 並列）：`ai`／`agent`／`coder`→`["agent"]`，其餘預設兩層。**不放插槽定義**——那等於讓市集資源自己宣告「我可以給前處理用」。沒列到的插槽預設兩層（新增插槽不會安靜消失）。
- **工具的層由插槽推導**：`ToolSpec.layers` 在 `tools/index.ts` 的 `layersOf()` 算好；`selectToolsForLayer()`（kernel）再乘助手 `toolNames` → `plan.tools`／`plan.preprocessTools`。`ask_coder` 自動 agent-only，`decide` 自動兩層。
- **計畫帶 `systemone`**（沒綁／不在 `active`＝`null`），被 `planHash` 圈住、進 `allow.cubes`；`allow.models`＝推理模型＋決策模型；`allow.preprocessTools` 是新欄位（前處理那一輪的允許清單）。內部區驗 `plan.*Tools ⊆ allow.*Tools`。
- **`decide` 工具**（`tools/decide.ts`）：`{question, options(2–10), context}` → `systemone.decide()` → 回 choice＋機率；候選項**由呼叫者給**；自己寫 `decision.decide` 稽核（`step`／`count`／`chosenIndex`／`confidence`／`latencyMs`，**不含文字**）。插槽叫不到回 `ok:true`＋「自己判斷」。
- **前處理 runner**（`gateway/preprocess.ts`）：目前只有「裁工具」。條件＝助手勾了 `decide` ＋ `plan.systemone` 有值 ＋ 候選（`plan.tools` 去掉 `decide`）≥2；一次 `decide` 呼叫問每顆工具一題 `choice`（`需要`／`不需要`，id＝工具名）；**只有明確回「不需要」才拿掉**，全部不需要／逾時 30s／丟錯／插槽叫不到→**退回全部**（記 `run.preprocess`）。在簽信封**之前**跑完，`planHash` 才涵蓋裁完的結果。
- **兩條界線不變**：① 安全與稽核的否決權留在 `evaluatePolicy` 與平台，`decide` 只決定非安全的選擇；② 每次 `decide` 都留紀錄。
- **稽核 detail 白名單有兩份**：kernel `ALLOWED_DETAIL_KEYS` ＋ audit-cube `DETAIL_KEYS`（後者落盤前再過一次，只加前者會被**安靜丟掉**——決策測試的 `step` 就是這樣不見的）。`audit-jsonl` 1.5.0 → **1.5.1**（新增 `step`／`chosenIndex`／`confidence`／`keptCount`）。
- **這台機器 audit 插槽本來就沒綁**（開機日誌「audit 插槽未綁定，本次稽核停用」）：所以 `decision.decide`／`run.preprocess` 在這裡**不會落盤**，要靠 `bun test` 的 e2e（真的 JSONL sink）驗。
- **還沒做**：vision→text（`runRequestSchema` 的訊息只收字串，整條契約帶不了圖）、通用插槽動作通道（`decide` 跟 `ask_coder` 都是內建工具代打，做完之後兩顆都該消失）、品質測試把 SVG 題標 `delegated`。

## 插槽分組與機器人兩個入口（2026-12-04 已完成）

- **`SLOT_PLACES` 從「身體部位」改成「歸屬群組」**：`head`（`agent`／`ai`）／`platform`（`policy`／`schedule`／`embedding`／`systemone` ＋選配 `audit`／`upline`／`downstream`／`marketplace`）／`dev`（`auth`／`db`／`store`／`coder`）。分組依據是「誰在用它」，**不是** `core`。
- **機器人只剩兩個入口**：頭與身體，各自開一個 `ui-dialog ui-dialog-wide` 的插槽清單（`robot.ts` 的 `slotDialogs()`），列上點進 `/bindings/<slot>`；開發插槽直接列在下方（`extensionRack()`，小標「開發插槽」）。手腳留著純裝飾（`aria-hidden`、無 `data-state`、無連結）。
- **顏色與 `n/m` 只算 `core`**：頭＝agent＋ai，身體＝平台組的四顆核心；平台組的選配（audit 等）沒綁是正常狀態，不影響身體顏色。彈窗內分「核心／選配」兩段。眼睛改按 `core === true` 收集（原本靠 `DRAW_ORDER`，改分組就會悄悄改掉眼睛的意思）。
- **沒有升級路徑（2026-12-04 定案）**：`migrateSlotPlace()`／`resolveSlotPlace()`／`normalize()` 全刪，14 份 `slot.*.json` 直接寫新值、系統庫 14 列也已經是 `head`／`platform`／`dev`。`place` 改必填（schema 擋），少寫就裝不進來，錯誤訊息會指出欄位。換版規則不變：`ensureOfficialSlots({ missingOnly: true })` 只補缺的，換已發布的定義要管理員按（`/skeleton` 或 `/overview` 的「全部更新」）——那會動到綁定契約。
- 驗證腳本：`.run/verify-slot-groups.ts`（真的資料庫：列 `place`／分組＋總覽頁七項檢查）、`.run/apply-slot-definitions.ts`（＝總覽頁「全部更新」）。
- **文件（2026-12-04 已同步）**：平台規劃書 v8.42 → **v8.43**（§2 名詞、§4.1 `place` 欄位、§4.2 表格＋手腳回裝飾＋分組理由＋舊值遷移、§5.1 兩個入口與開發插槽排、§5.2、§8.1）、應用層 v1.98.0 → **v1.99.0**（§4.8 整節改寫、§4.9 骨架頁也走兩個入口、§5.6 `coder` 的 `place`、§7 稽核入口那句）、`CHANGELOG.md` `[Unreleased]` 最上面一則。骨架頁的數量小標同時從「開發插槽 N 個」改成「選配插槽 N 個」（它算的是全部非核心）。
- **顯示名叫「Agent AI」但 key 保持 `ai`**（`ai` 出現在 `UPLINE_SLOTS`、`isPlatformReady()`、上線繼承、`plan.ai`）。

## 待辦

- **對外發佈 P1（未做）**：GitHub Actions 在 tag 時建置並推 GHCR（`ghcr.io/hectortsai/ai-cubes`，linux/amd64＋linux/arm64），compose 加「用現成 image」的寫法（保留 build 當開發路徑），image tag 跟產品版本（0.1.0）對齊。Docker Hub 之後再同步鏡像；先 GHCR，因為不用另開帳號、CI 用 `GITHUB_TOKEN`。另：image 目前 754MB，可考慮 `bun install --production` 瘦身。
- **對外發佈 P1（2026-12-16 完成）**：見〈版本與發佈節奏〉。尚可做：image 754MB 用 `bun install --production` 瘦身；Docker Hub 同步鏡像。
- **介面語言的後續三件（2026-12-16 使用者要求記下來，以後做）**：① RTL 版面（阿拉伯文等由右至左的語言，目前沒有鏡像版面）；② 市集語言包下載（語系檔從市集安裝／下載，現在只有出廠三語＋自動／人工補丁）；③ 換翻譯引擎後整批重翻（目前換模型不洗已補譯文，只補新缺的 key）。
- **（已取消）app cube `app@1.0`**：v8.59 想做、v8.60 取消 —— 擴充就是插槽 ＋ `/v1/slots/:slot/:method`，不需要那顆 cube。不要再把它加回 Roadmap。

- **外觀插槽（`ui`／`theme`）刻意不做，一律用預設外觀**（2026-11-30 決定，先擱著）：目前只落地了引擎 —— `packages/cube-loader/src/ui-template.ts`（型別＋`parseUiTemplate()`）、`views/ui-template-builtin.ts`（內建模板）、`renderField()` 產 parts 交給 `renderUiNode()` 組裝。**沒有** `slot.ui.json`／`slot.theme.json`，**沒有**任何程式從插槽綁定讀 `ui.json`，市集上也沒有一顆 ui-cube。`configFormFields()` 的 `template` 參數**只有測試在傳**（`views/ui-template-render.test.ts` 驗換皮後值語義不變），留著是為了以後不必改簽名。哪天要重啟這條線，缺的是：插槽定義（`place` 得先決定 —— 它會決定那顆插槽出現在機器人哪一組）、讀 `data/cubes/<id>/<version>/ui.json`、壞掉時退回內建並把 `errors` 列出。theme-slot 走同一條管線，只是套用位置是 `<style>` 而非渲染器。
- **第二階段的「整站 schema 化」不要做成整頁 JSON UI**：那會變成低代碼引擎（`admin.ts` 3010 行裡有很多一次性佈局）。合理目標是**元件層**：頁面照樣手寫，但呼叫 `panel()`／`table()` 時傳 schema，渲染器可換。`views/ui.ts` 的五個樣板簽名已經是「資料 → HTML」，是這件事的起點。

- **插槽動作還沒長成工具（通用通道）**：`REGISTRY` 現在是 `platformStatusTool`＋`coderTool`（v1.98 Stage 1）。**第二顆是特例**：它自己用 `ToolContext.loadSlot`（＝`loadSlotCube()`）叫 `coder` 插槽，不是「插槽動作自動變成工具」。通用那條（`invoke`／`api/<slot>/<action>`、插槽定義帶 `interface`、13→14 顆插槽升版）還沒做；做完之後 `coderTool` 應該消失、改成由插槽動作長出來。
- **知識插槽整條未實作**（只有討論過、沒有落地的文件）：`knowledge_search`、`db_select` 橋接 db-cube 的 `select()`、ai／embedding 的 `embed()` 都還沒動；`vectors` 表建了但沒有任何程式寫入，Skill 搜尋仍是關鍵字比對。
- 知識插槽 spec §11 三題未決：`db_select` 表白名單走「skill 宣告」或執行期 `describe()` 快取、embedding 與 knowledge 的順序、固定回覆可否客製。
- `reasoning_content` 未處理：`ai` cube 只取 `delta.content`，遇到只吐思考的模型（Qwen3）畫面會空白好幾秒；目前靠 `extraBody` 送 `enable_thinking=false` 手動解。
- **AI 測試的判讀修好了（2026-12-05，三處；`bun test` 1108 passed、`tsc --noEmit` 乾淨）**：①**逾時≠答錯**：`services/ai-test.ts` 的品質題多了 `failure?: "timeout" | "skipped"`——`raceWithTimeout` 改丟帶 Symbol 記號的錯誤（`isTimeoutError()` 另外認 `TimeoutError`／`AbortError` 兩種名字，cube 自己 abort 也是這兩種），畫面（`views/ai-test.ts`）把沒拿到分分成「答錯／逾時／沒跑」三組講，並註明「逾時不算答錯、但仍算在分母」。②**建議值覆蓋**：`cubes/official/ai-openai-compatible/src/index.ts` 新增 `CAPABILITY_PROBE_TIMEOUT_MS=20_000`／`CAPABILITY_SLOW_PROBE_MS=8_000`；單次探測逾時或最慢 ≥8 秒時 `recommendedDefault` 從 `medium` 改成 **`none`**，summary 多一行「想太久（…）：建議預設 none」（Sage 就是被建議 medium 的那顆）。③**能力卡不再騙人**：`views/admin.ts` 的能力卡多兩行——「這份結果是「<model>」測的」與「設定跟上次偵測時不一樣（<欄位>）：下面顯示的還是上一組設定的結果，請重新偵測再存檔」；比對用 `sameSettingValue()`（字串去空白、端點去結尾斜線、物件 key 排序；型別對不上就當「不知道」，不謊報）。**先前「卡片與 DB 不一致」的謎團已定位**：卡片是頁面載入當下的快照（`views/admin.ts:1585` 讀 `input.values._capabilities`），換模型不會重繪，所以瀏覽器裡可能還是前一份 profile；不是 DB 寫錯。新增測試：service 的逾時分類、view 的三種說法、cube 的「正常→medium／逾時→none」、能力卡的三個案例。**版本與上線狀態**：應用層文件升 **v2.00.2**、cube 升 **2.4.1 → 2.4.2**（同版號不覆蓋），`bun run scripts/import-official-cubes.ts` 已導入（`data/cubes/packages/official.ai.openai-compatible@2.4.2.zip`、`cube_versions` 兩筆），`CHANGELOG.md` 的 `[Unreleased]` 已寫條目。服務重啟為 pid **763322**（`/` 200）。**⚠ 還沒完成的一步：`ai` 插槽的安裝仍是 2.4.1**（`inst_30hhqnfltk`），要使用者到 `/bindings/ai?tab=bind` 選 **2.4.2** 安裝後，②的「想太久→建議 none」才會生效；換版後要**重新跑一次能力偵測**（舊 profile 是 2.4.1 測的）。
- 授權數 `seats` 第一版不做（位置已定，見〈市集／上下線〉）；`entitlement` 只存不驗，安裝端驗章未做。
- 稽核匯出／安全版／email 版 audit-cube 未做（換綁定即可，平台不用動）；查詢仍掃全部日檔、沒有每日索引，保留期長＋量大會慢。
- `requiresSlots` 執行期只注入 `db`（`services/audit-sink.ts` 的 `slotHandles()`），其餘插槽還沒做；宣告了未實作的插槽會丟錯→稽核停用。
- 舊版 Cube 沒有「只留上一版」：`deleteVersion()` 只由手動刪除與背景清理候選觸發（三條件：逾齡 30 天＋舊版＋未綁定）。
- `config_readiness` 另兩處（`services/bootstrap.ts`／`marketplace-update.ts`）仍直接讀 `installation.config`；改走 `loadSetting()` 等於每個安裝都載一次模組，成本不值得，**刻意不動**。
- **`loadSetting()`／`saveSetting()` 有 6 顆實作**：`ai.openai-compatible` 2.2.1（範本）、`embedding.openai-compatible` 2.3.0（另有 `options()`／`probe()`）、`systemone.jev-compatible` 1.8.0（另有 `options()`，**沒有** `probe()`）、`db.mariadb` 2.2.0（只有 `saveSetting()`，它沒有東西要收斂）、`downstream.basic` 1.2.0、`schedule.basic` 1.2.0。其餘 9 顆刻意不實作 —— 設定是純量／路徑／枚舉，`required`／型別／`format`／`enum`／`min`／`max` 就表達完了，硬加只是空殼。
- **金鑰非 ASCII 的防呆目前三顆有**（`ai` 2.2.1、`embedding` 2.3.0、`systemone` 1.5.0）：Bun／Node 的 `fetch` 只收 Latin-1 標頭值，金鑰含注音（`ㄉ`＝U+3109）、全形、emoji 或控制字元時，請求在送出前就拋 `Header 'Authorization' has invalid value`。`systemone` 1.6.0 也補了（三個入口：`saveSetting`／`create`／`options` —— 它沒有 `probe`）；`embedding` 2.3.0 是四個入口都問（多一個 `probe`）。
- **判準（往後遇到新 cube 直接套）**：平台**不支援 `pattern`／`minLength`**（`config-schema.ts` 只讀 `minimum`／`maximum`），`x-widget` 的值只驗「是物件或陣列」（`widgets.ts`，`items` 底下完全不看）。所以「字串的形狀」與「陣列的內容」只能由 cube 在 `saveSetting()` 說；平台已經 `trim()` 過文字欄位，別重複做。
- **`writeOnly` 一定要原樣交回 `secrets`**：表單留空＝不變更，平台交給 `saveSetting()` 的是**舊值**；只回 `data` 不回 `secrets` 會把金鑰／密碼清掉（`ai`／`embedding`／`systemone` 的 API Key、`db.mariadb` 的 `password` 都靠這條）。
- `index.json` 舊格式要等所有下線更新才能拆；下線不回報版本、這裡量不到，只能一直標 `Deprecation: true`。
- `cubes/official/marketplace-local/cube.json` 的 `description` 還寫「含授權就不上架」（實際可上架、只是不出貨），等它下次改版修。
- **改 setup 的路徑＝會讓「停在舊分頁」的人撞 404**，而 404 頁面只說「找不到這個頁面」，看不出是版本落差（2026-11-29 真的發生一次：使用者開著改版前的 `/setup`，按「下一步」送 `POST /setup`，新路由沒了 → 404）。已留導回入口（見〈setup 契約〉）。**往後動 `/setup*` 的路徑或欄位，同一個入口要跟著改，並補一條「舊路徑不是 404」的測試**。
- **第 3 步的申請結果沒有回寫畫面**：`applyForUpline()` 回 `{ id, status }`，但 `routes/setup.ts`
  只 `redirect('/setup?step=4')`，`SetupViewState.notice` 只在失敗時走錯誤提示。所以規劃書 §6 說的
  「`approved`＝已接通／`pending`＝等對方同意」兩種字**目前看不到**（要接就在 route 設 `notice`，不必改 view）。
- 貼上端點不會自動拉模型清單，仍要按「抓取選項」（由 cube 的 `options()` 提供）。`ai`、`embedding`、`systemone`（1.3.0 起）都有：`config.schema.json` 宣告 `x-options-source: "models"`，cube 自己打模型清單（OpenAI `{data:[{id}]}`／Ollama `{models:[{name}]}`／字串陣列三種形狀）。**`systemone` 1.7.0 先問 `<baseUrl>/systemone/models`、404 才退回 `<baseUrl>/models`，退回後再問 `<origin>/api/tags` 用 `capabilities` 只留 `decision` 模型**（本機 `/v1/models` 是 FLM 的 49 顆，列錯後端；ollama 的 `/models` 會混進嵌入／翻譯模型）；兩條都沒有才回「直接填名稱」；`systemone` 的 `model` **不是** `x-immutable`，按鈕一直看得見。`embedding` 的 `model` 是 `x-immutable`，鎖住時**不畫**那顆按鈕（唯讀＋「解鎖後會出現抓取選項」的提示），要換就是「解除鎖定 → 抓取選項 → 存檔再鎖」。
- **維度不用猜也不用填（`embedding` 2.3.0）**：`dimensions` 選填、**留空＝自動**（`create()` 不送 `dimensions`，端點回幾維就幾維）；另有 `x-options-source: "dimension"`（按「抓取選項」＝送一段文字進 `/embeddings` 實測長度，回 `1024 維（實測）`）與 `probe()`（「測試連線」真的算一次向量；設定值與實測不符就回失敗並寫出兩個數字）。`cube.json` 的 `defaultConfig` 已拿掉 `1536`。
- **`x-options-source` 不看型別、`x-immutable` 只在有值時鎖**（平台 v8.41 契約，程式沒改）：數字欄位的候選值是字串、選中後照 `integer` 再驗；留空的非必填欄位不會寫進 `immutable_settings`，所以「選填＋自動」合法；要從固定回到自動得先解鎖再清空（鎖還在時清空＝一次衝突）。
- **`applySlotUpdates()` 換版要把 `immutable_settings` 一起搬到新 installation**（`listImmutableSettings()` → `recordImmutableSettings()`，`INSERT … DO NOTHING`）：換版＝換 installation，只搬設定與金鑰的話，等於更新一次就默默拆掉 `x-immutable` 的保護（2026-11-30 實際發生：`embedding` 從 2.2.0 升 2.2.1 後 `model`／`dimensions` 的鎖不見了，已修）。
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
- `data/master.key`＝32 bytes（base64，0600），由 `packages/kernel/src/crypto.ts:19` 的 `getMasterKey()` 在開機時「檔案不存在就產生、存在就讀」，也可用 `AICUBES_MASTER_KEY`（base64）覆寫。它加密 `sys_jwt_keys.private_pem_enc`、cube `secrets`、上線申請私鑰，並衍生 API key 的 pepper（`config.ts:54`）→ **換一把，舊庫所有密文全解不開、所有 API key 全失效**。刪掉 `system.db` 後它保護的東西一起消失，此時刪它零損失。

### 這台機器

- DSH 的 Harness 主程序 uid=996、在 `docker` 群組，`dsh-docker` 插件可用；`sudo` 不可用。舊裸機跑時的資料權限（991 擁有、660/770）已成歷史；現在資料在 `/vol2/1000/aicubes`，屬於 1000:1001（容器 `AICUBES_UID/GID=1000/1001`）。
- `HOME`（`/vol1/@appshare/Harness`）不可寫 → 所有 docker 指令前把 `DOCKER_CONFIG` 指到可寫目錄（本專案用 `.run/docker-config`；`/tmp/dc` 也可以）；要改 Docker 掛載資料的擁有者可 `docker run --rm -v ...:/data alpine chown ...`（本機平台目前用 `1000:1001`）。
- 平台現在由 Docker 的 `restart: unless-stopped` 管理，不再用裸機 `setsid`。

### 版本與發佈節奏（2026-12-16 使用者約定，規則本體在 AGENTS.md）

- 平常的小改**不 commit、不動版號**：本機 `docker compose build && docker compose up -d` 部署就好，改動留在工作目錄累積。
- 本機 `.env` 的 `AICUBES_VERSION` 用 `0.1.0-dev`（發版後改成下一個 `-dev`）：映像 `ai-cubes:0.1.0-dev`、首頁顯示 `v0.1.0-dev`，**不覆蓋正式版的 `ai-cubes:0.1.0`**（可回滾）。`.env` 不進 git、也不進 image（`.dockerignore`），改它只影響 build tag 與傳進容器的環境變數。
- `.env.example`／`docker-compose.yml` 的預設值必須留正式版號 —— `version.test.ts` 拿它們跟根 `package.json` 對，改成 `-dev` 會紅。
- 一個階段（一組功能完成＋`bun test`／`tsc --noEmit` 綠）才 commit＋升版號＋tag＋GitHub Release；patch＝修 bug／小功能，minor＝新的對外能力或既有部署要動手改。
- 對外發佈 P0 已完成（README、AGPL-3.0、v0.1.0 tag 與 Release：https://github.com/HectorTsai/ai-cubes/releases/tag/v0.1.0）；P1 已發佈 **v0.1.1**（Release https://github.com/HectorTsai/ai-cubes/releases/tag/v0.1.1，映像 `ghcr.io/hectortsai/ai-cubes:0.1.1`，另有 `0.1`／`latest`，amd64＋arm64；**匿名 `docker manifest inspect` 即可讀 → package 是公開的**；個人 token 沒有 packages scope，查不到 package API）；GitHub 憑證在 `~/.dsh/.credentials.yaml` 的 `refs`（`GITHUB_TOKEN`／`GH_TOKEN`，**bash 子進程看不到，要用時同一條指令裡從檔案取**），用完可撤銷。
- 對外發佈 P1：`.github/workflows/ci.yml`（main／PR：`bun install --frozen-lockfile`、`bunx tsc --noEmit`、`bun test`、不推送的 docker build）與 `image.yml`（推 `v*` tag 才跑：amd64 用 `ubuntu-latest`、arm64 用 `ubuntu-24.04-arm` 各自 push-by-digest，再由 merge job 用 `buildx imagetools create` 合成多平台 manifest，推 `ghcr.io/hectortsai/ai-cubes` 的 `X.Y.Z`／`X.Y`／`latest`；`GITHUB_TOKEN` 的 `packages: write`）。`docker-compose.ghcr.yml` 沒有 `build:`（pull 現成映像），`docker-compose.yml` 保留 build。
- **驗 CI 不要等 push**：把工作目錄 tar 到 `/tmp`（排除 `node_modules`、`data`、`.tools`、`.dsh`、`.run`、`.git`、`graphify-out`、`.env`）再 `bun install` ＋ `bun test --isolate` ＋ `bunx tsc --noEmit`，就等於 CI 的環境。
- **測試檔之間不隔離**：bun 預設把所有測試檔跑在同一個模組快取（用 `Bun.sleep` 就能證明兩檔交錯）。`downstream.ts`／`upline.ts` 的模組快取（選單「下線」、「`/api/upline/decision` 存不存在」）會跨檔污染，本機檔案順序不同所以沒踩到、GitHub runner 上連紅兩次。**對策：`bun test --isolate`**（每個檔案各自的模組狀態；`package.json` 的 `test` 已改、CI 同步）。動到這種「模組快取 ＋ 同步讀」的狀態時，記得測試要能忍受別檔共用。
- `upload-artifact` 的 artifact 名稱**不能含 `/`**：`digest-linux/amd64` 會直接被拒（第一次跑 image.yml 就紅）。矩陣加 `arch:` 欄位，用 `digest-${{ matrix.arch }}`。
- GitHub Actions 的 arm64 標準 runner 標籤 `ubuntu-24.04-arm` 只在**公開** repo 免費可用（本 repo 是 public，可用）；私有 repo 要付費方案才有。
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

- 平台契約 `docs/規劃書.md`；應用層實作 `apps/ai-cubes/docs/規劃書.md`；部署 `docs/部署.md`；逐版變更 `CHANGELOG.md`。**沒有第三份規格文件了**（草案檔已於 2026-12-04 刪除，見〈目前狀態〉）。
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
- 題庫頁 `/question-banks`（v2.02）：三本內建題庫（`chat`／`agent`／`translation`）在程式、**唯讀**；自訂題庫與題目在 `question_banks`／`questions`。這一頁**只管理資料**，`/model-tests` 的固定題組不讀它 —— 抽題與逐題評分屬於深度測試，接上之前「加了題目還不會影響分數」。
- 三欄 shell：≥80rem 右側對話固定張開佔 20rem（`.shell-main{padding-right:20rem}`），更窄才是浮動抽屜＋遮罩。
- 頁面對應單一階層：`ROOT_PAGE_KEY = "/"`，`pageKeyCandidates()` 逐層退（`/admin/settings` → `/admin` → `/`）；解析不到回 409 `assistant.unresolved` 並記 `run.assistant_rejected`。

### 插槽與綁定

- 插槽＝路由：`packages/shared/src/slot-api.ts` 的 `AI_SLOT_API` 只有 `POST /api/ai-slot/chat` 與 `/api/ai-slot/stream`；**Cube 的方法名＝路徑最後一段**；`create(ctx)` 只給 `ctx.config`／`secrets`／`fetch`／`log`。
- 插槽的 API 要求住在 DB 的插槽定義（`slots.capabilities`／`optionalCapabilities`）。綁定時 `verifySlotCapability()` 先擋：型別對、API 不對也**綁不上**，失敗保留原綁定；沒宣告能力的自訂插槽只驗型別。
- `requires` ＝能力；`requiresSlots` ＝插槽依賴（`official.audit.db` 宣告 `["db"]`）。缺插槽在建立 installation **之前**由 `missingRequiredSlots()` 擋，訊息用插槽標籤。
- 就緒只看核心插槽：`isPlatformReady()` 要求每個 `core:true` 都 `resolveSlotDetail().resolved`，否則 `/v1/runs` 回 503 `platform.not_ready`。
- 插槽定義改版**不自動生效**：升 `version`（同版 `installSlot()` no-op）→ 進貨架 → `/skeleton` 按「更新定義」，或停服務跑 `bun scripts/apply-slot-definitions.ts`。開機 `ensureOfficialSlots({ missingOnly: true })` 只補缺的。
- 強制更新必須**先裝新定義、再解綁**：反過來 `ensureAuditBinding()` 會拿舊定義把 audit 補回去，看起來像解綁沒生效。
- 保護：核心插槽不可刪；`ai`／`auth` 不給解綁（空了就沒有入口可以修），`db` **可以**解綁（App 的庫，平台不靠它活）；`official.` 來源不可降級、不可改 key／cubeType、一 resource 一插槽。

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
- 工具名只能是底線：`^[a-z][a-z0-9_]{1,63}$`。`workspace_status` 已正名 `platform_status`（`tools/platform-status.ts`、`platformStatusTool`），**舊名不再相認**（`LEGACY_TOOL_NAMES` 已刪，2026-12-04），`assistantUsesTool()` 與 `selectTools()` 共用同一判斷。
- `pageModel` ＝ `{ path, title, summary, facts[] }`（facts ≤24 條 × 300 字）；`layout({ pageModel })` 內嵌 `<script type="application/json" id="page-model">`。刻意不送 email／帳號 id／`actor_id`。
- 插槽頁的 facts 也要餵清單（v2.11.6）：設定分頁餵 `modelChoices`（模型｜分數｜速度｜端點｜量測時間＋冠軍／不同題組／沒量到推理能力）、綁定分頁餵 `candidates`（名稱 · 版本＋停用原因），並寫出「分數只在同一端點＋同一種測試＋同一套題組內可比」「頁面沒有價格資料」。只寫「分頁怎麼用」時，問「該選哪一顆」助手只能回「頁面沒有模型或效能資料」。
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
- **UI 一致性靠三層分工，不是靠元件庫**（應用層規劃書 §4.6.1／§4.6.2）：L0 `--c-*`（頁面 HTML 不准寫色階／十六進位）→ L1 `shortcuts`（控制項在兩頁以上共用、會一起改才上搬）→ L2 頁面版型（被第二頁重用才搬進 `views/`）。**L2 的起點是 HyperUI（MIT，非 npm 套件、不裝）**：抄結構與間距，**不抄色階與 `dark:`**（深色靠 `.dark` ＋變數），只看 Application UI，出處寫在該段 CSS 註解（不是 CHANGELOG）。偏離原版可以，理由留原地（Setup 5 步、一欄 120px 是實例）。技術棧定案：`unocss` 66 ＋ `presetWind4()` ＋ Alpine，**不要再引入** Tailwind 本體／daisyUI／Bootstrap／MUI／shadcn。
- **L2 樣板在 `views/ui.ts`**（`panel`／`formPanel`／`field`／`emptyState`／`toolbar`），目錄在規劃書 §4.6.3。動手前先翻那張表：手寫 `label-text` 曾有 60 處、`card` 44 處，就是沒有目錄才一頁一頁重寫。文字參數（`title`／`label`／`hint`／`error`）走 `esc()`，`body`／`actions`／`control` 不轉義。
- **cube 設定表單的外觀是資料，不是程式碼**（應用層 §4.6.4）：`renderField()` 的分支產出 parts，交給 `renderUiNode(template.field, parts)` 組裝；模板**目前只有** `BUILTIN_UI_TEMPLATE`（外觀插槽延後，見待辦；`configFormFields()` 的 `template` 參數只有測試在傳）。**六個 part 是契約面**（`label`／`control`／`hint`／`storedNote`／`legend`／`fields`），每加一個都是平台發版。模板**只管怎麼畫、不管送什麼值**：`writeOnly` 不回填、`locked` 用 `readonly`、單選 `select` 畫成文字＋hidden、勾選框沒勾＝false 全在分支裡，`views/ui-template-render.test.ts` 逐條釘住。校驗器 `packages/cube-loader/src/ui-template.ts` 的 class 紀律（禁色階／`dark:`／任何 `#`／引號／`url(`）跟 `views/ui.test.ts` 共用同一份正則。
- **`file-input-bordered`／`file-input-sm` 展開不出任何 CSS**（`file-` 開頭被 presetWind4 的 `file:` 變體接走，實測 matched=0），所以它們在 `uno.ts` 是空別名。空別名名單**由 `config.shortcuts` 自動算**（`EMPTY_SHORTCUT_ALIASES`），不要手抄 —— 手抄版曾把 `input-sm`／`select-sm`／`checkbox-sm` 這些有規則的也列進去。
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
- **判斷「這顆跑不跑得動」看暖機後的首字，不是測試頁的 28 秒**：Qwen3.5-122B-A10B-MTP（UD-Q4_K_XL，74.1GB，10B active，Vulkan＋`--spec-type draft-mtp`）在 395 上暖機後實測 `chat_template_kwargs.enable_thinking=false` 首字 **0.2 秒**、答案立刻出來；`medium` 要先想 406–1024 個 token（13–28 秒才給答案）。測試頁的「首字 28 秒」＝思考把 `FIRST_TOKEN_REQUEST` 自己給的 1024 token 額度吃光，不是端點慢。速度帳：32–37 tok/s × 約 6.1GB/token ≈ 195–223 GB/s，已接近 395 的 256 GB/s 上限，換參數救不了多少（35B 22GB 與它可同時常駐，記憶體不是問題）。
- **關思考的代價是算術**：122B 關思考對 `17×23+29×7` 穩定答 **492**（連 3 次，非隨機），開思考才答 594（13.4 秒／406 token）。35B 關思考也是錯（570）。「又快又會算」這兩顆都給不了；GLM-4.7-Flash 開思考 4.8 秒且答對，才是適合當主力的那顆。
- **畫圖題的錯法固定是「y 照抄資料值」**（`points="0,10 66.67,90 133.33,30 200,70"` → 圖上下顛倒），與判分無關。同一支探針（`.run/probe-svg-nomtp.ts`，`enable_thinking` 開／關各 3 輪）實測：MTP 版開思考 **1/3** 對、非 MTP 版 **2/3** 對；關思考兩版都 3/3 對（y 只粗略反轉，例如 190/110/170/130，仍過門檻）。走正式服務（不帶 `_capabilities` ⇒ 不送推理參數 ⇒ 模板預設在思考）非 MTP 版 3/3 對，MTP 版先前 3/3 錯 —— **要這題穩過就換非 MTP 版**；開思考時它仍會偶發照抄。
- 測試頁「品質 5/6」扣的那題常是**逾時不是答錯**：`ai-quality` 一般題每題上限 `QUALITY_QUESTION_MS`＝25 秒（`services/ai-test.ts:492`），而思考型模型的首字可能要 28 秒。看到 `error` 欄位就要先分辨。
- **`error` 的題目不進分母**：`runQuality()` 現在把「端點拒收圖片」（`imageUnsupported()`）的看圖題排除在 `score`／`total` 之外，`items` 仍保留給畫面判讀；`renderQuality()` 也不再重複畫看圖（以前 `gpt-oss-120b` 會出現兩條，一條還帶原始 500）。純文字模型的分數是 10/10，不是 10/11。
- **能力是「現在能不能用」，不是「理論上支不支援」**：`model_tests.vision` 只有 `ok`／`wrong`（空＝沒量到），端點不收圖（`image input is not supported`、Ollama 沒開多模態）**照實記成 `wrong`（0）** —— 記成第三態會讓程式以為它看得懂。原始原因留在 `details_json.vision.state` 與 AI 插槽對話框（診斷），不進 DB 的能力欄。
- **模型紀錄＝一列一輪 ＋ 一張畫像**：`model_tests` 一次測試一列（歷史），「這顆模型會什麼」由 `modelProfiles()` 合併——每項能力取最新量到的那一次、速度／思考取最近一次量到的那一輪（翻譯／嵌入沒有速度，不會變成 0）。能力目錄固定 id 在 `services/model-capabilities.ts`（語言 8 項＋模態 10 項，其中安全檢查／生成圖片／聽聲音／合成聲音／看動畫／合成動畫目前沒有 Cube，永遠「未測」）。前端送的 `capabilities`／`vision` 都不算數，`summarizeRun()` 換算、`saveModelTest()` 再收斂。
- **模型測試頁的表單記在 cookie**（`mt_form`，httpOnly＋`encryptSecret()` 加密）：端點、金鑰、模型名；重新整理不用重打。金鑰來源順序 DB → cookie（端點要相同）；**換端點又沒填金鑰時要清掉舊金鑰**，不然會拿 A 的金鑰打 B。金鑰不回顯，只給後四碼提示。
- **模型測試頁是一排測試鈕＋進度視窗**（v2.01.5）：按「基本測試」開 `<dialog>`，10 項逐一送（暖機／推理能力／首字延遲／生成速度／算數／邏輯／指令／JSON／常識／工具呼叫），進度條每跑完一步 +1，關視窗＝`abort` 且**不寫紀錄**。單題步驟是 `quality:<題目 id>`（`AI_QUALITY_TEST_STEPS`）；`chat` 的 `total < 6` 判定一律 `unknown` —— 一題只寫能力（`capabilities_json`），不翻掉整顆模型上次的判定；`details_json.suite` 記哪一顆鈕跑的（算數／邏輯／推理／看圖都存成 `chat`）。上下文測試按鈕只有設計說明：要分「硬上限」（端點拒收）與「有效上限」（塞得進去但撈不到），做法是長度階梯＋大海撈針，深度待定案。
- **模型身分是「端點＋模型」**：同名模型在兩個端點上是兩顆不同的東西（速度、能力、金鑰都不同）；畫像、歷史、金鑰沿用、`fit_*` 查詢一律用 `base_url` ＋ `model` 當 key。UI 與助手事實都要帶端點，不能只寫模型名。
- **目前最好的一顆是 `gpt-oss-120b-GGUF`**（`dui-ai:13305`，58.5GB）：首字 1.7 秒、51.1 token/秒、文字題 10/10（含寫程式與 SVG），思考關不掉但只花 88 個 token 就想完，所以不必關。它的端點**沒掛 mmproj**（`image input is not supported`）—— 要測「看不看得懂圖」得換有 `--mmproj` 的模型（122B 那顆有）。
- Bun 的 mariadb 驅動把 `BIGINT` 與 `SUM()`／`AVG()`（DECIMAL，型別 246）回傳成**字串**，`new Date("…")` 會變 `Invalid Date`；`db-mariadb` 的 `normalizeRows()` 依欄位型別轉回 number，但只轉數字型別（`TEXT` 的 `"1"`、JSON、超過 `Number.MAX_SAFE_INTEGER` 都保持字串）。
- 匯入腳本會被 `.DS_Store` 之類的點檔弄成 `ENOTDIR`；版本目錄大小寫也要一致。
- **畫面元素存在 ≠ 行為存在**：v1.97 的「繼續深入測試／夠了，看結果」兩顆按鈕都畫對了、測試也綠，但**沒人綁 click**，按下去 promise 永遠 pending（畫面卡在「基礎 6 題測完了」）。瀏覽器端的測試要斷言「處理函式被誰呼叫」，不是只斷言「按鈕字串存在」；真的執行不了 DOM，就退而釘住呼叫點數量（`answerDeep(` ≥3）＋`closest('[data-deep]')`。改了 `views/` 一律要重啟進程並重新整理頁面（舊 HTML 沒有新 script）。
- **不要寫 `class="…${x ? \` ${x}\` : ""}…"`（嵌套 template literal）**：`styling.test.ts` 用 `\$\{[^}]*\}` 拔插值，內層 `}` 讓它提早收尾，殘留的 `:` 被當成 class token 而讓測試紅。先把 class 組成變數（`const bodyCls = …`）再塞進 `class`。

- **`db` 插槽＝App 的資料庫，不是平台的**：平台 27 張表固定在 `data/system.db`（不可改綁），`db` 是 `core: false` 的選配插槽，給擁有者 App（例如資料庫版稽核）用。單節點化把「平台庫放插槽、換庫搬資料」整套刪掉了：文案（`dbSlotNote()`／`UPDATE_BLOCKED`／市集 facts）、解綁行為（空 `versionId` 走一般 `deleteBinding()`）、`DEFINITION_UNBIND_FORBIDDEN` 都已對齊，`packages/kernel/src/cube-store.ts`（`CubePlatformStore`／`platformDatabaseProblem()`）與 `platform-tables.ts` 已刪。**總覽上緣不再有「App 資料庫」卡片**：`db` 的綁定入口只有機器人擴充排與插槽列表那兩個 `/bindings/db`，留一行「系統庫 `<路徑>`（固定路徑）」就夠（v1.81）。**判斷對錯一律看插槽定義的 `hint`（`cubes/resources/official/slot.db.json`）與平台 §3。**
- **資料命名空間是機器人，不是金鑰**：`db` 插槽的文件表主鍵是 `(collection, doc_id)`，一台機器人一個檔案／一個 MariaDB `tablePrefix`；同一把金鑰換新（`/admin/keys` 重新產生）不該讓資料變成另一份。`ctx.apiKey` 已從 `CubeContext` 移除 —— Cube 不該看到使用者的票，要隔離請在資料庫那一層。舊表（`db.sqlite` 1.6／`db.mariadb` 2.3 以前）在第一次用到時遷移：`api_key` 欄位去掉，多把 key 的同一個 id 取 `updated_at` 最新。
- **`ctx.slots.db` 目前注入的是平台 store**（`services/audit-sink.ts:slotHandles()`），不是綁定的那顆 db-cube —— 也就是說「綁了 db 插槽」對資料庫版稽核**沒有實際作用**，它寫進 `data/system.db` 的 `sys_audit_db`。要接對得把 `slotHandles()` 換成 `loadSlotCube(deps, "db").instance`（現成的 loader，3 行 + async），但那會讓稽核紀錄換庫（舊紀錄留在原本的庫），**這種換庫要管理員同意再做**。

## 這份檔案自己的規矩

- 想查「這個決策當初怎麼吵出來的」→ `grep -n '<關鍵字>' .dsh/memory-archive.md`（2,619 行原文，含已被推翻的版本）。
- 要砍東西之前先 commit：`.dsh/memory.md` 已納入版控（`.gitignore` 是 `.dsh/*` ＋`!.dsh/memory.md`），`git show <commit>:.dsh/memory.md` 取得任何舊版。
- `memory.md` 不寫過程與逐版流水帳（那些屬於 `CHANGELOG.md`），也不寫「以後可能」的猜測。
