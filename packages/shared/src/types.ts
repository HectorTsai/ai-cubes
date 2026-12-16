import type { ResourceEntitlement } from "./schemas";

/**
 * 唯一一種角色：擁有者。
 *
 * 欄位留著是為了未來加角色是擴充而不是重寫；`guest` 不是角色，是「沒帶 key 的請求」。
 */
export type Role = "owner";

/**
 * 推理強度（v1.96）：助手只表達**意圖**，實際對應到端點參數由 AI Cube 依模型能力
 * 決定（`cubes/official/ai-openai-compatible` 的 `capabilities()`／`create()`）。
 *
 * - `none`：不要思考。
 * - `low`／`medium`／`high`：想要的推理量。
 */
export const REASONING_LEVELS = ["none", "low", "medium", "high"] as const;

export type ReasoningLevel = (typeof REASONING_LEVELS)[number];

/**
 * 把助手欄位裡的值收斂成四級：只認 `REASONING_LEVELS`，其他（缺值、壞掉的表單值）
 * 一律 `medium`。
 *
 * 這是**表單與資料庫的退路**，不是版本相容層：v1.96 之前的 `auto`／`off` 已經從
 * 資料與程式裡清掉，不再轉換。
 */
export function normalizeReasoningLevel(value: unknown): ReasoningLevel {
  if (value === "none" || value === "low" || value === "medium" || value === "high") return value;
  return "medium";
}

/** 四級由弱到強的次序；只拿來比大小（`none` < `low` < `medium` < `high`）。 */
const REASONING_RANK: Record<ReasoningLevel, number> = {
  none: 0,
  low: 1,
  medium: 2,
  high: 3,
};

/**
 * 把「期望值」收斂到上限（v8.69）。
 *
 * 助手設的是希望模型想多少（期望值）；AI 插槽的 `defaultReasoning` 是管理者給這台
 * AI 的上限。執行時取兩者較低的一級 —— 助手可能從市集下載、設計時不知道實際模型，
 * 所以不在儲存時改寫或擋下助手的值，模型換了也不用回頭改助手。
 */
export function capReasoningLevel(
  desired: ReasoningLevel,
  ceiling: ReasoningLevel,
): ReasoningLevel {
  return REASONING_RANK[desired] <= REASONING_RANK[ceiling] ? desired : ceiling;
}

/**
 * 內建 Cube 類型（目前官方插槽用到的那幾個）；僅作為 autocomplete 使用，**不是白名單**
 * —— 真正的合法性由 `CubeType` 的樣板字面值（`<slot>-cube`）決定。新增插槽時順手補一筆，
 * 補漏了也不影響執行。
 */
export const CORE_CUBE_TYPES = [
  "agent-cube",
  "ai-cube",
  "audit-cube",
  "auth-cube",
  "coder-cube",
  "db-cube",
  "downstream-cube",
  "embedding-cube",
  "marketplace-cube",
  "policy-cube",
  "schedule-cube",
  "store-cube",
  "systemone-cube",
] as const;

export type CoreCubeType = (typeof CORE_CUBE_TYPES)[number];

/**
 * 開放式類型：任何 `<slot>-cube` 都是合法 CubeType，
 * 例如 sandbox-cube、backup-cube、comms-cube。
 */
export type CubeType = CoreCubeType | `${string}-cube`;

export function isCoreCubeType(type: string): type is CoreCubeType {
  return (CORE_CUBE_TYPES as readonly string[]).includes(type);
}

/**
 * 插槽識別碼（`bindings.slot`、網址 `/admin/bindings/<key>` 的值）。
 *
 * **插槽不是平台程式碼裡的常數**：定義存在資料庫（`slots`），由市集資源
 * （`kind: "slot"`）安裝與更新，所以型別是開放的 `string`。想知道某個插槽要
 * 什麼，一律查 `getSlot()`／`listSlots()`（`packages/kernel/src/slots.ts`）。
 */
export type Slot = string;

