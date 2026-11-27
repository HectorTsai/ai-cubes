import { z } from "zod";
import { satisfies, validRange } from "./semver";
import { SLOT_PLACES } from "./types";
import type { CubeCapability } from "./types";

/** 開放式類型：任何 `<slot>-cube`，例如 sandbox-cube。 */
const cubeTypeSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]*-cube$/, "type 必須是 <slot>-cube 格式");

/** 插槽識別碼：核心插槽或市集下載的選配插槽（如 sandbox、backup、comms）。 */
export const slotSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{1,40}$/, "slot 只能使用小寫英數字與連字號");

const slotPlaceSchema = z.enum(SLOT_PLACES);

/**
 * 英文副名：顯示在中文名下面那一行的小字（全小寫 kebab-case）。
 *
 * 格式由 schema 把關；「角色後綴」（Cube `-cube`、插槽 `-slot`、Skill
 * `-skill`、Assistant `-assistant`）是官方資源的命名公約，由
 * `cubes/naming.test.ts` 守著 —— 第三方資源沒填這一欄就退回 `id`，
 * 不會因為少一個後綴而不能上架。
 */
const nameEnSchema = z
  .string()
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "英文副名只能是小寫英數字，單字之間用減號")
  .max(80);

/** semver 或 ^ / ~ 相容範圍，例如 1.2.3、^1.2.0、~1.2.0。 */
const versionRangeSchema = z
  .string()
  .regex(
    /^[~^]?[0-9]+(?:\.[0-9]+){0,2}(?:[-+][0-9A-Za-z.-]+)?$/,
    "必須是 semver 或 ^ / ~ 相容範圍",
  );

/**
 * 商品的付費授權宣告（貨架與資源封套共用）。
 *
 * `required`＝要授權才能用；`redistributable`＝明確允許轉賣。沒有這一欄＝可自由轉發。
 * **可上架、但只有 `redistributable: true` 才出貨**（`apps/ai-cubes/src/services/shelf.ts`）。
 */
export const resourceEntitlementSchema = z
  .object({
    issuer: z.string().max(200).optional(),
    required: z.boolean().optional(),
    redistributable: z.boolean().optional(),
  })
  .strict();

export type ResourceEntitlement = z.infer<typeof resourceEntitlementSchema>;

const capabilitySchema = z
  .object({
    capability: z.string().min(1).max(64),
    version: versionRangeSchema,
  })
  .strict();

/** Manifest is strict: unknown fields are rejected on purpose. */
export const cubeManifestSchema = z
  .object({
    schemaVersion: z.literal("1.0"),
    id: z
      .string()
      .regex(/^[a-z0-9][a-z0-9.-]{2,80}$/, "cube id must be lowercase dotted"),
    name: z.string().min(1).max(120),
    nameEn: nameEnSchema.optional(),
    version: z
      .string()
      .regex(/^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][0-9A-Za-z.-]+)?$/, "must be semver"),
    type: cubeTypeSchema,
    apiVersion: versionRangeSchema,
    runtime: z.enum(["worker", "inline"]),
    entry: z
      .string()
      .regex(/^[A-Za-z0-9._/-]+$/)
      .refine((p) => !p.startsWith("/") && !p.includes(".."), "entry must be a relative path")
      .optional(),
    configSchema: z
      .string()
      .regex(/^[A-Za-z0-9._/-]+$/)
      .refine((p) => !p.startsWith("/") && !p.includes(".."), "configSchema must be relative")
      .optional(),
    // 每顆 Cube 自己的圖示：套件內的相對路徑，只收 PNG（`icon.png` 是公約）。
    // 選填是為了第三方舊 Cube 還能裝；官方 Cube 一律要有（`cubes/naming.test.ts`）。
    icon: z
      .string()
      .regex(/^[A-Za-z0-9._/-]+\.png$/, "icon 必須是套件內的 .png 相對路徑")
      .refine((p) => !p.startsWith("/") && !p.includes(".."), "icon must be a relative path")
      .optional(),
    provides: z.array(capabilitySchema).max(16),
    requires: z.array(capabilitySchema).max(16),
    // 需要先有綁定的插槽（例：`["db"]`）。與 `requires` 互補：那個講能力，
    // 這個講插槽；綁定前的檢查與錯誤訊息都以插槽為單位。
    requiresSlots: z.array(slotSchema).max(8).optional(),
    permissions: z
      .array(
        z
          .string()
          .regex(
            /^(net:https|db:own|log:write|audit:write|fs:data|secret:read:[A-Za-z0-9_]+)$/,
            "unknown permission",
          ),
      )
      .max(16),
    secrets: z
      .array(
        z
          .object({ key: z.string().regex(/^[A-Z0-9_]{2,64}$/), required: z.boolean() })
          .strict(),
      )
      .max(16),
    limits: z
      .object({
        timeoutMs: z.number().int().min(1000).max(600000),
        maxConcurrency: z.number().int().min(1).max(128),
        memoryMb: z.number().int().min(16).max(4096),
      })
      .strict(),
    owner: z.string().max(120).optional(),
    // 付費商品的授權宣告（可上架、只有 `redistributable: true` 才出貨）。
    entitlement: resourceEntitlementSchema.optional(),
    license: z.string().max(120).optional(),
    description: z.string().max(2000).optional(),
    defaultConfig: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

