/**
 * 下線端的**申請流程**：我向上線申請、等它同意、把憑據收好（規格 §4〈申請制〉）。
 *
 * ## 三件東西各在哪
 *
 * | 東西 | 放哪 | 為什麼 |
 * | --- | --- | --- |
 * | 申請狀態（未決定／同意／拒絕／撤銷） | `upline_applications`（平台庫） | 選單同步畫，不能在畫選單時去問上線 |
 * | **我的 RSA 私鑰** | 同一張表，`masterKey` 加密 | 上線只會把憑據用我的公鑰加密；私鑰永遠不出門 |
 * | 上線的簽章公鑰 | 同一張表（申請時釘住） | 上線推結論過來時要驗簽章 |
 * | 憑據本身 | 安裝金鑰 `UPLINE_TOKEN`（加密） | 上線 Cube 讀它帶 `Authorization` |
 *
 * ## 兩條路，同一份真相
 *
 * 1. **上線推**（`POST /api/upline/decision`）：管理員一按同意就到，但上線不一定
 *    進得來（NAT、防火牆、對方填的網址是內網）。
 * 2. **我來查**（定時器每分鐘 + 頁面上的「立即檢查」）：一定收得到，只是慢。
 *
 * 兩條路最後都走 `applyDecision()`：解封存 → 寫金鑰 → 更新狀態。重複收到不會出事
 * （同一段密文解出來的還是同一支憑據；狀態只往前走）。
 */
import {
  decryptSecret,
  deleteInstallationSecret,
  encryptSecret,
  generateDeviceKeyPair,
  getBinding,
  getInstallation,
  getInstallationSecret,
  openWithPrivateKey,
  publicKeyFingerprint,
  publicPemFromPrivate,
  upsertInstallationSecret,
  verifyDownlineDecision,
  writeAudit,
  type DownlineDecisionClaims,
} from "@aicubes/kernel";
import { AppError, Errors, randomToken } from "@aicubes/shared";
import type { PlatformStore } from "@aicubes/kernel";
import type { Deps } from "../config";
import { currentPlatformSettings } from "./platform-settings";
import { loadSlotCube } from "./slot-cube";
import { loadUplineState, UPLINE_SLOT, UPLINE_TOKEN_KEY } from "./upline";

/** 申請那一列（含密文與私鑰；只有這個模組會碰它們）。 */
export interface UplineApplicationRow {
  id: string;
  slot: string;
  base_url: string;
  label: string;
  status: string;
  private_key_enc: string;
  upline_public_pem: string;
  created_at: number;
  checked_at: number | null;
  decided_at: number | null;
}

/** 兩次自動查詢之間至少隔這麼久（頁面順便查時不要每按一次就問一次上線）。 */
export const CHECK_THROTTLE_MS = 5_000;

/**
 * 已經**同意**之後，多久確認一次「有沒有被撤銷」。
 *
 * 同意的狀態不會再變回未決定，但它可能在對方那一台被撤銷 —— 那時要收起「市集」
 * 選單。每分鐘去問一次對雙方都是白工，五分鐘足夠：撤銷不是秒級的事。
 */
export const REVOKE_CHECK_MS = 5 * 60_000;

export function readUplineApplicationRow(store: PlatformStore): Promise<UplineApplicationRow | null> {
  return store.get<UplineApplicationRow>(
    "SELECT * FROM upline_applications WHERE slot = ? ORDER BY created_at DESC LIMIT 1",
    UPLINE_SLOT,
  );
}

/**
 * 兩把公鑰的指紋：給兩台的管理員用講的對一次（規格 §4〈申請制的信任邊界〉）。
 *
 * - `ownFingerprint`：這台為**這一筆**申請產生的 RSA 公鑰（送出去的那一把）。
 *   上線那一台的「下線」頁會顯示它收到的那一把的指紋，兩個要一樣。
 * - `uplineFingerprint`：申請時從 `/.well-known/aicubes` 取得並釘住的簽章公鑰。
 *   上線那一台的「下線」頁會顯示它自己那把的指紋，兩個要一樣。
 *
 * 對不上＝中間有人換過金鑰（TLS 被破的中間人可以同時換掉兩者之一），
 * 那就別讓憑據上線。指紋不是秘密，但**算不出來**（金鑰壞了、master key 換過）
 * 時回 `null`：畫面上少一行，不是讓整頁 500。
 */