/**
 * 插槽**對不對外**。只有兩個值，而且它回答的就只有這一個問題（不是「畫在哪」，
 * 也不是「誰在用它」——那兩件事分別是 `SlotPart` 與 `core`）：
 *
 * - `platform`：**不對外**。只有平台自己的執行流程、以及宣告 `requiresSlots` 的
 *   Cube 打得到。資料庫（`db`）、檔案（`store`）這種「原料」一律在這裡：要給前端
 *   用，就把入口包成一顆 Cube，平台不替它開後門（v8.64／v8.65）。
 * - `public`：**對外**。App／前端打 `POST /v1/slots/:slot/:method`
 *   （`services/slot-api.ts`），依憑證 scopes 放行。這一組是平台全部的擴充面。
 *
 * 必填（`slotDefinitionSchema` 的 `place` 沒有預設值）：對不對外是契約，不能靠
 * 「沒填就當成不對外」——那會讓一顆漏寫的插槽看起來裝好了、前端卻永遠打不到。
 */
export const SLOT_PLACES = ["platform", "public"] as const;

export type SlotPlace = (typeof SLOT_PLACES)[number];

/**
 * 插槽畫在機器人的哪個部位。**純畫面**，只影響「出現在哪一份清單」：
 *
 * - `head`：Agent 的兩顆（`agent` 調度、`ai` 推理）。機器人的頭點下去就是這兩顆。
 * - `body`：身體。平台插槽的預設值，省略 `part` 就是它。
 *
 * 只有 `place: "platform"` 的插槽有意義 —— `public` 的插槽一律排在機器人下方那一排
 * （`extensionRack()`），填了也不會被畫到頭或身上。跟 `place` 是**兩個問題**：
 * `place` 決定打不打得進來，`part` 只決定畫在哪；一顆插槽可以「不對外、畫在頭上」
 * （`ai`／`agent` 就是這樣）。
 */
export const SLOT_PARTS = ["head", "body"] as const;

export type SlotPart = (typeof SLOT_PARTS)[number];

/**
 * 舊的 `place` 值換成現在的值（v8.65 之前的資料庫列與貨架 zip 還在用）。
 *
 * - `dev` → 對外，改叫 `public`（`dev` 這個名字會被讀成「開發環境」，其實它是公開 API）。
 * - `head` → `platform` ＋ `part: "head"`（頭的兩顆本來就不對外，它們只是畫在頭上）。
 *
 * 回傳 `null`＝不認識這個值，交給 schema 去報錯（不要默默猜一個）。
 */
export function legacySlotPlace(value: unknown): { place: SlotPlace; part?: SlotPart } | null {
  switch (value) {
    case "dev":
      return { place: "public" };
    case "head":
      return { place: "platform", part: "head" };
    case "platform":
      return { place: "platform" };
    case "public":
      return { place: "public" };
    default:
      return null;
  }
}

/**
 * 助手與 Skill 的歸屬：**平台自己的**，還是**開發環境（擁有者的 App）的**。
 *
 * 這是設計時的隔離，不是執行時的建議：平台助手只拿得到平台插槽的工具與平台 Skill，
 * 開發助手只拿得到開發插槽的工具與開發 Skill。理由只有一條 —— **資料邊界**：
 *
 * - 平台那一側讀的是平台自己的系統庫（插槽綁定、版本、用量）與平台插槽的 API。
 * - 開發那一側讀的是擁有者 App 的資料（`db`／`store`／`auth`）與 dev 插槽的 API。
 *
 * 兩邊互通的話，「App 讀得到平台的插槽與用量」就只取決於有沒有勾到那顆工具，而不是
 * 取決於它屬於誰。`head` 不在這裡：那是 agent 的大腦（`ai`／`agent`），不是助手的
 * 工具池，助手兩邊都碰不到。
 *
 * 共用的是**能力**插槽（`systemone`／`embedding`）：它們不讀任何一方的資料，所以
 * 兩邊都能勾（見 `packages/kernel/src/cubes.ts` 的 `SHARED_SLOTS`）。
 */
export const RESOURCE_PLACES = ["platform", "dev"] as const;

export type ResourcePlace = (typeof RESOURCE_PLACES)[number];

