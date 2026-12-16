/**
 * 模型測試頁（`/model-tests`）與它的兩個 JSON 端點。
 *
 * ## 這一頁在回答什麼
 *
 * 「這台機器上有哪些模型測過、哪一顆值得用」。它**不依賴插槽綁定**：直接填
 * 端點＋金鑰＋模型就能測一顆候選模型（「先測再決定要不要綁」），測完寫進
 * `model_tests`，之後在這裡隨時查得到，其他頁面也查得到同一張表。
 *
 * ## 為什麼平台可以填這三個欄位
 *
 * 平台平常不認得任何 Cube 的設定欄位（每個插槽的設定表單由那顆 Cube 的
 * `config.schema.json` 決定）。這一頁是**刻意的例外**：要記錄「哪一顆模型」，
 * 就一定需要一個模型身分（端點＋金鑰＋模型名），而這三格正好是官方 AI／嵌入／
 * 決策三顆 Cube 共同的宣告。填進來的值仍然交給 `parseConfigValues()` 驗證、
 * 再交給那顆 Cube 的 `chat()`／`embed()`／`decide()` 使用 —— 平台自己不連端點。
 *
 * ## 端點
 *
 * - `POST /model-tests/run`：跑一步（一次一步，畫面才能說「現在在測什麼」）。
 * - `GET /model-tests/progress`：那一輪「推理能力」現在跑到第幾個小請求
 *   （畫面在等 30–60 秒時輪詢，見 `runAiTestStep` 的 `progressId`）。
 * - `POST /model-tests/models`：用填進來的端點＋金鑰問模型清單（cube 的
 *   `options(ctx, "models")`），不儲存。
 * - `POST /model-tests/save`：把跑完的一輪寫進 `model_tests`（分數與判定由
 *   伺服器**從步驟結果重算**，不信任前端算好的結論）。
 *
 * 全部只給擁有者用；測試會真的打端點，所以一律 `cache-control: no-store`。
 *
 * @module
 */

import { Hono } from "hono";
import type { Context } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import {
  decryptSecret,
  encryptSecret,
  getBinding,
  getInstallation,
  getInstallationSecret,
  listInstallations,
  writeAudit,
} from "@aicubes/kernel";
import type { InstallationView } from "@aicubes/kernel";
import { loadConfigSchema, parseConfigValues } from "@aicubes/cube-loader";
import type { ConfigSchemaDoc } from "@aicubes/cube-loader";
import { Errors, normalizeReasoningLevel } from "@aicubes/shared";
import type { ReasoningLevel } from "@aicubes/shared";
import type { Deps } from "../config";
import type { AppEnv } from "../middleware/session";
import { requireOwner } from "../middleware/session";
import {
  AI_CODE_TEST_STEPS,
  AI_QUALITY_TEST_STEPS,
  AI_TEST_STEPS,
  AI_TRANSLATION_TEST_STEPS,
  aiTestProgressOf,
  aiTestSupported,
  runAiTestStep,
} from "../services/ai-test";
import type { ModelTestStep } from "../services/ai-test";
import {
  DECISION_TEST_STEPS,
  decisionTestSupported,
  runDecisionTestStep,
} from "../services/decision-test";
import type { DecisionTestStep } from "../services/decision-test";
import {
  EMBEDDING_TEST_STEPS,
  embeddingTestSupported,
  runEmbeddingTestStep,
} from "../services/embedding-test";
import type { EmbeddingTestStep } from "../services/embedding-test";
import {
  MODEL_TEST_KINDS,
  capabilityMatchesConfig,
  capabilityProfileOfDetails,
  deleteModelTest,
  deleteModelTestsFor,
  listModelTests,
  modelHighlights,
  modelOptionLabel,
  modelTestSummary,
  modelTestVerdictNote,
  normalizeBaseUrl,
  normalizeModelName,
  previousApiKey,
  saveModelTest,
  modelProfiles,
  storedCapabilityProfile,
} from "../services/model-tests";
import type { ModelTestKind, ModelTestRecord } from "../services/model-tests";
import {
  PAGE_TEST_SUITES,
  capabilityProfileFromSteps,
  pageSuiteOf,
  summarizeRun,
} from "../services/model-test-suites";
import type { RunStepResult } from "../services/model-test-suites";
import { runCubeOptions, settingsCapabilities } from "../services/cube-settings";
import { modelTestPage } from "../views/model-test";
import { t } from "../i18n";

/**
 * kind → 要用哪個插槽的 Cube 執行。
 *
 * 翻譯與程式測試都是 `ai` 插槽上的一顆模型（那兩顆 Cube 只吃聊天補全；
 * 「翻譯語料」與「程式題」是平台出的題目，不是那兩顆插槽的 API）。
 */
