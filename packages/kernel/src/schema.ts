/**
 * **唯一一個**資料庫的 schema。
 *
 * 單節點之後沒有「系統庫／工作區庫」兩個角色：一台端點＝一台機器人＝一個擁有者，
 * 所有表都在同一個 SQLite 檔（`data/system.db`，`openSystemStore()` 直開）。
 *
 * - 沒有 `workspaces`：工作區維度消失，`workspace_id` 這種欄位也一起消失。
 * - 沒有跨庫 JOIN 的問題，所以 `sessions` 可以直接指向 `users`。
 * - 只有一個 `SYSTEM_SCHEMA_VERSION`，**沒有 migration 鏈**（專案未發布：
 *   改 schema ＝ 刪 `data/system.db` 重跑 setup）。版本落後時只補表並示警。
 */

/** 資料庫目前的 schema 版本。`meta.schema_version` 記的就是這個數字。 */
export const SYSTEM_SCHEMA_VERSION = 14;

const KEY_COLUMN = "`key`";

/**
 * 27 張表的 DDL。順序＝建立順序：被參照的父表排前面，`foreign_keys = ON` 才不會擋。
 *
 * 分組：
 * - 平台自身：`meta`、`settings`、`jwt_keys`、`sessions`
 * - 擁有者：`users`（只有一列）
 * - 機器人資源：`bindings`、`slots`、`cube_versions`、`cube_installations`、
 *   `skills`、`assistants`、`page_assistants`、`secrets`
 * - 執行與計量：`runs`、`usage_records`、`api_keys`、`model_tests`、`schedule_queue`
 * - 對外身分：`devices`（v8.62 裝置配對）
 * - 題庫：`question_banks`、`questions`
 * - 上下線：`downlines`、`downline_applications`、`upline_applications`
 * - 鎖與索引：`immutable_settings`、`vectors`
 * - 翻譯快取：`translations`
 */
