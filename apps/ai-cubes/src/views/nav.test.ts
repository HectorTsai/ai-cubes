/**
 * 左側主選單的順序與入口（應用層規劃書 §7）。
 *
 * 兩件事在這裡被釘住，因為它們都是「**改壞了不會有任何錯誤，只是選單安靜地變樣**」：
 *
 * 1. 系統管理員的六個入口有固定順序：總覽 → 平台綁定 → Cube 資源庫 → 市集 →
 *    使用者 → 系統設定。
 * 2. `Skills`／`Assistant`／`稽核` **不放進選單**：前兩頁是平台綁定頁左右手的
 *    捷徑，稽核是 `audit` 插槽的資料頁（入口在平台綁定的稽核卡片上）。少了這些
 *    斷言，之後有人「順手補回選單」也不會被擋；多一個選單項目等於多一條使用者
 *    要走的路，所以兩端一起驗：選單沒有、平台綁定頁一定進得去。
 */

import { describe, expect, test } from "bun:test";
import type { SessionUser } from "@aicubes/shared";
import type { SlotStatus } from "../services/bootstrap";
import { adminBindingsPage } from "./admin";
import { layout } from "./layout";

const ADMIN: SessionUser = {
  id: "u-test",
  email: "test@example.com",
  displayName: "測試",
  role: "system_admin",
  status: "active",
  workspaceId: null,
  workspaceSlug: null,
};

/** 管理員後台的選單區塊（只取「平台管理」那一段，不含「我的工作區」）。 */
function adminMenu(user: SessionUser = ADMIN): { labels: string[]; hrefs: string[] } {
  const html = layout({ title: "測試", user, content: "" });
  const start = html.indexOf("平台管理");
  expect(start).toBeGreaterThan(-1);
  // 下一個 navGroup 的標題（「我的工作區」）就是區塊結尾；沒有就取到 </nav>。
  const tail = html.slice(start);
  const end = tail.search(/我的工作區|<\/nav>/);
  const block = end === -1 ? tail : tail.slice(0, end);
  const links = [...block.matchAll(/<a href="([^"]+)"[^>]*>([^<]+)<\/a>/g)];
  return {
    hrefs: links.map((match) => match[1] ?? ""),
    labels: links.map((match) => match[2] ?? ""),
  };
}

describe("管理員主選單", () => {
  test("六個入口的順序固定", () => {
    expect(adminMenu().labels).toEqual([
      "總覽",
      "綁定",
      "Cube 資源庫",
      "市集",
      "使用者",
      "系統設定",
    ]);
  });

  test("Skills／Assistant／稽核 不放進選單", () => {
    const { hrefs } = adminMenu();
    expect(hrefs).not.toContain("/admin/skills");
    expect(hrefs).not.toContain("/admin/assistants");
    expect(hrefs).not.toContain("/admin/audit");
  });

  test("目前頁面會在選單裡標成選中", () => {
    const html = layout({ title: "測試", user: ADMIN, active: "/bindings", content: "" });
    expect(html).toContain('class="nav-link-active">綁定<');
    // 插槽子頁（`/bindings/ai`）也要點亮同一項，否則點進去左邊看起來像「不在任何一頁」。
    const sub = layout({ title: "測試", user: ADMIN, active: "/bindings/ai", content: "" });
    expect(sub).toContain('class="nav-link-active">綁定<');
  });
});

/**
 * 已安裝插槽的狀態（測試替身）。
 *
 * 插槽定義現在住在 `sys_slots`，這一頁只吃 `SlotStatus`，所以測試不需要資料庫 ——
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
  status({ slot: "ai", name: "人工智慧插槽", place: "head" }),
  status({ slot: "agent", name: "代理插槽", place: "body" }),
  status({ slot: "db", name: "資料庫插槽", place: "footLeft" }),
  status({ slot: "store", name: "儲存插槽", place: "footRight" }),
  status({ slot: "auth", name: "驗證插槽", place: "badgeLeft" }),
  status({ slot: "policy", name: "政策插槽", place: "badgeRight" }),
  status({ slot: "marketplace", name: "市集插槽", place: "rack" }),
  status({
    slot: "audit",
    name: "稽核插槽",
    place: "rack",
    core: false,
    extraLinks: [{ href: "/admin/audit", label: "稽核紀錄" }],
  }),
];

describe("平台綁定頁是 Skills／Assistant 的入口", () => {
  const slots = BODY_SLOTS;

  test("機器人的左右手直接連到兩頁", () => {
    const html = adminBindingsPage({ user: ADMIN, slots });
    expect(html).toContain('href="/admin/skills"');
    expect(html).toContain('href="/admin/assistants"');
  });

  test("兩隻手是「捷徑」，不是插槽，所以沒有任何綁定路由", () => {
    const html = adminBindingsPage({ user: ADMIN, slots });
    expect(html).not.toContain('href="/bindings/skills"');
    expect(html).not.toContain('href="/bindings/assistants"');
  });
});

describe("平台綁定頁是稽核紀錄的入口", () => {
  const slots = BODY_SLOTS;

  test("稽核卡片直接連到稽核紀錄頁", () => {
    const html = adminBindingsPage({ user: ADMIN, slots });
    expect(html).toContain('href="/admin/audit"');
    expect(html).toContain("稽核紀錄");
  });

  test("稽核卡片本身仍然是插槽的綁定與設定頁", () => {
    const html = adminBindingsPage({ user: ADMIN, slots });
    expect(html).toContain('href="/bindings/audit"');
  });
});
