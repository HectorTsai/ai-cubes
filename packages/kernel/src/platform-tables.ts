/**
 * 一個**工作區庫**裡的表（16 張，不含稽核 sink 自己的表）。
 *
 * 為什麼是硬編碼而不是「跟資料庫要表名」：換庫搬資料時需要兩邊相同的順序，
 * 而查表名的語法每個方言都不一樣（sqlite 的 `sqlite_master`、MariaDB 的
 * `SHOW TABLES`）。schema 是封閉集合（`schema.ts`），寫死反而可攜。
 *
 * 順序就是匯出／匯入的順序：被參照的父表排在子表前面，匯入時外鍵才不會擋。
 *
 * **系統庫不在這裡**：`meta`／`workspaces`／`settings`／`jwt_keys`／`sessions`
 * 是 `data/platform.db`，它不換庫、不搬遷、也不給 AI 看。
 */
export const WORKSPACE_TABLES: readonly string[] = [
  "users",
  "cube_versions",
  "cube_installations",
  "bindings",
  "slots",
  "skills",
  "assistants",
  "page_assistants",
  "secrets",
  "runs",
  "usage_records",
  "api_keys",
  "downlines",
  "downline_applications",
  "upline_applications",
  "agent_nodes",
];