export const SYSTEM_SCHEMA_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS meta (
     ${KEY_COLUMN} VARCHAR(128) PRIMARY KEY,
     \`value\` TEXT NOT NULL
   )`,

  `CREATE TABLE IF NOT EXISTS settings (
     ${KEY_COLUMN} VARCHAR(128) PRIMARY KEY,
     \`value\` TEXT NOT NULL,
     updated_at BIGINT NOT NULL
   )`,

  `CREATE TABLE IF NOT EXISTS jwt_keys (
     id VARCHAR(64) PRIMARY KEY,
     kid VARCHAR(64) NOT NULL UNIQUE,
     alg VARCHAR(32) NOT NULL,
     public_pem TEXT NOT NULL,
     private_pem_enc TEXT NOT NULL,
     active INTEGER NOT NULL DEFAULT 1,
     created_at BIGINT NOT NULL
   )`,

  /**
   * 登入狀態（只有擁有者）。`token_hash` 是 cookie 裡那張票的雜湊，不是票本身。
   *
   * `workspace_id` 拿掉了：一個端點只有一個庫，「這個 session 看哪個工作區」
   * 這個問題不存在。
   */
  `CREATE TABLE IF NOT EXISTS sessions (
     id VARCHAR(64) PRIMARY KEY,
     user_id VARCHAR(64) NOT NULL,
     token_hash VARCHAR(64) NOT NULL UNIQUE,
     expires_at BIGINT NOT NULL,
     created_at BIGINT NOT NULL,
     ip VARCHAR(64),
     user_agent TEXT
   )`,
  `CREATE INDEX IF NOT EXISTS idx_sessions_token ON sessions(token_hash)`,

  /**
   * 擁有者（**只有一列**）。`role` 欄位留著、只有一個值：未來加角色是擴充，
   * 不是重寫。
   */
  `CREATE TABLE IF NOT EXISTS users (
     id VARCHAR(64) PRIMARY KEY,
     email VARCHAR(320) NOT NULL UNIQUE,
     display_name VARCHAR(255) NOT NULL,
     password_hash VARCHAR(255) NOT NULL,
     role VARCHAR(32) NOT NULL CHECK (role IN ('owner')),
     status VARCHAR(32) NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended')),
     created_at BIGINT NOT NULL,
     last_login_at BIGINT
   )`,

  /** 資源庫：上傳／發佈／刪除都在這個端點內。 */
  `CREATE TABLE IF NOT EXISTS cube_versions (
     id VARCHAR(64) PRIMARY KEY,
     cube_id VARCHAR(128) NOT NULL,
     version VARCHAR(64) NOT NULL,
     type VARCHAR(32) NOT NULL,
     name VARCHAR(255) NOT NULL,
     manifest_json TEXT NOT NULL,
     zip_path TEXT NOT NULL,
     checksum VARCHAR(128) NOT NULL,
     size_bytes BIGINT NOT NULL,
     status VARCHAR(32) NOT NULL DEFAULT 'published',
     published_at BIGINT,
     created_at BIGINT NOT NULL,
     UNIQUE (cube_id, version)
   )`,
  `CREATE INDEX IF NOT EXISTS idx_cube_versions_type ON cube_versions(type, status)`,

  `CREATE TABLE IF NOT EXISTS cube_installations (
     id VARCHAR(64) PRIMARY KEY,
     cube_version_id VARCHAR(64) NOT NULL REFERENCES cube_versions(id),
     config_json TEXT NOT NULL DEFAULT '{}',
     status VARCHAR(32) NOT NULL DEFAULT 'active',
     isolation_level VARCHAR(32) NOT NULL DEFAULT 'worker',
     verified_at BIGINT,
     created_at BIGINT NOT NULL
   )`,

  /**
   * 插槽綁定：**一個插槽最多一列**，只有本機綁定，沒有繼承。
   *
   * - `binding_mode`：`bound`＝綁了這顆；`none`＝明確不要（畫面上是「留白」）。
   *   `developer_access` 三態已隨多租戶一起拿掉。
   * - 改綁前要過「有資料就凍結」那道鎖（`setBinding()`）。
   */
  `CREATE TABLE IF NOT EXISTS bindings (
     slot VARCHAR(32) PRIMARY KEY,
     installation_id VARCHAR(64) REFERENCES cube_installations(id),
     binding_mode VARCHAR(32) NOT NULL DEFAULT 'bound'
       CHECK (binding_mode IN ('bound','none')),
     priority INTEGER NOT NULL DEFAULT 0,
     created_at BIGINT NOT NULL,
     CHECK (binding_mode <> 'bound' OR installation_id IS NOT NULL)
   )`,

  /**
   * 插槽定義（從貨架安裝，`official.slot.*`）。
   *
   * `inheritable` 拿掉了：沒有繼承。
   */
  `CREATE TABLE IF NOT EXISTS slots (
     ${KEY_COLUMN} VARCHAR(64) PRIMARY KEY,
     resource_id VARCHAR(128) NOT NULL,
     name VARCHAR(120) NOT NULL,
     hint TEXT NOT NULL DEFAULT '',
     cube_type VARCHAR(64) NOT NULL,
     is_core INTEGER NOT NULL DEFAULT 0,
     place VARCHAR(32),
     capabilities_json TEXT NOT NULL DEFAULT '[]',
     optional_capabilities_json TEXT NOT NULL DEFAULT '[]',
     extra_href VARCHAR(255),
     extra_label VARCHAR(64),
     extra_links_json TEXT,
     sort_order INTEGER NOT NULL DEFAULT 100,
     version VARCHAR(64) NOT NULL,
     definition_json TEXT NOT NULL,
     installed_at BIGINT NOT NULL,
     updated_at BIGINT NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS idx_slots_core ON slots(is_core, sort_order)`,

  `CREATE TABLE IF NOT EXISTS skills (
     id VARCHAR(64) PRIMARY KEY,
     slug VARCHAR(128) NOT NULL UNIQUE,
     name VARCHAR(255) NOT NULL,
     description TEXT NOT NULL DEFAULT '',
     place VARCHAR(16) NOT NULL DEFAULT 'platform',
     content TEXT NOT NULL,
     enabled INTEGER NOT NULL DEFAULT 1,
     created_by VARCHAR(64),
     created_at BIGINT NOT NULL,
     updated_at BIGINT NOT NULL,
     source VARCHAR(128),
     source_version VARCHAR(64),
     source_hash VARCHAR(64)
   )`,
  `CREATE INDEX IF NOT EXISTS idx_skills_enabled ON skills(enabled, updated_at)`,

  `CREATE TABLE IF NOT EXISTS assistants (
     id VARCHAR(64) PRIMARY KEY,
     slug VARCHAR(128) NOT NULL UNIQUE,
     name VARCHAR(255) NOT NULL,
     description TEXT NOT NULL DEFAULT '',
     place VARCHAR(16) NOT NULL DEFAULT 'platform',
     system_prompt TEXT NOT NULL,
     scope_description TEXT NOT NULL DEFAULT '',
     out_of_scope_reply TEXT NOT NULL DEFAULT '',
     skill_slugs TEXT NOT NULL DEFAULT '[]',
     use_tools INTEGER NOT NULL DEFAULT 1,
     allowed_modalities TEXT NOT NULL DEFAULT 'text',
     max_input_bytes BIGINT NOT NULL DEFAULT 32768,
     max_messages INTEGER NOT NULL DEFAULT 32,
     enabled INTEGER NOT NULL DEFAULT 1,
     created_by VARCHAR(64),
     created_at BIGINT NOT NULL,
     updated_at BIGINT NOT NULL,
     history_json TEXT,
     reasoning VARCHAR(16) NOT NULL DEFAULT 'medium',
     source VARCHAR(128),
     source_version VARCHAR(64),
     source_hash VARCHAR(64),
     tool_names TEXT
   )`,
  `CREATE INDEX IF NOT EXISTS idx_assistants_enabled ON assistants(enabled, updated_at)`,

  `CREATE TABLE IF NOT EXISTS page_assistants (
     page_key VARCHAR(128) PRIMARY KEY,
     assistant_id VARCHAR(64) NOT NULL REFERENCES assistants(id) ON DELETE CASCADE,
     updated_at BIGINT NOT NULL
   )`,

  `CREATE TABLE IF NOT EXISTS secrets (
     id VARCHAR(64) PRIMARY KEY,
     owner_type VARCHAR(32) NOT NULL,
     owner_id VARCHAR(64) NOT NULL,
     ${KEY_COLUMN} VARCHAR(128) NOT NULL,
     value_enc TEXT NOT NULL,
     created_at BIGINT NOT NULL,
     updated_at BIGINT NOT NULL,
     UNIQUE (owner_type, owner_id, ${KEY_COLUMN})
   )`,

  `CREATE TABLE IF NOT EXISTS runs (
     id VARCHAR(64) PRIMARY KEY,
     api_key_id VARCHAR(64),
     agent_cube VARCHAR(128),
     ai_cube VARCHAR(128),
     model VARCHAR(128),
     status VARCHAR(32) NOT NULL,
     error_code VARCHAR(64),
     prompt_tokens BIGINT NOT NULL DEFAULT 0,
     completion_tokens BIGINT NOT NULL DEFAULT 0,
     latency_ms BIGINT,
     started_at BIGINT NOT NULL,
     finished_at BIGINT
   )`,
  `CREATE INDEX IF NOT EXISTS idx_runs_started ON runs(started_at)`,

  `CREATE TABLE IF NOT EXISTS usage_records (
     id VARCHAR(64) PRIMARY KEY,
     ts BIGINT NOT NULL,
     run_id VARCHAR(64),
     model VARCHAR(128),
     prompt_tokens BIGINT NOT NULL DEFAULT 0,
     completion_tokens BIGINT NOT NULL DEFAULT 0,
     latency_ms BIGINT NOT NULL DEFAULT 0,
     status VARCHAR(32) NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS idx_usage_ts ON usage_records(ts)`,

  `CREATE TABLE IF NOT EXISTS api_keys (
     id VARCHAR(64) PRIMARY KEY,
     created_by_email VARCHAR(320) NOT NULL,
     name VARCHAR(255) NOT NULL,
     prefix VARCHAR(32) NOT NULL,
     key_hash VARCHAR(64) NOT NULL UNIQUE,
     scopes VARCHAR(255) NOT NULL DEFAULT 'runs:create,runs:read',
     created_at BIGINT NOT NULL,
     last_used_at BIGINT,
     expires_at BIGINT,
     revoked_at BIGINT
   )`,
  `CREATE INDEX IF NOT EXISTS idx_api_keys_prefix ON api_keys(prefix)`,

  /**
   * 裝置配對（v8.63）：一台機器人最多一個 `approved` 的裝置。
   *
   * 這張表**不存任何金鑰**。App 交出的是「哪一把 api key 在申請」＋「一組
   * 配對碼」（`code_hash`，App 啟動時產生、擁有者從它的 log 上抄下來輸入）。
   * 核准之後平台簽一張裝置憑證給它（`token_issued_at` 記著發過了），那張票
   * 就是之後唯一的憑證 —— 沒有公鑰、沒有私鑰、沒有每請求簽章。
   *
   * `api_key_id` 是「這台裝置代表哪一把金鑰」。一台機器人一把金鑰、一個裝置，
   * 所以兩張表在實務上一對一；留著它是為了撤銷時追得回是哪把金鑰簽的票。
   */
  `CREATE TABLE IF NOT EXISTS devices (
     id VARCHAR(64) PRIMARY KEY,
     name VARCHAR(120) NOT NULL,
     api_key_id VARCHAR(64) NOT NULL,
     code_hash VARCHAR(64) NOT NULL,
     status VARCHAR(16) NOT NULL DEFAULT 'pending',
     created_at BIGINT NOT NULL,
     approved_at BIGINT,
     revoked_at BIGINT,
     token_issued_at BIGINT,
     last_seen_at BIGINT,
     last_seen_ip VARCHAR(64)
   )`,
  `CREATE INDEX IF NOT EXISTS idx_devices_status ON devices(status)`,
  `CREATE INDEX IF NOT EXISTS idx_devices_api_key ON devices(api_key_id)`,

  /**
   * 下線名冊：**誰可以來我這裡拿貨**。
   *
   * 跟 `api_keys` 分開：`api_keys` 是「人 → 我的 App」（`/v1/runs`）；
   * 下線是「部署 → 部署」，能拿貨不代表能跑我的 agent。混用一張表會讓一支
   * 下線憑據意外能用來跑 agent —— 權限是「剛好可以」比「本來就不行」難救。
   */
  `CREATE TABLE IF NOT EXISTS downlines (
     id VARCHAR(64) PRIMARY KEY,
     label VARCHAR(120) NOT NULL,
     note TEXT NOT NULL DEFAULT '',
     prefix VARCHAR(40) NOT NULL,
     token_hash VARCHAR(64) NOT NULL UNIQUE,
     scopes VARCHAR(255) NOT NULL DEFAULT 'marketplace:read',
     created_at BIGINT NOT NULL,
     last_used_at BIGINT,
     revoked_at BIGINT
   )`,
  `CREATE INDEX IF NOT EXISTS idx_downlines_prefix ON downlines(prefix)`,

  /**
   * 下線**申請**（對方按申請、我這邊同意）。`downlines` 是名冊（已同意、可拿貨），
   * 這張表是准考證：憑據在同意的那一刻才產生，而且只用對方的公鑰加密後存在
   * `sealed_secret` —— 明文不落地。
   */
  `CREATE TABLE IF NOT EXISTS downline_applications (
     id VARCHAR(64) PRIMARY KEY,
     label VARCHAR(120) NOT NULL,
     note TEXT NOT NULL DEFAULT '',
     source VARCHAR(500) NOT NULL DEFAULT '',
     public_key TEXT NOT NULL,
     status VARCHAR(16) NOT NULL DEFAULT 'pending',
     prefix VARCHAR(40),
     sealed_secret TEXT,
     created_at BIGINT NOT NULL,
     decided_at BIGINT,
     decided_by VARCHAR(320),
     notified_at BIGINT
   )`,
  `CREATE INDEX IF NOT EXISTS idx_downline_applications_status ON downline_applications(status)`,

  /**
   * 我**送出去**的申請（下線那一端）。`private_key_enc` 是這台機器人自己的 RSA
   * 私鑰（masterKey 加密）；`upline_public_pem` 是**釘住**的上線簽章公鑰。
   */
  `CREATE TABLE IF NOT EXISTS upline_applications (
     id VARCHAR(64) PRIMARY KEY,
     slot VARCHAR(32) NOT NULL DEFAULT 'upline',
     base_url VARCHAR(500) NOT NULL DEFAULT '',
     label VARCHAR(120) NOT NULL DEFAULT '',
     status VARCHAR(16) NOT NULL DEFAULT 'pending',
     private_key_enc TEXT NOT NULL DEFAULT '',
     upline_public_pem TEXT NOT NULL DEFAULT '',
     created_at BIGINT NOT NULL,
     checked_at BIGINT,
     decided_at BIGINT
   )`,

  /**
   * 凍結鎖的第二道：installations 的**參數**只要標了
   * `x-immutable`，存檔值就寫在這裡；之後任何一次存檔都拿它比對，不同就拒絕。
   *
   * 為什麼不直接看 `cube_installations.config_json`：那正是會被改寫的地方，
   * 拿它自己當基準等於沒有鎖。系統管理員沒有例外路徑。
   */
  `CREATE TABLE IF NOT EXISTS immutable_settings (
     installation_id VARCHAR(64) NOT NULL,
     ${KEY_COLUMN} VARCHAR(128) NOT NULL,
     \`value\` TEXT NOT NULL,
     created_at BIGINT NOT NULL,
     PRIMARY KEY (installation_id, ${KEY_COLUMN})
   )`,

  /**
   * 平台自己的向量索引。
   *
   * 純 SQL ＋ JS 餘弦，沒有原生擴充：`skill`＋`assistant` 幾千筆就到頂了。
   * `model` 是向量空間的識別 —— 換模型之後舊列的 `model` 不符，查詢自然不採用。
   */
  `CREATE TABLE IF NOT EXISTS vectors (
     id VARCHAR(64) PRIMARY KEY,
     kind VARCHAR(32) NOT NULL,
     ref_id VARCHAR(64) NOT NULL,
     model VARCHAR(128) NOT NULL,
     dim INTEGER NOT NULL,
     vec BLOB NOT NULL,
     source_hash VARCHAR(64) NOT NULL,
     updated_at BIGINT NOT NULL,
     UNIQUE (kind, ref_id)
   )`,
  `CREATE INDEX IF NOT EXISTS idx_vectors_kind_model ON vectors(kind, model)`,
  /**
   * 模型測試的紀錄：**一列＝一次跑完的測試**，不是一種模型一張表。
   *
   * 為什麼不分表：使用者問的是同一個問題——「這顆模型好不好、適合做什麼」。
   * 對話、agent、嵌入、決策、翻譯的差別是**測什麼**（`kind`），不是資料形狀；
   * 分五張表之後「有哪些模型測過」「這顆模型的完整畫像」都要 JOIN 五次，而
   * 欄位一旦分家，跨類型比較（同樣 0–100 的通過率）就沒有共同語言。
   *
   * - `kind`：這次測的能力——`chat`（全面性）／`agent`／`embedding`／
   *   `decision`／`translation`／`code`（程式測試，v2.11.13）。**新增評測種類＝
   *   多一個 kind，不是多一張表**。
   * - `model_type`：這顆模型**本身**屬哪一類（`chat`／`embedding`／
   *   `decision`／`translation`）。它與 `kind` 分開：同一顆 chat 模型可以測
   *   chat、agent、translation 三種能力，但那顆模型仍然是 chat 模型。
   * - `slot`：測的時候是從哪個插槽的綁定拿出來的（`ai`／`embedding`／
   *   `systemone`；手動填端點時是空字串）。
   * - `base_url`／`api_key_enc`／`model`：**這顆模型是誰**。金鑰加密存放
   *   （`encryptSecret()` 產物）、永不回顯；留著是為了「同一顆模型再測一次」
   *   不必重打，不是拿來給畫面看的。
   * - `score`／`total`：可比較的通過率，畫面判「適合／普通／不適合」用它，
   *   不用去讀 JSON。
   * - `fit_*`：**測試結論**（`1`／`0`／NULL＝沒判）。是否適合當 agent、聊天、
   *   嵌入、翻譯、決策、寫程式各自一欄，其他頁面直接 `WHERE fit_agent = 1` 就找得到
   *   可用的模型，不必自己重算門檻。同一顆模型再測一次時，這一列代表新的結論。
   * - `metrics_json`：這一種測試量到的數字（首字延遲、token/秒、向量維度、
   *   決策中位數……）。刻意不為每一種測試加欄位：欄位一多，沒測到的類型就是
   *   一整排 NULL，而查詢的人還得先知道哪幾個欄位屬於哪一種 kind。
   * - `details_json`：逐步結果（題目、答案摘要、失敗原因），給「看細節」用。
   * - `verdict`：`good`／`fair`／`poor`／`unknown`，由伺服器依 kind 的門檻算好；
   *   畫面與其他頁直接讀這一欄，不必各自重算門檻（門檻只有一份定義）。
   * - `capabilities_json`：這一輪量到的**能力**（`{"math":"ok","tools":"partial"}`）。
   *   能力是固定的一組 id（`services/model-capabilities.ts`）：一次測試通常量得到
   *   幾項，沒量到的就不寫 —— 畫像把每顆模型「各能力最新的那一次」合起來，所以
   *   換一種測試不會把另一種能力的結論蓋掉。
   * - `vision`：**這顆模型看不看得懂圖片**（`ok`／`wrong`／`unsupported`／空＝沒測）。
   *   看圖是對話品質的其中一題，但不是分數的一部分：端點不收圖（純文字模型沒掛
   *   mmproj）與「看得到但答錯」對使用者是兩件事，算進分數會讓前者看起來少對
   *   一題。其他頁要挑「能讀圖的模型」就 `WHERE vision = 'ok'`，不必翻 JSON。
   * - `source`：`manual`（模型測試頁手動填端點）／`binding`（綁定頁的對話框）。
   *   同一顆模型兩邊都測過時，看得出「那次是在哪裡測的」。
   */
  `CREATE TABLE IF NOT EXISTS model_tests (
     id VARCHAR(64) PRIMARY KEY,
     kind VARCHAR(24) NOT NULL,
     model_type VARCHAR(24) NOT NULL DEFAULT 'chat',
     slot VARCHAR(32) NOT NULL DEFAULT '',
     cube_id VARCHAR(128) NOT NULL DEFAULT '',
     cube_version VARCHAR(64) NOT NULL DEFAULT '',
     base_url VARCHAR(500) NOT NULL DEFAULT '',
     api_key_enc TEXT NOT NULL DEFAULT '',
     model VARCHAR(200) NOT NULL DEFAULT '',
     source VARCHAR(16) NOT NULL DEFAULT 'manual',
     reasoning VARCHAR(16) NOT NULL DEFAULT 'medium',
     score INTEGER,
     total INTEGER,
     verdict VARCHAR(16) NOT NULL DEFAULT 'unknown',
     vision VARCHAR(16) NOT NULL DEFAULT '',
     capabilities_json TEXT NOT NULL DEFAULT '{}',
     fit_agent INTEGER,
     fit_chat INTEGER,
     fit_embedding INTEGER,
     fit_translation INTEGER,
     fit_decision INTEGER,
     fit_code INTEGER,
     started_at BIGINT NOT NULL,
     finished_at BIGINT,
     duration_ms INTEGER,
     metrics_json TEXT NOT NULL DEFAULT '{}',
     details_json TEXT NOT NULL DEFAULT '{}',
     actor_id VARCHAR(64) NOT NULL DEFAULT '',
     note VARCHAR(500) NOT NULL DEFAULT ''
   )`,
  `CREATE INDEX IF NOT EXISTS idx_model_tests_kind_model ON model_tests(kind, model, started_at)`,
  `CREATE INDEX IF NOT EXISTS idx_model_tests_model ON model_tests(base_url, model, started_at)`,
  `CREATE INDEX IF NOT EXISTS idx_model_tests_time ON model_tests(started_at)`,
  `CREATE INDEX IF NOT EXISTS idx_model_tests_fit_agent ON model_tests(fit_agent)`,

  /**
   * 排程佇列（v8.70）：schedule 插槽到期的工作先排隊，平台 worker 再執行。
   *
   * 一列＝某個 `schedule_id` 的某一次到期；主鍵 `(schedule_id, scheduled_for)`
   * **同時是去重鍵**。重開機時 schedule-cube 的 `runOnStart` 會再看到同一天那次，
   * `INSERT OR IGNORE` 擋掉重複入隊，工作不會跑兩次。
   *
   * `queue` 是四條之一：`system`（平台維護動作，獨立並發額度）／`high`／
   * `medium`／`low`（插槽動作，依重要度與 3:2:1 權重輪替）。`status` 是
   * `queued`／`running`／`succeeded`／`failed`／`interrupted`；`interrupted` 是
   * 開機時把上次跑一半的 `running` 蓋掉，**不自動重跑**（避免長工作重複執行）。
   */
  `CREATE TABLE IF NOT EXISTS schedule_queue (
     schedule_id VARCHAR(128) NOT NULL,
     scheduled_for BIGINT NOT NULL,
     queue VARCHAR(16) NOT NULL,
     target VARCHAR(256) NOT NULL,
     status VARCHAR(16) NOT NULL DEFAULT 'queued',
     enqueued_at BIGINT NOT NULL,
     started_at BIGINT,
     finished_at BIGINT,
     summary VARCHAR(500) NOT NULL DEFAULT '',
     PRIMARY KEY (schedule_id, scheduled_for)
   )`,
  `CREATE INDEX IF NOT EXISTS idx_schedule_queue_pick ON schedule_queue(status, queue, scheduled_for, enqueued_at)`,

  /**
   * 題庫（v2.02）：使用者自己出題的地方。
   *
   * ## 為什麼內建題庫不在這裡
   *
   * `chat`／`agent`／`translation` 三本內建題庫的題目與**評分方式**都在程式裡
   * （`ai-quality.ts`、`ai-agent-quality.ts`、`ai-translation-quality.ts`）：
   * 每一題的判定是一個函式（真的跑程式、比工具呼叫、解析 SVG），沒有辦法用
   * 一個欄位表達。所以這張表只存**使用者自己開的**題庫；內建題庫是常數，
   * 不是資料列。`questions.bank_id` 因此沒有外鍵：它可能指向內建題庫的 key
   * （`chat`…），也可能指向這張表的 `id`。
   *
   * ## 為什麼不現在就搬
   *
   * 搬進 DB 等於把 25 題的判定改寫成宣告式設定，同時要改跑測流程與門檻
   * （「11 題對幾題」是寫在服務裡的）。那是一次大改，先讓使用者能出題、
   * 看得到現有題庫，等深度測試真的要做時再一次遷移。
   */
  `CREATE TABLE IF NOT EXISTS question_banks (
     id VARCHAR(64) PRIMARY KEY,
     name VARCHAR(120) NOT NULL,
     description VARCHAR(500) NOT NULL DEFAULT '',
     kind VARCHAR(24) NOT NULL DEFAULT 'other',
     created_at BIGINT NOT NULL,
     updated_at BIGINT NOT NULL
   )`,

  /**
   * 自訂題目：題幹＋難度＋語言＋能力標籤＋**判定方式**（`expect_json`）。
   *
   * `expect_json` 是 `{"type":"…","params":{…}}`：題目「怎麼算對」是一份資料，
   * 不是一段程式。型別清單在 `services/question-banks.ts`，現在只驗形狀，
   * 等深度測試接上跑測流程時才由同一個型別清單去評分 —— 兩邊共用一份定義，
   * 就不會出現「畫面收得進去、跑測看不懂」的題目。
   */
  `CREATE TABLE IF NOT EXISTS questions (
     id VARCHAR(64) PRIMARY KEY,
     bank_id VARCHAR(64) NOT NULL,
     difficulty VARCHAR(8) NOT NULL DEFAULT 'medium',
     language VARCHAR(16) NOT NULL DEFAULT 'zh-Hant',
     capability VARCHAR(32) NOT NULL DEFAULT '',
     prompt TEXT NOT NULL,
     expect_json TEXT NOT NULL DEFAULT '{}',
     note VARCHAR(500) NOT NULL DEFAULT '',
     enabled INTEGER NOT NULL DEFAULT 1,
     created_by VARCHAR(64) NOT NULL DEFAULT '',
     created_at BIGINT NOT NULL,
     updated_at BIGINT NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS idx_questions_bank ON questions(bank_id, updated_at)`,

  /**
   * 翻譯快取（v2.04）：**同一句同一個語言只翻一次**。
   *
   * 介面渲染這一條路不能每次請求都打一次翻譯 —— 翻一句 30–600ms，一頁十幾條，
   * 而且多數文字**永遠不會變**（插槽名稱、提示、市集條目）。所以快取不是加速
   * 手段，是「這件事做得成」的前提。
   *
   * 主鍵三段：`source_hash`（原文的 SHA-256，原文本身不當索引鍵 —— 太長、
   * 而且會被 LIKE 之類的東西咬到）、`target`（目標語言）、`engine`（誰翻的）。
   * **`engine` 是主鍵的一部分**：換一顆翻譯 Cube 之後舊譯文不該繼續被端出去，
   * 但也不該刪掉（換回來就還在）。`source_text` 留著是為了匯出與「這句到底
   * 翻了什麼」的追查，不是查詢用。
   */
  `CREATE TABLE IF NOT EXISTS translations (
     source_hash VARCHAR(64) NOT NULL,
     target VARCHAR(32) NOT NULL,
     engine VARCHAR(160) NOT NULL,
     source_text TEXT NOT NULL,
     translated_text TEXT NOT NULL,
     created_at BIGINT NOT NULL,
     last_used_at BIGINT NOT NULL,
     hits INTEGER NOT NULL DEFAULT 0,
     PRIMARY KEY (source_hash, target, engine)
   )`,
  `CREATE INDEX IF NOT EXISTS idx_translations_target ON translations(target, last_used_at)`,
];

