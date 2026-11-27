/**
 * 下線的門（`downstream` 插槽）：**誰能來我這裡拿貨**（規格 §4〈下線的門〉）。
 *
 * ## 兩個插槽，不要合併
 *
 * | | 管什麼 | 插槽 | 綁什麼 |
 * | --- | --- | --- | --- |
 * | **門** | 誰能進來、准用什麼 | `downstream` | 一顆 `downstream-cube`（`authorize`） |
 * | **貨** | 進來看到什麼 | `marketplace` | 一顆 `marketplace-cube`（`listCubes`／`fetchCube`） |
 *
 * 合併成一個的話，「要不要收下線」就會變成市集插槽的副作用：換一顆市集 Cube
 * 等於偷偷改了門禁。分開之後四種組合都合法，畫面要各自講清楚缺哪一邊。
 *
 * ## 三層責任，各自有它的真相
 *
 * 1. **名冊在平台**（`downlines` 表）：誰是下線、憑據哪時發的、撤銷了沒。
 *    換一顆 Cube 不該把名冊換掉。
 * 2. **政策在 Cube**（`authorize(peer)`）：放不放行、給哪些範圍。換一顆就是換政策。
 * 3. **憑據驗證在這裡**：HMAC ＋ 平台主金鑰的 pepper（`authenticateDownline`）。
 *    Cube 拿不到那支金鑰，所以它驗不動 —— 也**不該**驗（見 `downlines.ts`）。
 *
 * 平台驗完憑據 → 把 peer 交給 Cube → Cube 回 grant 或 `null`。三次失敗分成三種
 * 回應，因為要修的地方不一樣：門沒綁（403，管理員去綁）、憑據不對（401，對方
 * 去申請／管理員去看名冊）、門不放行（401，兩邊都可能要改）。
 *
 * ## 狀態快取
 *
 * 跟 `upline.ts` 同一個理由：`layout()` 畫選單時不能非同步，所以留一份模組內
 * 快取（開機與 `/downline` 各刷新一次）。**真相只有一個**：插槽綁定，這裡只是快照。
 */
import {
  authenticateDownline,
  downlineScopes,
  resolveSlotDetail,
} from "@aicubes/kernel";
import { Errors } from "@aicubes/shared";
import type { DownstreamGrant, DownstreamPeer } from "@aicubes/shared";
import { getSetting, setSetting } from "@aicubes/kernel";
import { PLATFORM_SETTING_KEYS } from "@aicubes/shared";
import { writeAudit } from "@aicubes/kernel";
import type { Deps } from "../config";
import { loadSlotCube } from "./slot-cube";

/** 插槽 key。與 `cubes/resources/official/slot.downstream.json` 的 `key` 必須一致。 */
export const DOWNSTREAM_SLOT = "downstream";

export interface DownstreamState {
  /** 門綁的是哪一顆 Cube（`null`＝沒綁，這台不收下線）。 */
  cubeId: string | null;
  /** 那一份安裝的 id。 */
  installationId: string | null;
  version: string | null;
  name: string | null;
}

const EMPTY: DownstreamState = { cubeId: null, installationId: null, version: null, name: null };

let cached: DownstreamState = { ...EMPTY };

/** 目前生效的門的狀態。`layout()` 畫選單用它，所以不能是非同步。 */
export function currentDownstream(): DownstreamState {
  return cached;
}

/** 這台有沒有開放收下線：`downstream` 插槽解析得到安裝。 */
export function downstreamReady(state: DownstreamState = cached): boolean {
  return state.cubeId !== null;
}

/** 從插槽綁定讀出狀態（開機與 `/downline` 各呼叫一次）。 */
export async function loadDownstreamState(deps: Deps): Promise<DownstreamState> {
  const detail = await resolveSlotDetail(
    deps.store,
    DOWNSTREAM_SLOT,
  );
  const installation = detail.installation;
  cached = installation
    ? {
        cubeId: installation.version.cubeId,
        installationId: installation.id,
        version: installation.version.version,
        name: installation.version.name ?? installation.version.cubeId,
      }
    : { ...EMPTY };
  return cached;
}

/** 測試用：直接換掉快取（`loadDownstreamState()` 之外唯一會寫 `cached` 的地方）。 */
export function applyDownstreamState(next: DownstreamState): void {
  cached = next;
}

export function resetDownstreamStateForTests(): void {
  cached = { ...EMPTY };
}

/** `Authorization: Bearer <憑據>` → 憑據。沒有就是空字串（由呼叫端決定怎麼講）。 */
function bearerToken(authorization: string | undefined): string {
  const raw = String(authorization ?? "").trim();
  if (!raw) return "";
  const match = /^Bearer\s+(.+)$/i.exec(raw);
  return match ? match[1].trim() : "";
}

