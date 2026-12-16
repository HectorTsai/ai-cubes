/**
 * 市集卡片與列表的「官方資源版本」。
 *
 * 2026-11-23 的規則（與平台規劃書同步）：
 * - 市集卡片是唯一的更新入口；Cube 的「更新」會順便改綁**平台**的綁定，
 *   沒綁定的安裝不代為更新。
 * - 本機改過內容＝分叉：市集**不再覆寫**（沒有「確認覆蓋」），只能到資源自己的
 *   頁面按「還原市集版」。
 * - 市集保留舊版：版本清單可以安裝舊版（降級要先確認），不是平台的回滾功能。
 */

import { describe, expect, test } from "bun:test";
import type { AssistantRecord, SkillRecord } from "@aicubes/kernel";
import { pageModelSchema, type MarketplaceCubeEntry, type PageModel, type SessionUser } from "@aicubes/shared";
import { adminAssistantsPage, adminMarketplacePage, adminSkillsPage } from "./admin";
import type { InstalledCubeState, OfficialResourceStates } from "../services/marketplace";
import { visibleHtml } from "./test-helpers";

const USER: SessionUser = {
  id: "u-test",
  email: "test@example.com",
  displayName: "測試",
  role: "owner",
  status: "active",
};

function entry(version: string, kind: "skill" | "assistant" = "skill"): MarketplaceCubeEntry {
  const id = kind === "skill" ? "skill.tone-formal" : "assistant.page-helper";
  return {
    id,
    name: kind === "skill" ? "正式語氣" : "頁面助手",
    version,
    type: kind,
    kind,
  } as MarketplaceCubeEntry;
}

function states(patch: Partial<OfficialResourceStates> = {}): OfficialResourceStates {
  return {
    installed: {},
    latest: {},
    error: null,
    ...patch,
  };
}

function page(
  resourceStates?: OfficialResourceStates,
  entries = [entry("1.1.0")],
  cubeStates?: Record<string, InstalledCubeState>,
): string {
  return adminMarketplacePage({
    user: USER,
    available: true,
    entries,
    installedRefs: entries.map((item) => item.id),
    resourceStates,
    cubeStates,
  });
}

describe("市集卡片：Skill / Assistant 的版本與更新", () => {
  test("裝過、市集有新版：寫出已安裝版本並給「更新」", () => {
    const html = page(
      states({ installed: { "skill.tone-formal": { id: "skill_1", version: "1.0.0", modified: false } } }),
    );
    expect(html).toContain("已安裝 v1.0.0");
    expect(html).toContain(">更新<");
    expect(html).toContain('/marketplace/skill.tone-formal/download');
    // 沒改過就不必跳確認，也不必帶 confirm 旗標。
    expect(html).not.toContain('name="confirm"');
  });

  test("本機改過＝分叉：市集不給更新，連到資源頁面還原", () => {
    const html = page(
      states({ installed: { "skill.tone-formal": { id: "skill_1", version: "1.0.0", modified: true } } }),
    );
    expect(html).toContain("本機分支（分叉自 v1.0.0）");
    expect(html).toContain('href="/skills/skill_1"');
    // 分叉後沒有「更新」表單，也沒有任何 confirm 欄位。
    expect(html).not.toContain('/marketplace/skill.tone-formal/download');
    expect(html).not.toContain('name="confirm"');
  });

  test("已經是最新：只寫版本，不再給更新按鈕", () => {
    const html = page(
      states({ installed: { "skill.tone-formal": { id: "skill_1", version: "1.1.0", modified: false } } }),
      [entry("1.1.0")],
    );
    expect(html).toContain("已安裝 v1.1.0");
    expect(html).not.toContain('/marketplace/skill.tone-formal/download');
  });

  test("市集版本較舊：寫「市集較舊」，沒有 update 表單（只有版本清單可降級）", () => {
    const html = page(
      states({ installed: { "skill.tone-formal": { id: "skill_1", version: "2.0.0", modified: false } } }),
      [entry("1.9.0")],
    );
    expect(html).toContain("市集較舊");
    expect(html).not.toContain('/marketplace/skill.tone-formal/download');
  });

  test("版本未記錄：不假裝已最新，更新前仍要確認", () => {
    const html = page(
      states({ installed: { "skill.tone-formal": { id: "skill_1", version: null, modified: false } } }),
    );
    expect(html).toContain("已安裝（版本未記錄）");
    expect(html).toContain("更新（需確認）");
    expect(html).toContain('name="confirm" value="1"');
  });

  test("沒有來源資訊（舊呼叫端）時維持舊行為：只顯示已安裝", () => {
    const html = page(undefined);
    expect(html).toContain("已安裝");
    expect(html).not.toContain('/marketplace/skill.tone-formal/download');
  });

  test("Assistant 走同一條路徑（不是只有 Skill 有版本）", () => {
    const html = page(
      states({
        installed: { "assistant.page-helper": { id: "ast_1", version: "1.0.0", modified: false } },
      }),
      [entry("1.3.0", "assistant")],
    );
    expect(html).toContain("已安裝 v1.0.0");
    expect(html).toContain('/marketplace/assistant.page-helper/download');
  });
});

