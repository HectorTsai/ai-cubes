/**
 * 兩個資料庫角色的 schema（規格見 `docs/規格草案-工作區資料庫.md`）。
 *
 * 這裡是**唯一的 schema 定義**：不再有 `sys_xxx` 與 `xxx` 兩套名字。
 *
 * - **系統庫**（`data/platform.db`）：平台自己是誰、有哪些工作區、誰登入著。
 *   由 `kernel/db.ts` 用 `bun:sqlite` 直接開，不是 cube、不可綁、AI 看不到。
 * - **工作區庫**：那顆機器人的東西（會員、綁定、資源庫、Skill、Assistant…）。
 *   一律綁 db-cube（`official.db.mariadb` 或 BYO），實作是 `storeFor(workspaceId)`。
 *
 * 兩邊的版本各自記在**不同地方**——這是刻意的，`meta` 這張表只存在系統庫，
 * 工作區庫的版本由系統庫的 `workspaces.schema_version` 記（換綁／升級時要對
 * 每個工作區各跑一次 schema）。所以「一張表只出現在一邊」這條規則仍然成立。
 */

/** 系統庫目前的 schema 版本。`meta.schema_version` 記的就是這個數字。 */
export const SYSTEM_SCHEMA_VERSION = 2;

/** 工作區庫目前的 schema 版本。`workspaces.schema_version` 記的就是這個數字。 */
export const WORKSPACE_SCHEMA_VERSION = 1;

const KEY_COLUMN = "`key`";

