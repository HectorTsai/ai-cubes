/**
 * 上線（`upline` 插槽）：入向的貨從哪裡來（規格 §4〈進貨只有一個來源：上線〉）。
 *
 * **上線不是平台內建的一條 HTTP client，而是一個插槽。** 使用者定案（2026-11-28）：
 * 「依照萬物皆 cube，我們不應該把上線硬編碼，應該要一個上線 slot + cube；這樣未來
 * 上線不一定要走 HTTP，或許也可以有走 FTP 的上線 cube，或其他……無限擴充。」
 *
 * 所以平台這一層只認識**契約**：上線綁的那顆 Cube 要提供 `marketplace.registry`
 * v1.0（`listCubes()`／`fetchCube()`／`fetchCubeVersion?()`／`fetchIcon?()`），
 * 也就是任何一顆市集 Cube 都能當上線 —— 官方那顆 HTTP 上線、未來一顆 FTP 的、
 * 甚至 `official.marketplace.local` 指到一個目錄（＝USB 上線）。誰、怎麼搬檔案，
 * 全部在 Cube 裡，平台不必改版。
 *
 * 為什麼狀態（有沒有上線）要留在這個模組：
 * `layout()` 畫左側選單時不能非同步，所以留一份模組內快取，開機與 `/marketplace`
 * 路由各刷新一次（跟 `platform-settings.ts` 同一個做法）。**真相只有一個**：
 * 插槽綁定（`bindings` ＋ `cube_installations`），這裡只是它的快照。
 *
 * 「上線認證過我」不再是平台的判斷：那是上線那台機器人的事，它會回 401／403 或
 * 一份空的清單，由那顆 Cube 把錯誤帶上來。平台沒有東西可以「認證」，硬要存一個
 * `upline.certified_at` 只會變成第二份真相。
 */
import { UPLINE_SLOTS, getInstallationSecret, resolveSlotDetail } from "@aicubes/kernel";
import type { PlatformStore } from "@aicubes/kernel";
import type { Deps } from "../config";
import { loadSlotCube } from "./slot-cube";

/** 插槽 key。與 `cubes/resources/official/slot.upline.json` 的 `key` 必須一致。 */
export const UPLINE_SLOT = "upline";

/** 上線憑據放的金鑰名（那顆上線 Cube 讀它來帶 `Authorization: Bearer`）。 */
export const UPLINE_TOKEN_KEY = "UPLINE_TOKEN";

/** 這台送出去的申請（一列，`upline_applications`）。 */
export interface UplineApplicationSummary {
  id: string;
  status: string;
  label: string;
  createdAt: number;
  checkedAt: number | null;
  decidedAt: number | null;
}

export interface UplineState {
  /** 上線綁的是哪一顆 Cube（`null`＝沒綁，這台沒有上線）。 */
  cubeId: string | null;
  /** 那一份安裝的 id（跟出向的 `marketplace` 比「是不是同一顆」，避免來源自環）。 */
  installationId: string | null;
  /** 綁定中的版本。 */
  version: string | null;
  /** 那顆 Cube 的中文名（畫面用；取不到就退回 `cubeId`）。 */
  name: string | null;
  /**
   * 這顆上線 Cube 支援**申請**嗎（manifest 有沒有宣告 `marketplace.application`）。
   *
   * 不支援的（純靜態目錄、FTP 上線）就維持 v1.0 的行為：綁了就有市集，
   * 憑據由對方管理員直接發、貼進 `UPLINE_TOKEN`。
   */
  canApply: boolean;
  /** 送出去的申請（`null`＝還沒申請過）。 */
  application: UplineApplicationSummary | null;
  /** 這個安裝有沒有 `UPLINE_TOKEN`（申請核准後由平台寫入，也可以是使用者自己貼的）。 */
  hasToken: boolean;
  /**
   * 上線宣告它提供哪幾顆核心插槽（`/.well-known/aicubes` 的 `upline.provides`）。
   *
   * 只有 `ai`／`agent`／`systemone` 會走上線（`UPLINE_SLOTS`）：本機沒綁的那幾顆
   * 就靠這一份清單解析成 `source: "upline"`（單節點規格 v0.16）。
   */
  provides: string[];
}

const EMPTY: UplineState = {
  cubeId: null,
  installationId: null,
  version: null,
  name: null,
  canApply: false,
  application: null,
  hasToken: false,
  provides: [],
};

let cached: UplineState = { ...EMPTY };

/** 目前生效的上線狀態。`layout()` 畫選單用它，所以不能是非同步。 */
export function currentUpline(): UplineState {
  return cached;
}

/**
 * 這台有沒有上線：`upline` 插槽解析得到安裝。
 *
 * 只看「有沒有綁」，不看「那顆 Cube 現在連不連得上」—— 連不上是執行期的錯，
 * 要在點進去之後才看得到；選單不該因為對方暫時關機就整項消失。
 */