/** `bound` = 綁了這一顆；`none` = 明確留白。沒有「交還上層」了（單節點沒有繼承）。 */
export type BindingMode = "bound" | "none";

export type InstallationStatus = "unverified" | "active" | "disabled" | "quarantined";

export interface CubeCapability {
  capability: string;
  version: string;
}

/**
 * 插槽附屬頁面的一條連結：`{ href: "/admin/audit", label: "稽核紀錄" }`。
 *
 * 附屬頁面是「屬於這個插槽、但不是它的綁定頁」的頁面。一個插槽可以有**多條**
 * （稽核紀錄、匯出、報表⋯⋯）：Cube 只會越來越複雜，一條不夠用時往
 * `SlotDefinition.extraLinks` 加一條就好，不必改平台程式。
 */
export interface SlotExtraLink {
  /** 站內路徑；必須以 `/` 開頭（不開放外部網址，避免插槽變成跳板）。 */
  href: string;
  /** 連結上的短標籤（例：`稽核紀錄`）；太長會在地狹處被省略號截掉。 */
  label: string;
}

/**
 * 插槽定義 —— **存在資料庫**（`slots`），由市集資源安裝與更新。
 *
 * 為什麼要進資料庫：插槽的 API 需求會變（今天 `audit` 要 `audit.entry@1`，
 * 明天可能要 `audit.entry@2`）。寫在程式碼裡的話，改一個 API 就得發一次平台
 * 版本，而且改下去會立刻讓既有綁定在重驗時失敗。放進資料庫之後，插槽定義
 * 跟 Cube 一樣是**有版本、可更新**的資源：市集換一版，平台不必重新發佈。
 *
 * `core: true` 的插槽（六顆核心）不可刪除、不可改 `key`／`cubeType`：平台自己
 * 的執行流程直接呼叫它們的 API，那屬於平台契約的一部分。選配插槽則完全由
 * 市集決定，管理員下載什麼就有什麼。
 */
export interface SlotDefinition {
  /** 穩定標識，也是 `bindings.slot` 的值；換了等於換一個插槽。 */
  key: string;
  /** 給人看的中文主名，一律以「插槽」結尾（例：`人工智慧插槽`）。 */
  name: string;
  /**
   * 英文副名：全小寫 kebab-case，以 `-slot` 結尾（例：`ai-slot`）。
   *
   * 畫在中文名下面那一行小字，給看不懂中文的人看；也順便隔開「插槽」與
   * 「Cube」——插槽不是 Cube，英文名不該再出現 cube。沒填就退回 `key`。
   */
  nameEn?: string;
  /** 一句話說明這個插槽負責什麼。 */
  hint: string;
  /** 只接受這個 type 的 Cube（`ai-cube`、`audit-cube`…）。 */
  cubeType: string;
  /**
   * 核心插槽（六顆）：不可刪除、不可改 key／cubeType，且參與「平台就緒」判斷。
   * 選配插槽（`audit`、`sandbox`…）不影響就緒，沒綁就是該能力不存在。
   */
  core: boolean;
  /** 對不對外（`platform`／`public`）；必填，見 `SLOT_PLACES`。 */
  place: SlotPlace;
  /**
   * 畫在哪個部位（`head`／`body`）；見 `SLOT_PARTS`，省略＝`body`。
   *
   * 只對 `place: "platform"` 有意義：`public` 的插槽一律在機器人下方那一排。
   */
  part?: SlotPart;
  /** 綁定時**必須**由這顆 Cube 的 `provides` 滿足的 API。 */
  capabilities: CubeCapability[];
  /**
   * 有就用、沒有也能綁的 API。
   *
   * 這一欄是為了「加 API 不用改版」：新增一個「能用更好」的能力放這裡，既有
   * Cube 不會因此被判定不相容；真正必要的才放 `capabilities`。
   */
  optionalCapabilities?: CubeCapability[];
  /**
   * 插槽自己的附屬頁面（例：`audit` → 稽核紀錄）。
   *
   * 用陣列而不是單一組 `href`／`label`：Cube 會越來越複雜，一個插槽遲早會有
   * 匯出、報表、排程等好幾頁，之後加一條只是多一個元素，不必再改一次契約。
   * 空陣列＝這個插槽沒有附屬頁面。畫在擴充排 chip 裡（一條一行、往下疊）與
   * 插槽頁的標題列（橫向按鈕）。
   */
  extraLinks: SlotExtraLink[];
  /** 排序（由小到大）；核心插槽通常在 10–70，選配從 80 起。 */
  sortOrder?: number;
}