export type ManifestInput = z.infer<typeof cubeManifestSchema>;

export const registerSchema = z
  .object({
    displayName: z.string().min(2).max(60),
    email: z.string().email().max(200),
    password: z.string().min(8).max(128),
  })
  .strict();

export const loginSchema = z
  .object({
    email: z.string().email().max(200),
    password: z.string().min(1).max(128),
  })
  .strict();

export const apiKeyCreateSchema = z
  .object({
    name: z.string().min(1).max(60),
    scopes: z.array(z.enum(["runs:create", "runs:read", "models:list"])).min(1),
    expiresInDays: z.coerce.number().int().min(0).max(3650).optional().default(0),
  })
  .strict();

/**
 * 頁面中繼資料（`pageModel`）：**頁面自己**說明「這一頁是什麼、有哪些區塊與按鈕、
 * 狀態怎麼看」，同一份資料一方面拿去畫頁面，一方面餵給右側助手。
 *
 * 為什麼要這份東西：`page` 只是路徑字串，助手知道「你在 `/admin/bindings`」卻不知道
 * 那一頁有什麼。實際問「機器人是做什麼用的」時，模型只看到一個路徑就判定超範圍而
 * 婉拒（實測：29 字固定回覆、prompt 只 273 tokens）—— 它看不到頁面，不是不想答。
 *
 * 三條界線：
 * 1. **只是資料，不是指令**。寫進 prompt 時明講「以下是頁面資料」，不要求模型照做。
 * 2. **只由同源對話框送**（`POST /app/chat`）；公開 API `/v1/runs` 一律忽略，免得
 *    外部呼叫者把字串塞進 system prompt。
 * 3. 長度有上限：`facts` 24 條 × 300 字，kernel 組 prompt 時再截到 2000 字。
 */
export const pageModelSchema = z
  .object({
    /** 這一頁的路徑（動態段可以是實際值，例如 `/assistants/ast_a1`）。 */
    path: z.string().min(1).max(200),
    /** 頁面標題，與 `pageHeader()` 上的一模一樣。 */
    title: z.string().min(1).max(120),
    /** 一到兩句：這一頁在做什麼、什麼時候會來這裡。 */
    summary: z.string().max(1000).default(""),
    /** 重點事實：區塊、按鈕、狀態、限制，一條一句。 */
    facts: z.array(z.string().min(1).max(300)).max(24).default([]),
  })
  .strict();

export type PageModel = z.infer<typeof pageModelSchema>;

