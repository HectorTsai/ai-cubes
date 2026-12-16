/**
 * 綁定頁的 agent 測試結果：**寫進同一張 `model_tests`**，而且模型身分取自
 * 能力偵測的 `profile.forConfig`。
 *
 * 為什麼要一條端到端測試：這條路把三件事接在一起 ——
 * 對話框跑完 → `POST /bindings/ai/agent-test/save` → 設定頁那張「這顆模型的
 * 測試結論」卡片。三段各自會過、接起來卻對不上（例如卡片讀的 key 跟寫的
 * 正規化不同），是這種功能最常見的錯。
 */

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  createSession,
  createUser,
  deriveSubkey,
  encryptSecret,
  ensureDirs,
  getMasterKey,
  markSetupCompleted,
  openStore,
  resolvePaths,
  upsertInstallationSecret,
} from "@aicubes/kernel";
import type { PlatformStore } from "@aicubes/kernel";
import { installCubeFromZip, packCubeDir } from "@aicubes/cube-loader";
import type { AppConfig, Deps } from "../config";
import { createApp } from "../app";
import { seedShelf } from "../services/shelf";
import { installShelfEntries } from "../services/shelf-import";
import { bindSlot, testInstallation, testDeps } from "../services/test-support";
import { listModelTests } from "../services/model-tests";
import { visibleHtml } from "../views/test-helpers";

const PROJECT_ROOT = join(import.meta.dir, "../../../..");
const CUBES = join(PROJECT_ROOT, "cubes", "official");

let root = "";
let store: PlatformStore;
let deps: Deps;
let app: ReturnType<typeof createApp>;
let ownerCookie = "";

const BASE = "http://dui-ai:13305/v1";
const MODEL = "Qwen3.6-35B-A3B-GGUF";

function stepsBody(overrides: Record<string, unknown> = {}) {
  return JSON.stringify({
    profile: JSON.stringify({
      probedAt: 1_766_000_000_000,
      forConfig: { baseUrl: BASE, model: MODEL, extraBody: {} },
      reasoning: false,
      efforts: ["none"],
      summary: ["不會思考"],
    }),
    steps: [
      { step: "first-token", ok: true, firstTokenMs: 120 },
      { step: "throughput", ok: true, tokensPerSecond: 60 },
      {
        step: "agent",
        ok: true,
        quality: {
          score: 3,
          total: 4,
          items: [
            { id: "agent-tool-args", label: "工具參數", ok: true },
            { id: "agent-tool-chain", label: "多步串接", ok: true },
            { id: "agent-tool-result", label: "讀工具結果", ok: true },
            { id: "agent-structured", label: "結構化輸出", ok: false },
          ],
        },
      },
    ],
    ...overrides,
  });
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "aicubes-agent-save-"));
  const paths = resolvePaths(root);
  ensureDirs(paths);
  const masterKey = getMasterKey(paths.masterKeyFile);
  store = await openStore(paths.systemDb);
  deps = testDeps(store, {
    port: 0,
    hostname: "127.0.0.1",
    publicUrl: "http://localhost:7000",
    internalPort: 0,
    nodeId: "test",
    paths,
    masterKey,
    apiKeyPepper: deriveSubkey(masterKey, "api-key-pepper"),
    masterKeyFile: paths.masterKeyFile,
  } as AppConfig);
  app = createApp(deps);

  // 插槽定義：設定頁是由定義長出來的，沒有它 `/bindings/ai` 直接 404。
  seedShelf(deps, { assetsRoot: PROJECT_ROOT });
  await installShelfEntries(deps, { kinds: ["slot"] });

  const manifest = JSON.parse(
    readFileSync(join(CUBES, "ai-openai-compatible", "cube.json"), "utf8"),
  ) as { id: string; version: string };
  const version = await installCubeFromZip(
    store,
    paths,
    packCubeDir(join(CUBES, "ai-openai-compatible")),
    { status: "published" },
  );
  expect(version.cubeId).toBe(manifest.id);
  const installation = await testInstallation(store, version.id, {
    baseUrl: BASE,
    model: MODEL,
    temperature: 0.7,
    maxTokens: 4096,
    defaultReasoning: "medium",
    // 存過一次設定之後，能力偵測的結果會留在 `_capabilities`：設定頁那張
    // 「這顆模型的測試結論」卡片就是用它認模型（端點＋名稱），不是猜欄位。
    _capabilities: {
      probedAt: 1_766_000_000_000,
      forConfig: { baseUrl: BASE, model: MODEL, extraBody: {} },
      reasoning: false,
      efforts: ["none"],
      summary: ["不會思考"],
    },
  });
  await upsertInstallationSecret(store, installation.id, "apiKey", encryptSecret("sk-local", masterKey));
  await bindSlot(store, { slot: "ai", installationId: installation.id });

  const owner = await createUser(store, {
    email: "owner@example.com",
    displayName: "擁有者",
    passwordHash: "x",
    role: "owner",
  });
  ownerCookie = `cf_session=${(await createSession(store, { userId: owner.id }, {})).token}`;
  await markSetupCompleted(store);
});