export interface CubeManifest {
  schemaVersion: string;
  id: string;
  /** 中文主名（例：`MariaDB 資料庫`）；專有名詞可保留原文，但不要夾 `Cube`／`AI` 尾巴。 */
  name: string;
  /**
   * 英文副名：全小寫 kebab-case，以 `-cube` 結尾（例：`mariadb-db-cube`）。
   *
   * 畫在中文名下面那一行小字，給看不懂中文的人看。沒填就退回 `id`——
   * 第三方 Cube 可以不填，官方資源一律要填（`cubes/naming.test.ts` 守著）。
   */
  nameEn?: string;
  version: string;
  type: CubeType;
  apiVersion: string;
  runtime: "worker" | "inline";
  entry?: string;
  configSchema?: string;
  /**
   * 這顆 Cube 自己的圖示：套件內的 PNG 相對路徑（官方公約是根目錄的 `icon.png`）。
   *
   * 圖示跟著套件走，不是平台的類型圖：市集卡片畫它、安裝後資源庫也畫它 ——
   * 兩顆同類型的 Cube（例如 MariaDB 與 SQLite）在畫面上分得出來。沒填就退回
   * 類型圖（`public/icons/<type>.png`），所以第三方舊 Cube 不會變空白。
   */
  icon?: string;
  provides: CubeCapability[];
  requires: CubeCapability[];
  /**
   * 這顆 Cube 需要**哪些插槽先有綁定**才會動（例：`["db"]`）。
   *
   * `requires` 講的是「能力」，這一個講的是「插槽」：`official.audit.db` 要把
   * 稽核寫進資料庫，它需要的是 `db` 插槽已經綁好，而不只是某個 `db.*` 能力
   * 存在 —— 使用者要看到的是「請先綁定資料庫插槽」，不是能力代號。
   *
   * 解析範圍跟著綁定走：平台插槽看平台綁定，工作區插槽看該工作區（含可繼承
   * 的向上解析）。缺一個就不給綁定（`verifyAgainstScope`），執行期由載入器把
   * 那個插槽的 handle 注入 `ctx.slots`（見 `apps/ai-cubes/src/services/audit-sink.ts`）。
   */
  requiresSlots?: string[];
  permissions: string[];
  /*
   * 這裡曾經有一個 `secrets: [{ key, required }]` 欄位，平台照著它去資料庫拿
   * `OPENAI_API_KEY` 這種**寫死的名字**，再注入 `ctx.secrets`。那是平台在替
   * Cube 決定「你的金鑰叫什麼」：換一顆吃 Azure、吃本地 vLLM、或叫
   * `DASHSCOPE_KEY` 的 Cube 就得改平台。
   *
   * 現在只留一個宣告設定的地方：Cube 自己的 `config.schema.json`。欄位寫
   * `"format": "password"` ＋ `"writeOnly": true` 就是「寫得進去、讀不出來」
   * ——存放時加密、表單不回填、執行時注入 `ctx.secrets[欄位名]`。平台從頭到尾
   * 不知道那個欄位是什麼，也不需要知道。
   */
  limits: { timeoutMs: number; maxConcurrency: number; memoryMb: number };
  owner?: string;
  license?: string;
  description?: string;
  defaultConfig?: Record<string, unknown>;
}

export interface CubeVersionRecord {
  id: string;
  cubeId: string;
  version: string;
  type: CubeType;
  name: string;
  manifest: CubeManifest;
  zipPath: string;
  checksum: string;
  sizeBytes: number;
  status: "published" | "security_hold" | "deprecated";
  publishedAt: number | null;
  createdAt: number;
}

