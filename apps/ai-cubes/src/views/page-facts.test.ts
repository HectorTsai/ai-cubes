/**
 * 頁面清單進 `pageModel`（給右側助手看）。
 *
 * 為什麼要有這支測試：v1.33 的 `pageModel` 只寫「這一頁在做什麼」，於是問
 * 「支援哪些資料庫」「有哪些 Cube 版本」助手只能回「頁面資料沒有提到」
 * （2026-11-23 實測）。修法是用畫面上的同一批資料產生 facts（`page-facts.ts`），
 * 這裡把「清單真的進去了」與「沒撐破 schema／kernel 上限」兩件事釘住。
 */

import { describe, expect, test } from "bun:test";
import type { AssistantRecord, AuditRow, SkillRecord } from "@aicubes/kernel";
import type { CubeVersionRecord, PageModel, SessionUser } from "@aicubes/shared";
import { pageModelSchema } from "@aicubes/shared";
import type { SlotStatus } from "../services/bootstrap";
import {
  adminAssistantsPage,
  adminAuditPage,
  adminBindingsPage,
  adminCubesPage,
  adminSkillsPage,
  adminUsersPage,
} from "./admin";
import { listFacts } from "./page-facts";

const USER: SessionUser = {
  id: "u-test",
  email: "test@example.com",
  displayName: "測試",
  role: "system_admin",
  status: "active",
  workspaceId: null,
  workspaceSlug: null,
};

/** 抽出頁面內嵌的 `pageModel`；順便驗它合 schema（不合會在 `/app/chat` 直接 400）。 */
function pageModelOf(html: string): PageModel {
  const match = html.match(/<script type="application\/json" id="page-model">([\s\S]*?)<\/script>/);
  if (!match) throw new Error("HTML 裡沒有 page-model");
  return pageModelSchema.parse(JSON.parse(match[1]!));
}

/** kernel 組 prompt 時的上限（`packages/kernel/src/assistants.ts: PAGE_FACTS_MAX_CHARS`）。 */
const KERNEL_FACTS_MAX_CHARS = 2000;

function expectWithinBudget(model: PageModel): void {
  expect(model.facts.length).toBeLessThanOrEqual(24);
  for (const fact of model.facts) expect(fact.length).toBeLessThanOrEqual(300);
  expect(model.facts.join("").length).toBeLessThanOrEqual(KERNEL_FACTS_MAX_CHARS);
}

describe("listFacts", () => {
  test("短清單合成一條，寫出總數", () => {
    expect(listFacts("有的東西", ["甲", "乙"])).toEqual(["有的東西（共 2 筆）：甲、乙。"]);
  });

  test("空清單不吐空字串（空字串會被整個濾掉，助手就看不到）", () => {
    expect(listFacts("有的東西", [])).toEqual(["有的東西：目前沒有資料。"]);
  });

  test("放不下就分段，每條都在 300 字以內且有「（續）」", () => {
    const items = Array.from({ length: 40 }, (_, index) => `第${index}個很長的項目名稱`);
    const facts = listFacts("清單", items);
    expect(facts.length).toBeGreaterThan(1);
    for (const fact of facts) expect(fact.length).toBeLessThanOrEqual(300);
    expect(facts[1]).toContain("（續）");
    // 每一筆都要在裡面，不能分段時漏掉。
    for (const item of items) expect(facts.join("")).toContain(item);
  });

  test("單一項目就超長：硬切到 300 字，不讓整份 pageModel 被 schema 判不合格", () => {
    const [fact] = listFacts("清單", ["x".repeat(400)]);
    expect(fact!.length).toBe(300);
    expect(fact!.endsWith("…")).toBe(true);
  });
});

describe("頁面資料含清單：Cube 資源庫", () => {
  const version = (cubeId: string, ver: string): CubeVersionRecord =>
    ({
      id: `cv_${cubeId}_${ver}`,
      cubeId,
      version: ver,
      type: "ai-cube",
      name: cubeId,
      manifest: { schemaVersion: "1.0", id: cubeId, name: cubeId, version: ver, type: "ai-cube" },
      zipPath: "/tmp/x.zip",
      checksum: "deadbeefdeadbeef",
      sizeBytes: 2048,
      status: "published",
      publishedAt: 1,
      createdAt: 1,
    }) as unknown as CubeVersionRecord;

  test("每一個版本、狀態與綁定都寫進 facts", () => {
    const model = pageModelOf(
      adminCubesPage({
        user: USER,
        versions: [version("official.ai.demo", "1.1.0"), version("official.db.demo", "0.9.0")],
        installed: [],
        boundVersionIds: ["cv_official.ai.demo_1.1.0"],
      }),
    );
    const facts = model.facts.join("\n");
    expect(facts).toContain("official.ai.demo@v1.1.0（綁定中）");
    expect(facts).toContain("official.db.demo@v0.9.0");
    expectWithinBudget(model);
  });
});