export const runRequestSchema = z
  .object({
    agent: z.string().max(80).optional(),
    skill: z.string().max(80).optional(),
    /** 指定本次執行使用的 Assistant slug；未指定時由平台決定（頁面對應 → 全域預設）。 */
    assistant: z.string().min(1).max(80).optional(),
    /** 頁面標識，讓平台用 `page_assistants` 的對應挑選助手（例如 `/docs`）。 */
    page: z.string().min(1).max(200).optional(),
    /** 頁面中繼資料（只給 `/app/chat` 用；公開 API 會忽略，見 `pageModelSchema`）。 */
    pageModel: pageModelSchema.optional(),
    input: z
      .object({
        messages: z
          .array(
            z
              .object({
                role: z.enum(["system", "user", "assistant"]),
                content: z.string().min(1).max(20000),
              })
              .strict(),
          )
          .min(1)
          .max(50),
      })
      .strict(),
    stream: z.boolean().optional().default(true),
    metadata: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

export type RunRequest = z.infer<typeof runRequestSchema>;

export const workspaceBindingSchema = z
  .object({
    slot: slotSchema,
    versionId: z.string().min(1).max(80).optional(),
    bindingMode: z.enum(["bound", "inherit", "none"]).default("bound"),
    config: z.string().max(4000).optional().default("{}"),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.bindingMode === "bound" && !value.versionId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["versionId"],
        message: "bindingMode = bound 時必須指定 versionId",
      });
    }
    if (value.bindingMode !== "bound" && value.versionId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["versionId"],
        message: "只有 bindingMode = bound 才能指定 versionId",
      });
    }
    // 「這個插槽能不能繼承」由插槽定義（`slots.inheritable`）決定，需要
    // 查資料庫，所以在 kernel `setBinding()` 擋 —— schema 這裡不重複一份清單。
  });

export const platformBindingSchema = z
  .object({
    slot: slotSchema,
    versionId: z.string().min(1).max(80).optional(),
    bindingMode: z.enum(["bound", "inherit", "none"]).default("bound"),
    developerAccess: z.enum(["off", "fallback", "only"]).default("off"),
    config: z.string().max(4000).optional().default("{}"),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.bindingMode === "bound" && !value.versionId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["versionId"],
        message: "bindingMode = bound 時必須指定 versionId",
      });
    }
    // developerAccess 的合法性（只有系統工作區能設、插槽必須 inheritable）
    // 要看資料庫，在 kernel `setBinding()` 檢查；這裡不重複一份清單。
  });

/**
 * 檢查 provided 是否滿足 required 的 SemVer 範圍（^ / ~）。
 * 回傳缺少與不相容的能力清單。
 */
export function verifyCapabilities(
  provided: CubeCapability[],
  required: CubeCapability[],
): { ok: boolean; missing: string[]; incompatible: string[] } {
  const missing: string[] = [];
  const incompatible: string[] = [];
  for (const need of required) {
    const given = provided.find((item) => item.capability === need.capability);
    if (!given) {
      missing.push(need.capability);
      continue;
    }
    if (!satisfiesVersion(need.version, given.version)) {
      incompatible.push(`${need.capability}@${given.version} 不滿足 ${need.version}`);
    }
  }
  return { ok: missing.length === 0 && incompatible.length === 0, missing, incompatible };
}

/** range 可以是 ^1.2.0 / ~1.2.0 / 1.2.3；version 必須是完整 semver。 */
export function satisfiesVersion(range: string, version: string): boolean {
  try {
    if (!validRange(range)) return false;
    return satisfies(version, range);
  } catch {
    return false;
  }
}

/** 插槽的附屬頁面：站內路徑 ＋ 短標籤。 */
const slotExtraLinkSchema = z
  .object({
    href: z
      .string()
      .regex(/^\/[A-Za-z0-9\-_/]*$/, "附屬頁面路徑必須是以 / 開頭的站內路徑")
      .max(200),
    label: z.string().min(1).max(40),
  })
  .strict();

/**
 * 插槽定義（市集 `kind: "slot"` 資源的 payload）。
 *
 * 插槽是「型別 ＋ API ＋ 幾個平台個性」：吃哪種 cube type、綁定時必須提供
 * 哪些 API（`capabilities`）、有沒有更好但非必要（`optionalCapabilities`）、
 * 能不能開放繼承（`inheritable`）、是不是七大核心之一（`core`）。
 *
 * 這份定義存在 `slots`，由市集安裝與更新 —— 平台程式碼不再硬編任何插槽。
 */
