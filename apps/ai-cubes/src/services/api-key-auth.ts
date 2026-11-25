/**
 * 一支 API Key 屬於哪一個工作區。
 *
 * Key 存在**各自的**工作區庫裡（`api_keys` 跟著工作區走），而呼叫端手上只有一支
 * 裸 key（`Authorization: Bearer sk_live_…`）。平台沒有任何索引可以一眼看出它屬於
 * 誰，所以只能逐一問每個工作區的庫——`forWorkspace()` 有連線快取，工作區數量也
 * 還小，先這樣。
 *
 * 之後工作區變多時的兩條路（都還沒做，先記在這裡）：
 * 1. 系統庫加一張 `api_key_index(prefix, workspace_id)`，建立金鑰時順手寫一列。
 * 2. 把 key 前綴編進工作區 id（`sk_live_<ws>_<id>_<secret>`），一眼就能路由。
 */
import { authenticateApiKey, listWorkspaces } from "@aicubes/kernel";
import type { ApiKeyRow } from "@aicubes/kernel";
import type { Deps } from "../config";

export interface FoundApiKey {
  workspaceId: string;
  key: ApiKeyRow;
  scopes: string[];
}

export async function findApiKey(deps: Deps, plain: string): Promise<FoundApiKey | null> {
  if (!plain.startsWith("sk_live_")) return null;
  for (const row of await listWorkspaces(deps.system)) {
    const store = await deps.workspaces.forWorkspace(row.id);
    if (!store) continue;
    const key = await authenticateApiKey(store, plain, deps.config.apiKeyPepper);
    if (key) return { workspaceId: row.id, key, scopes: key.scopes.split(",") };
  }
  return null;
}
