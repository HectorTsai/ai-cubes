/**
 * 平台資料表清單（含 `sys_meta` 的 schema 版本表）。
 *
 * 為什麼是硬編碼而不是「跟資料庫要表名」：換庫搬資料時需要兩邊相同的順序，
 * 而查表名的語法每個方言都不一樣（sqlite 的 `sqlite_master`、MariaDB 的
 * `SHOW TABLES`）。平台自己的 schema 是封閉集合，寫死反而可攜。
 *
 * 順序就是匯出／匯入的順序：被參照的父表排在子表前面，匯入時外鍵才不會擋。
 */
export const PLATFORM_TABLES: readonly string[] = [
  "sys_meta",
  "sys_settings",
  "sys_users",
  "sys_workspaces",
  "sys_sessions",
  "sys_api_keys",
  "sys_jwt_keys",
  "sys_cube_versions",
  "sys_cube_installations",
  "sys_bindings",
  // 插槽定義（`sys_slots`）：換綁平台資料庫時要跟著搬，否則新庫會「一個插槽
  // 都沒有」，綁定頁與契約驗證全部失效。
  "sys_slots",
  "sys_secrets",
  "sys_skills",
  "sys_assistants",
  "sys_page_assistants",
  "sys_runs",
  "sys_usage_records",
  "sys_agent_nodes",
  "sys_audit_logs",
  // DB 稽核日誌（`official.audit.db`）的表。稽核後端可以換，所以它在「沒綁
  // 那顆 cube」時只是空表；換綁平台資料庫時跟著搬，稽核歷史才不會被留在舊庫。
  "sys_audit_db",
];