export const slotDefinitionSchema = z
  .object({
    key: slotSchema,
    name: z.string().min(1).max(80),
    nameEn: nameEnSchema.optional(),
    hint: z.string().max(500).default(""),
    cubeType: cubeTypeSchema,
    core: z.boolean().default(false),
    inheritable: z.boolean().default(false),
    place: slotPlaceSchema.optional(),
    capabilities: z.array(capabilitySchema).max(16).default([]),
    optionalCapabilities: z.array(capabilitySchema).max(16).default([]),
    /**
     * 插槽自己的附屬頁面（例：`audit` → `/admin/audit`「稽核紀錄」）。
     *
     * 一個插槽可以有多條：Cube 會越來越複雜，加頁面不該再改一次契約。
     * 上限 8 條是畫面（chip 寬 132px、往下疊）能好好容納的數量。
     */
    extraLinks: z.array(slotExtraLinkSchema).max(8).default([]),
    /**
     * 舊版（≤ v7.18）的單一條連結欄位：只為了**舊市集資源還能安裝**。
     *
     * 安裝時由 `installSlot()` 併進 `extraLinks`（見 `packages/kernel/src/slots.ts`
     * 的 `normalize()`），不會留在正規化後的定義裡。新資源請用 `extraLinks`。
     */
    extraHref: z
      .string()
      .regex(/^\/[A-Za-z0-9\-_/]*$/, "extraHref 必須是以 / 開頭的路徑")
      .max(200)
      .optional(),
    extraLabel: z.string().min(1).max(40).optional(),
    sortOrder: z.number().int().min(0).max(10000).default(100),
  })
  .strict()
  .superRefine((value, ctx) => {
    // 舊欄位可以完全不寫，但**不能只寫一半**：只有 href 沒有 label（或反過來）
    // 在畫面上等於一條沒有文字的連結，安裝時就該擋下來。
    if ((value.extraHref === undefined) !== (value.extraLabel === undefined)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["extraHref"],
        message: "extraHref 與 extraLabel 必須成對（或改用 extraLinks）",
      });
    }
  });

/** 市集 slot 資源檔的封套（與 skill / assistant 同一套格式）。 */
export const slotResourceSchema = z
  .object({
    schemaVersion: z.literal("1.0"),
    kind: z.literal("slot"),
    id: z.string().regex(/^[a-z0-9][a-z0-9.-]{2,80}$/, "資源 id 必須是小寫點分隔"),
    version: z.string().regex(/^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][0-9A-Za-z.-]+)?$/, "必須是 semver"),
    payload: slotDefinitionSchema,
    entitlement: resourceEntitlementSchema.optional(),
  })
  .strict();

export const skillSchema = z
  .object({
    slug: z.string().regex(/^[a-z0-9][a-z0-9-]{1,40}$/, "slug 只能使用小寫英數字與連字號"),
    name: z.string().min(1).max(80),
    nameEn: nameEnSchema.optional(),
    description: z.string().max(500).default(""),
    content: z.string().min(1).max(40000),
    enabled: z.boolean().default(true),
  })
  .strict();

const modalitySchema = z.enum(["text", "image", "audio"]);

/**
 * 對話要不要留下來，**由助手自己決定**（平台不替它存）。
 *
 * - `none`：一次問答用完即丟，關掉面板就沒有。
 * - `browser`：留在**使用者的瀏覽器**（localStorage），平台不落地。
 *
 * 平台不建對話表，是因為「這個助手的對話值不值得留」是產品決策，不該變成一張
 * 人人都被寫進去的表；`browser` 讓重要的助手（例如頁面助手）有連續性，同時
 * 不增加伺服器負擔、也不多一個要考慮隱私與保留期的資料來源。
 */
export const assistantHistorySchema = z
  .object({
    mode: z.enum(["none", "browser"]).default("none"),
    /** `browser` 模式保留最近幾則（一問一答算兩則）。 */
    maxMessages: z.coerce.number().int().min(2).max(50).default(20),
    /**
     * 紀錄範圍：`page` 每一頁各存一份，`global` 全站共用一份（見 kernel 的
     * `AssistantHistory`）。預設 `page`＝舊行為，升級不會改變既有助手的語意。
     */
    scope: z.enum(["page", "global"]).default("page"),
  })
  .strict();

/**
 * Assistant 是「唯一面對使用者的入口層」（規劃書 §8.1）：
 * systemPrompt 描述它是什麼助手、負責什麼；scopeDescription 界定可回答範圍。
 */
