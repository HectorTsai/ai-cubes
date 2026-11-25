import type { PlatformStore } from "./platform-store";

/**
 * 平台資料表。這份 DDL 必須同時跑得動 SQLite 與 MariaDB —— 平台可以改綁別的
 * db-cube，所以「schema 長什麼樣」不能只有 SQLite 認得。
 *
 * 三個踩過的坑，改動時不要退回去：
 *
 * 1. **TEXT 不能當 PRIMARY KEY／UNIQUE／索引的一員**。MariaDB 會回
 *    `BLOB/TEXT column used in key specification without a key length`。所以凡
 *    是進鍵的欄位一律 `VARCHAR(n)`（SQLite 對 VARCHAR 一樣給 TEXT 親和性，
 *    長度不強制，行為不變）。
 * 2. **時間欄位必須 `BIGINT`**。平台存的是 `Date.now()`（毫秒），13 位數塞進
 *    MariaDB 的 `INTEGER`（= INT，上限 2147483647）會直接被 STRICT 模式拒絕：
 *    `Out of range value`。SQLite 沒有這個上限，所以只有換庫時才會炸。
 * 3. **`key` 是 MariaDB 保留字**，一定要反引號。`value`、`status`、`type` 這些
 *    不是保留字，但進鍵的欄位本來就得是 VARCHAR，順手一致。
 *
 * 反引號 SQLite 也吃（MySQL 相容語法），所以同一份 DDL 不用方言分支。
 * 行內 `REFERENCES` 兩邊都有效：MariaDB 會真的建出 FK（與 MySQL 不同），
 * 沒有 CASCADE 的照樣會被擋下來。
 */
/**
 * 一條 migration：一段 SQL，或一段需要讀資料才能決定的 TypeScript。
 *
 * 大部分是 SQL（同一份 DDL 跑得動 SQLite 與 MariaDB 是硬規則）。少數回填要
 * 「先查再寫」，硬寫成 SQL 就得用 `||`（只有 SQLite 認得，MariaDB 要 `CONCAT`），
 * 所以留一個函式型別給那種步驟 —— 回填的邏輯用 SQL 表達會方言分支，用程式寫
 * 只有一份。
 */
export type MigrationStep = string | ((store: PlatformStore) => Promise<void>);

/**
 * 把「平台 scope」的綁定與「平台安裝」歸到系統工作區（第 13 條）。
 *
 * migration 12 之後綁定只有一種（`workspace:<id>`），系統工作區就是平台，
 * 所以舊的 `scope_key = 'platform'` 與 `workspace_id IS NULL` 的安裝都要搬家。
 *
 * 撞列處理：系統工作區在 `workspace:<sys>` 已經有同插槽的綁定列時，**以系統
 * 綁定為準**（那是管理員在 `/bindings` 的正式設定），舊列先刪掉並印在啟動 log。
 * 這裡沒有稽核 sink（migration 沒有 Deps），所以不寫 `sys_audit_logs`。
 *
 * 抽成 exported 函式是為了可測：測試可以自己鋪「搬遷前」的資料再呼叫它，
 * 不必真的做一份 v11 資料庫。
 */