const KIND_SLOT: Record<ModelTestKind, string> = {
  chat: "ai",
  agent: "ai",
  translation: "ai",
  code: "ai",
  embedding: "embedding",
  decision: "systemone",
};

/** 每一種 kind 合法的步驟（路由驗證；畫面只會照自己的清單送）。 */
const KIND_STEPS: Record<ModelTestKind, readonly string[]> = {
  // chat 除了整套的 6 步，也接受「單題」步驟（`quality:math`…）：模型測試頁現在是
  // 一顆鈕跑一組、進度條一格一格動：基本測試＝暖機＋能力偵測，進階測試＝暖機＋
  // 首字＋速度＋基礎 6 題各一步（v2.01.29 拆開）。
  chat: [...AI_TEST_STEPS, ...AI_QUALITY_TEST_STEPS],
  agent: ["warmup", "capabilities", "first-token", "throughput", "agent", "agent-deep"],
  translation: AI_TRANSLATION_TEST_STEPS,
  // 程式測試：暖機＋速度，再逐題 `code:<題目 id>`（每一題都真的執行）。
  code: AI_CODE_TEST_STEPS,
  embedding: EMBEDDING_TEST_STEPS,
  decision: DECISION_TEST_STEPS,
};

function kindOf(value: unknown): ModelTestKind | null {
  const text = String(value ?? "");
  return (MODEL_TEST_KINDS as readonly string[]).includes(text) ? (text as ModelTestKind) : null;
}

/** 這個安裝能不能跑這種測試（能力宣告，不是 cube 型別）。 */
function supportsKind(kind: ModelTestKind, installation: InstallationView): boolean {
  if (kind === "embedding") return embeddingTestSupported(installation);
  if (kind === "decision") return decisionTestSupported(installation);
  return aiTestSupported(installation);
}

/** 該插槽目前綁定、而且真的支援這種測試的那顆（沒有就是 null）。 */
async function boundInstallation(
  deps: Deps,
  slot: string,
  kind: ModelTestKind,
): Promise<InstallationView | null> {
  const binding = await getBinding(deps.store, slot);
  if (!binding?.installation_id) return null;
  const installation = await getInstallation(deps.store, binding.installation_id);
  if (!installation || !supportsKind(kind, installation)) return null;
  return installation;
}

/**
 * 要用哪一顆 Cube 去跑這種測試。
 *
 * 先看插槽綁定（那是使用者真正在用的那一顆，行為最接近線上）；沒綁或綁的那顆
 * 不支援，就退到**任何已安裝且支援**的版本（`listInstallations()` 已按安裝時間
 * 新到舊排）。完全沒有＝這一頁不能測這種 kind，畫面會說明要先裝哪顆。
 */
async function installationForKind(
  deps: Deps,
  kind: ModelTestKind,
): Promise<InstallationView | null> {
  const slot = KIND_SLOT[kind];
  const bound = await boundInstallation(deps, slot, kind);
  if (bound) return bound;
  const installations = await listInstallations(deps.store);
  return installations.find((item) => supportsKind(kind, item)) ?? null;
}

async function secretNames(deps: Deps, installationId: string): Promise<string[]> {
  const rows = await deps.store.all<{ key: string }>(
    "SELECT `key` FROM secrets WHERE owner_type = 'installation' AND owner_id = ?",
    installationId,
  );
  return rows.map((row) => row.key);
}

/**
 * 把「端點＋金鑰＋模型」變成這次要交給 cube 的設定。
 *
 * 跟設定頁同一支解析器（`parseConfigValues()`）：這一頁能測的設定，就是存檔會
 * 接受的那一份。差別只有金鑰來源：
 *
 * 1. 表單有填 → 用填的；
 * 2. 沒填 → 用這顆模型**上次測試存下來的金鑰**（`model_tests.api_key_enc`）；
 * 3. 再沒有 → 用插槽已存的金鑰（同一顆 Cube 的設定）。
 *
 * 三個都沒有就是「必填」錯誤，不會拿空金鑰去連。
 */
async function candidateSettings(
  deps: Deps,
  installation: InstallationView,
  doc: ConfigSchemaDoc,
  raw: Record<string, unknown>,
  savedKey: string | null,
): Promise<{ config: Record<string, unknown>; secrets: Record<string, string>; errors: string[] }> {
  const present = await secretNames(deps, installation.id);
  if (savedKey) present.push("apiKey");
  const parsed = parseConfigValues(doc, {
    raw,
    existing: installation.config,
    presentSecrets: present,
  });
  const secrets: Record<string, string> = { ...parsed.secrets };
  for (const field of doc.fields) {
    if (!field.writeOnly || secrets[field.key]) continue;
    if (field.key === "apiKey" && savedKey) {
      secrets.apiKey = savedKey;
      continue;
    }
    const stored = await getInstallationSecret(deps.store, installation.id, field.key);
    if (stored) secrets[field.key] = decryptSecret(stored.valueEnc, deps.config.masterKey);
  }
  return { config: parsed.config, secrets, errors: parsed.errors };
}

