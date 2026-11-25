import type { PlatformStore } from "@aicubes/kernel";
import { createInstallation, setBinding } from "@aicubes/kernel";
import type { BindingMode, DeveloperAccess } from "@aicubes/shared";
import type { Deps } from "../config";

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
    "SELECT id FROM workspaces WHERE kind = 'platform' LIMIT 1",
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

/**
 * 測試用的 `Deps`：**一個 store 兩個角色**（`openStore()` 建的暫存庫同時有系統庫
 * 與工作區庫的表），所以「系統工作區的庫」就是它自己。
 *
 * 產品路徑沒有這種東西 —— 那裡 `deps.store` 是代理、`resolver.systemStore` 是
 * 系統工作區那個庫，兩者可能是不同連線（甚至不同機器）。測試驗的是業務行為，
 * 用一個庫最省事；跨庫的規則另有 `schema.test.ts` 與 `workspace-store` 的測試釘住。
 */
export function testDeps(store: PlatformStore, config: Deps["config"]): Deps {
  const resolver = {
    isSystem: true,
    systemStore: store,
    db: null,
  } as const;
  const workspaces = {
    system: store,
    forWorkspace: async () => store,
    systemWorkspace: async () => ({
      id: SYSTEM_WORKSPACE_ID,
      slug: "test-system",
      name: "系統工作區",
      owner_email: "admin@test.local",
      kind: "platform" as const,
      db_pointer: null,
      schema_version: 1,
      status: "active",
      created_at: Date.now(),
    }),
    systemWorkspaceStore: async () => store,
    current: async () => store,
    currentId: async () => SYSTEM_WORKSPACE_ID,
    resolver: async () => ({ ...resolver, workspaceId: SYSTEM_WORKSPACE_ID }),
    run: async <T>(_workspaceId: string | null, fn: () => Promise<T>) => fn(),
    invalidate: () => undefined,
    close: async () => undefined,
  };
  return { store, system: store, workspaces, config };
}

/** 只有一個 store 的測試：插槽解析器（系統工作區自己）。 */
export function testResolver(store: PlatformStore) {
  return { isSystem: true, systemStore: store, db: null } as const;
}
