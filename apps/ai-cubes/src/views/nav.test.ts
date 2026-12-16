/**
 * 左側主選單的順序與入口（應用層規劃書 §7）。
 *
 * 三件事在這裡被釘住，因為它們都是「**改壞了不會有任何錯誤，只是選單安靜地變樣**」：
 *
 * 1. 系統管理員的入口分成兩段：`平台管理`＝總覽 → 系統設定（平台自己的東西），
 *    `預設機器人`＝Cube 資源庫 → 我的貨架 → 技能 → 助手 → 市集 → 下線
 *    （組出那顆機器人要用的東西）。插槽沒有自己的選單項：總覽頁就是插槽狀態。
 *    技能／助手**在選單裡**：左右手改成真插槽（embedding／systemone）之後，
 *    它們不再靠手當入口。
 * 2. **只有系統設定還在 `/admin` 底下**（v1.45）：其他頁面搬到頂層，選單不該再出現
 *    一個 `/admin/*` 的入口。
 * 3. `稽核` **不放進選單**：它是 `audit` 插槽的資料頁（入口在總覽頁的稽核那一列／
 *    插槽頁上）。多一個選單項目等於多一條使用者要走的路。
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { SessionUser } from "@aicubes/shared";
import type { SlotStatus } from "../services/bootstrap";
import { adminOverviewPage } from "./admin";
import { layout } from "./layout";
import { applyDownstreamState, resetDownstreamStateForTests } from "../services/downstream";
import { applyUplineState, resetUplineStateForTests } from "../services/upline";

const ADMIN: SessionUser = {
  id: "u-test",
  email: "test@example.com",
  displayName: "測試",
  role: "owner",
  status: "active",
};

/**
 * 管理員選單的入口（只取「平台管理」＋「預設機器人」兩段，不含「我的工作區」）。
 *
 * 回傳的 `groups` 是「標題 → 該段底下的連結」，`labels`／`hrefs` 則是照畫面順序
 * 攤平後的結果 —— 順序與分組都要釘，否則有人把系統設定搬去別的段也不會被擋。
 */
function adminMenu(user: SessionUser = ADMIN): {
  groups: { title: string; labels: string[]; hrefs: string[] }[];
  labels: string[];
  hrefs: string[];
} {
  const html = layout({ title: "測試", user, content: "" });
  const start = html.indexOf('data-nav-group="平台管理"');
  expect(start).toBeGreaterThan(-1);
  // 下一個 navGroup 的標題（「我的工作區」）就是區塊結尾；沒有就取到 </nav>。
  const tail = html.slice(start);
  const end = tail.search(/我的工作區|<\/nav>/);
  const block = end === -1 ? tail : tail.slice(0, end);
  const starts = [...block.matchAll(/data-nav-group="([^"]+)"/g)];
  const groups = starts.map((match, index) => {
    const from = (match.index ?? 0) + match[0].length;
    const to = index + 1 < starts.length ? (starts[index + 1]?.index ?? block.length) : block.length;
    const section = block.slice(from, to);
    const links = [...section.matchAll(/<a href="([^"]+)"[^>]*>([^<]+)<\/a>/g)];
    return {
      title: match[1] ?? "",
      labels: links.map((link) => link[2] ?? ""),
      hrefs: links.map((link) => link[1] ?? ""),
    };
  });
  const links = [...block.matchAll(/<a href="([^"]+)"[^>]*>([^<]+)<\/a>/g)];
  return {
    groups,
    hrefs: links.map((match) => match[1] ?? ""),
    labels: links.map((match) => match[2] ?? ""),
  };
}

// 選單看的是模組快取（`downstream.ts`／`upline.ts`），而其他測試檔的 route 測試
// 會呼叫 `loadDownstreamState()` 把快取換掉。只清 afterEach 的話，這檔案的第一條
// 測試會接到別人留下的狀態（乾淨的 clone／CI 上實際發生：選單莫名多出「下線」），
// 所以每條測試前後都清。
beforeEach(() => {
  resetUplineStateForTests();
  resetDownstreamStateForTests();
});

afterEach(() => {
  resetUplineStateForTests();
  resetDownstreamStateForTests();
});

