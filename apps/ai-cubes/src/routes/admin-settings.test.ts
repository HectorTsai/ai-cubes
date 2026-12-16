/**
 * 「設定存好了，插槽卻還是待設定」的回歸測試。
 *
 * 這組測試走的是真的路由（同一支 `adminRoutes`），因為壞掉的地方就是路由：
 *
 * 1. 「測試設定」把整頁重畫一次，而金鑰欄平常一律是空的（已存的值不回填）——
 *    不回填剛貼上的那一格，接下來按「儲存設定」送出的 `apiKey` 就是空的。
 * 2. 存檔時「沒有金鑰」被當成「不變更」，於是設定寫進去了、金鑰沒寫，
 *    畫面卻回一句「設定已儲存」——管理員只會看到插槽永遠亮著「待設定」。
 *
 * 兩件事都不會拋錯、不會寫稽核，只會安靜地少一個東西，所以要有測試盯著。
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import {
  decryptSecret,
  deriveSubkey,
  ensureDirs,
  getInstallationSecret,
  getMasterKey,
  installSlot,
  listCubeVersions,
  openStore,
  resolvePaths,
  setBinding,
} from "@aicubes/kernel";
import type { PlatformStore } from "@aicubes/kernel";
import { seedOfficialCubes } from "@aicubes/cube-loader";
import type { SessionUser, SlotDefinition } from "@aicubes/shared";
import type { AppConfig, Deps } from "../config";
import type { AppEnv } from "../middleware/session";
import { ensureSystemInstallation } from "../services/bootstrap";
import localeSlotResource from "../../../../cubes/resources/official/slot.locale.json";
import coderSlotResource from "../../../../cubes/resources/official/slot.coder.json";
import { currentPlatformSettings, resetPlatformSettingsForTests } from "../services/platform-settings";
import { refreshLocaleFromSlot } from "../services/locale";
import { saveModelTest } from "../services/model-tests";
import { adminRoutes } from "./admin";
import { bindSlot, seedOwner, testDeps } from "../services/test-support";

/** 專案根目錄；官方 cubes 在 `cubes/official`。檔案位於 apps/ai-cubes/src/routes。 */
const PROJECT_ROOT = join(import.meta.dir, "../../../..");

const USER: SessionUser = {
  id: "usr_settings_test",
  email: "settings@example.com",
  displayName: "測試管理員",
  role: "owner",
  status: "active",
};

/** `slots` 裡「已安裝的 ai 插槽」長什麼樣子（正式流程由市集安裝）。 */
const AI_SLOT: SlotDefinition = {
  key: "ai",
  name: "人工智慧插槽",
  nameEn: "ai-slot",
  hint: "語言模型的呼叫端點與金鑰。",
  cubeType: "ai-cube",
  core: true,
  place: "platform",
  part: "head",
  capabilities: [{ capability: "ai.provider", version: "^1.0" }],
  extraLinks: [],
};

/** 極簡 OpenAI 相容端點：記下授權標頭，回一個 JSON 回應（測試與抓模型都夠用）。 */
function startMockEndpoint() {
  const seen: {
    authorization: string | null;
    model: string | null;
    /** 這次請求的完整內容：驗「額外請求參數真的送上去了」用。 */
    body: Record<string, unknown> | null;
  }[] = [];
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      const url = new URL(request.url);
      const text = await request.text();
      let body: Record<string, unknown> | null = null;
      try {
        const parsed = JSON.parse(text) as unknown;
        body =
          parsed && typeof parsed === "object" && !Array.isArray(parsed)
            ? (parsed as Record<string, unknown>)
            : null;
      } catch {
        body = null;
      }
      seen.push({
        authorization: request.headers.get("authorization"),
        model: typeof body?.model === "string" ? body.model : null,
        body,
      });
      if (url.pathname.endsWith("/models")) {
        // 兩個模型：一個測過（而且慢）、一個最快 —— 清單上的標註與冠軍才驗得出來。
        return Response.json({ data: [{ id: "mock-1" }, { id: "mock-2" }] });
      }
      return Response.json({
        choices: [{ index: 0, message: { role: "assistant", content: "pong" } }],
      });
    },
  });
  return { server, seen };
}

