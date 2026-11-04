import { z } from "zod";
import type { CubeType } from "./types";

const CUBE_TYPES: CubeType[] = [
  "db-cube",
  "ai-cube",
  "agent-cube",
  "auth-cube",
  "policy-cube",
  "tool-cube",
];

const capabilitySchema = z
  .object({
    capability: z.string().min(1).max(64),
    version: z.string().min(1).max(32),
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
    type: z.enum(CUBE_TYPES as [CubeType, ...CubeType[]]),
    apiVersion: z.string().regex(/^\^?[0-9]+(?:\.[0-9]+){0,2}$/),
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

export const setupSchema = z
  .object({
    displayName: z.string().min(2).max(60),
    email: z.string().email().max(200),
    password: z.string().min(8).max(128),
    openaiBaseUrl: z.string().url().max(500),
    openaiModel: z.string().min(1).max(120),
    openaiApiKey: z.string().max(500).optional().default(""),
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
    slot: z.enum(["ai", "agent", "db", "auth", "policy"]),
    versionId: z.string().min(1).max(80),
    config: z.string().max(4000).optional().default("{}"),
  })
  .strict();

export const platformBindingSchema = workspaceBindingSchema;

export const skillSchema = z
  .object({
    slug: z.string().regex(/^[a-z0-9][a-z0-9-]{1,40}$/, "slug 只能使用小寫英數字與連字號"),
    name: z.string().min(1).max(80),
    description: z.string().max(500).default(""),
    content: z.string().min(1).max(40000),
    enabled: z.boolean().default(true),
  })
  .strict();
