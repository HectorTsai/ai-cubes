import { z } from "zod";
import { satisfies, validRange } from "./semver";
import { INHERITABLE_SLOTS, NON_INHERITABLE_SLOTS } from "./types";
import type { CubeCapability } from "./types";

/** 開放式類型：任何 `<slot>-cube`，例如 sandbox-cube。 */
const cubeTypeSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]*-cube$/, "type 必須是 <slot>-cube 格式");

/** 核心插槽或市集下載的選配插槽（如 sandbox、backup、comms）。 */
const slotSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{1,40}$/, "slot 只能使用小寫英數字與連字號");

/** semver 或 ^ / ~ 相容範圍，例如 1.2.3、^1.2.0、~1.2.0。 */
const versionRangeSchema = z
  .string()
  .regex(
    /^[~^]?[0-9]+(?:\.[0-9]+){0,2}(?:[-+][0-9A-Za-z.-]+)?$/,
    "必須是 semver 或 ^ / ~ 相容範圍",
  );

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
    provides: z.array(capabilitySchema).max(16),
    requires: z.array(capabilitySchema).max(16),
    permissions: z
      .array(
        z
          .string()
          .regex(/^(net:https|db:own|log:write|audit:write|secret:read:[A-Za-z0-9_]+)$/, "unknown permission"),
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

export const runRequestSchema = z
  .object({
    agent: z.string().max(80).optional(),
    skill: z.string().max(80).optional(),
    /** 指定本次執行使用的 Assistant slug；未指定時由平台決定（頁面對應 → 全域預設）。 */
    assistant: z.string().min(1).max(80).optional(),
    /** 頁面標識，讓平台用 `sys_page_assistants` 的對應挑選助手（例如 `/docs`）。 */
    page: z.string().min(1).max(200).optional(),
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
    if (value.bindingMode === "inherit" && NON_INHERITABLE_SLOTS.includes(value.slot)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["bindingMode"],
        message: `${value.slot} 插槽不可繼承，請改為 bound 或 none`,
      });
    }
  });

export const platformBindingSchema = z
  .object({
    slot: slotSchema,
    versionId: z.string().min(1).max(80).optional(),
    bindingMode: z.enum(["bound", "inherit", "none"]).default("bound"),
    allowInherit: z.boolean().default(false),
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
    if (value.allowInherit && !INHERITABLE_SLOTS.includes(value.slot)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["allowInherit"],
        message: `${value.slot} 插槽不可開放繼承`,
      });
    }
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

export const skillSchema = z
  .object({
    slug: z.string().regex(/^[a-z0-9][a-z0-9-]{1,40}$/, "slug 只能使用小寫英數字與連字號"),
    name: z.string().min(1).max(80),
    description: z.string().max(500).default(""),
    content: z.string().min(1).max(40000),
    enabled: z.boolean().default(true),
  })
  .strict();

const modalitySchema = z.enum(["text", "image", "audio"]);

/**
 * Assistant 是「唯一面對使用者的入口層」（規劃書 §8.1）：
 * systemPrompt 描述它是什麼助手、負責什麼；scopeDescription 界定可回答範圍。
 */
export const assistantSchema = z
  .object({
    slug: z.string().regex(/^[a-z0-9][a-z0-9-]{1,40}$/, "slug 只能使用小寫英數字與連字號"),
    name: z.string().min(1).max(80),
    description: z.string().max(500).default(""),
    systemPrompt: z.string().min(1).max(20000),
    scopeDescription: z.string().max(2000).default(""),
    outOfScopeReply: z.string().max(500).default(""),
    skillSlugs: z.array(z.string().regex(/^[a-z0-9][a-z0-9-]{1,40}$/)).max(50).default([]),
    useTools: z.boolean().default(true),
    allowedModalities: z.array(modalitySchema).min(1).default(["text"]),
    maxInputBytes: z.coerce.number().int().min(256).max(1_048_576).default(32768),
    maxMessages: z.coerce.number().int().min(1).max(50).default(32),
    enabled: z.boolean().default(true),
  })
  .strict();

/** 管理員設定「哪個頁面用哪個助手」；`*` 是全域預設。 */
export const pageAssistantSchema = z
  .object({
    pageKey: z
      .string()
      .regex(/^(\*|\/[A-Za-z0-9\-_/]*)$/, "頁面必須是 * 或以 / 開頭的路徑")
      .max(200),
    assistantSlug: z.string().regex(/^[a-z0-9][a-z0-9-]{1,40}$/),
  })
  .strict();