export interface ApplicationKeyFingerprints {
  ownFingerprint: string | null;
  uplineFingerprint: string | null;
}

export async function readApplicationKeyFingerprints(
  deps: Deps,
): Promise<ApplicationKeyFingerprints | null> {
  const row = await readUplineApplicationRow(deps.store);
  if (!row) return null;
  let ownFingerprint: string | null = null;
  try {
    ownFingerprint = publicKeyFingerprint(
      publicPemFromPrivate(decryptSecret(row.private_key_enc, deps.config.masterKey)),
    );
  } catch {
    ownFingerprint = null;
  }
  let uplineFingerprint: string | null = null;
  try {
    uplineFingerprint = row.upline_public_pem ? publicKeyFingerprint(row.upline_public_pem) : null;
  } catch {
    uplineFingerprint = null;
  }
  return { ownFingerprint, uplineFingerprint };
}

/** 上線 Cube 有沒有實作申請（manifest 宣告的 `marketplace.application`）。 */
function cubeCanApply(manifest: { provides?: { capability: string }[] }): boolean {
  return (manifest.provides ?? []).some((item) => item.capability === "marketplace.application");
}

/**
 * 送出申請。**只在「上線插槽已綁、Cube 支援申請、設定填了網址」時**才可能成功。
 *
 * 每次申請都換一把新的金鑰對：舊的那把連同舊申請一起作廢（申請編號也換）。
 * 重用金鑰沒有好處 —— 它只用一次，而「每一次申請各自一把」讓撤銷與重送的界線
 * 非常清楚。
 */