describe("市集卡片：其他版本（市集保留舊版）", () => {
  const versioned = (latest: string): MarketplaceCubeEntry =>
    ({
      id: "skill.tone-formal",
      name: "正式語氣",
      version: latest,
      type: "skill",
      kind: "skill",
      versions: [{ version: "1.0.0" }, { version: "1.1.0" }],
    }) as MarketplaceCubeEntry;

  test("列出版本清單；選舊版會變成降級安裝並要求確認", () => {
    const html = page(
      states({ installed: { "skill.tone-formal": { id: "skill_1", version: "1.1.0", modified: false } } }),
      [versioned("1.1.0")],
    );
    expect(html).toContain("其他版本（2）");
    expect(html).toContain("降級安裝");
    expect(html).toContain("v1.0.0 比目前安裝的版本舊");
    expect(html).toContain('name="version" value="1.0.0"');
    expect(html).toContain('name="confirm" value="1"');
  });

  test("目前版本不會再給一次安裝按鈕", () => {
    const html = page(
      states({ installed: { "skill.tone-formal": { id: "skill_1", version: "1.1.0", modified: false } } }),
      [versioned("1.1.0")],
    );
    expect(html).toContain("v1.1.0（目前）");
    expect(html).not.toContain('name="version" value="1.1.0"');
  });

  test("插槽也能降級：市集較舊時版本清單給「降級安裝」", () => {
    const slot: MarketplaceCubeEntry = {
      id: "official.slot.audit",
      name: "稽核插槽",
      version: "1.1.0",
      type: "slot",
      kind: "slot",
      versions: [{ version: "1.1.0" }, { version: "1.2.0" }],
    } as MarketplaceCubeEntry;
    const html = adminMarketplacePage({
      user: USER,
      available: true,
      entries: [slot],
      installedSlotVersions: { "official.slot.audit": "1.2.0" },
    });
    expect(html).toContain("市集較舊");
    expect(html).toContain("其他版本（2）");
    expect(html).toContain("降級安裝");
    expect(html).toContain('name="version" value="1.1.0"');
    expect(html).toContain('name="confirm" value="1"');
  });
});

