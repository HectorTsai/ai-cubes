/**
 * 裝置配對（平台 v8.63）：一台機器人最多**一個**已核准的裝置。
 *
 * ## 為什麼要有這張表
 *
 * 機器人 API Key 是**永久、靜態、寫在 repo 裡**的憑證。只存 hash 擋得住
 * 「從資料庫撈明文」，擋不住「開發者把它 commit 進公開 repo」。
 *
 * 這一層把憑證換成**平台簽的一張票**：App 在配對時交出自己的 api key 與
 * 一組配對碼，擁有者輸入同一組碼（＝他看得到那台機器的 log）之後，平台簽一張
 * 「這把金鑰、這台裝置」的 JWT 給它。之後 api key 退化成**識別碼**：只能再送
 * 一次配對申請，光有它打不開任何入口。
 *
 * ## 配對的順序（2026-12-11 定案）
 *
 * 1. 擁有者在 `/admin/keys` 按「開始配對」→ 開 10 分鐘窗口
 * 2. App 送出 `{ api_key, name, code }` → 一筆 `pending`（配對碼只存 hash）
 * 3. 擁有者把 App log 上那 6 位數打進頁面 → 核准那一筆，其他 pending 作廢
 * 4. App 輪詢同一支端點 → 這次回一張簽章（`token_issued_at` 記著，只發一次）
 *
 * **核准永遠走瀏覽器 session**：那是小偷唯一沒有的東西。所以就算他拿到 api key、
 * 也在窗口內註冊成功，他也只能得到一筆 pending —— 沒有簽章、呼叫不了任何入口。
 *
 * ## 為什麼配對碼是「人眼核對」而不是「安全邊界」
 *
 * 6 位數只有一百萬種，真正擋住小偷的是「擁有者要看得到那台機器的 log」與
 * 「核准要按瀏覽器」。碼的作用是**分辨哪一筆是自己的**：名字可以從 repo 猜，
 * 碼不行（它是 App 每次啟動現產的）。
 */
import { createHash } from "node:crypto";
import { newId } from "@aicubes/shared";
import type { PlatformStore } from "./platform-store";
import { getSetting, setSetting } from "./settings";

export type DeviceStatus = "pending" | "approved" | "revoked";

export interface DeviceRow {
  id: string;
  name: string;
  api_key_id: string;
  code_hash: string;
  status: DeviceStatus;
  created_at: number;
  approved_at: number | null;
  revoked_at: number | null;
  token_issued_at: number | null;
  last_seen_at: number | null;
  last_seen_ip: string | null;
}

/** 給畫面用的形狀（camelCase；配對碼的 hash 不出去）。 */
export interface DeviceView {
  id: string;
  name: string;
  status: DeviceStatus;
  createdAt: number;
  approvedAt: number | null;
  revokedAt: number | null;
  /** 簽章發出去的時間；有值＝App 手上那張票已經存在。 */
  tokenIssuedAt: number | null;
  lastSeenAt: number | null;
  lastSeenIp: string | null;
}

/** 配對窗口：10 分鐘。夠你部署一次，不夠讓待核准清單被灌爆。 */
export const PAIRING_WINDOW_MS = 10 * 60_000;
/** 同時最多 5 筆待核准；超過就要求先處理，不讓公開註冊變成垃圾桶。 */
export const PENDING_DEVICE_LIMIT = 5;
/** 待核准 24 小時沒人理就作廢（小偷亂送的會自己消失）。 */
export const PENDING_DEVICE_TTL_MS = 24 * 60 * 60_000;
/** 配對碼位數。6 位＝一百萬種，配上「只有瀏覽器能核准」就夠了。 */
export const PAIRING_CODE_LENGTH = 6;

const PAIRING_WINDOW_KEY = "pairing.open_until";

/**
 * 把使用者／App 送來的配對碼收成 `"123456"`；不是 6 位數字就回 `null`。
 *
 * 收窄成純數字是為了讓「log 上那串」與「表單上打的」一定對得上 ——
 * 空白、連字號、全形數字都當成同一個碼。
 */
export function normalizePairingCode(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const digits = input.replace(/[^0-9]/g, "");
  if (digits.length !== PAIRING_CODE_LENGTH) return null;
  return digits;
}

