/**
 * `/model-tests` 的路由契約：頁面、跑一步、抓模型清單、存結果、刪紀錄。
 *
 * 這裡刻意**不**接真的模型端點：跑一步的成敗屬於 cube 的事（`runAiTestStep`
 * 有自己的測試）。這支要釘住的是平台自己的部分：
 *
 * 1. 沒登入就看得到嗎？（不行）
 * 2. 沒有可執行的 Cube 時，錯誤訊息有沒有說「要裝哪一顆」？
 * 3. 存進去的分數與判定是不是**伺服器算的**（前端送什麼都不影響門檻）？
 * 4. 刪掉的那一列真的不見了嗎？
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  createInstallation,
  createSession,
  createUser,
  deriveSubkey,
  ensureDirs,
  getMasterKey,
  markSetupCompleted,
  openStore,
  resolvePaths,
} from "@aicubes/kernel";
import type { PlatformStore } from "@aicubes/kernel";
import type { AppConfig, Deps } from "../config";
import { createApp } from "../app";
import { bindSlot, testDeps } from "../services/test-support";
import { bindingModelChoices, deleteModelTest, listModelTests, modelProfiles } from "../services/model-tests";
import { PROFILE_PAGE_SIZE } from "../views/model-test";
import { visibleHtml } from "../views/test-helpers";

let root = "";
let store: PlatformStore;
let deps: Deps;
let app: ReturnType<typeof createApp>;
let ownerCookie = "";

const BASE = "http://dui-ai:13305/v1";

function saveBody(overrides: Record<string, unknown> = {}) {
  return JSON.stringify({
    kind: "chat",
    baseUrl: `${BASE}/`,
    apiKey: "sk-test",
    model: "Qwen3.6-35B-A3B-GGUF",
    steps: [
      { step: "first-token", ok: true, firstTokenMs: 6_200, thinking: true },
      { step: "throughput", ok: true, tokensPerSecond: 57.5, completionTokens: 376 },
      {
        step: "quality",
        ok: true,
        quality: { score: 5, total: 6, items: [{ id: "math", label: "多步算術", ok: true }] },
      },
    ],
    ...overrides,
  });
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "aicubes-model-tests-"));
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

function get(path: string, cookie?: string) {
  return app.request(path, { headers: cookie ? { cookie } : {} });
}

function postJson(path: string, body: string, cookie = ownerCookie) {
  return app.request(path, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body,
  });
}

describe("模型測試頁", () => {
  test("沒登入：401（不是先畫一個空頁）", async () => {
    const res = await get("/model-tests");
    expect(res.status).toBe(401);
  });

  test("擁有者：頁面畫得出來，而且沒有可執行的 Cube 時說明要裝哪一顆", async () => {
    const res = await get("/model-tests", ownerCookie);
    expect(res.status).toBe(200);
    const html = visibleHtml(await res.text());
    expect(html).toContain("模型測試");
    expect(html).toContain("data-mt-suite-group");
    // 這個庫什麼 Cube 都沒裝：除了「上下文測試」（設計說明）之外都不能跑，畫面要說「先到 Cube 資源庫安裝」。
    expect(html).toContain("先到「Cube 資源庫」安裝對應的官方 Cube");
    // 「代理測試」跟其他鈕一樣要有一顆 ai 插槽的 Cube 才能跑：沒裝時是停用 + 說明。
    expect(html).toContain("「代理測試」");
  });
});

describe("存結果：判定由伺服器算", () => {
  test("5/6 的 chat 結果存成「適合」，端點正規化、金鑰只存加密後的值", async () => {
    const res = await postJson("/model-tests/save", saveBody());
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; record: { id: string; verdict: string; baseUrl: string; score: number; hasApiKey: boolean } };
    expect(body.ok).toBe(true);
    expect(body.record.verdict).toBe("good");
    expect(body.record.score).toBe(5);
    // 尾斜線被去掉：同一顆模型不會變成兩顆。
    expect(body.record.baseUrl).toBe(BASE);
    expect(body.record.hasApiKey).toBe(true);
    // 回應裡不可以出現金鑰本體。
    expect(JSON.stringify(body)).not.toContain("sk-test");

    const rows = await listModelTests(store, {});
    expect(rows).toHaveLength(1);
    // 存的是加密後的密文，不是明文。
    const raw = await store.get<{ api_key_enc: string }>("SELECT api_key_enc FROM model_tests");
    expect(raw?.api_key_enc ?? "").not.toContain("sk-test");
    expect(raw?.api_key_enc ?? "").toContain("v1:");
  });

  test("agent 那一步：4 題過 2 題＝普通；旗標是 fit_agent", async () => {
    const res = await postJson(
      "/model-tests/save",
      JSON.stringify({
        kind: "agent",
        baseUrl: BASE,
        model: "Qwen3.6-35B-A3B-GGUF",
        steps: [
          {
            step: "agent",
            ok: true,
            quality: { score: 2, total: 4, items: [] },
          },
        ],
      }),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { record: { verdict: string; fit: { agent: boolean | null } } };
    expect(body.record.verdict).toBe("fair");
    // fair 也算「可以當 agent」，只是有缺口。
    expect(body.record.fit.agent).toBe(true);
  });

  test("代理測試：suite=agent 存得下來，8 題的分數、fit_agent、能力與 suite 都記對", async () => {
    const res = await postJson(
      "/model-tests/save",
      JSON.stringify({
        kind: "agent",
        suite: "agent",
        baseUrl: BASE,
        model: "agent-full",
        steps: [
          {
            step: "agent",
            ok: true,
            quality: {
              score: 4,
              total: 4,
              items: [
                { id: "agent-tool-args", label: "工具參數", ok: true },
                { id: "agent-tool-chain", label: "多步串接", ok: true },
                { id: "agent-tool-result", label: "讀工具結果", ok: true },
                { id: "agent-structured", label: "結構化輸出", ok: true },
              ],
            },
          },
          {
            step: "agent-deep",
            ok: true,
            quality: {
              score: 4,
              total: 4,
              items: [
                { id: "agent-tool-filter", label: "過濾與彙總", ok: true },
                { id: "agent-tool-switch", label: "換工具", ok: true },
                { id: "agent-tool-error", label: "錯誤恢復", ok: true },
                { id: "agent-instruction", label: "指令格式", ok: true },
              ],
            },
          },
        ],
      }),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      record: {
        score: number;
        total: number;
        verdict: string;
        fit: { agent: boolean | null };
        capabilities: Record<string, string>;
        details: { suite?: string };
      };
    };
    expect(body.record.score).toBe(8);
    expect(body.record.total).toBe(8);
    // 跑過深入題就用完整門檻（8/8 才是適合）：4 題那一組的門檻不能拿來判 8 題。
    expect(body.record.verdict).toBe("good");
    expect(body.record.fit.agent).toBe(true);
    expect(body.record.capabilities.tools).toBe("ok");
    expect(body.record.capabilities.format).toBe("ok");
    expect(body.record.capabilities.instruction).toBe("ok");
    // 歷史與畫像要知道是「代理測試」跑的（不是綁定頁對話框寫進來的）。
    expect(body.record.details.suite).toBe("agent");
  });

  test("程式測試：suite=code 存得下來，5 題的分數、fit_code、能力與 suite 都記對", async () => {
    const ids: string[] = [];
    try {
      const res = await postJson(
        "/model-tests/save",
        JSON.stringify({
          kind: "code",
          suite: "code",
          baseUrl: BASE,
          model: "code-full",
          steps: [
            {
              step: "code:reverse",
              ok: true,
              quality: { score: 1, total: 1, items: [{ id: "reverse", label: "字串反轉", ok: true }] },
            },
            {
              step: "code:balanced",
              ok: true,
              quality: { score: 1, total: 1, items: [{ id: "balanced", label: "括號配對", ok: true }] },
            },
            {
              step: "code:fix",
              ok: true,
              quality: { score: 1, total: 1, items: [{ id: "fix", label: "修 bug", ok: true }] },
            },
            {
              step: "code:debug",
              ok: true,
              quality: {
                score: 1,
                total: 1,
                items: [{ id: "debug", label: "除錯（三支函式）", ok: true }],
              },
            },
            {
              step: "code:duration",
              ok: true,
              quality: { score: 1, total: 1, items: [{ id: "duration", label: "時間解析", ok: true }] },
            },
          ],
        }),
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        record: {
          id: string;
          kind: string;
          score: number;
          total: number;
          verdict: string;
          fit: { code: boolean | null };
          capabilities: Record<string, string>;
          details: { suite?: string };
        };
      };
      ids.push(body.record.id);
      expect(body.record.kind).toBe("code");
      expect(body.record.score).toBe(5);
      expect(body.record.total).toBe(5);
      expect(body.record.verdict).toBe("good");
      expect(body.record.fit.code).toBe(true);
      expect(body.record.capabilities.code).toBe("ok");
      expect(body.record.details.suite).toBe("code");
    } finally {
      for (const id of ids) if (id) await deleteModelTest(store, id);
    }
  });

  test("程式測試只跑一題：分數留著，但整顆模型不判（total < 5 是能力，不是結論）", async () => {
    const ids: string[] = [];
    try {
      const res = await postJson(
        "/model-tests/save",
        JSON.stringify({
          kind: "code",
          baseUrl: BASE,
          model: "code-one",
          steps: [
            {
              step: "code:fix",
              ok: true,
              quality: { score: 1, total: 1, items: [{ id: "fix", label: "修 bug", ok: true }] },
            },
          ],
        }),
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        record: { id: string; verdict: string; fit: { code: boolean | null } };
        verdictNote: string;
      };
      ids.push(body.record.id);
      expect(body.record.verdict).toBe("unknown");
      expect(body.record.fit.code).toBeNull();
      expect(body.verdictNote).toContain("5 題");
    } finally {
      for (const id of ids) await deleteModelTest(store, id);
    }
  });

  test("思考等級跟著那一列存：畫像才分得出關／低／中／高（沒帶＝中）", async () => {
    const saved: string[] = [];
    try {
      const high = await postJson(
        "/model-tests/save",
        saveBody({ model: "level-high", reasoning: "high" }),
      );
      expect(high.status).toBe(200);
      const highBody = (await high.json()) as { record: { id: string; reasoning: string } };
      saved.push(highBody.record.id);
      expect(highBody.record.reasoning).toBe("high");
      const storedHigh = await listModelTests(store, { model: "level-high" });
      expect(storedHigh[0]?.reasoning).toBe("high");

      const plain = await postJson(
        "/model-tests/save",
        saveBody({ model: "level-default" }),
      );
      expect(plain.status).toBe(200);
      const plainBody = (await plain.json()) as { record: { id: string; reasoning: string } };
      saved.push(plainBody.record.id);
      // 不帶（舊前端、舊腳本）＝medium：那是 Cube 的預設，跟舊行為一致。
      expect(plainBody.record.reasoning).toBe("medium");
    } finally {
      // 後面的分頁測試用「實際筆數」算頁碼，這裡不留紀錄才不會改變它的起點。
      for (const id of saved) await deleteModelTest(store, id);
    }
  });

  test("量到不思考的模型：不管前端送哪一級，紀錄一律記「關」（四級送出的參數一樣）", async () => {
    // Qwen3-Next 就是這樣：卡片寫「不思考」，卻因為點卡片時表單停在「中」而記成
    // 一筆「中」。那一級對它沒有意義 —— 伺服器收斂成「關」，前端與舊腳本都擋不住。
    const profile = {
      reasoning: false,
      evidence: { levels: { low: { ok: true, thinking: false } } },
      forConfig: { baseUrl: BASE, model: "plain-model", extraBody: {} },
    };
    const saved: string[] = [];
    try {
      const first = await postJson(
        "/model-tests/save",
        JSON.stringify({
          kind: "chat",
          baseUrl: BASE,
          model: "plain-model",
          reasoning: "medium",
          steps: [
            { step: "capabilities", ok: true, profile },
            { step: "quality", ok: true, quality: { score: 1, total: 1, items: [{ id: "math", label: "多步算術", ok: true }] } },
          ],
        }),
      );
      expect(first.status).toBe(200);
      const firstBody = (await first.json()) as { record: { id: string; reasoning: string } };
      saved.push(firstBody.record.id);
      // 這一輪的 profile 說「不思考」：送中，記成關。
      expect(firstBody.record.reasoning).toBe("none");

      // 換一輪（進階測試沒有 capabilities 那一步）：退回這顆模型上次留下的 profile，
      // 一樣記成關，不會因為沒帶 profile 就寫回「高」。
      const second = await postJson(
        "/model-tests/save",
        JSON.stringify({
          kind: "chat",
          baseUrl: BASE,
          model: "plain-model",
          reasoning: "high",
          steps: [
            { step: "quality", ok: true, quality: { score: 2, total: 2, items: [{ id: "math", label: "多步算術", ok: true }] } },
          ],
        }),
      );
      expect(second.status).toBe(200);
      const secondBody = (await second.json()) as { record: { id: string; reasoning: string } };
      saved.push(secondBody.record.id);
      expect(secondBody.record.reasoning).toBe("none");
    } finally {
      for (const id of saved) await deleteModelTest(store, id);
    }
  });

  test("前端送壞的分數也改不了判定（分數是從步驟重算的）", async () => {
    const res = await postJson(
      "/model-tests/save",
      JSON.stringify({
        kind: "chat",
        baseUrl: BASE,
        model: "fake-score",
        // 假的分數：伺服器不看這個。
        score: 11,
        total: 11,
        verdict: "good",
        steps: [{ step: "quality", ok: true, quality: { score: 1, total: 6, items: [] } }],
      }),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { record: { score: number; total: number; verdict: string } };
    expect(body.record.score).toBe(1);
    expect(body.record.total).toBe(6);
    expect(body.record.verdict).toBe("poor");
  });

  test("看圖結果也是伺服器從步驟算的：前端填的 vision 不算數", async () => {
    // 前端說「看得懂圖」，但步驟結果裡根本沒有看圖題 → 記成「沒量到」。
    const forged = await postJson(
      "/model-tests/save",
      saveBody({ model: "vision-forged", vision: "ok" }),
    );
    expect(forged.status).toBe(200);
    const forgedBody = (await forged.json()) as { record: { vision: string | null } };
    expect(forgedBody.record.vision).toBeNull();

    // 步驟結果裡有看圖題的狀態 → 伺服器記下來，而且不是用前端送的值。
    const real = await postJson(
      "/model-tests/save",
      JSON.stringify({
        kind: "chat",
        baseUrl: BASE,
        model: "vision-real",
        vision: "ok",
        steps: [
          {
            step: "quality",
            ok: true,
            quality: {
              score: 5,
              total: 6,
              items: [{ id: "vision", label: "看圖", ok: false, error: "HTTP 500 image input is not supported" }],
              vision: { state: "unsupported", error: "HTTP 500 image input is not supported" },
            },
          },
        ],
      }),
    );
    expect(real.status).toBe(200);
    const realBody = (await real.json()) as { record: { vision: string | null } };
    // 端點不收圖：照實記成「看不懂」（0），不是第三種狀態。
    expect(realBody.record.vision).toBe("wrong");

    // 存進 DB 的那一列也一樣（畫面重整後查到的就是這個）。
    const stored = await listModelTests(store, { model: "vision-real" });
    expect(stored[0]?.vision).toBe("wrong");
  });

  test("能力也是伺服器從步驟算的：前端送 capabilities 不算數", async () => {
    const res = await postJson(
      "/model-tests/save",
      JSON.stringify({
        kind: "chat",
        baseUrl: BASE,
        model: "capabilities-forged",
        // 前端說「每一項都會」：伺服器不看這個。
        capabilities: { math: "ok", logic: "ok", vision: "ok" },
        steps: [
          {
            step: "quality",
            ok: true,
            quality: {
              score: 1,
              total: 6,
              items: [
                { id: "math", label: "多步算術", ok: true },
                { id: "logic", label: "邏輯", ok: false },
              ],
            },
          },
        ],
      }),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { record: { capabilities: Record<string, string> } };
    expect(body.record.capabilities).toEqual({ math: "ok", logic: "fail" });

    const stored = await listModelTests(store, { model: "capabilities-forged" });
    expect(stored[0]?.capabilities).toEqual({ math: "ok", logic: "fail" });
  });

  test("推理能力那一份 profile 也存進 details_json：綁定時才不必再測（v2.01.18）", async () => {
    const profile = {
      probedAt: 1_766_000_000_000,
      forConfig: { baseUrl: BASE, model: "profile-carrier", extraBody: {} },
      reasoning: true,
      defaultThinking: true,
      enable: true,
      disable: false,
      efforts: [],
      summary: ["會思考（預設就在想）"],
    };
    const res = await postJson(
      "/model-tests/save",
      JSON.stringify({
        kind: "chat",
        baseUrl: BASE,
        model: "profile-carrier",
        steps: [
          { step: "capabilities", ok: true, profile },
          {
            step: "quality",
            ok: true,
            quality: { score: 5, total: 6, items: [{ id: "math", label: "多步算術", ok: true }] },
          },
        ],
      }),
    );
    expect(res.status).toBe(200);
    const stored = await listModelTests(store, { model: "profile-carrier" });
    // 原樣留著（那是 Cube 自己產生的 JSON，平台不認識內容）—— 設定頁挑到這顆
    // 模型時就是拿它當 `_capabilities`，不必再按一次測試。
    expect(stored[0]?.details.capabilityProfile).toMatchObject({
      forConfig: { model: "profile-carrier" },
      reasoning: true,
    });
    const [choice] = await bindingModelChoices(store, "chat").then((rows) =>
      rows.filter((row) => row.model === "profile-carrier"),
    );
    expect(choice?.capability?.forConfig).toMatchObject({ model: "profile-carrier" });
  });

  test("單題測試：只寫能力，不翻掉整顆模型的判定（也不記成「不適合」）", async () => {
    const res = await postJson(
      "/model-tests/save",
      JSON.stringify({
        kind: "chat",
        suite: "math",
        baseUrl: BASE,
        model: "single-question",
        steps: [
          {
            step: "quality:math",
            ok: true,
            quality: { score: 1, total: 1, items: [{ id: "math", label: "多步算術", ok: true }] },
          },
        ],
      }),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      record: { verdict: string; capabilities: Record<string, string>; details: { suite?: string } };
    };
    // 1 題不足以判「這顆模型行不行」：判定是 unknown（不是 poor），但能力照記。
    expect(body.record.verdict).toBe("unknown");
    expect(body.record.capabilities.math).toBe("ok");
    // 歷史／畫像要知道是哪一顆測試鈕跑的（算數測試也存成 chat）。
    expect(body.record.details.suite).toBe("math");
  });

  test("suite 與 kind 對不上：400（不要存成另一種結論）", async () => {
    const res = await postJson(
      "/model-tests/save",
      JSON.stringify({
        kind: "chat",
        suite: "embedding",
        baseUrl: BASE,
        model: "mismatch",
        steps: [{ step: "quality:math", ok: true, quality: { score: 1, total: 1, items: [] } }],
      }),
    );
    expect(res.status).toBe(400);
    const body = (await res.json()) as { message: string };
    expect(body.message).toContain("不能存成");
  });

  test("沒有步驟結果：400（不要存一列什麼都沒有的紀錄）", async () => {
    const res = await postJson("/model-tests/save", JSON.stringify({ kind: "chat", model: "m" }));
    expect(res.status).toBe(400);
    const body = (await res.json()) as { message: string };
    expect(body.message).toContain("沒有步驟結果");
  });

  test("不認得的 kind：400 並列出可接受的種類", async () => {
    const res = await postJson("/model-tests/save", JSON.stringify({ kind: "nope", model: "m", steps: [] }));
    expect(res.status).toBe(400);
    const body = (await res.json()) as { message: string };
    expect(body.message).toContain("不認得的測試種類");
  });
});

describe("表單記在 cookie：端點、金鑰、模型名", () => {
  /** 從 Set-Cookie 取「名稱=值」那一小段（後面接回 Cookie 標頭用）。 */
  function cookiePair(res: Response, name: string): string {
    const header = res.headers.get("set-cookie") ?? "";
    const match = new RegExp(`(?:^|, )${name}=[^;]*`).exec(header);
    return match ? match[0] : "";
  }

  /** 只看表單上的思考選單（畫像卡片也有同名的 option，整頁搜尋會抓到別人的）。 */
  function formReasoningSelect(html: string): string {
    const start = html.indexOf("data-mt-reasoning");
    expect(start).toBeGreaterThan(-1);
    return html.slice(start, html.indexOf("</select>", start));
  }

  test("存一輪之後：端點與模型名回到表單，金鑰只給後四碼（明文不進 cookie）", async () => {
    const res = await postJson(
      "/model-tests/save",
      JSON.stringify({
        kind: "chat",
        baseUrl: "http://form.example/v1/",
        apiKey: "sk-form-secret-9f3a",
        model: "form-model",
        steps: [{ step: "quality", ok: true, quality: { score: 1, total: 1, items: [] } }],
      }),
    );
    expect(res.status).toBe(200);
    const pair = cookiePair(res, "mt_form");
    expect(pair).not.toBe("");
    // 加密後才進 cookie：明文金鑰不該出現在標頭裡。
    expect(res.headers.get("set-cookie") ?? "").not.toContain("sk-form-secret-9f3a");

    const pageRes = await get("/model-tests", `${ownerCookie}; ${pair}`);
    const html = visibleHtml(await pageRes.text());
    // 重新整理不用重打：端點與模型名都在表單裡。
    expect(html).toContain('value="http://form.example/v1"');
    expect(html).toContain('value="form-model"');
    // 金鑰不回顯，只給後四碼當提示。
    expect(html).toContain("…9f3a");
    expect(html).not.toContain("sk-form-secret-9f3a");
  });

  test("還沒按測試就重新整理：欄位一改就記住（remember 端點）", async () => {
    const before = (await listModelTests(store, {})).length;
    const res = await postJson(
      "/model-tests/remember",
      JSON.stringify({ baseUrl: "http://typed.example/v1", apiKey: "sk-typed-8a7b", model: "typed-model" }),
    );
    expect(res.status).toBe(200);
    const setCookie = res.headers.get("set-cookie") ?? "";
    // 只記表單、不寫紀錄：測試清單不該多一列。
    expect((await listModelTests(store, {})).length).toBe(before);
    // 金鑰加密後才進 cookie。
    expect(setCookie).toContain("mt_form=");
    expect(setCookie).not.toContain("sk-typed-8a7b");

    const pair = cookiePair(res, "mt_form");
    const pageRes = await get("/model-tests", `${ownerCookie}; ${pair}`);
    const html = visibleHtml(await pageRes.text());
    expect(html).toContain('value="http://typed.example/v1"');
    expect(html).toContain('value="typed-model"');
    expect(html).toContain("…8a7b");
  });

  test("思考級也記住：選「關」之後重新整理，表單還是停在「關」（不是默默跳回中）", async () => {
    // 這個 bug 長這樣：跑完一輪按「關閉」整頁重載，表單由伺服器重畫，思考
    // 只能填預設「中」——使用者以為還停在關，接著按代理測試就真的記成中。
    const res = await postJson(
      "/model-tests/remember",
      JSON.stringify({
        baseUrl: "http://reasoning.example/v1",
        apiKey: "sk-reasoning-4242",
        model: "reasoning-model",
        reasoning: "none",
      }),
    );
    expect(res.status).toBe(200);
    const pair = cookiePair(res, "mt_form");
    const pageRes = await get("/model-tests", `${ownerCookie}; ${pair}`);
    const html = visibleHtml(await pageRes.text());
    // 四級模型的「關」是選單裡真的選著的那一項。
    const select = formReasoningSelect(html);
    expect(select).toContain('<option value="none" selected>');
    expect(select).not.toContain('<option value="medium" selected>');
  });

  test("重跑一輪（save 有帶思考級）：cookie 的思考級跟著更新", async () => {
    const res = await postJson(
      "/model-tests/save",
      saveBody({ baseUrl: "http://reasoning.example/v1", model: "saved-model", reasoning: "high" }),
    );
    expect(res.status).toBe(200);
    const pair = cookiePair(res, "mt_form");
    const pageRes = await get("/model-tests", `${ownerCookie}; ${pair}`);
    const html = visibleHtml(await pageRes.text());
    expect(formReasoningSelect(html)).toContain('<option value="high" selected>');
  });

  test("沒帶（或空字串）思考級的請求：不會把記住的「關」洗回中", async () => {
    const first = await postJson(
      "/model-tests/remember",
      JSON.stringify({ baseUrl: "http://keep.example/v1", model: "keep-model", reasoning: "none" }),
    );
    const pair = cookiePair(first, "mt_form");
    // 舊前端根本沒有這個欄位；新前端在選單壞掉時可能送空字串。兩者都只能沿用，
    // 不能拿 `normalizeReasoningLevel()` 的預設「中」蓋掉使用者真的選過的級。
    for (const body of [
      { baseUrl: "http://keep.example/v1", model: "keep-model" },
      { baseUrl: "http://keep.example/v1", model: "keep-model", reasoning: "" },
    ]) {
      const second = await postJson("/model-tests/remember", JSON.stringify(body), `${ownerCookie}; ${pair}`);
      expect(second.status).toBe(200);
      const pageRes = await get("/model-tests", `${ownerCookie}; ${cookiePair(second, "mt_form")}`);
      const html = visibleHtml(await pageRes.text());
      expect(formReasoningSelect(html)).toContain('<option value="none" selected>');
    }
  });

  test("remember：沒登入不能寫（401）", async () => {
    const res = await app.request("/model-tests/remember", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ baseUrl: "http://x/v1", apiKey: "sk-x" }),
    });
    expect(res.status).toBe(401);
  });

  test("換端點又沒填新金鑰：舊金鑰不會跟著過去", async () => {
    // 先讓 cookie 記住 A 端點的金鑰。
    const first = await postJson(
      "/model-tests/save",
      JSON.stringify({
        kind: "chat",
        baseUrl: "http://a.example/v1",
        apiKey: "sk-a-secret-1111",
        model: "m-a",
        steps: [{ step: "quality", ok: true, quality: { score: 1, total: 1, items: [] } }],
      }),
    );
    const pairA = cookiePair(first, "mt_form");
    // 換到 B 端點、金鑰留空：不能把 A 的金鑰帶去 B（錯誤會變成「金鑰無效」，查錯方向）。
    const second = await postJson(
      "/model-tests/save",
      JSON.stringify({
        kind: "chat",
        baseUrl: "http://b.example/v1",
        model: "m-b",
        steps: [{ step: "quality", ok: true, quality: { score: 1, total: 1, items: [] } }],
      }),
    );
    const pairB = cookiePair(second, "mt_form");
    expect(pairB).not.toBe("");
    const pageRes = await get("/model-tests", `${ownerCookie}; ${pairB}`);
    const html = visibleHtml(await pageRes.text());
    expect(html).toContain('value="http://b.example/v1"');
    // 沒有記住的金鑰：不要顯示「已記住」的提示。
    expect(html).not.toContain("已記住（…1111）");
    expect(pairA.startsWith("mt_form=")).toBe(true);
  });
});