export interface CubePlanRef {
  id: string;
  version: string;
  checksum: string;
  type: CubeType;
  entry: string | null;
  config: Record<string, unknown>;
}

/** A skill is a platform-level DB record, not a cube. */
export interface SkillPlan {
  id: string;
  slug: string;
  name: string;
  content: string;
}

/**
 * 執行層：同一條管線上的先後，不是兩個執行者。
 *
 * - `preprocess`：前處理（平台固定管線，**沒有模型驅動的迴圈**）。安全檢查、稽核、
 *   選 skill、裁工具都在這一層；它可以呼叫**封閉輸出**的能力（決策模型、任務模型）。
 * - `agent`：推理迴圈（`agent.runtime`），由模型決定下一步；開放輸出的能力
 *   （自由文字、程式碼、可迴圈的調度）只有這一層能用。
 *
 * 哪些插槽給哪一層是**程式常數**（`packages/kernel/src/cubes.ts` 的
 * `SLOT_AUDIENCE`），不放進插槽定義、也不放進市集資源 —— 「誰能用什麼模型」是
 * 資安分類，不能讓一顆資源自己宣告。
 */
export type ExecutionLayer = "preprocess" | "agent";

/**
 * 平台提供給 agent 的一顆工具（應用層規劃書 §5.3）。
 *
 * 工具**由平台執行**，不是 cube：Worker 只能「要求」宿主執行，
 * 參數與結果都經過宿主驗證、計時與稽核。
 */
export interface ToolSpec {
  /** 模型看到的名字；同時是信封 `allow.tools` 的放行依據。 */
  name: string;
  description: string;
  /** JSON Schema（object）；原樣轉成 `function.parameters` 送給模型。 */
  parameters: Record<string, unknown>;
  /**
   * 這顆工具能用在哪幾層（由它宣告的插槽推導，見 `SLOT_AUDIENCE`）。
   *
   * 省略＝兩層都能用（沒有插槽依賴的內建工具）。只有**開放輸出**的插槽
   * （`ai`／`agent`／`coder`）會讓工具變成 agent-only。
   * 這不是給模型看的欄位：AI Cube 只讀 `name`／`description`／`parameters`。
   */
  layers?: ExecutionLayer[];
}

/** 工具執行結果；`content` 會變成 `role: "tool"` 的訊息內容。 */
export interface ToolResult {
  ok: boolean;
  content: string;
}

export interface ExecutionPlan {
  runId: string;
  tenantId: string;
  agent: CubePlanRef;
  ai: CubePlanRef;
  policy: CubePlanRef;
  /**
   * 決策插槽（`systemone`）的綁定；沒綁或不在 `active` 就是 `null`。
   *
   * 帶著它的理由跟其他三顆一樣：**這是這次執行准許用到的 cube**，要簽進信封
   * （`allow.cubes`）並被 `planHash` 圈住。前處理層與 agent 層都可能用到它
   * （封閉輸出＝兩層都能用），差別只在「誰決定要叫它」。
   */
  systemone: CubePlanRef | null;
  /**
   * 本次執行使用的 Assistant（規劃書 §8.1）。`systemPrompt` 已含領域守門與安全規則，
   * 由內部區放在所有 system 訊息最前面。
   */
  assistant: { slug: string; name: string; systemPrompt: string } | null;
  /**
   * 這次執行的推理強度（來自 Assistant 的 `reasoning`，v1.96）。
   *
   * 平台只傳「意圖」的那四個字（`none`／`low`／`medium`／`high`），**怎麼翻成端點
   * 參數是 AI Cube 的事**：它會拿這顆模型上次測試的結果（`_capabilities`）決定
   * 這次要關掉思考、打開思考，還是送哪一級。平台不認識任何模型參數。
   */
  reasoning: ReasoningLevel;
  skills: SkillPlan[];
  /**
   * 本次執行允許使用的工具（§5.3）。空陣列＝不帶工具，agent 就是單純的單趟呼叫。
   * 這份清單同時是信封 `allow.tools` 的來源，宿主只認簽過名的名字。
   */
  tools: ToolSpec[];
  /**
   * 前處理層能叫的工具（v2.00）。**不給模型看**，也不簽進 `allow.tools`：它是
   * 「平台管線可以叫哪幾顆」的白名單，簽進信封的 `allow.preprocessTools`。
   *
   * 兩份清單分開的理由：工具是能力邊界。`ask_coder` 這種會再叫一顆模型的工具
   * 只該給 agent（`layers: ["agent"]`），前處理拿到它就等於繞過分層。
   */
  preprocessTools: ToolSpec[];
  limits: {
    maxSteps: number;
    maxTokens: number;
    timeoutMs: number;
  };
}