const SYSTEM_VERSION_KEY = "schema_version";

/** 現在的版本（沒有記號＝0，代表還沒建表）。 */
export async function readSystemSchemaVersion(store: {
  get<T>(sql: string, ...params: unknown[]): Promise<T | null>;
}): Promise<number> {
  try {
    const row = await store.get<{ value: string }>(
      `SELECT \`value\` FROM meta WHERE ${KEY_COLUMN} = ?`,
      SYSTEM_VERSION_KEY,
    );
    return row ? Number(row.value) || 0 : 0;
  } catch {
    // `meta` 還不存在＝全新資料庫。
    return 0;
  }
}

/**
 * 建立／升級資料庫。開機時跑一次，之後只有版本落後才會真的做事。
 *
 * **沒有 migration 鏈**：全部 `CREATE TABLE IF NOT EXISTS`，補表就是重跑一遍。
 * 已存在的表不會被改動 —— 舊庫要換欄位就刪檔重建（專案未發布）。
 */
/**
 * 補欄位：`CREATE TABLE IF NOT EXISTS` 不會動既有的表，舊庫少一個欄位時要自己補。
 *
 * 這不是 migration 鏈：只做「缺什麼就 ADD COLUMN」，資料不動、預設值補上，跑幾次
 * 都安全（欄位已存在就跳過）。沒有這個的話，升級後每個助手的查詢都會因為
 * `no such column: reasoning` 直接 500。
 */