export function uplineReady(state: UplineState = cached): boolean {
  return state.cubeId !== null;
}

/** 申請能力（`marketplace.application` v1.0）：上線 Cube 自己宣告，平台不猜。 */
export const UPLINE_APPLICATION_CAPABILITY = "marketplace.application";

/**
 * 左側選單的「市集」要不要出現（規格 §4〈申請制〉）。
 *
 * 三種情況：
 *
 * 1. **沒綁上線** → 不出現（沒有來源，點進去什麼都沒有）。
 * 2. **上線 Cube 不支援申請**（靜態目錄、FTP…）→ 出現。這種上線沒有「同意」
 *    這件事，憑據就是對方管理員發的；綁了就是要用。
 * 3. **支援申請** → 只有**同意**之後才出現。未決定、被拒絕、被撤銷都不給入口：
 *    進去只會看到 401，而對方根本還沒被允許拿貨。
 *
 * 例外：有申請紀錄但**沒有** `UPLINE_TOKEN`、而使用者是自己在設定頁貼了一支
 * 手發的憑據（v1.0 的做法）—— 那種情況不會有申請紀錄，走的是「沒有申請紀錄
 * 但有金鑰」那一格。
 */
export function marketplaceMenuVisible(state: UplineState = cached): boolean {
  if (!uplineReady(state)) return false;
  if (!state.canApply) return true;
  if (state.application) return state.application.status === "approved";
  // 沒有申請紀錄：只有「已經有金鑰」（使用者自己貼的）才算通了。
  return state.hasToken;
}

/** 讀這台送出去的申請（畫選單用，所以不能是非同步）。 */
async function readApplication(store: PlatformStore): Promise<UplineApplicationSummary | null> {
  const row = await store.get<{
    id: string;
    status: string;
    label: string;
    created_at: number;
    checked_at: number | null;
    decided_at: number | null;
  }>(
    `SELECT id, status, label, created_at, checked_at, decided_at
       FROM upline_applications WHERE slot = 'upline' ORDER BY created_at DESC LIMIT 1`,
  );
  return row
    ? {
        id: row.id,
        status: row.status,
        label: row.label,
        createdAt: row.created_at,
        checkedAt: row.checked_at,
        decidedAt: row.decided_at,
      }
    : null;
}

/**
 * 從插槽綁定讀出上線狀態（開機與 `/marketplace` 各呼叫一次）。
 *
 * 走 `resolveSlotDetail()` 而不是直接看 `bindings`：解析包含「明確留白（`none`）」
 * 與「上線繼承」兩種情況，自己再寫一套判斷遲早會跟綁定頁不一致。
 */
export async function loadUplineState(deps: Deps): Promise<UplineState> {
  const detail = await resolveSlotDetail(
    deps.store,
    UPLINE_SLOT,
  );
  const installation = detail.installation;
  cached = installation
    ? {
        cubeId: installation.version.cubeId,
        installationId: installation.id,
        version: installation.version.version,
        name: installation.version.name ?? installation.version.cubeId,
        canApply: (installation.version.manifest.provides ?? []).some(
          (item) => item.capability === UPLINE_APPLICATION_CAPABILITY,
        ),
        application: await readApplication(deps.store),
        hasToken: Boolean(
          await getInstallationSecret(deps.store, installation.id, UPLINE_TOKEN_KEY),
        ),
        provides: await readUplineProvides(deps),
      }
    : { ...EMPTY };
  return cached;
}

/**
 * 問那顆上線 Cube「你能給我哪幾顆核心插槽」。
 *
 * 走 `describe()`（那顆 Cube 的自我介紹，HTTP 上線會去讀上線的
 * `/.well-known/aicubes`）；問不到、格式不對、或那顆 Cube 壞了一律回空陣列
 * —— 上線斷線是降級，不是讓整個平台起不來（規格 §5.5）。
 */
async function readUplineProvides(deps: Deps): Promise<string[]> {
  try {
    const handle = await loadSlotCube(deps, UPLINE_SLOT);
    const instance = handle?.instance as
      | { describe?: () => Promise<Record<string, unknown>> }
      | undefined;
    const info = await instance?.describe?.();
    const upline = info && typeof info === "object" ? (info.upline as { provides?: unknown }) : null;
    const list = Array.isArray(upline?.provides) ? upline.provides.map(String) : [];
    return list.filter((slot) => UPLINE_SLOTS.includes(slot));
  } catch {
    return [];
  }
}

/** 測試用：直接換掉快取（`loadUplineState()` 之外唯一會寫 `cached` 的地方）。 */
export function applyUplineState(next: UplineState): void {
  cached = next;
}

/** 測試與換庫後重置（不要讓上一個資料庫的上線留在記憶體裡）。 */
export function resetUplineStateForTests(): void {
  cached = { ...EMPTY };
}
