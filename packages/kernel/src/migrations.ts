export const MIGRATIONS: string[] = [
  `
  CREATE TABLE IF NOT EXISTS sys_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sys_users (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    display_name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('system_admin','developer','guest')),
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended')),
    created_at INTEGER NOT NULL,
    last_login_at INTEGER
  );

  CREATE TABLE IF NOT EXISTS sys_sessions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES sys_users(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    ip TEXT,
    user_agent TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_sessions_token ON sys_sessions(token_hash);

  CREATE TABLE IF NOT EXISTS sys_workspaces (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL REFERENCES sys_users(id),
    name TEXT NOT NULL,
    slug TEXT NOT NULL UNIQUE,
    status TEXT NOT NULL DEFAULT 'active',
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sys_api_keys (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES sys_workspaces(id) ON DELETE CASCADE,
    created_by TEXT NOT NULL REFERENCES sys_users(id),
    name TEXT NOT NULL,
    prefix TEXT NOT NULL,
    key_hash TEXT NOT NULL UNIQUE,
    scopes TEXT NOT NULL DEFAULT 'runs:create,runs:read',
    created_at INTEGER NOT NULL,
    last_used_at INTEGER,
    expires_at INTEGER,
    revoked_at INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_api_keys_prefix ON sys_api_keys(prefix);

  CREATE TABLE IF NOT EXISTS sys_cube_versions (
    id TEXT PRIMARY KEY,
    cube_id TEXT NOT NULL,
    version TEXT NOT NULL,
    type TEXT NOT NULL,
    name TEXT NOT NULL,
    manifest_json TEXT NOT NULL,
    zip_path TEXT NOT NULL,
    checksum TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'published',
    published_at INTEGER,
    created_at INTEGER NOT NULL,
    UNIQUE (cube_id, version)
  );
  CREATE INDEX IF NOT EXISTS idx_cube_versions_type ON sys_cube_versions(type, status);

  CREATE TABLE IF NOT EXISTS sys_cube_installations (
    id TEXT PRIMARY KEY,
    workspace_id TEXT REFERENCES sys_workspaces(id) ON DELETE CASCADE,
    cube_version_id TEXT NOT NULL REFERENCES sys_cube_versions(id),
    config_json TEXT NOT NULL DEFAULT '{}',
    status TEXT NOT NULL DEFAULT 'active',
    isolation_level TEXT NOT NULL DEFAULT 'worker',
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sys_bindings (
    id TEXT PRIMARY KEY,
    scope TEXT NOT NULL CHECK (scope IN ('platform','workspace')),
    scope_key TEXT NOT NULL,
    workspace_id TEXT,
    slot TEXT NOT NULL,
    installation_id TEXT NOT NULL REFERENCES sys_cube_installations(id),
    locked INTEGER NOT NULL DEFAULT 0,
    priority INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    UNIQUE (scope_key, slot)
  );

  CREATE TABLE IF NOT EXISTS sys_agent_nodes (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    base_url TEXT NOT NULL,
    public_key TEXT,
    status TEXT NOT NULL DEFAULT 'active',
    last_heartbeat_at INTEGER,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sys_audit_logs (
    id TEXT PRIMARY KEY,
    ts INTEGER NOT NULL,
    actor_type TEXT NOT NULL,
    actor_id TEXT,
    workspace_id TEXT,
    action TEXT NOT NULL,
    resource TEXT,
    result TEXT NOT NULL,
    detail_json TEXT NOT NULL DEFAULT '{}',
    hash TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_audit_ts ON sys_audit_logs(ts);

  CREATE TABLE IF NOT EXISTS sys_runs (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    api_key_id TEXT,
    agent_cube TEXT,
    ai_cube TEXT,
    model TEXT,
    status TEXT NOT NULL,
    error_code TEXT,
    prompt_tokens INTEGER NOT NULL DEFAULT 0,
    completion_tokens INTEGER NOT NULL DEFAULT 0,
    latency_ms INTEGER,
    started_at INTEGER NOT NULL,
    finished_at INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_runs_workspace ON sys_runs(workspace_id, started_at);

  CREATE TABLE IF NOT EXISTS sys_usage_records (
    id TEXT PRIMARY KEY,
    ts INTEGER NOT NULL,
    workspace_id TEXT NOT NULL,
    run_id TEXT,
    model TEXT,
    prompt_tokens INTEGER NOT NULL DEFAULT 0,
    completion_tokens INTEGER NOT NULL DEFAULT 0,
    latency_ms INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_usage_ws ON sys_usage_records(workspace_id, ts);

  CREATE TABLE IF NOT EXISTS sys_secrets (
    id TEXT PRIMARY KEY,
    owner_type TEXT NOT NULL,
    owner_id TEXT NOT NULL,
    key TEXT NOT NULL,
    value_enc TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE (owner_type, owner_id, key)
  );

  CREATE TABLE IF NOT EXISTS sys_jwt_keys (
    id TEXT PRIMARY KEY,
    kid TEXT NOT NULL UNIQUE,
    alg TEXT NOT NULL,
    public_pem TEXT NOT NULL,
    private_pem_enc TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL
  );
  `,
  `
  CREATE TABLE IF NOT EXISTS sys_skills (
    id TEXT PRIMARY KEY,
    slug TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    content TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    created_by TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_skills_enabled ON sys_skills(enabled, updated_at);
  `,
  // v2：binding_mode 取代 locked；installation 新增驗證時間。
  `
  ALTER TABLE sys_cube_installations ADD COLUMN verified_at INTEGER;

  CREATE TABLE sys_bindings_v2 (
    id TEXT PRIMARY KEY,
    scope TEXT NOT NULL CHECK (scope IN ('platform','workspace')),
    scope_key TEXT NOT NULL,
    workspace_id TEXT,
    slot TEXT NOT NULL,
    installation_id TEXT REFERENCES sys_cube_installations(id),
    binding_mode TEXT NOT NULL DEFAULT 'bound'
      CHECK (binding_mode IN ('bound','inherit','none')),
    allow_inherit INTEGER NOT NULL DEFAULT 0,
    priority INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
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
    id TEXT PRIMARY KEY,
    slug TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    system_prompt TEXT NOT NULL,
    scope_description TEXT NOT NULL DEFAULT '',
    out_of_scope_reply TEXT NOT NULL DEFAULT '',
    skill_slugs TEXT NOT NULL DEFAULT '[]',
    use_tools INTEGER NOT NULL DEFAULT 1,
    allowed_modalities TEXT NOT NULL DEFAULT 'text',
    max_input_bytes INTEGER NOT NULL DEFAULT 32768,
    max_messages INTEGER NOT NULL DEFAULT 32,
    enabled INTEGER NOT NULL DEFAULT 1,
    created_by TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_assistants_enabled ON sys_assistants(enabled, updated_at);

  CREATE TABLE IF NOT EXISTS sys_page_assistants (
    page_key TEXT PRIMARY KEY,
    assistant_id TEXT NOT NULL REFERENCES sys_assistants(id) ON DELETE CASCADE,
    updated_at INTEGER NOT NULL
  );
  `,
];
