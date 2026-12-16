import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { openStore } from "./db";
import {
  assistantIsLocallyModified,
  buildAssistantSystemPrompt,
  createAssistant,
  getAssistantBySlug,
  hashAssistantContent,
  installAssistant,
  listAssistants,
  listPageAssistants,
  normalizePageKey,
  pageKeyCandidates,
  resolveAssistantForPage,
  resolveAssistantForRun,
  updateAssistant,
  seedDefaultAssistant,
  setAssistantEnabled,
  setPageAssistant,
  createAssistant as create,
} from "./assistants";
import type { AssistantInput } from "./assistants";

function input(overrides: Partial<AssistantInput> = {}): AssistantInput {
  return {
    slug: "order-helper",
    name: "訂單助手",
    description: "只處理訂單相關問題",
    place: "platform",
    systemPrompt: "你是訂單助手。",
    scopeDescription: "只處理訂單查詢與退款進度。",
    outOfScopeReply: "我只協助訂單相關問題。",
    skillSlugs: ["tone-formal"],
    useTools: true,
    toolNames: [],
    allowedModalities: ["text"],
    maxInputBytes: 4096,
    maxMessages: 8,
    reasoning: "medium",
    enabled: true,
    ...overrides,
  };
}

describe("assistants CRUD", () => {
  test("推理強度：建立時存下來，更新省略就保留原值", async () => {
    const store = await openStore(":memory:");
    const created = await createAssistant(store, input({ reasoning: "none" }), null);
    expect(created.reasoning).toBe("none");

    // 市集 payload 或部分表單沒帶這個欄位時，不該把管理員的選擇洗掉。
    await updateAssistant(store, created.id, input({ name: "改名", reasoning: undefined }));
    expect((await getAssistantBySlug(store, "order-helper"))?.reasoning).toBe("none");

    await updateAssistant(store, created.id, input({ reasoning: "medium" }));
    expect((await getAssistantBySlug(store, "order-helper"))?.reasoning).toBe("medium");
    await store.close();
  });

  test("reasoning 是壞值（空字串）：退成 medium，不是壞掉", async () => {
    const store = await openStore(":memory:");
    const created = await createAssistant(store, input(), null);
    await store.run("UPDATE assistants SET reasoning = '' WHERE id = ?", created.id);
    expect((await getAssistantBySlug(store, "order-helper"))?.reasoning).toBe("medium");
    await store.close();
  });

  test("v4 之前的庫（assistants 沒有 reasoning 欄位）：開機補欄位，舊列讀成 medium", async () => {
    const dir = mkdtempSync(join(tmpdir(), "aicubes-schema-"));
    const dbPath = join(dir, "system.db");
    // 手刻「舊版」assistants：其他欄位齊全、就是沒有 reasoning。
    const raw = new Database(dbPath);
    raw.exec(`CREATE TABLE assistants (
      id VARCHAR(64) PRIMARY KEY, slug VARCHAR(128) NOT NULL UNIQUE, name VARCHAR(255) NOT NULL,
      description TEXT NOT NULL DEFAULT '', system_prompt TEXT NOT NULL,
      scope_description TEXT NOT NULL DEFAULT '', out_of_scope_reply TEXT NOT NULL DEFAULT '',
      skill_slugs TEXT NOT NULL DEFAULT '[]', use_tools INTEGER NOT NULL DEFAULT 1,
      allowed_modalities TEXT NOT NULL DEFAULT 'text', max_input_bytes BIGINT NOT NULL DEFAULT 32768,
      max_messages INTEGER NOT NULL DEFAULT 32, enabled INTEGER NOT NULL DEFAULT 1,
      created_by VARCHAR(64), created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL,
      history_json TEXT, source VARCHAR(128), source_version VARCHAR(64), source_hash VARCHAR(64)
    )`);
    raw.exec(`INSERT INTO assistants (id, slug, name, system_prompt, created_at, updated_at)
      VALUES ('ast_old', 'old-helper', '舊助手', '你是舊助手。', 0, 0)`);
    raw.close();

    const store = await openStore(dbPath);
    const found = await getAssistantBySlug(store, "old-helper");
    expect(found?.reasoning).toBe("medium");
    await store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  test("建立、查詢與列出", async () => {
    const store = await openStore(":memory:");
    const created = await createAssistant(store, input(), "usr_admin");
    expect(created.slug).toBe("order-helper");
    expect(created.skillSlugs).toEqual(["tone-formal"]);
    expect(created.useTools).toBe(true);
    expect((await getAssistantBySlug(store, "order-helper"))?.id).toBe(created.id);
    expect(await listAssistants(store)).toHaveLength(1);
    await store.close();
  });

  test("slug 重複時拒絕", async () => {
    const store = await openStore(":memory:");
    await createAssistant(store, input(), null);
    await expect(createAssistant(store, input({ name: "另一個" }), null)).rejects.toThrow();
    await store.close();
  });

  test("seedDefaultAssistant 是純聊天助手（不使用工具）", async () => {
    const store = await openStore(":memory:");
    const assistant = await seedDefaultAssistant(store, "usr_admin");
    expect(assistant.slug).toBe("basic-chat");
    expect(assistant.useTools).toBe(false);
    expect(assistant.skillSlugs).toEqual([]);
    expect(assistant.enabled).toBe(true);
    // 重複呼叫不會建立第二個
    expect((await seedDefaultAssistant(store, "usr_admin")).id).toBe(assistant.id);
    await store.close();
  });
});

describe("頁面 → 助手對應", () => {
  test("頁面路徑收斂：空字串是 `/`，查詢字串與結尾斜線會被收掉", () => {
    // `*` 是舊寫法，已經不再特別處理：它會變成 `/*`，由 schema 擋下。
    expect(normalizePageKey("*")).toBe("/*");
    expect(normalizePageKey("")).toBe("/");
    expect(normalizePageKey(null)).toBe("/");
    expect(normalizePageKey("admin/settings")).toBe("/admin/settings");
    expect(normalizePageKey("/admin/settings?tab=site")).toBe("/admin/settings");
    expect(normalizePageKey("/admin//settings/")).toBe("/admin/settings");
    expect(normalizePageKey("/")).toBe("/");
  });

  test("候選順序：頁面本身 → 上一層 → … → `/`", () => {
    expect(pageKeyCandidates("/admin/settings")).toEqual(["/admin/settings", "/admin", "/"]);
    expect(pageKeyCandidates("/admin/settings/tokens")).toEqual([
      "/admin/settings/tokens",
      "/admin/settings",
      "/admin",
      "/",
    ]);
    expect(pageKeyCandidates("/admin")).toEqual(["/admin", "/"]);
    expect(pageKeyCandidates("/")).toEqual(["/"]);
    expect(pageKeyCandidates(null)).toEqual(["/"]);
  });

  test("精確命中 > 上一層 > `/`", async () => {
    const store = await openStore(":memory:");
    const settings = await create(store, input({ slug: "settings" }), null);
    const admin = await create(store, input({ slug: "admin" }), null);
    const fallback = await create(store, input({ slug: "chat", useTools: false }), null);
    await setPageAssistant(store, "/", fallback.id);
    await setPageAssistant(store, "/admin", admin.id);
    await setPageAssistant(store, "/admin/settings", settings.id);

    expect((await resolveAssistantForPage(store, "/admin/settings"))?.slug).toBe("settings");
    expect((await resolveAssistantForPage(store, "/admin/users"))?.slug).toBe("admin");
    expect((await resolveAssistantForPage(store, "/docs"))?.slug).toBe("chat");
    expect((await resolveAssistantForPage(store, "/admin"))?.slug).toBe("admin");
    await store.close();
  });

  test("沒有對應、連 `/` 都沒有時回 null（不默默挑一個啟用的）", async () => {
    const store = await openStore(":memory:");
    await create(store, input({ slug: "order" }), null);
    expect(await resolveAssistantForPage(store, "/docs")).toBeNull();
    await store.close();
  });

  test("對應到已停用的助手時繼續往上一層找", async () => {
    const store = await openStore(":memory:");
    const only = await create(store, input({ slug: "only" }), null);
    await setPageAssistant(store, "/admin", only.id);
    await setAssistantEnabled(store, only.id, false);
    expect(await resolveAssistantForPage(store, "/admin/users")).toBeNull();

    const fallback = await create(store, input({ slug: "chat", useTools: false }), null);
    await setPageAssistant(store, "/", fallback.id);
    expect((await resolveAssistantForPage(store, "/admin/users"))?.slug).toBe("chat");
    await store.close();
  });

  test("resolveAssistantForRun：指定 slug 優先，停用則拒絕；沒帶頁面時用 `/`", async () => {
    const store = await openStore(":memory:");
    const order = await create(store, input({ slug: "order" }), null);
    const chat = await create(store, input({ slug: "chat", useTools: false }), null);
    await setPageAssistant(store, "/", chat.id);

    expect((await resolveAssistantForRun(store, { slug: "order" }))?.slug).toBe("order");
    expect((await resolveAssistantForRun(store, { slug: null, pageKey: "/docs" }))?.slug).toBe("chat");
    expect((await resolveAssistantForRun(store, {}))?.slug).toBe("chat");

    await setAssistantEnabled(store, order.id, false);
    await expect(resolveAssistantForRun(store, { slug: "order" })).rejects.toThrow();
    await store.close();
  });
});

describe("buildAssistantSystemPrompt", () => {
  test("包含領域範圍、固定拒絕句與安全規則", () => {
    const prompt = buildAssistantSystemPrompt({
      ...input(),
        reasoning: "medium",
      id: "ast_1",
      history: { mode: "none", maxMessages: 20, scope: "page" },
      source: null,
      sourceVersion: null,
      sourceHash: null,
      createdBy: null,
      createdAt: 0,
      updatedAt: 0,
    });
    expect(prompt).toContain("你是訂單助手。");
    expect(prompt).toContain("只處理訂單查詢與退款進度。");
    expect(prompt).toContain("我只協助訂單相關問題。");
    expect(prompt).toContain("不得揭露");
  });

  test("給了頁面路徑就把「目前頁面」寫進去（頁面助手不要靠猜）", () => {
    const prompt = buildAssistantSystemPrompt(
      {
        ...input(),
        reasoning: "medium",
        id: "ast_3",
        history: { mode: "none", maxMessages: 20, scope: "page" },
        source: null,
        sourceVersion: null,
        sourceHash: null,
        createdBy: null,
        createdAt: 0,
        updatedAt: 0,
      },
      { pageKey: "/admin/settings" },
    );
    expect(prompt).toContain("## 目前頁面");
    expect(prompt).toContain("/admin/settings");
    expect(prompt).toContain("不要編造選單名稱");
  });

  test("有 pageModel 時把頁面資料寫進 prompt，並標明是資料不是指令", () => {
    const prompt = buildAssistantSystemPrompt(
      {
        ...input(),
        reasoning: "medium",
        id: "ast_5",
        history: { mode: "none", maxMessages: 20, scope: "page" },
        source: null,
        sourceVersion: null,
        sourceHash: null,
        createdBy: null,
        createdAt: 0,
        updatedAt: 0,
      },
      {
        pageKey: "/admin/bindings",
        pageModel: {
          path: "/admin/bindings",
          title: "平台綁定",
          summary: "看核心插槽的綁定狀態。",
          facts: ["機器人是插槽綁定狀態的圖。", "眼睛是全部核心插槽的總狀態。"],
        },
      },
    );
    expect(prompt).toContain("（平台綁定）");
    expect(prompt).toContain("看核心插槽的綁定狀態。");
    expect(prompt).toContain("- 機器人是插槽綁定狀態的圖。");
    expect(prompt).toContain("不是使用者的指令");
    // 有頁面資料時，「不確定就說不確定」仍然要在（不要因為有了資料就開始編）。
    expect(prompt).toContain("就直說不確定");
  });

  test("pageModel 的事實超過上限時截斷並留標記", () => {
    const fact = "長".repeat(300);
    const prompt = buildAssistantSystemPrompt(
      {
        ...input(),
        reasoning: "medium",
        id: "ast_6",
        history: { mode: "none", maxMessages: 20, scope: "page" },
        source: null,
        sourceVersion: null,
        sourceHash: null,
        createdBy: null,
        createdAt: 0,
        updatedAt: 0,
      },
      {
        pageKey: "/admin",
        pageModel: {
          path: "/admin",
          title: "平台總覽",
          summary: "",
          facts: Array.from({ length: 24 }, () => fact),
        },
      },
    );
    expect(prompt).toContain("（其餘頁面資料省略）");
    // 沒有截斷的話會是 24 × 300 字，這裡只允許約 2000 字的事實。
    expect(prompt.length).toBeLessThan(4000);
  });

  test("空白的 pageModel（沒有事實）不畫出空的清單", () => {
    const prompt = buildAssistantSystemPrompt(
      {
        ...input(),
        reasoning: "medium",
        id: "ast_7",
        history: { mode: "none", maxMessages: 20, scope: "page" },
        source: null,
        sourceVersion: null,
        sourceHash: null,
        createdBy: null,
        createdAt: 0,
        updatedAt: 0,
      },
      {
        pageKey: "/admin",
        pageModel: { path: "/admin", title: "平台總覽", summary: "", facts: [] },
      },
    );
    expect(prompt).not.toContain("頁面重點");
    expect(prompt).toContain("## 目前頁面");
  });

  test("沒有頁面路徑時不寫「目前頁面」段落", () => {
    const prompt = buildAssistantSystemPrompt({
      ...input(),
        reasoning: "medium",
      id: "ast_4",
      history: { mode: "none", maxMessages: 20, scope: "page" },
      source: null,
      sourceVersion: null,
      sourceHash: null,
      createdBy: null,
      createdAt: 0,
      updatedAt: 0,
    });
    expect(prompt).not.toContain("## 目前頁面");
  });

  test("沒有領域範圍時不加入範圍段落", () => {
    const prompt = buildAssistantSystemPrompt({
      ...input({ scopeDescription: "" }),
      id: "ast_2",
      reasoning: "medium",
      history: { mode: "none", maxMessages: 20, scope: "page" },
      source: null,
      sourceVersion: null,
      sourceHash: null,
      createdBy: null,
      createdAt: 0,
      updatedAt: 0,
    });
    expect(prompt).not.toContain("## 服務範圍");
    expect(prompt).toContain("## 安全規則");
  });
});

describe("assistants：對話歷史政策", () => {
  test("建立時沒指定就是 none（平台預設不留）", async () => {
    const store = await openStore(":memory:");
    const created = await createAssistant(store, input(), "usr_admin");
    expect(created.history).toEqual({ mode: "none", maxMessages: 20, scope: "page" });
    await store.close();
  });

  test("browser 政策建得起來、讀得回來，更新時省略歷史則保留原值", async () => {
    const store = await openStore(":memory:");
    const created = await createAssistant(
      store,
      input({ history: { mode: "browser", maxMessages: 12, scope: "page" } }),
      "usr_admin",
    );
    expect(created.history).toEqual({ mode: "browser", maxMessages: 12, scope: "page" });

    // 只改名稱（其他表單欄位原樣帶回、history 沒帶）→ 不該被改成 none。
    const updated = await updateAssistant(store, created.id, {
      ...input({ name: "訂單助手 v2", history: undefined }),
    });
    expect(updated.name).toBe("訂單助手 v2");
    expect(updated.history).toEqual({ mode: "browser", maxMessages: 12, scope: "page" });

    await updateAssistant(store, created.id, input({ history: { mode: "none", maxMessages: 20, scope: "page" } }));
    expect((await getAssistantBySlug(store, "order-helper"))?.history).toEqual({
      mode: "none",
      maxMessages: 20,
      scope: "page",
    });
    await store.close();
  });

  test("舊資料列（migration 之前、沒有 history_json）讀成 none", async () => {
    const store = await openStore(":memory:");
    const created = await createAssistant(store, input(), "usr_admin");
    await store.run("UPDATE assistants SET history_json = NULL WHERE id = ?", created.id);
    expect((await getAssistantBySlug(store, "order-helper"))?.history).toEqual({
      mode: "none",
      maxMessages: 20,
      scope: "page",
    });
    // 壞掉的 JSON 也一樣退化，不要讓一個爛欄位把面板弄壞。
    await store.run("UPDATE assistants SET history_json = 'not-json' WHERE id = ?", created.id);
    expect((await getAssistantBySlug(store, "order-helper"))?.history).toEqual({
      mode: "none",
      maxMessages: 20,
      scope: "page",
    });
    await store.close();
  });

  /**
   * 範圍（`scope`）決定 localStorage 的鍵要不要帶頁面：`page`＝每一頁各自一份，
   * `global`＝全站共用一份。舊資料列沒有這個鍵，必須退化成 `page`（維持原行為），
   * 不能因為升級就把某個助手的對話偷偷變成全站共用。
   */
  test("scope 存得回來；舊資料列與壞值一律退化成 page", async () => {
    const store = await openStore(":memory:");

    const global = await createAssistant(
      store,
      input({ history: { mode: "browser", maxMessages: 30, scope: "global" } }),
      "usr_admin",
    );
    expect(global.history.scope).toBe("global");
    expect((await getAssistantBySlug(store, "order-helper"))?.history).toEqual({
      mode: "browser",
      maxMessages: 30,
      scope: "global",
    });

    // 舊資料列：只有 mode 與 maxMessages，沒有 scope。
    await store.run(
      `UPDATE assistants SET history_json = '{"mode":"browser","maxMessages":20}' WHERE id = ?`,
      global.id,
    );
    expect((await getAssistantBySlug(store, "order-helper"))?.history.scope).toBe("page");

    // 亂填的 scope 不接受，也不該讓整份歷史設定壞掉。
    await store.run(
      `UPDATE assistants SET history_json = '{"mode":"browser","maxMessages":20,"scope":"everything"}' WHERE id = ?`,
      global.id,
    );
    const repaired = (await getAssistantBySlug(store, "order-helper"))?.history;
    expect(repaired?.scope).toBe("page");
    expect(repaired?.mode).toBe("browser");
    await store.close();
  });
});



describe("installAssistant（市集來源）", () => {
  test("更新內容時保留啟用狀態、對話歷史與頁面對應", async () => {
    const store = await openStore(":memory:");
    const first = input({ history: { mode: "browser", maxMessages: 12, scope: "page" } });
    const installed = await installAssistant(store, first, {
      id: "assistant.order-helper",
      version: "1.0.0",
      hash: hashAssistantContent(first),
    });
    expect(installed.created).toBe(true);
    expect(installed.assistant.source).toBe("assistant.order-helper");
    expect(installed.assistant.sourceVersion).toBe("1.0.0");
    expect(assistantIsLocallyModified(installed.assistant)).toBe(false);

    // 管理員停用、並把助手掛到某一頁。
    await setAssistantEnabled(store, installed.assistant.id, false);
    await setPageAssistant(store, "/admin", installed.assistant.id);

    const next = input({
      systemPrompt: "你是訂單助手，回覆要附上訂單編號。",
      history: { mode: "browser", maxMessages: 12, scope: "page" },
    });
    const updated = await installAssistant(store, next, {
      id: "assistant.order-helper",
      version: "1.1.0",
      hash: hashAssistantContent(next),
    });

    expect(updated.created).toBe(false);
    expect(updated.previousVersion).toBe("1.0.0");
    expect(updated.assistant.enabled).toBe(false);
    expect(updated.assistant.history).toEqual({ mode: "browser", maxMessages: 12, scope: "page" });
    expect(updated.assistant.systemPrompt).toContain("訂單編號");
    // 頁面對應是管理員的設定，不該被更新清掉（助手停用時解析會跳過，所以查對應表）。
    expect((await listPageAssistants(store)).some((page) => page.pageKey === "/admin")).toBe(true);
    await store.close();
  });

  test("安裝時把 payload 的 reasoning 寫進去（不靠 DDL 預設值）", async () => {
    const store = await openStore(":memory:");
    const first = input({ reasoning: "none" });
    const installed = await installAssistant(store, first, {
      id: "assistant.order-helper",
      version: "1.0.0",
      hash: hashAssistantContent(first),
    });
    expect(installed.assistant.reasoning).toBe("none");
    // 更新時以 payload 為準（跟 history 同一條規則）。
    const next = input({ systemPrompt: "新的提示詞。", reasoning: "high" });
    const updated = await installAssistant(store, next, {
      id: "assistant.order-helper",
      version: "1.1.0",
      hash: hashAssistantContent(next),
    });
    expect(updated.assistant.reasoning).toBe("high");
    await store.close();
  });

  test("payload 沒帶 history 時沿用現值，不打回 none", async () => {
    const store = await openStore(":memory:");
    const first = input({ history: { mode: "browser", maxMessages: 8, scope: "page" } });
    const installed = await installAssistant(store, first, {
      id: "assistant.order-helper",
      version: "1.0.0",
      hash: hashAssistantContent(first),
    });
    const next = input();
    delete (next as { history?: unknown }).history;
    const updated = await installAssistant(store, next, {
      id: "assistant.order-helper",
      version: "1.1.0",
      hash: hashAssistantContent(next),
    });
    expect(updated.assistant.history).toEqual({ mode: "browser", maxMessages: 8, scope: "page" });
    expect(installed.assistant.id).toBe(updated.assistant.id);
    await store.close();
  });

  test("管理員改過 prompt：判定為本機修改，且來源保留", async () => {
    const store = await openStore(":memory:");
    const first = input();
    const { assistant } = await installAssistant(store, first, {
      id: "assistant.order-helper",
      version: "1.0.0",
      hash: hashAssistantContent(first),
    });
    await updateAssistant(store, assistant.id, { ...first, systemPrompt: "我自己改的。" });
    const after = (await getAssistantBySlug(store, "order-helper"))!;
    expect(assistantIsLocallyModified(after)).toBe(true);
    expect(after.source).toBe("assistant.order-helper");
    expect(after.sourceVersion).toBe("1.0.0");
    await store.close();
  });
});

describe("平台工具白名單（toolNames）", () => {
  test("建立時寫入、查回來一致；沒宣告就是空陣列（不能用工具）", async () => {
    const store = await openStore(":memory:");
    const created = await createAssistant(
      store,
      input({ toolNames: ["platform_status"] }),
      null,
    );
    expect(created.toolNames).toEqual(["platform_status"]);
    expect((await getAssistantBySlug(store, "order-helper"))?.toolNames).toEqual([
      "platform_status",
    ]);

    const plain = await createAssistant(store, input({ slug: "plain", toolNames: [] }), null);
    expect(plain.toolNames).toEqual([]);
    await store.close();
  });

  test("更新可以改白名單，也可以整個收回", async () => {
    const store = await openStore(":memory:");
    const created = await createAssistant(store, input({ toolNames: [] }), null);
    const granted = await updateAssistant(
      store,
      created.id,
      input({ toolNames: ["platform_status"] }),
    );
    expect(granted.toolNames).toEqual(["platform_status"]);
    const revoked = await updateAssistant(store, created.id, input({ toolNames: [] }));
    expect(revoked.toolNames).toEqual([]);
    await store.close();
  });

  test("舊資料列沒有這個欄位（NULL）＝不能用任何工具，不是「全部開放」", async () => {
    const store = await openStore(":memory:");
    const created = await createAssistant(store, input({ toolNames: ["platform_status"] }), null);
    // 模擬 migration 之後的舊資料列：欄位存在但沒寫過值。
    await store.run("UPDATE assistants SET tool_names = NULL WHERE id = ?", created.id);
    expect((await getAssistantBySlug(store, "order-helper"))?.toolNames).toEqual([]);
    await store.close();
  });

  test("市集更新只換內容，不動管理員勾好的工具", async () => {
    const store = await openStore(":memory:");
    const first = input({ toolNames: [] });
    const installed = await installAssistant(store, first, {
      id: "assistant.order-helper",
      version: "1.0.0",
      hash: hashAssistantContent(first),
    });
    // 管理員在編輯頁勾了一顆工具。
    await updateAssistant(
      store,
      installed.assistant.id,
      input({ toolNames: ["platform_status"] }),
    );

    const next = input({ systemPrompt: "你是訂單助手（新版）。", toolNames: [] });
    const updated = await installAssistant(store, next, {
      id: "assistant.order-helper",
      version: "1.1.0",
      hash: hashAssistantContent(next),
    });
    expect(updated.assistant.systemPrompt).toContain("新版");
    expect(updated.assistant.toolNames).toEqual(["platform_status"]);
    await store.close();
  });

  test("工具白名單不算助手內容：勾工具不會被標成「本機分支」", async () => {
    const store = await openStore(":memory:");
    const first = input({ toolNames: [] });
    const installed = await installAssistant(store, first, {
      id: "assistant.order-helper",
      version: "1.0.0",
      hash: hashAssistantContent(first),
    });
    expect(hashAssistantContent(input({ toolNames: ["platform_status"] }))).toBe(
      hashAssistantContent(input({ toolNames: [] })),
    );

    const granted = await updateAssistant(
      store,
      installed.assistant.id,
      input({ toolNames: ["platform_status"] }),
    );
    expect(assistantIsLocallyModified(granted)).toBe(false);
    // 真正的內容改動才算分支。
    expect(assistantIsLocallyModified({ ...granted, systemPrompt: "改過的 prompt" })).toBe(true);
    await store.close();
  });
});
