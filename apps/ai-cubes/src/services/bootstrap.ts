import type { PlatformStore } from "@aicubes/kernel";
import {
  createInstallation,
  getCubeVersion,
  getBinding,
  getInstallation,
  getInstallationSecret,
  getSystemWorkspace,
  hashAssistantContent,
  hashSkillContent,
  listAssistants,
  listCubeVersions,
  listInstallationSecrets,
  listSkills,
  listSlots,
  missingRequiredSlots,
  resolveSlot,
  resolveSlotDetail,
  setBinding,
  stampAssistantSource,
  stampSkillSource,
  upsertInstallationSecret,
  verifyAgainstScope,
  verifySlotCapability,
} from "@aicubes/kernel";
import type { InstalledSlot, InstallationView, SlotResolver } from "@aicubes/kernel";
import {
  downloadMarketplaceEntry,
  loadMarketplace,
  parseAssistantPayload,
  parseSkillPayload,
} from "./marketplace";
import { Errors, compareVersions } from "@aicubes/shared";
import type { CubeVersionRecord, SlotExtraLink, SlotPlace } from "@aicubes/shared";
import type { Deps } from "../config";

export async function findPublishedVersion(
  store: PlatformStore,
  cubeId: string,
): Promise<CubeVersionRecord | null> {
  const versions = await listCubeVersions(store, { status: "published" });
  return versions.find((version) => version.cubeId === cubeId) ?? null;
}

/**
 * 為平台插槽建立（或更新）安裝實例。
 *
 * 平台＝系統工作區（規劃書 §2），所以安裝掛在系統工作區底下，不再有
 * `workspace_id IS NULL` 的「平台安裝」。沒有系統工作區就丟錯 —— 正式流程
 * 一定是 `/setup` 先建好管理員與工作區，才輪到綁定插槽。
 */
export async function ensureSystemInstallation(
  deps: Deps,
  version: CubeVersionRecord,
  config: Record<string, unknown>,
): Promise<string> {
  const system = await deps.workspaces.systemWorkspace();
  if (!system) throw Errors.badRequest("尚未建立系統工作區");
  const existing = await deps.store.get<{ id: string }>(
    "SELECT id FROM cube_installations WHERE cube_version_id = ? ORDER BY created_at DESC LIMIT 1",
    version.id,
  );
  if (existing) {
    // 狀態交由綁定後的契約驗證決定，這裡只更新設定。
    await deps.store.run(
      "UPDATE cube_installations SET config_json = ? WHERE id = ?",
      JSON.stringify(config),
      existing.id,
    );
    return existing.id;
  }
  const installation = await createInstallation(deps.store, { versionId: version.id, config });
  return installation.id;
}

export interface SlotStatus {
  /** 插槽 key（`slots.key`，也是 `/admin/bindings/<key>`）。 */
  slot: string;
  /** 給人看的中文主名（來自插槽定義，不再寫在程式碼裡；一律以「插槽」結尾）。 */
  name: string;
  /** 英文副名（`ai-slot`），畫在中文名下面那一行；沒填就退回 slot key。 */
  nameEn: string;
  /** 一句話說明這個插槽負責什麼。 */
  hint: string;
  /** 只接受這種 cube type。 */
  cubeType: string;
  /** 畫在機器人哪個部位。 */
  place: SlotPlace;
  /**
   * 是不是核心插槽。
   *
   * 總覽頁的「N/M」只能算核心插槽：選配插槽（`audit`、`sandbox`…）有狀態、
   * 也顯示得出來，但沒綁不影響平台能不能跑。
   */
  core: boolean;
  /**
   * 插槽自己的附屬頁面（可能多條：稽核紀錄、匯出、報表⋯⋯）。
   *
   * 空陣列＝沒有附屬頁面。來源是插槽定義的 `extraLinks`，`installSlot()` 已經
   * 把舊格式（單一條 `extraHref`／`extraLabel`）正規化成陣列，這裡不必再處理。
   */
  extraLinks: SlotExtraLink[];
  bound: boolean;
  /**
   * 這一份安裝是哪來的：`own`＝這個工作區自己綁的、`inherited`＝繼承平台預設、
   * `blocked`＝明確拒絕繼承、`none`＝沒綁。
   *
   * 總覽頁靠它分「專屬」與「繼承平台」—— 只看 `bound` 的話兩種長得一模一樣，
   * 開發者會以為自己綁了，其實改平台預設就會跟著變。`slotStatuses()` 一律會填，
   * 選配只是讓測試的手工替身不必跟著長。
   */
  source?: "own" | "inherited" | "blocked" | "none";
  installationId: string | null;
  /**
   * 綁定中的 Cube 名稱（`manifest.name`，例如「JSONL 稽核日誌」）。
   *
   * 只寫「已就緒」的話看不出這個插槽到底綁了誰 —— 擴充插槽（`audit`）尤其
   * 容易被讀成「還沒綁」。畫面優先用它描述綁定，取不到（安裝已遺失）才退回
   * 狀態字；沒綁定就是 `null`。
   */
  cubeName: string | null;
  /**
   * 必填設定／金鑰是否齊全。
   * `null` = 無法判定（這個插槽沒有統一的必填項可檢查）—— 這種情況不該被算成
   * 「待設定」，否則每個沒有必填項的插槽都會永遠亮橘燈。
   */
  configured: boolean | null;
  /**
   * 這台現在是壞的（綁定指向的安裝／版本不存在、版本已下架）。
   *
   * 和「待設定」分開：待設定是「還沒填完，但東西是好的」，錯誤是
   * 「它現在根本跑不起來」，兩者的處置完全不同（機器人：橘 vs 紅）。
   */
  error: string | null;
  /** 綁定中的版本（沒綁就是 `null`）。 */
  version: string | null;
  /** 同一個 Cube 有更新的已發佈版本時，這裡是「可以更新到哪」；否則 `null`。 */
  update: SlotUpdate | null;
}