/**
 * 配對碼的 hash。
 *
 * 它**不是密碼**（只有一百萬種），存 hash 只是不想讓資料庫裡的東西直接寫進
 * 申請表單就能核准。真正的門是「核准要登入」與「App 現產」。
 */
export function hashPairingCode(code: string): string {
  return createHash("sha256").update(`aicubes.pairing:${code}`, "utf8").digest("hex");
}

function toView(row: DeviceRow): DeviceView {
  return {
    id: row.id,
    name: row.name,
    status: row.status,
    createdAt: row.created_at,
    approvedAt: row.approved_at,
    revokedAt: row.revoked_at,
    tokenIssuedAt: row.token_issued_at,
    lastSeenAt: row.last_seen_at,
    lastSeenIp: row.last_seen_ip,
  };
}

/** 配對窗口現在開著嗎（開著＝可以送新的裝置申請）。 */
export async function pairingWindow(store: PlatformStore): Promise<{
  open: boolean;
  until: number | null;
}> {
  const until = await getSetting<number>(store, PAIRING_WINDOW_KEY, 0);
  if (!until || until <= Date.now()) return { open: false, until: null };
  return { open: true, until };
}

export async function openPairingWindow(
  store: PlatformStore,
  ms: number = PAIRING_WINDOW_MS,
): Promise<number> {
  const until = Date.now() + ms;
  await setSetting(store, PAIRING_WINDOW_KEY, until);
  return until;
}

export async function closePairingWindow(store: PlatformStore): Promise<void> {
  await setSetting(store, PAIRING_WINDOW_KEY, 0);
}

/** 全部裝置（含已撤銷）：畫面要看得到「上次配對的是誰」。 */
export async function listDevices(store: PlatformStore): Promise<DeviceView[]> {
  const rows = await store.all<DeviceRow>(
    "SELECT * FROM devices ORDER BY created_at DESC LIMIT 20",
  );
  return rows.map(toView);
}

/** 現在已核准的裝置（沒有＝還沒配對）。 */
export function getApprovedDevice(store: PlatformStore): Promise<DeviceRow | null> {
  return store.get<DeviceRow>(
    "SELECT * FROM devices WHERE status = 'approved' ORDER BY approved_at DESC LIMIT 1",
  );
}

/** 這把金鑰的裝置（不管狀態；一台機器人一條）。 */
export function getDeviceByApiKey(
  store: PlatformStore,
  apiKeyId: string,
): Promise<DeviceRow | null> {
  return store.get<DeviceRow>(
    "SELECT * FROM devices WHERE api_key_id = ? ORDER BY created_at DESC LIMIT 1",
    apiKeyId,
  );
}

export function getDeviceById(store: PlatformStore, id: string): Promise<DeviceRow | null> {
  return store.get<DeviceRow>("SELECT * FROM devices WHERE id = ?", id);
}

/**
 * 送出一筆裝置申請。**由呼叫端先確認窗口開著、而且沒有已核准裝置** ——
 * 這裡只負責「不重複插入」與「清掉過期的 pending」。
 *
 * 重送同一組碼＝輪詢，回原本那一筆（`created: false`）；換了碼就是重來一次，
 * 舊的 pending 直接作廢 —— 那筆的碼再也沒人會輸入。
 */