afterAll(async () => {
  await store?.close();
  rmSync(root, { recursive: true, force: true });
});

function post(body: string) {
  return app.request("/bindings/ai/agent-test/save", {
    method: "POST",
    headers: { cookie: ownerCookie, "content-type": "application/json" },
    body,
  });
}

describe("agent 測試結果寫進 model_tests", () => {
  test("存一筆：kind=agent、身分來自 profile.forConfig、判定 3/4＝普通（適合要 4/4）", async () => {
    const res = await post(stepsBody());
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      record: { kind: string; model: string; baseUrl: string; score: number; total: number; verdict: string; fit: { agent: boolean | null }; source: string };
    };
    expect(body.ok).toBe(true);
    expect(body.record.kind).toBe("agent");
    expect(body.record.model).toBe(MODEL);
    expect(body.record.baseUrl).toBe(BASE);
    expect(body.record.score).toBe(3);
    expect(body.record.total).toBe(4);
    expect(body.record.verdict).toBe("fair");
    expect(body.record.fit.agent).toBe(true);
    expect(body.record.source).toBe("binding");

    const rows = await listModelTests(store, { kind: "agent" });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.model).toBe(MODEL);
    // agent 的 fit_chat 是 NULL：這一輪沒有測對話品質，不代表「不適合對話」。
    expect(rows[0]?.fit.chat).toBeNull();
    // agent 題庫沒有看圖題：vision 是「沒量到」，不是「看不懂」。
    expect(rows[0]?.vision).toBeNull();
  });

  test("沒帶 profile：退回已存的能力偵測結果（仍是同一顆模型）", async () => {
    // 對話框正常會帶 profile；萬一沒帶（舊分頁），設定裡存過的那一份就是答案。
    const res = await post(
      JSON.stringify({
        steps: [{ step: "agent", ok: true, quality: { score: 2, total: 4, items: [] } }],
      }),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { record: { model: string; baseUrl: string; verdict: string } };
    expect(body.record.model).toBe(MODEL);
    expect(body.record.baseUrl).toBe(BASE);
    expect(body.record.verdict).toBe("fair");
  });

  test("沒有步驟結果：400", async () => {
    const res = await post(JSON.stringify({ profile: stepsBody() }));
    expect(res.status).toBe(400);
    const body = (await res.json()) as { message: string };
    expect(body.message).toContain("沒有步驟結果");
  });
});

describe("設定頁看得到結論", () => {
  test("AI 插槽設定頁：沒有測試鈕與結論卡，測過的模型直接列出來挑", async () => {
    const res = await app.request("/bindings/ai?tab=config", {
      headers: { cookie: ownerCookie },
    });
    expect(res.status).toBe(200);
    const html = visibleHtml(await res.text());
    // v2.11.8：設定頁不測試 —— 兩顆按鈕與測試結論卡都拿掉，改成「從測過的模型挑一顆」。
    expect(html).not.toContain("測試 Agent 能力");
    expect(html).not.toContain("這顆模型的測試結論");
    expect(html).toContain("從測過的模型挑一顆");
    expect(html).toContain(MODEL);
    expect(html).toContain("/model-tests");
  });
});