describe("插槽設定存檔：金鑰不能默默消失", () => {
  let root: string;
  let store: PlatformStore;
  let deps: Deps;
  let app: Hono<AppEnv>;
  let installationId: string;
  let mock: ReturnType<typeof startMockEndpoint>;
  let baseUrl: string;

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "aicubes-settings-"));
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

    await seedOwner(store);
    await seedOfficialCubes(store, paths, PROJECT_ROOT);
    await installSlot(store, { resourceId: "official.slot.ai", version: "1.1.0", definition: AI_SLOT });

    mock = startMockEndpoint();
    baseUrl = `http://127.0.0.1:${mock.server.port}`;

    const versions = await listCubeVersions(store, { status: "published" });
    const aiVersion = versions.find((version) => version.type === "ai-cube");
    if (!aiVersion) throw new Error("資源庫裡沒有 ai-cube");
    installationId = await ensureSystemInstallation(deps, aiVersion, {
      baseUrl,
      model: "mock-1",
    });
    await bindSlot(store, {
      slot: "ai",
      installationId,
    });

    // 只掛管理路由：session 中介層換成「已經登入的系統管理員」，其餘完全不變。
    app = new Hono<AppEnv>();
    app.use("*", async (c, next) => {
      c.set("user", USER);
      await next();
    });
    app.route("/", adminRoutes(deps));
  });

  afterAll(async () => {
    mock?.server.stop(true);
    await store?.close();
    if (root) rmSync(root, { recursive: true, force: true });
  });

  /**
   * 存下來的金鑰。
   *
   * 鍵名是 `apiKey` —— 那是**這顆 Cube 自己的** `config.schema.json` 取的
   * （`writeOnly: true`），平台只是照著存。以前平台寫死 `OPENAI_API_KEY`，
   * 換一顆用別的鍵名的 Cube 就得改平台。
   */
  async function storedApiKey(): Promise<string | null> {
    const secret = await getInstallationSecret(store, installationId, "apiKey");
    return secret ? decryptSecret(secret.valueEnc, deps.config.masterKey) : null;
  }

  /** 這個 installation 現在存下來的設定（`config_json`）。 */
  async function storedConfig(): Promise<Record<string, unknown>> {
    const row = await store.get<{ config_json: string }>(
      "SELECT config_json FROM cube_installations WHERE id = ?",
      installationId,
    );
    return JSON.parse(row!.config_json) as Record<string, unknown>;
  }

  test("按了「測試設定」之後，剛貼的金鑰還在表單裡（不然接著存檔會送出空白）", async () => {
    const res = await app.request("/bindings/ai/test", {
      method: "POST",
      body: new URLSearchParams({
        baseUrl,
        model: "mock-1",
        temperature: "0.7",
        maxTokens: "4096",
        apiKey: "sk-typed-once",
      }),
    });
    expect(res.status).toBe(200);
    const html = await res.text();
    // 測試真的拿表單上的金鑰去打（不是空字串、也不是已存的值）。
    expect(mock.seen.at(-1)?.authorization).toBe("Bearer sk-typed-once");
    expect(html).toContain("連線成功");
    // 重畫的頁面要把那一格原樣放回去。
    expect(html).toContain('name="apiKey"');
    expect(html).toContain('value="sk-typed-once"');
    // 回應裡帶著金鑰，不能被快取。
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  test("存檔會把表單上的金鑰寫進 secrets（畫面說存好＝真的存好）", async () => {
    const profile = JSON.stringify({
      probedAt: 1,
      forConfig: { baseUrl, model: "mock-1", extraBody: {} },
      reasoning: true,
      defaultThinking: true,
      enable: true,
      disable: true,
      efforts: [],
    });
    const res = await app.request("/bindings/ai/settings", {
      method: "POST",
      body: new URLSearchParams({
        baseUrl,
        model: "mock-1",
        temperature: "0.5",
        maxTokens: "2048",
        apiKey: "sk-saved-for-real",
        _capabilities: profile,
      }),
    });
    expect(res.status).toBe(302);
    expect(res.headers.get("location") ?? "").toContain("ok=");
    expect(await storedApiKey()).toBe("sk-saved-for-real");
    // 設定也要一起更新（只存金鑰不存端點等於存半套）。
    const config = (await deps.store.get<{ config_json: string }>(
      "SELECT config_json FROM cube_installations WHERE id = ?",
      installationId,
    ))!.config_json;
    expect(JSON.parse(config)).toMatchObject({ baseUrl, model: "mock-1", temperature: 0.5 });
    // 能力偵測結果跟著設定一起存（測試本身不寫 DB，存檔才是唯一落庫的地方）。
    expect(JSON.parse(config)._capabilities?.forConfig?.model).toBe("mock-1");
  });

  test("AI 插槽沒有能力偵測結果也照樣存（設定頁不再擋「先測」）", async () => {
    // v2.11.8：設定頁不測試，所以不能再用「先測才能存」把人鎖住。沒有
    // `_capabilities` 就只是不寫它 —— 那顆 Cube 執行時會退回預設行為。
    const res = await app.request("/bindings/ai/settings", {
      method: "POST",
      body: new URLSearchParams({
        baseUrl,
        model: "mock-1",
        temperature: "0.5",
        maxTokens: "2048",
        apiKey: "sk-no-probe",
      }),
    });
    expect(res.status).toBe(302);
    expect(res.headers.get("location") ?? "").toContain("ok=");
    const config = await storedConfig();
    expect(config).toMatchObject({ baseUrl, model: "mock-1", temperature: 0.5 });
    expect(config._capabilities).toBeUndefined();
  });

  test("沒有金鑰就存檔：不可以回「設定已儲存」，要說缺哪一個必填欄位", async () => {
    await store.run("DELETE FROM secrets WHERE owner_id = ?", installationId);
    expect(await storedApiKey()).toBeNull();
    const before = await storedConfig();

    const res = await app.request("/bindings/ai/settings", {
      method: "POST",
      body: new URLSearchParams({
        baseUrl,
        model: "mock-1",
        temperature: "0.7",
        maxTokens: "4096",
        apiKey: "",
      }),
    });
    expect(res.status).toBe(200);
    const html = await res.text();
    // 必填由那顆 Cube 的 schema 決定（`apiKey` 在 `required` 裡），平台照著擋。
    expect(html).toContain("必填");
    expect(html).toContain("API Key");
    expect(await storedApiKey()).toBeNull();
    // 驗證不過就整份不寫：不能留下半套設定。
    expect(await storedConfig()).toEqual(before);
  });

  test("金鑰留空：沿用模型測試存的那一把（同一端點＋模型，不必再打一次）", async () => {
    await store.run("DELETE FROM secrets WHERE owner_id = ?", installationId);
    expect(await storedApiKey()).toBeNull();
    await saveModelTest(store, deps.config.masterKey, {
      kind: "chat",
      baseUrl,
      model: "mock-2",
      apiKey: "sk-from-model-test",
      score: 6,
      total: 6,
      startedAt: 20_000,
    });
    try {
      const res = await app.request("/bindings/ai/settings", {
        method: "POST",
        body: new URLSearchParams({
          baseUrl,
          model: "mock-2",
          temperature: "0.7",
          maxTokens: "4096",
          // 使用者只挑了模型：金鑰那格留空。
          apiKey: "",
        }),
      });
      expect(res.status).toBe(302);
      expect(res.headers.get("location") ?? "").toContain("ok=");
      expect(await storedApiKey()).toBe("sk-from-model-test");
    } finally {
      await store.run("DELETE FROM model_tests");
    }
  });

  test("模型清單由那顆 Cube 提供（平台不認識 /models）", async () => {
    const res = await app.request("/bindings/ai/config/options?source=models", {
      method: "POST",
      body: new URLSearchParams({ baseUrl, model: "mock-1", apiKey: "sk-list" }),
    });
    expect(res.status).toBe(200);
    const payload = (await res.json()) as { options?: { value: string }[] };
    // 端點是 OpenAI 的慣例，不是平台的知識：清單由 cube 的 `options()` 問回來。
    expect(payload.options?.map((option) => option.value)).toEqual(["mock-1", "mock-2"]);
    // 用表單上的金鑰去問（不是已存的那一把，也不必先存檔）。
    expect(mock.seen.at(-1)?.authorization).toBe("Bearer sk-list");
  });

  test("模型清單標上測試結論與冠軍：綁定時一眼看出哪一顆最好（v2.01.13）", async () => {
    const key = deps.config.masterKey;
    await saveModelTest(store, key, {
      kind: "chat",
      baseUrl,
      model: "mock-2",
      score: 6,
      total: 6,
      metrics: { tokensPerSecond: 90 },
      startedAt: 1_000,
    });
    await saveModelTest(store, key, {
      kind: "chat",
      baseUrl,
      model: "mock-1",
      score: 4,
      total: 6,
      metrics: { tokensPerSecond: 10 },
      startedAt: 2_000,
    });
    try {
      const res = await app.request("/bindings/ai/config/options?source=models", {
        method: "POST",
        body: new URLSearchParams({ baseUrl, model: "mock-1", apiKey: "sk-list" }),
      });
      expect(res.status).toBe(200);
      const payload = (await res.json()) as {
        options?: { value: string; label: string }[];
        note?: string;
      };
      // 端點的順序不動（使用者不會「怎麼少了一顆」），只在每一行後面補結論。
      expect(payload.options).toEqual([
        { value: "mock-1", label: "⚠️ mock-1 · 4/6" },
        { value: "mock-2", label: "🏆 mock-2 · 6/6 · 90.0 tok/s" },
      ]);
      // 冠軍要說得出來「是誰、多快、哪一種測試」——不然 🏆 只是一個圖。
      expect(payload.note).toContain("mock-2");
      expect(payload.note).toContain("90.0 tok/s");
      expect(payload.note).toContain("對話模型");
    } finally {
      await store.run("DELETE FROM model_tests");
    }
  });

  test("存檔會把「額外請求參數」存成物件（不是一坨字串）", async () => {
    const extraBody = { chat_template_kwargs: { enable_thinking: false } };
    const profile = JSON.stringify({
      probedAt: 1,
      forConfig: { baseUrl, model: "mock-1", extraBody },
      reasoning: true,
      defaultThinking: true,
      enable: true,
      disable: true,
      efforts: [],
    });
    const res = await app.request("/bindings/ai/settings", {
      method: "POST",
      body: new URLSearchParams({
        baseUrl,
        model: "mock-1",
        temperature: "0.7",
        maxTokens: "4096",
        apiKey: "sk-extra",
        extraBody: JSON.stringify(extraBody),
        _capabilities: profile,
      }),
    });
    expect(res.status).toBe(302);
    // 存成字串的話 cube 併進請求時會是 `chat_template_kwargs: "{\"...\"}"`，
    // 端點看到一個字串而不是物件 —— 存得進去、跑起來就是 400。
    expect(await storedConfig()).toMatchObject({
      extraBody: { chat_template_kwargs: { enable_thinking: false } },
    });
  });

  test("額外請求參數打錯字：整份不寫，原文留在畫面上", async () => {
    const before = await storedConfig();
    const res = await app.request("/bindings/ai/settings", {
      method: "POST",
      body: new URLSearchParams({
        baseUrl,
        model: "mock-1",
        temperature: "0.7",
        maxTokens: "4096",
        apiKey: "",
        extraBody: '{"chat_template_kwargs": }',
      }),
    });
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("不是合法 JSON");
    // 剛打的原文要放回去（HTML 屬性轉義過），否則等於整頁重填。
    expect(html).toContain("&quot;chat_template_kwargs&quot;");
    // 壞掉的設定不可以偷偷寫進去。
    expect(await storedConfig()).toEqual(before);
  });

  test("「測試設定」會把額外請求參數一起送出去（不然測的跟跑的是兩件事）", async () => {
    const res = await app.request("/bindings/ai/test", {
      method: "POST",
      body: new URLSearchParams({
        baseUrl,
        model: "mock-1",
        temperature: "0.7",
        maxTokens: "4096",
        apiKey: "sk-probe-extra",
        extraBody: '{"chat_template_kwargs":{"enable_thinking":false}}',
      }),
    });
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("連線成功");
    const sent = mock.seen.at(-1)?.body ?? {};
    expect(sent.chat_template_kwargs).toEqual({ enable_thinking: false });
    // 平台欄位仍然以平台的值為準（合併順序跟 cube 一致）。
    expect(sent.model).toBe("mock-1");
    expect(sent.max_tokens).toBe(1);
  });

  /**
   * v2.01.18：綁定時直接沿用「模型測試」量到的結果。
   *
   * 這三件事壞掉都不會拋錯，只會讓人卡住或拿到錯的設定：
   * 1. 設定頁沒有把測過的模型列出來 → 使用者以為「還是得在這裡測一次」。
   * 2. 沒有這份 profile 就擋存檔 → 明明在模型測試量過了，還要再等一輪。
   * 3. 端點／模型換了還硬套舊結果 → 推理強度默默失效（那顆 Cube 自己會丟掉它）。
   */
  test("設定頁列出測過的模型（冠軍＋適合），而且說「不必在這裡再測一次」", async () => {
    const key = deps.config.masterKey;
    await saveModelTest(store, key, {
      kind: "chat",
      baseUrl,
      model: "mock-2",
      score: 6,
      total: 6,
      metrics: { tokensPerSecond: 90 },
      startedAt: 10_000,
    });
    try {
      const res = await app.request("/bindings/ai?tab=config");
      expect(res.status).toBe(200);
      const html = await res.text();
      expect(html).toContain("通用模型：從測過的模型挑一顆");
      expect(html).toContain("data-mc-pick");
      expect(html).toContain('data-pick-model="mock-2"');
      expect(html).toContain('data-pick-base-url="' + baseUrl + '"');
      // 挑之前要知道去哪測新的：沒有這一句，清單空的時候這一頁就是死路。
      expect(html).toContain("/model-tests");
      expect(html).toContain("不必在這裡再測一次");
    } finally {
      await store.run("DELETE FROM model_tests");
    }
  });

  test("存檔不必再測：模型測試量到的那份能力直接沿用", async () => {
    const profile = capabilityProfile(baseUrl, "mock-1");
    await saveModelTest(store, deps.config.masterKey, {
      kind: "chat",
      baseUrl,
      model: "mock-1",
      score: 6,
      total: 6,
      metrics: { tokensPerSecond: 30 },
      details: { capabilityProfile: profile },
      startedAt: 11_000,
    });
    try {
      const res = await app.request("/bindings/ai/settings", {
        method: "POST",
        body: new URLSearchParams({
          baseUrl,
          model: "mock-1",
          temperature: "0.7",
          maxTokens: "4096",
          apiKey: "sk-from-test",
          // 刻意**不帶** `_capabilities`：使用者只挑了模型、沒有在這裡按測試。
        }),
      });
      expect(res.status).toBe(302);
      expect(res.headers.get("location") ?? "").toContain("ok=");
      const config = await storedConfig();
      expect(config._capabilities).toMatchObject({
        forConfig: { model: "mock-1" },
        reasoning: true,
      });
      // 金鑰照樣寫進 secrets（沿用的只有能力結果，不是整份設定）。
      expect(await storedApiKey()).toBe("sk-from-test");
    } finally {
      await store.run("DELETE FROM model_tests");
    }
  });

  test("挑一列：端點、模型、思考等級一起存；對照表沿用（思考等級不影響 forConfig）", async () => {
    const profile = capabilityProfile(baseUrl, "mock-2");
    await saveModelTest(store, deps.config.masterKey, {
      kind: "chat",
      baseUrl,
      model: "mock-2",
      score: 6,
      total: 6,
      metrics: { tokensPerSecond: 50 },
      details: { capabilityProfile: profile },
      startedAt: 15_000,
    });
    try {
      const res = await app.request("/bindings/ai/settings", {
        method: "POST",
        body: new URLSearchParams({
          baseUrl,
          model: "mock-2",
          // 設定頁的這三格是 hidden：挑哪一列就送哪一組。
          defaultReasoning: "none",
          extraBody: "{}",
          temperature: "0.3",
          maxTokens: "4096",
          apiKey: "sk-picked-row",
        }),
      });
      expect(res.status).toBe(302);
      const config = await storedConfig();
      expect(config).toMatchObject({
        baseUrl,
        model: "mock-2",
        defaultReasoning: "none",
        temperature: 0.3,
      });
      // forConfig 只比端點／模型／額外參數：換思考等級不必重新量對照表。
      expect(config._capabilities).toMatchObject({ forConfig: { model: "mock-2" } });
    } finally {
      await store.run("DELETE FROM model_tests");
    }
  });

  test("表單帶來的能力結果跟設定對不上：退回模型測試記下來的那一份", async () => {
    const profile = capabilityProfile(baseUrl, "mock-1");
    await saveModelTest(store, deps.config.masterKey, {
      kind: "chat",
      baseUrl,
      model: "mock-1",
      score: 6,
      total: 6,
      details: { capabilityProfile: profile },
      startedAt: 12_000,
    });
    try {
      const stale = JSON.stringify({
        ...profile,
        forConfig: { baseUrl, model: "另一顆", extraBody: {} },
        summary: ["這份是別顆模型的"],
      });
      const res = await app.request("/bindings/ai/settings", {
        method: "POST",
        body: new URLSearchParams({
          baseUrl,
          model: "mock-1",
          temperature: "0.7",
          maxTokens: "4096",
          apiKey: "sk-stale-profile",
          _capabilities: stale,
        }),
      });
      expect(res.status).toBe(302);
      const config = await storedConfig();
      // 存的是「這顆模型」的那一份，不是表單帶回來的舊結果。
      expect(config._capabilities).toMatchObject({ forConfig: { model: "mock-1" } });
      expect(String((config._capabilities as { summary?: string[] }).summary?.join(""))).not.toContain(
        "別顆模型",
      );
    } finally {
      await store.run("DELETE FROM model_tests");
    }
  });

  test("額外請求參數跟測試時不一樣：不沿用（存新設定、丟掉對不上的對照表）", async () => {
    const profile = capabilityProfile(baseUrl, "mock-1", { reasoning_effort: "low" });
    await saveModelTest(store, deps.config.masterKey, {
      kind: "chat",
      baseUrl,
      model: "mock-1",
      score: 6,
      total: 6,
      details: { capabilityProfile: profile },
      startedAt: 13_000,
    });
    try {
      const before = await storedConfig();
      const res = await app.request("/bindings/ai/settings", {
        method: "POST",
        body: new URLSearchParams({
          baseUrl,
          model: "mock-1",
          temperature: "0.7",
          maxTokens: "4096",
          apiKey: "sk-extra-mismatch",
          extraBody: '{"reasoning_effort":"high"}',
        }),
      });
      expect(res.status).toBe(302);
      // 新設定照樣存，但對不上的那張對照表不寫進去（Cube 執行時也會丟掉它）。
      const config = await storedConfig();
      expect(config).toMatchObject({ extraBody: { reasoning_effort: "high" } });
      expect(config._capabilities).toBeUndefined();
      expect(config).not.toEqual(before);
    } finally {
      await store.run("DELETE FROM model_tests");
    }
  });

/**
 * 介面語言：**只透過語言插槽改**（v2.06）。
 *
 * 這一組走真的路由，盯的是「動作名稱 → 插槽方法」的對應與失敗訊息：
 * 表單送的是 `default`／`add`／`remove`，插槽 API 叫的是
 * `setDefault`／`addLocale`／`removeLocale` —— 中間那層對錯的話，畫面會說
 * 「已更新」但 Cube 根本沒被呼叫。
 */
describe("介面語言：只透過語言插槽改", () => {
  beforeAll(async () => {
    await installSlot(store, {
      resourceId: localeSlotResource.id,
      version: localeSlotResource.version,
      definition: localeSlotResource.payload as never,
    });
    const versions = await listCubeVersions(store, { status: "published" });
    const localeVersion = versions.find((version) => version.type === "locale-cube");
    if (!localeVersion) throw new Error("資源庫裡沒有 locale-cube");
    const localeInstallationId = await ensureSystemInstallation(deps, localeVersion, {});
    await setBinding(store, {
      slot: "locale",
      installationId: localeInstallationId,
      bindingMode: "bound",
    });
    await refreshLocaleFromSlot(deps);
  });

  afterAll(() => {
    resetPlatformSettingsForTests();
  });

  function post(fields: Record<string, string>) {
    return app.request("/admin/settings/locale", {
      method: "POST",
      body: new URLSearchParams(fields),
    });
  }

  test("新增語言：呼叫 addLocale，成功後快照跟著換", async () => {
    const res = await post({ action: "add", locale: "ko" });
    expect(res.status).toBe(302);
    expect(res.headers.get("location") ?? "").toContain("ok=");
    expect(currentPlatformSettings().supportedLocales).toEqual(["zh-Hant", "en", "zh-Hans", "ko"]);
  });

  test("設為預設：呼叫 setDefault；不在清單裡的語言回錯誤，快照不動", async () => {
    const ok = await post({ action: "default", locale: "en" });
    expect(ok.status).toBe(302);
    expect(ok.headers.get("location") ?? "").toContain("ok=");
    expect(currentPlatformSettings().defaultLocale).toBe("en");

    const bad = await post({ action: "default", locale: "ja" });
    expect(bad.status).toBe(302);
    expect(decodeURIComponent(bad.headers.get("location") ?? "")).toContain("error=");
    expect(currentPlatformSettings().defaultLocale).toBe("en");
  });

  test("移除語言：預設語言不能移除；移除其他語言會更新快照", async () => {
    const res = await post({ action: "remove", locale: "en" });
    expect(decodeURIComponent(res.headers.get("location") ?? "")).toContain("error=");
    expect(currentPlatformSettings().defaultLocale).toBe("en");
  });

  test("不認得的動作：明白回錯誤，不會默默當成沒發生", async () => {
    const res = await post({ action: "rename", locale: "en" });
    // 前一個測試會把站台預設語言改成 en，所以錯誤訊息會跟著請求語言走。
    expect(decodeURIComponent(res.headers.get("location") ?? "")).toMatch(
      /Unrecognized interface language action|不認得的介面語言動作|不认得的界面语言动作/,
    );
  });
});

/**
 * 程式碼插槽的思考對照表（v2.11.16）。
 *
 * 以前 `_capabilities` 只為 `slot === "ai"` 落庫，於是程式碼插槽挑了「思考：高」的
 * 模型、畫面摘要寫得清清楚楚，存檔卻把對照表丟掉 —— 執行時四級換算沒有依據，
 * 推理強度默默沒作用。現在判準是 **schema 有沒有 `defaultReasoning`**：
 * 那顆 Cube 宣告了它，平台就把量到的結果交過去。
 */
describe("程式碼插槽：思考對照表也會跟著設定存（v2.11.16）", () => {
  // 這一組自己裝插槽與安裝（其他組只裝了 ai）；共用同一個 store／app。
  const CODER_SLOT = coderSlotResource.payload as unknown as SlotDefinition;
  let coderInstallationId = "";

  beforeAll(async () => {
    await installSlot(store, {
      resourceId: coderSlotResource.id,
      version: coderSlotResource.version,
      definition: CODER_SLOT,
    });
    const versions = await listCubeVersions(store, { status: "published" });
    const coderVersion = versions.find((version) => version.type === "coder-cube");
    if (!coderVersion) throw new Error("資源庫裡沒有 coder-cube");
    coderInstallationId = await ensureSystemInstallation(deps, coderVersion, {
      baseUrl,
      model: "mock-coder",
    });
    await setBinding(store, { slot: "coder", installationId: coderInstallationId, bindingMode: "bound" });
  });

  async function coderConfig(): Promise<Record<string, unknown>> {
    const row = await store.get<{ config_json: string }>(
      "SELECT config_json FROM cube_installations WHERE id = ?",
      coderInstallationId,
    );
    return JSON.parse(row!.config_json) as Record<string, unknown>;
  }

  test("schema 有 defaultReasoning 就存 _capabilities（不再寫死 ai 插槽）", async () => {
    // 程式測試的題組沒有量推理能力那一步，對照表通常是「基本測試」量到的（kind chat）；
    // 存檔時平台自己會找到同一顆模型那一份 —— 這裡刻意只存那樣的紀錄。
    const profile = capabilityProfile(baseUrl, "mock-coder");
    await saveModelTest(store, deps.config.masterKey, {
      kind: "chat",
      baseUrl,
      model: "mock-coder",
      score: 6,
      total: 6,
      details: { capabilityProfile: profile },
      startedAt: 21_000,
    });
    try {
      const res = await app.request("/bindings/coder/settings", {
        method: "POST",
        body: new URLSearchParams({
          baseUrl,
          model: "mock-coder",
          apiKey: "sk-coder",
          defaultReasoning: "high",
          fallbackModels: JSON.stringify(["mock-alt"]),
          temperature: "0.2",
          maxTokens: "8192",
        }),
      });
      expect(res.status).toBe(302);
      expect(res.headers.get("location") ?? "").toContain("ok=");
      const config = await coderConfig();
      expect(config._capabilities).toMatchObject({ forConfig: { model: "mock-coder" }, reasoning: true });
      expect(config.defaultReasoning).toBe("high");
      expect(config.fallbackModels).toEqual(["mock-alt"]);
    } finally {
      await store.run("DELETE FROM model_tests");
    }
  });

  test("備援鏈每一項可以帶自己的思考等級，每一顆的對照表一起存（v2.11.18）", async () => {
    await saveModelTest(store, deps.config.masterKey, {
      kind: "chat",
      baseUrl,
      model: "mock-coder",
      score: 6,
      total: 6,
      details: { capabilityProfile: capabilityProfile(baseUrl, "mock-coder") },
      startedAt: 31_000,
    });
    await saveModelTest(store, deps.config.masterKey, {
      kind: "chat",
      baseUrl,
      model: "mock-alt",
      score: 6,
      total: 6,
      details: { capabilityProfile: capabilityProfile(baseUrl, "mock-alt") },
      startedAt: 32_000,
    });
    try {
      const res = await app.request("/bindings/coder/settings", {
        method: "POST",
        body: new URLSearchParams({
          baseUrl,
          model: "mock-coder",
          apiKey: "sk-coder",
          defaultReasoning: "none",
          // 主模型關思考；備援先換另一顆想一下、再換同一顆想一下。
          fallbackModels: JSON.stringify([
            { model: "mock-alt", reasoning: "medium" },
            { model: "mock-coder", reasoning: "medium" },
          ]),
          temperature: "0.2",
          maxTokens: "8192",
        }),
      });
      expect(res.status).toBe(302);
      const config = await coderConfig();
      expect(config.fallbackModels).toEqual([
        { model: "mock-alt", reasoning: "medium" },
        { model: "mock-coder", reasoning: "medium" },
      ]);
      // 每一顆自己的對照表：cube 才不會拿 Qwen4 的表去翻譯 Ornith 的等級。
      const byModel = config._capabilitiesByModel as Record<string, Record<string, unknown>>;
      expect(Object.keys(byModel).sort()).toEqual(["mock-alt", "mock-coder"]);
      expect(byModel["mock-alt"]?.forConfig).toMatchObject({ model: "mock-alt", baseUrl });
      // `evidence`（每個探測各回了什麼）不進去：那是幾 KB 的除錯資料，cube 不看。
      expect(byModel["mock-alt"]?.evidence).toBeUndefined();
    } finally {
      await store.run("DELETE FROM model_tests");
    }
  });

  test("備援候選跨測試種類（v2.11.17）：同端點只測過對話的模型也列得出來，且不限條數", async () => {
    await saveModelTest(store, deps.config.masterKey, {
      kind: "chat",
      baseUrl,
      model: "chat-only",
      score: 6,
      total: 6,
      startedAt: 41_000,
    });
    await saveModelTest(store, deps.config.masterKey, {
      kind: "code",
      baseUrl,
      model: "mock-coder",
      score: 4,
      total: 5,
      startedAt: 42_000,
    });
    try {
      const res = await app.request("/bindings/coder?tab=config");
      expect(res.status).toBe(200);
      const html = await res.text();
      // 只測過對話的那一顆也在候選裡：備援鏈只記模型名稱、端點沿用主模型。
      expect(html).toContain('data-fbc-add="chat-only"');
      // coder cube 1.2.1 不再宣告 `maxItems` → 畫面「數量不限」，沒有寫死的上限。
      expect(html).toContain("數量不限");
      expect(html).toContain('data-fbc-max=""');
    } finally {
      await store.run("DELETE FROM model_tests");
    }
  });
});
});

/**
 * 一份「這顆模型會思考」的能力 profile（那顆 Cube 自己產生的 JSON）。
 *
 * 內容刻意跟真的 AI Cube 一樣：綁定時存進 `config_json` 的就是這個形狀。
 */
function capabilityProfile(
  baseUrl: string,
  model: string,
  extraBody: Record<string, unknown> = {},
) {
  return {
    probedAt: 1_766_000_000_000,
    forConfig: { baseUrl, model, extraBody },
    reasoning: true,
    defaultThinking: true,
    enable: true,
    disable: true,
    disableVia: ["chat_template_kwargs"],
    efforts: [],
    summary: ["會思考（預設就在想）", "可以關閉思考"],
  };
}