describe("市集卡片：Cube 的綁定狀態", () => {
  const cube = (version: string): MarketplaceCubeEntry =>
    ({
      id: "official.ai.openai-compatible",
      name: "OpenAI 相容模型",
      version,
      type: "ai-cube",
      kind: "cube",
    }) as MarketplaceCubeEntry;

  test("未安裝：下載並安裝", () => {
    const html = page(undefined, [cube("1.3.0")], {});
    expect(html).toContain("下載並安裝");
  });

  test("已下載、還沒綁定：寫「未綁定」，給更新與去綁定的入口", () => {
    const html = page(undefined, [cube("1.3.0")], {
      "official.ai.openai-compatible": {
        versions: ["1.2.0"],
        boundSlot: null,
        boundVersion: null,
        workspaceInstalls: 0,
      },
    });
    expect(html).toContain("已下載 v1.2.0（未綁定）");
    expect(html).toContain(">更新<");
    expect(html).toContain('href="/overview"');
  });

  test("綁定中且已最新：只寫綁定版本", () => {
    const html = page(undefined, [cube("1.3.0")], {
      "official.ai.openai-compatible": {
        versions: ["1.3.0"],
        boundSlot: "ai",
        boundVersion: "1.3.0",
        workspaceInstalls: 0,
      },
    });
    expect(html).toContain("綁定中 v1.3.0");
    expect(html).not.toContain('/marketplace/official.ai.openai-compatible/download');
  });

  test("綁定中但市集有新版：給更新，並提醒還有未綁定的安裝（單節點＝這一台）", () => {
    const html = page(undefined, [cube("1.3.0")], {
      "official.ai.openai-compatible": {
        versions: ["1.2.0"],
        boundSlot: "ai",
        boundVersion: "1.2.0",
        workspaceInstalls: 2,
      },
    });
    expect(html).toContain("綁定中 v1.2.0");
    expect(html).toContain(">更新<");
    // 單節點：這個 store 就是這一台機器人，所以算的是「這裡還沒綁定的安裝」。
    expect(html).toContain("另有 2 個未綁定的安裝");
  });

  test("綁定中但市集較舊：不給 update，寫「市集較舊」", () => {
    const html = page(undefined, [cube("1.1.0")], {
      "official.ai.openai-compatible": {
        versions: ["1.2.0"],
        boundSlot: "ai",
        boundVersion: "1.2.0",
        workspaceInstalls: 0,
      },
    });
    expect(html).toContain("市集較舊");
    expect(html).not.toContain('/marketplace/official.ai.openai-compatible/download');
  });
});

describe("Skills / Assistants 列表：來源與版本", () => {
  const skill = (overrides: Partial<SkillRecord> = {}): SkillRecord => ({
    id: "skill_1",
    slug: "tone-formal",
    name: "正式語氣",
    description: "",
    place: "platform",
    content: "內容",
    enabled: true,
    source: "skill.tone-formal",
    sourceVersion: "1.0.0",
    sourceHash: "hash",
    createdBy: null,
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  });

  const assistant = (overrides: Partial<AssistantRecord> = {}): AssistantRecord => ({
    id: "ast_1",
    slug: "page-helper",
    name: "頁面助手",
    description: "",
    place: "platform",
    systemPrompt: "你是頁面助手。",
    scopeDescription: "",
    outOfScopeReply: "",
    skillSlugs: [],
    useTools: false,
    toolNames: [],
    allowedModalities: ["text"],
    maxInputBytes: 1024,
    maxMessages: 8,
    reasoning: "medium",
    history: { mode: "none", maxMessages: 20, scope: "page" },
    enabled: true,
    source: "assistant.page-helper",
    sourceVersion: "1.2.0",
    sourceHash: null,
    createdBy: null,
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  });

  test("Skill 列表：官方版本與「有新版」連到我的貨架（沒分叉時）", () => {
    const html = adminSkillsPage({
      user: USER,
      skills: [skill()],
      resourceStates: states({
        installed: { "skill.tone-formal": { id: "skill_1", version: "1.0.0", modified: false } },
        latest: { "skill.tone-formal": "1.2.0" },
      }),
    });
    expect(html).toContain("官方 v1.0.0");
    expect(html).toContain("有新版 v1.2.0");
    // 新版是「貨架上有那一版」，所以入口是貨架，不是上線的市集（v1.52）。
    expect(html).toContain('href="/shelf"');
  });

  test("Skill 列表：分叉後標「本機分支」，不再給更新入口", () => {
    const html = adminSkillsPage({
      user: USER,
      skills: [skill()],
      resourceStates: states({
        installed: { "skill.tone-formal": { id: "skill_1", version: "1.0.0", modified: true } },
        latest: { "skill.tone-formal": "1.2.0" },
      }),
    });
    expect(html).toContain("本機分支（分叉自 v1.0.0）");
    expect(visibleHtml(html)).not.toContain("有新版");
  });

  test("Assistant 列表：貨架版本較舊時不誤報有新版", () => {
    const html = adminAssistantsPage({
      user: USER,
      assistants: [assistant()],
      pages: [],
      resourceStates: states({
        installed: { "assistant.page-helper": { id: "ast_1", version: "1.2.0", modified: false } },
        latest: { "assistant.page-helper": "1.1.0" },
      }),
    });
    expect(html).toContain("官方 v1.2.0");
    expect(html).toContain("貨架較舊");
    expect(visibleHtml(html)).not.toContain("有新版");
  });

  test("版本未記錄但貨架有條目：給「到貨架更新」的入口", () => {
    const html = adminSkillsPage({
      user: USER,
      skills: [skill({ sourceVersion: null, sourceHash: null })],
      resourceStates: states({ latest: { "skill.tone-formal": "1.2.0" } }),
    });
    expect(html).toContain("官方（版本未記錄）");
    expect(html).toContain("到貨架更新");
  });

  test("本機建立的資源寫「本機建立」，不會被當成官方", () => {
    const html = adminSkillsPage({
      user: USER,
      skills: [skill({ source: null, sourceVersion: null, sourceHash: null })],
      resourceStates: states(),
    });
    expect(html).toContain("本機建立");
    expect(html).not.toContain("官方 v");
  });
});

