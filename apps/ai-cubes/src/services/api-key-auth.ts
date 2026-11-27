/**
 * 驗一支 API Key。
 *
 * 單節點只有一個庫，`api_keys` 就在裡面 —— 以前那套「逐一問每個工作區的庫」
 * 隨多租戶一起拿掉了，現在一次查詢就有答案。
 */
import { authenticateApiKey } from "@aicubes/kernel";
import type { ApiKeyRow } from "@aicubes/kernel";
import type { Deps } from "../config";

export interface FoundApiKey {
  key: ApiKeyRow;
  scopes: string[];
}

export async function findApiKey(deps: Deps, plain: string): Promise<FoundApiKey | null> {
  if (!plain.startsWith("sk_live_")) return null;
  const key = await authenticateApiKey(deps.store, plain, deps.config.apiKeyPepper);
  if (!key) return null;
  return { key, scopes: key.scopes.split(",") };
}