/**
 * 這一輪要注入給 Cube 的能力 profile（推理能力偵測的結果）。
 *
 * 為什麼一定要注入：Cube 執行時靠 `_capabilities` 把「關／低／中／高」翻譯成這顆
 * 模型真的吃的參數（例如 Qwen4 的中→high、高→xhigh）。模型測試頁選了等級、卻
 * 沒有這份對照表，四級就會送出同樣的空參數 —— 跑出來的四份結果一模一樣。
 *
 * 來源有兩個：
 * 1. 同一次「基本測試」剛量到的那一份（前端把 capabilities 步驟的回傳原樣帶回；進階
 *    測試沒有那一步，所以換等級重測時走下面第 2 條）；
 * 2. 這顆模型上一次測試留下的（DB 的 `details_json.capabilityProfile`）。
 * 兩個都要通過 {@link capabilityMatchesConfig}：端點／模型／額外參數對不上就不算數。
 */
async function capabilityForRun(
  deps: Deps,
  body: Record<string, unknown>,
  config: { baseUrl: string; model: string; extraBody: unknown },
): Promise<Record<string, unknown> | null> {
  const submitted = capabilityProfileOfDetails({ capabilityProfile: body.profile });
  if (submitted && capabilityMatchesConfig(submitted, config)) return submitted;
  const stored = await storedCapabilityProfile(deps.store, {
    baseUrl: config.baseUrl,
    model: config.model,
  });
  if (!stored) return null;
  return capabilityMatchesConfig(stored.profile, config) ? stored.profile : null;
}

/**
 * 表單記住的東西：端點、金鑰、模型名稱、思考等級（存在這台瀏覽器的 cookie 裡）。
 *
 * 為什麼要有：這一頁是「先測再決定」，同一顆端點／同一把金鑰常常要連測好幾顆
 * 模型。只存在 `model_tests.api_key_enc` 的話，第一次（還沒存過任何一列）每次
 * 重新整理都要重打，換一顆模型也要重打 —— 實際上就是打不完。
 *
 * 為什麼放 cookie 而不是 DB：那是「這台瀏覽器上次填了什麼」，不是平台設定；
 * 換一台機器就不該看到。`httpOnly`（前端讀不到）、`sameSite=Lax`、金鑰用
 * `encryptSecret()` 加密（主金鑰換過就解不開，自動失效）—— 明文金鑰不會出現在
 * 任何地方。
 */
const FORM_COOKIE = "mt_form";

/** 記住 30 天；過期就當成沒填過。 */
const FORM_COOKIE_MAX_AGE = 30 * 24 * 60 * 60;

/** cookie 上限 4KB：加密後太長就放棄記住（總比整個 cookie 被瀏覽器丟掉好）。 */
const FORM_COOKIE_MAX_LENGTH = 3_600;

interface RememberedForm {
  baseUrl: string;
  apiKey: string;
  model: string;
  /**
   * 表單上的「思考」上次停在哪一級（v2.01.39）。
   *
   * 為什麼要記：跑完一輪、按「關閉」會重新載入整頁（畫像與紀錄都由伺服器從
   * 資料庫重畫），表單也是伺服器畫的 —— 不記住這一格，重畫時只能填預設「中」。
   * 使用者明明在測試前選了「關」，畫面卻默默跳回「中」；接著按代理測試，紀錄
   * 就真的寫成「中」，跟他以為的不一樣。
   *
   * 存的是使用者選的原值；某顆模型實際分不分得出四級由畫面再收斂
   * （`reasoningLevelFor()`）—— 這裡不做模型層的判斷（cookie 不查 DB）。
   */
  reasoning: ReasoningLevel;
}

function readRememberedForm(c: Context<AppEnv>, deps: Deps): RememberedForm | null {
  const raw = getCookie(c, FORM_COOKIE);
  if (!raw) return null;
  try {
    const value = JSON.parse(
      decryptSecret(raw, Buffer.from(deps.config.masterKey)),
    ) as Partial<RememberedForm> | null;
    if (!value || typeof value !== "object") return null;
    return {
      baseUrl: normalizeBaseUrl(value.baseUrl),
      apiKey: String(value.apiKey ?? ""),
      model: normalizeModelName(value.model),
      // 舊 cookie 沒有這一格：退回舊行為的預設「中」。
      reasoning: normalizeReasoningLevel(value.reasoning),
    };
  } catch {
    // cookie 壞掉／主金鑰換過：當作沒記住，不要讓頁面 500。
    return null;
  }
}

