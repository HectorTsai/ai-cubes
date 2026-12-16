/**
 * 推理強度的上限（v8.69）。
 *
 * 需求：使用者「AI 插槽設中＝上限，助手最多只能選到中」；並補充「助手指定的思考
 * 模式是期望值，不是強制值」「助手可能是從市集下載的，設計的時候並不知道真實的
 * AI Model 限制；AI Model 隨時有可能更換」。
 *
 * 所以助手的值照存不改寫，執行時才收斂：計畫的推理強度＝助手期望與 AI 插槽
 * `defaultReasoning` 兩者中較低的一級（端點參數再由 AI Cube 依模型能力表換算）。
 * 這裡同時釘住純函式 `planReasoning()` 與 `resolveExecutionPlan()` 真的用它。
 */
import { describe, expect, test } from "bun:test";
import type { CubeManifest, ReasoningLevel } from "@aicubes/shared";
import type { AssistantRecord } from "./assistants";
import { createInstallation, planReasoning, resolveExecutionPlan, setBinding } from "./cubes";
import { openStore } from "./db";
import type { PlatformStore } from "./platform-store";

function manifestOf(cubeId: string, type: CubeManifest["type"]): CubeManifest {
  return {
    schemaVersion: "1.0",
    id: cubeId,
    name: cubeId,
    version: "1.0.0",
    type,
    apiVersion: "^1.0.0",
    runtime: "worker",
    entry: "src/index.ts",
    provides: [],
    requires: [],
    permissions: [],
    limits: { timeoutMs: 30000, maxConcurrency: 1, memoryMb: 64 },
  };
}

/** 種一個 active 的假插槽（只有綁定與版本，不跑契約驗證）。 */
async function installFakeSlot(
  store: PlatformStore,
  slot: string,
  cubeId: string,
  type: CubeManifest["type"],
  config: Record<string, unknown> = {},
): Promise<void> {
  const manifest = manifestOf(cubeId, type);
  const versionId = `cv_${cubeId.replace(/[^a-z0-9]/g, "_")}`;
  await store.run(
    `INSERT INTO cube_versions
      (id, cube_id, version, type, name, manifest_json, zip_path, checksum, size_bytes, status, published_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'published', ?, ?)`,
    versionId,
    manifest.id,
    manifest.version,
    manifest.type,
    manifest.name,
    JSON.stringify(manifest),
    `/tmp/${manifest.id}.zip`,
    "deadbeef",
    1,
    Date.now(),
    Date.now(),
  );
  const installation = await createInstallation(store, { versionId, config, status: "active" });
  await setBinding(store, { slot, installationId: installation.id });
}

function assistantRecord(reasoning: ReasoningLevel): AssistantRecord {
  return {
    id: "ast_reasoning",
    slug: "reasoning-helper",
    name: "推理助手",
    description: "",
    place: "platform",
    systemPrompt: "你是助手。",
    scopeDescription: "",
    outOfScopeReply: "",
    skillSlugs: [],
    useTools: false,
    toolNames: [],
    allowedModalities: ["text"],
    maxInputBytes: 32768,
    maxMessages: 32,
    reasoning,
    history: { mode: "none", maxMessages: 20, scope: "page" },
    enabled: true,
    source: null,
    sourceVersion: null,
    sourceHash: null,
    createdBy: null,
    createdAt: 0,
    updatedAt: 0,
  };
}

async function planWith(
  aiConfig: Record<string, unknown>,
  assistantReasoning: ReasoningLevel | null,
): Promise<ReasoningLevel> {
  const store = await openStore(":memory:");
  try {
    await installFakeSlot(store, "agent", "official.agent.react", "agent-cube");
    await installFakeSlot(store, "ai", "official.ai.openai-compatible", "ai-cube", aiConfig);
    await installFakeSlot(store, "policy", "official.policy.basic", "policy-cube");
    const assistant = assistantReasoning === null ? null : assistantRecord(assistantReasoning);
    const plan = await resolveExecutionPlan(
      store,
      "run_reasoning",
      "allow",
      undefined,
      assistant,
      "/",
      null,
      [],
    );
    return plan.reasoning;
  } finally {
    await store.close();
  }
}

describe("planReasoning：助手是期望值、AI 插槽的預設是上限", () => {
  test("助手高於上限 → 以上限為準", () => {
    expect(planReasoning("high", "medium")).toBe("medium");
  });

  test("助手低於上限 → 用助手期望的那一級", () => {
    expect(planReasoning("low", "medium")).toBe("low");
  });

  test("AI 設關 → 助手怎麼設都是關", () => {
    expect(planReasoning("high", "none")).toBe("none");
    expect(planReasoning("low", "none")).toBe("none");
  });

  test("AI 是只有開關的模型（設定開＝medium）→ 助手高收斂成中，低仍保留（由 AI Cube 再映成關）", () => {
    expect(planReasoning("high", "medium")).toBe("medium");
    expect(planReasoning("medium", "medium")).toBe("medium");
    expect(planReasoning("low", "medium")).toBe("low");
  });

  test("沒有助手（系統／API 直接跑）→ 用 AI 插槽的預設", () => {
    expect(planReasoning(null, "high")).toBe("high");
    expect(planReasoning(undefined, "low")).toBe("low");
  });
});

describe("resolveExecutionPlan：計畫裡放的是收斂後的等級", () => {
  test("AI 設中、助手設高 → 計畫是 medium", async () => {
    expect(await planWith({ defaultReasoning: "medium" }, "high")).toBe("medium");
  });

  test("AI 設關、助手設高 → 計畫是 none", async () => {
    expect(await planWith({ defaultReasoning: "none" }, "high")).toBe("none");
  });

  test("AI 設中、助手設低 → 計畫是 low（助手沒有被改寫成中）", async () => {
    expect(await planWith({ defaultReasoning: "medium" }, "low")).toBe("low");
  });

  test("沒有助手 → 計畫用 AI 插槽的預設", async () => {
    expect(await planWith({ defaultReasoning: "high" }, null)).toBe("high");
  });
});
