/**
 * 這一個資料庫裡的 21 張表（`docs/規格草案-系統資料庫.md` §2.2）。
 *
 * 為什麼是硬編碼而不是「跟資料庫要表名」：匯出／匯入要兩邊相同的順序，而查表名
 * 的語法每個方言都不一樣。schema 是封閉集合（`schema.ts`），寫死反而可攜。
 *
 * 順序就是匯出／匯入的順序：被參照的父表排在子表前面，匯入時外鍵才不會擋。
 *
 * 單節點之後沒有「系統庫／工作區庫」之分，所以只剩這一份名單。
 */
export const PLATFORM_TABLES: readonly string[] = [
  "meta",
  "settings",
  "jwt_keys",
  "sessions",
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
  "immutable_settings",
  "vectors",
];