/**
 * 一個插槽的「有新版本」資訊。
 *
 * `blockedReason` 不為 `null` 代表**偵測得到但一鍵更新不做**（目前只有 `db`：
 * 換資料庫版本要把平台資料搬過去並重啟，不能在同一個 process 裡熱切換）。
 * 畫面照樣標顏色，只是把按鈕換成原因，讓管理員知道「有新版，但要自己走那條路」。
 */
export interface SlotUpdate {
  slot: string;
  /** 插槽中文主名（給橫幅用，不去查第二遍）。 */
  name: string;
  cubeId: string;
  fromVersion: string;
  toVersion: string;
  /** 目標版本的 `cube_versions.id`（POST 時直接用它，不再比對一次 semver）。 */
  toVersionId: string;
  blockedReason: string | null;
}

/** `db` 換版本等於換資料庫，必須走搬移＋重啟，不能跟其他插槽一起熱切換。 */
const UPDATE_BLOCKED: Record<string, string> = {
  db: "資料庫插槽要搬移平台資料並重啟，請從插槽頁手動改綁",
};

/**
 * 找同一個 Cube「更新且可用」的已發佈版本。
 *
 * 只挑**這個插槽真的能用**的：型別相同、提供插槽要求的 API、宣告依賴的插槽
 * 都已經綁好（`missingRequiredSlots`）。不合的就往下一個版本找，不會因為最新
 * 一版壞掉就整個更新提示消失。
 */
async function findUpgradeTarget(
  store: PlatformStore,
  installedSlot: InstalledSlot,
  current: CubeVersionRecord,
  published: CubeVersionRecord[],
  resolver: SlotResolver,
): Promise<CubeVersionRecord | null> {
  const candidates = published
    .filter(
      (version) =>
        version.id !== current.id &&
        version.cubeId === current.cubeId &&
        version.type === current.type &&
        (compareVersions(version.version, current.version) ?? 0) > 0,
    )
    .sort((left, right) => (compareVersions(right.version, left.version) ?? 0));
  for (const candidate of candidates) {
    if (!verifySlotCapability(candidate.manifest, installedSlot).ok) continue;
    if ((await missingRequiredSlots(store, candidate.manifest, resolver)).length > 0) continue;
    return candidate;
  }
  return null;
}

/**
 * 插槽狀態要吃哪一個範圍的綁定。
 *
 * - 不帶：平台綁定（`/admin/bindings` 的機器人）。
 * - 帶 `workspaceId`：**解析後實際生效的那個安裝**（`/app/bindings` 的機器人）。
 *   自己綁的優先；可繼承的插槽會落到平台預設；設成 `none` 的視同沒有。
 */
/**
 * 插槽狀態：綁定 → 安裝 → 版本 → 必填設定，逐層降級。
 *
 * 只有 `ai` 有統一的必填判定（端點 + 金鑰）；其餘插槽的必填項由各自的 cube
 * 契約決定，平台這一層不猜，回 `configured: null`（不亮橘燈）。
 */
