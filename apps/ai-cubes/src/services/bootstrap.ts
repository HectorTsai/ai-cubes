import type { PlatformStore } from "@aicubes/kernel";
import {
  createInstallation,
  getCubeVersion,
  getBinding,
  getInstallation,
  getInstallationSecret,
  hashAssistantContent,
  hashSkillContent,
  listAssistants,
  listCubeVersions,
  listImmutableSettings,
  listInstallationSecrets,
  listSkills,
  listSlots,
  UPLINE_SLOTS,
  missingRequiredSlots,
  resolveSlot,
  resolveSlotDetail,
  setBinding,
  stampAssistantSource,
  stampSkillSource,
  recordImmutableSettings,
  upsertInstallationSecret,
  verifyAgainstScope,
  verifySlotCapability,
} from "@aicubes/kernel";
import type { InstalledSlot, InstallationView, Paths } from "@aicubes/kernel";
import { configReadiness, loadConfigSchema } from "@aicubes/cube-loader";
import { loadShelfMarketplace, parseAssistantPayload, parseSkillPayload } from "./marketplace";
import { installShelfEntries } from "./shelf-import";
import type { ShelfBootstrapResult } from "./shelf-import";
import { Errors, compareVersions } from "@aicubes/shared";
import type { CubeVersionRecord, SlotExtraLink, SlotPlace } from "@aicubes/shared";
import type { Deps } from "../config";
import { currentUpline } from "./upline";

export async function findPublishedVersion(
  store: PlatformStore,
  cubeId: string,
): Promise<CubeVersionRecord | null> {
  const versions = await listCubeVersions(store, { status: "published" });
  return versions.find((version) => version.cubeId === cubeId) ?? null;
}

/**
 * 為插槽建立（或更新）安裝實例。
 *
 * 單節點沒有工作區維度：安裝就是平台的安裝，`cube_installations` 一列對一顆。
 */
export async function ensureSystemInstallation(
  deps: Deps,
  version: CubeVersionRecord,
  config: Record<string, unknown>,
): Promise<string> {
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
   * 這一份安裝是哪來的：`own`＝本機綁定、`upline`＝從上線繼承（P5）、
   * `blocked`＝明確留白、`none`＝沒綁。
   */
  source?: "own" | "upline" | "blocked" | "none";
  installationId: string | null;
  /**
   * 綁定中的 Cube 名稱（`manifest.name`，例如「JSONL 稽核日誌」）。
   *
   * 只寫「已就緒」的話看不出這個插槽到底綁了誰 —— 選配插槽（`audit`，在平台那一組）尤其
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
 * 換一顆 db-cube 等於換掉 App 的資料庫，資料不會跟著搬過去 —— 這種事要人看一眼）。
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

/**
 * `db` 不進「一鍵更新」：換一顆 db-cube 等於換掉 **App 的資料庫**（App 的資料留在舊庫，
 * 平台不做搬移 —— 規劃書 §3.2），這種事要人看一眼再按，不能跟其他插槽一起批次改綁。
 */
const UPDATE_BLOCKED: Record<string, string> = {
  db: "資料庫插槽要手動改綁：換版本等於換掉 App 的資料庫，請從插槽頁處理",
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
    if ((await missingRequiredSlots(store, candidate.manifest)).length > 0) continue;
    return candidate;
  }
  return null;
}

/* 單節點只有一個範圍：本機綁定（或上線提供的三顆），沒有第二個範圍可選。 */
/**
 * 插槽狀態：綁定 → 安裝 → 版本 → 必填設定，逐層降級。
 *
 * 「必填」由那顆 Cube 自己的 `config.schema.json` 決定（`required` 與
 * `writeOnly`）。**平台不再為任何插槽寫死判定** —— 以前 `ai` 是特例，平台去
 * 讀 `config.baseUrl` 與 `OPENAI_API_KEY`，等於平台規定「AI 的設定長這樣」，
 * 換一顆 Cube 就失效。沒有 schema、或 schema 沒有任何必填欄位時回
 * `configured: null`（不亮橘燈：沒有東西可以判定）。
 */
