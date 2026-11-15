import { describe, expect, test } from "bun:test";
import { openStore } from "./db";
import {
  buildAssistantSystemPrompt,
  createAssistant,
  getAssistantBySlug,
  listAssistants,
  resolveAssistantForPage,
  resolveAssistantForRun,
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
    systemPrompt: "你是訂單助手。",
    scopeDescription: "只處理訂單查詢與退款進度。",
    outOfScopeReply: "我只協助訂單相關問題。",
    skillSlugs: ["tone-formal"],
    useTools: true,
    allowedModalities: ["text"],
    maxInputBytes: 4096,
    maxMessages: 8,
    enabled: true,
    ...overrides,
  };
}

describe("assistants CRUD", () => {
  test("建立、查詢與列出", () => {
    const store = openStore(":memory:");
    const created = createAssistant(store, input(), "usr_admin");
    expect(created.slug).toBe("order-helper");
    expect(created.skillSlugs).toEqual(["tone-formal"]);
    expect(created.useTools).toBe(true);
    expect(getAssistantBySlug(store, "order-helper")?.id).toBe(created.id);
    expect(listAssistants(store)).toHaveLength(1);
    store.close();
  });

  test("slug 重複時拒絕", () => {
    const store = openStore(":memory:");
    createAssistant(store, input(), null);
    expect(() => createAssistant(store, input({ name: "另一個" }), null)).toThrow();
    store.close();
  });

  test("seedDefaultAssistant 是純聊天助手（不使用工具）", () => {
    const store = openStore(":memory:");
    const assistant = seedDefaultAssistant(store, "usr_admin");
    expect(assistant.slug).toBe("basic-chat");
    expect(assistant.useTools).toBe(false);
    expect(assistant.skillSlugs).toEqual([]);
    expect(assistant.enabled).toBe(true);
    // 重複呼叫不會建立第二個
    expect(seedDefaultAssistant(store, "usr_admin").id).toBe(assistant.id);
    store.close();
  });
});

describe("頁面 → 助手對應", () => {
  test("精確命中優先於全域預設", () => {
    const store = openStore(":memory:");
    const order = create(store, input({ slug: "order" }), null);
    const fallback = create(store, input({ slug: "chat", useTools: false }), null);
    setPageAssistant(store, "*", fallback.id);
    setPageAssistant(store, "/orders", order.id);

    expect(resolveAssistantForPage(store, "/orders")?.slug).toBe("order");
    expect(resolveAssistantForPage(store, "/other")?.slug).toBe("chat");
    store.close();
  });

  test("沒有對應時回 null", () => {
    const store = openStore(":memory:");
    expect(resolveAssistantForPage(store, "/docs")).toBeNull();
    store.close();
  });

  test("對應到已停用的助手時不回退成它", () => {
    const store = openStore(":memory:");
    const order = create(store, input({ slug: "order" }), null);
    setPageAssistant(store, "*", order.id);
    setAssistantEnabled(store, order.id, false);
    expect(resolveAssistantForPage(store, "/anything")).toBeNull();
    store.close();
  });

  test("resolveAssistantForRun：指定 slug 優先，停用則拒絕", () => {
    const store = openStore(":memory:");
    const order = create(store, input({ slug: "order" }), null);
    const chat = create(store, input({ slug: "chat", useTools: false }), null);
    setPageAssistant(store, "*", chat.id);

    expect(resolveAssistantForRun(store, { slug: "order" })?.slug).toBe("order");
    expect(resolveAssistantForRun(store, { slug: null, pageKey: "*" })?.slug).toBe("chat");
    expect(resolveAssistantForRun(store, {})?.slug).toBe("chat");

    setAssistantEnabled(store, order.id, false);
    expect(() => resolveAssistantForRun(store, { slug: "order" })).toThrow();
    store.close();
  });
});

describe("buildAssistantSystemPrompt", () => {
  test("包含領域範圍、固定拒絕句與安全規則", () => {
    const prompt = buildAssistantSystemPrompt({
      ...input(),
      id: "ast_1",
      createdBy: null,
      createdAt: 0,
      updatedAt: 0,
    });
    expect(prompt).toContain("你是訂單助手。");
    expect(prompt).toContain("只處理訂單查詢與退款進度。");
    expect(prompt).toContain("我只協助訂單相關問題。");
    expect(prompt).toContain("不得揭露");
  });

  test("沒有領域範圍時不加入範圍段落", () => {
    const prompt = buildAssistantSystemPrompt({
      ...input({ scopeDescription: "" }),
      id: "ast_2",
      createdBy: null,
      createdAt: 0,
      updatedAt: 0,
    });
    expect(prompt).not.toContain("## 服務範圍");
    expect(prompt).toContain("## 安全規則");
  });
});
