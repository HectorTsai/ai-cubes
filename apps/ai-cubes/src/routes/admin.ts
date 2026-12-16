import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Hono } from "hono";
import type { Context } from "hono";
import {
  MAX_AUTO_DOWNLINES,
  applicationState,
  assistantIsLocallyModified,
  clearPageAssistant,
  createAssistant,
  approveDeviceByCode,
  closePairingWindow,
  ensureRobotApiKey,
  getApprovedDevice,
  getRobotApiKey,
  listDevices,
  openPairingWindow,
  pairingWindow,
  pendingDeviceCount,
  revokeDevice,
  createDownline,
  decideDownlineApplication,
  createSkill,
  decryptSecret,
  findImmutableConflicts,
  recordImmutableSettings,
  unlockImmutableSetting,
  listImmutableSettings,
  deleteAssistant,
  encryptSecret,
  getActiveJwtKey,
  getAssistant,
  getCubeVersion,
  getDownlineApplication,
  getInstallation,
  getInstallationSecret,
  getBinding,
  deleteBinding,
  listInstallations,
  getSkill,
  getSlot,
  isSetupCompleted,
  listAssistants,
  listAudit,
  listAuditActions,
  listCubeVersions,
  listDownlineApplications,
  listDownlines,
  listPageAssistants,
  listSkills,
  listSlots,
  markApplicationNotified,
  missingRequiredSlots,
  normalizePairingCode,
  normalizePageKey,
  publicKeyFingerprint,
  recentRuns,
  removeSlot,
  resolveAssistantForPage,
  revokeApiKey,
  revokeDownline,
  sealToPublicKey,
  signDownlineDecision,
  skillIsLocallyModified,
  setAssistantEnabled,
  setBinding,
  setPageAssistant,
  setSkillEnabled,
  updateAssistant,
  updateSkill,
  UPLINE_SLOTS,
  upsertInstallationSecret,
  verifyAgainstScope,
  verifyBoundScope,
  verifySlotCapability,
  writeAudit,
} from "@aicubes/kernel";
import {
  configReadiness,
  installCubeFromZip,
  loadConfigSchema,
  parseConfigValues,
} from "@aicubes/cube-loader";
import {
  composedSettingValues,
  displayValuesOf,
  resolveCubeRuntime,
  runCubeSaveSetting,
} from "../services/cube-runtime";
import type { ConfigSchemaDoc } from "@aicubes/cube-loader";
import type { InstallationView, InstalledSlot, SqlParam } from "@aicubes/kernel";
import type { SessionUser } from "@aicubes/shared";
import type {
  CubeVersionRecord,
  MarketplaceCubeEntry,
  SlotDefinition,
} from "@aicubes/shared";
import {
  AppError,
  Errors,
  assistantSchema,
  compareVersions,
  normalizeLocale,
  normalizeReasoningLevel,
  pageAssistantSchema,
  platformSettingsSchema,
  runRequestSchema,
  skillSchema,
  slotResourceSchema,
} from "@aicubes/shared";
import type { Deps } from "../config";
import type { AppEnv } from "../middleware/session";
import { requireOwner, requireUser } from "../middleware/session";
import { executeRun } from "../gateway/execute";
import { listToolSpecs } from "../tools";
import {
  applySlotUpdates,
  ensureSystemInstallation,
  slotStatuses,
} from "../services/bootstrap";
import { overviewStats } from "../services/overview-data";
import {
  DECISION_TEST_STEPS,
  decisionTestSupported,
  runDecisionTestStep,
} from "../services/decision-test";
import type { DecisionTestStep } from "../services/decision-test";
import { AI_TEST_STEPS, aiTestSupported, runAiTestStep } from "../services/ai-test";
import type { AiTestStep } from "../services/ai-test";
import { MODEL_TEST_STEPS } from "../services/ai-test";
import {
  MODEL_TEST_KIND_LABELS,
  bindingModelChoices,
  capabilityMatchesConfig,
  modelHighlights,
  modelOptionLabel,
  modelSpeedText,
  modelTestKindOfSlot,
  normalizeBaseUrl,
  normalizeModelName,
  previousApiKey,
  saveModelTest,
  storedCapabilityProfile,
} from "../services/model-tests";
import { capabilityProfileFromSteps, summarizeRun } from "../services/model-test-suites";
import type { RunStepResult } from "../services/model-test-suites";
import { listUplineEntries, rememberUplineEntries } from "../services/upline-cache";
import {
  cubeInstallStates,
  definitionUpdateState,
  downloadMarketplaceEntry,
  enrichMarketplaceListing,
  entryVersions,
  findMarketplaceEntry,
  loadMarketplace,
  loadOfficialResourceStates,
  loadShelfMarketplace,
  MARKETPLACE_SLOT,
  officialResourceStatesFrom,
  restoreResourceFromMarketplace,
} from "../services/marketplace";
import type {
  DefinitionUpdateState,
  LoadedMarketplace,
  MarketplaceListingState,
} from "../services/marketplace";
import { loadUplineState, UPLINE_SLOT } from "../services/upline";
import { isUplineAccess, saveUplineAccess, uplineAccessFor } from "../services/upline-access";
import {
  applyForUpline,
  checkUplineApplication,
  readApplicationKeyFingerprints,
  resetUplineApplication,
} from "../services/upline-application";
import {
  DOWNSTREAM_SLOT,
  currentDownlineReview,
  loadDownstreamState,
  saveDownlineReview,
} from "../services/downstream";
import { pushDownlineDecision } from "../services/downline-decision";
import { downstreamEndpointUrl } from "./marketplace-endpoint";
import { runCubeOptions, runCubeProbe, settingsCapabilities } from "../services/cube-settings";
import { DEFAULT_AUDIT_PAGE_SIZE, auditPageData } from "../services/audit-query";
import { auditSinkStatus, reloadPlatformSlot } from "../services/audit-sink";
import {
  currentPlatformSettings,
  loadPlatformSettings,
  savePlatformSettings,
} from "../services/platform-settings";
import { changeLocale, LocaleUnavailableError, localeSlotStatus } from "../services/locale";
import { DEFAULT_AUDIT_RETENTION_DAYS, purgeExpiredAudit } from "../services/audit-retention";
import { rebindPlatformCubeVersion } from "../services/marketplace-update";
import {
  identifyShelfZip,
  importShelfZip,
  installShelfEntry,
  shelfIds,
  shelfInstallState,
} from "../services/shelf-import";
import { readShelfIndex, removeFromShelf, shelfDir } from "../services/shelf";
import { scheduleStatus } from "../services/schedule-source";
import {
  kickActiveScheduleQueue,
  retryScheduleQueueJob,
  scheduleQueueStatus,
} from "../services/schedule-queue";
import { listScheduleQueueJobs } from "../services/schedule-queue-history";
import {
  loadScheduleQueueSettings,
  saveScheduleQueueSettings,
  scheduleQueueSettingsSchema,
} from "../services/schedule-queue-settings";
import { listSlotDefs, slotDef } from "../services/slots";
import type { PageCapability, SlotProbeView } from "../views/admin";
import {
  assertMarketplaceCoverage,
  assertQuota,
  cleanupCandidates,
  cleanupUnusedVersions,
  deleteUnusedOldVersions,
  deleteVersion,
  isVersionBound,
  quotaBytes,
  safeDeleteCandidates,
  usedBytes,
} from "../services/storage";
import { apiKeyPage } from "../views/admin-keys";
import {
  adminAssistantEditPage,
  adminAssistantsPage,
  adminAuditPage,
  adminCubesPage,
  adminMarketplaceDetailPage,
  adminMarketplacePage,
  adminOverviewPage,
  adminSettingsPage,
  adminSkillEditPage,
  adminSkillsPage,
  adminSlotPage,
} from "../views/admin";
import { downlinePage } from "../views/downline";
import { uplineApplicationCard } from "../views/upline-application";
import { uplineShareCard } from "../views/upline-share";
import { shelfPage } from "../views/shelf";
import { adminSkeletonPage } from "../views/skeleton";
import type { SkeletonForcePrompt, SkeletonSlot } from "../views/skeleton";
import { SOURCE_UI_LOCALE, allUiKeys, availableUiLocales, t } from "../i18n";
import { buildUiTranslationAdminData } from "../services/ui-translation-admin";
import {
  ensureUiTranslationStore,
  removeManualUiTranslation,
  saveManualUiTranslation,
} from "../services/ui-translations";

/** 解析 Assistant 表單（checkbox 多值要用 FormData.getAll）。 */
export function parseAssistantForm(form: FormData) {
  const get = (key: string) => String(form.get(key) ?? "");
  return {
    slug: get("slug").trim(),
    name: get("name").trim(),
    description: get("description").trim(),
    systemPrompt: get("systemPrompt"),
    scopeDescription: get("scopeDescription"),
    outOfScopeReply: get("outOfScopeReply"),
    skillSlugs: form.getAll("skillSlugs").map(String).filter(Boolean),
    useTools: get("useTools") === "1",
    // 平台工具的**白名單**：勾了才有（複選框 → FormData.getAll）。
    // 名字本身在 `assistantSchema` 會被驗格式，這裡不做第二套判斷。
    toolNames: form.getAll("toolNames").map(String).filter(Boolean),
    allowedModalities: form.getAll("allowedModalities").map(String),
    maxInputBytes: Number(get("maxInputBytes") || 32768),
    maxMessages: Number(get("maxMessages") || 32),
    // 推理強度（v1.96）：四級；表單送來的其他值一律 `medium`（`normalizeReasoningLevel`）。
    reasoning: normalizeReasoningLevel(get("reasoning")),
    // 對話歷史由助手自己宣告（`assistantHistorySchema`）：沒填＝不留。
    // `scope` 決定紀錄屬於一頁還是全站：頁面助手用 `page`，聊天助手用 `global`。
    history: {
      mode: get("historyMode") || "none",
      maxMessages: Number(get("historyMaxMessages") || 20),
      scope: get("historyScope") === "global" ? "global" : "page",
    },
    enabled: get("enabled") === "1",
  };
}

/**
 * 把表單帶回來的 `_capabilities` 收斂成物件；空值／壞掉回 `null`。
 *
 * 這份結果是 AI Cube 自己產生的（平台不懂內容），存檔時原樣寫進
 * `config_json`；執行時由那顆 Cube 自己用 `forConfig` 判斷還算不算數。
 */
export function parseCapabilityProfile(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const parsed = JSON.parse(value) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const row = parsed as Record<string, unknown>;
    if (!row.forConfig || typeof row.forConfig !== "object" || Array.isArray(row.forConfig)) {
      return null;
    }
    return row;
  } catch {
    return null;
  }
}

/** 物件就回它，其餘（null、陣列、字串）回 `null`。 */
function objectOf(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * 備援鏈上每一顆模型的思考對照表（v2.11.18）。
 *
 * 鏈上每一項可以指定自己的思考等級（`{"model": "…", "reasoning": "medium"}`），
 * 而「這一級要送哪個字」（Qwen4 的中＝`high`、另一顆的中＝`low`）是**端點＋模型**
 * 的屬性。只把主模型那一份 `_capabilities` 交出去，cube 就只能拿 A 的表去翻譯 B 的
 * 等級 —— 那是猜的，而且猜錯時使用者看到的是端點的 400。
 *
 * 這裡把鏈上每一顆（含主模型）量到的那一份一起交出去；量不到的那一顆就不放，
 * cube 自己會退回「沿用主模型那一組」。
 */
async function capabilityByModel(
  deps: Deps,
  config: Record<string, unknown>,
): Promise<Record<string, unknown> | null> {
  const baseUrl = String(config.baseUrl ?? "");
  const primary = normalizeModelName(config.model);
  const models = new Set<string>();
  if (primary) models.add(primary);
  for (const name of fallbackModelNamesOf(config.fallbackModels)) {
    const model = normalizeModelName(name);
    if (model) models.add(model);
  }
  const out: Record<string, unknown> = {};
  for (const model of models) {
    const stored = await storedCapabilityProfile(deps.store, { baseUrl, model });
    if (!stored) continue;
    if (!capabilityMatchesConfig(stored.profile, { baseUrl, model })) continue;
    out[model] = stripEvidence(stored.profile);
  }
  return Object.keys(out).length > 0 ? out : null;
}

/** 備援鏈上的模型名稱（字串／`{model}`／JSON 字串都收）；看不懂的項目跳過。 */
function fallbackModelNamesOf(raw: unknown): string[] {
  let items: unknown[] | null = null;
  if (Array.isArray(raw)) {
    items = raw;
  } else if (typeof raw === "string" && raw.trim()) {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) items = parsed;
    } catch {
      items = null;
    }
  }
  if (!items) return [];
  const out: string[] = [];
  for (const item of items) {
    const name =
      typeof item === "string"
        ? item.trim()
        : item && typeof item === "object"
          ? String((item as { model?: unknown; id?: unknown }).model ?? (item as { id?: unknown }).id ?? "").trim()
          : "";
    if (name) out.push(name);
  }
  return out;
}

/** 去掉 `evidence`（每個探測各自回了什麼，幾 KB）：cube 讀對照表時不看它。 */
function stripEvidence(profile: Record<string, unknown>): Record<string, unknown> {
  const { evidence: _evidence, ...rest } = profile;
  return rest;
}

/**
 * 設定頁要畫的能力結果：**能拿去存的那一份** 與 卡片上要畫的那一份。
 *
 * 來源有兩個：
 * 1. 上次存檔寫進 `config_json` 的 `_capabilities`（跟現在的設定對得上才算）。
 * 2. 「模型測試」記在 `model_tests.details_json` 的那一份（同樣要比對端點／模型／
 *    額外請求參數）—— 這一個來源就是「綁定時不必再測」的關鍵（v2.01.18）。
 *
 * 都對不上時仍然把舊的畫出來（卡片會說「設定變了」），但不給 `usable`：
 * 那顆 Cube 執行時也會用 `forConfig` 把它丟掉，存進去只會讓推理強度默默失效。
 */
async function pageCapability(
  deps: Deps,
  installation: InstallationView,
  values: Record<string, unknown>,
): Promise<PageCapability> {
  const saved = objectOf(installation.config?._capabilities);
  const current = { baseUrl: values.baseUrl, model: values.model, extraBody: values.extraBody };
  if (saved && capabilityMatchesConfig(saved, current)) {
    return {
      usable: saved,
      display: saved,
      displaySource: "saved",
      displayAt: Number(saved.probedAt) || 0,
      displayRun: null,
    };
  }
  const stored = await storedCapabilityProfile(deps.store, {
    baseUrl: String(values.baseUrl ?? ""),
    model: String(values.model ?? ""),
  });
  if (stored && capabilityMatchesConfig(stored.profile, current)) {
    return {
      usable: stored.profile,
      display: stored.profile,
      displaySource: "tested",
      displayAt: stored.at,
      displayRun: { score: stored.score, total: stored.total, verdict: stored.verdict, points: stored.points },
    };
  }
  if (saved) {
    return {
      usable: null,
      display: saved,
      displaySource: "saved",
      displayAt: Number(saved.probedAt) || 0,
      displayRun: null,
    };
  }
  if (stored) {
    return {
      usable: null,
      display: stored.profile,
      displaySource: "tested",
      displayAt: stored.at,
      displayRun: { score: stored.score, total: stored.total, verdict: stored.verdict, points: stored.points },
    };
  }
  return { usable: null, display: null, displaySource: null, displayAt: 0, displayRun: null };
}

/**
 * 出向市集插槽（`marketplace`）綁的是哪一顆，給畫面顯示用（`cubeId@version`）。
 *
 * 只讀綁定，**不載入那顆 Cube**：`/downline` 只是要寫出「貨是哪一顆給的」，
 * 為了一行字去 `create()` 一個 Worker 沒有意義（載入失敗還會讓整頁 500）。
 */
async function outboundCubeLabel(deps: Deps): Promise<string | null> {
  const binding = await getBinding(deps.store, MARKETPLACE_SLOT);
  if (!binding?.installation_id) return null;
  const installation = await getInstallation(deps.store, binding.installation_id);
  if (!installation) return null;
  return `${installation.version.cubeId}@${installation.version.version}`;
}

async function count(store: Deps["store"], sql: string, ...params: SqlParam[]): Promise<number> {
  const row = await store.get<{ n: number }>(sql, ...params);
  return Number(row?.n ?? 0);
}

/**
 * 貨架的一次快照：**清單只讀一次**。
 *
 * 骨架頁要為每一個插槽比「有沒有新定義」，而每一顆晶片各讀一次 `index.json`
 * 等於插槽數 × 一次檔案讀取。讀不到就當作「比不出來」（`null`）：晶片會說
 * 「點一下更新定義」，按下去才由 `inspectDefinitionUpdate` 給出真正的錯誤
 * —— 總比整頁 500 好。
 *
 * **為什麼是貨架不是市集（v1.52）**：插槽定義是從貨架裝進來的（`installShelfEntries()`），
 * 市集只剩上線（入向）—— 跟自己的機器人要定義，不該經過上線。
 */
interface ShelfSnapshot {
  loaded: LoadedMarketplace;
  entries: MarketplaceCubeEntry[];
}

function snapshotShelf(deps: Deps): ShelfSnapshot | null {
  try {
    // 貨架條目就是市集條目（`index.json` 同一套欄位），只有 `type` 在貨架上是
    // `string`；這裡只是把型別對齊，不改資料。
    const entries = readShelfIndex(deps) as MarketplaceCubeEntry[];
    return { loaded: loadShelfMarketplace(deps), entries };
  } catch (cause) {
    console.log(t("[skeleton] 讀取貨架清單失敗："), (cause as Error).message);
    return null;
  }
}

/** 骨架頁的清單：只取插槽**定義**，不碰綁定（綁定是機器人頁的事）。 */
async function skeletonSlotList(
  store: Deps["store"],
  market: ShelfSnapshot | null,
): Promise<SkeletonSlot[]> {
  const installed = await listSlots(store);
  return installed.map((slot) => {
    // 用 `resource_id` 找來源條目，而不是掃全清單比 payload 的 key：插槽一多就變成
    // 幾十次檔案讀取（`inspectDefinitionUpdate` 也是同一套比法，兩邊要一致）。
    const entry = market?.entries.find(
      (candidate) => (candidate.kind ?? "cube") === "slot" && candidate.id === slot.resourceId,
    );
    return {
      slot: slot.definition.key,
      name: slot.definition.name,
      nameEn: slot.definition.nameEn ?? slot.definition.key,
      hint: slot.definition.hint,
      cubeType: slot.definition.cubeType,
      place: slot.definition.place ?? "platform",
      part: slot.definition.part,
      core: slot.definition.core,
      version: slot.version,
      resourceId: slot.resourceId,
      update: definitionUpdateState(slot.version, entry?.version ?? null),
      marketVersion: entry?.version ?? null,
    };
  });
}

/**
 * 更新插槽定義前要知道的每一件事。
 *
 * 骨架頁的「點一下更新」只有一顆按鈕，但要回答的問題有六個：插槽在不在、貨架讀不
 * 讀得到、貨架上是哪個條目、版本是否已經最新（或居然是舊版）、新定義會不會讓現在
 * 綁著的 Cube 失效。集中成一個函式，是因為**同一個判斷要用兩次**：送出更新時一次，
 * 被擋下後重新畫「要不要強制更新？」的確認卡時再一次（那次是 GET，沒有表單資料）。
 */
type DefinitionUpdateReport =
  | { kind: "missing" }
  | { kind: "no-shelf" }
  | { kind: "no-entry"; name: string; resourceId: string }
  | { kind: "same"; name: string; version: string }
  | { kind: "invalid"; name: string; reason: string }
  | {
      kind: "ready";
      name: string;
      installed: InstalledSlot;
      loaded: LoadedMarketplace;
      entry: MarketplaceCubeEntry;
      /** 已經讀進來的資源檔：接著安裝時直接沿用，不再讀一次貨架。 */
      bytes: Uint8Array;
      next: SlotDefinition;
      /** 平台現在綁著的 Cube（`cubeId@version`）；沒綁就是 `null`。 */
      cubeRef: string | null;
      /** 新定義跟現在綁著的那顆 Cube 合不合（沒綁＝一定合）。 */
      compatible: boolean;
      /** 不合的原因（一句一句，直接畫給人看）。 */
      reasons: string[];
      /** 往新還是往舊：降級不擋，但要先問一次。 */
      direction: "up" | "down";
    };

/**
 * 判斷一個插槽的定義能不能更新。
 *
 * `snapshot` 有值時沿用它（骨架頁為了畫晶片狀態已經讀過一次貨架）；傳 `null`
 * 表示「那次讀失敗」，不再重試。不傳（`undefined`）就自己讀一次 ——
 * POST 更新那條路徑只有一個插槽要看，不必先撈整份清單。
 */
async function inspectDefinitionUpdate(
  deps: Deps,
  slotKey: string,
  snapshot?: ShelfSnapshot | null,
): Promise<DefinitionUpdateReport> {
  const installed = await getSlot(deps.store, slotKey);
  if (!installed) return { kind: "missing" };
  const name = installed.definition.name;

  const market = snapshot === undefined ? snapshotShelf(deps) : snapshot;
  if (!market) return { kind: "no-shelf" };
  const { loaded, entries } = market;
  // 用 `resource_id` 找來源條目，而不是「掃全清單看哪個 payload 的 key 一樣」：
  // 後者要為每一個條目讀一次 zip，插槽一多就是幾十次檔案讀取。
  const entry = entries.find(
    (candidate) => (candidate.kind ?? "cube") === "slot" && candidate.id === installed.resourceId,
  );
  if (!entry) return { kind: "no-entry", name, resourceId: installed.resourceId };

  // 「晶片上寫什麼」跟「按下去會怎樣」用同一個判斷（`definitionUpdateState`），
  // 才不會出現「晶片說有新版、點下去說已經是最新」這種自相矛盾。
  const state = definitionUpdateState(installed.version, entry.version);
  if (state === "latest") return { kind: "same", name, version: installed.version };
  // 貨架換回舊版（回滾、或把舊 zip 重新上架）時不直接做：降級會讓已綁的 Cube
  // 突然要退回舊契約，所以照樣先驗，驗完跳一次「真的要降級嗎」。
  const direction = state === "downgrade" ? "down" : "up";

  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await loaded.cube.fetchCube(entry.id));
  } catch (cause) {
    return { kind: "invalid", name, reason: `${t("讀取貨架條目失敗：")}${(cause as Error).message}` };
  }
  let parsedEnvelope;
  try {
    parsedEnvelope = slotResourceSchema.safeParse(JSON.parse(new TextDecoder().decode(bytes)));
  } catch {
    return { kind: "invalid", name, reason: t("資源檔不是合法 JSON") };
  }
  if (!parsedEnvelope.success) {
    return {
      kind: "invalid",
      name,
      reason: `${t("插槽定義格式不正確：")}${parsedEnvelope.error.issues[0]?.message ?? t("未知錯誤")}`,
    };
  }
  if (parsedEnvelope.data.id !== entry.id) {
    return {
      kind: "invalid",
      name,
      reason: `${t("插槽資源 id 與貨架條目不一致：條目")} ${entry.id}${t("，檔案")} ${parsedEnvelope.data.id}`,
    };
  }

  // 現在綁著的那顆 Cube 還滿足新定義嗎？只看能力（provides），不看設定值：
  // 「設定要重填」是插槽頁的事，不該擋住定義更新。
  const binding = await getBinding(deps.store, slotKey);
  const installation = binding?.installation_id
    ? await getInstallation(deps.store, binding.installation_id)
    : null;
  const check = installation
    ? verifySlotCapability(installation.version.manifest, {
        ...installed,
        definition: parsedEnvelope.data.payload,
      })
    : null;

  return {
    kind: "ready",
    name,
    installed,
    loaded,
    entry,
    bytes,
    next: parsedEnvelope.data.payload,
    cubeRef: installation
      ? `${installation.version.cubeId}@${installation.version.version}`
      : null,
    compatible: check?.ok ?? true,
    reasons: check?.reasons ?? [],
    direction,
  };
}