export async function adoptPlatformBindingsToSystemWorkspace(
  store: PlatformStore,
): Promise<void> {
  const system = await store.get<{ id: string }>(
    `SELECT w.id FROM sys_workspaces w
       JOIN sys_users u ON u.id = w.owner_id
      WHERE u.role = 'system_admin'
      ORDER BY w.created_at
      LIMIT 1`,
  );
  // 尚未 setup 的機器：整個搬遷跳過（沒有平台資料可搬）。
  if (!system) return;

  await store.run(
    "UPDATE sys_cube_installations SET workspace_id = ? WHERE workspace_id IS NULL",
    system.id,
  );

  const discarded = await store.all<{ slot: string; installation_id: string | null }>(
    `SELECT slot, installation_id FROM sys_bindings
      WHERE scope = 'workspace' AND workspace_id = ?
        AND slot IN (SELECT slot FROM sys_bindings WHERE scope_key = 'platform')`,
    system.id,
  );
  if (discarded.length > 0) {
    console.warn(
      `[migration] 系統工作區已有同插槽綁定，以系統綁定為準，丟棄 ${discarded.length} 列：` +
        discarded.map((row) => `${row.slot}(${row.installation_id ?? "none"})`).join(", "),
    );
    await store.run(
      `DELETE FROM sys_bindings
        WHERE scope = 'workspace' AND workspace_id = ?
          AND slot IN (SELECT slot FROM sys_bindings WHERE scope_key = 'platform')`,
      system.id,
    );
  }

  await store.run(
    `UPDATE sys_bindings
        SET scope = 'workspace', scope_key = ?, workspace_id = ?
      WHERE scope_key = 'platform'`,
    `workspace:${system.id}`,
    system.id,
  );
}

/**
 * 舊的 `/admin/*` 頁面路徑 → 搬過去之後的頂層路徑（第 14 條，v1.45）。
 *
 * 只有這五個前綴搬家：`/admin/settings`（系統設定）與 `/admin/audit`（稽核插槽的
 * 入口）留在原處，所以**不列在這裡**。`/admin` 本身也不動 —— 它還在，只是變成導去
 * `/overview` 的轉址，而那條對應仍然罩得住 `/admin/settings`。
 */
const MOVED_PAGE_PREFIXES: readonly (readonly [string, string])[] = [
  ["/admin/cubes", "/cubes"],
  ["/admin/marketplace", "/marketplace"],
  ["/admin/skeleton", "/skeleton"],
  ["/admin/skills", "/skills"],
  ["/admin/assistants", "/assistants"],
] as const;

/** 把一條舊頁面路徑換成新路徑；不是搬過家的前綴就回 `null`。 */
export function movedPageKey(pageKey: string): string | null {
  for (const [from, to] of MOVED_PAGE_PREFIXES) {
    // 只比邊界（`/admin/skills` 本身或 `/admin/skills/<子頁>`），避免把
    // `/admin/skills-old` 這種字串也一起改掉。
    if (pageKey === from || pageKey.startsWith(`${from}/`)) {
      return `${to}${pageKey.slice(from.length)}`;
    }
  }
  return null;
}

/**
 * 頁面對應的鍵跟著頁面搬家（第 14 條）。
 *
 * 為什麼是函式而不是 SQL：要「先查再寫」，而且撞鍵時得決定誰留下。用 SQL 表達
 * 就得方言分支（`||` 只有 SQLite 認得，MariaDB 要 `CONCAT`），程式只有一份。
 *
 * 撞鍵規則：**已經在新路徑上的那一列為準**，舊列刪掉 —— 那是比較晚的設定（管理員
 * 在新頁面填過的），不該被舊路徑的資料覆蓋。撞到時印在啟動 log，不寫稽核
 * （migration 沒有 `Deps`、也沒有 sink）。
 */
export async function remapMovedPageKeys(store: PlatformStore): Promise<void> {
  const rows = await store.all<{ page_key: string }>("SELECT page_key FROM sys_page_assistants");
  for (const row of rows) {
    const target = movedPageKey(row.page_key);
    if (!target) continue;
    const occupied = await store.get<{ page_key: string }>(
      "SELECT page_key FROM sys_page_assistants WHERE page_key = ?",
      target,
    );
    if (occupied) {
      await store.run("DELETE FROM sys_page_assistants WHERE page_key = ?", row.page_key);
      console.warn(
        `[migration] 頁面對應撞鍵，保留新路徑的設定：${row.page_key}（丟棄）→ ${target}（保留）`,
      );
      continue;
    }
    await store.run(
      "UPDATE sys_page_assistants SET page_key = ? WHERE page_key = ?",
      target,
      row.page_key,
    );
  }
}