function writeRememberedForm(
  c: Context<AppEnv>,
  deps: Deps,
  state: RememberedForm,
): void {
  let sealed = "";
  try {
    sealed = encryptSecret(JSON.stringify(state), Buffer.from(deps.config.masterKey));
  } catch {
    return;
  }
  if (sealed.length > FORM_COOKIE_MAX_LENGTH) return;
  setCookie(c, FORM_COOKIE, sealed, {
    httpOnly: true,
    sameSite: "Lax",
    path: "/",
    secure: deps.config.publicUrl.startsWith("https://"),
    maxAge: FORM_COOKIE_MAX_AGE,
  });
}

/**
 * 把這次送來的值記進 cookie。
 *
 * 只更新有值的欄位：金鑰留空＝「用記住的那把」，不能因為這次留空就把它清掉。
 * 但**端點換了、金鑰留空**時要清掉舊金鑰 —— 不然會拿 A 端點的金鑰去打 B 端點，
 * 錯誤訊息會變成「金鑰無效」，查起來會查錯方向。
 */
function rememberForm(
  c: Context<AppEnv>,
  deps: Deps,
  body: Record<string, unknown>,
): void {
  const baseUrl = normalizeBaseUrl(body.baseUrl);
  const apiKey = String(body.apiKey ?? "").trim();
  const model = normalizeModelName(body.model);
  if (!baseUrl && !apiKey && !model) return;
  const previous = readRememberedForm(c, deps);
  const sameEndpoint = previous !== null && baseUrl === previous.baseUrl;
  // 思考級：沒帶（或空字串）＝「這次不是來改它的」，沿用上一份，不要用預設值蓋掉
  // 使用者真的選過的那一級（舊前端、只送端點與模型的呼叫都走這裡）。
  const submittedReasoning = typeof body.reasoning === "string" ? body.reasoning.trim() : "";
  const reasoning = submittedReasoning
    ? normalizeReasoningLevel(submittedReasoning)
    : (previous?.reasoning ?? "medium");
  writeRememberedForm(c, deps, {
    baseUrl: baseUrl || previous?.baseUrl || "",
    apiKey: apiKey || (sameEndpoint ? previous.apiKey : ""),
    model: model || previous?.model || "",
    reasoning,
  });
}

/** 這台瀏覽器記住的金鑰（端點要對得上才用；換端點就不該沿用別人的金鑰）。 */
function rememberedApiKey(
  c: Context<AppEnv>,
  deps: Deps,
  baseUrl: string,
): string | null {
  const remembered = readRememberedForm(c, deps);
  if (!remembered?.apiKey) return null;
  return remembered.baseUrl === normalizeBaseUrl(baseUrl) ? remembered.apiKey : null;
}