/**
 * 更新插槽定義時**不給強制解綁**的插槽。
 *
 * 平台沒有 AI 不能回答、沒有 auth 沒有人能登入 —— 這兩個插槽一旦空了，管理員連
 * 「回來修正」的入口都可能沒有。所以它們的新定義如果跟現在的 Cube 衝突，只能先
 * 換 Cube，不能反過來把 Cube 拔掉。
 *
 * `db` 不在名單裡：那是擁有者 App 的資料庫、平台不讀它，解綁不會讓平台失去入口
 * （規劃書 §3）。
 */
const DEFINITION_UNBIND_FORBIDDEN = new Set(["ai", "auth"]);

/**
 * 不是「有新定義可裝」時要回給畫面的那句話；`kind` 只決定提示是綠的還是紅的。
 *
 * `dialog` 表示這句要用跳出視窗講（目前只有「已經是最新」）：更新是點機器人身上的
 * 部位／晶片觸發的，視線不在頁面上方那條 flash 上，綠色提示條容易被當成「沒反應」。
 */
function describeNotReady(
  report: Exclude<DefinitionUpdateReport, { kind: "ready" }>,
): { kind: "ok" | "error"; message: string; dialog?: boolean } {
  switch (report.kind) {
    case "missing":
      return { kind: "error", message: t("這個插槽已經不存在（可能剛被刪除）。") };
    case "no-shelf":
      return {
        kind: "error",
        message: t("讀不到「我的貨架」（`data/shelf/index.json`），拿不到插槽定義的新版本。"),
      };
    case "no-entry":
      return {
        kind: "error",
        message: `${t("貨架上找不到「")}${report.name}${t("」的來源條目（")}${report.resourceId}${t("），無法更新定義。")}`,
      };
    case "same":
      return {
        kind: "ok",
        dialog: true,
        // 標題已經寫「已經是最新」了，內文不再重複一次，只講是哪一版。
        message: `${t("「")}${report.name}${t("」目前是 v")}${report.version}${t("，貨架上沒有更新的版本。")}`,
      };
    case "invalid":
      return { kind: "error", message: `${t("更新「")}${report.name}${t("」失敗：")}${report.reason}` };
  }
}

function readConfig(value: unknown): Record<string, unknown> {
  if (typeof value !== "string" || !value.trim()) return {};
  try {
    const parsed = JSON.parse(value);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // ignore
  }
  throw Errors.bindingInvalidConfig();
}

/**
 * `followUp.payload` 從表單帶回來時是 JSON 字串（cube 自己決定的內容，平台不懂）。
 *
 * 壞掉的字串當成「沒有 payload」而不是錯誤：它只會讓 cube 的 `confirm` 對不上，
 * 而 cube 的約定就是「對不上就當作沒確認過」，再做一次查詢而已。
 */
function readConfirmPayload(value: unknown): Record<string, unknown> {
  if (typeof value !== "string" || !value.trim()) return {};
  try {
    const parsed = JSON.parse(value) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // ignore
  }
  return {};
}

async function _listSecretNames(store: Deps["store"], installationId: string): Promise<string[]> {
  const rows = await store.all<{ key: string }>(
    "SELECT `key` FROM secrets WHERE owner_type = 'installation' AND owner_id = ?",
    installationId,
  );
  return rows.map((row) => row.key);
}

/**
 * 能力偵測結果裡的「這是為哪一組設定測的」：端點與模型名稱。
 *
 * 模型的身分靠它，而不是從 `config` 的欄位猜 —— `forConfig` 是**測試當下**的
 * 端點與模型，換了設定就跟目前的 config 不同，舊紀錄才不會被誤認成新模型。
 */
function capabilityForConfig(installation: InstallationView | null): { baseUrl: string; model: string } {
  const profile = installation?.config._capabilities;
  if (profile && typeof profile === "object" && !Array.isArray(profile)) {
    const forConfig = (profile as Record<string, unknown>).forConfig;
    if (forConfig && typeof forConfig === "object" && !Array.isArray(forConfig)) {
      const row = forConfig as Record<string, unknown>;
      return { baseUrl: String(row.baseUrl ?? ""), model: String(row.model ?? "") };
    }
  }
  return { baseUrl: "", model: "" };
}

function skillFromBody(body: Record<string, string | File>) {
  const parsed = skillSchema.safeParse({
    slug: String(body.slug ?? "").trim(),
    name: String(body.name ?? "").trim(),
    description: String(body.description ?? "").trim(),
    content: String(body.content ?? ""),
    enabled: body.enabled === "1",
  });
  if (!parsed.success) {
    throw Errors.badRequest(parsed.error.issues[0]?.message ?? t("Skill 資料不正確"));
  }
  return parsed.data;
}

async function publishedVersionOrThrow(deps: Deps, versionId: string): Promise<CubeVersionRecord> {
  const version = await getCubeVersion(deps.store, versionId);
  if (!version || version.status !== "published") throw Errors.notFound(t("Cube 版本不存在"));
  return version;
}

/**
 * 表單送來的開發者政策。認不得的值**沿用舊的**，不要靜默降級成 `off` ——
 * 那會讓「我只改版本」變成「順手關掉開發者的繼承」。
 */

function uiPlaceholderSignature(text: string): string {
  return [...text.matchAll(/\{[A-Za-z0-9_]+\}/g)]
    .map((match) => match[0])
    .sort()
    .join("\u0000");
}

function uiTranslationRedirect(input: {
  locale?: string;
  q?: string;
  status?: string;
  page?: string | number;
  ok?: string;
  error?: string;
}): string {
  const params = new URLSearchParams();
  params.set("tab", "translations");
  if (input.locale) params.set("locale", input.locale);
  if (input.q) params.set("q", input.q);
  if (input.status && input.status !== "all") params.set("status", input.status);
  if (input.page && String(input.page) !== "1") params.set("page", String(input.page));
  if (input.ok) params.set("ok", input.ok);
  if (input.error) params.set("error", input.error);
  return `/admin/settings?${params.toString()}`;
}