export interface EnvelopeClaims {
  iss: string;
  aud: string;
  sub: string;
  jti: string;
  iat: number;
  nbf: number;
  exp: number;
  tenant: string;
  keyId: string | null;
  allow: {
    cubes: string[];
    models: string[];
    tools: string[];
    /**
     * 前處理層能叫的工具（v2.00）。與 `tools` 分開簽：agent 那一輪只認 `tools`，
     * 前處理那一輪只認這一份。同一顆工具兩層都能用時，兩份都會有它。
     */
    preprocessTools: string[];
  };
  limits: ExecutionPlan["limits"];
  policy: {
    decision: "allow" | "rewrite" | "deny";
    reasons: string[];
    auditId: string;
    planHash: string;
  };
}

export type RunEvent =
  | { type: "run.started"; runId: string; agent: string; model: string }
  | { type: "message.delta"; delta: string }
  | { type: "tool.started"; tool: string; argsSummary?: string }
  | { type: "tool.completed"; tool: string; ok: boolean }
  | { type: "usage"; promptTokens: number; completionTokens: number }
  | { type: "run.completed"; finishReason: string; latencyMs: number }
  | { type: "run.failed"; code: string; message: string };

export interface SessionUser {
  id: string;
  email: string;
  displayName: string;
  role: Role;
  status: "active" | "suspended";
}

/** 一個插槽的綁定：一個插槽一列，沒有工作區維度、沒有外借政策。 */
export interface BindingRecord {
  id: string;
  slot: string;
  installationId: string | null;
  bindingMode: BindingMode;
  priority: number;
}

export interface InstallationRecord {
  id: string;
  cubeVersionId: string;
  config: Record<string, unknown>;
  status: InstallationStatus;
  isolationLevel: "worker" | "subprocess" | "container";
  version: CubeVersionRecord;
}

/** marketplace cube 的契約邊界：只負責列表與下載，不碰 System DB。 */
/**
 * 市集條目的資源種類（規劃書 §8.3）。
 *
 * Cube 是壓縮檔（`cube.json` + entry）；Skill / Assistant / Slot 不是 Cube
 * （規劃書 §2），以 JSON 形式隨市集發佈，由 Kernel 分流寫入 `skills` /
 * `assistants` / `slots`。
 */
export type MarketplaceResourceKind = "cube" | "skill" | "assistant" | "slot";

/**
 * 官方市集的 Cubic id（`official.marketplace.local`）。
 *
 * 它**不是**本機的貨源 —— 本機的貨在「我的貨架」（`data/shelf/`），入向的貨在
 * 上線。這顆是**出向**的端點：把貨架上的貨端給下線，所以不能被刪到一個
 * published 版本都不剩（見 `assertMarketplaceCoverage`）。
 */
export const OFFICIAL_MARKETPLACE_CUBE_ID = "official.marketplace.local";

/** 市集條目的一個版本（`versions` 陣列的元素；新→舊排序由市集自行負責）。 */
export interface MarketplaceVersion {
  version: string;
  /**
   * registry 內的檔名。舊市集可以省略（平台只知道目前版本的檔名）；
   * 新市集一律給，這樣「安裝舊版」才找得到檔案。
   */
  file?: string;
  sizeBytes?: number;
  checksum?: string;
}

/**
 * 市集**庫存**的一筆：只有 id 與目前版本。
 *
 * 這是「有沒有新商品／有沒有更新的商品」需要的最小資料量。畫卡片、比 checksum、
 * 挑舊版都還要 `MarketplaceCubeEntry`（見 `MarketplaceCubeContract.describeCube()`），
 * 所以別把這個型別當成「條目」傳給畫面。
 */
