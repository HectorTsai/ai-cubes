import type { PlatformStore } from "@aicubes/kernel";
import { createInstallation, setBinding } from "@aicubes/kernel";
import type { BindingMode } from "@aicubes/shared";
import type { Deps } from "../config";

/**
 * 測試用：鋪一個擁有者。
 *
 * 單節點只有一個庫、一個擁有者，所以「系統工作區」這一層不存在了 —— 這裡就只是
 * 把 `users` 那一列寫進去。直接 INSERT 而不是走 setup：那條路會把 `meta` 的
 * setup 標記寫成完成，影響路由測試對 `/setup` 的假設。
 */
export const TEST_OWNER_ID = "usr_test_owner";

export async function seedOwner(store: PlatformStore): Promise<string> {
  const existing = await store.get<{ id: string }>("SELECT id FROM users LIMIT 1");
  if (existing) return existing.id;
  await store.run(
    `INSERT INTO users (id, email, display_name, password_hash, role, status, created_at)
     VALUES (?, 'admin@test.local', '測試擁有者', 'x', 'owner', 'active', ?)`,
    TEST_OWNER_ID,
    Date.now(),
  );
  return TEST_OWNER_ID;
}

/** 插槽安裝（測試用）。 */
export async function testInstallation(
  store: PlatformStore,
  versionId: string,
  config?: Record<string, unknown>,
) {
  return createInstallation(store, { versionId, config });
}

/** 插槽綁定（測試用）。 */
export async function bindSlot(
  store: PlatformStore,
  input: { slot: string; installationId?: string | null; bindingMode?: BindingMode },
) {
  return setBinding(store, input);
}

/** 測試用的 `Deps`：一個 store（產品路徑也只有這一個）。 */
export function testDeps(store: PlatformStore, config: Deps["config"]): Deps {
  return { store, config };
}
