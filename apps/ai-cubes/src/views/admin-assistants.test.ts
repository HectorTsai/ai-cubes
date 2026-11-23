/**
 * `/admin/assistants` 的「頁面 → 助手」。
 *
 * 這一頁是全站「誰回答哪一頁」的唯一入口（系統設定只能看、不能改）。這裡釘住
 * 兩件事：**`/` 就是預設**（不是 `*`），以及 `/` 沒設時畫面要明講 —— 因為
 * 解析不到的對話現在會直接拒絕，不會再默默挑一個助手。
 */

import { describe, expect, test } from "bun:test";
import type { AssistantRecord } from "@aicubes/kernel";
import type { SessionUser } from "@aicubes/shared";
import { adminAssistantsPage } from "./admin";

const ADMIN: SessionUser = {
  id: "u-admin",
  email: "admin@example.com",
  displayName: "管理員",
  role: "system_admin",
  status: "active",
  workspaceId: null,
  workspaceSlug: null,
};

function assistant(patch: Partial<AssistantRecord> & { id: string; slug: string }): AssistantRecord {
  return {
    name: patch.slug,
    description: "",
    systemPrompt: "你是助手。",
    scopeDescription: "",
    outOfScopeReply: "",
    skillSlugs: [],
    useTools: false,
    allowedModalities: ["text"],
    maxInputBytes: 32768,
    maxMessages: 32,
    history: { mode: "none", maxMessages: 20 },
    source: null,
    sourceVersion: null,
    sourceHash: null,
    enabled: true,
    createdBy: null,
    createdAt: 0,
    updatedAt: 0,
    ...patch,
  };
}

const PAGE_HELPER = assistant({ id: "ast_a", slug: "page-helper", name: "頁面助手" });

function page(input: {
  pages: { pageKey: string; assistantId: string }[];
  assistants?: AssistantRecord[];
}): string {
  return adminAssistantsPage({
    user: ADMIN,
    assistants: input.assistants ?? [PAGE_HELPER],
    pages: input.pages,
  });
}

describe("頁面 → 助手：/ 就是預設", () => {
  test("設定 `/` 之後那一列標成「預設」，也不再顯示警告", () => {
    const html = page({ pages: [{ pageKey: "/", assistantId: PAGE_HELPER.id }] });
    expect(html).toContain("預設");
    expect(html).not.toContain("還沒有預設助手");
    // 說明要寫出階層，才不會有人再去找「全域預設」。
    expect(html).toContain("/admin/settings");
    expect(html).toContain("往上一層找");
  });

  test("`/` 沒設時明講「還沒有預設助手」，並指出後果", () => {
    const html = page({ pages: [{ pageKey: "/docs", assistantId: PAGE_HELPER.id }] });
    expect(html).toContain("還沒有預設助手");
    expect(html).toContain("找不到助手");
  });

  test("表單預設值就是 `/`，不再教使用者填 `*`", () => {
    const html = page({ pages: [] });
    expect(html).toContain('name="pageKey"');
    expect(html).toContain('value="/"');
    expect(html).not.toContain("代表全域預設");
  });

  test("舊資料的 `*` 也當成預設顯示（migration 前後都看得懂）", () => {
    const html = page({ pages: [{ pageKey: "*", assistantId: PAGE_HELPER.id }] });
    expect(html).not.toContain("還沒有預設助手");
  });
});