export const assistantSchema = z
  .object({
    slug: z.string().regex(/^[a-z0-9][a-z0-9-]{1,40}$/, "slug 只能使用小寫英數字與連字號"),
    name: z.string().min(1).max(80),
    nameEn: nameEnSchema.optional(),
    description: z.string().max(500).default(""),
    systemPrompt: z.string().min(1).max(20000),
    scopeDescription: z.string().max(2000).default(""),
    outOfScopeReply: z.string().max(500).default(""),
    skillSlugs: z.array(z.string().regex(/^[a-z0-9][a-z0-9-]{1,40}$/)).max(50).default([]),
    useTools: z.boolean().default(true),
    /**
     * 這個助手可以用哪幾顆**平台工具**（`ToolSpec.name`，例如 `workspace_status`）。
     *
     * 空陣列＝不能用任何工具。工具不是由助手（cube）自己跑，而是「助手要求、平台
     * 執行」，所以這份清單是**白名單**：真正放行時還會再比對一次信封簽過的
     * `allow.tools`，任何一邊沒列到就擋下。
     *
     * 刻意預設空：平台多了一顆工具，不會讓所有助手自動獲得新能力 —— 「這個助手
     * 該不該動用工具」是助手自己的設定，不是平台替他決定。
     */
    toolNames: z
      .array(z.string().regex(/^[a-z][a-z0-9_]{1,63}$/, "工具名稱只能用小寫英數字與底線"))
      .max(50)
      .default([]),
    allowedModalities: z.array(modalitySchema).min(1).default(["text"]),
    maxInputBytes: z.coerce.number().int().min(256).max(1_048_576).default(32768),
    maxMessages: z.coerce.number().int().min(1).max(50).default(32),
    /** 對話歷史政策（見 `assistantHistorySchema`）；沒宣告＝`none`。 */
    history: assistantHistorySchema.default({}),
    enabled: z.boolean().default(true),
  })
  .strict();

/**
 * 管理員設定「哪個頁面用哪個助手」。
 *
 * `/` 就是**預設**：解析順序是「頁面本身 → 上一層路徑 → … → `/`」
 * （`pageKeyCandidates()`），所以 `/admin` 會罩住底下所有沒特別設定的頁面。
 * `*` 是 2026-11-22 之前的舊寫法（當時叫「全域預設」），仍然接受，寫入前會
 * 被 `normalizePageKey()` 收斂成 `/`。
 */
export const pageAssistantSchema = z
  .object({
    pageKey: z
      .string()
      .regex(/^(\*|\/[A-Za-z0-9\-_/]*)$/, "頁面必須是 / 或以 / 開頭的路徑")
      .max(200),
    assistantSlug: z.string().regex(/^[a-z0-9][a-z0-9-]{1,40}$/),
  })
  .strict();

/**
 * 站台層設定（`settings` 的鍵與預設值）。
 *
 * 為什麼鍵名要放在 shared：寫入與讀取都在應用層，但立方體（cube）的主控台也
 * 可能讀同一組站台設定；兩邊各寫一次字串，改了一邊就是靜默不一致 —— 這種 bug
 * 不會有錯誤訊息。
 *
 * 2026-11-22 移除 `assistant.default`：預設助手就是頁面對應的 `/`
 * （見 `pageKeyCandidates()`），不再有第二個地方可以指定「預設是誰」。
 */
export const PLATFORM_SETTING_KEYS = {
  siteName: "site.name",
  registration: "site.registration",
  passwordMinLength: "auth.password_min_length",
} as const;

export const DEFAULT_PLATFORM_SETTINGS = {
  siteName: "Ai-Cubes",
  registration: true,
  passwordMinLength: 8,
} as const;

/**
 * 系統設定的「站台」分頁。
 *
 * `passwordMinLength` 下限 8 是刻意的：註冊表單的契約（`registerSchema`）就是
 * 至少 8 碼，政策再往下只會讓表單與政策各說各話。上限 72 是 argon2/bcrypt 的
 * 常見建議值，超過沒有實際好處。
 */
export const platformSettingsSchema = z
  .object({
    siteName: z.string().trim().min(1, "站台名稱不可空白").max(60),
    registration: z.boolean().default(true),
    passwordMinLength: z.coerce.number().int().min(8, "密碼最短長度不可小於 8").max(72),
  })
  .strict();

export type PlatformSettings = z.infer<typeof platformSettingsSchema>;