/**
 * 頁面資料（`pageModel`）是右側助手唯一看得到的「這一頁有什麼」。
 *
 * 2026-11-23 實測：只寫「這一頁在做什麼」時，問「支援哪些資料庫」助手只能回
 * 「頁面資料沒有提到資料庫支援的具體清單」——清單在畫面上，但沒進 prompt。
 * 這裡把「清單、db 插槽規則、平台目前綁定」都釘住，避免以後改文案又把它弄丟。
 */
describe("市集頁：給助手的頁面資料", () => {
  const dbEntry = (
    id: string,
    name: string,
    version: string,
    description: string,
  ): MarketplaceCubeEntry =>
    ({ id, name, version, type: "db-cube", kind: "cube", description }) as MarketplaceCubeEntry;

  const pageModelOf = (html: string): PageModel => {
    const match = html.match(
      /<script type="application\/json" id="page-model">([\s\S]*?)<\/script>/,
    );
    if (!match) throw new Error("HTML 裡沒有 page-model");
    return pageModelSchema.parse(JSON.parse(match[1]!));
  };

  test("問「支援哪些資料庫」答得出來：條目、規則、平台現在綁哪一顆都在", () => {
    const html = page(
      undefined,
      [
        dbEntry(
          "official.db.mariadb",
          "MariaDB 資料庫",
          "1.7.0",
          "連到你自己準備的 MariaDB，資料留在你的伺服器上。",
        ),
        dbEntry("official.db.sqlite", "SQLite 資料庫", "1.4.0", "資料庫插槽的預設綁定。"),
      ],
      {
        "official.db.sqlite": {
          versions: ["1.4.0"],
          boundSlot: "db",
          boundVersion: "1.4.0",
          workspaceInstalls: 0,
        },
      },
    );
    const facts = pageModelOf(html).facts.join("\n");
    expect(facts).toContain("MariaDB 資料庫");
    expect(facts).toContain("SQLite 資料庫");
    // 「綁哪顆 Cube 就支援哪個資料庫」＋平台資料庫的能力門檻。
    expect(facts).toContain("db.provider");
    expect(facts).toContain("db.platform");
    expect(facts).toContain("db＝db.sqlite v1.4.0");
    // 負向：沒有其他官方資料庫條目，助手才不會把「沒支援」講成「不確定」。
    expect(facts).toContain("沒有 MongoDB");
  });

  test("上限：每條 ≤300 字、整份 ≤2000 字（kernel 只收 2000，尾巴會被截掉），且合 schema", () => {
    const catalog: MarketplaceCubeEntry[] = [
      ...Array.from({ length: 9 }, (_, index) => ({
        id: `official.slot.s${index}`,
        name: `第${index}插槽`,
        version: "1.0.0",
        type: "slot",
        kind: "slot",
      })),
      ...Array.from({ length: 10 }, (_, index) => ({
        id: `official.cube.c${index}`,
        name: `第${index}顆 Cube`,
        version: "1.0.0",
        type: index % 2 === 0 ? "db-cube" : "ai-cube",
        kind: "cube",
        description: "說明".repeat(200),
      })),
      ...Array.from({ length: 2 }, (_, index) => ({
        id: `skill.s${index}`,
        name: `技能${index}`,
        version: "1.0.0",
        type: "skill",
        kind: "skill",
      })),
      ...Array.from({ length: 2 }, (_, index) => ({
        id: `assistant.a${index}`,
        name: `助手${index}`,
        version: "1.0.0",
        type: "assistant",
        kind: "assistant",
      })),
    ] as MarketplaceCubeEntry[];
    const model = pageModelOf(page(undefined, catalog));
    expect(model.facts.length).toBeLessThanOrEqual(24);
    for (const fact of model.facts) expect(fact.length).toBeLessThanOrEqual(300);
    expect(model.facts.join("").length).toBeLessThanOrEqual(2000);
  });
});

