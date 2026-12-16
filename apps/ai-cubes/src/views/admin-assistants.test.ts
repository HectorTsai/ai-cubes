/**
 * `/assistants` 的「頁面 → 助手」。
 *
 * 這一頁是全站「誰回答哪一頁」的唯一入口（系統設定只能看、不能改）。這裡釘住
 * 兩件事：**`/` 就是預設**（不是 `*`），以及 `/` 沒設時畫面要明講 —— 因為
 * 解析不到的對話現在會直接拒絕，不會再默默挑一個助手。
 */

import { describe, expect, test } from "bun:test";
import type { AssistantRecord } from "@aicubes/kernel";
import type { SessionUser, ToolSpec } from "@aicubes/shared";
import { adminAssistantEditPage, adminAssistantsPage } from "./admin";

const ADMIN: SessionUser = {
  id: "u-admin",
  email: "admin@example.com",
  displayName: "管理員",
  role: "owner",
  status: "active",
};

/**
 * 路由實際會傳進來的工具清單（`listToolSpecs()` 的形狀）。
 *
 * 這一頁**不再自己去 registry 撈**：清單由路由傳進來，畫面上的 checkbox 只認名字與
 * 它要的插槽。所以測試也照路由傳，而不是靠畫面自己猜。
 */
const PLATFORM_TOOLS: ToolSpec[] = [
  { name: "platform_status", description: "查平台狀態", parameters: { type: "object", properties: {} } },
  { name: "ask_coder", description: "叫 coder 寫程式", parameters: { type: "object", properties: {} }, layers: ["agent"] },
  {
    name: "decide",
    description: "問決策模型",
    parameters: { type: "object", properties: {} },
    layers: ["preprocess", "agent"],
  },
];

function assistant(patch: Partial<AssistantRecord> & { id: string; slug: string }): AssistantRecord {
  return {
    name: patch.slug,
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
    reasoning: "medium",
    history: { mode: "none", maxMessages: 20, scope: "page" },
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
  test("新增助手的推理強度預設跟著 AI Cube 的 defaultReasoning", () => {
    const html = adminAssistantsPage({
      user: ADMIN,
      assistants: [],
      pages: [],
      defaultReasoning: "none",
    });
    expect(html).toContain('name="reasoning" value="none"');
  });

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

  test("預設那一條（`/`）在表上就寫 `/`，不再有 `*` 這種寫法", () => {
    const html = page({ pages: [{ pageKey: "/", assistantId: PAGE_HELPER.id }] });
    expect(html).not.toContain("還沒有預設助手");
    expect(html).not.toContain("代表全域預設");
  });
});

/**
 * 對話歷史的「紀錄範圍」（`history.scope`）。
 *
 * 範圍講的是「這段對話是誰的」，跟頁面對應（「誰來回答」）無關：
 * 頁面助手每一頁各自一份，聊天助手全站共用一份。這裡釘住兩件事：
 * 列表要看得出差別（不然管理員分不清哪個是全站共用），
 * 編輯頁的下拉要能真的改（存檔見 `routes/admin-assistant-form.test.ts`）。
 */
