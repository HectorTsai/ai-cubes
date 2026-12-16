/**
 * 驗一支對外憑證：**裝置憑證**（配對時拿到的簽章）或**短期存取權杖**。
 *
 * ## 為什麼根金鑰不在這裡
 *
 * 機器人 API Key（`sk_live_…`）是**永久、靜態、會被 commit 進 repo** 的東西。
 * 它現在只剩下一個用途：送一筆配對申請（`/v1/device/pair`）。配對之後，
 * `/v1/*` 只認平台簽的那張票 —— 光有 api key 連一個入口都打不開。
 *
 * 這不是「多一層」，是**換一個東西當憑證**：洩漏 repo 等於洩漏一個名字。
 *
 * ## 兩種憑證走同一個函式
 *
 * `/v1/runs` 的執行流程（`gateway/execute.ts`）只認得「一張有效憑證 → 一個
 * `apiKeyId` ＋ 一組 scopes」。權杖是**裝置憑證的代理**：同名、同一把金鑰、
 * 同樣的稽核歸屬，只是有效範圍更窄、而且會過期。所以判別放在這裡，下游不用
 * 知道自己拿到的是哪一種 —— 但回傳值帶 `via`，要顯示或告警的人看得出來。
 */
import {
  authenticateApiKey,
  getDeviceById,
  touchDevice,
  verifyAccessToken,
  verifyDeviceToken,
} from "@aicubes/kernel";
import type { ApiKeyRow, DeviceRow } from "@aicubes/kernel";
import { Errors } from "@aicubes/shared";
import type { Deps } from "../config";

export interface FoundApiKey {
  key: ApiKeyRow;
  /** **實際生效**的 scopes：票帶的與金鑰目前的交集（金鑰收窄時票跟著失效）。 */
  scopes: string[];
  via: "device" | "token" | "pairing";
  /** 這張票是哪一台裝置（只有 `via: "device"` 有）。 */
  device?: DeviceRow;
}

/** 長得像 JWT（三段、不是 `sk_live_` 開頭）。只是**形狀**判斷，真假仍要驗簽章。 */
export function looksLikeToken(plain: string): boolean {
  return !plain.startsWith("sk_live_") && plain.split(".").length === 3;
}

/** 這串是不是「我們真的簽過的存取權杖」（形狀對不夠，簽章、`aud`、期限都要對）。 */
export async function isRealAccessToken(deps: Deps, plain: string): Promise<boolean> {
  if (!looksLikeToken(plain)) return false;
  try {
    await verifyAccessToken(deps.store, plain);
    return true;
  } catch {
    return false;
  }
}

/**
 * 只認**根金鑰**：配對申請用（那是 api key 唯一還能做的事）。
 *
 * 配對之後它就不再是憑證了 —— 這條函式只有 `/v1/device/pair` 會呼叫。
 */
export async function findPairingKey(deps: Deps, plain: string): Promise<FoundApiKey | null> {
  if (!plain.startsWith("sk_live_")) return null;
  const key = await authenticateApiKey(deps.store, plain, deps.config.apiKeyPepper);
  if (!key) return null;
  return { key, scopes: key.scopes.split(",").filter(Boolean), via: "pairing" };
}

/** 驗一張裝置憑證，並回查「這台裝置還核准著嗎、這把金鑰還有效嗎」。 */
export async function findDeviceCredential(
  deps: Deps,
  plain: string,
): Promise<FoundApiKey | null> {
  if (!looksLikeToken(plain)) return null;
  let claims: Awaited<ReturnType<typeof verifyDeviceToken>>;
  try {
    claims = await verifyDeviceToken(deps.store, plain);
  } catch {
    return null;
  }
  // 簽章對不代表現在還能用：撤銷是即時的，所以每次都要回頭看那兩列。
  const device = await getDeviceById(deps.store, claims.deviceId);
  if (!device || device.status !== "approved") return null;
  if (device.api_key_id !== claims.apiKeyId) return null;
  const row = await deps.store.get<ApiKeyRow>("SELECT * FROM api_keys WHERE id = ?", claims.apiKeyId);
  if (!row || row.revoked_at) return null;
  if (row.expires_at && row.expires_at <= Date.now()) return null;
  const live = new Set(row.scopes.split(",").filter(Boolean));
  const scopes = claims.scopes.filter((scope) => live.has(scope));
  await deps.store.run("UPDATE api_keys SET last_used_at = ? WHERE id = ?", Date.now(), row.id);
  await touchDevice(deps.store, device.id, null);
  return { key: row, scopes, via: "device", device };
}

export async function findApiKey(deps: Deps, plain: string): Promise<FoundApiKey | null> {
  const device = await findDeviceCredential(deps, plain);
  if (device) return device;
  if (!looksLikeToken(plain)) return null;

  let claims: Awaited<ReturnType<typeof verifyAccessToken>>;
  try {
    claims = await verifyAccessToken(deps.store, plain);
  } catch {
    return null;
  }
  // 權杖本身有效，但**金鑰才是身分**：撤銷／到期後，先前列出的票一併失效。
  const row = await deps.store.get<ApiKeyRow>("SELECT * FROM api_keys WHERE id = ?", claims.sub);
  if (!row || row.revoked_at) return null;
  if (row.expires_at && row.expires_at <= Date.now()) return null;
  const rootScopes = new Set(row.scopes.split(",").filter(Boolean));
  const scopes = claims.scopes.filter((scope) => rootScopes.has(scope));
  await deps.store.run("UPDATE api_keys SET last_used_at = ? WHERE id = ?", Date.now(), row.id);
  return { key: row, scopes, via: "token" };
}

/**
 * 權杖**永遠拿不到**的 scope：`slots:invoke`。
 *
 * 原因不是「權限太大」，是**這張票會去哪裡**：權杖是發給瀏覽器／手機的短期
 * 憑證，插槽是資料門。資料屬於這台機器人，入口只認留在後端的裝置憑證 ——
 * 讓票也能碰資料，那張 15 分鐘的票就等於一份可以外流的全資料授權。
 *
 * 附帶的好處正好是使用者要的：短期權杖只夠聊天，碰不到資料。
 */
export const TOKEN_FORBIDDEN_SCOPES: readonly string[] = ["slots:invoke"];

/** 換票時沒指定 scopes 的預設範圍：裝置憑證的全部，**扣掉權杖永遠拿不到的那些**。 */
export function defaultTokenScopes(root: string[]): string[] {
  return root.filter((scope) => !TOKEN_FORBIDDEN_SCOPES.includes(scope));
}

/**
 * 換票：裝置憑證 → 短期權杖。
 *
 * 這裡只做「這張票能不能發」的判斷（不是插槽資料門、scopes 是子集），
 * 簽發與時長收斂交給 kernel（`signAccessToken()`），路由再把結果包成回應。
 */
export function assertScopesWithin(root: string[], requested: string[]): void {
  const forbidden = requested.filter((scope) => TOKEN_FORBIDDEN_SCOPES.includes(scope));
  if (forbidden.length > 0) throw Errors.tokenCannotInvokeSlots();
  const allowed = new Set(root);
  const denied = requested.filter((scope) => !allowed.has(scope));
  if (denied.length > 0) throw Errors.forbidden(`這把 API Key 沒有 ${denied.join(", ")} 權限`);
}