/** 系統庫的 DDL（5 張）。順序＝建立順序，被參照的父表在前面。 */
export const SYSTEM_SCHEMA_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS meta (
     ${KEY_COLUMN} VARCHAR(128) PRIMARY KEY,
     \`value\` TEXT NOT NULL
   )`,

  /**
   * 工作區目錄。`db` 是唯一必須活在「它所描述的資料庫」外面的東西：
   * 要先知道去哪個庫讀（連線位址、帳號、**密碼密文**），才讀得到「該去哪個庫讀」。
   *
   * - `kind`：`platform`（系統工作區，全庫唯一）／`developer`。
   * - `owner_email`：沒有外鍵 —— 擁有者那一列在**他自己的工作區庫**裡。
   * - `db`：**完整連線 JSON 字串**（v2 起，舊名 `db_pointer` 只裝指標、密碼靠環境變數）：
   *   `{ kind, cubeId, version, entry, config, secrets }`。`config` 是 db-cube 的
   *   連線設定（host／port／user／database…，由那顆 cube 的 config schema 決定）；
   *   `secrets` 是**加密後**的憑據（`enc:v1:…`，masterKey 解），可以沒有（sqlite 就沒有）。
   *   NULL ＝ 還沒綁資料庫（工作區只是個殼，只能進總覽）。
   * - `schema_version`：那個工作區庫跑到第幾版，換綁時要拿它決定補哪些表。
   */
  `CREATE TABLE IF NOT EXISTS workspaces (
     id VARCHAR(64) PRIMARY KEY,
     slug VARCHAR(128) NOT NULL UNIQUE,
     name VARCHAR(255) NOT NULL,
     owner_email VARCHAR(320) NOT NULL,
     kind VARCHAR(32) NOT NULL DEFAULT 'developer' CHECK (kind IN ('platform','developer')),
     db TEXT,
     schema_version BIGINT NOT NULL DEFAULT 0,
     status VARCHAR(32) NOT NULL DEFAULT 'active',
     created_at BIGINT NOT NULL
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
   * 登入狀態。`user_id` 指向**某個工作區庫**的 `users` 那列，跨庫所以沒有外鍵；
   * `workspace_id` 是「這個 session 現在看哪個工作區」（預設＝自己的）。
   * `token_hash` 是 cookie 裡那張票的雜湊，不是票本身。
   */
  `CREATE TABLE IF NOT EXISTS sessions (
     id VARCHAR(64) PRIMARY KEY,
     workspace_id VARCHAR(64) NOT NULL,
     user_id VARCHAR(64) NOT NULL,
     token_hash VARCHAR(64) NOT NULL UNIQUE,
     expires_at BIGINT NOT NULL,
     created_at BIGINT NOT NULL,
     ip VARCHAR(64),
     user_agent TEXT
   )`,
  `CREATE INDEX IF NOT EXISTS idx_sessions_token ON sessions(token_hash)`,
];

/**
 * 工作區庫的 DDL（13 張）。
 *
 * 每一張都只描述「那一顆機器人自己的東西」：沒有 `workspace_id` 這種跨工作區
 * 的欄位（唯一的例外是歷史遺留的稽核／用量表，見下方註解），因為整個庫就是
 * 一個工作區。
 */
export const WORKSPACE_SCHEMA_STATEMENTS: readonly string[] = [
  /** 這一顆機器人的會員。平台只讀系統工作區那一份，其餘是給該 app 的 auth-cube 用的。 */
  `CREATE TABLE IF NOT EXISTS users (
     id VARCHAR(64) PRIMARY KEY,
     email VARCHAR(320) NOT NULL UNIQUE,
     display_name VARCHAR(255) NOT NULL,
     password_hash VARCHAR(255) NOT NULL,
     role VARCHAR(32) NOT NULL CHECK (role IN ('system_admin','developer','guest')),
     status VARCHAR(32) NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended')),
     created_at BIGINT NOT NULL,
     last_login_at BIGINT
   )`,

  /** 資源庫：上傳／發佈／刪除都在這個工作區內，同名同版本在別的庫不衝突。 */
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
   * 插槽的綁定。`workspace_id`、`scope`／`scope_key` 都拿掉了：這個庫就是
   * 一個工作區，插槽只有一種歸屬。
   *
   * - `binding_mode`：只有兩態。`bound`＝綁了這顆；`none`＝我明確不要（擋掉繼承）。
   *   「沒有這一列」與「`none`」不同：前者會往上找系統工作區，後者不會。
   * - `developer_access`：**只在系統工作區那一列有意義**，是「別人能不能用我這顆」
   *   的政策，三態＝使用者說的「繼承-可綁新的／繼承-不可綁／不繼承綁新的」：
   *   `fallback`（自己綁優先、沒綁才繼承）｜`only`（只准用這顆，不准自己綁）｜
   *   `off`（不外借，對方得自己綁）。判定在 `resolveSlot()`，不在寫入端。
   *
   *   預設值是 **`fallback`**（2026-11-26 使用者拍板）：可繼承的插槽綁好之後，開發者
   *   開箱就能跑，不必每個人自己綁八個；要收緊就把那一列改成 `off`／`only`。不可
   *   繼承的插槽（`db`／`store`／`auth`／`schedule`）由 `setBinding()` 退回 `off`
   *   —— 預設值不會讓那些插槽意外外借（見 `cubes.ts` 的 `setBinding()`）。
   */
  `CREATE TABLE IF NOT EXISTS bindings (
     slot VARCHAR(32) PRIMARY KEY,
     installation_id VARCHAR(64) REFERENCES cube_installations(id),
     binding_mode VARCHAR(32) NOT NULL DEFAULT 'bound'
       CHECK (binding_mode IN ('bound','none')),
     developer_access VARCHAR(16) NOT NULL DEFAULT 'fallback'
       CHECK (developer_access IN ('off','fallback','only')),
     priority INTEGER NOT NULL DEFAULT 0,
     created_at BIGINT NOT NULL,
     CHECK (binding_mode <> 'bound' OR installation_id IS NOT NULL)
   )`,

  /** 插槽定義（可從市集更新；新工作區 bootstrap 時從系統工作區複製核心那份）。 */
  `CREATE TABLE IF NOT EXISTS slots (
     ${KEY_COLUMN} VARCHAR(64) PRIMARY KEY,
     resource_id VARCHAR(128) NOT NULL,
     name VARCHAR(120) NOT NULL,
     hint TEXT NOT NULL DEFAULT '',
     cube_type VARCHAR(64) NOT NULL,
     is_core INTEGER NOT NULL DEFAULT 0,
     inheritable INTEGER NOT NULL DEFAULT 0,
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
   * 下線名冊：**誰可以來我這裡拿貨**（規格 §4〈下線的門〉）。
   *
   * 為什麼跟 `api_keys` 分開：兩條鏈不同。`api_keys` 是「人 → 我的 App」
   * （`/v1/runs`）；下線是「部署 → 部署」，能拿貨不代表能跑我的 agent。
   * 混用一張表會讓一支下線憑據意外能用來跑 agent —— 權限是「剛好可以」比
   * 「本來就不行」難救。
   *
   * 名冊放**平台（系統工作區）的庫**，不放 Cube 的設定：換一顆 `downstream`
   * 的 Cube 不該把名冊一起換掉（§4.3 的凍結只看插槽自己的資料）。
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
   * 下線**申請**（規格 §4〈申請制：對方自己按申請，我這邊同意〉）。
   *
   * `downlines` 是名冊（已同意、可拿貨），這張表是**准考證**：對方按申請時填名字、
   * 自報網址，以及**它自己的 RSA 公鑰**。憑據在同意的那一刻才產生，而且只用對方
   * 的公鑰加密後存在 `sealed_secret` —— 明文不落地，誰翻資料庫也拿不到，
   * 對方的查詢端點就算被別人猜到也只拿到一段解不開的密文。
   *
   * 同意之前 `downlines` 沒有這一列，所以「申請」本身換不到任何貨。
   *
   * `id` 由**對方**產生（128 bit 隨機）：它同時是對方查狀態的把手（capability URL）。
   * 對方的私鑰從頭到尾沒有離開過它自己。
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
   * 我**送出去**的申請（下線那一端）。一列＝這台機器人向它的上線申請過一次。
   *
   * 為什麼要存：選單是同步畫的（`layout()`），「市集」要不要出現取決於申請狀態，
   * 沒有這張表就得在畫選單時去問上線。狀態由定時器、開頁時、以及上線推來的
   * 結論更新（`checked_at`／`decided_at`）。
   *
   * `private_key_enc` 是這台機器人自己的 RSA 私鑰（masterKey 加密）：上線同意時
   * 只會給「用這把公鑰加密」的憑據。憑據解開之後寫進安裝金鑰 `UPLINE_TOKEN`
   * （同樣加密），跟使用者自己貼進去的那一支走同一條路。
   *
   * `upline_public_pem` 是**釘住**的上線簽章公鑰（申請時從 `/.well-known/aicubes`
   * 取得）。上線推結論過來時，用這把公鑰驗 JWT —— 不驗簽章的話，任何知道申請
   * 編號的人都可以假裝上線說「同意了」。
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

  `CREATE TABLE IF NOT EXISTS agent_nodes (
     id VARCHAR(64) PRIMARY KEY,
     name VARCHAR(255) NOT NULL,
     base_url TEXT NOT NULL,
     public_key TEXT,
     status VARCHAR(32) NOT NULL DEFAULT 'active',
     last_heartbeat_at BIGINT,
     created_at BIGINT NOT NULL
   )`,
];

const SYSTEM_VERSION_KEY = "schema_version";

/** 系統庫現在的版本（沒有記號＝0，代表還沒建表）。 */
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
 * v2：`workspaces.db_pointer` → `workspaces.db`（完整連線 JSON，含加密憑據）。
 *
 * `CREATE TABLE IF NOT EXISTS` 不會動到已存在的表，所以舊庫要靠這一步改名。
 * SQLite 3.25+ 支援 `RENAME COLUMN`；先探測新欄位在不在，在就什麼都不做
 * （全新庫走 CREATE 已經是新欄位）。
 */
async function migrateWorkspacesDbColumn(store: {
  exec(sql: string): Promise<void>;
  get<T>(sql: string, ...params: unknown[]): Promise<T | null>;
}): Promise<void> {
  try {
    await store.get("SELECT db FROM workspaces LIMIT 1");
    return;
  } catch {
    // 還沒有 `db`：可能是舊庫（有 db_pointer），也可能是更舊（兩欄都沒有，交給 CREATE）。
  }
  try {
    await store.get("SELECT db_pointer FROM workspaces LIMIT 1");
  } catch {
    return;
  }
  await store.exec("ALTER TABLE workspaces RENAME COLUMN db_pointer TO db");
}

/**
 * 建立／升級系統庫。開機時跑一次，之後只有版本落後才會真的做事。
 *
 * 系統庫只有 5 張表，所以「新增表」就是「照 `IF NOT EXISTS` 跑一遍」；
 * 「改既有表的欄位」要在下面依 `SYSTEM_SCHEMA_VERSION` 補遷移（v2 是
 * `db_pointer` → `db`，見 `migrateWorkspacesDbColumn()`）。
 */
export async function ensureSystemSchema(store: {
  exec(sql: string): Promise<void>;
  get<T>(sql: string, ...params: unknown[]): Promise<T | null>;
  run(sql: string, ...params: unknown[]): Promise<void>;
}): Promise<void> {
  for (const statement of SYSTEM_SCHEMA_STATEMENTS) await store.exec(statement);
  await migrateWorkspacesDbColumn(store);
  await store.run(`DELETE FROM meta WHERE ${KEY_COLUMN} = ?`, SYSTEM_VERSION_KEY);
  await store.run(
    `INSERT INTO meta (${KEY_COLUMN}, \`value\`) VALUES (?, ?)`,
    SYSTEM_VERSION_KEY,
    String(SYSTEM_SCHEMA_VERSION),
  );
}

/** 建立／升級一個工作區庫。呼叫端負責把版本寫回 `workspaces.schema_version`。 */
export async function ensureWorkspaceSchema(store: { exec(sql: string): Promise<void> }): Promise<void> {
  for (const statement of WORKSPACE_SCHEMA_STATEMENTS) await store.exec(statement);
}