describe("頁面資料含清單：Skills 與 Assistants", () => {
  const skill = (patch: Partial<SkillRecord>): SkillRecord =>
    ({
      id: "skill_1",
      slug: "tone-formal",
      name: "正式語氣",
      description: "",
      content: "內容",
      enabled: true,
      source: null,
      sourceVersion: null,
      sourceHash: null,
      createdBy: null,
      createdAt: 0,
      updatedAt: 0,
      ...patch,
    }) as SkillRecord;

  test("Skills 頁列出名稱、啟停與來源", () => {
    const model = pageModelOf(
      adminSkillsPage({
        user: USER,
        skills: [
          skill({ name: "正式語氣", enabled: true, source: "skill.tone-formal", sourceVersion: "1.1.0" }),
          skill({ id: "skill_2", name: "JSON 輸出", enabled: false }),
        ],
      }),
    );
    const facts = model.facts.join("\n");
    expect(facts).toContain("正式語氣（啟用，官方 v1.1.0）");
    expect(facts).toContain("JSON 輸出（停用，本機建立）");
    expectWithinBudget(model);
  });

  const assistant = (patch: Partial<AssistantRecord>): AssistantRecord =>
    ({
      id: "ast_1",
      slug: "page-helper",
      name: "頁面助手",
      description: "",
      systemPrompt: "你是頁面助手。",
      scopeDescription: "",
      outOfScopeReply: "",
      skillSlugs: [],
      useTools: false,
      toolNames: [],
      allowedModalities: ["text"],
      maxInputBytes: 1024,
      maxMessages: 8,
      history: { mode: "none", maxMessages: 20, scope: "page" },
      enabled: true,
      source: null,
      sourceVersion: null,
      sourceHash: null,
      createdBy: null,
      createdAt: 0,
      updatedAt: 0,
      ...patch,
    }) as AssistantRecord;

  test("Assistants 頁列出助手與每一條頁面對應（含 / 是預設）", () => {
    const model = pageModelOf(
      adminAssistantsPage({
        user: USER,
        assistants: [
          assistant({
            name: "頁面助手",
            useTools: true,
            skillSlugs: ["tone-formal"],
            toolNames: ["workspace_status"],
          }),
          // 沒有勾工具的那一種：facts 要明講「不使用工具」，不要留空白讓人誤會。
          assistant({ id: "ast_2", name: "純聊天助手", useTools: false }),
        ],
        pages: [
          { pageKey: "/", assistantId: "ast_1" },
          { pageKey: "/admin", assistantId: "ast_1" },
        ],
      }),
    );
    const facts = model.facts.join("\n");
    expect(facts).toContain("頁面助手（啟用，本機建立，Skill 1 個，平台工具 workspace_status）");
    expect(facts).toContain("純聊天助手（啟用，本機建立，不帶 Skill，不使用工具）");
    expect(facts).toContain("/ → 頁面助手");
    expect(facts).toContain("/admin → 頁面助手");
    expectWithinBudget(model);
  });
});

describe("頁面資料含清單：使用者管理（刻意不含 email 與帳號 id）", () => {
  test("列出顯示名稱、角色、狀態與工作區", () => {
    const model = pageModelOf(
      adminUsersPage({
        user: USER,
        users: [
          {
            id: "u_1",
            email: "admin@example.com",
            display_name: "阿明",
            role: "system_admin",
            status: "active",
            created_at: 0,
            last_login_at: null,
            workspace_slug: null,
          },
          {
            id: "u_2",
            email: "dev@example.com",
            display_name: "小華",
            role: "developer",
            status: "suspended",
            created_at: 0,
            last_login_at: null,
            workspace_slug: "shop",
          },
        ],
      }),
    );
    const facts = model.facts.join("\n");
    expect(facts).toContain("阿明（系統管理員，啟用）");
    expect(facts).toContain("小華（開發者，停權，工作區 shop）");
    expectWithinBudget(model);
  });

  test("email 與帳號 id 都不會進頁面資料（不把可指認的帳號字串送給模型端點）", () => {
    const model = pageModelOf(
      adminUsersPage({
        user: USER,
        users: [
          {
            id: "u_1",
            email: "admin@example.com",
            display_name: "阿明",
            role: "system_admin",
            status: "active",
            created_at: 0,
            last_login_at: null,
            workspace_slug: null,
          },
        ],
      }),
    );
    const facts = model.facts.join("\n");
    expect(facts).not.toContain("admin@example.com");
    expect(facts).not.toContain("u_1");
    // 但要把「為什麼沒有」講出來，否則助手被問 email 時會含糊帶過。
    expect(facts).toContain("不含 email 與帳號 id");
  });
});

