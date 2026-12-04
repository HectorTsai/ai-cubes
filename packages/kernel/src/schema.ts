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
export const SYSTEM_SCHEMA_VERSION = 4;

const KEY_COLUMN = "`key`";

/**
 * 21 張表的 DDL。順序＝建立順序：被參照的父表排前面，`foreign_keys = ON` 才不會擋。
 *
 * 分組：
 * - 平台自身：`meta`、`settings`、`jwt_keys`、`sessions`
 * - 擁有者：`users`（只有一列）
 * - 機器人資源：`bindings`、`slots`、`cube_versions`、`cube_installations`、
 *   `skills`、`assistants`、`page_assistants`、`secrets`
 * - 執行與計量：`runs`、`usage_records`、`api_keys`
 * - 上下線：`downlines`、`downline_applications`、`upline_applications`
 * - 鎖與索引：`immutable_settings`、`vectors`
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
  for (const statement of SYSTEM_SCHEMA_STATEMENTS) await store.exec(statement);
  // 助手多一個推理強度：舊庫沒有這個欄位時補上，預設四級的中間那一級。
  await ensureColumn(store, "assistants", "reasoning", "VARCHAR(16) NOT NULL DEFAULT 'medium'");
  const current = await readSystemSchemaVersion(store);
  if (current !== 0 && current !== SYSTEM_SCHEMA_VERSION && current < SYSTEM_SCHEMA_VERSION) {
    console.warn(
      `[ai-cubes] schema 落後（${current} < ${SYSTEM_SCHEMA_VERSION}）：只補了表，` +
        `舊欄位不會自動改。專案未發布，請刪掉資料庫重跑 setup。`,
    );
  }
  await store.run(`DELETE FROM meta WHERE ${KEY_COLUMN} = ?`, SYSTEM_VERSION_KEY);
  await store.run(
    `INSERT INTO meta (${KEY_COLUMN}, \`value\`) VALUES (?, ?)`,
    SYSTEM_VERSION_KEY,
    String(SYSTEM_SCHEMA_VERSION),
  );
}