describe("對話歷史：紀錄範圍", () => {
  test("列表上全站共用的助手多標「（全站）」，每一頁各自的則沒有", () => {
    const global = assistant({
      id: "ast_g",
      slug: "chat-helper",
      name: "聊天助手",
      history: { mode: "browser", maxMessages: 12, scope: "global" },
    });
    const html = page({
      pages: [{ pageKey: "/", assistantId: global.id }],
      assistants: [PAGE_HELPER, global],
    });
    expect(html).toContain("瀏覽器 12 則（全站）");
    // 頁面助手維持原本的樣子，不要被順手標成全站。
    expect(html).not.toContain("瀏覽器 20 則（全站）");
  });

  test("編輯頁有「紀錄範圍」下拉，並帶出目前的值", () => {
    const global = assistant({
      id: "ast_g",
      slug: "chat-helper",
      name: "聊天助手",
      history: { mode: "browser", maxMessages: 12, scope: "global" },
    });
    const html = adminAssistantEditPage({
      user: ADMIN,
      assistant: global,
      skills: [],
      tools: [],
    });
    expect(html).toContain('name="historyScope"');
    expect(html).toContain('value="global" selected');
    expect(html).not.toContain('value="page" selected');
    // 兩個選項都在，而且說清楚差別（「誰來回答」≠「這段對話是誰的」）。
    expect(html).toContain("每一頁各自一份（頁面助手）");
    expect(html).toContain("全站共用一份（聊天助手）");
    expect(html).toContain("誰來回答");
  });

  test("編輯頁有「推理強度（期望值）」下拉，四級全列並帶出目前的值（不會被目前的 AI 模型改寫）", () => {
    const html = adminAssistantEditPage({
      user: ADMIN,
      assistant: assistant({ id: "ast_r", slug: "fast-helper", name: "快助手", reasoning: "high" }),
      skills: [],
      tools: PLATFORM_TOOLS,
    });
    expect(html).toContain('name="reasoning"');
    expect(html).toContain('value="high" selected');
    expect(html).not.toContain('value="medium" selected');
    // 助手是從市集下載的也可能、AI 模型隨時會換：四級都要列出來，存的是期望值。
    expect(html).toContain('value="none"');
    expect(html).toContain('value="low"');
    expect(html).toContain('value="medium"');
    expect(html).toContain('value="high"');
    expect(html).toContain("期望值");
    expect(html).toContain("不是強制值");
    // 執行時的上限與模型能力表。
    expect(html).toContain("AI 插槽的「預設推理強度」為上限");
    expect(html).toContain("非推理模型一律不思考");
    expect(html).toContain("無／低＝關");
  });
});

describe("助手編輯頁：可用工具（平台提供）", () => {
  test("清單來自路由篩好的那一邊（不是畫面自己去 registry 撈），勾選狀態反映白名單", () => {
    const html = adminAssistantEditPage({
      user: ADMIN,
      assistant: assistant({
        id: "ast_t",
        slug: "tool-helper",
        toolNames: ["platform_status"],
      }),
      skills: [],
      tools: PLATFORM_TOOLS,
    });
    // 每一顆平台工具都要有一個勾選框；名字就是信封 `allow.tools` 的依據。
    expect(html).toContain('name="toolNames"');
    expect(html).toContain('value="platform_status"');
    // 勾了的要有 checked（在 value 後面那個區塊），沒勾的不能也被勾起來。
    const checkedBlock = html.slice(html.indexOf('value="platform_status"'), html.indexOf('value="platform_status"') + 200);
    expect(checkedBlock).toContain("checked");
    // 說明「勾了就給、沒勾就不給」，避免管理員以為平台會自動開。
    expect(html).toContain("勾了就給、沒勾就不給");
  });

  test("沒勾任何工具時仍畫出勾選框（全空），不誤導成「平台沒有工具」", () => {
    const html = adminAssistantEditPage({
      user: ADMIN,
      assistant: assistant({ id: "ast_t2", slug: "pure-helper" }),
      skills: [],
      tools: PLATFORM_TOOLS,
    });
    expect(html).toContain('value="platform_status"');
    const block = html.slice(html.indexOf('value="platform_status"'), html.indexOf('value="platform_status"') + 200);
    expect(block).not.toContain("checked");
    expect(html).not.toContain("平台目前沒有提供任何工具");
  });

  test("需要插槽的工具要標示「先綁定」：沒綁時工具不會出現在模型面前，不是錯誤", () => {
    const html = adminAssistantEditPage({
      user: ADMIN,
      assistant: assistant({ id: "ast_t3", slug: "coder-helper", toolNames: ["platform_status"] }),
      skills: [],
      tools: PLATFORM_TOOLS,
    });
    expect(html).toContain('value="ask_coder"');
    const block = html.slice(html.indexOf('value="ask_coder"'), html.indexOf('value="ask_coder"') + 1200);
    expect(block).toContain("要先在「綁定與版本」綁定");
    expect(block).toContain("<code>coder</code>");
    expect(block).toContain("AI 會自己做完");
  });
});