describe("市集卡片：資源庫有版本 ≠ 安裝過", () => {
  test("從沒下載過的 Cube（資源庫有檔案）給「下載並安裝」，不是綠色「已安裝」", () => {
    const mariadb = {
      id: "official.db.mariadb",
      name: "MariaDB 資料庫",
      version: "1.7.0",
      type: "db-cube",
      kind: "cube",
    } as MarketplaceCubeEntry;
    const html = visibleHtml(
      adminMarketplacePage({
        user: USER,
        available: true,
        entries: [mariadb],
        installedRefs: ["official.db.mariadb@1.7.0"],
        resourceStates: states(),
        cubeStates: {},
      }),
    );
    expect(html).toContain("下載並安裝");
    expect(html).not.toContain("已安裝");
  });
});

describe("市集分類 chip：排程也要有標籤", () => {
  test("schedule-cube 顯示「Schedule」，不是原始型別字串", () => {
    const html = visibleHtml(
      page(undefined, [
        {
          id: "official.schedule.basic",
          name: "每日排程",
          version: "1.0.1",
          type: "schedule-cube",
          kind: "cube",
        } as MarketplaceCubeEntry,
      ]),
    );
    // chip 與卡片標籤都是英文「Schedule」；`?type=schedule-cube` 是網址，不算文案。
    expect(html).toContain(">Schedule<span");
    expect(html).toContain("badge-sm\">Schedule<");
    expect(html).not.toContain(">schedule-cube<");
  });
});

/**
 * 上線清單暫存（`services/upline-cache.ts`）之後，頁面要分得出「這是新的」與
 * 「這是幾分鐘前的」。畫面上要有一條提示＋「重新抓取」；助理的 facts 也要知道，
 * 不然它會照舊講「市集現在有這些」，而那份清單其實來自暫存。
 */