export function adminRoutes(deps: Deps) {
  const router = new Hono<AppEnv>();

  /**
   * 總覽＝登入後的首頁。
   *
   * 同一個 URL、兩種人：系統管理員看系統工作區（＝平台預設機器人）的數字與插槽，
   * 開發者看自己工作區的。舊的「平台總覽」（全平台統計）與「綁定」兩頁在這裡合一，
   * 綁定的寫入入口沒變 —— 每個插槽還是自己一頁（`/bindings/<slot>`）。
   */
  router.get("/overview", async (c) => {
    if (!(await isSetupCompleted(deps.store))) return c.redirect("/setup");
    const user = requireOwner(c);
    const statuses = await slotStatuses(deps.store, deps.config.paths);
    return c.html(
      adminOverviewPage({
        user,
        slots: statuses,
        updates: statuses.flatMap((status) => (status.update ? [status.update] : [])),
        stats: await overviewStats(deps, "platform"),
        runs: await recentRuns(deps.store, 8),
        systemDbPath: deps.config.paths.systemDb,
        ok: c.req.query("ok") ?? null,
        error: c.req.query("error") ?? null,
      }),
    );
  });

  router.get("/cubes", async (c) => {
    const user = requireOwner(c);
    const versions = await listCubeVersions(deps.store);
    const boundVersionIds: string[] = [];
    for (const version of versions) {
      if (await isVersionBound(deps.store, version.id)) boundVersionIds.push(version.id);
    }
    // 「安全刪除」的候選同時給畫面算數量與大小 —— 不重算第二次，避免按鈕上的
    // 數字和實際刪掉的東西不一致。
    const safeDeleteVersions = await safeDeleteCandidates(deps);
    return c.html(
      adminCubesPage({
        user,
        versions,
        installed: await listInstallations(deps.store),
        boundVersionIds,
        safeDelete: {
          refs: safeDeleteVersions.map((version) => `${version.cubeId}@${version.version}`),
          bytes: safeDeleteVersions.reduce((sum, version) => sum + version.sizeBytes, 0),
        },
        ok: c.req.query("ok") ?? null,
        error: c.req.query("error") ?? null,
      }),
    );
  });

  // 「安全刪除」：只刪未綁定、且同一個 Cube 已有更新已發佈版本的舊版。
  // 規則寫在 `deleteUnusedOldVersions()`；這裡只負責稽核與回報。
  router.post("/cubes/safe-delete", async (c) => {
    const user = requireOwner(c);
    try {
      const result = await deleteUnusedOldVersions(deps);
      for (const ref of result.deleted) {
        await writeAudit(deps.store, {
          actorType: "user",
          actorId: user.id,
          action: "cube.delete",
          resource: ref,
          result: "ok",
          detail: { reason: "safe_delete", batch: result.deleted.length },
        });
      }
      if (result.deleted.length === 0) {
        return c.redirect(
          `/cubes?ok=${encodeURIComponent(
            result.skipped.length > 0
              ? t("沒有刪除任何版本：符合條件的舊版在確認期間被綁定了，請重新整理後再看一次。")
              : t("目前沒有可安全刪除的舊版。"),
          )}`,
        );
      }
      const skipped =
        result.skipped.length > 0 ? `${t("，")}${result.skipped.length} ${t("個因為仍被綁定而保留")}` : "";
      return c.redirect(
        `/cubes?ok=${encodeURIComponent(
          `${t("已安全刪除")} ${result.deleted.length} ${t("個舊版，釋放")} ${(result.freedBytes / 1024).toFixed(1)} KB${skipped}`,
        )}`,
      );
    } catch (error) {
      const message = error instanceof AppError ? error.message : (error as Error).message;
      return c.redirect(`/cubes?error=${encodeURIComponent(`${t("安全刪除失敗：")}${message}`)}`);
    }
  });

  router.post("/cubes/upload", async (c) => {
    const user = requireOwner(c);
    let body: Record<string, string | File>;
    try {
      body = (await c.req.parseBody()) as Record<string, string | File>;
    } catch (error) {
      return c.redirect(`/cubes?error=${encodeURIComponent((error as Error).message)}`);
    }
    const file = body.package;
    if (!file || typeof file === "string") {
      return c.redirect(`/cubes?error=${encodeURIComponent(t("請選擇 zip 檔案"))}`);
    }
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      // 上傳的 Cube 同時進「我的貨架」：資源庫是「裝進來的版本」，貨架是「我有的貨」，
      // 而綁定只列貨架上的商品。走同一支匯入（驗證 → 安裝 → 上架），兩邊不會走樣。
      const info = identifyShelfZip(bytes);
      if (info.kind !== "cube") {
        return c.redirect(
          `/cubes?error=${encodeURIComponent(
            t("這不是 Cube 套件（少了 cube.json）：插槽／Skill／Assistant 的 zip 請到「我的貨架」匯入。"),
          )}`,
        );
      }
      const result = await importShelfZip(deps, bytes);
      await writeAudit(deps.store, {
        actorType: "user",
        actorId: user.id,
        action: "cube.upload",
        resource: `${result.entry.id}@${result.version}`,
        result: "ok",
        detail: { cubeId: result.entry.id, cubeVersion: result.version },
      });
      return c.redirect(
        `/cubes?ok=${encodeURIComponent(
          `${t("已發布")} ${result.entry.id}@${result.version}${t("（同時上架到「我的貨架」）")}`,
        )}`,
      );
    } catch (error) {
      return c.redirect(`/cubes?error=${encodeURIComponent((error as Error).message)}`);
    }
  });

  router.post("/cubes/:id/status", async (c) => {
    const user = requireOwner(c);
    const body = await c.req.parseBody();
    const status = String(body.status ?? "");
    if (status !== "published" && status !== "security_hold" && status !== "deprecated") {
      throw Errors.badRequest(t("狀態不正確"));
    }
    const version = await getCubeVersion(deps.store, c.req.param("id"));
    if (!version) throw Errors.notFound(t("Cube 版本不存在"));
    // 官方市集不能連最後一個 published 版本都下架（那顆是給下線的貨架端點）。
    if (status !== "published") {
      try {
        await assertMarketplaceCoverage(deps.store, version, "unpublish");
      } catch (error) {
        return c.redirect(`/cubes?error=${encodeURIComponent((error as Error).message)}`);
      }
    }
    await deps.store.run(
      "UPDATE cube_versions SET status = ? WHERE id = ?",
      status,
      version.id,
    );
    await writeAudit(deps.store, {
      actorType: "user",
      actorId: user.id,
      action: "cube.status",
      resource: `${version.cubeId}@${version.version}`,
      result: "ok",
      detail: { status },
    });
    return c.redirect("/cubes");
  });

  router.post("/cubes/:id/delete", async (c) => {
    const user = requireOwner(c);
    const version = await getCubeVersion(deps.store, c.req.param("id"));
    if (!version) throw Errors.notFound(t("Cube 版本不存在"));
    const ref = `${version.cubeId}@${version.version}`;
    try {
      await deleteVersion(deps, version.id);
    } catch (error) {
      const message = error instanceof AppError ? error.message : (error as Error).message;
      return c.redirect(`/cubes?error=${encodeURIComponent(message)}`);
    }
    await writeAudit(deps.store, {
      actorType: "user",
      actorId: user.id,
      action: "cube.delete",
      resource: ref,
      result: "ok",
      detail: { sizeBytes: version.sizeBytes },
    });
    return c.redirect(`/cubes?ok=${encodeURIComponent(`${t("已刪除")} ${ref}`)}`);
  });

  // ── 我的貨架（`data/shelf/`）─────────────────────────────────────────
  //
  // 四類商品一律 zip。上傳的 zip 先驗證、再安裝、最後上架；「安裝」與「下架」都在
  // 這一頁。綁定頁只列這裡的商品（`shelfIds()`），所以這一頁是「我有的貨」的
  // 唯一入口（種子與市集下載是另外兩條，但都會落在同一份 index.json）。
  router.get("/shelf", async (c) => {
    const user = requireOwner(c);
    const entries = readShelfIndex(deps);
    const states: Record<string, { installed: string | null }> = {};
    for (const entry of entries) states[entry.id] = await shelfInstallState(deps, entry);
    return c.html(
      shelfPage({
        user,
        entries,
        states,
        ok: c.req.query("ok") ?? null,
        error: c.req.query("error") ?? null,
      }),
    );
  });

  router.post("/shelf/import", async (c) => {
    const user = requireOwner(c);
    let body: Record<string, string | File>;
    try {
      body = (await c.req.parseBody()) as Record<string, string | File>;
    } catch (error) {
      return c.redirect(`/shelf?error=${encodeURIComponent((error as Error).message)}`);
    }
    const file = body.package;
    if (!file || typeof file === "string") {
      return c.redirect(`/shelf?error=${encodeURIComponent(t("請選擇 zip 檔案"))}`);
    }
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const result = await importShelfZip(deps, bytes);
      await writeAudit(deps.store, {
        actorType: "user",
        actorId: user.id,
        action: "shelf.import",
        resource: `${result.entry.id}@${result.version}`,
        result: "ok",
        detail: { cubeId: result.entry.id, cubeVersion: result.version },
      });
      return c.redirect(
        `/shelf?ok=${encodeURIComponent(
          result.created
            ? `${t("已匯入並安裝")} ${result.entry.id}@${result.version}${t("（")}${result.entry.kind}${t("）")}`
            : `${t("已上架")} ${result.entry.id}@${result.version}${t("（這一版資源庫已經有了）")}`,
        )}`,
      );
    } catch (error) {
      const message = error instanceof AppError ? error.message : (error as Error).message;
      await writeAudit(deps.store, {
        actorType: "user",
        actorId: user.id,
        action: "shelf.import",
        resource: String(file.name ?? "unknown"),
        result: "error",
        detail: { errorCode: error instanceof AppError ? error.code : "shelf.invalid_zip" },
      });
      return c.redirect(`/shelf?error=${encodeURIComponent(`${t("匯入失敗：")}${message}`)}`);
    }
  });

  router.post("/shelf/:id/install", async (c) => {
    const user = requireOwner(c);
    const id = c.req.param("id");
    const entry = readShelfIndex(deps).find((candidate) => candidate.id === id);
    if (!entry) throw Errors.notFound(`${t("貨架上沒有")} ${id}${t("：先匯入它的 zip")}`);
    try {
      const bytes = new Uint8Array(readFileSync(join(shelfDir(deps), entry.file)));
      const result = await installShelfEntry(deps, entry, bytes);
      await writeAudit(deps.store, {
        actorType: "user",
        actorId: user.id,
        action: "shelf.install",
        resource: result.ref,
        result: "ok",
        detail: { cubeId: entry.id, cubeVersion: result.version },
      });
      return c.redirect(
        `/shelf?ok=${encodeURIComponent(
          result.created
            ? `${t("已從貨架安裝")} ${result.ref}`
            : `${result.ref} ${t("本來就在資源庫裡")}`,
        )}`,
      );
    } catch (error) {
      const message = error instanceof AppError ? error.message : (error as Error).message;
      return c.redirect(`/shelf?error=${encodeURIComponent(`${t("安裝失敗：")}${message}`)}`);
    }
  });

  router.post("/shelf/:id/remove", async (c) => {
    const user = requireOwner(c);
    const id = c.req.param("id");
    const result = removeFromShelf(deps, id);
    if (!result.removed) throw Errors.notFound(`${t("貨架上沒有")} ${id}`);
    await writeAudit(deps.store, {
      actorType: "user",
      actorId: user.id,
      action: "shelf.remove",
      resource: id,
      result: "ok",
    });
    return c.redirect(`/shelf?ok=${encodeURIComponent(`${t("已下架")} ${id}${t("（已安裝的版本不受影響）")}`)}`);
  });

  // 舊的「綁定」頁已經併進總覽（v1.47）：`/bindings` 只留導頁，書籤、舊的
  // 存檔後導回、助手講過的連結都還能用（查詢字串一起帶過去，`ok`／`error` 才不會掉）。
  // 單一插槽的頁面（`/bindings/<slot>`）沒有搬：那是「插槽的設定頁」，不是總覽。
  router.get("/bindings", (c) => {
    // 先確認身分：沒登入的人拿到的是 401，不是一個「302 到總覽再 401」的假頁面。
    requireUser(c);
    return c.redirect(`/overview${new URL(c.req.url).search}`);
  });

  /**
   * 插槽頁的共用渲染。GET 與「測試設定」都走這裡 —— 測試會把剛送出的值畫回表單，
   * 所以使用者不必先存檔、也不會因為按了測試就把填到一半的內容弄丟。
   */
  async function slotPageHtml(
    user: Parameters<typeof adminSlotPage>[0]["user"],
    slot: string,
    extra: {
      tab?: "bind" | "config";
      values?: Record<string, unknown>;
      probe?: SlotProbeView | null;
      ok?: string | null;
      error?: string | null;
      /** 「存了，但還沒完成」的提醒（橘色）。 */
      warn?: string | null;
      configErrors?: string[];
      canTest?: boolean;
      /** 設定頁籤下面的平台面板（目前只有上線插槽的「申請」卡）。 */
      slotPanel?: string | null;
    } = {},
  ): Promise<string> {
    const binding = await getBinding(deps.store, slot);
    const installation = binding?.installation_id
      ? await getInstallation(deps.store, binding.installation_id)
      : null;
    // 剛綁定、還沒存過設定時，先顯示那顆 Cube 在 manifest 宣告的預設值（畫面才有
    // 東西可以參考，而不是一堆空白）；已存的值一律優先。
    //
    // 「目前設定」一律來自那一份安裝（`installation.config`）。單節點只有一個庫
    // （`data/system.db`），沒有第二份 `workspaces.db` 可以對照 —— 舊版多工作區
    // 時代留下的說法。
    //
    // 重畫表單（存檔失敗、按下測試）時 `extra.values` 優先：那是使用者剛打的內容，
    // 用舊設定畫回去，他接著再存一次就等於把剛剛的輸入丟掉。
    // 「目前設定」＝這顆 cube 自己解讀過的結果（`loadSetting()`），不是資料庫原值。
    // 起點是資料庫那兩包，但顯示什麼由 cube 決定 —— 和執行時拿到的形狀同一份。
    // `writeOnly` 的值不會出現在 `values`（只回一個「已設定」的提示），那是
    // `displayValuesOf()` 在擋的：金鑰不能印進 `<input value="...">`。
    const runtime = installation ? await resolveCubeRuntime(deps, installation) : null;
    const displayed = runtime ? displayValuesOf(runtime) : null;
    const values = extra.values ?? displayed?.values;

    // 有安裝就嘗試載入 cube 自帶的設定 schema（失敗會回傳 error 訊息，不爆 500）。
    let doc = null;
    let schemaError: string | null = null;
    if (installation) {
      const result = loadConfigSchema(deps.config.paths, installation.version);
      if (result.ok) doc = result.doc;
      else schemaError = result.reason;
    }

    // 插槽定義住在 `slots`（市集安裝的）。沒有它就沒有這一頁 —— 這是
    // 「插槽先安裝、才能綁定」的具體落實。
    const installedSlot = await getSlot(deps.store, slot);
    if (!installedSlot) {
      throw Errors.notFound(
        `${t("插槽")} ${slot} ${t("尚未安裝：請先到「我的貨架」安裝它的插槽定義，才會有這一頁")}`,
      );
    }
    const def = installedSlot.definition;

    // 綁定只列「我的貨架」上的商品（使用者 2026-11-28）：貨架是「我有的貨」的清單，
    // 庫裡有但不在貨架上的版本不給新綁定 —— 唯一的例外是**目前綁定的那一版**，
    // 它留在選項裡（標「目前綁定，不在貨架上」），否則表單一送出就會把現有綁定弄掉。
    const onShelf = shelfIds(deps);
    const allVersions = await listCubeVersions(deps.store, { status: "published" });
    const versions = allVersions.filter(
      (version) => onShelf.has(version.cubeId) || version.id === installation?.cubeVersionId,
    );
    const shelfHiddenCount = allVersions.length - versions.length;
    const notOnShelf = versions.filter((version) => !onShelf.has(version.cubeId)).map((version) => version.id);

    // 哪些候選版本「還缺必要插槽」：綁定頁把那些選項停用，並在下面寫清楚缺哪一個。
    // 這是把 POST 的契約檢查提前到畫面上（真正的擋人仍然在 POST 與契約驗證）。
    const missingSlots: Record<string, Awaited<ReturnType<typeof missingRequiredSlots>>> = {};
    // 哪些候選版本「型別對、但沒有提供插槽要求的 API」（例：audit-cube 少了
    // `audit.entry`）。同樣先停用，免得管理員選了才在 POST 被契約驗證擋回來。
    const missingCapabilities: Record<string, string[]> = {};
    for (const version of versions) {
      const missing = await missingRequiredSlots(
        deps.store,
        version.manifest,
      );
      if (missing.length > 0) missingSlots[version.id] = missing;
      const api = verifySlotCapability(version.manifest, installedSlot);
      if (!api.ok) missingCapabilities[version.id] = api.missing;
    }

    // 插槽 key → 名字：綁定頁的「需先綁定 X」要畫成人看得懂的名字。
    const slotLabels = await slotNameMap();

    // 這個插槽的模型欄要比哪一種測試（沒有模型欄的插槽回 null）：決定要不要畫
    // 「從測過的模型挑一顆」，以及清單上要標的結論。
    const modelKind = modelTestKindOfSlot(slot);
    // 測過的模型（冠軍與「適合」的最前面）：挑了它、存檔直接沿用那次的結果。
    const modelChoices = modelKind ? await bindingModelChoices(deps.store, modelKind) : [];
    // 備援模型的候選（v2.11.17）**不只看這一種測試**：備援鏈只記模型名稱，端點沿用
    // 主模型那一個，所以同一台端點上測過的任何種類都排得進去。只算這一種的話，
    // 一台端點測過 8 顆、只有 5 顆跑過程式題時，使用者會看到「只有 4 個可以選」。
    const fallbackChoices = modelKind
      ? await bindingModelChoices(deps.store, modelKind, { anyKind: true })
      : [];
    // 「這組設定」現在有沒有可以直接用的能力結果（上次存檔的、或模型測試量到的）。
    // 只有 AI 插槽的儲存鈕被這一份擋著（其他插槽的 cube 沒有推理能力這回事）。
    const capability =
      slot === "ai" && installation
        ? await pageCapability(deps, installation, values ?? {})
        : undefined;

    return adminSlotPage({
      user,
      slot,
      def,
      slotLabels,
      tab: extra.tab,
      versions,
      missingSlots,
      missingCapabilities,
      shelfHidden: shelfHiddenCount,
      notOnShelf,
      installation,
      // 沒有綁定時，可繼承的插槽預設 `fallback`（跟 `setBinding()` 的預設一致）；
      // 不可繼承的（db／store／auth／schedule）固定 `off`。
      values,
      probe: extra.probe,
      doc,
      schemaError,
      presentSecrets:
        displayed?.presentSecrets ??
        (installation ? await _listSecretNames(deps.store, installation.id) : []),
      // `x-immutable` 鎖住的欄位：畫成唯讀，並在表單上方列一張「已鎖定的設定」。
      locks: installation ? await listImmutableSettings(deps.store, installation.id) : undefined,
      configErrors: extra.configErrors,
      canTest: extra.canTest,
      modelKind,
      modelChoices,
      fallbackChoices,
      capability,
      status: (await slotStatuses(deps.store, deps.config.paths)).find((item) => item.slot === slot) ?? null,
      ok: extra.ok ?? null,
      error: extra.error ?? null,
      warn: extra.warn ?? null,
      slotPanel: extra.slotPanel ?? (await defaultSlotPanel(slot, installation)),
    });
  }

  /**
   * 設定頁籤下方的平台面板（由路由算好 HTML —— 它讀的是**平台**狀態，不是那顆
   * Cube 的設定，所以不能塞進 Cube 的 schema 表單）。
   *
   * - `upline`：向誰申請（`uplineApplicationCard`）。
   * - `ai`／`agent`／`systemone`：這一顆**給不給下線用**（`uplineShareCard`）。
   */
  async function defaultSlotPanel(
    slot: string,
    installation: InstallationView | null,
  ): Promise<string | null> {
    if (slot === UPLINE_SLOT) return uplinePanel();
    if (!UPLINE_SLOTS.includes(slot)) return null;
    const [mode, market, door] = await Promise.all([
      uplineAccessFor(deps.store, slot),
      getBinding(deps.store, MARKETPLACE_SLOT),
      getBinding(deps.store, DOWNSTREAM_SLOT),
    ]);
    return uplineShareCard({
      slot,
      mode,
      bound: Boolean(installation),
      // 沒有門或沒有貨就沒有下線：這個設定現在不會被任何人看到。
      serving: Boolean(market?.installation_id) && Boolean(door?.installation_id),
    });
  }

  /**
   * 上線插槽的「申請」面板（設定頁籤下方）。
   *
   * 只在上線插槽有綁定時才畫：沒綁就沒有「向誰申請」這件事，先讓他把版本選好。
   * 狀態一律用 `loadUplineState()` 重讀（不只看快取）：管理員剛按完「立即檢查」，
   * 這一頁要看到最新的那一格。
   */
  async function uplinePanel(): Promise<string | null> {
    const binding = await getBinding(deps.store, UPLINE_SLOT);
    const installation = binding?.installation_id
      ? await getInstallation(deps.store, binding.installation_id)
      : null;
    if (!installation) return null;
    const state = await loadUplineState(deps);
    return uplineApplicationCard({
      cubeRef: `${installation.version.cubeId}@${installation.version.version}`,
      baseUrl: String((installation.config ?? {}).baseUrl ?? ""),
      canApply: state.canApply,
      application: state.application,
      hasToken: state.hasToken,
      fingerprints: state.application ? await readApplicationKeyFingerprints(deps) : null,
    });
  }

  /**
   * 插槽 key → 給人看的名字。
   *
   * 訊息與畫面都要用名字（「資料庫插槽」）而不是 key（`db`）：管理員要的是
   * 「去哪一頁」，不是 manifest 裡的代號。名字來自插槽定義（`slots`）。
   */
  async function slotNameMap(): Promise<Record<string, string>> {
    return Object.fromEntries(
      (await listSlotDefs(deps.store)).map((item) => [item.key, item.name]),
    );
  }

  /** 平台插槽目前綁定的安裝（沒有就是 null）。 */
  async function bindingInstallation(slot: string): Promise<InstallationView | null> {
    const binding = await getBinding(deps.store, slot);
    return binding?.installation_id
      ? await getInstallation(deps.store, binding.installation_id)
      : null;
  }

  /**
   * 這個插槽的 Cube 有沒有實作 `probe()`（決定「測試連線」鈕畫不畫）。
   *
   * 畫一顆按了只會說「不支援」的按鈕比沒有那顆按鈕更糟，所以問真的模組而不是猜 type。
   */
  async function canTest(slot: string): Promise<boolean> {
    const installation = await bindingInstallation(slot);
    if (!installation) return false;
    const capabilities = await settingsCapabilities(deps, installation);
    return capabilities.probe;
  }

  /**
   * 把表單上的值整理成「這次要交給 cube 的設定」。
   *
   * 和存檔走同一支解析器（`parseConfigValues`）是刻意的：測試如果接受一份存檔
   * 會拒絕的設定，那它測的就不是真正會被用的那一份。
   *
   * 金鑰的規則是「表單優先、留空才用已存的」—— 使用者常常是「貼新密碼先測連線、
   * 確認可以才存檔」，也常常「只改主機，不想重打密碼」。
   */
  async function candidateSettings(
    installation: InstallationView,
    doc: ConfigSchemaDoc,
    body: Record<string, unknown>,
  ) {
    const presentSecrets = await _listSecretNames(deps.store, installation.id);
    const parsed = parseConfigValues(doc, {
      raw: body,
      existing: installation.config,
      presentSecrets,
    });
    const typedSecrets: Record<string, string> = { ...parsed.secrets };
    const secrets: Record<string, string> = { ...typedSecrets };
    // 寫得進去、讀不出來的欄位（`writeOnly`）留空＝不變更，所以要把它**已存的值**補進來，
    // 否則「測試連線」會在沒有金鑰的狀態下連出去。哪些欄位是 writeOnly 由 Cube
    // 的 schema 說了算，平台照著列。
    for (const field of doc.fields) {
      if (!field.writeOnly || secrets[field.key]) continue;
      const stored = await getInstallationSecret(deps.store, installation.id, field.key);
      if (stored) secrets[field.key] = decryptSecret(stored.valueEnc, deps.config.masterKey);
    }
    // `secrets` 是「這次要交給 cube 的」（含已存的）；`typedSecrets` 只有使用者剛
    // 打的那幾個 —— 重畫表單時只能回填後者，已存的金鑰永遠不回填。
    return { ...parsed, secrets, typedSecrets };
  }

  /**
   * 重畫表單時要顯示的值：使用者剛打的（含剛貼的金鑰），不是已存的那一份。
   *
   * 少了金鑰這一手，就會出現「貼密碼 → 測試連線 → 通過 → 按儲存」時金鑰欄是空
   * 的：設定存進去了、金鑰沒存，插槽一直是待設定，而畫面兩次都說成功。
   */
  function formValuesWithSecrets(
    values: Record<string, unknown>,
    typedSecrets: Record<string, string>,
  ): Record<string, unknown> {
    const merged: Record<string, unknown> = { ...values };
    for (const [key, value] of Object.entries(typedSecrets)) merged[`secret_${key}`] = value;
    return merged;
  }

  /**
   * 非 AI 插槽的「測試連線」：把表單值交給 cube 自己的 `probe(ctx)`，結果畫回同一頁。
   *
   * 三個原則：
   * 1. **不儲存**。測試是「先確認再存」，不能因為按了測試就把填到一半的東西寫進去。
   * 2. **用表單上的值**，不是已存的值 —— 否則測完還要再存一次，永遠測不到真正要存的那組。
   * 3. **驗證不過就不連**。`parseConfigValues` 的錯誤原樣畫回表單（跟存檔同一組訊息），
   *    讓使用者知道是「填錯」而不是「連不上」。
   */
  async function schemaSlotProbe(user: SessionUser, slot: string, c: Context<AppEnv>) {
    const installation = await bindingInstallation(slot);
    if (!installation) throw Errors.badRequest(t("這個插槽還沒綁定 Cube，先在「綁定與版本」選一個版本"));

    const schemaResult = loadConfigSchema(deps.config.paths, installation.version);
    if (!schemaResult.ok) {
      return c.html(
        await slotPageHtml(user, slot, {
          tab: "config",
          error: `${t("讀不到這顆 Cube 的設定 schema：")}${schemaResult.reason}`,
        }),
      );
    }
    const doc = schemaResult.doc;
    const body = await c.req.parseBody();
    const parsed = await candidateSettings(installation, doc, body);

    // 重畫表單時把剛貼的金鑰一起放回去：已存的不回填，但要讓「測試通過 → 存檔」
    // 這一串不用重打。`no-store` 是因為回應裡可能帶著使用者剛打的密碼。
    const rerender = async (input: Parameters<typeof slotPageHtml>[2]): Promise<Response> =>
      c.html(await slotPageHtml(user, slot, input), 200, { "cache-control": "no-store" });
    const formValues = formValuesWithSecrets(parsed.values, parsed.typedSecrets);

    if (parsed.errors.length > 0) {
      return await rerender({
        tab: "config",
        values: formValues,
        configErrors: parsed.errors,
      });
    }

    // 必填金鑰還沒填就別連了：cube 連線一定會失敗，而「失敗」的訊息會蓋掉真正的原因。
    const missing = doc.fields.filter(
      (field) => field.writeOnly && field.required && !parsed.secrets[field.key],
    );
    if (missing.length > 0) {
      return await rerender({
        tab: "config",
        values: formValues,
        error: `${t("測試需要金鑰：請先填")} ${missing.map((secret) => secret.label).join(t("、"))}`,
      });
    }

    // cube 給的 followUp：使用者按了那顆按鈕，這兩個欄位才會同時出現。
    const confirmName = String(body.confirm ?? "").trim();
    const confirm = confirmName
      ? { name: confirmName, payload: readConfirmPayload(body.confirmPayload) }
      : null;

    // 測試要與執行時送一樣的東西（v2.11.18）：備援鏈上每一顆的對照表也一起給 cube，
    // 不然「測試連線」通過了、真的跑起來卻在備援那一段被 400 擋掉。
    const probeConfig = { ...parsed.config };
    const probeByModel = await capabilityByModel(deps, probeConfig);
    if (probeByModel) probeConfig._capabilitiesByModel = probeByModel;

    const probe = await runCubeProbe(deps, installation, {
      config: probeConfig,
      secrets: parsed.secrets,
      confirm,
    });

    await writeAudit(deps.store, {
      actorType: "user",
      actorId: user.id,
      action: "binding.platform.test",
      resource: slot,
      result: probe.ok ? "ok" : "error",
      // 只寫白名單欄位（平台 §4：稽核不得出現自由文字）。測試結果本身用 `result`，
      // 「按了哪個 followUp」不記：那會是 cube 自訂的字串。
      detail: {
        slot,
        cubeId: installation.version.cubeId,
        cubeVersion: installation.version.version,
      },
    });

    return await rerender({ tab: "config", values: formValues, probe, canTest: true });
  }

  // 每個插槽一頁：機器人身上的部位與下方擴充排都連到這裡（`services/slots.ts:slotHref`）。
  router.get("/bindings/:slot", async (c) => {
    // 開發者沒有單插槽詳細頁（那一頁是系統工作區的綁定與設定），回自己的列表。
    const user = requireOwner(c);
    const slot = c.req.param("slot");
    return c.html(
      await slotPageHtml(user, slot, {
        tab: c.req.query("tab") === "config" ? "config" : "bind",
        ok: c.req.query("ok") ?? null,
        error: c.req.query("error") ?? null,
        canTest: await canTest(slot),
      }),
    );
  });

  // 一鍵更新：把「有新版可用」的平台綁定換到新版本（設定與金鑰沿用）。
  // 必須註冊在 `/bindings/:slot` 之前，否則 `slot` 會吃到 `update`。
  router.post("/bindings/update", async (c) => {
    // 開發者沒有單插槽詳細頁（那一頁是系統工作區的綁定與設定），回自己的列表。
    const user = requireOwner(c);
    const body = await c.req.parseBody();
    const only = String(body.slot ?? "").trim();
    const results = await applySlotUpdates(deps, only ? { slots: [only] } : {});
    // 每個插槽獨立記一筆稽核：哪一個跳版、從哪裡到哪裡，之後查得到。
    for (const result of results) {
      await writeAudit(deps.store, {
        actorType: "user",
        actorId: user.id,
        action: "binding.platform.update",
        resource: result.slot,
        result: result.ok ? "ok" : "error",
        detail: {
          slot: result.slot,
          fromVersion: result.from,
          toVersion: result.to,
          source: "auto_update",
          ...(result.reason ? { reason: result.reason } : {}),
        },
      });
      if (result.ok) await reloadPlatformSlot(deps, result.slot);
    }
    const updated = results.filter((result) => result.ok);
    const failed = results.filter((result) => !result.ok);
    // 更新完的整批再驗一次：新 provider 可能讓原本不合格的插槽恢復，或反過來。
    if (updated.length > 0) {
      const checks = await verifyBoundScope(deps.store);
      const broken = checks.filter((check) => !check.ok);
      if (broken.length > 0) {
        return c.redirect(
          `/bindings?error=${encodeURIComponent(
            `${t("已更新")} ${updated.length} ${t("個插槽，但契約驗證未通過：")}${broken
              .flatMap((check) => check.reasons)
              .join(t("；"))}`,
          )}`,
        );
      }
    }
    if (results.length === 0) {
      return c.redirect(`/bindings?ok=${encodeURIComponent(t("目前沒有可更新的插槽。"))}`);
    }
    const summary = [
      updated.length > 0
        ? `${t("已更新")} ${updated
            .map((item) => `${item.name} ${item.from} → ${item.to}`)
            .join(t("、"))}`
        : "",
      failed.length > 0
        ? `${failed.length} ${t("個未更新：")}${failed
            .map((item) => `${item.name}${t("（")}${item.reason}${t("）")}`)
            .join(t("、"))}`
        : "",
    ]
      .filter(Boolean)
      .join(t("；"));
    const target = only ? `/bindings/${encodeURIComponent(only)}?tab=bind` : "/bindings";
    // 單一插槽的目標網址已經帶 `?tab=bind`，第二個參數要用 `&` 接。
    const separator = target.includes("?") ? "&" : "?";
    return c.redirect(
      `${target}${separator}${failed.length > 0 && updated.length === 0 ? "error" : "ok"}=${encodeURIComponent(summary)}`,
    );
  });

  // 綁定只決定「用哪個版本」；設定在 `/settings`。兩件事分開 POST，畫面才分得開。
  router.post("/bindings/:slot", async (c) => {
    const actor = requireUser(c);
    const user = requireOwner(c);
    const slot = c.req.param("slot");
    const installedSlot = await getSlot(deps.store, slot);
    if (!installedSlot) throw Errors.notFound(`${t("插槽")} ${slot} ${t("尚未安裝（請先到「我的貨架」安裝插槽定義）")}`);
    const def = installedSlot.definition;
    const type = def.cubeType;
    const slotLabels = await slotNameMap();
    const body = await c.req.parseBody();
    const versionId = String(body.versionId ?? "").trim();
    if (!versionId) {
      // 解除綁定。`db` 沒有特例：那顆是**擁有者 App 的資料庫**，平台自己的 21 張
      // 表固定在 `data/system.db`、不受它影響（規劃書 §3），所以「這個 App 現在
      // 沒有庫可用」是管理員可以決定的事。真的需要它的 App 會在 `verifyBoundScope()`
      // 亮成「缺插槽」，接回去就好 —— 比反過來鎖住解綁誠實。
      if (slot === "audit") {
        // 稽核插槽要記住「管理員明確不要」：只刪列的話，開機與 `reloadPlatformSlot()`
        // 都會經過 `ensureAuditBinding()` 立刻把它綁回來，「解除綁定」就變成假動作
        // （畫面回「已解除綁定」，重新整理又變綠）。寫 `binding_mode = 'none'` 保留
        // 這個意圖，`ensureAuditBinding()` 看到它就不會再補。
        await setBinding(
          deps.store,
          { slot, installationId: null, bindingMode: "none" },
        );
      } else {
        await deleteBinding(deps.store, slot);
      }
      // 讓執行中的 sink／排程跟資料庫一致，不必等重啟。
      await reloadPlatformSlot(deps, slot);
      return c.redirect(`/bindings/${slot}?tab=bind&ok=${encodeURIComponent(t("已解除綁定"))}`);
    }
    const version = await publishedVersionOrThrow(deps, versionId);
    if (version.type !== type) throw Errors.badRequest(t("選擇的 Cube 版本不適用於此插槽"));

    // 綁定只選貨架上的商品（使用者 2026-11-28）。畫面已經過濾過，這裡再擋一次：
    // `/bindings/:slot` 是一般的 POST，只看畫面藏不藏得住它。
    if (!shelfIds(deps).has(version.cubeId)) {
      await writeAudit(deps.store, {
        actorType: "user",
        actorId: user.id,
        action: "binding.platform.update",
        resource: slot,
        result: "error",
        detail: { slot, cubeId: version.cubeId, cubeVersion: version.version },
      });
      return c.redirect(
        `/bindings/${slot}?tab=bind&error=${encodeURIComponent(
          `${version.cubeId}@${version.version} ${t("不在你的貨架上：先到「我的貨架」上架同一個版本，才綁得起來。已保留原有綁定。")}`,
        )}`,
      );
    }

    // 型別對了還不夠：插槽有自己的 API 契約（`slots.capabilities`，由市集
    // 安裝的插槽定義決定）。沒有提供那個 API 的版本不給綁 —— 例如一顆
    // audit-cube 少了 append()/query()，綁上去也寫不了稽核；db-cube 少了
    // `db.provider`，需要庫的 App 拿到的是顆不能查的物件。
    const api = verifySlotCapability(version.manifest, installedSlot);
    if (!api.ok) {
      await writeAudit(deps.store, {
        actorType: "user",
        actorId: user.id,
        action: "binding.platform.update",
        resource: slot,
        result: "error",
        detail: { slot, cubeId: version.cubeId, cubeVersion: version.version },
      });
      return c.redirect(
        `/bindings/${slot}?tab=bind&error=${encodeURIComponent(
          `${version.name} ${t("不適用於")} ${def.name} ${t("插槽：")}${api.reasons.join(t("；"))}${t("。已保留原有綁定。")}`,
        )}`,
      );
    }

    // 這顆 Cube 需要的插槽還沒綁定就直接擋下來，連 installation 都不建。
    // 訊息用插槽的**標籤**（「資料庫插槽」）而不是 key（`db`），因為管理員
    // 要的是「去哪一頁綁」，不是 manifest 裡的代號。
    const missing = await missingRequiredSlots(
        deps.store,
        version.manifest,
      );
    if (missing.length > 0) {
      await writeAudit(deps.store, {
        actorType: "user",
        actorId: user.id,
        action: "binding.platform.update",
        resource: slot,
        result: "error",
        detail: { slot, cubeId: version.cubeId, cubeVersion: version.version },
      });
      // 兩種缺口要分開講：插槽「沒安裝」（去市集下載）與插槽「沒綁定」（去那一頁綁）。
      const notInstalled = missing.filter((item) => !item.installed).map((item) => item.slot);
      const notBound = missing.filter((item) => item.installed).map((item) => item.slot);
      const wanted = [
        notInstalled.length > 0
          ? `${t("先到「我的貨架」安裝")} ${notInstalled.join(t("、"))} ${t("插槽")}`
          : "",
        notBound.length > 0
          ? `${t("先綁定")} ${notBound
              .map((key) => {
                const label = slotLabels[key] ?? key;
                return `${label}${t("（/bindings/")}${key}${t("）")}`;
              })
              .join(t("、"))}`
          : "",
      ]
        .filter(Boolean)
        .join(t("、"));
      return c.redirect(
        `/bindings/${slot}?tab=bind&error=${encodeURIComponent(
          `${version.name} ${t("需要")}${wanted}${t("，才能選用它。已保留原有綁定。")}`,
        )}`,
      );
    }

    // 同一版本重新綁定保留既有設定；換版本就從新版本 manifest 的 defaultConfig 開始。
    const existing = await getBinding(deps.store, slot);
    const current = existing?.installation_id
      ? await getInstallation(deps.store, existing.installation_id)
      : null;
    const config =
      current && current.cubeVersionId === version.id
        ? current.config
        : { ...((version.manifest.defaultConfig as Record<string, unknown> | undefined) ?? {}) };

    // 綁定即驗證：先在記憶體以候選 installation 驗證契約，失敗不動既有綁定。
    const candidate: InstallationView = {
      id: "pending",
      cubeVersionId: version.id,
      config,
      status: "unverified",
      isolationLevel: "worker",
      version,
    };
    const check = await verifyAgainstScope(deps.store, candidate);
    if (!check.ok) {
      await writeAudit(deps.store, {
        actorType: "user",
        actorId: user.id,
        action: "binding.platform.update",
        resource: slot,
        result: "error",
        detail: { slot, cubeId: version.cubeId, cubeVersion: version.version },
      });
      return c.redirect(
        `/bindings/${slot}?tab=bind&error=${encodeURIComponent(
          `${t("契約驗證未通過，已保留原有綁定：")}${check.reasons.join(t("；"))}`,
        )}`,
      );
    }
    const installationId = await ensureSystemInstallation(deps, version, config);
    await setBinding(
      deps.store,
      {
        slot,
        installationId,
      },
    );
    await reloadPlatformSlot(deps, slot);
    // 新綁定的 provider 可能讓先前 unverified 的插槽通過，重新驗證整個 scope。
    const results = await verifyBoundScope(deps.store);
    const failed = results.filter((result) => !result.ok);
    await writeAudit(deps.store, {
      actorType: "user",
      actorId: user.id,
      action: "binding.platform.update",
      resource: slot,
      result: failed.length === 0 ? "ok" : "error",
      detail: { slot, cubeId: version.cubeId, cubeVersion: version.version },
    });
    if (failed.length > 0) {
      return c.redirect(
        `/bindings/${slot}?tab=bind&error=${encodeURIComponent(
          `${t("已綁定但契約驗證未通過：")}${failed.flatMap((item) => item.reasons).join(t("；"))}`,
        )}`,
      );
    }
    // 換了上線（或解綁）＝舊的申請與金鑰對通通作廢，留著會讓「市集」選單
    // 停留在上一台的同意狀態（等於對新的上線假裝自己是下線）。
    if (slot === UPLINE_SLOT) await resetUplineApplication(deps);
    // 綁好之後直接帶去「設定」：新綁定的插槽通常還有參數要填。
    return c.redirect(
      `/bindings/${slot}?tab=config&ok=${encodeURIComponent(t("綁定完成，契約驗證通過"))}`,
    );
  });

  /**
   * 按下「送出申請」：把這台的公開資料與一把新產生的 RSA 公鑰交給上線。
   *
   * 這裡**不會**產生任何憑據 —— 上線同意時才產生，而且用它自己手上有私鑰的那把
   * 公鑰封存。所以按了申請之後，這台手上有的是「申請編號」與「私鑰」（加密存放）。
   */
  router.post("/bindings/upline/application", async (c) => {
    const user = requireOwner(c);
    try {
      const result = await applyForUpline(deps);
      return c.redirect(
        `/bindings/${UPLINE_SLOT}?tab=config&ok=${encodeURIComponent(
          `${t("已送出申請（編號")} ${result.id}${t("）：等上線那一台按下同意。「市集」選單會在同意之後出現。")}`,
        )}`,
      );
    } catch (error) {
      return c.redirect(
        `/bindings/${UPLINE_SLOT}?tab=config&error=${encodeURIComponent((error as Error).message)}`,
      );
    }
  });

  /**
   * 按下「立即檢查」：現在就去問上線，不等下一分鐘。
   *
   * 狀態**不會**由這一頁直接寫死：走的是跟定時器同一支 `checkUplineApplication()`，
   * 所以「手動查」與「自動查」不可能得出兩個答案。
   */
  router.post("/bindings/upline/application/check", async (c) => {
    const user = requireOwner(c);
    const result = await checkUplineApplication(deps, { force: true });
    if (result.error) {
      return c.redirect(
        `/bindings/${UPLINE_SLOT}?tab=config&error=${encodeURIComponent(result.error)}`,
      );
    }
    const text =
      result.status === "approved"
        ? t("上線已同意：憑據已存進 UPLINE_TOKEN，「市集」選單出現了")
        : result.status === "rejected"
          ? t("上線拒絕了這次申請：可以改好設定後重新申請")
          : result.status === "revoked"
            ? t("上線撤銷了這台的憑據：「市集」選單已收起，要恢復請重新申請")
            : result.status === "superseded"
              ? t("這筆申請已被新的申請取代")
              : t("上線還沒決定：可以過一會再按一次（它每分鐘也會自動查）");
    return c.redirect(`/bindings/${UPLINE_SLOT}?tab=config&ok=${encodeURIComponent(text)}`);
  });

  /**
   * 解除 `x-immutable` 的鎖（管理員明確說「我知道舊資料會對不上」）。
   *
   * 為什麼要一個獨立的 POST：解鎖會改資料，設定表單已經是一個 `<form>`，巢狀表單
   * 在 HTML 裡不合法；用 `formaction` 硬塞進去更糟（那個按鈕會變成表單的預設送出鈕，
   * 在任何輸入框按 Enter 都會解鎖）。
   *
   * 解鎖**不清資料、不改 config**：只是拿掉那把鎖，下一次存檔才會寫新值並重新鎖。
   */
  router.post("/bindings/:slot/config/unlock", async (c) => {
    const user = requireOwner(c);
    const slot = c.req.param("slot");
    const body = await c.req.parseBody();
    const key = String(body.key ?? "").trim();
    if (!(await slotDef(deps.store, slot))) {
      throw Errors.notFound(`${t("插槽")} ${slot} ${t("尚未安裝（請先到「我的貨架」安裝插槽定義）")}`);
    }
    if (!key) throw Errors.badRequest(t("要指定要解鎖的欄位（key）"));
    const binding = await getBinding(deps.store, slot);
    const installation = binding?.installation_id
      ? await getInstallation(deps.store, binding.installation_id)
      : null;
    if (!installation) throw Errors.badRequest(t("這個插槽還沒綁定 Cube"));
    const removed = await unlockImmutableSetting(deps.store, installation.id, key);
    await writeAudit(deps.store, {
      actorType: "user",
      actorId: user.id,
      action: "binding.settings.unlock",
      resource: slot,
      result: removed ? "ok" : "error",
      detail: { slot, key, installationId: installation.id },
    });
    const message = removed
      ? `${key} ${t("已解除鎖定：下一次存檔會寫入新值，並重新鎖成那個值")}`
      : `${key} ${t("本來就沒有鎖（可能已經被別人解掉了）")}`;
    return c.redirect(
      `/bindings/${slot}?tab=config&${removed ? "ok" : "error"}=${encodeURIComponent(message)}`,
    );
  });

  // 設定：AI 插槽是有名字的欄位，其餘插槽用 cube 自帶的 schema 畫表單。
  router.post("/bindings/:slot/settings", async (c) => {
    // 開發者沒有單插槽詳細頁（那一頁是系統工作區的綁定與設定），回自己的列表。
    const user = requireOwner(c);
    const slot = c.req.param("slot");
    if (!(await slotDef(deps.store, slot))) {
      throw Errors.notFound(`${t("插槽")} ${slot} ${t("尚未安裝（請先到「我的貨架」安裝插槽定義）")}`);
    }
    const binding = await getBinding(deps.store, slot);
    const installation = binding?.installation_id
      ? await getInstallation(deps.store, binding.installation_id)
      : null;
    if (!installation) throw Errors.badRequest(t("這個插槽還沒綁定 Cube，先在「綁定與版本」選一個版本"));
    const body = await c.req.parseBody();
    let config: Record<string, unknown>;
    /**
     * 這一輪要寫進去的金鑰（key → 明文）。空物件＝這次沒改金鑰。
     *
     * 是「一張表」而不是「一組 key/value」：一顆 cube 可以宣告多個金鑰（資料庫
     * 主機＋密碼、稽核 SMTP……），只取第一個等於把其他的默默丟掉 —— 畫面說存好
     * 了，實際上只存了其中一個。
     */
    const secretsToWrite: Record<string, string> = {};
    let configErrors: string[] = [];
    let formValues: Record<string, unknown> = installation.config;
    /** 這一輪的解析結果（存檔被 cube 拒絕時要拿它把表單畫回去）。 */
    let lastParse: { values: Record<string, unknown>; secrets: Record<string, string> } | null = null;
    /**
     * 這顆 Cube 的設定 schema。
     *
     * 拉到外層是為了 `x-immutable`：要從**同一份** schema 知道哪些欄位存過一次
     * 就鎖住。
     */
    let configDoc: ConfigSchemaDoc | null = null;

    // 所有插槽走同一條路：欄位由那顆 Cube 的 `config.schema.json` 決定，
    // 平台**沒有**任何一個寫死的設定表單（`ai` 以前是例外，所以換一顆吃 Azure
    // 或本地 vLLM 的 Cube 就得改平台）。寫得進去、讀不出來的欄位由 schema 的
    // `writeOnly` 標記，值寫進加密的 secrets 表。
    const schemaResult = loadConfigSchema(deps.config.paths, installation.version);
    if (!schemaResult.ok) {
      return c.redirect(
        `/bindings/${slot}?tab=config&error=${encodeURIComponent(`${t("無法載入設定：")}${schemaResult.reason}`)}`,
      );
    }
    // 金鑰沿用模型測試（v2.11.8 AI；v2.11.9 起嵌入／決策也一樣）：模型插槽的設定頁
    // 只剩金鑰一格。挑完模型直接按存檔時，這一格如果是空的，就用「模型測試」存過的
    // 同一端點＋模型那一把 —— 使用者已經在那裡貼過、也驗證過了，不該再打一次。
    // 只補空欄位，不會蓋掉使用者剛打的字；端點或模型換了，查到的也是另一把
    // （查不到就照舊要自己填）。
    if (modelTestKindOfSlot(slot) && !String(body.apiKey ?? "").trim()) {
      const baseUrl = normalizeBaseUrl(String(body.baseUrl ?? ""));
      const model = normalizeModelName(String(body.model ?? ""));
      if (baseUrl && model) {
        const known = await previousApiKey(deps.store, deps.config.masterKey, { baseUrl, model });
        if (known) body.apiKey = known;
      }
    }
    {
      const { doc } = schemaResult;
      configDoc = doc;
      const parseResult = parseConfigValues(doc, {
        raw: body,
        existing: installation.config,
        presentSecrets: await _listSecretNames(deps.store, installation.id),
      });
      // 存檔被 cube 拒絕時要能把「使用者剛打的字」畫回去（含剛貼的金鑰）。
      lastParse = parseResult;
      configErrors = parseResult.errors;
      formValues = formValuesWithSecrets(parseResult.values, parseResult.secrets);
      config = parseResult.config;
      for (const [key, value] of Object.entries(parseResult.secrets)) secretsToWrite[key] = value;
    }

    /**
     * 思考對照表（v1.96；v2.11.8 起不再擋存檔；v2.11.16 起程式碼插槽也吃）。
     *
     * 表單帶回來的 `_capabilities` 優先；對不上（或根本沒帶）就沿用「模型測試」
     * 量到的同一顆模型那一份。都沒有就**照樣存**（這顆 Cube 執行時會退回預設
     * 行為，推理強度不會有作用）—— 設定頁從 v2.11.8 起不提供測試，不能再用
     * 「先測才能存」把人鎖在這一頁。
     *
     * 判準是 **schema 有沒有 `defaultReasoning`**，不是插槽名。那正是「這顆 Cube
     * 會自己把四級翻譯成端點參數」的宣告：以前寫死 `slot === "ai"`，於是程式碼
     * 插槽挑了「思考：低」的模型、畫面顯示得出來，對照表卻存不進去 —— 執行時
     * 推理強度默默沒作用，而那正是使用者看不出來的那種錯。`defaultReasoning`
     * 只有 cube 自己讀得懂，平台只負責把量到的結果交給它。
     */
    const requiresCapability = (configDoc?.fields ?? []).some(
      (field) => field.key === "defaultReasoning",
    );
    const submittedProfile = parseCapabilityProfile(body._capabilities);
    let savedProfile: Record<string, unknown> | null = null;
    if (requiresCapability) {
      const current = { baseUrl: config.baseUrl, model: config.model, extraBody: config.extraBody };
      if (submittedProfile && capabilityMatchesConfig(submittedProfile, current)) {
        savedProfile = submittedProfile;
      } else {
        const stored = await storedCapabilityProfile(deps.store, {
          baseUrl: String(config.baseUrl ?? ""),
          model: String(config.model ?? ""),
        });
        if (stored && capabilityMatchesConfig(stored.profile, current)) savedProfile = stored.profile;
      }
      // 存檔失敗要重畫表單時，讓沿用（或表單帶回來）的結果還在，不必重測。
      if (savedProfile) formValues = { ...formValues, _capabilities: savedProfile };
    }

    // 欄位驗證不過就**整份不寫**：解析器是「壞的欄位跳過、好的照樣填進 config」，
    // 先寫再回錯誤會留下半套設定 —— 畫面上只說「有錯誤」，DB 卻已經變了，
    // 下一次存檔就是從一個沒人確認過的狀態出發。要嘛整份存進去，要嘛維持原狀。
    if (configErrors.length > 0) {
      // 不在頁首再加一則 flash：錯誤就列在表單正上方（那才是修正的地方），
      // 兩處都講同一件事只會讓畫面變吵。
      return c.html(
        await slotPageHtml(user, slot, {
          tab: "config",
          values: formValues,
          configErrors,
          canTest: await canTest(slot),
        }),
      );
    }

    /**
     * `x-immutable`：存過一次就鎖住的值（向量嵌入的模型與端點就是這種 ——
     * 模型換了，維度就變，舊向量全部不可比，而**不會有任何錯誤**）。
     *
     * 比對在寫入之前、整份不寫：跟欄位驗證失敗走同一條路。寫了一半再回錯誤，
     * 資料庫就從一個沒人確認過的狀態出發。
     */
    const immutableKeys = (configDoc?.fields ?? [])
      .filter((field) => field.immutable)
      .map((field) => field.key);
    const conflicts = await findImmutableConflicts(
      deps.store,
      installation.id,
      immutableKeys,
      config,
    );
    if (conflicts.length > 0) {
      return c.html(
        await slotPageHtml(user, slot, {
          tab: "config",
          values: formValues,
          configErrors: conflicts.map(
            (item) =>
              `${item.key} ${t("已鎖定為「")}${String(item.value ?? "")}${t("」（")}${new Date(
                item.lockedAt,
              ).toISOString().slice(0, 10)}${t("）：這次輸入的是「")}${String(
                item.nextValue ?? "",
              )}${t("」。這個值一改，用舊值產生的資料就對不上了 —— 真要換請先按「解除鎖定」。")}`,
          ),
          canTest: await canTest(slot),
        }),
        409,
      );
    }

    // 到這裡表單值已經驗證完、鎖也檢查過了，才輪到 cube 決定「這份設定怎麼存」。
    // `saveSetting()` 收的是**整份表單狀態**（沒提交的欄位沿用原值），回的是要
    // 落庫的兩包；沒實作就維持平台按 schema 切的那一份（既有 cube 不用改）。
    const saveRuntime = await resolveCubeRuntime(deps, installation);
    const saveOutcome = await runCubeSaveSetting(
      installation,
      saveRuntime.module,
      composedSettingValues(saveRuntime.flat, configDoc, { config, secrets: secretsToWrite }),
      saveRuntime.secretKeys,
    );
    if (!saveOutcome.ok) {
      if (lastParse) formValues = formValuesWithSecrets(lastParse.values, lastParse.secrets);
      return c.html(
        await slotPageHtml(user, slot, {
          tab: "config",
          values: formValues,
          configErrors: saveOutcome.errors,
          canTest: await canTest(slot),
        }),
        400,
      );
    }
    if (saveOutcome.data) config = saveOutcome.data;
    // 思考對照表跟著設定一起存（存檔才是唯一落庫的地方）。這顆 Cube 的
    // `saveSetting()` 回的是「完整狀態」，會把舊的 `_capabilities` 一起帶回來；
    // 對不上時要**明確刪掉**，否則換了端點／模型／額外參數之後，舊的對照表還會
    // 留在 `config_json` 裡，下次執行被當成這一組設定量到的（v2.11.8）。
    if (requiresCapability) {
      if (savedProfile) config = { ...config, _capabilities: savedProfile };
      else delete config._capabilities;
      // v2.11.18：鏈上每一顆自己的對照表（沒實作 fallbackModels 的 cube 只會拿到主模型
      // 那一份；cube 讀不到 `_capabilitiesByModel` 時行為與以前完全相同）。
      const byModel = await capabilityByModel(deps, config);
      if (byModel) config = { ...config, _capabilitiesByModel: byModel };
      else delete config._capabilitiesByModel;
    }
    // `undefined` ＝ cube 沒有要覆寫（它沒實作 `saveSetting`，或只回了 data）：
    // 那就沿用平台按 schema 切出來的 `secretsToWrite`，不是「清空」。
    if (saveOutcome.secrets) {
      for (const key of Object.keys(secretsToWrite)) delete secretsToWrite[key];
      for (const [key, value] of Object.entries(saveOutcome.secrets)) secretsToWrite[key] = value;
    }

    await deps.store.run(
      "UPDATE cube_installations SET config_json = ? WHERE id = ?",
      JSON.stringify(config),
      installation.id,
    );
    // 存進去之後才記鎖：第一次看到這個欄位時寫下這次的值（之後任何入口都拿它比）。
    const newlyLocked = await recordImmutableSettings(
      deps.store,
      installation.id,
      immutableKeys,
      config,
    );
    // 改了上線網址＝換了一台上線：舊申請（連同那把金鑰對）已經沒有意義。
    // 只比 `baseUrl`，其他參數（逾時、要不要帶金鑰）改了不該讓申請作廢。
    if (
      slot === UPLINE_SLOT &&
      String((config as Record<string, unknown>).baseUrl ?? "") !==
        String((installation.config ?? {}).baseUrl ?? "")
    ) {
      await resetUplineApplication(deps);
    }
    for (const [key, value] of Object.entries(secretsToWrite)) {
      await upsertInstallationSecret(
        deps.store,
        installation.id,
        key,
        encryptSecret(value, deps.config.masterKey),
      );
    }
    // 存完就重載：保留天數／每頁筆數是載入時交給 cube 的，不重載就還是舊行為。
    await reloadPlatformSlot(deps, slot);
    const results = await verifyBoundScope(deps.store);
    const failed = results.filter((result) => !result.ok);
    await writeAudit(deps.store, {
      actorType: "user",
      actorId: user.id,
      action: "binding.platform.settings",
      resource: slot,
      result: failed.length === 0 ? "ok" : "error",
      detail: {
        slot,
        secretUpdated: Object.keys(secretsToWrite).length > 0,
        capabilityProbe: Boolean(savedProfile),
      },
    });
    // 契約驗證失敗就回表格帶錯；驗證通過再導走。設定已經寫進去了，訊息要說清楚。
    if (failed.length > 0) {
      return c.html(
        await slotPageHtml(user, slot, {
          tab: "config",
          values: formValues,
          canTest: await canTest(slot),
          error: `${t("設定已儲存，但契約驗證未通過：")}${failed.flatMap((item) => item.reasons).join(t("；"))}`,
        }),
      );
    }
    // 必填還沒填齊就是「待設定」：這不是錯誤（其他欄位真的存好了），但也不能
    // 回一句「設定已儲存」就結束 —— 管理員會以為做完了，然後盯著一顆永遠橘燈的
    // 插槽找原因。缺哪些欄位由那顆 Cube 的 schema 決定（`required`），平台不猜。
    const readiness = configDoc
      ? configReadiness(
          configDoc,
          config,
          await _listSecretNames(deps.store, installation.id),
        )
      : null;
    if (readiness?.judgeable && !readiness.configured) {
      return c.html(
        await slotPageHtml(user, slot, {
          tab: "config",
          values: formValues,
          warn: `${t("設定已儲存，但還缺")} ${readiness.missing.join(t("、"))}${t("：這個插槽會一直顯示「待設定」。補上之後再按一次「儲存設定」。")}`,
        }),
        200,
        // 頁面裡可能帶著剛貼的金鑰，不進任何快取。
        { "cache-control": "no-store" },
      );
    }
    const saved =
      newlyLocked.length > 0
        ? `${t("設定已儲存；")}${newlyLocked.join(t("、"))} ${t("從此鎖住（")}${newlyLocked.length} ${t("個欄位，存過一次就不能再改，要換得先解除鎖定）")}`
        : t("設定已儲存");
    return c.redirect(`/bindings/${slot}?tab=config&ok=${encodeURIComponent(saved)}`);
  });

  /**
   * 上線插槽「給不給下線用」（出向，`services/upline-access.ts`）。
   *
   * 與 `/bindings/:slot/settings` 分開：那條寫的是**這顆 Cube 的設定**
   * （`config_json`），這條寫的是**平台對下線的態度**（`settings`）。
   * 混在一起會讓「存 Cube 設定」順手改到對外政策。
   *
   * 只影響對外廣告的 `upline.provides`，不影響這一台自己用哪一顆。
   */
  router.post("/bindings/:slot/upline-access", async (c) => {
    const user = requireOwner(c);
    const slot = c.req.param("slot");
    if (!UPLINE_SLOTS.includes(slot)) {
      throw Errors.notFound(
        `${slot} ${t("不是可以給下線的插槽（只有")} ${UPLINE_SLOTS.join(t("／"))}${t("）")}`,
      );
    }
    const body = await c.req.parseBody();
    const mode = String(body.mode ?? "");
    if (!isUplineAccess(mode)) {
      throw Errors.badRequest(t("「給下線用」只有兩種：給（fallback）、不給（off）"));
    }
    const before = await uplineAccessFor(deps.store, slot);
    await saveUplineAccess(deps.store, slot, mode);
    await writeAudit(deps.store, {
      actorType: "user",
      actorId: user.id,
      action: "upline.access",
      resource: slot,
      result: "ok",
      // 稽核只收白名單欄位（`sanitizeDetail`）：`enabled` ＝「給不給」。
      // 舊值不必寫 —— 每一筆記的都是「改完之後的狀態」，照時間排就看得出翻過幾次。
      detail: { slot, enabled: mode !== "off" },
    });
    const message =
      before === mode
        ? `${t("沒有改變（")}${mode}${t("）")}`
        : `${t("已改成「")}${mode === "off" ? t("不給") : t("給")}${t("下線用」")}`;
    return c.redirect(`/bindings/${slot}?tab=config&ok=${encodeURIComponent(message)}`);
  });

  // 測試設定：用表單上的值真的打一次請求（不儲存），結果直接畫回同一頁。
  //
  // 平台**沒有**任何一個插槽的測試邏輯：能不能連、要打哪條路徑、缺什麼欄位，都是
  // 那顆 Cube 在 `probe(ctx)` 裡自己決定的事（AI 的測試就是打開
  // `/chat/completions` 送一個 `max_tokens: 1` 的請求）。
  router.post("/bindings/:slot/test", async (c) => {
    // 開發者沒有單插槽詳細頁（那一頁是系統工作區的綁定與設定），回自己的列表。
    const user = requireOwner(c);
    return await schemaSlotProbe(user, c.req.param("slot"), c);
  });

  /**
   * 決策模型插槽的「測試」：**一次一步**，回 JSON。
   *
   * 為什麼不沿用 `/bindings/:slot/test`：那一條是 cube 的 `probe()`，一次呼叫、
   * 一個結果，而決策測試要跑四次（暖機 ＋ 三種題型），純 CPU 的模型每題可能十幾
   * 秒。切成四次，畫面才能邊跑邊說「現在在測什麼」，也不必讓一個請求撐到一分鐘。
   *
   * 跟既有測試同一組原則：用**表單上的值**、不存檔、驗證不過就不連。每一趟都只
   * 呼叫那顆 cube 的 `decide()`（能力 `systemone.decide`），端點路徑與請求形狀
   * 仍由 cube 自己處理。
   */
  router.post("/bindings/:slot/decision-test", async (c) => {
    const user = requireOwner(c);
    const slot = c.req.param("slot");
    const fail = (message: string) => c.json({ ok: false, message }, 400 as never);

    const installation = await bindingInstallation(slot);
    if (!installation) {
      return fail(t("這個插槽還沒綁定 Cube，先在「綁定與版本」選一個版本"));
    }
    if (!decisionTestSupported(installation)) {
      return fail(t("這顆 Cube 沒有宣告 systemone.decide，不能做決策測試"));
    }
    const schemaResult = loadConfigSchema(deps.config.paths, installation.version);
    if (!schemaResult.ok) {
      return fail(`${t("讀不到這顆 Cube 的設定 schema：")}${schemaResult.reason}`);
    }
    const body = await c.req.parseBody();
    const step = String(body.step ?? "");
    if (!DECISION_TEST_STEPS.some((item) => item === step)) {
      return fail(`${t("不認得的測試步驟「")}${step}${t("」（只接受")} ${DECISION_TEST_STEPS.join(t("／"))}${t("）")}`);
    }
    const parsed = await candidateSettings(installation, schemaResult.doc, body);
    if (parsed.errors.length > 0) {
      return fail(parsed.errors.join(t("；")));
    }
    // 必填金鑰還沒填就別連：cube 一定失敗，而「連不上」會蓋掉真正的原因。
    const missing = schemaResult.doc.fields.filter(
      (field) => field.writeOnly && field.required && !parsed.secrets[field.key],
    );
    if (missing.length > 0) {
      return fail(`${t("測試需要金鑰：請先填")} ${missing.map((secret) => secret.label).join(t("、"))}`);
    }

    const outcome = await runDecisionTestStep(deps, installation, {
      config: parsed.config,
      secrets: parsed.secrets,
      step: step as DecisionTestStep,
    });
    await writeAudit(deps.store, {
      actorType: "user",
      actorId: user.id,
      action: "binding.decision.test",
      resource: slot,
      result: outcome.ok ? "ok" : "error",
      // 只寫白名單欄位（平台 §4：稽核不得出現自由文字）：哪一步、多久。
      detail: {
        slot,
        cubeId: installation.version.cubeId,
        cubeVersion: installation.version.version,
        step: outcome.step,
        latencyMs: outcome.ms,
      },
    });
    // 回應可能帶著端點位址等設定相關的錯誤，不進任何快取。
    return c.json(outcome, 200, { "cache-control": "no-store" });
  });

  /**
   * 把綁定頁對話框跑完的 agent 結果寫進 `model_tests`（`kind=agent`）。
   *
   * 為什麼要一支專屬端點：這裡的模型身分**只能**從能力偵測的 `profile.forConfig`
   * 得知（平台平常不認得設定欄位），而那一步剛好在同一輪測試裡跑過 —— 讓前端把
   * profile 帶回來，比對「這次測的端點與模型」再寫入，比事後猜哪顆模型準。
   *
   * 分數與判定由伺服器算（`summarizeRun()`／`modelTestVerdict()`），前端只回報
   * 每一步的原始結果。
   */
  router.post("/bindings/:slot/agent-test/save", async (c) => {
    const user = requireOwner(c);
    const slot = c.req.param("slot");
    const installation = await bindingInstallation(slot);
    if (!installation) {
      return c.json({ ok: false, message: t("這個插槽還沒綁定 Cube") }, 400 as never);
    }
    if (!aiTestSupported(installation)) {
      return c.json({ ok: false, message: t("這顆 Cube 沒有宣告 ai.provider，不能記錄 agent 測試") }, 400 as never);
    }
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const steps = Array.isArray(body.steps) ? (body.steps as RunStepResult[]) : [];
    if (steps.length === 0) {
      return c.json({ ok: false, message: t("沒有步驟結果，不能記錄這一輪") }, 400 as never);
    }
    // 前端帶回來的 profile 優先（那就是這一輪測的設定）；沒有就用已存的那一份。
    const submitted =
      typeof body.profile === "string" && body.profile.trim()
        ? (JSON.parse(body.profile) as Record<string, unknown> | null)
        : null;
    const forConfig =
      submitted && typeof submitted.forConfig === "object" && submitted.forConfig
        ? (submitted.forConfig as Record<string, unknown>)
        : null;
    const identity = {
      baseUrl: String(forConfig?.baseUrl ?? capabilityForConfig(installation).baseUrl),
      model: String(forConfig?.model ?? capabilityForConfig(installation).model),
    };
    if (!identity.model) {
      return c.json(
        {
          ok: false,
          message: t("這輪沒有推理能力偵測的結果，不知道這顆模型叫什麼；先到「模型測試」測一輪再存。"),
        },
        400 as never,
      );
    }
    const summary = summarizeRun("agent", steps);
    // 推理能力那一份 profile 一起存：之後在設定頁挑到這顆模型時，存檔直接沿用它
    // （v2.01.18）。沒有那一步（舊呼叫端）就照樣不存。v2.11.8 起設定頁已沒有這個
    // 對話框，端點留給既有腳本。
    const capabilityProfile = capabilityProfileFromSteps(steps);
    const record = await saveModelTest(deps.store, deps.config.masterKey, {
      kind: "agent",
      modelType: "chat",
      slot,
      cubeId: installation.version.cubeId,
      cubeVersion: installation.version.version,
      baseUrl: identity.baseUrl,
      model: identity.model,
      source: "binding",
      score: summary.score,
      total: summary.total,
      vision: summary.vision,
      capabilities: summary.capabilities,
      metrics: summary.metrics,
      details: capabilityProfile
        ? { ...summary.details, capabilityProfile }
        : summary.details,
      actorId: user.id,
    });
    await writeAudit(deps.store, {
      actorType: "user",
      actorId: user.id,
      action: "model.test.save",
      resource: slot,
      result: "ok",
      detail: {
        slot,
        cubeId: installation.version.cubeId,
        cubeVersion: installation.version.version,
        count: record.score ?? 0,
      },
    });
    return c.json({ ok: true, record }, 200, { "cache-control": "no-store" });
  });

  /**
   * AI 插槽的「測試」：**一次一步**，回 JSON（暖機 → 首字延遲 → 生成速度）。
   *
   * 為什麼不沿用 `/bindings/:slot/test`：那一條是 cube 的 `probe()`，送
   * `max_tokens: 1`，只證明「端點通、金鑰對」—— 量不到「第一個字要等多久」與
   * 「每秒幾個 token」，而那兩件事才是「這個模型值不值得用」的答案。切成幾次小
   * 請求，畫面才能邊跑邊說「現在在測什麼」，慢模型也不會讓一個請求撐到分鐘。
   *
   * 跟既有測試同一組原則：用**表單上的值**、不存檔、驗證不過就不連。每一趟都只
   * 呼叫那顆 cube 的 `chat()`／`stream()`（插槽 API），端點路徑與請求形狀仍由
   * cube 自己處理。
   */
  router.post("/bindings/:slot/ai-test", async (c) => {
    const user = requireOwner(c);
    const slot = c.req.param("slot");
    const fail = (message: string) => c.json({ ok: false, message }, 400 as never);

    const installation = await bindingInstallation(slot);
    if (!installation) {
      return fail(t("這個插槽還沒綁定 Cube，先在「綁定與版本」選一個版本"));
    }
    if (!aiTestSupported(installation)) {
      return fail(t("這顆 Cube 沒有宣告 ai.provider，不能做 AI 模型測試"));
    }
    const schemaResult = loadConfigSchema(deps.config.paths, installation.version);
    if (!schemaResult.ok) {
      return fail(`${t("讀不到這顆 Cube 的設定 schema：")}${schemaResult.reason}`);
    }
    const body = await c.req.parseBody();
    const step = String(body.step ?? "");
    // 綁定頁的對話框現在送 agent 那一組；沿用同一支 runner，所以驗證用三組的聯集
    // （舊頁面還送 quality 也照樣能跑 —— 不要因為改題庫就讓開著的舊分頁壞掉）。
    if (!MODEL_TEST_STEPS.some((item) => item === step)) {
      return fail(`${t("不認得的測試步驟「")}${step}${t("」（只接受")} ${MODEL_TEST_STEPS.join(t("／"))}${t("）")}`);
    }
    const parsed = await candidateSettings(installation, schemaResult.doc, body);
    if (parsed.errors.length > 0) {
      return fail(parsed.errors.join(t("；")));
    }
    // 測速與品質要沿用「剛剛能力偵測」的結果（能力步驟本身不需要，但無害）。
    // 表單帶回來的優先；沒有就用已存的那一份。
    const submittedProfile = parseCapabilityProfile(body._capabilities);
    const savedProfile =
      installation.config._capabilities &&
      typeof installation.config._capabilities === "object" &&
      !Array.isArray(installation.config._capabilities)
        ? (installation.config._capabilities as Record<string, unknown>)
        : null;
    if (submittedProfile) parsed.config._capabilities = submittedProfile;
    else if (savedProfile) parsed.config._capabilities = savedProfile;
    // 必填金鑰還沒填就別連：cube 一定失敗，而「連不上」會蓋掉真正的原因。
    const missing = schemaResult.doc.fields.filter(
      (field) => field.writeOnly && field.required && !parsed.secrets[field.key],
    );
    if (missing.length > 0) {
      return fail(`${t("測試需要金鑰：請先填")} ${missing.map((secret) => secret.label).join(t("、"))}`);
    }

    const outcome = await runAiTestStep(deps, installation, {
      config: parsed.config,
      secrets: parsed.secrets,
      step: step as AiTestStep,
    });
    await writeAudit(deps.store, {
      actorType: "user",
      actorId: user.id,
      action: "binding.ai.test",
      resource: slot,
      result: outcome.ok ? "ok" : "error",
      // 只寫白名單欄位（平台 §4：稽核不得出現自由文字）：哪一步、多久。
      detail: {
        slot,
        cubeId: installation.version.cubeId,
        cubeVersion: installation.version.version,
        step: outcome.step,
        latencyMs: outcome.firstTokenMs ?? outcome.ms,
      },
    });
    // 回應可能帶著端點位址等設定相關的錯誤，不進任何快取。
    return c.json(outcome, 200, { "cache-control": "no-store" });
  });


  // 抓取動態選項（`x-options-source` 宣告的欄位，例如資料庫清單）。
  //
  // 回 JSON 而不是重畫整頁：按鈕只該更新那一個欄位，重畫整頁會讓使用者剛剛填到
  // 一半的其他欄位（尤其還沒存的金鑰）全部回到已儲存的值 —— 跟 AI 的「抓取模型」同一個理由。
  //
  // 用**表單上的值**去問（不是已存的值）：第一次設定時資料庫根本還沒存過，只有表單上有。
  router.post("/bindings/:slot/config/options", async (c) => {
    // 開發者沒有單插槽詳細頁（那一頁是系統工作區的綁定與設定），回自己的列表。
    const user = requireOwner(c);
    const slot = c.req.param("slot");
    if (!(await slotDef(deps.store, slot))) {
      throw Errors.notFound(`${t("插槽")} ${slot} ${t("尚未安裝（請先到「我的貨架」安裝插槽定義）")}`);
    }
    const source = String(c.req.query("source") ?? "").trim();
    if (!source) {
      return c.json(
        { error: { code: "cube.options_source", message: t("缺少要抓取的選項來源（source）") } },
        400 as never,
      );
    }
    const installation = await bindingInstallation(slot);
    if (!installation) {
      return c.json(
        { error: { code: "cube.no_installation", message: t("這個插槽還沒綁定 Cube") } },
        400 as never,
      );
    }
    const schemaResult = loadConfigSchema(deps.config.paths, installation.version);
    if (!schemaResult.ok) {
      return c.json(
        { error: { code: "cube.schema_invalid", message: `${t("讀不到設定 schema：")}${schemaResult.reason}` } },
        400 as never,
      );
    }
    const doc = schemaResult.doc;
    // 只接受 schema 真的宣告過的來源：不接受任意字串轉給 cube。
    if (!doc.fields.some((field) => field.optionsFrom === source)) {
      return c.json(
        { error: { code: "cube.options_unknown", message: `${t("這顆 Cube 沒有「")}${source}${t("」這種選項來源")}` } },
        400 as never,
      );
    }

    const body = await c.req.parseBody();
    const parsed = await candidateSettings(installation, doc, body);
    const result = await runCubeOptions(deps, installation, {
      source,
      config: parsed.config,
      secrets: parsed.secrets,
    });

    await writeAudit(deps.store, {
      actorType: "user",
      actorId: user.id,
      action: "binding.platform.options",
      resource: slot,
      result: result.ok ? "ok" : "error",
      detail: {
        slot,
        source,
        cubeId: installation.version.cubeId,
        count: result.ok ? result.options.length : 0,
      },
    });

    if (!result.ok) {
      return c.json(
        { error: { code: "cube.options_failed", message: result.message } },
        502 as never,
      );
    }
    // 模型清單（AI／嵌入／決策插槽的 `model` 欄）補上測試結論與冠軍：綁定時使用者
    // 看到的就是這份清單，而名字本身看不出哪一顆跑得動、哪一顆最好（v2.01.13）。
    let options = result.options;
    let note = "";
    const kind = modelTestKindOfSlot(slot);
    const baseUrl = typeof parsed.config.baseUrl === "string" ? parsed.config.baseUrl : "";
    if (source === "models" && kind && baseUrl) {
      const highlights = await modelHighlights(deps.store, { baseUrl, kind });
      options = options.map((option) => ({
        value: option.value,
        label: modelOptionLabel(option.label, highlights.get(normalizeModelName(option.value)), kind),
      }));
      const champion = [...highlights.values()].find((item) => item.champion);
      // 冠軍不在這份清單裡（端點已經拿掉那顆、或那顆是另一台機器測的）就不提，
      // 免得使用者在下拉選單裡找不到被推薦的那一顆。
      if (champion && options.some((option) => option.value === champion.model)) {
        const speed = modelSpeedText(kind, {
          tokensPerSecond: champion.tokensPerSecond,
          medianMs: champion.medianMs,
        });
        // 冠軍是**分數**最高（v2.01.23）：寫「測過最快的」會讓人以為快就好。
        note = `${t("🏆 冠軍是「")}${champion.model}${t("」")}${speed ? `${t("（")}${speed}${t("）")}` : ""} ${t("—— 這個端點上分數最高的")}${MODEL_TEST_KIND_LABELS[kind]}${t("（品質 70%＋速度 30%）。")}`;
      }
    }
    return c.json({ options, note });
  });

  /**
   * 市集＝**上線**的市集（入向），不是這台機器人自己的貨。
   *
   * 自己那顆（`marketplace` 插槽）是**出向**的：它把「我的貨架」端給下線，這頁
   * 不該讀它 —— 讀它就是第二個 `/shelf`。所以這頁的來源只有一個：**上線插槽綁的
   * 那顆 Cube**。沒綁上線就沒有來源（不退回任何本地目錄，規格 §4）。
   *
   * 左側選單也照同一條規則藏起來（`views/layout.ts`）；直接打網址的人會看到
   * 「還沒有上線」的空狀態，而不是一個假裝有貨的頁面。
   */
  router.get("/marketplace", async (c) => {
    const user = requireOwner(c);
    let error: string | null = c.req.query("error") ?? null;
    // 先刷新上線狀態：選單是模組快取，這裡讀一次順便把它跟上資料庫。
    const upline = await loadUplineState(deps);
    // 上線跟出向的 `marketplace` 綁的是**同一份安裝**＝拿自己的貨架當上線，那這頁
    // 列出來的就是自己的貨（使用者 2026-11-28 特別在意這件事：「那頁不該是第二個
    // /shelf」）。不擋，但要講出來 —— 管理員很可能只是選錯了下拉選單。
    //
    // 這個判斷在抓清單之前就要有：自己的貨架是**本機檔案**，不能走暫存，否則剛上架
    // 的貨要等五分鐘才出現。
    const outbound = await getBinding(deps.store, MARKETPLACE_SLOT);
    const selfReferential =
      Boolean(upline.installationId) && upline.installationId === outbound?.installation_id;
    // `?refresh=1`：現在就重連上線（清單有暫存，五分鐘內不會自己重抓）。
    const refresh = c.req.query("refresh") === "1";
    let loaded: LoadedMarketplace | null = null;
    let entries: MarketplaceCubeEntry[] = [];
    let listingStates: Record<string, MarketplaceListingState> | undefined;
    let cacheNote: string | null = null;
    try {
      loaded = await loadMarketplace(deps);
      if (loaded) {
        // 清單走暫存（`services/upline-cache.ts`）：五分鐘內不重抓，上線斷線時退回
        // 上次看到的清單並把原因帶回畫面。
        //
        // 清單本身可能**只有 id 與版本**（上線 v1.2 的庫存）：那是「有沒有新商品／
        // 有沒有更新的商品」需要的全部。要畫卡片的名稱、說明、歷史版本才去問明細，
        // 而且只有「新商品」與「可更新」那幾筆才問。
        const listing = await listUplineEntries(deps, loaded, {
          fresh: selfReferential || refresh,
        });
        cacheNote = listing.warning ?? null;
        // 畫面上不會出現的狀態就不必為它問明細（`?state=same` 不必抓新商品的說明）。
        const requestedState = c.req.query("state");
        const only =
          requestedState === "new" || requestedState === "update" || requestedState === "same"
            ? requestedState
            : null;
        const enriched = await enrichMarketplaceListing(deps, loaded, listing.entries, { only });
        entries = enriched.rows.map((row) => row.entry);
        listingStates = Object.fromEntries(
          enriched.rows.map((row) => [row.entry.id, row.state]),
        ) as Record<string, MarketplaceListingState>;
        if (enriched.failedDetails > 0) {
          const note = `${t("有")} ${enriched.failedDetails} ${t("筆的明細讀不到（上線的 detail 回應不正常），那幾張卡只有 id 與版本")}`;
          cacheNote = cacheNote ? `${cacheNote}${t("；")}${note}` : note;
        }
        // 把問到的明細併回暫存：同一個五分鐘視窗裡再開一次這頁，連明細都不必重問。
        rememberUplineEntries(deps, loaded, entries);
      }
    } catch (cause) {
      // 上線壞掉（連不上、回的格式不對、綁錯一顆不是市集的 Cube）不該讓整頁 500：
      // 空狀態要說得出「上線現在怎麼了」。
      error = `${t("讀取上線的市集失敗：")}${(cause as Error).message}`;
    } finally {
      // 上線是插槽 Cube：每次載入都是新實例，用完一定放掉。
      await loaded?.close?.();
    }
    // 已安裝識別碼：Cube 帶版本，Skill / Assistant 是 `<kind>.<slug>`（見 `views/admin.ts`）。
    // 插槽另外處理：它是就地更新（同一個 key 換版本），所以比的是版本而不是有無。
    const [slots, cubeVersions, skills, assistants] = await Promise.all([
      listSlots(deps.store),
      listCubeVersions(deps.store),
      listSkills(deps.store),
      listAssistants(deps.store),
    ]);
    const installedSlotVersions = Object.fromEntries(
      slots.map((slot) => [slot.resourceId, slot.version]),
    );
    const installedRefs = [
      ...cubeVersions.map((version) => `${version.cubeId}@${version.version}`),
      ...skills.map((skill) => `skill.${skill.slug}`),
      ...assistants.map((assistant) => `assistant.${assistant.slug}`),
    ];
    // Skill / Assistant 的版本狀態：來源版本、有沒有本機修改、市集上的最新版。
    const resourceStates = officialResourceStatesFrom(skills, assistants, entries);
    // Cube 的「綁定中／已下載未綁定／有幾個工作區在用」：卡片要講清楚自己按下去
    // 會改到誰（只改平台綁定，不動工作區）。
    const cubeStates = await cubeInstallStates(deps.store);
    return c.html(
      adminMarketplacePage({
        user,
        available: Boolean(loaded),
        upline,
        selfReferential,
        cacheNote,
        entries,
        installedRefs,
        installedSlotVersions,
        resourceStates,
        cubeStates,
        filterType: c.req.query("type") ?? null,
        listingStates,
        showState: c.req.query("state") ?? null,
        page: Number.parseInt(c.req.query("page") ?? "1", 10) || 1,
        ok: c.req.query("ok") ?? null,
        error,
      }),
    );
  });

  /**
   * 單一商品的詳細頁（列表卡片的名稱點進來）。
   *
   * 只問**一筆**明細：走 `findMarketplaceEntry()`（有 `describeCube()` 就一個
   * 請求）。從列表點進來時那一筆通常已經在暫存裡，所以這一頁幾乎不產生上線流量。
   *
   * 找不到時回 **404**（不是 200 配一句話）：這一頁的網址本身就是「這一筆」，
   * 上線沒有它就真的沒有 —— 書籤、分享出去的連結要能誠實地說它不在了。
   */
  router.get("/marketplace/:id", async (c) => {
    const user = requireOwner(c);
    const id = c.req.param("id");
    const upline = await loadUplineState(deps);
    let loaded: LoadedMarketplace | null = null;
    let entry: MarketplaceCubeEntry | null = null;
    let error: string | null = null;
    try {
      loaded = await loadMarketplace(deps);
      if (loaded) entry = await findMarketplaceEntry(loaded, id);
    } catch (cause) {
      error = `${t("讀取上線的資料失敗：")}${(cause as Error).message}`;
    } finally {
      await loaded?.close?.();
    }

    // 已安裝狀態與列表頁共用同一套判定（`marketplaceActionKit()` 在 view 那一側）。
    const [slots, cubeVersions, skills, assistants] = await Promise.all([
      listSlots(deps.store),
      listCubeVersions(deps.store),
      listSkills(deps.store),
      listAssistants(deps.store),
    ]);
    const installedSlotVersions = Object.fromEntries(
      slots.map((slot) => [slot.resourceId, slot.version]),
    );
    const resourceStates = officialResourceStatesFrom(skills, assistants, entry ? [entry] : []);
    const cubeStates = await cubeInstallStates(deps.store);
    // 貨架上已經有這一筆嗎：下載過不等於裝過（下載只進資源庫／貨架），
    // 兩件事分開講才不會讓人以為按過下載就已經生效。
    let localVersion: string | null = null;
    try {
      localVersion = readShelfIndex(deps).find((item) => item.id === id)?.version ?? null;
    } catch {
      localVersion = null;
    }

    const html = adminMarketplaceDetailPage({
      user,
      available: Boolean(loaded),
      upline,
      entry,
      missingId: id,
      localVersion,
      installedRefs: [
        ...cubeVersions.map((version) => `${version.cubeId}@${version.version}`),
        ...skills.map((skill) => `skill.${skill.slug}`),
        ...assistants.map((assistant) => `assistant.${assistant.slug}`),
      ],
      installedSlotVersions,
      resourceStates,
      cubeStates,
      error,
    });
    return c.html(html, entry ? 200 : 404);
  });

  router.post("/marketplace/:id/download", async (c) => {
    const user = requireOwner(c);
    const loaded = await loadMarketplace(deps);
    if (!loaded) {
      throw Errors.badRequest(
        t("這台還沒有上線：先到「上線插槽」綁一顆市集 Cube。要安裝自己手上的 zip，請到「我的貨架」"),
      );
    }
    const cubeId = c.req.param("id");
    // 卡片可以指定版本（「其他版本」清單）；降級要第二次確認，不帶 confirm 不給裝。
    const body = await c.req.parseBody();
    const requested = String(body.version ?? "").trim() || undefined;
    const confirmed = String(body.confirm ?? "") === "1";
    try {
      // 下載前一定重抓：暫存清單說某一版還在，不代表上線還有那一版 ——
      // 拿舊清單去抓，錯的會是「版本不存在」這種看不出原因的錯。
      // 走 `findMarketplaceEntry()`：有 `describeCube()` 就只問那一筆（一次請求，
      // 而且拿到的就是**完整**條目 —— 清單現在只有 id 與版本，比不出舊版）。
      const entry = await findMarketplaceEntry(loaded, cubeId);
      if (!entry) throw Errors.notFound(t("市集沒有此項目"));
      const kind = entry.kind ?? "cube";
      const target = requested ?? entry.version;
      if (!entryVersions(entry).some((item) => item.version === target)) {
        throw Errors.marketplaceVersionUnavailable(entry.id, target);
      }

      // 降級：市集保留舊版是「有問題自己裝回去」的路，不是要偷偷降級。
      const installedVersion = await installedVersionOf(deps, entry);
      if (installedVersion && !confirmed) {
        const cmp = compareVersions(target, installedVersion);
        if (cmp !== null && cmp < 0) {
          throw new AppError(
            "resource.downgrade_confirm",
            409,
            `${t("市集版 v")}${target} ${t("比目前安裝的 v")}${installedVersion} ${t("舊；確定要降級請在版本清單再按一次")}`,
          );
        }
      }

      const outcome = await downloadMarketplaceEntry(deps, loaded, entry, undefined, {
        version: requested,
      });
      // Cube 的「更新」：安裝完就把**平台**的綁定換到新版本（工作區不代為更新）。
      const rebound =
        kind === "cube" ? await rebindPlatformCubeVersion(deps, entry.id, outcome.version) : null;
      await writeAudit(deps.store, {
        actorType: "user",
        actorId: user.id,
        action: "marketplace.download",
        resource: `${entry.id}@${outcome.version}`,
        result: "ok",
        detail: {
          cubeId: entry.id,
          cubeVersion: outcome.version,
          fromVersion: outcome.previousVersion ?? null,
          downgrade: target !== entry.version ? true : undefined,
          rebound: rebound?.rebound.length ? rebound.rebound : undefined,
          // 誰給的、有沒有對過 checksum：出問題時這一欄才答得出「裝進去的東西
          // 是不是清單上說的那一份」。
          checksum: outcome.checksum,
        },
      });

      let verifyNote = "";
      if (kind === "slot") {
        const failed = (await verifyBoundScope(deps.store)).filter((result) => !result.ok);
        if (failed.length > 0) {
          verifyNote = `${t("；但有")} ${failed.length} ${t("個既有綁定未通過重驗：")}${failed
            .flatMap((item) => item.reasons)
            .join(t("；"))}`;
        }
      }

      let message: string;
      if (kind === "cube") {
        const parts = [outcome.created ? `${t("已下載")} ${outcome.ref}` : `${outcome.ref} ${t("已存在")}`];
        for (const item of rebound?.rebound ?? []) {
          parts.push(`${item.slot} ${t("已從 v")}${item.from} ${t("換到 v")}${item.to}`);
        }
        for (const item of rebound?.skipped ?? []) {
          parts.push(`${item.slot} ${t("未切換（")}${item.reason}${t("）")}`);
        }
        if ((rebound?.rebound.length ?? 0) === 0 && (rebound?.skipped.length ?? 0) === 0) {
          parts.push(t("要到綁定頁選用這個版本"));
        }
        if (rebound && rebound.workspaceInstalls > 0) {
          parts.push(`${rebound.workspaceInstalls} ${t("個工作區安裝仍使用舊版（不代為更新）")}`);
        }
        message = parts.join(t("；")) + verifyNote;
      } else if (kind === "slot") {
        message = outcome.created
          ? `${t("已安裝插槽定義：")}${outcome.ref}`
          : `${t("已更新插槽定義：")}${outcome.ref}${t("（v")}${outcome.version}${t("）")}` + verifyNote;
      } else {
        const previous = installedVersion ?? outcome.previousVersion ?? null;
        message = outcome.created
          ? `${t("已安裝")} ${outcome.kind}${t("：")}${outcome.ref}`
          : `${t("已更新")} ${outcome.kind}${t("：")}${outcome.ref}${t("（")}${previous ?? t("版本未記錄")} → v${outcome.version}${t("）")}`;
      }
      // 驗過就安靜，沒得驗就要講：上線沒給 checksum 時，這份位元組只靠 TLS 背書。
      if (outcome.checksum === "missing") {
        message += t("（上線沒有提供這個版本的 checksum，內容未經驗證）");
      }
      return c.redirect(
        `/marketplace?${verifyNote ? "error" : "ok"}=${encodeURIComponent(message)}`,
      );
    } catch (cause) {
      const message = cause instanceof AppError ? cause.message : (cause as Error).message;
      await writeAudit(deps.store, {
        actorType: "user",
        actorId: user.id,
        action: "marketplace.download",
        resource: cubeId,
        result: "error",
        detail: {
          errorCode: cause instanceof AppError ? cause.code : "cube.invalid_zip",
          requested,
        },
      });
      return c.redirect(
        `/marketplace?error=${encodeURIComponent(`${t("下載失敗：")}${message}`)}`,
      );
    } finally {
      // 上線是插槽 Cube：下載成功或失敗都要放掉這個實例。
      await loaded.close?.();
    }
  });

  /**
   * 這個市集條目「已經裝的是哪一版」：降級要看它，不是在比「市集版本 vs 市集版本」。
   *
   * - Cube：平台綁定的版本優先（更新要換的就是它）；沒綁定就取已安裝的最高版本。
   * - 插槽：`slots.version`。
   * - Skill / Assistant：`source_version`。
   */
  async function installedVersionOf(
    deps: Deps,
    entry: MarketplaceCubeEntry,
  ): Promise<string | null> {
    const kind = entry.kind ?? "cube";
    if (kind === "cube") {
      // 「已綁定」就是 `bindings` 這一列（單節點：一個 store 就是一個工作區，
      // 綁定表只認得自己那一列，沒有 `workspace_id`、也沒有 `workspaces`/`users`
      // 可以 join）。
      //
      // 舊版這裡 join 了 `workspaces` 與 `users`（多工作區時代的寫法），P1–P6
      // 拿掉那兩張表之後這句就變成「no such table: workspaces」——**每一次從
      // 市集下載 Cube 都會失敗**。2026-11-28 補市集頁測試時踩到。
      const bound = await deps.store.get<{ version: string }>(
        `SELECT v.version
           FROM bindings b
           JOIN cube_installations i ON i.id = b.installation_id
           JOIN cube_versions v ON v.id = i.cube_version_id
          WHERE b.binding_mode = 'bound' AND v.cube_id = ?
          ORDER BY v.created_at DESC LIMIT 1`,
        entry.id,
      );
      if (bound) return bound.version;
      const installed = await deps.store.all<{ version: string }>(
        "SELECT version FROM cube_versions WHERE cube_id = ?",
        entry.id,
      );
      if (installed.length === 0) return null;
      const sorted = installed.map((row) => row.version).sort((a, b) => {
        const cmp = compareVersions(a, b);
        return cmp === null ? 0 : -cmp;
      });
      return sorted[0] ?? null;
    }
    if (kind === "slot") {
      const slot = await deps.store.get<{ version: string }>(
        "SELECT version FROM slots WHERE resource_id = ?",
        entry.id,
      );
      return slot?.version ?? null;
    }
    const table = kind === "skill" ? "skills" : "assistants";
    const row = await deps.store.get<{ source_version: string | null }>(
      `SELECT source_version FROM ${table} WHERE source = ?`,
      entry.id,
    );
    return row?.source_version ?? null;
  }

  /**
   * 下線（`/downline`）：**誰能來我這裡拿貨**（規格 §4〈下線的門〉）。
   *
   * 這一頁只管名冊；門的政策在那顆 Cube 的設定、貨在貨架。三件事各有一個地方，
   * 所以「換一顆門的 Cube」不會把名冊帶走，「換貨」也不會動到名單。
   *
   * 沒有門（`downstream` 插槽沒綁）時頁面照樣畫（說明缺什麼），但**不給建立憑據**：
   * 發了也沒有人會來驗。
   */
  /**
   * 申請列 + 它們「現在算什麼狀態」。
   *
   * `revoked` 要看名冊那一列的撤銷時間（申請表不抄這份真相），所以一次算好交給畫面。
   */
  /**
   * 簽一張結論 JWT 並推給對方。`issuer`＝這台的公開網址（對方會比對釘住的那一個）。
   */
  async function pushDecision(
    source: string,
    applicationId: string,
    status: "approved" | "rejected",
    sealed?: string,
  ): Promise<{ ok: boolean; detail: string }> {
    let token: string;
    try {
      token = await signDownlineDecision(
        deps.store,
        deps.config.masterKey,
        deps.config.publicUrl,
        applicationId,
        sealed ? { status, sealed } : { status },
      );
    } catch (error) {
      return { ok: false, detail: `${t("簽不出結論（")}${(error as Error).message}${t("），對方會自己來查")}` };
    }
    return pushDownlineDecision(source, token);
  }

  async function applicationRows() {
    const rows = await listDownlineApplications(deps.store);
    return Promise.all(
      rows.map(async (row) => ({ ...row, state: await applicationState(deps.store, row) })),
    );
  }

  /**
   * 這台**自己的**簽章公鑰指紋（`jwt_keys` 那一把，推結論的 JWT 用它簽）。
   *
   * 對方在它的「上線申請」卡上顯示的是「它釘住的那一把」的指紋；兩邊拿出來對，
   * 對得上就代表對方釘到的**真的是這一台**（中間沒有人換掉 `.well-known` 上的公鑰）。
   * 算不出來（還沒建金鑰）就少一行，不是讓整頁 500。
   */
  async function signingKeyFingerprint(): Promise<string | null> {
    try {
      const key = await getActiveJwtKey(deps.store);
      return key ? publicKeyFingerprint(key.public_pem) : null;
    } catch {
      return null;
    }
  }

  router.get("/downline", async (c) => {
    const user = requireOwner(c);
    const door = await loadDownstreamState(deps);
    const outbound = await getBinding(deps.store, MARKETPLACE_SLOT);
    return c.html(
      downlinePage({
        user,
        doorCubeId: door.cubeId,
        marketCubeId: outbound?.installation_id ? (await outboundCubeLabel(deps)) : null,
        downlines: await listDownlines(deps.store),
        applications: await applicationRows(),
        endpointUrl: downstreamEndpointUrl(deps.config.publicUrl),
        signingFingerprint: await signingKeyFingerprint(),
        review: await currentDownlineReview(deps),
        ok: c.req.query("ok") ?? null,
        error: c.req.query("error") ?? null,
      }),
    );
  });

  /** 切換申請的審查方式（`manual`／`auto`）。 */
  router.post("/downline/review", async (c) => {
    requireOwner(c);
    const body = await c.req.parseBody();
    const review = String(body.review ?? "") === "auto" ? "auto" : "manual";
    await saveDownlineReview(deps, review);
    return c.redirect(
      `/downline?ok=${encodeURIComponent(
        review === "auto"
          ? `${t("已改成自動審查：受理後當場核准（名冊上限")} ${MAX_AUTO_DOWNLINES} ${t("台）")}`
          : t("已改回人工審查：先前自動核准的下線不受影響"),
      )}`,
    );
  });

  router.post("/downline", async (c) => {
    const user = requireOwner(c);
    const door = await loadDownstreamState(deps);
    if (!door.cubeId) {
      return c.redirect(
        `/downline?error=${encodeURIComponent(t("先綁定「下線插槽」才能發憑據：沒有門的話憑據發了也用不了"))}`,
      );
    }
    const form = await c.req.formData();
    const label = String(form.get("label") ?? "").trim();
    let created;
    try {
      // 範圍留空＝只給拿貨（`DEFAULT_DOWNLINE_SCOPES`）；要讓對方能要求代執行，
      // 這裡加上 `run:execute`（門的設定還會再收窄一次）。
      const scopes = String(form.get("scopes") ?? "")
        .split(",")
        .map((item) => item.trim())
        .filter((item) => item.length > 0);
      created = await createDownline(
        deps.store,
        { label, note: String(form.get("note") ?? ""), ...(scopes.length > 0 ? { scopes } : {}) },
        deps.config.apiKeyPepper,
      );
    } catch (error) {
      return c.redirect(
        `/downline?error=${encodeURIComponent((error as Error).message)}`,
      );
    }
    await writeAudit(deps.store, {
      actorType: "user",
      actorId: user.id,
      action: "downstream.create",
      resource: created.row.id,
      result: "ok",
      detail: { scopes: created.row.scopes },
    });
    // 明文只在這一次的回應裡（平台只存 HMAC），所以直接畫頁面而不是 redirect：
    // redirect 就得把憑據塞進網址，那會留在瀏覽器歷史與反向代理的 log 裡。
    const outbound = await getBinding(deps.store, MARKETPLACE_SLOT);
    return c.html(
      downlinePage({
        user,
        doorCubeId: door.cubeId,
        marketCubeId: outbound?.installation_id ? (await outboundCubeLabel(deps)) : null,
        downlines: await listDownlines(deps.store),
        applications: await applicationRows(),
        endpointUrl: downstreamEndpointUrl(deps.config.publicUrl),
        signingFingerprint: await signingKeyFingerprint(),
        review: await currentDownlineReview(deps),
        newPlain: created.plain,
        newLabel: created.row.label,
      }),
    );
  });

  router.post("/downline/:id/revoke", async (c) => {
    const user = requireOwner(c);
    const id = c.req.param("id");
    const revoked = await revokeDownline(deps.store, id);
    if (!revoked) {
      return c.redirect(`/downline?error=${encodeURIComponent(t("下線不存在或已經撤銷"))}`);
    }
    await writeAudit(deps.store, {
      actorType: "user",
      actorId: user.id,
      action: "downstream.revoke",
      resource: id,
      result: "ok",
    });
    return c.redirect(`/downline?ok=${encodeURIComponent(t("已撤銷：對方的下一次請求就會被拒絕"))}`);
  });

  /**
   * 按下「同意」：**這一刻才產生憑據**，並用申請時收到的那把公鑰封存。
   *
   * 憑據本體不落地（只存 HMAC 與密文），所以之後沒有任何一頁回顯得出它 ——
   * 想看也看不到，這是申請制比「管理員複製貼上」更安全的地方。
   *
   * 結論會順手推給對方（`services/downline-decision.ts`）。推不到**不算失敗**：
   * 對方有自己的定時查詢，一分鐘內會拿到同一段密文。
   */
  router.post("/downline/applications/:id/approve", async (c) => {
    const user = requireOwner(c);
    const id = c.req.param("id");
    const row = await getDownlineApplication(deps.store, id);
    if (!row) {
      return c.redirect(`/downline?error=${encodeURIComponent(t("找不到這筆申請"))}`);
    }
    // 封存用的公鑰是**申請時收到的**那一把：私鑰在對方身上，這台解不開。
    //
    // 核准的範圍在按「同意」那一刻決定（表單上那一格）：預設只有拿貨，要讓對方
    // 能要求代執行就在那裡加上 `run:execute`。門的設定還會再收窄一次。
    const body = await c.req.parseBody();
    const scopes = String(body.scopes ?? "")
      .split(",")
      .map((item) => item.trim())
      .filter((item) => item.length > 0);
    let sealed = "";
    const decided = await decideDownlineApplication(deps.store, id, "approved", user.id, {
      pepper: deps.config.apiKeyPepper,
      ...(scopes.length > 0 ? { scopes } : {}),
      seal: (plain) => {
        sealed = sealToPublicKey(row.public_key, plain);
        return sealed;
      },
    });
    if (!decided) {
      return c.redirect(
        `/downline?error=${encodeURIComponent(t("這筆申請已經決定過了（重新整理看目前狀態）"))}`,
      );
    }
    await writeAudit(deps.store, {
      actorType: "user",
      actorId: user.id,
      action: "downstream.approve",
      resource: id,
      result: "ok",
      detail: { status: "approved" },
    });
    const pushed = await pushDecision(row.source, id, "approved", sealed);
    if (pushed.ok) await markApplicationNotified(deps.store, id);
    return c.redirect(
      `/downline?ok=${encodeURIComponent(
        `${t("已同意「")}${decided.label}${t("」：憑據已用它的公鑰封存，只有它解得開。")}${pushed.detail}`,
      )}`,
    );
  });

  /** 按下「不同意」。拒絕不產生憑據，只把狀態寫成 `rejected`（對方可以再申請）。 */
  router.post("/downline/applications/:id/reject", async (c) => {
    const user = requireOwner(c);
    const id = c.req.param("id");
    const row = await getDownlineApplication(deps.store, id);
    if (!row) {
      return c.redirect(`/downline?error=${encodeURIComponent(t("找不到這筆申請"))}`);
    }
    const decided = await decideDownlineApplication(deps.store, id, "rejected", user.id, {
      pepper: deps.config.apiKeyPepper,
      // 拒絕時不會用到封存；給一個明確會爆的實作，免得哪天有人不小心在拒絕路徑呼叫它。
      seal: () => {
        throw new Error(t("拒絕申請不該產生憑據"));
      },
    });
    if (!decided) {
      return c.redirect(
        `/downline?error=${encodeURIComponent(t("這筆申請已經決定過了（重新整理看目前狀態）"))}`,
      );
    }
    await writeAudit(deps.store, {
      actorType: "user",
      actorId: user.id,
      action: "downstream.reject",
      resource: id,
      result: "ok",
      detail: { status: "rejected" },
    });
    const pushed = await pushDecision(row.source, id, "rejected");
    if (pushed.ok) await markApplicationNotified(deps.store, id);
    return c.redirect(
      `/downline?ok=${encodeURIComponent(
        `${t("已拒絕「")}${decided.label}${t("」。")}${pushed.detail}`,
      )}`,
    );
  });

  /**
   * 骨架檢視：插槽**定義**的入口（`/bindings` 的另一個頁籤）。
   *
   * 帶 `?force=<slot>` 時表示「剛剛按了更新、但新定義跟現在的 Cube 不相容」，
   * 這裡把差異重算一次並畫成確認卡 —— 重算而不是把原因塞進 query string，是因為
   * 那句話會很長（缺哪些 API、現在綁的是哪個版本），塞網址會被截斷也很難讀。
   */
  router.get("/skeleton", async (c) => {
    const user = requireOwner(c);
    const forceKey = (c.req.query("force") ?? "").trim();
    // 貨架只讀一次：畫晶片狀態要用，`?force=` 的確認卡也要用（同一份快照）。
    const market = snapshotShelf(deps);
    let force: SkeletonForcePrompt | null = null;
    if (forceKey) {
      const report = await inspectDefinitionUpdate(deps, forceKey, market);
      if (report.kind === "ready") {
        const incompatible = report.cubeRef !== null && !report.compatible;
        // 兩種確認共用同一張卡：不相容（會解綁）與降級（貨架上的版本比較舊）。
        if (incompatible || report.direction === "down") {
          force = {
            slot: forceKey,
            name: report.name,
            cubeRef: report.cubeRef,
            reasons: report.reasons,
            downgrade: report.direction === "down" ? report.entry.version : undefined,
            installedVersion: report.direction === "down" ? report.installed.version : undefined,
          };
        }
      }
    }
    return c.html(
      adminSkeletonPage({
        user,
        slots: await skeletonSlotList(deps.store, market),
        force,
        notice: c.req.query("notice") ?? null,
        ok: c.req.query("ok") ?? null,
        error: c.req.query("error") ?? null,
      }),
    );
  });

  /**
   * 更新插槽定義（不是更新 Cube）。骨架頁的部位與晶片都送這裡。
   *
   * 規則（一句話）：**能直接更新就直接更新**；只有新定義會讓現在綁著的 Cube 失效時
   * 才問人，而 `ai`／`auth` 兩個連問都不問 —— 它們空了平台就沒有入口可以修
   * （見 `DEFINITION_UNBIND_FORBIDDEN`）。
   */
  router.post("/skeleton/slots/update", async (c) => {
    const user = requireOwner(c);
    const body = await c.req.parseBody();
    const slotKey = String(body.slot ?? "").trim();
    const force = String(body.force ?? "") === "1";
    const back = (kind: "ok" | "error", message: string) =>
      c.redirect(`/skeleton?${kind}=${encodeURIComponent(message)}`);

    if (!slotKey) return back("error", t("沒有指定要更新哪一個插槽。"));
    const report = await inspectDefinitionUpdate(deps, slotKey);
    if (report.kind !== "ready") {
      const outcome = describeNotReady(report);
      // 「已經是最新」用視窗（`?notice=`），其餘仍是一條 flash。
      if (outcome.dialog) {
        return c.redirect(`/skeleton?notice=${encodeURIComponent(outcome.message)}`);
      }
      return back(outcome.kind, outcome.message);
    }

    // 到這裡＝有新版本，而且檔案已經抓下來、也解析過了。
    const incompatible = report.cubeRef !== null && !report.compatible;
    if (incompatible && DEFINITION_UNBIND_FORBIDDEN.has(slotKey)) {
      return back(
        "error",
        `${t("「")}${report.name}${t("」的新定義跟目前綁定的")} ${report.cubeRef} ${t("不相容：")}${report.reasons.join(t("；"))}${t("。")}` +
          `${report.name}${t("不能解除綁定（平台會失去入口），請先把目前綁定的 Cube 更新到支援新定義的版本（或改綁到其他 Cube）。")}`,
      );
    }
    if (incompatible && !force) {
      // 不直接動手：先把「會解綁」講清楚，讓管理員自己按那一顆。
      return c.redirect(`/skeleton?force=${encodeURIComponent(slotKey)}`);
    }
    // 降級一樣要先問：貨架保留舊版是為了「有問題裝回去」，不是要平台偷偷降版。
    if (report.direction === "down" && !force) {
      return c.redirect(`/skeleton?force=${encodeURIComponent(slotKey)}`);
    }

    // 先換定義、再解綁：順序反過來的話，中間那一刻 `slots` 還是舊定義，
    // 稽核插槽會立刻被 `ensureAuditBinding()` 用「合舊定義」的 Cube 補回去
    // （看起來就像解綁沒生效）。定義先換掉，補綁定那邊才驗得到新要求。
    //
    // 定義來自**貨架**（v1.52）：讀進來的 zip 直接走貨架的安裝路徑，不再繞市集。
    // 那一版本來就在貨架上，所以不會再上架一次。
    try {
      await installShelfEntry(
        deps,
        { kind: "slot", id: report.entry.id, version: report.entry.version },
        report.bytes,
      );
    } catch (cause) {
      const message = cause instanceof AppError ? cause.message : (cause as Error).message;
      await writeAudit(deps.store, {
        actorType: "user",
        actorId: user.id,
        action: "slot.update",
        resource: slotKey,
        result: "error",
        detail: {
          resourceId: report.installed.resourceId,
          fromVersion: report.installed.version,
          toVersion: report.entry.version,
          errorCode: cause instanceof AppError ? cause.code : "slot.invalid",
        },
      });
      return back("error", `${t("更新「")}${report.name}${t("」的定義失敗：")}${message}`);
    }

    let unbound = false;
    if (incompatible) {
      // `deleteSystemBinding()` 走的是系統工作區的 `workspace:<id>`。原本寫死
      // `scope_key='platform'` 在 v1.42 之後刪到 0 列，但下面照樣把 `unbound`
      // 設成 true 並回報「已解除綁定」——畫面說解掉了，DB 其實還綁著。
      await deleteBinding(deps.store, slotKey);
      // 讓執行中的 sink 跟資料庫一致；稽核插槽不會被補回去（新定義驗不過，
      // `ensureAuditBinding()` 會選擇停用稽核，而不是綁一顆不合規的 Cube）。
      await reloadPlatformSlot(deps, slotKey);
      unbound = true;
    }

    const after = await getSlot(deps.store, slotKey);
    const nextVersion = after?.version ?? report.entry.version;
    await writeAudit(deps.store, {
      actorType: "user",
      actorId: user.id,
      action: "slot.update",
      resource: slotKey,
      result: "ok",
      detail: {
        resourceId: report.installed.resourceId,
        fromVersion: report.installed.version,
        toVersion: nextVersion,
        forcedUnbind: unbound,
      },
    });

    // 新定義可能讓其他已綁定的插槽不再合格（彼此的 `provides` 互相支撐），更新完
    // 立刻重驗一次，把名字講出來，而不是等管理員下次開頁面才發現。
    const failed = (await verifyBoundScope(deps.store)).filter((check) => !check.ok);
    const notes = [];
    if (unbound) notes.push(t("新定義與原本的 Cube 不相容，已解除該綁定"));
    if (report.direction === "down") notes.push(t("這是降級安裝"));
    const note = notes.length > 0 ? `${t("（")}${notes.join(t("；"))}${t("）")}` : "";
    if (failed.length > 0) {
      return back(
        "error",
        `${t("已更新「")}${report.name}${t("」的定義 v")}${report.installed.version} → v${nextVersion}${note}${t("，")}` +
          `${t("但有")} ${failed.length} ${t("個既有綁定未通過重驗：")}${failed
            .flatMap((check) => check.reasons)
            .join(t("；"))}`,
      );
    }
    return back("ok", `${t("已更新「")}${report.name}${t("」的定義 v")}${report.installed.version} → v${nextVersion}${note}`);
  });

  /**
   * 移除選配插槽的定義。
   *
   * 三個條件缺一不可：插槽存在、不是核心插槽、**沒有任何綁定**（平台或工作區）。
   * 留著一條指向不存在插槽的綁定，比直接報錯更難追 —— 所以要求管理員先解綁。
   *
   * 骨架頁送 `force=1`：那裡按鈕已經明白寫著「刪除會直接解綁」，確認後就是先解綁
   * （平台與工作區那幾條）再刪定義。跳過這一步的話，管理員得先去插槽頁解綁、再回來
   * 刪，而插槽頁的「移除插槽」按鈕本身也被同一條規則擋著，變成兩邊互踢。
   */
  router.post("/skeleton/slots/:key/delete", async (c) => {
    const user = requireOwner(c);
    const key = c.req.param("key");
    const body = await c.req.parseBody();
    const force = String(body.force ?? "") === "1";
    const installed = await getSlot(deps.store, key);
    if (!installed) throw Errors.notFound(`${t("插槽")} ${key} ${t("不存在")}`);
    if (installed.definition.core) {
      const message = `${installed.definition.name} ${t("是核心插槽，不能移除。")}`;
      return c.redirect(
        force
          ? `/skeleton?error=${encodeURIComponent(message)}`
          : `/bindings/${key}?tab=bind&error=${encodeURIComponent(message)}`,
      );
    }
    const bound = await count(
      deps.store,
      "SELECT COUNT(*) AS n FROM bindings WHERE slot = ? AND binding_mode = 'bound'",
      key,
    );
    if (bound > 0 && !force) {
      return c.redirect(
        `/bindings/${key}?tab=bind&error=${encodeURIComponent(
          `${installed.definition.name} ${t("還有")} ${bound} ${t("個綁定（平台或工作區），請先解除綁定再移除。")}`,
        )}`,
      );
    }
    if (bound > 0) {
      // 平台與工作區的綁定一起清掉：留著任何一條指向已刪除插槽的綁定，只會在下次
      // 解析時變成更難懂的錯誤。
      await deps.store.run("DELETE FROM bindings WHERE slot = ?", key);
      await reloadPlatformSlot(deps, key);
    }
    await removeSlot(deps.store, key);
    await writeAudit(deps.store, {
      actorType: "user",
      actorId: user.id,
      action: "slot.delete",
      resource: key,
      result: "ok",
      detail: { resourceId: installed.resourceId, version: installed.version, unbound: bound },
    });
    const message = `${t("已移除插槽")} ${installed.definition.name}${t("（")}${key}${t("）")}${
      bound > 0 ? `${t("，並解除")} ${bound} ${t("個綁定")}` : ""
    }`;
    return c.redirect(
      force
        ? `/skeleton?ok=${encodeURIComponent(message)}`
        : `/marketplace?ok=${encodeURIComponent(message)}`,
    );
  });

  // AI 設定併進「AI 插槽頁」的設定頁籤（上一版就是這樣）；舊網址保留轉址。
  // 綁定頁搬到 `/bindings`（應用層規劃書 §3）：系統工作區與開發者共用同一個入口。
  // 舊路徑一律 302 —— 書籤、文件裡的字串、助手講過的舊連結都還能用。
  // POST 也導回新頁面：表單已經跟著搬家，會打到舊路徑的只剩過期的頁面。
  router.get("/admin/bindings", (c) => c.redirect("/bindings"));
  router.get("/admin/bindings/:slot", (c) => c.redirect(`/bindings/${c.req.param("slot")}`));
  router.post("/admin/bindings/update", (c) => c.redirect("/bindings"));
  router.post("/admin/bindings/:slot", (c) => c.redirect(`/bindings/${c.req.param("slot")}`));
  router.post("/admin/bindings/:slot/settings", (c) => c.redirect(`/bindings/${c.req.param("slot")}`));
  router.post("/admin/bindings/:slot/test", (c) => c.redirect(`/bindings/${c.req.param("slot")}`));
  router.post("/admin/bindings/:slot/models", (c) => c.redirect(`/bindings/${c.req.param("slot")}`));
  router.post("/admin/bindings/:slot/config/options", (c) =>
    c.redirect(`/bindings/${c.req.param("slot")}`),
  );
  router.get("/admin/ai", (c) => c.redirect("/bindings/ai?tab=config"));
  router.post("/admin/ai", (c) => c.redirect("/bindings/ai?tab=config"));

  // `/admin` 收斂（應用層規劃書 §3，v1.45）：**底下只剩系統設定與稽核**。
  // 資源庫、市集、骨架、Skill、Assistant 都是「預設機器人」的事，路徑不該再掛在
  // 平台命名空間底下 —— 跟 `/bindings` 一樣搬到頂層。總覽（唯一一個 `/admin` 本身
  // 的頁面）改成 `/overview`，因為 `/admin` 現在是純導頁。
  router.get("/admin", (c) => c.redirect("/overview"));
  router.get("/admin/cubes", (c) => c.redirect("/cubes"));
  router.post("/admin/cubes/upload", (c) => c.redirect("/cubes"));
  router.post("/admin/cubes/safe-delete", (c) => c.redirect("/cubes"));
  router.post("/admin/cubes/:id/status", (c) => c.redirect("/cubes"));
  router.post("/admin/cubes/:id/delete", (c) => c.redirect("/cubes"));
  router.get("/admin/marketplace", (c) => c.redirect("/marketplace"));
  router.get("/admin/downline", (c) => c.redirect("/downline"));
  router.post("/admin/downline", (c) => c.redirect("/downline"));
  router.post("/admin/marketplace/:id/download", (c) => c.redirect("/marketplace"));
  router.get("/admin/skeleton", (c) => c.redirect("/skeleton"));
  router.post("/admin/slots/update", (c) => c.redirect("/skeleton"));
  router.post("/admin/slots/:key/delete", (c) => c.redirect("/skeleton"));
  router.get("/admin/skills", (c) => c.redirect("/skills"));
  router.get("/admin/skills/:id", (c) => c.redirect(`/skills/${c.req.param("id")}`));
  router.post("/admin/skills", (c) => c.redirect("/skills"));
  router.post("/admin/skills/:id", (c) => c.redirect(`/skills/${c.req.param("id")}`));
  router.post("/admin/skills/:id/restore", (c) => c.redirect(`/skills/${c.req.param("id")}`));
  router.post("/admin/skills/:id/toggle", (c) => c.redirect("/skills"));
  router.get("/admin/assistants", (c) => c.redirect("/assistants"));
  // 頁面對應不再是獨立頁：它跟助手清單畫在同一頁（`views/admin.ts` 的 assistantListPage）。
  // 一定要排在 `:id` 前面，否則會被當成 id = "pages"，導去一個不存在的 GET 頁（404）。
  router.get("/admin/assistants/pages", (c) => c.redirect("/assistants"));
  router.get("/admin/assistants/:id", (c) => c.redirect(`/assistants/${c.req.param("id")}`));
  router.post("/admin/assistants", (c) => c.redirect("/assistants"));
  router.post("/admin/assistants/pages", (c) => c.redirect("/assistants"));
  router.post("/admin/assistants/pages/delete", (c) => c.redirect("/assistants"));
  router.post("/admin/assistants/:id", (c) => c.redirect(`/assistants/${c.req.param("id")}`));
  router.post("/admin/assistants/:id/restore", (c) => c.redirect(`/assistants/${c.req.param("id")}`));
  router.post("/admin/assistants/:id/toggle", (c) => c.redirect("/assistants"));
  router.post("/admin/assistants/:id/delete", (c) => c.redirect("/assistants"));
  router.post("/admin/assistants/:id/chat", (c) => c.redirect(`/assistants/${c.req.param("id")}`));

  router.get("/assistants", async (c) => {
    const user = requireOwner(c);
    const [assistants, pages, resourceStates] = await Promise.all([
      listAssistants(deps.store, "platform"),
      listPageAssistants(deps.store),
      loadOfficialResourceStates(deps),
    ]);
    // 新增助手的預設推理強度跟著 AI Cube 的設定走（沒有 AI Cube 就退回 medium）。
    const aiBinding = await getBinding(deps.store, "ai");
    const aiInstallation = aiBinding?.installation_id
      ? await getInstallation(deps.store, aiBinding.installation_id)
      : null;
    return c.html(
      adminAssistantsPage({
        user,
        assistants,
        pages,
        resourceStates,
        defaultReasoning: normalizeReasoningLevel(aiInstallation?.config.defaultReasoning),
        ok: c.req.query("ok") ?? null,
        error: c.req.query("error") ?? null,
      }),
    );
  });

  router.post("/assistants", async (c) => {
    const user = requireOwner(c);
    const parsed = assistantSchema.safeParse(parseAssistantForm(await c.req.formData()));
    if (!parsed.success) {
      return c.redirect(
        `/assistants?error=${encodeURIComponent(parsed.error.issues[0]?.message ?? t("輸入不正確"))}`,
      );
    }
    const assistant = await createAssistant(deps.store, parsed.data, user.id);
    await writeAudit(deps.store, {
      actorType: "user",
      actorId: user.id,
      action: "assistant.create",
      resource: assistant.slug,
      result: "ok",
      detail: { assistant: assistant.slug, enabled: assistant.enabled },
    });
    return c.redirect(`/assistants?ok=${encodeURIComponent(`${t("已建立")} ${assistant.name}`)}`);
  });

  // 頁面對應必須排在 /assistants/:id 之前，否則 "pages" 會被當成 id。
  router.post("/assistants/pages", async (c) => {
    const user = requireOwner(c);
    const body = await c.req.parseBody();
    const parsed = pageAssistantSchema.safeParse({
      pageKey: String(body.pageKey ?? "").trim(),
      assistantSlug: String(body.assistantSlug ?? "").trim(),
    });
    if (!parsed.success) {
      return c.redirect(
        `/assistants?error=${encodeURIComponent(parsed.error.issues[0]?.message ?? t("輸入不正確"))}`,
      );
    }
    // `/` 是預設；schema 只收以 `/` 開頭的路徑，`*` 這種舊寫法會被擋下。
    const pageKey = normalizePageKey(parsed.data.pageKey);
    const assistant = (await listAssistants(deps.store, "platform")).find(
      (item) => item.slug === parsed.data.assistantSlug,
    );
    if (!assistant) {
      return c.redirect(`/assistants?error=${encodeURIComponent(t("選擇的助手不存在"))}`);
    }
    await setPageAssistant(deps.store, pageKey, assistant.id);
    await writeAudit(deps.store, {
      actorType: "user",
      actorId: user.id,
      action: "assistant.page.update",
      resource: pageKey,
      result: "ok",
      detail: { assistant: assistant.slug },
    });
    return c.redirect(
      `/assistants?ok=${encodeURIComponent(`${t("已設定")} ${pageKey} → ${assistant.name}`)}`,
    );
  });

  router.post("/assistants/pages/delete", async (c) => {
    const user = requireOwner(c);
    const body = await c.req.parseBody();
    const raw = String(body.pageKey ?? "").trim();
    if (!raw) throw Errors.badRequest(t("缺少 pageKey"));
    const pageKey = normalizePageKey(raw);
    await clearPageAssistant(deps.store, pageKey);
    await writeAudit(deps.store, {
      actorType: "user",
      actorId: user.id,
      action: "assistant.page.delete",
      resource: pageKey,
      result: "ok",
    });
    return c.redirect("/assistants");
  });

  router.get("/assistants/:id", async (c) => {
    const user = requireOwner(c);
    const assistant = await getAssistant(deps.store, c.req.param("id"));
    // v8.60 之後只剩平台助手；`place: "dev"` 的舊資料列不再有入口，回 404 比顯示一個
    // 編輯不動的頁面誠實（工具清單已經不再依 place 分池，見 v8.64）。
    if (!assistant || assistant.place !== "platform") throw Errors.notFound(t("assistant 不存在"));
    return c.html(
      adminAssistantEditPage({
        user,
        assistant,
        skills: await listSkills(deps.store, "platform"),
        // 全部工具都列得出來（v8.64）：插槽的 `place` 不再決定工具屬於哪一邊的助手。
        // 勾了但插槽沒綁 = 存得下去、執行時不列給模型（`listRunnableToolSpecs()`）。
        tools: listToolSpecs(),
        forked: assistantIsLocallyModified(assistant),
        error: c.req.query("error") ?? null,
      }),
    );
  });

  router.post("/assistants/:id", async (c) => {
    const user = requireOwner(c);
    const id = c.req.param("id");
    const existing = await getAssistant(deps.store, id);
    if (!existing || existing.place !== "platform") throw Errors.notFound(t("assistant 不存在"));
    const parsed = assistantSchema.safeParse(parseAssistantForm(await c.req.formData()));
    if (!parsed.success) {
      return c.redirect(
        `/assistants/${id}?error=${encodeURIComponent(parsed.error.issues[0]?.message ?? t("輸入不正確"))}`,
      );
    }
    const assistant = await updateAssistant(deps.store, id, parsed.data);
    await writeAudit(deps.store, {
      actorType: "user",
      actorId: user.id,
      action: "assistant.update",
      resource: assistant.slug,
      result: "ok",
      detail: { assistant: assistant.slug, enabled: assistant.enabled },
    });
    return c.redirect(`/assistants?ok=${encodeURIComponent(`${t("已更新")} ${assistant.name}`)}`);
  });

  router.post("/assistants/:id/restore", async (c) => {
    const user = requireOwner(c);
    const assistant = await getAssistant(deps.store, c.req.param("id"));
    if (!assistant || assistant.place !== "platform") throw Errors.notFound(t("assistant 不存在"));
    try {
      const result = await restoreResourceFromMarketplace(deps, "assistant", assistant.id);
      await writeAudit(deps.store, {
        actorType: "user",
        actorId: user.id,
        action: "assistant.restore",
        resource: assistant.slug,
        result: "ok",
        detail: { version: result.version, exact: result.exact },
      });
      const note = result.exact ? "" : t("（市集已沒有分叉當時那一版，改裝目前版本）");
      return c.redirect(
        `/assistants?ok=${encodeURIComponent(`${t("已還原「")}${assistant.name}${t("」到市集版 v")}${result.version}${note}`)}`,
      );
    } catch (error) {
      return c.redirect(`/assistants?error=${encodeURIComponent((error as Error).message)}`);
    }
  });

  router.post("/assistants/:id/toggle", async (c) => {
    const user = requireOwner(c);
    const assistant = await getAssistant(deps.store, c.req.param("id"));
    if (!assistant || assistant.place !== "platform") throw Errors.notFound(t("assistant 不存在"));
    await setAssistantEnabled(deps.store, assistant.id, !assistant.enabled);
    await writeAudit(deps.store, {
      actorType: "user",
      actorId: user.id,
      action: "assistant.toggle",
      resource: assistant.slug,
      result: "ok",
      detail: { assistant: assistant.slug, enabled: !assistant.enabled },
    });
    return c.redirect("/assistants");
  });

  router.post("/assistants/:id/delete", async (c) => {
    const user = requireOwner(c);
    const assistant = await getAssistant(deps.store, c.req.param("id"));
    if (!assistant || assistant.place !== "platform") throw Errors.notFound(t("assistant 不存在"));
    await deleteAssistant(deps.store, assistant.id);
    await writeAudit(deps.store, {
      actorType: "user",
      actorId: user.id,
      action: "assistant.delete",
      resource: assistant.slug,
      result: "ok",
      detail: { assistant: assistant.slug },
    });
    return c.redirect(`/assistants?ok=${encodeURIComponent(`${t("已刪除")} ${assistant.name}`)}`);
  });

  /**
   * 助手「試聊」：用這個助手目前的設定真的跑一次。
   *
   * 走的是**同一條 `executeRun`**（同一套就緒閘門、安全檢查、policy、稽核），
   * 差別只在 `assistant` 是欽點的而不是靠頁面對應 —— 試聊要是走別條路，測出來的
   * 東西就不是正式對話會發生的事。要管理員身分，且一定要有自己的 Workspace
   * （`executeRun` 用它解析插槽與記帳）。
   */
  router.post("/assistants/:id/chat", async (c) => {
    const user = requireOwner(c);
    const assistant = await getAssistant(deps.store, c.req.param("id"));
    if (!assistant || assistant.place !== "platform") throw Errors.notFound(t("assistant 不存在"));
    if (!assistant.enabled) {
      return c.json({ message: t("這個助手目前是停用狀態；請先啟用再試聊。") }, 400);
    }
    let json: unknown;
    try {
      json = await c.req.json();
    } catch {
      throw Errors.badRequest(t("請求必須是 JSON"));
    }
    const parsed = runRequestSchema.safeParse(json);
    if (!parsed.success) throw Errors.badRequest(t("請求格式錯誤"), parsed.error.flatten());
    const result = await executeRun(deps, {
      user,
      request: { ...parsed.data, assistant: assistant.slug, page: undefined },
    });
    return result.response;
  });

  router.get("/skills", async (c) => {
    const user = requireOwner(c);
    const [skills, resourceStates] = await Promise.all([
      listSkills(deps.store, "platform"),
      loadOfficialResourceStates(deps),
    ]);
    return c.html(
      adminSkillsPage({
        user,
        skills,
        resourceStates,
        ok: c.req.query("ok") ?? null,
        error: c.req.query("error") ?? null,
      }),
    );
  });

  router.post("/skills", async (c) => {
    const user = requireOwner(c);
    const body = (await c.req.parseBody()) as Record<string, string | File>;
    let skill;
    try {
      skill = await createSkill(deps.store, skillFromBody(body), user.id);
    } catch (error) {
      return c.redirect(`/skills?error=${encodeURIComponent((error as Error).message)}`);
    }
    await writeAudit(deps.store, {
      actorType: "user",
      actorId: user.id,
      action: "skill.create",
      resource: skill.slug,
      result: "ok",
      detail: { enabled: skill.enabled },
    });
    return c.redirect(`/skills?ok=${encodeURIComponent(`${t("已新增")} ${skill.name}`)}`);
  });

  router.get("/skills/:id", async (c) => {
    const user = requireOwner(c);
    const skill = await getSkill(deps.store, c.req.param("id"));
    if (!skill || skill.place !== "platform") throw Errors.notFound(t("Skill 不存在"));
    return c.html(
      adminSkillEditPage({ user, skill, forked: skillIsLocallyModified(skill) }),
    );
  });

  router.post("/skills/:id", async (c) => {
    const user = requireOwner(c);
    const skill = await getSkill(deps.store, c.req.param("id"));
    if (!skill || skill.place !== "platform") throw Errors.notFound(t("Skill 不存在"));
    const body = (await c.req.parseBody()) as Record<string, string | File>;
    try {
      const updated = await updateSkill(deps.store, skill.id, skillFromBody(body));
      await writeAudit(deps.store, {
        actorType: "user",
        actorId: user.id,
        action: "skill.update",
        resource: updated.slug,
        result: "ok",
        detail: { enabled: updated.enabled },
      });
      return c.redirect(`/skills?ok=${encodeURIComponent(`${t("已更新")} ${updated.name}`)}`);
    } catch (error) {
      return c.html(
        adminSkillEditPage({ user, skill, error: (error as Error).message }),
        400,
      );
    }
  });

  /**
   * 「還原市集版」：把分叉的 skill 換回**分叉當時那一版**（市集沒有的話退目前版本）。
   *
   * 這是分叉之後唯一的回頭路：市集卡片不會覆寫分叉，`restoreResourceFromMarketplace`
   * 也不接受「分叉後直接更新」。還原完 `source_hash` 重新對上，市集卡片就又能更新。
   */
  router.post("/skills/:id/restore", async (c) => {
    const user = requireOwner(c);
    const skill = await getSkill(deps.store, c.req.param("id"));
    if (!skill || skill.place !== "platform") throw Errors.notFound(t("Skill 不存在"));
    try {
      const result = await restoreResourceFromMarketplace(deps, "skill", skill.id);
      await writeAudit(deps.store, {
        actorType: "user",
        actorId: user.id,
        action: "skill.restore",
        resource: skill.slug,
        result: "ok",
        detail: { version: result.version, exact: result.exact },
      });
      const note = result.exact ? "" : t("（市集已沒有分叉當時那一版，改裝目前版本）");
      return c.redirect(
        `/skills?ok=${encodeURIComponent(`${t("已還原「")}${skill.name}${t("」到市集版 v")}${result.version}${note}`)}`,
      );
    } catch (error) {
      return c.redirect(`/skills?error=${encodeURIComponent((error as Error).message)}`);
    }
  });

  router.post("/skills/:id/toggle", async (c) => {
    const user = requireOwner(c);
    const skill = await getSkill(deps.store, c.req.param("id"));
    if (!skill || skill.place !== "platform") throw Errors.notFound(t("Skill 不存在"));
    await setSkillEnabled(deps.store, skill.id, !skill.enabled);
    await writeAudit(deps.store, {
      actorType: "user",
      actorId: user.id,
      action: "skill.toggle",
      resource: skill.slug,
      result: "ok",
      detail: { enabled: !skill.enabled },
    });
    return c.redirect("/skills");
  });

  router.get("/admin/audit", async (c) => {
    const user = requireOwner(c);
    // 管理員僅能查看平台級操作（規劃書 §4.6 / §5.2）。
    return c.html(
      adminAuditPage({
        user,
        ...(await auditPageData(deps.store, { platformOnly: true }, c.req.query.bind(c.req))),
      }),
    );
  });

  /* ------------------------------------------------------------------ */
  /* API Key（平台管理 → API Key）                                        */
  /* ------------------------------------------------------------------ */

  // 金鑰是**這台機器人對外的入口**，不是某個 App 的東西（v8.59）：`/v1/runs` 走平台
  // 助手、`/v1/slots/:slot/:method` 走公開插槽。以前那頁在 `/dev`（開發台），開發台拿掉
  // 之後它屬於平台管理；`/dev` 留一個轉址，舊書籤不會掉進 404。
  router.get("/dev", (c) => c.redirect("/admin/keys"));

  router.get("/admin/keys", async (c) => {
    const user = requireOwner(c);
    return c.html(
      apiKeyPage({
        user,
        key: await getRobotApiKey(deps.store),
        devices: await listDevices(deps.store),
        pairing: await pairingWindow(deps.store),
        pending: await pendingDeviceCount(deps.store),
        notice: c.req.query("ok") ?? null,
        error: c.req.query("error") ?? null,
      }),
    );
  });

  // 重新產生：**先撤銷、再建一把**。舊的立刻 401（不給「新舊並存」的過渡期，
  // 那會讓「換掉了嗎」變成一個要猜的問題）；新的只顯示這一次。
  //
  // v8.62：**有配對裝置時不給按**。一台機器人只有一把金鑰、一個裝置，
  // 「換了金鑰但裝置還核准著」會變成兩件事各自成立、合起來說不通的狀態。
  // 要求先解除配對，是唯一能讓「現在這台機器人是誰」保持單一真相的順序 ——
  // 而且解除的警告會明講「原來的 xxx 會再也無法連上」。
  router.post("/admin/keys/rotate", async (c) => {
    const user = requireOwner(c);
    const paired = await getApprovedDevice(deps.store);
    if (paired) {
      return c.redirect(
        `/admin/keys?error=${encodeURIComponent(
          `${t("請先解除與「")}${paired.name}${t("」的配對，再重新產生金鑰——它會再也無法連上")}`,
        )}`,
      );
    }
    const current = await getRobotApiKey(deps.store);
    if (current) await revokeApiKey(deps.store, current.id);
    const { row, plain } = await ensureRobotApiKey(
      deps.store,
      user.email,
      deps.config.apiKeyPepper,
    );
    await writeAudit(deps.store, {
      actorType: "user",
      actorId: user.id,
      action: "apikey.rotate",
      resource: row.id,
      result: "ok",
      detail: { previous: current?.id ?? null },
    });
    // 金鑰只顯示這一次：直接回頁面，不走 redirect（查詢字串會被記錄在瀏覽器歷史、
    // 反向代理日誌與參照頁）。
    return c.html(
      apiKeyPage({
        user,
        key: row,
        newPlain: plain,
        devices: await listDevices(deps.store),
        pairing: await pairingWindow(deps.store),
        pending: await pendingDeviceCount(deps.store),
        notice: null,
        error: null,
      }),
    );
  });

  /**
   * 開始配對：開 10 分鐘窗口。
   *
   * 窗口是公開註冊**唯一**的防護 —— 沒有它，任何人都能往待核准清單灌資料。
   * 有配對裝置時不開（先解除）；沒有金鑰時也不開（連識別碼都還沒有）。
   */
  router.post("/admin/keys/pairing/open", async (c) => {
    const user = requireOwner(c);
    const paired = await getApprovedDevice(deps.store);
    if (paired) {
      return c.redirect(
        `/admin/keys?error=${encodeURIComponent(
          `${t("已經配對「")}${paired.name}${t("」了；要換一台請先解除配對")}`,
        )}`,
      );
    }
    if (!(await getRobotApiKey(deps.store))) {
      return c.redirect(`/admin/keys?error=${encodeURIComponent(t("請先產生 API Key，再開始配對"))}`);
    }
    const until = await openPairingWindow(deps.store);
    await writeAudit(deps.store, {
      actorType: "user",
      actorId: user.id,
      action: "pairing.open",
      resource: "device",
      result: "ok",
      detail: { until },
    });
    return c.redirect(
      `/admin/keys?ok=${encodeURIComponent(
        t("配對窗口已開啟 10 分鐘：啟動 App 後端送出申請，再把它 log 上的 6 位數打進來核准"),
      )}`,
    );
  });

  router.post("/admin/keys/pairing/close", async (c) => {
    const user = requireOwner(c);
    await closePairingWindow(deps.store);
    await writeAudit(deps.store, {
      actorType: "user",
      actorId: user.id,
      action: "pairing.close",
      resource: "device",
      result: "ok",
    });
    return c.redirect(`/admin/keys?ok=${encodeURIComponent(t("已關閉配對窗口"))}`);
  });

  /**
   * 核准配對：擁有者把 App log 上那 6 位數打進來（v8.63）。
   *
   * **為什麼是打碼，不是按某一列**：名字可以從 repo 猜（它會出現在設定檔、
   * compose、部署腳本裡），小偷用同一個名字送申請時，清單上會出現兩筆同名。
   * 碼是 App 每次啟動現產的，只出現在那台機器的 log 上 —— 對得起來的那一筆
   * 才是自己的。核准同時把其他 pending 作廢。
   *
   * 核准是**唯一**能讓裝置生效的動作，而它只存在於瀏覽器 session（小偷沒有
   * 這個），所以就算他拿到 api key、也在窗口內送出了申請，他也只能得到一筆 pending。
   */
  router.post("/admin/keys/pairing/approve", async (c) => {
    const user = requireOwner(c);
    const body = await c.req.parseBody();
    const code = normalizePairingCode(body.code);
    if (!code) {
      return c.redirect(
        `/admin/keys?error=${encodeURIComponent(t("配對碼必須是 6 位數字（App log 上那一組）"))}`,
      );
    }
    const paired = await getApprovedDevice(deps.store);
    if (paired) {
      return c.redirect(
        `/admin/keys?error=${encodeURIComponent(`${t("已經配對「")}${paired.name}${t("」了；要換一台請先解除配對")}`)}`,
      );
    }
    const approved = await approveDeviceByCode(deps.store, code);
    if (!approved) {
      return c.redirect(
        `/admin/keys?error=${encodeURIComponent(
          t("沒有待核准的申請對得上這組碼：確認 App 正在跑、而且打的是它 log 上那一組"),
        )}`,
      );
    }
    await closePairingWindow(deps.store);
    await writeAudit(deps.store, {
      actorType: "user",
      actorId: user.id,
      action: "device.approve",
      resource: approved.id,
      result: "ok",
      detail: { name: approved.name },
    });
    return c.redirect(
      `/admin/keys?ok=${encodeURIComponent(
        `${t("已配對「")}${approved.name}${t("」：App 下一次輪詢就會拿到簽章（只發一次，記得保存）")}`,
      )}`,
    );
  });

  /**
   * 解除配對：**立刻**失效，api key 不動（它只是識別碼）。
   *
   * 這是「重新產生金鑰」的前一步，也是洩漏時最快的一刀：不用碰 repo、
   * 不用改環境變數、不用重新部署 —— 按下去，那台機器再也簽不出章。
   */
  router.post("/admin/keys/devices/:id/revoke", async (c) => {
    const user = requireOwner(c);
    const id = c.req.param("id");
    const devices = await listDevices(deps.store);
    const target = devices.find((device) => device.id === id);
    if (!target) {
      return c.redirect(`/admin/keys?error=${encodeURIComponent(t("找不到這個裝置"))}`);
    }
    if (!(await revokeDevice(deps.store, id))) {
      return c.redirect(`/admin/keys?error=${encodeURIComponent(t("這台裝置已經是解除狀態"))}`);
    }
    await writeAudit(deps.store, {
      actorType: "user",
      actorId: user.id,
      action: "device.revoke",
      resource: id,
      result: "ok",
      detail: { name: target.name },
    });
    return c.redirect(
      `/admin/keys?ok=${encodeURIComponent(`${t("已解除配對：「")}${target.name}${t("」再也無法連上")}`)}`,
    );
  });


  // 保留天數與每頁筆數不是平台設定：那是 audit-cube 的 config，改在
  // `/bindings/audit`。這裡只留「現在清一次」的入口。
  // 手動清一次過期稽核。跟每日排程走同一個函式，避免兩邊的「過期」定義漂移。
  router.post("/admin/settings/audit/purge", async (c) => {    const user = requireOwner(c);
    try {
      const result = await purgeExpiredAudit(deps.store, { actorId: user.id });
      return c.redirect(
        `/admin/settings?ok=${encodeURIComponent(
          `${t("已清除")} ${result.deleted} ${t("筆超過")} ${result.days} ${t("天的稽核紀錄（")}${result.driver}${t("）")}`,
        )}`,
      );
    } catch (error) {
      const message = error instanceof AppError ? error.message : (error as Error).message;
      return c.redirect(`/admin/settings?error=${encodeURIComponent(`${t("清除失敗：")}${message}`)}`);
    }
  });

  router.get("/admin/settings", async (c) => {
    const user = requireOwner(c);
    // 未綁定的版本才可清理；清單同時用來呈現「手動清理」入口（規劃書 §1.1）。
    const versions = await Promise.all(
      (await listCubeVersions(deps.store)).map(async (version) => ({
        ...version,
        bound: await isVersionBound(deps.store, version.id),
      })),
    );
    // 批次清理的候選（逾齡＋舊版＋未綁定）；按鈕與計數都用這一份，
    // 不要拿「未綁定」的筆數代替，否則會出現「按鈕可按、按了刪 0 筆」。
    const cleanupReady = (await cleanupCandidates(deps)).length;
    const auditStatus = await auditSinkStatus(deps.store);
    // 自動清理是排程插槽驅動的：沒綁定就什麼都不會跑，卡片必須講出來。
    const schedule = await scheduleStatus(deps.store);
    const settings = await loadPlatformSettings(deps.store);
    const queueSettings = await loadScheduleQueueSettings(deps.store);
    const queueStatus = await scheduleQueueStatus(deps.store);
    const queueJobs = await listScheduleQueueJobs(deps.store);
    // 預設助手就是頁面對應的 `/`（`pageKeyCandidates()` 的最後一層）；
    // 系統設定只**顯示**它是誰，改要在 /assistants 改。
    const defaultAssistant = await resolveAssistantForPage(deps.store, "/");
    const requestedTab = c.req.query("tab");
    const tab =
      requestedTab === "storage"
        ? "storage"
        : requestedTab === "audit"
          ? "audit"
          : requestedTab === "queue"
            ? "queue"
            : requestedTab === "translations"
              ? "translations"
              : "site";
    const translations =
      tab === "translations"
        ? buildUiTranslationAdminData(deps, {
            locale: c.req.query("locale"),
            q: c.req.query("q"),
            status: c.req.query("status"),
            page: c.req.query("page"),
            edit: c.req.query("edit"),
          })
        : null;
    return c.html(
      adminSettingsPage({
        user,
        quotaBytes: quotaBytes(),
        usedBytes: await usedBytes(deps.store),
        versions,
        cleanupReady,
        retentionDays: 30,
        auditPageSize: auditStatus.pageSize ?? DEFAULT_AUDIT_PAGE_SIZE,
        auditRetentionDays: auditStatus.retentionDays ?? DEFAULT_AUDIT_RETENTION_DAYS,
        auditTotal: auditStatus.records ?? 0,
        auditDriver: auditStatus.driver,
        auditCube: auditStatus.cube,
        scheduleEnabled: schedule.enabled,
        scheduleCube: schedule.cube,
        scheduleDriver: schedule.driver,
        scheduleJobs: schedule.jobs,
        tab,
        translations,
        settings,
        localeSlot: await localeSlotStatus(deps),
        defaultAssistant: defaultAssistant ? { slug: defaultAssistant.slug, name: defaultAssistant.name } : null,
        publicUrl: deps.config.publicUrl,
        queueSettings,
        queueStatus,
        queueJobs,
        ok: c.req.query("ok") ?? null,
        error: c.req.query("error") ?? null,
      }),
    );
  });

  /**
   * 排程佇列並發設定存檔（v8.70）。
   *
   * 這幾個數字是平台執行政策（並發與歷史保留），不屬於任何一顆 Cube；存完立刻
   * `kick` worker，讓排隊中的工作馬上吃到新的上限（不用等下一個排程 tick）。
   * 驗證失敗時保留舊值、把原因放進 flash。
   */
  router.post("/admin/settings/queue", async (c) => {
    const user = requireOwner(c);
    const body = await c.req.parseBody();
    const parsed = scheduleQueueSettingsSchema.safeParse({
      system: body.system,
      high: body.high,
      medium: body.medium,
      low: body.low,
      testGlobal: body.testGlobal,
      timeoutMinutes: body.timeoutMinutes,
      retentionDays: body.retentionDays,
    });
    if (!parsed.success) {
      const message = parsed.error.issues[0]?.message ?? t("輸入不正確");
      return c.redirect(`/admin/settings?tab=queue&error=${encodeURIComponent(message)}`);
    }
    await saveScheduleQueueSettings(deps.store, parsed.data);
    kickActiveScheduleQueue(deps.store);
    await writeAudit(deps.store, {
      actorType: "user",
      actorId: user.id,
      action: "settings.update",
      resource: "schedule_queue",
      result: "ok",
      // 稽核白名單有 method、timeoutMinutes 與 retentionDays；五個並發數字不在
      // 白名單，仍以 method 留痕，數值在設定頁可查。逾時與保留天數是執行／保存
      // 政策，另外記下來。
      detail: {
        method: "queue.update",
        timeoutMinutes: parsed.data.timeoutMinutes,
        retentionDays: parsed.data.retentionDays,
      },
    });
    return c.redirect(`/admin/settings?tab=queue&ok=${encodeURIComponent(t("排程佇列設定已儲存"))}`);
  });

  /**
   * 手動重跑一筆失敗／中斷的排程工作（v8.71）。
   *
   * 原本的失敗列留著（歷史），另插一筆 queued；服務層限制只有 failed／interrupted
   * 可以重跑，避免重複執行 succeeded 或已在跑的工作。
   */
  router.post("/admin/settings/queue/retry", async (c) => {
    const user = requireOwner(c);
    const body = await c.req.parseBody();
    const scheduleId = String(body.scheduleId ?? "").trim();
    const scheduledFor = Number(body.scheduledFor);
    if (!scheduleId || !Number.isFinite(scheduledFor) || scheduledFor <= 0) {
      return c.redirect(
        `/admin/settings?tab=queue&error=${encodeURIComponent(t("重跑參數不正確"))}`,
      );
    }
    const result = await retryScheduleQueueJob(deps, scheduleId, scheduledFor);
    if (!result.ok) {
      return c.redirect(`/admin/settings?tab=queue&error=${encodeURIComponent(result.reason)}`);
    }
    await writeAudit(deps.store, {
      actorType: "user",
      actorId: user.id,
      action: "schedule.retry",
      resource: `${scheduleId}@${scheduledFor}`,
      result: "ok",
      detail: { method: "queue.retry", status: "queued" },
    });
    return c.redirect(
      `/admin/settings?tab=queue&ok=${encodeURIComponent(t("已重新排入佇列"))}`,
    );
  });

  /**
   * 站台設定存檔。
   *
   * 驗證在 `platformSettingsSchema`（下限 8 碼與註冊表單的契約一致）；存完要
   * 立刻生效，所以 `savePlatformSettings()` 同時刷新記憶體快取 —— 不然站名要
   * 等到下一次重啟才換。
   */
  router.post("/admin/settings/site", async (c) => {
    const user = requireOwner(c);
    const body = await c.req.parseBody();
    // **介面語言不在這張表單裡**：那兩個值屬於語言插槽（`services/locale.ts`），
    // 後台只透過 `/admin/settings/locale` 呼叫插槽 API 去改。這裡把目前的快照
    // 原樣帶回去，免得存站名時順手把語言蓋成表單上的舊值。
    const current = currentPlatformSettings();
    const parsed = platformSettingsSchema.safeParse({
      siteName: String(body.siteName ?? ""),
      defaultLocale: current.defaultLocale,
      supportedLocales: current.supportedLocales,
    });
    if (!parsed.success) {
      const message = parsed.error.issues[0]?.message ?? t("輸入不正確");
      return c.redirect(`/admin/settings?tab=site&error=${encodeURIComponent(message)}`);
    }
    await savePlatformSettings(deps.store, parsed.data);
    await writeAudit(deps.store, {
      actorType: "user",
      actorId: user.id,
      action: "settings.update",
      resource: "settings",
      result: "ok",
      detail: {
        siteName: parsed.data.siteName,
      },
    });
    return c.redirect(`/admin/settings?tab=site&ok=${encodeURIComponent(t("站台設定已儲存"))}`);
  });

  /**
   * 介面語言：**只透過語言插槽改**（沒綁定就沒有這條路）。
   *
   * 三個動作各自獨立，跟插槽 API 的四個方法一一對應（`config` 只是讀）：
   * `default` → `setDefault`、`add` → `addLocale`、`remove` → `removeLocale`。
   * 一次只改一件事，是因為「預設語言一定要在支援清單裡」這個不變量要由那顆
   * Cube 維持 —— 平台若把整包中間狀態拼出來，就會有兩邊各算一次的機會。
   *
   * 成功的回應（完整的 `{ default, supported }`）由 `changeLocale()` 寫成新快照；
   * 失敗時快照不動，所以畫面不會顯示一組 Cube 其實沒接受的語言。
   */
  router.post("/admin/settings/locale", async (c) => {
    const user = requireOwner(c);
    const body = await c.req.parseBody();
    const action = String(body.action ?? "").trim();
    const locale = String(body.locale ?? "").trim();
    const method =
      action === "default" ? "setDefault" : action === "add" ? "addLocale" : action === "remove" ? "removeLocale" : null;
    if (!method) {
      return c.redirect(`/admin/settings?tab=site&error=${encodeURIComponent(t("不認得的介面語言動作"))}`);
    }
    try {
      const config = await changeLocale(deps, method, locale);
      await writeAudit(deps.store, {
        actorType: "user",
        actorId: user.id,
        action: "settings.update",
        resource: "locale",
        result: "ok",
        detail: {
          action: method,
          locale,
          defaultLocale: config.default,
          supportedLocales: config.supported,
        },
      });
      return c.redirect(
        `/admin/settings?tab=site&ok=${encodeURIComponent(
          `${t("介面語言已更新：預設")} ${config.default}${t("，支援")} ${config.supported.join(t("、"))}`,
        )}`,
      );
    } catch (error) {
      const message = error instanceof LocaleUnavailableError ? error.message : (error as Error).message;
      await writeAudit(deps.store, {
        actorType: "user",
        actorId: user.id,
        action: "settings.update",
        resource: "locale",
        result: "error",
        detail: { action: method, locale, error: message },
      });
      return c.redirect(`/admin/settings?tab=site&error=${encodeURIComponent(message)}`);
    }
  });

  /**
   * 介面翻譯的人工覆寫（v2.11.26）。
   *
   * 只寫 `data/locales/overrides/<locale>.json`，不碰出廠語言檔與自動補丁。
   * 原文（繁體中文 key）不在這裡改：那是程式的 key，改了等於改程式。空字串是
   * 合法翻譯；要恢復出廠／自動值請按重設。
   */
  router.post("/admin/settings/translations", async (c) => {
    const user = requireOwner(c);
    ensureUiTranslationStore(deps.config.paths?.dataDir ?? null);
    const body = await c.req.parseBody();
    const action = String(body.action ?? "").trim();
    const localeInput = String(body.locale ?? "").trim();
    const key = String(body.key ?? "");
    const q = String(body.q ?? "").trim();
    const statusInput = String(body.status ?? "all");
    const status = ["all", "base", "auto", "manual", "missing"].includes(statusInput)
      ? statusInput
      : "all";
    const pageInput = String(body.page ?? "");
    const page = /^\d+$/.test(pageInput) ? pageInput : "1";
    const locale = normalizeLocale(localeInput);
    const targets = availableUiLocales().filter((tag) => tag !== SOURCE_UI_LOCALE);
    const back = (extra: { ok?: string; error?: string }): string =>
      uiTranslationRedirect({ locale: locale ?? undefined, q, status, page, ...extra });

    if (!locale || !targets.includes(locale)) {
      return c.redirect(back({ error: t("這個語言目前不可用") }));
    }
    if (!key || !allUiKeys().includes(key)) {
      return c.redirect(back({ error: t("找不到這個翻譯 key") }));
    }

    if (action === "save") {
      if (typeof body.text !== "string") {
        return c.redirect(back({ error: t("譯文欄位不完整") }));
      }
      if (uiPlaceholderSignature(key) !== uiPlaceholderSignature(body.text)) {
        return c.redirect(back({ error: t("譯文的變數和原文不一致") }));
      }
      if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(body.text)) {
        return c.redirect(back({ error: t("譯文不能包含控制字元") }));
      }
      try {
        saveManualUiTranslation(locale, key, body.text);
        await writeAudit(deps.store, {
          actorType: "user",
          actorId: user.id,
          action: "settings.update",
          resource: "ui_translation",
          result: "ok",
          detail: { method: "translation.save", source: locale },
        });
        return c.redirect(back({ ok: t("翻譯已儲存") }));
      } catch (error) {
        const message = (error as Error).message;
        await writeAudit(deps.store, {
          actorType: "user",
          actorId: user.id,
          action: "settings.update",
          resource: "ui_translation",
          result: "error",
          detail: { method: "translation.save", errorCode: "ui_translation.save_failed" },
        });
        return c.redirect(back({ error: message }));
      }
    }

    if (action === "reset") {
      try {
        removeManualUiTranslation(locale, key);
        await writeAudit(deps.store, {
          actorType: "user",
          actorId: user.id,
          action: "settings.update",
          resource: "ui_translation",
          result: "ok",
          detail: { method: "translation.reset", source: locale },
        });
        return c.redirect(back({ ok: t("已重設為出廠或自動譯文") }));
      } catch (error) {
        const message = (error as Error).message;
        await writeAudit(deps.store, {
          actorType: "user",
          actorId: user.id,
          action: "settings.update",
          resource: "ui_translation",
          result: "error",
          detail: { method: "translation.reset", errorCode: "ui_translation.reset_failed" },
        });
        return c.redirect(back({ error: message }));
      }
    }

    return c.redirect(back({ error: t("不認得的翻譯動作") }));
  });

  router.post("/admin/settings/cleanup", async (c) => {
    const user = requireOwner(c);
    try {
      const result = await cleanupUnusedVersions(deps);
      await writeAudit(deps.store, {
        actorType: "user",
        actorId: user.id,
        action: "storage.cleanup",
        resource: "cube_versions",
        result: "ok",
        detail: { deletedCount: result.deleted.length, freedBytes: result.freedBytes },
      });
      return c.redirect(
        `/admin/settings?ok=${encodeURIComponent(
          `${t("已清理")} ${result.deleted.length} ${t("個未使用版本，釋放")} ${(result.freedBytes / 1024).toFixed(1)} KB`,
        )}`,
      );
    } catch (error) {
      const message = error instanceof AppError ? error.message : (error as Error).message;
      await writeAudit(deps.store, {
        actorType: "user",
        actorId: user.id,
        action: "storage.cleanup",
        resource: "cube_versions",
        result: "error",
        detail: { errorCode: error instanceof AppError ? error.code : "system.internal" },
      });
      return c.redirect(`/admin/settings?error=${encodeURIComponent(`${t("清理失敗：")}${message}`)}`);
    }
  });

  return router;
}