/** 解析 JSON body（不是 JSON 或不是物件就是空物件：錯誤交給下面的欄位驗證講）。 */
async function jsonBody(c: Context<AppEnv>): Promise<Record<string, unknown>> {
  try {
    const value = await c.req.json();
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function fail(c: Context<AppEnv>, message: string, status = 400): Response {
  return c.json({ ok: false, message }, status as never, { "cache-control": "no-store" });
}

/** 手動表單的欄位（端點、金鑰、模型；附加參數只給 chat 類的 cube）。 */
function manualRaw(body: Record<string, unknown>): Record<string, unknown> {
  const raw: Record<string, unknown> = {
    baseUrl: String(body.baseUrl ?? "").trim(),
    apiKey: String(body.apiKey ?? "").trim(),
    model: String(body.model ?? "").trim(),
  };
  const extraBody = body.extraBody;
  if (typeof extraBody === "string" && extraBody.trim()) raw.extraBody = extraBody;
  else if (extraBody && typeof extraBody === "object") raw.extraBody = JSON.stringify(extraBody);
  return raw;
}

/**
 * 已測過、而且結論是「適合」的模型（其他頁面要查的就是這個）。
 *
 * 例：AI 插槽的設定頁可以顯示「你這顆模型的 agent 測試結果是 4/6、不適合」，
 * 不必自己重算門檻。查詢用 `fit_agent = 1`，只回最近的幾筆。
 */
export async function suitableModels(
  deps: Deps,
  fit: ModelTestKind,
  limit = 20,
): Promise<ModelTestRecord[]> {
  const rows = await listModelTests(deps.store, { fit, limit: limit * 3 });
  const seen = new Map<string, ModelTestRecord>();
  for (const row of rows) {
    const key = `${row.baseUrl}\u0000${row.model}`;
    if (seen.has(key)) continue;
    seen.set(key, row);
    if (seen.size >= limit) break;
  }
  return [...seen.values()];
}

export function modelTestRoutes(deps: Deps) {
  const router = new Hono<AppEnv>();

  /**
   * 頁面。
   *
   * 預設值來自 `ai` 插槽綁定的那一顆（端點與模型名稱）——使用者最常測的就是
   * 「現在在用的那一顆，換個模型看看」。金鑰永遠不顯示（只顯示「已存過」）。
   */
  router.get("/model-tests", async (c) => {
    const user = requireOwner(c);
    // 一次拿全部畫像（排序在服務層），哪一頁交給 view 切 —— `?page=` 只是畫面的事，
    // 不影響「剛測完的那顆排第一」；測試紀錄不在這一頁顯示，所以不查歷史。
    const profiles = await modelProfiles(deps.store);
    const aiBound = await boundInstallation(deps, "ai", "chat");
    const remembered = readRememberedForm(c, deps);
    const defaults = {
      // 表單預設值：這台瀏覽器上次填的優先（重新整理不用重打），沒有才用插槽綁定的。
      baseUrl: remembered?.baseUrl || normalizeBaseUrl(aiBound?.config.baseUrl),
      model: remembered?.model || normalizeModelName(aiBound?.config.model),
      // 金鑰不回顯（httpOnly cookie 也讀不到）；只給後四碼當提示。
      keyHint: remembered?.apiKey ? remembered.apiKey.slice(-4) : "",
      // 思考級也照上次選的畫：跑完一輪按「關閉」會整頁重載，伺服器重畫表單時
      // 沒有這個值就會跳回預設「中」（使用者以為還停在關，接著測就記成中）。
      // 沒有記住（第一次來）不填，畫面自己用預設「中」。
      reasoning: remembered ? remembered.reasoning : null,
    };
    // 每一顆測試鈕有沒有可執行的 Cube。同一種 kind 可能對到好幾顆鈕（算數、邏輯、
    // 推理、看圖都是 chat；代理測試是 agent kind，跑在同一顆 ai Cube 上），問一次
    // 就夠；planned 的（上下文測試）永遠可以按，只是還不能跑。
    const [chatCube, agentCube, translationCube, codeCube, embeddingCube, decisionCube] =
      await Promise.all([
        installationForKind(deps, "chat"),
        installationForKind(deps, "agent"),
        installationForKind(deps, "translation"),
        installationForKind(deps, "code"),
        installationForKind(deps, "embedding"),
        installationForKind(deps, "decision"),
      ]);
    const kindAvailable: Record<ModelTestKind, boolean> = {
      chat: Boolean(chatCube),
      agent: Boolean(agentCube),
      translation: Boolean(translationCube),
      code: Boolean(codeCube),
      embedding: Boolean(embeddingCube),
      decision: Boolean(decisionCube),
    };
    // 能力偵測那一格只畫在「這顆 Cube 真的實作了 capabilities()」的時候：綁定頁的
    // 對話框是依能力篩步驟，這一頁的題組是靜態清單，不篩就會出現「跑到第二格失敗、
    // 整輪中止」——使用者看到的是「測試壞了」，其實只是那顆 Cube 沒有這個功能。
    const capabilityTest = chatCube
      ? (await settingsCapabilities(deps, chatCube)).capabilities
      : true;
    const available: Record<string, boolean> = {};
    for (const suite of PAGE_TEST_SUITES) {
      available[suite.id] = suite.planned === true || kindAvailable[suite.kind];
    }
    return c.html(
      modelTestPage({
        user,
        profiles,
        profilePage: Number(c.req.query("page") ?? "1") || 1,
        defaults,
        available,
        capabilityTest,
        ok: c.req.query("ok") ?? null,
        error: c.req.query("error") ?? null,
      }),
    );
  });

  /**
   * 跑一步。一次一步的理由跟 `/bindings/:slot/ai-test` 一樣：慢模型一步可能
   * 幾十秒，畫面要能邊跑邊說「現在在測什麼」，慢模型也不會讓一個請求撐到分鐘。
   */
  router.post("/model-tests/run", async (c) => {
    const user = requireOwner(c);
    const body = await jsonBody(c);
    const kind = kindOf(body.kind);
    if (!kind) return fail(c, `${t("不認得的測試種類「")}${String(body.kind ?? "")}${t("」")}`);
    const step = String(body.step ?? "");
    if (!KIND_STEPS[kind].some((item) => item === step)) {
      return fail(c, `${t("「")}${kind}${t("」沒有這個步驟「")}${step}${t("」（只接受")} ${KIND_STEPS[kind].join(t("／"))}${t("）")}`);
    }
    const installation = await installationForKind(deps, kind);
    if (!installation) {
      return fail(
        c,
        `${t("找不到可以執行「")}${kind}${t("」測試的 Cube：請先從市集安裝")} ${KIND_SLOT[kind]} ${t("插槽用的 Cube（或先綁定它）")}`,
      );
    }
    const schemaResult = loadConfigSchema(deps.config.paths, installation.version);
    if (!schemaResult.ok) {
      return fail(c, `${t("讀不到這顆 Cube 的設定 schema：")}${schemaResult.reason}`);
    }
    rememberForm(c, deps, body);
    const baseUrl = normalizeBaseUrl(body.baseUrl);
    const model = normalizeModelName(body.model);
    // 金鑰來源：DB（同一顆模型上次存過的）→ 這台瀏覽器記住的（同一個端點）。
    const savedKey =
      (await previousApiKey(deps.store, deps.config.masterKey, { baseUrl, model })) ??
      rememberedApiKey(c, deps, baseUrl);
    const parsed = await candidateSettings(
      deps,
      installation,
      schemaResult.doc,
      manualRaw(body),
      savedKey,
    );
    if (parsed.errors.length > 0) return fail(c, parsed.errors.join(t("；")));

    // 思考等級＋對照表：有 profile 才翻譯得出「中→high」這種值（見 capabilityForRun）。
    const reasoning = normalizeReasoningLevel(body.reasoning);
    if (step !== "capabilities") {
      const capability = await capabilityForRun(deps, body, {
        baseUrl,
        model,
        extraBody: parsed.config.extraBody,
      });
      if (capability) parsed.config._capabilities = capability;
    }

    const startedAt = Date.now();
    // 逐項進度只給「推理能力」用：前端在按下去之前先產生一個 id，等的時候拿它來
    // 問「現在跑到第幾個小請求」（見下面的 GET /model-tests/progress）。
    const progressId = String(body.progressId ?? "").trim().slice(0, 64);
    const outcome =
      kind === "embedding"
        ? await runEmbeddingTestStep(deps, installation, {
            config: parsed.config,
            secrets: parsed.secrets,
            step: step as EmbeddingTestStep,
          })
        : kind === "decision"
          ? await runDecisionTestStep(deps, installation, {
              config: parsed.config,
              secrets: parsed.secrets,
              step: step as DecisionTestStep,
            })
          : await runAiTestStep(deps, installation, {
              config: parsed.config,
              secrets: parsed.secrets,
              step: step as ModelTestStep,
              reasoning,
              ...(progressId ? { progressId } : {}),
            });

    await writeAudit(deps.store, {
      actorType: "user",
      actorId: user.id,
      action: "model.test",
      resource: kind,
      result: outcome.ok ? "ok" : "error",
      // 只寫白名單欄位：哪一種、哪一步、哪顆 Cube、多久。
      detail: {
        slot: KIND_SLOT[kind],
        cubeId: installation.version.cubeId,
        cubeVersion: installation.version.version,
        step,
        latencyMs: outcome.ms,
      },
    });
    return c.json(outcome, 200, { "cache-control": "no-store" });
  });

  /**
   * 「推理能力」那一步現在跑到第幾個小請求（畫面在等 30–60 秒時輪詢）。
   *
   * 為什麼要有這一支：那 9 個小請求是 Cube 內部跑的，一次 POST 要等全部跑完才有
   * 回應；畫面在等的時候只能盯著一列「推理能力」。有這個逐項進度，畫面就能一行
   * 一項打勾（見 `runAiTestStep` 的 `progressId`）。
   *
   * 只回「哪一筆、花多久、成功或失敗」——沒有答案、沒有金鑰，所以擁有者就夠。
   * 跑完的結果在記憶體留兩分鐘：畫面最後一次輪詢可能比 POST 早一點點到，那時也要
   * 拿得到完整清單（不然最後一項會停在「跑中」）。查不到（跑完太久、伺服器重啟）
   * 就回空清單，畫面照 POST 回來的 `breakdown` 畫最終結果。
   */
  router.get("/model-tests/progress", async (c) => {
    requireOwner(c);
    const snapshot = aiTestProgressOf(String(c.req.query("id") ?? ""));
    return c.json(
      { ok: true, done: snapshot?.done ?? false, events: snapshot?.events ?? [] },
      200,
      { "cache-control": "no-store" },
    );
  });

  /** 用表單上的端點＋金鑰抓模型清單（交給 cube 的 `options(ctx, "models")`，不儲存）。 */
  router.post("/model-tests/models", async (c) => {
    requireOwner(c);
    const body = await jsonBody(c);
    const kind = kindOf(body.kind) ?? "chat";
    const installation = await installationForKind(deps, kind);
    if (!installation) return fail(c, `${t("找不到可以抓模型清單的 Cube（")}${KIND_SLOT[kind]} ${t("插槽）")}`);
    const schemaResult = loadConfigSchema(deps.config.paths, installation.version);
    if (!schemaResult.ok) return fail(c, `${t("讀不到設定 schema：")}${schemaResult.reason}`);
    const doc = schemaResult.doc;
    if (!doc.fields.some((field) => field.optionsFrom === "models")) {
      return fail(c, t("這顆 Cube 沒有宣告模型清單的來源，請直接手動輸入模型名稱"));
    }
    rememberForm(c, deps, body);
    const baseUrl = normalizeBaseUrl(body.baseUrl);
    const model = normalizeModelName(body.model);
    // 金鑰來源：DB（同一顆模型上次存過的）→ 這台瀏覽器記住的（同一個端點）。
    const savedKey =
      (await previousApiKey(deps.store, deps.config.masterKey, { baseUrl, model })) ??
      rememberedApiKey(c, deps, baseUrl);
    const parsed = await candidateSettings(deps, installation, doc, manualRaw(body), savedKey);
    if (parsed.errors.length > 0) return fail(c, parsed.errors.join(t("；")));
    const result = await runCubeOptions(deps, installation, {
      source: "models",
      config: parsed.config,
      secrets: parsed.secrets,
    });
    if (!result.ok) return fail(c, result.message, 502);
    // 清單上的每一行補上「這顆測過嗎、幾分、是不是冠軍」：使用者按「抓清單」就是
    // 為了挑一顆來測，名字本身看不出哪一顆已經有結論（v2.01.13）。
    const highlights = await modelHighlights(deps.store, { baseUrl, kind });
    const options = result.options.map((option) => ({
      value: option.value,
      label: modelOptionLabel(option.label, highlights.get(normalizeModelName(option.value)), kind),
    }));
    return c.json({ ok: true, options }, 200, { "cache-control": "no-store" });
  });

  /**
   * 只記住表單（端點、金鑰、模型名）—— 不打端點、不寫紀錄。
   *
   * 為什麼需要：cookie 也會在 `run`／`save`／`models` 時被更新，但「填完端點與金鑰、
   * 還沒按任何按鈕就重新整理」時，那些請求都還沒發生 —— 那正是最常被抱怨「剛打的
   * 金鑰又不見了」的時候。所以畫面在欄位 `change` 時呼叫這裡（延遲 400ms，打字
   * 途中不會一直送）。
   */
  router.post("/model-tests/remember", async (c) => {
    requireOwner(c);
    const body = await jsonBody(c);
    rememberForm(c, deps, body);
    return c.json({ ok: true }, 200, { "cache-control": "no-store" });
  });

  /**
   * 存一輪測試結果。
   *
   * 分數、metrics、判定**全部由伺服器從步驟結果算**（`summarizeRun()` ＋
   * `modelTestVerdict()`）：前端只回報每一步的原始結果。讓人不能改分數，也讓
   * 「同一顆模型在兩頁結論不一樣」這種事不會發生。
   */
  router.post("/model-tests/save", async (c) => {
    const user = requireOwner(c);
    const body = await jsonBody(c);
    const kind = kindOf(body.kind);
    if (!kind) return fail(c, `${t("不認得的測試種類「")}${String(body.kind ?? "")}${t("」")}`);
    const model = normalizeModelName(body.model);
    if (!model) return fail(c, t("沒有模型名稱，不能存這一輪（端點抓不到模型名時請手動填）"));
    rememberForm(c, deps, body);
    const steps = Array.isArray(body.steps) ? (body.steps as RunStepResult[]) : [];
    if (steps.length === 0) return fail(c, t("沒有步驟結果，不能存這一輪"));
    // 記下是哪一顆測試鈕跑的：算數、邏輯、推理、看圖都存成 chat，歷史與畫像要靠
    // 這個欄位才分得出來（舊紀錄沒有它就照 kind 印）。
    const suite = pageSuiteOf(String(body.suite ?? ""));
    if (suite && suite.kind !== kind) {
      return fail(c, `${t("「")}${suite.label}${t("」是")} ${suite.kind} ${t("的測試，不能存成")} ${kind}`);
    }
    const summary = summarizeRun(kind, steps);
    // 能力 profile（推理能力那一輪的原始結果）跟著這一列存：綁定 AI 插槽時要用的
    // 就是它，存在這裡才不必為了「換一個地方填設定」再測一次（v2.01.18）。
    const capabilityProfile = capabilityProfileFromSteps(steps);
    // 非推理模型的「思考等級」沒有意義：Cube 對它一律不送思考參數，四級送出去
    // 完全一樣。寫成當下選單停的那一級（例如「中」）只會讓卡片多出一份「中」的
    // 結果 —— 使用者看到的是「這顆明明不思考，為什麼記成中」。一律記成「關」，
    // 對齊畫面（表單對這種模型鎖在「關」）與卡片的不思考徽章。
    // 用這一輪的 profile（基本測試會帶）或這顆模型上次留下的那一份，
    // 兩者都是「端點＋模型」的屬性，跟這一輪選哪一級無關。
    const storedForLevel =
      capabilityProfile ??
      (
        await storedCapabilityProfile(deps.store, {
          baseUrl: normalizeBaseUrl(body.baseUrl),
          model,
        })
      )?.profile ??
      null;
    const reasoning =
      storedForLevel && storedForLevel.reasoning === false
        ? "none"
        : normalizeReasoningLevel(body.reasoning);
    const installation = await installationForKind(deps, kind);
    const startedAt = Number(body.startedAt);
    const finishedAt = Number(body.finishedAt);
    const record = await saveModelTest(deps.store, deps.config.masterKey, {
      kind,
      modelType: kind === "embedding" ? "embedding" : kind === "decision" ? "decision" : "chat",
      slot: KIND_SLOT[kind],
      cubeId: installation?.version.cubeId ?? "",
      cubeVersion: installation?.version.version ?? "",
      baseUrl: normalizeBaseUrl(body.baseUrl),
      apiKey: String(body.apiKey ?? "").trim() || undefined,
      model,
      source: "manual",
      reasoning,
      score: summary.score,
      total: summary.total,
      vision: summary.vision,
      capabilities: summary.capabilities,
      metrics: summary.metrics,
      details: {
        ...summary.details,
        ...(capabilityProfile ? { capabilityProfile } : {}),
        ...(suite ? { suite: suite.id } : {}),
      },
      actorId: user.id,
      note: String(body.note ?? ""),
      startedAt: Number.isFinite(startedAt) && startedAt > 0 ? startedAt : Date.now(),
      finishedAt: Number.isFinite(finishedAt) && finishedAt > 0 ? finishedAt : Date.now(),
    });
    await writeAudit(deps.store, {
      actorType: "user",
      actorId: user.id,
      action: "model.test.save",
      resource: kind,
      result: "ok",
      detail: {
        slot: KIND_SLOT[kind],
        cubeId: record.cubeId,
        cubeVersion: record.cubeVersion,
        count: record.score ?? 0,
      },
    });
    // 「沒判定」時順便回一句人話（單題測試 vs 真的沒跑完）：畫面上的判定徽章
    // 只寫「沒判定」三個字，使用者分不出是「這顆模型還沒結論」還是「這一輪壞了」。
    return c.json(
      { ok: true, record, verdictNote: modelTestVerdictNote(kind, summary.score, summary.total) },
      200,
      { "cache-control": "no-store" },
    );
  });

  /**
   * 刪掉畫像上一整張卡片（同一台端點、同一顆模型的全部測試紀錄）。
   *
   * 確認視窗在畫面上（`data-confirm`）：使用者按下確定才會送出這個表單，所以在
   * 這裡只管刪。一次刪整組的理由見 `deleteModelTestsFor()` —— 只刪最近那一列，
   * 卡片會留下來換成次新的分數，看起來就像「刪不掉」。
   *
   * 刪完導回頁面而不是回 JSON：畫像是伺服器畫的，重新載入才看得到它消失。
   */
  router.post("/model-tests/delete", async (c) => {
    requireOwner(c);
    const body = (await c.req.parseBody()) as Record<string, string | File>;
    const model = normalizeModelName(body.model);
    if (!model) throw Errors.badRequest(t("沒有模型名稱，不知道要刪哪一顆"));
    const removed = await deleteModelTestsFor(deps.store, {
      baseUrl: normalizeBaseUrl(body.baseUrl),
      model,
    });
    const message =
      removed > 0
        ? `${t("已刪除「")}${model}${t("」在這一台端點上的全部測試紀錄（")}${removed} ${t("筆）")}`
        : `${t("「")}${model}${t("」在這一台端點上本來就沒有測試紀錄")}`;
    return c.redirect("/model-tests?ok=" + encodeURIComponent(message));
  });

  /** 刪一列紀錄（整理用；只刪測試紀錄，不動設定）。 */
  router.post("/model-tests/:id/delete", async (c) => {
    requireOwner(c);
    const id = c.req.param("id");
    if (!/^[A-Za-z0-9_-]{4,64}$/.test(id)) throw Errors.badRequest(t("紀錄編號格式不對"));
    await deleteModelTest(deps.store, id);
    return c.redirect("/model-tests?ok=" + encodeURIComponent(t("已刪除那一筆測試紀錄")));
  });

  return router;
}

/** 給其他頁面用：這顆模型的最新測試摘要（找不到回空陣列）。 */
export async function summaryForModel(
  deps: Deps,
  input: { baseUrl: string; model: string },
): Promise<ModelTestRecord[]> {
  return modelTestSummary(deps.store, input);
}
