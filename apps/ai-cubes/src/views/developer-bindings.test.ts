/**
 * 總覽頁（開發者分支）的機器人。
 *
 * 這一頁原本只有一排插槽卡片、**沒有眼睛**，所以「這個工作區現在能不能執行」
 * 在畫面上看不出來，執行時也沒有擋。這裡驗的重點是：
 *
 * 1. 眼睛的判定跟平台那顆同一套 —— 八個核心插槽都解析得到安裝才綠。
 * 2. 缺的插槽要指名道姓（連到頁內那張卡片），不是只丟一個數字。
 * 3. 部位的連結必須是**頁內錨點**。開發者沒有 `/bindings/<slot>` 那一頁，
 *    照抄平台的 `slotHref()` 會全部 404。
 */

import { describe, expect, test } from "bun:test";
import type { SessionUser } from "@aicubes/shared";
import type { SlotStatus } from "../services/bootstrap";
import { workspaceOverviewPage } from "./developer";

const USER: SessionUser = {
  id: "u-dev",
  email: "dev@example.com",
  displayName: "開發者",
  role: "developer",
  status: "active",
  workspaceId: "ws-1",
  workspaceSlug: "ws-1",
};

/** 八個核心插槽的 key／名字／部位，跟官方插槽定義一致（順序不重要）。 */
const CORE = [
  ["ai", "人工智慧插槽", "head"],
  ["agent", "代理插槽", "body"],
  ["db", "資料庫插槽", "footLeft"],
  ["store", "儲存插槽", "footRight"],
  ["auth", "驗證插槽", "badgeLeft"],
  ["policy", "政策插槽", "badgeRight"],
  ["marketplace", "市集插槽", "bagLeft"],
  ["schedule", "排程插槽", "clockRight"],
] as const;

function status(
  key: string,
  name: string,
  place: string,
  options: { bound?: boolean; error?: string | null } = {},
): SlotStatus {
  return {
    slot: key,
    name,
    nameEn: `${key}-slot`,
    hint: "",
    cubeType: `${key}-cube`,
    place: place as SlotStatus["place"],
    core: true,
    extraLinks: [],
    bound: options.bound ?? true,
    installationId: options.bound === false ? null : `inst-${key}`,
    cubeName: options.bound === false ? null : `${name} 的 Cube`,
    configured: null,
    error: options.error ?? null,
    version: options.bound === false ? null : "1.0.0",
    update: null,
  };
}

function statuses(missing: string[] = [], errors: Record<string, string> = {}): SlotStatus[] {
  return CORE.map(([key, name, place]) =>
    status(key, name, place, {
      bound: !missing.includes(key),
      error: errors[key] ?? null,
    }),
  );
}

const SLOTS = CORE.map(([key, name]) => ({
  slot: key,
  name,
  nameEn: `${key}-slot`,
  hint: "",
  mode: "bound" as const,
  installation: null,
  versions: [],
  inheritable: false,
}));

const EMPTY_STATS = { cubes: 0, skills: 0, assistants: 0, runs7d: 0 };

function page(list: SlotStatus[]): string {
  return workspaceOverviewPage({
    user: USER,
    statuses: list,
    slots: SLOTS,
    stats: EMPTY_STATS,
    runs: [],
  });
}

describe("總覽（工作區）：眼睛", () => {
  test("八個都綁好才說可以執行", () => {
    const html = page(statuses());
    expect(html).toContain("八個核心插槽都已就緒，這個工作區可以執行");
    // 頁面副標本來就會寫「還缺什麼」；這裡要比的是眼睛那一句。
    expect(html).not.toMatch(/還缺 \d+ 個插槽/);
  });

  test("缺的插槽要數對，而且指名是哪幾個", () => {
    const html = page(statuses(["db", "store"]));
    expect(html).toContain("還缺 2 個插槽，眼睛沒綠之前不能執行");
    expect(html).not.toContain("這個工作區可以執行");
    // 缺的那兩個要連到頁內自己的卡片（下方就是它的綁定表單）。
    expect(html).toContain('href="#slot-db"');
    expect(html).toContain('href="#slot-store"');
  });

  test("綁了但壞掉講的是異常，不是「還沒綁」", () => {
    const html = page(statuses([], { db: "綁定的 Cube 版本已下架" }));
    expect(html).toContain("綁定的插槽有異常，修好之前不能執行");
    expect(html).not.toMatch(/還缺 \d+ 個插槽/);
  });
});

describe("總覽（工作區）：機器人與卡片", () => {
  test("部位連結是頁內錨點，不是管理員那一頁", () => {
    const html = page(statuses());
    expect(html).toContain('href="#slot-ai"');
    expect(html).toContain('href="#slot-db"');
    // 部位是頁內錨點；`/bindings/<slot>` 只出現在表單的 action（那是同一個頁面的 POST）。
    expect(html).not.toContain('href="/bindings/');
  });

  test("每一張插槽卡片都有錨點，眼睛才跳得到", () => {
    const html = page(statuses());
    for (const [key] of CORE) expect(html).toContain(`id="slot-${key}"`);
  });
});