describe("市集頁：清單來自暫存時要說清楚", () => {
  const cacheNote = "上線現在連不上（連不上上線（ECONNREFUSED））；下面是 5 分鐘前抓到的清單，可能已經不是最新的";

  const render = (note: string | null): string =>
    adminMarketplacePage({
      user: USER,
      available: true,
      entries: [entry("1.1.0")],
      resourceStates: states(),
      cacheNote: note,
    });

  test("畫面上有提示與「重新抓取」，而且直接連回上線（?refresh=1）", () => {
    const html = visibleHtml(render(cacheNote));
    expect(html).toContain("上線現在連不上");
    expect(html).toContain("重新抓取");
    expect(html).toContain('href="/marketplace?refresh=1"');
  });

  test("沒有暫存提示時不會多出那條連結（新鮮的清單不該看起來像壞了）", () => {
    const html = visibleHtml(render(null));
    expect(html).not.toContain("重新抓取");
    expect(html).not.toContain("/marketplace?refresh=1");
  });

  test("助理的頁面資料也要寫「來自暫存」", () => {
    const html = render(cacheNote);
    const match = html.match(/<script type="application\/json" id="page-model">([\s\S]*?)<\/script>/);
    if (!match) throw new Error("HTML 裡沒有 page-model");
    const facts = pageModelSchema.parse(JSON.parse(match[1]!)).facts.join("\n");
    expect(facts).toContain("這份清單來自暫存");
  });
});

/**
 * 「進貨狀態」那一排（新商品／可更新／已最新）。
 *
 * 使用者 2026-11-28：「當下線的市集，分頁切到新商品/更新的商品，再利用 detail 取得
 * 詳細資訊」。這一排就是那個「分頁」——它決定畫面上剩幾張卡，也就決定要向上線要
 * 幾個明細。狀態本身由 `enrichMarketplaceListing()` 算，這裡只管畫面怎麼呈現。
 */
describe("進貨狀態的 chip 與篩選", () => {
  const fresh: MarketplaceCubeEntry = {
    id: "official.brand.new",
    name: "全新商品",
    version: "1.0.0",
    type: "slot",
    kind: "slot",
  };
  const stale: MarketplaceCubeEntry = {
    id: "official.slot.agent",
    name: "代理插槽",
    version: "9.0.0",
    type: "slot",
    kind: "slot",
  };
  const listingStates = {
    "official.brand.new": "new",
    "official.slot.agent": "update",
  } as const;

  test("有狀態就畫那一排，數字對得上（全部／新商品／可更新／已最新）", () => {
    const html = visibleHtml(
      adminMarketplacePage({
        user: USER,
        available: true,
        entries: [fresh, stale],
        listingStates,
      }),
    );
    expect(html).toContain("進貨狀態");
    expect(html).toContain("新商品");
    expect(html).toContain("可更新");
    expect(html).toContain("已最新");
    // 兩筆各佔一種狀態，第三種是 0。
    expect(html).toMatch(/已最新<span class="ml-1\.5 opacity-60">0</);
  });

  test("?state=new 只留新商品那一張卡（可更新的那張不畫＝也不用向它要明細）", () => {
    const html = visibleHtml(
      adminMarketplacePage({
        user: USER,
        available: true,
        entries: [fresh, stale],
        listingStates,
        showState: "new",
      }),
    );
    expect(html).toContain("全新商品");
    expect(html).not.toContain("代理插槽");
    // chip 自己會保留篩選條件（換分類不會把狀態清掉）。
    expect(html).toContain("/marketplace?state=new&type=slot");
  });

  test("?state=update 只剩可更新的", () => {
    const html = visibleHtml(
      adminMarketplacePage({
        user: USER,
        available: true,
        entries: [fresh, stale],
        listingStates,
        showState: "update",
      }),
    );
    expect(html).toContain("代理插槽");
    expect(html).not.toContain("全新商品");
  });

  test("沒有狀態就不畫那一排（貨架、舊呼叫端、測試都照舊）", () => {
    const html = visibleHtml(
      adminMarketplacePage({ user: USER, available: true, entries: [fresh, stale] }),
    );
    expect(html).not.toContain("進貨狀態");
  });

  test("篩到空的時候要說「沒有新商品」，不是「市集沒有資源」", () => {
    const html = visibleHtml(
      adminMarketplacePage({
        user: USER,
        available: true,
        entries: [stale],
        listingStates: { "official.slot.agent": "same" },
        showState: "new",
      }),
    );
    expect(html).toContain("沒有新商品");
  });
});