export async function slotStatuses(store: PlatformStore, paths: Paths): Promise<SlotStatus[]> {
  const installed = await listSlots(store);
  // 一次撈完已發佈版本：每個插槽各撈一次等於七倍查詢，而且結果都一樣。
  const published = await listCubeVersions(store, { status: "published" });
  return Promise.all(
    installed.map(async (installedSlot) => {
      const def = installedSlot.definition;
      const slot = def.key;
      // 一律看「解析後生效的安裝」：本機綁的、上線來的、被 `none` 擋掉的都在
      // `resolveSlotDetail()` 裡判斷，畫面才知道要畫專屬還是上線。
      const upline = currentUpline();
      const detail = await resolveSlotDetail(store, slot, { upline: { provides: upline.provides } });
      const installationId = detail.installation?.id ?? null;
      let configured: boolean | null = null;
      let error: string | null = null;
      // 「等待同意」是**說明**，不是第四種狀態（v0.17）：上線申請還在 pending 時，
      // 那三顆可繼承的插槽寫「等待上線同意」，但狀態照樣是異常（紅）——
      // 文案不改變判定，眼睛與 `/v1/runs` 一樣不會因此就緒。
      if (
        !detail.resolved &&
        UPLINE_SLOTS.includes(slot) &&
        upline.application?.status === "pending"
      ) {
        error = "等待上線同意";
      }
      let version: string | null = null;
      let cubeName: string | null = null;
      let update: SlotUpdate | null = null;

      if (installationId) {
        // 直接用解析出來的那一份，不要拿 id 回資料庫重查：上線繼承來的安裝
        // 不在本機的 `cube_installations` 裡，重查只會得到「安裝已不存在」。
        const installation = detail.installation;
        if (!installation) {
          error = "綁定指向的安裝已不存在";
        } else {
          version = installation.version.version;
          cubeName = installation.version.name;
          if (installation.version.status !== "published") {
            // 版本被下架／標記棄用後，新請求就拿不到它了 —— 這比「待設定」嚴重。
            error = "綁定的 Cube 版本已下架";
          } else {
            // 這顆 Cube 的 schema 說必填哪些，就照它判斷；平台不猜欄位名稱。
            const loaded = loadConfigSchema(paths, installation.version);
            if (loaded.ok && loaded.doc.fields.some((field) => field.required)) {
              const readiness = configReadiness(
                loaded.doc,
                installation.config,
                (await listInstallationSecrets(store, installation.id)).map((secret) => secret.key),
              );
              configured = readiness.configured;
            }
          }
          // 版本被下架時更該告訴管理員「有新版可用」，所以這個判斷不放在 else 裡。
          // 工作區範圍不算「一鍵更新」：那一頁是直接換版本下拉，沒有更新端點。
          const target = await findUpgradeTarget(store, installedSlot, installation.version, published);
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
        place: def.place ?? "dev",
        core: def.core,
        extraLinks: def.extraLinks ?? [],
        // `source` 讓畫面分得出「專屬」與「繼承」，也知道是不是被 `none` 擋掉。
        bound: detail.resolved,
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
 * 工作區就緒＝七個核心插槽在**這個工作區**都解析得到安裝。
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

export async function workspaceReadiness(store: PlatformStore): Promise<WorkspaceReadiness> {
  const core = await listSlots(store, { core: true });
  const missing: WorkspaceReadiness["missing"] = [];
  const upline = { provides: currentUpline().provides };
  for (const { definition } of core) {
    const detail = await resolveSlotDetail(store, definition.key, { upline });
    if (!detail.resolved) missing.push({ slot: definition.key, name: definition.name });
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
 * - 鎖 = `x-immutable` 欄位的 `immutable_settings` 也要搬（鎖記在 installation 上，
 *   而更新換的就是 installation）：不搬等於更新一次就默默拆掉「這個值一改，舊資料
 *   全部對不上」的保護 —— 嵌入插槽的 `model`／`dimensions` 正是這種，換了不報錯，
 *   但既有向量全部失去意義。
 *
 * 每一個插槽都先跑 `verifyAgainstScope()`（跟手動綁定同一道關卡），失敗就保留
 * 原綁定、只回報原因；不會因為其中一個壞掉就整批中止。
 *
 * `db` 由 `SlotUpdate.blockedReason` 擋下 —— 它換的是**App 的資料庫**，要人看一眼。
 */
export async function applySlotUpdates(
  deps: Deps,
  options: { slots?: string[] } = {},
): Promise<SlotUpdateResult[]> {
  const results: SlotUpdateResult[] = [];
  for (const status of await slotStatuses(deps.store, deps.config.paths)) {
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
    const check = await verifyAgainstScope(deps.store, candidate);
    if (!check.ok) {
      fail(check.reasons.join("；"));
      continue;
    }
    const installationId = await ensureSystemInstallation(deps, version, config);
    for (const secret of await listInstallationSecrets(deps.store, current.id)) {
      await upsertInstallationSecret(deps.store, installationId, secret.key, secret.valueEnc);
    }
    // 鎖跟著值一起搬（見上面的說明）。`recordImmutableSettings()` 是
    // `INSERT ... DO NOTHING`，搬過來之後不覆寫任何既有的鎖。
    for (const lock of (await listImmutableSettings(deps.store, current.id)).values()) {
      await recordImmutableSettings(deps.store, installationId, [lock.key], { [lock.key]: lock.value });
    }
    // 政策要沿用，否則「更新一次插槽」就會把開發者政策打回 `off`，開發者
    // 工作區下一次解析就落到「插槽不存在」（跟金鑰沒搬過去是同一類事故）。
    await setBinding(deps.store, { slot: status.slot, installationId });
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
export async function isPlatformReady(store: PlatformStore): Promise<boolean> {
  const core = await listSlots(store, { core: true });
  if (core.length === 0) return false;
  const upline = { provides: currentUpline().provides };
  for (const { definition } of core) {
    const detail = await resolveSlotDetail(store, definition.key, { upline });
    if (!detail.resolved) return false;
  }
  return true;
}

/**
 * 兩支自舉函式的回傳形狀：都是「從貨架裝進資源庫」的逐件結果
 * （`installed` 新裝、`updated` 之前是別版、`skipped` 貨架那版已在資源庫、
 * `failed` 裝不起來）。
 */
export type ResourceBootstrapResult = ShelfBootstrapResult;

/**
 * setup 完成後，從**貨架**匯入官方 Skill / Assistant（規劃書 §7.3）。
 *
 * 以前這裡是「從市集下載」，但 2.0.0 的內建市集就是自己的貨架
 * （`official.marketplace.local`，`shelfDir: data/shelf`）：等於把剛種進貨架的
 * zip 用市集契約抓回來再裝一次。使用者 2026-11-28 為此定案：貨架在 setup 時就有
 * 基本貨，不需要再「下載」。現在直接讀貨架上的 zip。
 *
 * **插槽定義不在這裡**：那是 `ensureOfficialSlots()` 的事，而且必須比綁定更早
 * 發生（沒有插槽定義就沒有綁定頁可以畫）。
 */
export async function bootstrapOfficialResources(deps: Deps): Promise<ResourceBootstrapResult> {
  return installShelfEntries(deps, { kinds: ["skill", "assistant"] });
}

export type SlotBootstrapResult = ShelfBootstrapResult;

/**
 * 從**貨架**安裝／更新插槽定義（`slots`）。
 *
 * 插槽**必須先存在**才能綁定：沒有插槽定義就沒有 `/admin/bindings/<slot>` 可以開，
 * 也就沒有「平台就緒」可算。而貨架在 setup 時就已經種入 `official.slot.*`
 * （`seedShelf()`），所以「還沒上線、沒有插槽的新機」開機就有得裝 —— 不必先連上
 * 任何市集，也不必有 `marketplace` 插槽綁定。
 *
 * 呼叫時機：
 *
 * - **開機**：`missingOnly: true` —— 只補**還沒有的**插槽定義。這一條同時涵蓋
 *   第一次啟動、「資料庫被搬到新機器」，以及「升級之後多了一個新插槽」（例如
 *   `upline`／`downstream`）：舊機器的 `slots` 不是空的，光靠 `onlyIfEmpty`
 *   永遠看不到新插槽，而新插槽**沒有綁定**，補它不會動到任何人。
 *   已裝過的舊版**不自動換**（換版會改變平台對綁定的要求，§4.9 要管理員按）。
 * - **setup 完成**：不帶選項 —— 把貨架當下的版本補齊。
 *
 * 兩者都冪等：同一版已在資源庫就是 `skipped`。
 */
export async function ensureOfficialSlots(
  deps: Deps,
  options: { missingOnly?: boolean } = {},
): Promise<SlotBootstrapResult> {
  return installShelfEntries(deps, { kinds: ["slot"], missingOnly: options.missingOnly });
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

  // 來源版本只有一個地方查得到：**我的貨架**（官方資源就是從那裡裝進來的）。
  // 以前這裡讀市集，而市集讀的也是貨架 —— v1.52 起直接讀貨架，不繞那一圈。
  let loaded;
  try {
    loaded = loadShelfMarketplace(deps);
  } catch (error) {
    result.failed.push({ ref: "shelf", message: (error as Error).message });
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
