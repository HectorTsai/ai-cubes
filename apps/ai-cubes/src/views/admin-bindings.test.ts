/**
 * 總覽頁（系統管理員分支）的「有新版可用」橫幅（平台規劃書 §4.8）。
 *
 * 這裡的重點不是排版，而是**按鈕與資訊要對得起來**：被阻擋的插槽（`db`）要列出原因
 * 但不給按鈕，可更新的插槽要送出 `slot=<key>`，而「全部更新」只算真的能更新的那幾個
 * —— 數字寫錯，管理員會以為按下去會更新 2 個、實際上只有 1 個。
 */

import { describe, expect, test } from "bun:test";
import type { SessionUser } from "@aicubes/shared";
import type { SlotUpdate } from "../services/bootstrap";
import { adminOverviewPage } from "./admin";
import { visibleHtml } from "./test-helpers";

const USER: SessionUser = {
  id: "u-test",
  email: "test@example.com",
  displayName: "測試",
  role: "system_admin",
  status: "active",
  workspaceId: null,
  workspaceSlug: null,
};

const AGENT: SlotUpdate = {
  slot: "agent",
  name: "代理插槽",
  cubeId: "official.agent.react",
  fromVersion: "1.1.0",
  toVersion: "1.2.0",
  toVersionId: "cv_agent_120",
  blockedReason: null,
};

const DB: SlotUpdate = {
  slot: "db",
  name: "資料庫插槽",
  cubeId: "official.db.sqlite",
  fromVersion: "1.2.0",
  toVersion: "1.4.0",
  toVersionId: "cv_db_140",
  blockedReason: "資料庫插槽要搬移平台資料並重啟，請從插槽頁手動改綁",
};

const EMPTY_STATS = { cubes: 0, skills: 0, assistants: 0, runs7d: 0, workspaces: 1 };

function page(updates: SlotUpdate[]): string {
  // 負向斷言只看得到畫面上的字：頁面資料（JSON）不算文案，見 `visibleHtml()`。
  return visibleHtml(
    adminOverviewPage({
      user: USER,
      updates,
      stats: EMPTY_STATS,
      runs: [],
      systemDbPath: "/tmp/platform.db",
    }),
  );
}

describe("總覽：有新版橫幅", () => {
  test("列出每一對版本，並給單一插槽的更新表單", () => {
    const html = page([AGENT]);
    expect(html).toContain("有 1 個插槽可以更新版本");
    expect(html).toContain("1.1.0 → 1.2.0");
    expect(html).toContain('action="/bindings/update"');
    expect(html).toContain('name="slot" value="agent"');
    expect(html).toContain("全部更新（1）");
  });

  test("被阻擋的插槽只寫原因，不進「全部更新」的數量，也沒有自己的按鈕", () => {
    const html = page([AGENT, DB]);
    expect(html).toContain("有 2 個插槽可以更新版本");
    expect(html).toContain("搬移平台資料");
    expect(html).toContain("全部更新（1）");
    // 兩個表單：整批一次 ＋ agent 一次。db 不該有自己的 `name="slot"`。
    expect(html.match(/action="\/bindings\/update"/g)).toHaveLength(2);
    expect(html).not.toContain('name="slot" value="db"');
  });

  test("全部都被阻擋時不畫「全部更新」", () => {
    const html = page([DB]);
    expect(html).toContain("有 1 個插槽可以更新版本");
    expect(html).not.toContain("全部更新");
  });

  test("沒有新版時不畫橫幅", () => {
    const html = page([]);
    expect(html).not.toContain("可以更新版本");
  });
});