export interface MarketplaceInventoryItem {
  id: string;
  version: string;
}

export interface MarketplaceCubeEntry {
  id: string;
  /** 中文主名（給人看的主標題）。 */
  name: string;
  /** 英文副名（中文名下面那行小字）；沒給就退回 `id`。舊市集可以沒有這一欄。 */
  nameEn?: string;
  version: string;
  /** Cube 用 `<slot>-cube`；其餘資源用 `skill` / `assistant` / `slot`。 */
  type: CubeType | "skill" | "assistant" | "slot";
  /** 省略時視為 `cube`，維持舊市集相容。 */
  kind?: MarketplaceResourceKind;
  description?: string;
  sizeBytes?: number;
  checksum?: string;
  /**
   * 同一個商品的歷史版本（含最新；新→舊）。
   *
   * 舊市集沒有這一欄＝只有目前版本，平台就只能安裝 `version`。市集保留舊版的
   * 意義是「出問題時可以自己裝回舊版」，不是平台自己的回滾功能。
   */
  versions?: MarketplaceVersion[];
  /**
   * 付費授權宣告（可轉售的商品會帶）。沒有這一欄＝可自由轉發。
   *
   * 下載時一併寫進「我的貨架」：轉賣鏈上每一手都留著同一個宣告，
   * 才不會買來的東西一到我這邊就變成可以再賣。
   */
  entitlement?: ResourceEntitlement;
}

export interface MarketplaceCubeContract {
  /**
   * 整份目錄。**這是唯一必要的方法**：回傳的每一筆都要能直接拿去畫卡片與安裝
   * （名稱、版本、檔案位置）。
   *
   * 走 HTTP 的來源（`official.upline.http` 1.2.0）在線路上拆成「清單＋detail」
   * 兩階段，但這裡仍然是**一次拿到完整的目錄** —— 平台不該為了「哪幾筆」而改變
   * 自己的形狀。只要一筆的時候用下面的 `describeCube()`。
   */
  listCubes(): Promise<MarketplaceCubeEntry[]>;
  /**
   * 選填：**只有 id 與版本**的庫存清單（比 `listCubes()` 便宜得多）。
   *
   * 為什麼要分兩個方法：這兩件事的頻率差很多。「上線有沒有新貨／有沒有新版」是
   * 隨時在問的（開頁面就問），而且只需要比版本；「這一筆叫什麼、有哪些舊版、
   * checksum 是多少」只有真的要逛、要裝的時候才需要。
   *
   * 走 HTTP 的上線（`official.upline.http` 1.2.0）把這兩件事拆成兩條路徑：
   * `list.json`（全商品，只有 id 與版本，一份 JSON、不分頁）與
   * `detail/<id>.json`（一筆）。**一個幾千筆的市集，庫存清單還是幾十 KB**。
   *
   * 沒實作＝這個來源只能整份列，平台退回 `listCubes()`（本機貨架、舊上線）。
   */
  listInventory?(): Promise<MarketplaceInventoryItem[]>;
  /**
   * 選填：只問**一個**條目的資訊，找不到回 `null`。
   *
   * 為什麼要有：有些路徑只缺一筆（圖示路由要知道某個 id 在不在、以及它的圖示
   * 路徑）。對走 HTTP 的來源，`listCubes()` 的代價是「清單 ＋ 每一筆的 detail」，
   * 為了一張圖把整份目錄拉下來不值得。
   *
   * 沒實作＝這個來源只能整份列，平台退回 `listCubes()` 自己找。
   */
  describeCube?(id: string): Promise<MarketplaceCubeEntry | null>;
  /** 抓目前版本（`entry.version`）；舊市集唯一實作的方法。 */
  fetchCube(id: string): Promise<Uint8Array>;
  /**
   * 選填：抓指定版本。沒實作＝這個市集不保留舊版，平台只能安裝最新版。
   *
   * 用選填方法而不是把 `fetchCube` 改成兩個參數：舊市集不必跟著改，平台也
   * 只需要在「選了非最新版」時才要求這個能力。
   */
  fetchCubeVersion?(id: string, version: string): Promise<Uint8Array>;
  /**
   * 選填：這個條目自己的圖示（PNG 位元組），沒有就回 `null`。
   *
   * 為什麼不在 `listCubes()` 裡塞 base64：圖示是二進位、每張 10–20KB，
   * 塞進每一份清單只是讓列表變肥。平台按需要才來拿一次，並在記憶體裡快取。
   * 沒實作這個方法的舊市集照樣能用 —— 平台退回類型圖。
   */
  fetchIcon?(id: string): Promise<Uint8Array | null>;
}