describe("管理員主選單", () => {
  test("入口的順序固定，且分成「平台管理」與「預設機器人」兩段", () => {
    expect(adminMenu().groups.map((group) => [group.title, group.labels])).toEqual([
      // `API Key`（v8.60）：一台機器人一把金鑰，屬於平台管理 —— 它開的是這台
      // 機器人的對外入口，不是某個 App 的東西。
      ["平台管理", ["總覽", "API Key", "系統設定"]],
      // `題庫`（v2.02）排在「模型測試」之前：測試要從題目來。
      // `模型測試`（v2.01）排在「我的貨架」之後：它是「這顆模型值不值得用」的
      // 診斷頁，不動任何綁定，也不是插槽頁。
      ["預設機器人", ["Cube 資源庫", "我的貨架", "題庫", "模型測試", "技能", "助手"]],
    ]);
  });

  test("沒有上線就沒有「市集」：那頁顯示的是上線的貨（v1.53）", () => {
    expect(adminMenu().labels).not.toContain("市集");
    // 上線是插槽的一顆 Cube（規格 §4）：綁了才有進貨對象。
    applyUplineState({
      cubeId: "official.upline.http",
      installationId: "inst_upline",
      version: "1.0.0",
      name: "HTTP 上線",
      // 不支援申請的上線（靜態目錄、FTP）：綁了就有市集，跟 v1.53 一樣。
      canApply: false,
      application: null,
      hasToken: true,
      provides: ["ai", "agent", "systemone"],
    });
    expect(adminMenu().labels).toContain("市集");
    expect(adminMenu().groups[1]?.labels).toEqual([
      "Cube 資源庫",
      "我的貨架",
      "題庫",
      "模型測試",
      "技能",
      "助手",
      "市集",
    ]);
  });

  test("上線支援申請：同意之前沒有「市集」（規格 §4〈申請制〉）", () => {
    // 支援申請的上線：還沒同意之前，進去只會看到 401，不給入口。
    applyUplineState({
      cubeId: "official.upline.http",
      installationId: "inst_upline",
      version: "1.1.0",
      name: "HTTP 上線",
      canApply: true,
      application: {
        id: "apply000000000001",
        status: "pending",
        label: "B 店",
        createdAt: 0,
        checkedAt: null,
        decidedAt: null,
      },
      hasToken: false,
      provides: [],
    });
    expect(adminMenu().labels).not.toContain("市集");

    // 被拒絕、被撤銷同理。
    applyUplineState({
      cubeId: "official.upline.http",
      installationId: "inst_upline",
      version: "1.1.0",
      name: "HTTP 上線",
      canApply: true,
      application: {
        id: "apply000000000001",
        status: "rejected",
        label: "B 店",
        createdAt: 0,
        checkedAt: null,
        decidedAt: 1,
      },
      hasToken: false,
      provides: [],
    });
    expect(adminMenu().labels).not.toContain("市集");

    // 同意之後才出現。
    applyUplineState({
      cubeId: "official.upline.http",
      installationId: "inst_upline",
      version: "1.1.0",
      name: "HTTP 上線",
      canApply: true,
      application: {
        id: "apply000000000001",
        status: "approved",
        label: "B 店",
        createdAt: 0,
        checkedAt: 1,
        decidedAt: 1,
      },
      hasToken: true,
      provides: ["ai", "agent", "systemone"],
    });
    expect(adminMenu().labels).toContain("市集");
  });

  test("沒有門就沒有「下線」：那頁是「誰能來拿貨」，門就是這件事本身（v1.54）", () => {
    expect(adminMenu().labels).not.toContain("下線");
    // 門與貨是兩個插槽（規格 §4.11）：只綁市集插槽不會長出「下線」。
    applyDownstreamState({
      cubeId: "official.downstream.basic",
      installationId: "inst_door",
      version: "1.0.1",
      name: "下線閘門",
    });
    expect(adminMenu().labels).toContain("下線");
    // 位置在「預設機器人」最後（市集之後）：貨 → 門，順序照「我有的東西」排。
    applyUplineState({
      cubeId: "official.upline.http",
      installationId: "inst_upline",
      version: "1.0.0",
      name: "HTTP 上線",
      canApply: false,
      application: null,
      hasToken: true,
      provides: ["ai", "agent", "systemone"],
    });
    expect(adminMenu().groups[1]?.labels).toEqual([
      "Cube 資源庫",
      "我的貨架",
      "題庫",
      "模型測試",
      "技能",
      "助手",
      "市集",
      "下線",
    ]);
    expect(adminMenu().hrefs).toContain("/downline");
  });

  test("平台管理留在 /admin 底下，其他入口都是頂層路徑", () => {
    const { hrefs } = adminMenu();
    expect(hrefs).toEqual([
      "/overview",
      "/admin/keys",
      "/admin/settings",
      "/cubes",
      "/shelf",
      "/question-banks",
      "/model-tests",
      "/skills",
      "/assistants",
    ]);
    // 平台管理自己那三頁留在 `/admin`：鑰匙、站台設定、稽核設定是「這台平台」的
    // 事，不是機器人的插槽頁。其他入口一律頂層（v1.45）。
    expect(hrefs.filter((href) => href.startsWith("/admin/"))).toEqual([
      "/admin/keys",
      "/admin/settings",
    ]);
  });

  test("技能／助手在選單裡；稽核不在（那是插槽的附屬頁）", () => {
    const { hrefs } = adminMenu();
    expect(hrefs).toContain("/skills");
    expect(hrefs).toContain("/assistants");
    expect(hrefs).not.toContain("/admin/audit");
  });

  test("目前頁面會在選單裡標成選中", () => {
    const html = layout({ title: "測試", user: ADMIN, active: "/overview", content: "" });
    expect(html).toContain('class="nav-link-active">總覽<');
    // 插槽的設定頁（`/bindings/ai`）屬於總覽，也要點亮同一項，否則點進去左邊看起來像
    // 「不在任何一頁」。
    const sub = layout({ title: "測試", user: ADMIN, active: "/bindings/ai", content: "" });
    expect(sub).toContain('class="nav-link-active">總覽<');
  });
});