/** 一次開門的結果。**用完一定要 `close()`**（門是插槽 Cube，每次都是新實例）。 */
export interface OpenedDownstream {
  /** 平台驗過憑據之後認定的那一台下線。 */
  peer: DownstreamPeer;
  /** 門核准的結果（`scopes` 已經是門收窄過的）。 */
  grant: DownstreamGrant;
  close(): Promise<void>;
}

/**
 * 開門：驗憑據、問政策、回傳這次准許什麼。
 *
 * 三種錯誤刻意分開（呼叫端不必再判斷）：
 * - `downstream.closed`（403）：門沒綁 —— 管理員去「下線插槽」綁一顆。
 * - `downstream.denied`（401）：沒帶憑據／憑據失效／門不放行 —— 對方去申請，
 *   或管理員檢查名冊與那顆 Cube 的白名單。
 * - `downstream.not_access`／`downstream.bad_response`（502）：門本身有問題。
 */
export async function openDownstream(
  deps: Deps,
  authorization: string | undefined,
): Promise<OpenedDownstream> {
  const handle = await loadSlotCube(deps, DOWNSTREAM_SLOT);
  if (!handle) {
    throw Errors.downstreamClosed(
      "這台沒有開放收下線：`downstream` 插槽還沒綁定（管理員可在「下線插槽」綁一顆下線 Cube）",
    );
  }

  const instance = handle.instance as Record<string, unknown>;
  const authorize = instance.authorize;
  if (typeof authorize !== "function") {
    await handle.close();
    throw Errors.downstreamNotAccess(`${handle.cubeId}@${handle.version}`);
  }

  const token = bearerToken(authorization);
  if (!token) {
    await handle.close();
    throw Errors.downstreamDenied(
      "沒有帶下線憑據：要帶 `Authorization: Bearer dl_live_…`（憑據由這台上線的管理員在「下線」頁發給你）",
    );
  }

  // 名冊在**平台**的庫（`deps.store` 在沒有 session 的請求＝系統工作區）。
  // pepper 與 API Key 共用同一支子金鑰：都是「平台認得的憑據」，只是前綴不同。
  const row = await authenticateDownline(deps.store, token, deps.config.apiKeyPepper);
  if (!row) {
    await handle.close();
    throw Errors.downstreamDenied();
  }

  const peer: DownstreamPeer = {
    id: row.id,
    label: row.label,
    scopes: downlineScopes(row),
  };

  let decided: unknown;
  try {
    decided = await (authorize as (peer: DownstreamPeer) => Promise<unknown>).call(instance, peer);
  } catch (cause) {
    // 門自己壞了：502，不是「拒絕」。對方沒有東西可以修，管理員才有。
    await handle.close();
    throw Errors.downstreamBadResponse(
      `下線插槽的 ${handle.cubeId}@${handle.version} 檢查憑據時失敗：${(cause as Error).message}`,
    );
  }

  if (decided === null || decided === undefined) {
    await handle.close();
    throw Errors.downstreamDenied(
      `這台上線不同意「${row.label}」連進來（下線插槽的 ${handle.cubeId} 不放行）`,
    );
  }

  const grant = decided as { peerId?: unknown; label?: unknown; scopes?: unknown };
  if (typeof grant !== "object" || !Array.isArray(grant.scopes)) {
    await handle.close();
    throw Errors.downstreamBadResponse(
      `下線插槽的 ${handle.cubeId} 回的不是授權結果（要 { peerId, scopes: [] } 或 null）`,
    );
  }

  return {
    peer,
    grant: {
      peerId: typeof grant.peerId === "string" && grant.peerId ? grant.peerId : row.id,
      label: typeof grant.label === "string" && grant.label ? grant.label : row.label,
      scopes: grant.scopes.map((scope) => String(scope)),
    },
    close: () => handle.close(),
  };
}

/** 下線申請的審查方式（單節點規格 §4〈審查方式〉）。 */
export type DownlineReview = "manual" | "auto";

/** 目前用哪一種；沒設過就是 `manual`（安全的那一種）。 */
export async function currentDownlineReview(deps: Deps): Promise<DownlineReview> {
  const value = await getSetting<string>(deps.store, PLATFORM_SETTING_KEYS.downlineReview, "manual");
  return value === "auto" ? "auto" : "manual";
}

/** 切換審查方式。切回 `manual` **不會**撤銷先前自動核准的那幾台（規格 §4）。 */
export async function saveDownlineReview(deps: Deps, review: DownlineReview): Promise<void> {
  await setSetting(deps.store, PLATFORM_SETTING_KEYS.downlineReview, review);
  await writeAudit(deps.store, {
    actorType: "user",
    action: "downstream.review",
    result: "ok",
    detail: { status: review },
  });
}