export async function slotStatuses(
  store: PlatformStore,
  resolver: SlotResolver,
): Promise<SlotStatus[]> {
  const installed = await listSlots(store);
  // 一次撈完已發佈版本：每個插槽各撈一次等於七倍查詢，而且結果都一樣。
  const published = await listCubeVersions(store, { status: "published" });
  return Promise.all(
    installed.map(async (installedSlot) => {
      const def = installedSlot.definition;
      const slot = def.key;
      // 一律看「解析後生效的安裝」：自己綁的、繼承來的、被 `none` 擋掉的都在
      // `resolveSlotDetail()` 裡判斷，畫面才知道要畫專屬還是繼承。
      const detail = await resolveSlotDetail(store, slot, resolver);
      const installationId = detail.installation?.id ?? null;
      let configured: boolean | null = null;
      let error: string | null = null;
      let version: string | null = null;
      let cubeName: string | null = null;
      let update: SlotUpdate | null = null;

      if (installationId) {
        // 直接用解析出來的那一份，不要拿 id 回資料庫重查：`db` 插槽的安裝是
        // 應用層從 `workspaces.db_pointer` **合成**的（`db_<workspaceId>`），
        // `cube_installations` 裡沒有那一列，重查只會得到「安裝已不存在」。
        const installation = detail.installation;
        if (!installation) {
          error = "綁定指向的安裝已不存在";
        } else {
          version = installation.version.version;
          cubeName = installation.version.name;
          if (installation.version.status !== "published") {
            // 版本被下架／標記棄用後，新請求就拿不到它了 —— 這比「待設定」嚴重。
            error = "綁定的 Cube 版本已下架";
          } else if (slot === "ai") {
            const config = installation.config as Record<string, unknown>;
            const baseUrl = String(config.baseUrl ?? "").trim();
            const hasSecret = Boolean(
              await getInstallationSecret(store, installation.id, "OPENAI_API_KEY"),
            );
            configured = baseUrl.length > 0 && hasSecret;
          }
          // 版本被下架時更該告訴管理員「有新版可用」，所以這個判斷不放在 else 裡。
          // 工作區範圍不算「一鍵更新」：那一頁是直接換版本下拉，沒有更新端點。
          const target = await findUpgradeTarget(
            store,
            installedSlot,
            installation.version,
            published,
            resolver,
          );
          if (target) {
            update = {
              slot,
              name: def.name,
              cubeId: target.cubeId,
              fromVersion: installation.version.version,
              toVersion: target.version,
              toVersionId: target.id,
              blockedReason: UPDATE_BLOCKED[slot] ?? null,
            };
          }
        }
      }

      return {
        slot,
        name: def.name,
        nameEn: def.nameEn ?? def.key,
        hint: def.hint,
        cubeType: def.cubeType,
        place: def.place ?? "rack",
        core: def.core,
        extraLinks: def.extraLinks ?? [],
        // `source` 讓畫面分得出「專屬」與「繼承」，也知道是不是被 `none` 擋掉。
        bound: detail.source === "own" || detail.source === "inherited",
        source: detail.source,
        installationId,
        cubeName,
        configured,
        error,
        version,
        update,
      };
    }),
  );
}

/**
 * 工作區就緒＝八個核心插槽在**這個工作區**都解析得到安裝。
 *
 * 判定完全交給 `resolveSlot()`，不另寫一套：自己綁的優先、可繼承的落到平台預設、
 * 設成 `none` 的當作沒有。所以 `auth`／`db`／`schedule`／`store` 這四個不可繼承的
 * 插槽，工作區一定得自己綁，否則這裡就是缺。
 *
 * 跟 `isPlatformReady()` 同一個語意：一個插槽定義都沒有時一律不算就緒（代表插槽
 * 還沒從市集安裝，平台連「要綁哪幾個」都還不知道）。
 */
export interface WorkspaceReadiness {
  ready: boolean;
  /** 解析不到安裝的核心插槽（照插槽順序）。 */
  missing: { slot: string; name: string }[];
}

export async function workspaceReadiness(
  store: PlatformStore,
  resolver: SlotResolver,
): Promise<WorkspaceReadiness> {
  const core = await listSlots(store, { core: true });
  const missing: WorkspaceReadiness["missing"] = [];
  for (const { definition } of core) {
    const installation = await resolveSlot(store, definition.key, resolver);
    if (!installation) missing.push({ slot: definition.key, name: definition.name });
  }
  return { ready: core.length > 0 && missing.length === 0, missing };
}

