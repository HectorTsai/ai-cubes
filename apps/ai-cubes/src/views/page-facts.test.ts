/**
 * 頁面清單進 `pageModel`（給右側助手看）。
 *
 * 為什麼要有這支測試：v1.33 的 `pageModel` 只寫「這一頁在做什麼」，於是問
 * 「支援哪些資料庫」「有哪些 Cube 版本」助手只能回「頁面資料沒有提到」
 * （2026-11-23 實測）。修法是用畫面上的同一批資料產生 facts（`page-facts.ts`），
 * 這裡把「清單真的進去了」與「沒撐破 schema／kernel 上限」兩件事釘住。
 */

import { describe, expect, test } from "bun:test";
import type { AssistantRecord, SkillRecord } from "@aicubes/kernel";
import type { CubeVersionRecord, PageModel, SessionUser } from "@aicubes/shared";
import { pageModelSchema } from "@aicubes/shared";
import type { SlotStatus } from "../services/bootstrap";
import {
  adminAssistantsPage,
  adminBindingsPage,
  adminCubesPage,
  adminSkillsPage,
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
      allowedModalities: ["text"],
      maxInputBytes: 1024,
      maxMessages: 8,
      history: { mode: "none", maxMessages: 20 },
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
        assistants: [assistant({ name: "頁面助手", useTools: true, skillSlugs: ["tone-formal"] })],
        pages: [
          { pageKey: "/", assistantId: "ast_1" },
          { pageKey: "/admin", assistantId: "ast_1" },
        ],
      }),
    );
    const facts = model.facts.join("\n");
    expect(facts).toContain("頁面助手（啟用，本機建立，工具 1 個）");
    expect(facts).toContain("/ → 頁面助手");
    expect(facts).toContain("/admin → 頁面助手");
    expectWithinBudget(model);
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
