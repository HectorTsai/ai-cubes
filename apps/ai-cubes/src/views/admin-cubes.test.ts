/**
 * Cube 資源庫頁的「安全刪除舊版」卡片（平台規劃書 §8.1）。
 *
 * 這張卡是本頁唯一的**批次破壞性操作**，所以測的不是排版好不好看，而是：
 * 沒有候選時不要留一顆按不下去的按鈕、按鈕上的數字要跟清單一致、清單要真的
 * 列出會刪掉的 `<cubeId>@<version>`、確認對話框不得省略。
 */

import { describe, expect, test } from "bun:test";
import type { CubeVersionRecord, SessionUser } from "@aicubes/shared";
import { adminCubesPage } from "./admin";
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

function version(cubeId: string, version: string): CubeVersionRecord {
  return {
    id: `cv_${cubeId}_${version}`,
    cubeId,
    version,
    type: "ai-cube",
    name: cubeId,
    manifest: {
      schemaVersion: "1.0",
      id: cubeId,
      name: cubeId,
      version,
      type: "ai-cube",
      apiVersion: "^1.0.0",
      runtime: "worker",
      entry: "dist/index.js",
      provides: [],
      requires: [],
      requiresSlots: [],
      defaultConfig: {},
    },
    zipPath: "/tmp/x.zip",
    checksum: "deadbeefdeadbeef",
    sizeBytes: 2048,
    status: "published",
    publishedAt: 1,
    createdAt: 1,
  } as unknown as CubeVersionRecord;
}

const VERSIONS = [version("official.ai.demo", "1.1.0"), version("official.ai.demo", "1.0.0")];

function page(extra: Partial<Parameters<typeof adminCubesPage>[0]> = {}): string {
  // 負向斷言只看得到畫面上的字：頁面資料（JSON）不算文案，見 `visibleHtml()`。
  return visibleHtml(adminCubesPage({ user: USER, versions: VERSIONS, installed: [], ...extra }));
}

describe("資源庫：安全刪除舊版", () => {
  test("有候選時列出數量、空間與每一個會刪掉的版本", () => {
    const html = page({
      safeDelete: { refs: ["official.ai.demo@1.0.0"], bytes: 2048 },
    });
    expect(html).toContain("安全刪除舊版");
    expect(html).toContain("可刪 1 個");
    expect(html).toContain("official.ai.demo@1.0.0");
    expect(html).toContain('action="/admin/cubes/safe-delete"');
    // 刪除不可逆：確認對話框不能省，也不能只寫「確定嗎」。
    expect(html).toContain("confirm(");
    expect(html).toContain("無法復原");
  });

  test("沒有候選時整張卡收起來，不留按不下去的按鈕", () => {
    const html = page({ safeDelete: { refs: [], bytes: 0 } });
    expect(html).not.toContain("安全刪除舊版");
    expect(html).not.toContain('action="/admin/cubes/safe-delete"');
  });

  test("每一列仍然可以單獨刪除（綁定中的不給刪）", () => {
    const html = page({ boundVersionIds: ["cv_official.ai.demo_1.0.0"] });
    expect(html).toContain('action="/admin/cubes/cv_official.ai.demo_1.1.0/delete"');
    // 1.0.0 被綁定：沒有刪除表單，只有 disabled 的按鈕與原因。
    expect(html).not.toContain('action="/admin/cubes/cv_official.ai.demo_1.0.0/delete"');
    expect(html).toContain("正被綁定使用");
  });
});