export async function registerDevice(
  store: PlatformStore,
  input: { name: string; apiKeyId: string; code: string },
): Promise<{ row: DeviceRow; created: boolean }> {
  await prunePendingDevices(store);
  const name = input.name.trim();
  const codeHash = hashPairingCode(input.code);
  const existing = await getDeviceByApiKey(store, input.apiKeyId);
  if (existing && existing.status === "pending" && existing.code_hash === codeHash) {
    await store.run("UPDATE devices SET name = ? WHERE id = ?", name, existing.id);
    return { row: { ...existing, name }, created: false };
  }
  const now = Date.now();
  await store.run(
    "UPDATE devices SET status = 'revoked', revoked_at = ? WHERE api_key_id = ? AND status = 'pending'",
    now,
    input.apiKeyId,
  );
  const row: DeviceRow = {
    id: newId("dev"),
    name,
    api_key_id: input.apiKeyId,
    code_hash: codeHash,
    status: "pending",
    created_at: now,
    approved_at: null,
    revoked_at: null,
    token_issued_at: null,
    last_seen_at: null,
    last_seen_ip: null,
  };
  await store.run(
    `INSERT INTO devices
      (id, name, api_key_id, code_hash, status, created_at, approved_at, revoked_at,
       token_issued_at, last_seen_at, last_seen_ip)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    row.id,
    row.name,
    row.api_key_id,
    row.code_hash,
    row.status,
    row.created_at,
    row.approved_at,
    row.revoked_at,
    row.token_issued_at,
    row.last_seen_at,
    row.last_seen_ip,
  );
  return { row, created: true };
}

/**
 * 依配對碼核准一筆申請（擁有者在 `/admin/keys` 打的那 6 位數就是它）。
 *
 * 核准的同時把**其他待核准的通通作廢**：一台機器人只有一個裝置，留著那些
 * pending 只會讓下一次配對時畫面多幾筆不知道是什麼的東西。
 */
export async function approveDeviceByCode(
  store: PlatformStore,
  code: string,
): Promise<DeviceRow | null> {
  const row = await store.get<DeviceRow>(
    "SELECT * FROM devices WHERE status = 'pending' AND code_hash = ? ORDER BY created_at DESC LIMIT 1",
    hashPairingCode(code),
  );
  if (!row) return null;
  const now = Date.now();
  await store.run(
    "UPDATE devices SET status = 'revoked', revoked_at = ? WHERE status = 'pending' AND id <> ?",
    now,
    row.id,
  );
  await store.run(
    "UPDATE devices SET status = 'approved', approved_at = ? WHERE id = ?",
    now,
    row.id,
  );
  return { ...row, status: "approved", approved_at: now };
}

/** 簽章發出去之後記一筆：**只發一次**，弄丟了就解除配對重來。 */
export async function markDeviceTokenIssued(store: PlatformStore, id: string): Promise<void> {
  await store.run("UPDATE devices SET token_issued_at = ? WHERE id = ?", Date.now(), id);
}

/** 撤銷一個裝置（解除配對）。api key 不動 —— 它只是識別碼。 */
export async function revokeDevice(store: PlatformStore, id: string): Promise<boolean> {
  const row = await store.get<DeviceRow>("SELECT * FROM devices WHERE id = ?", id);
  if (!row || row.status === "revoked") return false;
  await store.run(
    "UPDATE devices SET status = 'revoked', revoked_at = ? WHERE id = ?",
    Date.now(),
    id,
  );
  return true;
}

/**
 * 清掉過期／過量的待核准申請。
 *
 * 註冊端點是**公開**的（窗口開著時誰都能送一筆），所以一定要有上限：
 * 沒人理的一筆會在 24 小時後自己消失，留下來的也最多 5 筆。
 */
export async function prunePendingDevices(store: PlatformStore): Promise<number> {
  const now = Date.now();
  await store.run(
    "UPDATE devices SET status = 'revoked', revoked_at = ? WHERE status = 'pending' AND created_at <= ?",
    now,
    now - PENDING_DEVICE_TTL_MS,
  );
  const pending = await store.all<{ id: string }>(
    "SELECT id FROM devices WHERE status = 'pending' ORDER BY created_at DESC",
  );
  const excess = pending.slice(PENDING_DEVICE_LIMIT);
  for (const row of excess) {
    await store.run(
      "UPDATE devices SET status = 'revoked', revoked_at = ? WHERE id = ?",
      now,
      row.id,
    );
  }
  return excess.length;
}

export async function pendingDeviceCount(store: PlatformStore): Promise<number> {
  const row = await store.get<{ n: number }>(
    "SELECT COUNT(*) AS n FROM devices WHERE status = 'pending'",
  );
  return Number(row?.n ?? 0);
}

/** 記一筆「這台裝置最近從哪裡來」（每次帶簽章呼叫時更新）。 */
export async function touchDevice(
  store: PlatformStore,
  id: string,
  ip: string | null,
): Promise<void> {
  await store.run(
    // `ip` 給 `null` 時只更新時間，不要把先前記到的來源蓋掉。
    "UPDATE devices SET last_seen_at = ?, last_seen_ip = COALESCE(?, last_seen_ip) WHERE id = ?",
    Date.now(),
    ip,
    id,
  );
}