/** 一次「一鍵更新」的逐插槽結果。 */
export interface SlotUpdateResult {
  slot: string;
  name: string;
  ok: boolean;
  from: string | null;
  to: string | null;
  /** 失敗原因（契約不符、被阻擋、找不到目標版本……）。 */
  reason: string | null;
}

/**
 * 把有新版可用的平台綁定換到新版本。
 *
 * 跟綁定頁「手動改綁」刻意不同的一點：**設定與金鑰會沿用**。
 * 換版本＝換一個 installation，而設定存在 installation 上、金鑰也存在
 * installation 上；更新時：
 *
 * - 設定 = 新版本 manifest 的 `defaultConfig` ＋ 舊設定蓋上去（新欄位有預設、
 *   舊欄位不丟，AI 插槽的 `baseUrl`／`model` 才不會被重置）。
 * - 金鑰 = 舊 installation 的全部金鑰複製到新 installation（不搬就等於清空，
 *   更新完 AI 插槽會立刻變成「待設定」）。
 *
 * 每一個插槽都先跑 `verifyAgainstScope()`（跟手動綁定同一道關卡），失敗就保留
 * 原綁定、只回報原因；不會因為其中一個壞掉就整批中止。
 *
 * `db` 由 `SlotUpdate.blockedReason` 擋下 —— 它要搬資料並重啟。
 */
export async function applySlotUpdates(
  deps: Deps,
  options: { slots?: string[] } = {},
): Promise<SlotUpdateResult[]> {
  const results: SlotUpdateResult[] = [];
  for (const status of await slotStatuses(deps.store, await deps.workspaces.resolver())) {
    const update = status.update;
    if (!update) continue;
    if (options.slots && !options.slots.includes(status.slot)) continue;
    const fail = (reason: string): void => {
      results.push({
        slot: status.slot,
        name: status.name,
        ok: false,
        from: update.fromVersion,
        to: update.toVersion,
        reason,
      });
    };
    if (update.blockedReason) {
      fail(update.blockedReason);
      continue;
    }
    const version = await getCubeVersion(deps.store, update.toVersionId);
    if (!version) {
      fail("目標版本已不在資源庫");
      continue;
    }
    const binding = await getBinding(deps.store, status.slot);
    const current = binding?.installation_id
      ? await getInstallation(deps.store, binding.installation_id)
      : null;
    if (!current) {
      fail("目前綁定已不存在，請重新綁定");
      continue;
    }
    const config = {
      ...((version.manifest.defaultConfig as Record<string, unknown> | undefined) ?? {}),
      ...current.config,
    };
    const candidate: InstallationView = {
      id: "pending",
      cubeVersionId: version.id,
      config,
      status: "unverified",
      isolationLevel: current.isolationLevel,
      version,
    };
    const check = await verifyAgainstScope(deps.store, candidate, await deps.workspaces.resolver());
    if (!check.ok) {
      fail(check.reasons.join("；"));
      continue;
    }
    const installationId = await ensureSystemInstallation(deps, version, config);
    for (const secret of await listInstallationSecrets(deps.store, current.id)) {
      await upsertInstallationSecret(deps.store, installationId, secret.key, secret.valueEnc);
    }
    // 政策要沿用，否則「更新一次插槽」就會把開發者政策打回 `off`，開發者
    // 工作區下一次解析就落到「插槽不存在」（跟金鑰沒搬過去是同一類事故）。
    await setBinding(
      deps.store,
      {
        slot: status.slot,
        installationId,
        // 不傳＝交給 `setBinding()` 依插槽定義決定（可繼承的預設 `fallback`）。
        developerAccess: binding?.developer_access,
      },
      { system: true },
    );
    results.push({
      slot: status.slot,
      name: status.name,
      ok: true,
      from: update.fromVersion,
      to: update.toVersion,
      reason: null,
    });
  }
  return results;
}

/**
 * 核心插槽全部綁定完成，平台才算正式就緒（規劃書 §6）。
 *
 * 「哪些插槽是核心」由插槽定義（`slots.is_core`）決定，不再寫在程式碼裡。
 * **一個插槽定義都沒有時一律不算就緒**：那代表插槽還沒從市集安裝，平台連
 * 「要綁哪幾個」都還不知道，不能因為「空集合全部通過」就放行。
 */