async function ensureColumn(
  store: {
    exec(sql: string): Promise<void>;
    all<T>(sql: string, ...params: unknown[]): Promise<T[]>;
  },
  table: string,
  column: string,
  ddl: string,
): Promise<void> {
  const rows = await store.all<{ name: string }>(`PRAGMA table_info(${table})`);
  if (rows.some((row) => row.name === column)) return;
  await store.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
}

export async function ensureSystemSchema(store: {
  exec(sql: string): Promise<void>;
  all<T>(sql: string, ...params: unknown[]): Promise<T[]>;
  get<T>(sql: string, ...params: unknown[]): Promise<T | null>;
  run(sql: string, ...params: unknown[]): Promise<void>;
}): Promise<void> {
  // v8.63：`devices` 從「App 交公鑰」改成「App 交配對碼、平台簽裝置憑證」
  // （見 `devices.ts`）。舊表那兩欄是 NOT NULL 又沒有任何東西可以沿用，留著
  // 只會讓新的 INSERT 直接撞約束；這張表存的只是配對狀態，砍掉重練最乾淨。
  const devicesTable = await store.all<{ name: string }>("PRAGMA table_info(devices)");
  if (devicesTable.some((column) => column.name === "public_key")) {
    await store.exec("DROP TABLE devices");
  }
  for (const statement of SYSTEM_SCHEMA_STATEMENTS) await store.exec(statement);
  // 助手多一個推理強度：舊庫沒有這個欄位時補上，預設四級的中間那一級。
  await ensureColumn(store, "assistants", "reasoning", "VARCHAR(16) NOT NULL DEFAULT 'medium'");
  // 助手與 Skill 的歸屬（v2.08）：舊資料一律是平台的內容，市集條目也一樣。
  await ensureColumn(store, "assistants", "place", "VARCHAR(16) NOT NULL DEFAULT 'platform'");
  await ensureColumn(store, "skills", "place", "VARCHAR(16) NOT NULL DEFAULT 'platform'");
  // API Key 的預設開發助手（v2.08）：舊金鑰沒有＝沒設，`/v1/runs` 會明確要求指定。
  // 模型測試多一個「看不看得懂圖」：舊庫補空字串（＝沒測），不是 0。
  await ensureColumn(store, "model_tests", "vision", "VARCHAR(16) NOT NULL DEFAULT ''");
  // 模型測試多一個「這一輪量到哪些能力」：舊庫補空物件（＝沒量到）。
  await ensureColumn(store, "model_tests", "capabilities_json", "TEXT NOT NULL DEFAULT '{}'");
  // 模型測試多一個「這一輪用哪一級思考」（v2.01.25）：舊紀錄那時都跑 Cube 的
  // `defaultReasoning`（預設就是 medium），補 medium 才不會讓舊資料變成「未指定」。
  await ensureColumn(store, "model_tests", "reasoning", "VARCHAR(16) NOT NULL DEFAULT 'medium'");
  // 模型測試多一個「適不適合寫程式」（v2.11.13）：程式測試（kind code）的結論。
  // 舊庫補 NULL（＝沒判）—— 舊資料本來就沒有這一種考卷。
  await ensureColumn(store, "model_tests", "fit_code", "INTEGER");
  const current = await readSystemSchemaVersion(store);
  if (current !== 0 && current !== SYSTEM_SCHEMA_VERSION && current < SYSTEM_SCHEMA_VERSION) {
    console.warn(
      `[ai-cubes] schema 落後（${current} < ${SYSTEM_SCHEMA_VERSION}）：表都補了、` +
        `已知的新欄位也由 ensureColumn() 補上，其餘舊欄位不會自動改。` +
        `專案未發布，遇到資料不對再刪掉資料庫重跑 setup。`,
    );
  }
  await store.run(`DELETE FROM meta WHERE ${KEY_COLUMN} = ?`, SYSTEM_VERSION_KEY);
  await store.run(
    `INSERT INTO meta (${KEY_COLUMN}, \`value\`) VALUES (?, ?)`,
    SYSTEM_VERSION_KEY,
    String(SYSTEM_SCHEMA_VERSION),
  );
}