export const MIGRATIONS: MigrationStep[] = [
  `
  CREATE TABLE IF NOT EXISTS sys_settings (
    \`key\` VARCHAR(128) PRIMARY KEY,
    \`value\` TEXT NOT NULL,
    updated_at BIGINT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sys_users (
    id VARCHAR(64) PRIMARY KEY,
    email VARCHAR(320) NOT NULL UNIQUE,
    display_name VARCHAR(255) NOT NULL,
    password_hash VARCHAR(255) NOT NULL,
    role VARCHAR(32) NOT NULL CHECK (role IN ('system_admin','developer','guest')),
    status VARCHAR(32) NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended')),
    created_at BIGINT NOT NULL,
    last_login_at BIGINT
  );

  CREATE TABLE IF NOT EXISTS sys_sessions (
    id VARCHAR(64) PRIMARY KEY,
    user_id VARCHAR(64) NOT NULL REFERENCES sys_users(id) ON DELETE CASCADE,
    token_hash VARCHAR(64) NOT NULL UNIQUE,
    expires_at BIGINT NOT NULL,
    created_at BIGINT NOT NULL,
    ip VARCHAR(64),
    user_agent TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_sessions_token ON sys_sessions(token_hash);

  CREATE TABLE IF NOT EXISTS sys_workspaces (
    id VARCHAR(64) PRIMARY KEY,
    owner_id VARCHAR(64) NOT NULL REFERENCES sys_users(id),
    name VARCHAR(255) NOT NULL,
    slug VARCHAR(128) NOT NULL UNIQUE,
    status VARCHAR(32) NOT NULL DEFAULT 'active',
    created_at BIGINT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sys_api_keys (
    id VARCHAR(64) PRIMARY KEY,
    workspace_id VARCHAR(64) NOT NULL REFERENCES sys_workspaces(id) ON DELETE CASCADE,
    created_by VARCHAR(64) NOT NULL REFERENCES sys_users(id),
    name VARCHAR(255) NOT NULL,
    prefix VARCHAR(32) NOT NULL,
    key_hash VARCHAR(64) NOT NULL UNIQUE,
    scopes VARCHAR(255) NOT NULL DEFAULT 'runs:create,runs:read',
    created_at BIGINT NOT NULL,
    last_used_at BIGINT,
    expires_at BIGINT,
    revoked_at BIGINT
  );
  CREATE INDEX IF NOT EXISTS idx_api_keys_prefix ON sys_api_keys(prefix);

  CREATE TABLE IF NOT EXISTS sys_cube_versions (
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
  );
  CREATE INDEX IF NOT EXISTS idx_cube_versions_type ON sys_cube_versions(type, status);

  CREATE TABLE IF NOT EXISTS sys_cube_installations (
    id VARCHAR(64) PRIMARY KEY,
    workspace_id VARCHAR(64) REFERENCES sys_workspaces(id) ON DELETE CASCADE,
    cube_version_id VARCHAR(64) NOT NULL REFERENCES sys_cube_versions(id),
    config_json TEXT NOT NULL DEFAULT '{}',
    status VARCHAR(32) NOT NULL DEFAULT 'active',
    isolation_level VARCHAR(32) NOT NULL DEFAULT 'worker',
    created_at BIGINT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sys_bindings (
    id VARCHAR(64) PRIMARY KEY,
    scope VARCHAR(32) NOT NULL CHECK (scope IN ('platform','workspace')),
    scope_key VARCHAR(128) NOT NULL,
    workspace_id VARCHAR(64),
    slot VARCHAR(32) NOT NULL,
    installation_id VARCHAR(64) NOT NULL REFERENCES sys_cube_installations(id),
    locked INTEGER NOT NULL DEFAULT 0,
    priority INTEGER NOT NULL DEFAULT 0,
    created_at BIGINT NOT NULL,
    UNIQUE (scope_key, slot)
  );

  CREATE TABLE IF NOT EXISTS sys_agent_nodes (
    id VARCHAR(64) PRIMARY KEY,
    name VARCHAR(255) NOT NULL,
    base_url TEXT NOT NULL,
    public_key TEXT,
    status VARCHAR(32) NOT NULL DEFAULT 'active',
    last_heartbeat_at BIGINT,
    created_at BIGINT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sys_audit_logs (
    id VARCHAR(64) PRIMARY KEY,
    ts BIGINT NOT NULL,
    actor_type VARCHAR(32) NOT NULL,
    actor_id VARCHAR(64),
    workspace_id VARCHAR(64),
    action VARCHAR(128) NOT NULL,
    resource TEXT,
    result VARCHAR(32) NOT NULL,
    detail_json TEXT NOT NULL DEFAULT '{}',
    hash VARCHAR(64) NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_audit_ts ON sys_audit_logs(ts);

  CREATE TABLE IF NOT EXISTS sys_runs (
    id VARCHAR(64) PRIMARY KEY,
    workspace_id VARCHAR(64) NOT NULL,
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
  );
  CREATE INDEX IF NOT EXISTS idx_runs_workspace ON sys_runs(workspace_id, started_at);

  CREATE TABLE IF NOT EXISTS sys_usage_records (
    id VARCHAR(64) PRIMARY KEY,
    ts BIGINT NOT NULL,
    workspace_id VARCHAR(64) NOT NULL,
    run_id VARCHAR(64),
    model VARCHAR(128),
    prompt_tokens BIGINT NOT NULL DEFAULT 0,
    completion_tokens BIGINT NOT NULL DEFAULT 0,
    latency_ms BIGINT NOT NULL DEFAULT 0,
    status VARCHAR(32) NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_usage_ws ON sys_usage_records(workspace_id, ts);

  CREATE TABLE IF NOT EXISTS sys_secrets (
    id VARCHAR(64) PRIMARY KEY,
    owner_type VARCHAR(32) NOT NULL,
    owner_id VARCHAR(64) NOT NULL,
    \`key\` VARCHAR(128) NOT NULL,
    value_enc TEXT NOT NULL,
    created_at BIGINT NOT NULL,
    updated_at BIGINT NOT NULL,
    UNIQUE (owner_type, owner_id, \`key\`)
  );

  CREATE TABLE IF NOT EXISTS sys_jwt_keys (
    id VARCHAR(64) PRIMARY KEY,
    kid VARCHAR(64) NOT NULL UNIQUE,
    alg VARCHAR(32) NOT NULL,
    public_pem TEXT NOT NULL,
    private_pem_enc TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1,
    created_at BIGINT NOT NULL
  );
  `,
  `
  CREATE TABLE IF NOT EXISTS sys_skills (
    id VARCHAR(64) PRIMARY KEY,
    slug VARCHAR(128) NOT NULL UNIQUE,
    name VARCHAR(255) NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    content TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    created_by VARCHAR(64),
    created_at BIGINT NOT NULL,
    updated_at BIGINT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_skills_enabled ON sys_skills(enabled, updated_at);
  `,
  // v2：binding_mode 取代 locked；installation 新增驗證時間。
  `
  ALTER TABLE sys_cube_installations ADD COLUMN verified_at BIGINT;

  CREATE TABLE sys_bindings_v2 (
    id VARCHAR(64) PRIMARY KEY,
    scope VARCHAR(32) NOT NULL CHECK (scope IN ('platform','workspace')),
    scope_key VARCHAR(128) NOT NULL,
    workspace_id VARCHAR(64),
    slot VARCHAR(32) NOT NULL,
    installation_id VARCHAR(64) REFERENCES sys_cube_installations(id),
    binding_mode VARCHAR(32) NOT NULL DEFAULT 'bound'
      CHECK (binding_mode IN ('bound','inherit','none')),
    allow_inherit INTEGER NOT NULL DEFAULT 0,
    priority INTEGER NOT NULL DEFAULT 0,
    created_at BIGINT NOT NULL,
    UNIQUE (scope_key, slot),
    CHECK (binding_mode <> 'bound' OR installation_id IS NOT NULL)
  );

  INSERT INTO sys_bindings_v2
    (id, scope, scope_key, workspace_id, slot, installation_id, binding_mode, allow_inherit, priority, created_at)
  SELECT id, scope, scope_key, workspace_id, slot, installation_id, 'bound',
         CASE WHEN scope = 'platform' AND slot IN ('marketplace','ai','agent','policy') THEN 1 ELSE 0 END,
         priority, created_at
    FROM sys_bindings;

  DROP TABLE sys_bindings;
  ALTER TABLE sys_bindings_v2 RENAME TO sys_bindings;
  `,
  // v3：Assistant（使用者入口層的領域守門員）與「頁面 → 助手」對應。
  `
  CREATE TABLE IF NOT EXISTS sys_assistants (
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
    updated_at BIGINT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_assistants_enabled ON sys_assistants(enabled, updated_at);

  CREATE TABLE IF NOT EXISTS sys_page_assistants (
    page_key VARCHAR(128) PRIMARY KEY,
    assistant_id VARCHAR(64) NOT NULL REFERENCES sys_assistants(id) ON DELETE CASCADE,
    updated_at BIGINT NOT NULL
  );
  `,
  // v4：DB 稽核日誌（`official.audit.db`）的表。
  //
  // 為什麼由平台建而不是只讓 cube 建：換綁平台資料庫時 `PLATFORM_TABLES` 裡的
  // 表必須在兩邊都存在，搬資料才不會「目標庫沒有這張表」。cube 的 `create()`
  // 也有一段一模一樣的 `CREATE TABLE IF NOT EXISTS`（綁到沒跑過 migration 的
  // 資料庫時用），**兩處的欄位定義必須一致**。
  `
  CREATE TABLE IF NOT EXISTS sys_audit_db (
    seq BIGINT NOT NULL,
    id VARCHAR(64) PRIMARY KEY,
    ts BIGINT NOT NULL,
    actor_type VARCHAR(32) NOT NULL,
    actor_id VARCHAR(64),
    workspace_id VARCHAR(64),
    action VARCHAR(128) NOT NULL,
    resource TEXT,
    result VARCHAR(32) NOT NULL,
    detail_json TEXT NOT NULL DEFAULT '{}',
    hash VARCHAR(64) NOT NULL
  );
  CREATE UNIQUE INDEX IF NOT EXISTS uq_audit_db_seq ON sys_audit_db(seq);
  CREATE INDEX IF NOT EXISTS idx_audit_db_ts ON sys_audit_db(ts);
  `,
  // v9：插槽定義進資料庫。
  //
  // 插槽的 API 需求會變，寫在程式碼裡等於「改一個 API 就要發一次平台版本」，
  // 而且改下去會讓既有綁定在重驗時失敗。改成市集資源（`kind: "slot"`）之後，
  // 插槽跟 Cube 一樣有版本、可更新，平台不必重新發佈（規劃書 §4.1）。
  //
  // `definition_json` 存完整的 `SlotDefinition`（市集來的那一份原樣），其餘欄位
  // 是為了查詢與排序而冗餘出來的。兩邊不一致時**以 `definition_json` 為準**。
  `
  CREATE TABLE IF NOT EXISTS sys_slots (
    \`key\` VARCHAR(64) PRIMARY KEY,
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
    sort_order INTEGER NOT NULL DEFAULT 100,
    version VARCHAR(64) NOT NULL,
    definition_json TEXT NOT NULL,
    installed_at BIGINT NOT NULL,
    updated_at BIGINT NOT NULL
  );
  CREATE UNIQUE INDEX IF NOT EXISTS uq_slots_resource ON sys_slots(resource_id);
  CREATE INDEX IF NOT EXISTS idx_slots_core ON sys_slots(is_core, sort_order);
  `,
  // 插槽的附屬頁面從「一組 href／label」改成陣列。
  //
  // 這條是陣列中的第 7 條，跑完 `sys_meta.schema_version` 會是 7（上面幾條註解
  // 沿用了舊的規格編號「v9」，與實際版本不一致；版本一律以陣列順序為準）。
  // 上一版的 `extra_href`／`extra_label` 一個插槽只能帶一條連結；Cube 變複雜之後
  // 一個插槽會同時有稽核紀錄、匯出、報表，所以契約改成
  // `extraLinks: [{ href, label }]`（平台規劃書 §4.1）。新欄位跟
  // `capabilities_json` 一樣是「為了查詢而冗餘」的鏡像，權威來源仍是
  // `definition_json`。
  //
  // 舊的兩欄刻意**不刪**：SQLite 要到 3.35 才有 `DROP COLUMN`，而
  // 「同一份 DDL 跑得動 SQLite 與 MariaDB」是這個專案的硬規則。它們從此不再
  // 寫入（新資料是 NULL）；舊資料那一條連結由 `toInstalled()` 從
  // `definition_json` 的舊欄位補進 `extraLinks`，畫面不會掉連結。
  `
  ALTER TABLE sys_slots ADD COLUMN extra_links_json TEXT;
  `,
  // Assistant 的「對話歷史政策」：`{"mode":"none"|"browser","maxMessages":20}`。
  //
  // 平台**不建對話表**：對話要不要留是助手自己的產品決策，`browser` 只寫進
  // 使用者的 localStorage，平台不落地、也就不用替它想保留期與權限邊界。
  // 欄位刻意可為 NULL、不給 DEFAULT：MariaDB 要到 10.2 才接受 `TEXT DEFAULT`，
  // 而「同一份 DDL 跑得動 SQLite 與 MariaDB」是硬規則；舊資料列讀成 `none`
  // （`parseAssistantHistory()`），比預設「留」安全。
  `
  ALTER TABLE sys_assistants ADD COLUMN history_json TEXT;
  `,
  // 頁面對應的「預設」從 `*` 改成 `/`（第 9 條）。
  //
  // 解析順序改成「頁面本身 → 上一層路徑 → … → `/`」，`/` 就是預設；同時把
  // 系統設定的 `assistant.default` 收掉 —— 兩個地方都能指定「預設是誰」正是
  // 這次要清掉的東西（「為什麼這頁是這個助手」說不清楚）。
  //
  // 舊資料的處理（三個條件都成立才動，重跑不會出錯）：
  // 1. `*` 與 `/` 同時存在 → 刪掉 `*`，`/` 是新的權威；
  // 2. 只剩 `*` → 改名成 `/`；
  // 3. 系統設定指定過預設助手、而 `/` 還是空的 → 把那位補成 `/` 的對應
  //    （保留使用者原本的行為，不是清空他的設定），然後刪掉那筆設定。
  `
  DELETE FROM sys_page_assistants
   WHERE page_key = '*'
     AND EXISTS (SELECT 1 FROM sys_page_assistants WHERE page_key = '/');

  UPDATE sys_page_assistants SET page_key = '/' WHERE page_key = '*';

  INSERT INTO sys_page_assistants (page_key, assistant_id, updated_at)
  SELECT '/', a.id, s.updated_at
    FROM sys_assistants a, sys_settings s
   WHERE s.\`key\` = 'assistant.default'
     AND s.value <> ''
     AND a.slug = s.value
     AND NOT EXISTS (SELECT 1 FROM sys_page_assistants WHERE page_key = '/');

  DELETE FROM sys_settings WHERE \`key\` = 'assistant.default';
  `,
  // 官方 Skill / Assistant 的來源與版本（第 10 條）。
  //
  // 這兩張表原本沒有版本維度：市集下載就是「同一個 slug 就地覆寫」，所以
  // `/marketplace` 只能顯示「已安裝」、看不出市集有新版，也無法在覆寫前
  // 提醒管理員「你在 /skills 改過」。加上三欄之後才能：
  // 1. 顯示「已安裝 v1.1.0」與「有新版 v1.3.0」；
  // 2. 用 `source_hash`（安裝當下的內容雜湊）判斷內容有沒有被本機改過；
  // 3. 更新時保留 `enabled`，不再被 payload 的 `enabled: true` 蓋回去。
  //
  // 三欄都可為 NULL：本機建立的資源沒有來源，舊資料列在回收前也是 NULL
  // （回收見 `services/bootstrap.ts` 的 `adoptLegacyOfficialResources()`）。
  `
  ALTER TABLE sys_skills ADD COLUMN source VARCHAR(128);
  ALTER TABLE sys_skills ADD COLUMN source_version VARCHAR(64);
  ALTER TABLE sys_skills ADD COLUMN source_hash VARCHAR(64);
  ALTER TABLE sys_assistants ADD COLUMN source VARCHAR(128);
  ALTER TABLE sys_assistants ADD COLUMN source_version VARCHAR(64);
  ALTER TABLE sys_assistants ADD COLUMN source_hash VARCHAR(64);
  `,
  // Assistant 的平台工具白名單（第 11 條）：`["workspace_status"]`。
  //
  // 工具由**平台**執行（宿主端）、不是 cube；助手只能「要求」平台執行哪一顆，
  // 所以「這個助手能用哪些工具」是助手自己的設定 —— 平台多了一顆工具，不該讓
  // 所有助手自動獲得新能力。空值／NULL 一律讀成空陣列＝不能用任何工具
  // （`parseList()`），比預設全開安全。
  //
  // 欄位同樣可為 NULL、不給 DEFAULT：MariaDB 要到 10.2 才接受 `TEXT DEFAULT`，
  // 而「同一份 DDL 跑得動 SQLite 與 MariaDB」是這個專案的硬規則。
  `
  ALTER TABLE sys_assistants ADD COLUMN tool_names TEXT;
  `,
  // 系統工作區（第 12 條）：開發者政策欄位＋既有資料回填。
  //
  // 平台沒有自己的工作區 —— 系統管理員的工作區就是平台（規劃書 §2）。所以
  // 「平台綁定」只是**系統工作區的綁定**，儲存上與一般工作區的綁定同型：
  // `scope = 'workspace'`、`scope_key = 'workspace:<系統工作區 id>'`。
  //
  // `developer_access` 是系統綁定才有的政策（off／fallback／only），由舊的
  // `allow_inherit` 回填：1 → `fallback`（自己綁優先、沒綁才繼承）、0 → `off`。
  // `allow_inherit` 留在表上當相容鏡像，不再讀它。
  `
  ALTER TABLE sys_bindings ADD COLUMN developer_access VARCHAR(16) NOT NULL DEFAULT 'off';
  UPDATE sys_bindings
     SET developer_access = CASE WHEN allow_inherit = 1 THEN 'fallback' ELSE 'off' END;
  `,
  // 搬資料（第 13 條）：平台安裝與平台綁定歸給系統工作區。
  //
  // 分開成兩條（12 改 schema、13 搬資料）的理由：13 會用程式讀寫，失敗時
  // schema 版本停在 12，重跑 13 是安全的（兩步 SQL 都是冪等的）；反過來把
  // ALTER 與搬遷塞成一條，失敗後重跑會撞「duplicate column」。
  adoptPlatformBindingsToSystemWorkspace,
  // 收斂 `/admin` 之後，頁面對應的鍵跟著搬家（第 14 條）。
  //
  // 畫面上的頁面換了網址，`sys_page_assistants` 的鍵卻還是舊的，那些對應就會變成
  // 永遠不會命中的孤兒 —— 不是錯誤，只是「這一頁怎麼換了助手」查不出原因。
  // 這一步只改搬過家的五個前綴（見 `MOVED_PAGE_PREFIXES`），系統設定與稽核不動。
  remapMovedPageKeys,
];