describe("跑一步與抓清單：沒有 Cube 時講清楚", () => {
  test("run：沒有 AI Cube 就回 400，並說要裝哪一個插槽的 Cube", async () => {
    const res = await postJson(
      "/model-tests/run",
      JSON.stringify({ kind: "chat", step: "warmup", baseUrl: BASE, model: "m" }),
    );
    expect(res.status).toBe(400);
    const body = (await res.json()) as { message: string };
    expect(body.message).toContain("找不到可以執行");
    expect(body.message).toContain("ai 插槽");
  });

  test("run：單題步驟（quality:math）是合法步驟，不會被當成亂送", async () => {
    const res = await postJson(
      "/model-tests/run",
      JSON.stringify({ kind: "chat", step: "quality:math", baseUrl: BASE, model: "m" }),
    );
    expect(res.status).toBe(400);
    const body = (await res.json()) as { message: string };
    // 走到「找不到 Cube」那一關，不是「沒有這個步驟」。
    expect(body.message).toContain("找不到可以執行");
    expect(body.message).not.toContain("沒有這個步驟");
  });

  test("run：不認得的步驟回 400（不要送給 cube）", async () => {
    const res = await postJson(
      "/model-tests/run",
      JSON.stringify({ kind: "chat", step: "nope", baseUrl: BASE, model: "m" }),
    );
    expect(res.status).toBe(400);
    const body = (await res.json()) as { message: string };
    expect(body.message).toContain("沒有這個步驟");
  });

  test("run：code:reverse 是合法步驟（「程式測試」送的就是它）", async () => {
    const res = await postJson(
      "/model-tests/run",
      JSON.stringify({ kind: "code", step: "code:reverse", baseUrl: BASE, model: "m" }),
    );
    expect(res.status).toBe(400);
    const body = (await res.json()) as { message: string };
    // 走到「找不到 Cube」那一關，不是被「沒有這個步驟」擋掉。
    expect(body.message).toContain("找不到可以執行");
    expect(body.message).not.toContain("沒有這個步驟");
  });

  test("run：agent 步驟是合法步驟（這一頁的「代理測試」送的就是它）", async () => {
    const res = await postJson(
      "/model-tests/run",
      JSON.stringify({ kind: "agent", step: "agent", baseUrl: BASE, model: "m" }),
    );
    expect(res.status).toBe(400);
    const body = (await res.json()) as { message: string };
    // 走到「找不到 Cube」那一關（這個庫沒裝 Cube），不是被「agent 要在綁定頁跑」擋掉。
    expect(body.message).toContain("找不到可以執行");
    expect(body.message).not.toContain("沒有這個步驟");
    expect(body.message).not.toContain("agent 測試要在");
  });
  test("推理能力那一步的逐項進度：真的跑一輪就看得到（不是畫面上的假動畫）", async () => {
    // 這一輪要真的執行 cube：先塞一顆最小的 AI Cube 進資源庫並綁到 ai 插槽。
    const cubeDir = join(deps.config.paths.cubesDir, "test.ai", "1.0.0");
    mkdirSync(join(cubeDir, "dist"), { recursive: true });
    writeFileSync(
      join(cubeDir, "config.schema.json"),
      JSON.stringify({
        title: "測試用",
        type: "object",
        properties: {
          baseUrl: { type: "string", title: "端點" },
          apiKey: { type: "string", format: "password", writeOnly: true, title: "金鑰" },
          model: { type: "string", title: "模型" },
        },
        required: ["baseUrl", "apiKey", "model"],
        additionalProperties: false,
      }),
      "utf8",
    );
    writeFileSync(
      join(cubeDir, "dist", "index.js"),
      `export default {
        async create() { return {}; },
        async capabilities(ctx) {
          // 真的送兩個小請求（平台包的那層 fetch 會把它們記成逐項進度）。
          if (typeof ctx.fetch === "function") {
            const call = (body) => ctx.fetch("http://fake-endpoint/v1/chat/completions", {
              method: "POST",
              body: JSON.stringify(body),
            });
            await call({ model: "m", max_tokens: 1024 });
            await call({ model: "m", reasoning_effort: "none" });
          }
          return { ok: true, profile: { reasoning: false, summary: ["測不到思考"] } };
        },
      };`,
      "utf8",
    );
    const now = Date.now();
    const manifest = {
      schemaVersion: "1.0",
      id: "test.ai",
      name: "測試用 AI",
      version: "1.0.0",
      type: "ai-cube",
      apiVersion: "^1.0.0",
      runtime: "worker",
      entry: "dist/index.js",
      configSchema: "config.schema.json",
      provides: [{ capability: "ai.provider", version: "1.0" }],
      requires: [],
      permissions: [],
      limits: { timeoutMs: 10_000, maxConcurrency: 1, memoryMb: 64 },
      owner: "test",
      license: "internal",
    };
    await store.run(
      `INSERT INTO cube_versions
        (id, cube_id, version, type, name, manifest_json, zip_path, checksum, size_bytes, status, published_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'published', ?, ?)`,
      "cv_test_ai_100",
      "test.ai",
      "1.0.0",
      "ai-cube",
      manifest.name,
      JSON.stringify(manifest),
      join(tmpdir(), "cv_test_ai_100.zip"),
      "deadbeef",
      1024,
      now,
      now,
    );
    const installation = await createInstallation(store, { versionId: "cv_test_ai_100", status: "active" });
    await bindSlot(store, { slot: "ai", installationId: installation.id });

    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => ({ ok: true, status: 200 }) as unknown as Response) as unknown as typeof fetch;
    try {
      const res = await postJson(
        "/model-tests/run",
        JSON.stringify({
          kind: "chat",
          step: "capabilities",
          baseUrl: BASE,
          apiKey: "sk-test",
          model: "Qwen3.6-35B-A3B-GGUF",
          progressId: "mt-route-progress",
        }),
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        ok: boolean;
        breakdown?: { id: string; state: string }[];
      };
      expect(body.ok).toBe(true);
      // 前端拿到的是一份「哪一項跑完、哪一項沒送」的清單（跑完才不會留下轉圈）。
      expect(body.breakdown?.find((line) => line.id === "base")).toMatchObject({ state: "done" });
      expect(body.breakdown?.find((line) => line.id === "off-effort")).toMatchObject({ state: "done" });
      expect(body.breakdown?.find((line) => line.id === "level:high")).toMatchObject({ state: "skipped" });

      // 同一個 id 問得到那一輪的逐項進度（畫面在等的時候就是打這一支）。
      const progress = await get("/model-tests/progress?id=mt-route-progress", ownerCookie);
      expect(progress.status).toBe(200);
      const snapshot = (await progress.json()) as { done: boolean; events: { id: string; state: string }[] };
      expect(snapshot.done).toBe(true);
      expect(snapshot.events.map((event) => event.id)).toEqual(["base", "off-effort"]);
      expect(snapshot.events.every((event) => event.state === "done")).toBe(true);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe("逐項進度端點：推理能力在等的時候打的", () => {
  test("沒登入：401（測試狀態也不給外面看）", async () => {
    const res = await get("/model-tests/progress?id=mt-x");
    expect(res.status).toBe(401);
  });

  test("查不到那一輪：回空清單（畫面照 POST 的結果收尾），不是 500", async () => {
    const res = await get("/model-tests/progress?id=mt-unknown", ownerCookie);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("no-store");
    expect(await res.json()).toEqual({ ok: true, done: false, events: [] });
    // 沒有帶 id 也一樣（不要因為少一個參數就爆）。
    const withoutId = await get("/model-tests/progress", ownerCookie);
    expect(withoutId.status).toBe(200);
    expect(await withoutId.json()).toEqual({ ok: true, done: false, events: [] });
  });
});

describe("刪紀錄", () => {
  test("刪掉之後清單就沒有那一列，並導回頁面", async () => {
    const before = await listModelTests(store, {});
    const target = before[0];
    expect(target).toBeTruthy();
    const res = await app.request(`/model-tests/${target?.id}/delete`, {
      method: "POST",
      headers: { cookie: ownerCookie },
    });
    expect(res.status).toBe(302);
    expect(res.headers.get("location") ?? "").toContain("/model-tests?ok=");
    const after = await listModelTests(store, {});
    expect(after.some((row) => row.id === target?.id)).toBe(false);
  });

  test("編號格式不對：400（不要拿它去拼 SQL）", async () => {
    const res = await app.request("/model-tests/%3Cscript%3E/delete", {
      method: "POST",
      headers: { cookie: ownerCookie },
    });
    expect(res.status).toBe(400);
  });
});

describe("刪卡片（端點＋模型的全部紀錄）", () => {
  function formPost(path: string, fields: Record<string, string>, cookie = ownerCookie) {
    return app.request(path, {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(fields).toString(),
    });
  }

  test("同一顆的每一段都刪掉；別顆模型與別台端點不動，端點尾斜線照樣對得上", async () => {
    // 同一顆、兩個思考等級：卡片底下本來就有好幾列，只刪最近那列等於沒刪。
    expect((await postJson("/model-tests/save", saveBody({ model: "card-delete", reasoning: "none" }))).status).toBe(200);
    expect((await postJson("/model-tests/save", saveBody({ model: "card-delete", reasoning: "high" }))).status).toBe(200);
    // 別顆模型、同一台端點。
    expect((await postJson("/model-tests/save", saveBody({ model: "card-keep" }))).status).toBe(200);
    // 同名模型、別台端點。
    expect(
      (
        await postJson(
          "/model-tests/save",
          saveBody({ model: "card-delete", baseUrl: "http://other-ai:11434/v1/" }),
        )
      ).status,
    ).toBe(200);

    // 尾斜線與大小寫照樣算同一台（跟寫入時同一套正規化）。
    const res = await formPost("/model-tests/delete", {
      baseUrl: `${BASE}/`,
      model: "card-delete",
    });
    expect(res.status).toBe(302);
    const location = res.headers.get("location") ?? "";
    expect(location).toContain("/model-tests?ok=");
    expect(decodeURIComponent(location)).toContain("已刪除「card-delete」");
    expect(decodeURIComponent(location)).toContain("2 筆");

    // 這一台端點上的 card-delete 全不見了。
    expect(await listModelTests(store, { baseUrl: BASE, model: "card-delete" })).toHaveLength(0);
    // 別顆模型、別台端點都還在。
    expect(await listModelTests(store, { baseUrl: BASE, model: "card-keep" })).toHaveLength(1);
    expect(
      await listModelTests(store, { baseUrl: "http://other-ai:11434/v1", model: "card-delete" }),
    ).toHaveLength(1);

    // 收尾：把這一支留下的資料刪掉，後面的測試不必知道它存在。
    for (const row of await listModelTests(store, {})) {
      if (row.model === "card-keep" || row.model === "card-delete") {
        await deleteModelTest(store, row.id);
      }
    }
  });

  test("沒有模型名稱：400（不要拿空字串去刪整個端點）", async () => {
    const res = await formPost("/model-tests/delete", { baseUrl: BASE });
    expect(res.status).toBe(400);
  });

  test("沒登入：401", async () => {
    const res = await app.request("/model-tests/delete", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ baseUrl: BASE, model: "card-delete" }).toString(),
    });
    expect(res.status).toBe(401);
  });
});

describe("畫像分頁（?page 就是狀態）", () => {
  test("13 顆模型：分頁把最舊那顆放到最後一頁，新測的那顆在第一頁", async () => {
    // 這個庫前面幾支測試已經留了幾顆模型，所以頁碼要用實際筆數算，不能寫死。
    const existing = await modelProfiles(store);
    const ids: string[] = [];
    // 時間刻意選在既有資料之前：page-13 最新、page-1 最舊（最舊那顆一定落在最後一頁）。
    for (let index = 1; index <= 13; index += 1) {
      const res = await postJson(
        "/model-tests/save",
        saveBody({ model: `page-${index}`, startedAt: 1_600_000_000_000 + index * 1_000 }),
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as { record: { id: string } };
      ids.push(body.record.id);
    }
    try {
      const total = existing.length + 13;
      const pageCount = Math.ceil(total / PROFILE_PAGE_SIZE);
      const pageOfNewest = 1;
      const pageOfOldest = pageCount;

      const first = visibleHtml(await (await get(`/model-tests?page=${pageOfNewest}`, ownerCookie)).text());
      expect(first).toContain(`共 ${total} 顆模型（第 1／${pageCount} 頁）`);
      expect(first).toContain("page-13</div>");
      // 最舊的（page-1）一定不在第 1 頁（用 `</div>` 避開 page-1 與 page-10 的字首混淆）。
      expect(first).not.toContain("page-1</div>");
      if (pageCount > 1) expect(first).toContain('href="/model-tests?page=2#mt-profiles"');

      const last = visibleHtml(
        await (await get(`/model-tests?page=${pageOfOldest}`, ownerCookie)).text(),
      );
      expect(last).toContain(`（第 ${pageOfOldest}／${pageCount} 頁）`);
      expect(last).toContain("page-1</div>");
      expect(last).not.toContain("page-13</div>");
      // 這一頁沒有測試紀錄表：只剩畫像（卡片上的垃圾桶確認字串不算表）。
      expect(last).not.toContain("測試紀錄</h2>");
    } finally {
      for (const id of ids) await deleteModelTest(store, id);
    }
  });
});