export async function isPlatformReady(
  store: PlatformStore,
  resolver: SlotResolver,
): Promise<boolean> {
  const core = await listSlots(store, { core: true });
  if (core.length === 0) return false;
  // 走 `resolveSlotDetail()` 而不是直接看 `bindings`：`db` 插槽的答案在系統庫的
  // `workspaces.db_pointer`（`bindings` 沒有那一列），只看綁定表會永遠 false。
  for (const { definition } of core) {
    const detail = await resolveSlotDetail(store, definition.key, resolver);
    if (!detail.installation) return false;
  }
  return true;
}

export interface ResourceBootstrapResult {
  downloaded: string[];
  updated: string[];
  failed: { ref: string; message: string }[];
}

/**
 * setup 完成後，從市集匯入官方 Assistant / Skill（規劃書 §7.3 / §8.1）。
 *
 * 八個核心 Cube 已隨安裝匯入資源庫，這裡只處理 `kind` 是 `skill` / `assistant`
 * 的資源，因此不會重複下載核心 Cube。市集來源在尚未綁定時會退回內建的官方市集。
 *
 * **插槽定義不在這裡**：那是 `ensureOfficialSlots()` 的事，而且必須比綁定更早
 * 發生（沒有插槽定義就沒有綁定頁可以畫）。
 */
export async function bootstrapOfficialResources(deps: Deps): Promise<ResourceBootstrapResult> {
  const result: ResourceBootstrapResult = { downloaded: [], updated: [], failed: [] };
  const loaded = await loadMarketplace(deps);
  if (!loaded) return result;

  let entries;
  try {
    entries = await loaded.cube.listCubes();
  } catch (error) {
    result.failed.push({ ref: "marketplace.index", message: (error as Error).message });
    return result;
  }

  for (const entry of entries) {
    const kind = entry.kind ?? "cube";
    if (kind !== "skill" && kind !== "assistant") continue;
    try {
      const outcome = await downloadMarketplaceEntry(deps, loaded, entry);
      (outcome.created ? result.downloaded : result.updated).push(outcome.ref);
    } catch (error) {
      result.failed.push({
        ref: `${entry.id}@${entry.version}`,
        message: (error as Error).message,
      });
    }
  }
  return result;
}

export interface SlotBootstrapResult {
  installed: string[];
  updated: string[];
  failed: { ref: string; message: string }[];
}

/**
 * 從市集安裝／更新插槽定義（`slots`）。
 *
 * 插槽跟 Assistane／Skill 一樣是市集資源，差別在它**必須先存在**才能綁定：
 * 沒有插槽定義就沒有 `/admin/bindings/<slot>` 可以開，也就沒有「平台就緒」可算。
 * 所以呼叫時機是：
 *
 * - **開機**：`onlyIfEmpty: true` —— 只有一個插槽定義都沒有時才補（涵蓋升級與
 *   「資料庫被搬到新機器」的情況）；已有定義就跳過，不在每次開機時打市集。
 * - **setup 完成**：不帶 `onlyIfEmpty` —— 把市集當下的版本補齊／更新，順便讓
 *   管理員看到「插槽定義已下載 N 項」。
 *
 * 整批是同一個來源、同一個版本判斷：`installSlot()` 遇到相同版本是 no-op，
 * 所以重複呼叫是安全的。
 */
export async function ensureOfficialSlots(
  deps: Deps,
  options: { onlyIfEmpty?: boolean } = {},
): Promise<SlotBootstrapResult> {
  const result: SlotBootstrapResult = { installed: [], updated: [], failed: [] };
  if (options.onlyIfEmpty && (await listSlots(deps.store)).length > 0) return result;

  const loaded = await loadMarketplace(deps);
  if (!loaded) {
    result.failed.push({ ref: "marketplace", message: "沒有可用的市集來源" });
    return result;
  }

  let entries;
  try {
    entries = await loaded.cube.listCubes();
  } catch (error) {
    result.failed.push({ ref: "marketplace.index", message: (error as Error).message });
    return result;
  }

  for (const entry of entries) {
    if ((entry.kind ?? "cube") !== "slot") continue;
    try {
      const outcome = await downloadMarketplaceEntry(deps, loaded, entry);
      (outcome.created ? result.installed : result.updated).push(outcome.ref);
    } catch (error) {
      result.failed.push({
        ref: `${entry.id}@${entry.version}`,
        message: (error as Error).message,
      });
    }
  }
  return result;
}

