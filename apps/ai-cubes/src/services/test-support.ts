import type { PlatformStore } from "@aicubes/kernel";
import { createInstallation, setBinding } from "@aicubes/kernel";
import type { BindingMode, DeveloperAccess } from "@aicubes/shared";

/**
 * 測試用：把「系統工作區」（＝平台本身）鋪進資料庫。
 *
 * 平台不是另一層、也沒有自己的工作區 —— 它就是第一個工作區（平台規劃書 §2）。
 * migration 12 之後綁定只有一種（`workspace:<id>`），平台綁定＝**系統工作區**的
 * 綁定，平台安裝也歸系統工作區。
 *
 * 所以只要測試碰到平台層行為（`resolveSlot()`、`slotStatuses()`、換版更新、
 * `isPlatformReady()`），就必須比照正式資料鋪 `users` + `workspaces`：
 * 拿 `workspaceId: null` 的安裝去綁系統插槽，會被 `resolveSlot()` 的「安裝不
 * 屬於這個工作區」擋掉，看起來像「綁定沒生效」。
 *
 * 直接 INSERT 而不是走 `bootstrapSystemAdmin()`：那支會把 bootstrap 標記成完成，
 * 影響到路由測試對 `/setup` 的假設。這裡只要資料形狀對就好。
 */
export const SYSTEM_WORKSPACE_ID = "ws_test_system";
const SYSTEM_ADMIN_ID = "usr_test_admin";

export async function seedSystemWorkspace(store: PlatformStore): Promise<string> {
  const existing = await store.get<{ id: string }>(
    `SELECT w.id FROM workspaces w
       JOIN users u ON u.id = w.owner_id
      WHERE u.role = 'system_admin'
      LIMIT 1`,
  );
  if (existing) return existing.id;

  const now = Date.now();
  await store.run(
    `INSERT INTO users (id, email, display_name, password_hash, role, status, created_at)
     VALUES (?, 'admin@test.local', '測試管理員', 'x', 'system_admin', 'active', ?)`,
    SYSTEM_ADMIN_ID,
    now,
  );
  await store.run(
    `INSERT INTO workspaces
       (id, slug, name, owner_email, kind, db_pointer, schema_version, status, created_at)
     VALUES (?, 'test-system', '系統工作區', ?, 'platform', NULL, 0, 'active', ?)`,
    SYSTEM_WORKSPACE_ID,
    "admin@test.local",
    now,
  );
  return SYSTEM_WORKSPACE_ID;
}

/** 平台安裝：掛在系統工作區底下的 installation。 */
export async function systemInstallation(
  store: PlatformStore,
  versionId: string,
  config?: Record<string, unknown>,
) {
  await seedSystemWorkspace(store);
  return createInstallation(store, { versionId, config });
}

/** 平台綁定：系統工作區的綁定。 */
export async function bindSystemSlot(
  store: PlatformStore,
  input: {
    slot: string;
    installationId?: string | null;
    bindingMode?: BindingMode;
    developerAccess?: DeveloperAccess;
  },
) {
  await seedSystemWorkspace(store);
  return setBinding(store, input, { system: true });
}