// ── 下線的門（`downstream` 插槽） ────────────────────────────────────────────

/**
 * `downstream` 插槽要求的 capability。
 *
 * **跟 `marketplace.registry` 是兩件事**（規格 §4〈下線的門〉）：
 * 「誰能進來」是 `downstream.access`、「進來看到什麼」是 `marketplace.registry`。
 * 兩個各一顆插槽，所以「有貨沒門」「有門沒貨」都是合法的狀態，平台要各自講清楚。
 */
export const DOWNSTREAM_CAPABILITY = "downstream.access";

/**
 * 下線拿起貨憑據要的 scope（門核准的範圍之一）。
 *
 * 為什麼不沿用 API Key 的 `runs:*`：那是「人 → 我的 App」的鏈；下線是
 * 「部署 → 部署」，能拿貨不代表能跑我的 agent。scope 不同才擋得住。
 */
export const DOWNSTREAM_MARKET_READ_SCOPE = "marketplace:read";

/**
 * 下線可以請上線**代執行**（`ai`／`agent` 解析到上線時，整場 run 交給它跑）。
 *
 * 為什麼與拿貨分開：拿貨是「抓一份檔案」，代執行是「燒上線的模型額度、用上線的
 * agent 跑一段對話」。同一個憑據同時拿到兩件事，等於一台下線只要願意就能把上線
 * 當免費模型用；分開的話，發憑據的人可以只給其中一種。
 *
 * 預設**不給**（`DEFAULT_DOWNLINE_SCOPES` 只有 `marketplace:read`）：代執行要
 * 管理員明確勾。
 */
export const DOWNSTREAM_RUN_SCOPE = "run:execute";

/**
 * 平台已經**驗過憑據**之後，交給門（`downstream` 插槽的 Cube）看的那一台下線。
 *
 * 為什麼憑據在平台驗、不交給 Cube：名冊在系統工作區的庫裡（`downlines`），
 * 而 Cube 不碰 System DB（規格 §4）。Cube 拿到的是「這台已經驗明正身」的事實，
 * 決定的是**政策**：放不放行、給哪些 scope。
 */
export interface DownstreamPeer {
  /** 名冊那一列（`downlines.id`）。 */
  id: string;
  /** 管理員取的名字（「A 店」「B 店的機器人」）。 */
  label: string;
  /** 這支憑據准許的範圍（名冊上登記的）。 */
  scopes: string[];
}

/**
 * 門放行的結果。回 `null`／`undefined`＝不放行（門自己決定，平台不猜）。
 *
 * `scopes` 是**門再收窄一次**的結果：名冊說這台能拿貨，門可以只給它
 * `marketplace:read` 而不給別的。取聯集會讓「門」失去意義，所以是門給什麼算什麼。
 */
export interface DownstreamGrant {
  peerId: string;
  label?: string;
  scopes: string[];
}

/** `downstream-cube` 的契約（`downstream.access` v1.0）。刻意只有一個方法。 */
export interface DownstreamAccessContract {
  /**
   * 這台下線能不能進來、用什麼範圍。
   *
   * 丟錯＝門壞了（回 502，不是「拒絕」）；回 `null`＝**明確拒絕**（回 401／403）。
   * 兩者不能混：前者叫管理員修插槽，後者叫對方去申請或檢查憑據。
   */
  authorize(peer: DownstreamPeer): Promise<DownstreamGrant | null>;
}