export interface LegacyAdoptResult {
  /** 補上來源版本的資源（`skill.<slug>` / `assistant.<slug>`）。 */
  adopted: string[];
  failed: { ref: string; message: string }[];
}

/**
 * 把「本次改版之前就裝好的官方 Skill / Assistant」補上來源版本。
 *
 * 舊的 `skills` / `assistants` 沒有 `source_*` 欄位，所以市集頁只能顯示
 * 「已安裝」、管理員也無從得知自己有新版可更新。這裡在開機時做一次性回收：
 *
 * - **內容跟市集條目一模一樣** → 可以確定就是那一版，補上 `source`、版本與雜湊。
 * - **內容不一樣** → 只補 `source`（版本留 `null`）。它可能是管理員改過、也可能
 *   是很舊的版本，兩者都無法證明；畫面上會寫「版本未記錄」並在更新前要求確認。
 * - **市集上找不到同名條目** → 不動（本機建立的資源）。
 *
 * 只有「有 `source` 為 `null` 的列」才會去打市集，補完之後每次開機就是一句
 * `SELECT`；不會每次開機都去拉清單。
 */
export async function adoptLegacyOfficialResources(deps: Deps): Promise<LegacyAdoptResult> {
  const result: LegacyAdoptResult = { adopted: [], failed: [] };
  const [skills, assistants] = await Promise.all([
    listSkills(deps.store),
    listAssistants(deps.store),
  ]);
  const legacySkills = skills.filter((skill) => skill.source === null);
  const legacyAssistants = assistants.filter((assistant) => assistant.source === null);
  if (legacySkills.length === 0 && legacyAssistants.length === 0) return result;

  let loaded;
  try {
    loaded = await loadMarketplace(deps);
  } catch (error) {
    result.failed.push({ ref: "marketplace", message: (error as Error).message });
    return result;
  }
  if (!loaded) {
    result.failed.push({ ref: "marketplace", message: "沒有可用的市集來源" });
    return result;
  }

  let entries;
  try {
    entries = await loaded.cube.listCubes();
  } catch (error) {
    result.failed.push({ ref: "marketplace.index", message: (error as Error).message });
    return result;
  }

  for (const entry of entries) {
    const kind = entry.kind ?? "cube";
    if (kind !== "skill" && kind !== "assistant") continue;
    if (kind === "skill" && legacySkills.length === 0) continue;
    if (kind === "assistant" && legacyAssistants.length === 0) continue;
    try {
      const bytes = new Uint8Array(await loaded.cube.fetchCube(entry.id));
      if (kind === "skill") {
        const payload = parseSkillPayload(bytes);
        const existing = legacySkills.find((skill) => skill.slug === payload.slug);
        if (!existing) continue;
        const matches =
          hashSkillContent({
            slug: existing.slug,
            name: existing.name,
            description: existing.description,
            content: existing.content,
            enabled: existing.enabled,
          }) === hashSkillContent(payload);
        await stampSkillSource(
          deps.store,
          existing.id,
          { id: entry.id, version: entry.version },
          matches ? hashSkillContent(payload) : null,
        );
        result.adopted.push(`skill.${payload.slug}`);
      } else {
        const payload = parseAssistantPayload(bytes);
        const existing = legacyAssistants.find((assistant) => assistant.slug === payload.slug);
        if (!existing) continue;
        const matches =
          hashAssistantContent({
            slug: existing.slug,
            name: existing.name,
            description: existing.description,
            systemPrompt: existing.systemPrompt,
            scopeDescription: existing.scopeDescription,
            outOfScopeReply: existing.outOfScopeReply,
            skillSlugs: existing.skillSlugs,
            useTools: existing.useTools,
            toolNames: existing.toolNames,
            allowedModalities: existing.allowedModalities,
            maxInputBytes: existing.maxInputBytes,
            maxMessages: existing.maxMessages,
            history: existing.history,
            enabled: existing.enabled,
          }) === hashAssistantContent(payload);
        await stampAssistantSource(
          deps.store,
          existing.id,
          { id: entry.id, version: entry.version },
          matches ? hashAssistantContent(payload) : null,
        );
        result.adopted.push(`assistant.${payload.slug}`);
      }
    } catch (error) {
      result.failed.push({
        ref: `${entry.id}@${entry.version}`,
        message: (error as Error).message,
      });
    }
  }
  return result;
}