export async function applyForUpline(
  deps: Deps,
  input: { label?: string; note?: string } = {},
): Promise<{ id: string; status: string; upline: unknown }> {
  const binding = await getBinding(deps.store, UPLINE_SLOT);
  const installation = binding?.installation_id
    ? await getInstallation(deps.store, binding.installation_id)
    : null;
  if (!installation) {
    throw Errors.badRequest("上線插槽還沒綁定：先綁一顆上線 Cube，再按申請");
  }
  if (!cubeCanApply(installation.version.manifest)) {
    throw Errors.badRequest(
      `${installation.version.cubeId} 不支援申請（沒有宣告 marketplace.application）：請上線的管理員直接發一支憑據，貼在下面的 ${UPLINE_TOKEN_KEY}`,
    );
  }
  const baseUrl = String((installation.config ?? {}).baseUrl ?? "").trim();
  if (!baseUrl) {
    throw Errors.badRequest("先在上面填上線的網址（根目錄，例如 https://upstream.example.com）並存檔，再按申請");
  }

  const handle = await loadSlotCube(deps, UPLINE_SLOT);
  if (!handle) throw Errors.badRequest("上線插槽還沒綁定：先綁一顆上線 Cube，再按申請");
  const instance = handle.instance as {
    apply?: (input: Record<string, unknown>) => Promise<unknown>;
  };
  try {
    if (typeof instance.apply !== "function") {
      throw Errors.badRequest(
        `${handle.cubeId}@${handle.version} 沒有實作 apply()：這顆上線 Cube 不能申請`,
      );
    }
    const keys = generateDeviceKeyPair();
    // 申請編號由**我**產生（128 bit 隨機）：之後查狀態不必再帶任何憑據。
    const id = randomToken(24);
    const label = (input.label ?? "").trim() || currentPlatformSettings().siteName;
    const result = (await instance.apply({
      id,
      label,
      note: (input.note ?? "").trim(),
      source: deps.config.publicUrl,
      publicKey: keys.publicPem,
    })) as {
      applicationId?: unknown;
      status?: unknown;
      upline?: unknown;
      signingKey?: { pem?: unknown } | null;
    };
    const signingPem =
      result?.signingKey && typeof result.signingKey.pem === "string" ? result.signingKey.pem : "";
    const status = typeof result?.status === "string" ? result.status : "pending";

    // 舊的申請整列換掉：新的一把金鑰、新的申請編號。
    await deps.store.run("DELETE FROM upline_applications WHERE slot = ?", UPLINE_SLOT);
    await deps.store.run(
      `INSERT INTO upline_applications
         (id, slot, base_url, label, status, private_key_enc, upline_public_pem, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      UPLINE_SLOT,
      baseUrl.slice(0, 500),
      label.slice(0, 120),
      status,
      encryptSecret(keys.privatePem, deps.config.masterKey),
      signingPem.slice(0, 4096),
      Date.now(),
    );
    await writeAudit(deps.store, {
      actorType: "system",
      action: "upline.apply",
      resource: id,
      result: "ok",
      detail: { slot: UPLINE_SLOT, status, path: baseUrl },
    });
    await loadUplineState(deps);
    return { id, status, upline: result?.upline ?? null };
  } finally {
    await handle.close();
  }
}

/** 一次檢查的結果（畫面與定時器共用）。 */
export interface ApplicationCheck {
  /** 檢查後這一筆申請的狀態（`null`＝沒有申請可查）。 */
  status: string | null;
  /** 這一次有沒有真的改變狀態。 */
  changed: boolean;
  /** 給畫面看的一句話；沒有錯就是 `null`。 */
  error: string | null;
}

/** 正在進行中的檢查：頁面順便查、定時器查，撞在一起時共用同一次請求。 */
let inFlight: Promise<ApplicationCheck> | null = null;

/**
 * 已經走到終點的申請：**再也不往回走**。
 *
 * 撤銷／拒絕／被取代都是終點，而「同意」是唯一會把憑據寫回本機的結論。所以這裡
 * 是復活的守門人：上線那一台的資料庫若被還原到撤銷之前，它的 `status` 會變回
 * `approved`（名冊那一列的 `revoked_at` 也一起被還原），於是查詢與推送都會回
 * 「同意了」——如果照抄，那支已經撤銷的憑據就會被**再裝回本機**。
 *
 * 真相是「這一筆在本機已經結束了」，不是「對方現在說什麼」。所以終點之後一律
 * 不採用，只更新「什麼時候問過」。
 */
const TERMINAL_STATUSES = new Set(["rejected", "revoked", "superseded"]);

/**
 * 把一段「結論」套用到本機：解封存 → 寫 `UPLINE_TOKEN` → 更新狀態。
 *
 * 推的（JWT）與查的（`status` ＋ `sealed`）都走這裡，所以兩條路不會各自長出一套
 * 判斷。重複套用是安全的：狀態只從 `pending` 往前走。
 */
async function applyDecision(
  deps: Deps,
  row: UplineApplicationRow,
  claims: DownlineDecisionClaims,
): Promise<ApplicationCheck> {
  const status = claims.status;
  if (TERMINAL_STATUSES.has(row.status)) {
    await deps.store.run(
      "UPDATE upline_applications SET checked_at = ? WHERE id = ?",
      Date.now(),
      row.id,
    );
    if (status !== "approved") return { status: row.status, changed: false, error: null };
    await writeAudit(deps.store, {
      actorType: "system",
      action: "upline.decision.refused",
      resource: row.id,
      result: "deny",
      detail: { localStatus: row.status, remoteStatus: status, reason: "terminal" },
    });
    return {
      status: row.status,
      changed: false,
      error: `不採用上線送來的「同意」：這一筆申請在本機已經是「${
        row.status === "revoked" ? "已撤銷" : row.status === "rejected" ? "拒絕" : "已被取代"
      }」，不再往回走（對方可能還原到撤銷之前的資料庫）。要恢復請重新申請一次`,
    };
  }
  if (status === "approved") {
    if (!claims.sealed) {
      return { status: row.status, changed: false, error: "上線說同意了，但沒有附上封存的憑據" };
    }
    let plain: string;
    try {
      plain = openWithPrivateKey(
        decryptSecret(row.private_key_enc, deps.config.masterKey),
        claims.sealed,
      );
    } catch {
      return {
        status: row.status,
        changed: false,
        error: "解不開上線封存的憑據：這段密文不是給這把金鑰的（可能上線換過金鑰，請重新申請）",
      };
    }
    if (!plain.startsWith("dl_live_")) {
      return { status: row.status, changed: false, error: "解出來的不是下線憑據（格式不對）" };
    }
    // 憑據寫進安裝金鑰：上線 Cube 下一次被載入就會帶著它去拿貨。
    await upsertInstallationSecret(
      deps.store,
      row.slot === UPLINE_SLOT ? await installationIdOf(deps) : row.slot,
      UPLINE_TOKEN_KEY,
      encryptSecret(plain, deps.config.masterKey),
    );
    await deps.store.run(
      "UPDATE upline_applications SET status = 'approved', decided_at = ?, checked_at = ? WHERE id = ?",
      Date.now(),
      Date.now(),
      row.id,
    );
    await writeAudit(deps.store, {
      actorType: "system",
      action: "upline.approved",
      resource: row.id,
      result: "ok",
      detail: { slot: UPLINE_SLOT },
    });
    await loadUplineState(deps);
    return { status: "approved", changed: true, error: null };
  }

  // 拒絕／撤銷／被取代：狀態照抄，沒有憑據要寫（撤銷另外由定時查詢發現）。
  await deps.store.run(
    "UPDATE upline_applications SET status = ?, decided_at = ?, checked_at = ? WHERE id = ?",
    status,
    Date.now(),
    Date.now(),
    row.id,
  );
  await loadUplineState(deps);
  return { status, changed: status !== row.status, error: null };
}

/** 上線插槽目前綁的那一份安裝 id（金鑰掛在它身上）。 */
async function installationIdOf(deps: Deps): Promise<string> {
  const binding = await getBinding(deps.store, UPLINE_SLOT);
  if (!binding?.installation_id) throw Errors.badRequest("上線插槽還沒綁定");
  return binding.installation_id;
}

/**
 * 去問上線「我的申請決定了沒」。
 *
 * 失敗**不丟錯**（定時器每分鐘都會呼叫）：把原因包進 `error` 回給畫面，
 * 狀態維持原樣。這樣一次網路打嗝不會讓申請表變成紅字，也不會讓定時器爆掉。
 */
export async function checkUplineApplication(
  deps: Deps,
  options: { force?: boolean } = {},
): Promise<ApplicationCheck> {
  const row = await readUplineApplicationRow(deps.store);
  if (!row) return { status: null, changed: false, error: null };
  // 只有「還沒決定」與「同意了」要繼續問：前者等結論，後者等撤銷。
  // 其餘都是終點 —— 尤其是 `revoked`：撤銷之後再問，問到的只可能是「對方回滾
  // 過的資料庫說同意了」，那正是把已作廢的憑據裝回來的那條路。
  if (row.status !== "pending" && row.status !== "approved") {
    return { status: row.status, changed: false, error: null };
  }
  const since = row.checked_at ? Date.now() - row.checked_at : Number.POSITIVE_INFINITY;
  const throttle = row.status === "approved" ? REVOKE_CHECK_MS : CHECK_THROTTLE_MS;
  if (!options.force && since < throttle) {
    return { status: row.status, changed: false, error: null };
  }
  if (inFlight) return inFlight;

  inFlight = (async (): Promise<ApplicationCheck> => {
    const handle = await loadSlotCube(deps, UPLINE_SLOT).catch(() => null);
    if (!handle) {
      return { status: row.status, changed: false, error: "上線插槽沒有綁定，查不到申請狀態" };
    }
    const instance = handle.instance as {
      checkApplication?: (input: Record<string, unknown>) => Promise<unknown>;
    };
    try {
      if (typeof instance.checkApplication !== "function") {
        return {
          status: row.status,
          changed: false,
          error: "這顆上線 Cube 不支援查詢申請狀態（沒有實作 checkApplication）",
        };
      }
      const result = (await instance.checkApplication({ id: row.id })) as {
        status?: unknown;
        sealed?: unknown;
      };
      const status = typeof result?.status === "string" ? result.status : "unknown";
      if (status === "unknown") {
        await deps.store.run("UPDATE upline_applications SET checked_at = ? WHERE id = ?", Date.now(), row.id);
        return {
          status: row.status,
          changed: false,
          error: "上線說沒有這筆申請（可能被刪掉了）：請重新申請一次",
        };
      }
      if (status === "revoked" || status === "superseded") {
        await deps.store.run(
          "UPDATE upline_applications SET status = ?, checked_at = ? WHERE id = ?",
          status,
          Date.now(),
          row.id,
        );
        // 撤銷＝上線把那支憑據作廢了。本機留著它只會在每次載入時拿去撞 401；
        // 要是之後改了 `baseUrl`，它還會被當成 Bearer 送到另一台去。
        await clearUplineToken(deps);
        await loadUplineState(deps);
        return { status, changed: status !== row.status, error: null };
      }
      if (status === "approved") {
        return await applyDecision(deps, row, {
          status: "approved",
          ...(typeof result.sealed === "string" ? { sealed: result.sealed } : {}),
        });
      }
      if (status === "rejected") {
        return await applyDecision(deps, row, { status: "rejected" });
      }
      // 還是 pending：只更新「什麼時候問過」。
      await deps.store.run("UPDATE upline_applications SET checked_at = ? WHERE id = ?", Date.now(), row.id);
      return { status: "pending", changed: false, error: null };
    } catch (error) {
      await deps.store
        .run("UPDATE upline_applications SET checked_at = ? WHERE id = ?", Date.now(), row.id)
        .catch(() => undefined);
      return { status: row.status, changed: false, error: (error as Error).message };
    } finally {
      await handle.close();
    }
  })();
  try {
    return await inFlight;
  } finally {
    inFlight = null;
  }
}

/**
 * 上線推過來的結論（`POST /api/upline/decision`）。
 *
 * **免認證**，所以每一個字都要驗：簽章（申請時釘住的公鑰）、`aud`（要等於我的
 * 申請編號）。驗不過就當成「沒收到」，讓定時查詢接手。
 */
export async function acceptUplineDecision(deps: Deps, token: string): Promise<ApplicationCheck> {
  if (!token) throw new AppError("upline.decision_missing", 400, "沒有帶結論（`token` 是必填）");
  const row = await readUplineApplicationRow(deps.store);
  if (!row) {
    // 沒有在等結論（可能還沒申請、或申請已經決定過了）：不當錯誤，對方會自己停。
    return { status: null, changed: false, error: null };
  }
  if (!row.upline_public_pem) {
    throw new AppError(
      "upline.decision_unverified",
      409,
      "這一筆申請沒有釘住上線的簽章公鑰：不能接受推來的結論，請用查詢（等定時器）那一條路",
    );
  }
  let claims: DownlineDecisionClaims;
  try {
    claims = await verifyDownlineDecision(token, row.upline_public_pem, row.id);
  } catch (error) {
    throw new AppError(
      "upline.decision_invalid",
      400,
      `結論驗不過（${(error as Error).message}）：簽章不對、不是給這筆申請的、或已經過期`,
    );
  }
  return applyDecision(deps, row, claims);
}

/**
 * 換掉上線綁定／改網址時清掉申請**與憑據**。
 *
 * 為什麼要清：換一台全新的上線（或改網址）之後，舊的申請、那把私鑰、以及那支
 * `UPLINE_TOKEN` 都屬於上一台。只刪申請列還不夠——插槽還綁著、`sendToken` 還
 * 開著，下一次載入就會把**上一台發的憑據**以 `Authorization: Bearer` 送給新的
 * 那一台（等於把舊上線的鑰匙交給陌生人）。
 */
export async function resetUplineApplication(deps: Deps): Promise<void> {
  const row = await readUplineApplicationRow(deps.store);
  // 先讀綁定：申請列刪掉之後，還是要知道憑據掛在哪個安裝上。
  const binding = await getBinding(deps.store, UPLINE_SLOT);
  if (row) await deps.store.run("DELETE FROM upline_applications WHERE slot = ?", UPLINE_SLOT);
  await clearUplineToken(deps, binding?.installation_id);
  await loadUplineState(deps);
}

/** 把上線憑據從安裝金鑰裡刪掉（沒有就當作已經乾淨）。 */
async function clearUplineToken(
  deps: Deps,
  installationId?: string | null,
): Promise<boolean> {
  const id =
    installationId ?? (await getBinding(deps.store, UPLINE_SLOT))?.installation_id ?? null;
  if (!id) return false;
  return deleteInstallationSecret(deps.store, id, UPLINE_TOKEN_KEY);
}

/** 申請那一列有沒有金鑰（給測試與診斷用）。 */
export async function hasUplineToken(deps: Deps): Promise<boolean> {
  const binding = await getBinding(deps.store, UPLINE_SLOT);
  if (!binding?.installation_id) return false;
  return Boolean(await getInstallationSecret(deps.store, binding.installation_id, UPLINE_TOKEN_KEY));
}