describe("頁面資料含清單：稽核日誌（只帶時間／動作／結果）", () => {
  const log = (patch: Partial<AuditRow>): AuditRow =>
    ({
      id: "log_1",
      ts: Date.UTC(2026, 10, 20, 1, 30),
      actor_type: "user",
      actor_id: "u_secret_id",
      workspace_id: "ws_secret_id",
      action: "auth.login",
      resource: null,
      result: "ok",
      detail_json: "{}",
      hash: "0123456789abcdef",
      ...patch,
    }) as AuditRow;

  const auditInput = (
    logs: AuditRow[],
  ): Parameters<typeof adminAuditPage>[0] => ({
    user: USER,
    logs,
    total: logs.length,
    page: 1,
    pageCount: 1,
    perPage: 20,
    form: {},
    params: {},
    actions: ["auth.login", "run.execute"],
  });

  test("每一列的時間、動作與結果都寫進 facts", () => {
    const model = pageModelOf(
      adminAuditPage(
        auditInput([
          log({}),
          log({ id: "log_2", action: "run.execute", result: "deny" }),
          log({ id: "log_3", action: "key.create", result: "error" }),
        ]),
      ),
    );
    const facts = model.facts.join("\n");
    expect(facts).toContain("auth.login → 成功");
    expect(facts).toContain("run.execute → 失敗");
    expect(facts).toContain("key.create → 失敗");
    expectWithinBudget(model);
  });

  test("actor_id、workspace_id 與 hash 不進頁面資料", () => {
    const model = pageModelOf(adminAuditPage(auditInput([log({})])));
    const facts = model.facts.join("\n");
    expect(facts).not.toContain("u_secret_id");
    expect(facts).not.toContain("ws_secret_id");
    expect(facts).not.toContain("0123456789abcdef");
    expect(facts).toContain("actor_id、workspace_id 與 hash 不在裡面");
  });

  test("一整頁 20 筆也不會撐破額度（時間用短格式，不用 toLocaleString）", () => {
    const logs = Array.from({ length: 20 }, (_, index) =>
      log({ id: `log_${index}`, action: "run.execute", ts: Date.UTC(2026, 10, 20, index, 30) }),
    );
    const model = pageModelOf(adminAuditPage(auditInput(logs)));
    expectWithinBudget(model);
    // 20 筆每一筆都還在（分段不能漏）；只比對次數，不比對時間，測試才不吃時區。
    const facts = model.facts.join("");
    expect(facts.match(/run\.execute → 成功/g)?.length).toBe(20);
  });
});

describe("頁面資料含清單：平台綁定", () => {
  const slot = (patch: Partial<SlotStatus>): SlotStatus => ({
    slot: "ai",
    name: "人工智慧插槽",
    nameEn: "ai-slot",
    hint: "",
    cubeType: "ai-cube",
    place: "head",
    core: true,
    extraLinks: [],
    bound: true,
    installationId: "inst_1",
    cubeName: "OpenAI 相容模型",
    configured: true,
    error: null,
    version: "1.3.0",
    update: null,
    ...patch,
  });

  test("每個插槽綁了哪一顆、哪一版、有沒有新版都寫進 facts", () => {
    const model = pageModelOf(
      adminBindingsPage({
        user: USER,
        slots: [
          slot({}),
          slot({
            slot: "db",
            name: "資料庫插槽",
            cubeName: "SQLite 資料庫",
            version: "1.4.0",
          }),
          slot({
            slot: "audit",
            name: "稽核插槽",
            place: "rack",
            core: false,
            bound: false,
            installationId: null,
            cubeName: null,
            version: null,
          }),
        ],
      }),
    );
    const facts = model.facts.join("\n");
    expect(facts).toContain("人工智慧插槽（ai）＝OpenAI 相容模型 v1.3.0");
    expect(facts).toContain("資料庫插槽（db）＝SQLite 資料庫 v1.4.0");
    expect(facts).toContain("稽核插槽（audit）＝未綁定");
    expectWithinBudget(model);
  });
});