const EMPTY_STATS = { cubes: 0, skills: 0, assistants: 0, runs7d: 0 };

/**
 * 已安裝插槽的狀態（測試替身）。
 *
 * 插槽定義現在住在 `slots`，這一頁只吃 `SlotStatus`，所以測試不需要資料庫 ——
 * 直接把「已安裝的樣子」寫出來就好。順序、位置、名稱都跟官方插槽定義一致。
 */
function status(partial: Partial<SlotStatus> & Pick<SlotStatus, "slot" | "name" | "place">): SlotStatus {
  return {
    nameEn: `${partial.slot}-slot`,
    hint: "",
    cubeType: `${partial.slot}-cube`,
    core: true,
    bound: true,
    installationId: "inst-test",
    cubeName: `${partial.slot} Cube`,
    configured: true,
    error: null,
    version: null,
    update: null,
    extraLinks: [],
    ...partial,
  };
}

const BODY_SLOTS: SlotStatus[] = [
  status({ slot: "ai", name: "人工智慧插槽", place: "platform", part: "head" }),
  status({ slot: "agent", name: "代理插槽", place: "platform", part: "head" }),
  status({ slot: "embedding", name: "嵌入插槽", place: "platform" }),
  status({ slot: "systemone", name: "決策模型插槽", place: "platform" }),
  status({ slot: "policy", name: "政策插槽", place: "platform" }),
  status({ slot: "schedule", name: "排程插槽", place: "platform" }),
  { ...status({ slot: "db", name: "資料庫插槽", place: "public" }), core: false },
  status({ slot: "marketplace", name: "市集插槽", place: "platform" }),
  status({
    slot: "audit",
    name: "稽核插槽",
    place: "platform",
    core: false,
    extraLinks: [{ href: "/admin/audit", label: "稽核紀錄" }],
  }),
];

describe("總覽頁把技能／助手指回選單", () => {
  const slots = BODY_SLOTS;

  test("總覽頁還是找得到兩頁的入口", () => {
    const html = adminOverviewPage({ user: ADMIN, slots, stats: EMPTY_STATS, runs: [], systemDbPath: "/tmp/platform.db" });
    expect(html).toContain('href="/skills"');
    expect(html).toContain('href="/assistants"');
  });

  test("左右手是真插槽（embedding／systemone），不是 Skill／Assistant 的捷徑", () => {
    const html = adminOverviewPage({ user: ADMIN, slots, stats: EMPTY_STATS, runs: [], systemDbPath: "/tmp/platform.db" });
    // 兩隻手各自有自己的綁定頁，沒有任何 /bindings/skills 這種假插槽。
    expect(html).toContain('href="/bindings/embedding"');
    expect(html).toContain('href="/bindings/systemone"');
    expect(html).not.toContain('href="/bindings/skills"');
    expect(html).not.toContain('href="/bindings/assistants"');
  });
});

describe("總覽頁是稽核紀錄的入口", () => {
  const slots = BODY_SLOTS;

  test("稽核卡片直接連到稽核紀錄頁", () => {
    const html = adminOverviewPage({ user: ADMIN, slots, stats: EMPTY_STATS, runs: [], systemDbPath: "/tmp/platform.db" });
    expect(html).toContain('href="/admin/audit"');
    expect(html).toContain("稽核紀錄");
  });

  test("稽核卡片本身仍然是插槽的綁定與設定頁", () => {
    const html = adminOverviewPage({ user: ADMIN, slots, stats: EMPTY_STATS, runs: [], systemDbPath: "/tmp/platform.db" });
    expect(html).toContain('href="/bindings/audit"');
  });
});
