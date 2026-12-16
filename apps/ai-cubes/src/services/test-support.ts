import type { ApiKeyRow, PlatformStore } from "@aicubes/kernel";
import {
  approveDeviceByCode,
  createApiKey,
  createInstallation,
  registerDevice,
  setBinding,
  signDeviceToken,
} from "@aicubes/kernel";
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

/**
 * 測試用：配對一台裝置，並回傳它能用的**簽章**（v8.63）。
 *
 * `/v1/*` 只認裝置憑證 —— api key 連進都進不來（那是配對用的識別碼）。所以
 * 任何要打公開 API 的測試都得先有一張簽章。這裡直接呼叫 kernel 的
 * `registerDevice()`／`approveDeviceByCode()`（不經過配對窗口）：窗口是給真人的
 * 防護，不是測試要驗的東西。
 */
export const TEST_PAIRING_CODE = "424242";

export async function pairTestDevice(
  store: PlatformStore,
  deps: Deps,
  options: { scopes?: string[]; name?: string; email?: string } = {},
): Promise<{ token: string; key: ApiKeyRow }> {
  const { row: key } = await createApiKey(
    store,
    options.email ?? "owner@test.local",
    { name: options.name ?? "test-app", scopes: options.scopes ?? ["runs:create"] },
    deps.config.apiKeyPepper,
  );
  const { row: device } = await registerDevice(store, {
    name: options.name ?? "test-app",
    apiKeyId: key.id,
    code: TEST_PAIRING_CODE,
  });
  const approved = await approveDeviceByCode(store, TEST_PAIRING_CODE);
  if (!approved || approved.id !== device.id) throw new Error("配對核准失敗");
  const issued = await signDeviceToken(store, deps.config.masterKey, {
    apiKeyId: key.id,
    deviceId: device.id,
    name: device.name,
    scopes: options.scopes ?? ["runs:create"],
  });
  return { token: issued.token, key };
}

/**
 * 測試用：把**指定的那把金鑰**配對成一台裝置，回傳它的簽章（v8.63）。
 *
 * 給「已經自己造好 api key、只想拿到一張能打 `/v1/*` 的票」的測試用（例如
 * `execute.test.ts` 直接呼叫 `executeRun()`，不經過 HTTP）。
 */
export async function deviceTokenFor(
  store: PlatformStore,
  deps: Deps,
  key: ApiKeyRow,
  options: { scopes?: string[]; name?: string; code?: string } = {},
): Promise<string> {
  const code = options.code ?? TEST_PAIRING_CODE;
  const scopes = options.scopes ?? key.scopes.split(",").filter(Boolean);
  const { row: device } = await registerDevice(store, {
    name: options.name ?? "test-app",
    apiKeyId: key.id,
    code,
  });
  const approved = await approveDeviceByCode(store, code);
  if (!approved) throw new Error("配對核准失敗");
  const issued = await signDeviceToken(store, deps.config.masterKey, {
    apiKeyId: key.id,
    deviceId: device.id,
    name: device.name,
    scopes,
  });
  return issued.token;
}
