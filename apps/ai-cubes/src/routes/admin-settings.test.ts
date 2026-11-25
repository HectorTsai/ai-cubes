/**
 * 「設定存好了，插槽卻還是待設定」的回歸測試。
 *
 * 這組測試走的是真的路由（同一支 `adminRoutes`），因為壞掉的地方就是路由：
 *
 * 1. 「測試設定」把整頁重畫一次，而金鑰欄平常一律是空的（已存的值不回顯）——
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
import { adminRoutes } from "./admin";
import { bindSystemSlot, seedSystemWorkspace } from "../services/test-support";

/** 專案根目錄；官方 cubes 在 `cubes/official`。檔案位於 apps/ai-cubes/src/routes。 */
const PROJECT_ROOT = join(import.meta.dir, "../../../..");

const USER: SessionUser = {
  id: "usr_settings_test",
  email: "settings@example.com",
  displayName: "測試管理員",
  role: "system_admin",
  status: "active",
  workspaceId: null,
  workspaceSlug: null,
};

/** `sys_slots` 裡「已安裝的 ai 插槽」長什麼樣子（正式流程由市集安裝）。 */
const AI_SLOT: SlotDefinition = {
  key: "ai",
  name: "人工智慧插槽",
  nameEn: "ai-slot",
  hint: "語言模型的呼叫端點與金鑰。",
  cubeType: "ai-cube",
  core: true,
  inheritable: true,
  place: "head",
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
        return Response.json({ data: [{ id: "mock-1" }] });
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
    deps = {
      store,
      config: {
        port: 0,
        hostname: "127.0.0.1",
        publicUrl: "http://localhost:7000",
        internalPort: 0,
        nodeId: "test",
        paths,
        masterKey,
        apiKeyPepper: deriveSubkey(masterKey, "api-key-pepper"),
        masterKeyFile: paths.masterKeyFile,
      } as AppConfig,
    };

    await seedSystemWorkspace(store);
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
    await bindSystemSlot(store, {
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

  async function storedApiKey(): Promise<string | null> {
    const secret = await getInstallationSecret(store, installationId, "OPENAI_API_KEY");
    return secret ? decryptSecret(secret.valueEnc, deps.config.masterKey) : null;
  }

  /** 這個 installation 現在存下來的設定（`config_json`）。 */
  async function storedConfig(): Promise<Record<string, unknown>> {
    const row = await store.get<{ config_json: string }>(
      "SELECT config_json FROM sys_cube_installations WHERE id = ?",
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

  test("存檔會把表單上的金鑰寫進 sys_secrets（畫面說存好＝真的存好）", async () => {
    const res = await app.request("/bindings/ai/settings", {
      method: "POST",
      body: new URLSearchParams({
        baseUrl,
        model: "mock-1",
        temperature: "0.5",
        maxTokens: "2048",
        apiKey: "sk-saved-for-real",
      }),
    });
    expect(res.status).toBe(302);
    expect(res.headers.get("location") ?? "").toContain("ok=");
    expect(await storedApiKey()).toBe("sk-saved-for-real");
    // 設定也要一起更新（只存金鑰不存端點等於存半套）。
    const config = (await deps.store.get<{ config_json: string }>(
      "SELECT config_json FROM sys_cube_installations WHERE id = ?",
      installationId,
    ))!.config_json;
    expect(JSON.parse(config)).toMatchObject({ baseUrl, model: "mock-1", temperature: 0.5 });
  });

  test("沒有金鑰就存檔：不可以回「設定已儲存」，要說插槽會一直是待設定", async () => {
    await store.run("DELETE FROM sys_secrets WHERE owner_id = ?", installationId);
    expect(await storedApiKey()).toBeNull();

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
    expect(html).toContain("alert-warning");
    expect(html).toContain("還沒有 API Key");
    expect(html).toContain("待設定");
    expect(await storedApiKey()).toBeNull();
    // 端點與模型仍然存進去（只缺金鑰，不該把整份設定丟掉）。
    const config = (await deps.store.get<{ config_json: string }>(
      "SELECT config_json FROM sys_cube_installations WHERE id = ?",
      installationId,
    ))!.config_json;
    expect(JSON.parse(config)).toMatchObject({ baseUrl, model: "mock-1" });
  });

  test("存檔會把「額外請求參數」存成物件（不是一坨字串）", async () => {
    const res = await app.request("/bindings/ai/settings", {
      method: "POST",
      body: new URLSearchParams({
        baseUrl,
        model: "mock-1",
        temperature: "0.7",
        maxTokens: "4096",
        apiKey: "sk-extra",
        extraBody: '{"chat_template_kwargs":{"enable_thinking":false}}',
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

  test("把平台自己帶的欄位寫進額外參數會被擋（寫了也不會生效）", async () => {
    const res = await app.request("/bindings/ai/settings", {
      method: "POST",
      body: new URLSearchParams({
        baseUrl,
        model: "mock-1",
        temperature: "0.7",
        maxTokens: "4096",
        apiKey: "",
        extraBody: '{"temperature":0.1}',
      }),
    });
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("temperature");
    expect(html).toContain("不會生效");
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
});
