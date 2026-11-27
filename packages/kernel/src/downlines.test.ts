/**
 * 下線名冊（`downlines`）：**誰可以來我這裡拿貨**。
 *
 * 這組測試釘住三件事，它們都是「權限」而不是「功能」：
 *
 * 1. **憑據不落地**：只存 HMAC。拿到資料庫的人不該看到能用的憑據。
 * 2. **撤銷立刻生效**：`revoked_at` 一寫，下一次驗證就失敗（列留著，畫面看得出歷史）。
 * 3. **跟 API Key 是兩條鏈**：前綴不同、表不同。下線憑據**不能**拿去 `sk_live_`
 *    的那條路驗過（否則「發一支給下線」等於順手發了「可以跑我的 agent」）。
 */
import { describe, expect, test } from "bun:test";
import { deriveSubkey, ensureDirs, getMasterKey, openStore, resolvePaths } from "@aicubes/kernel";
import type { PlatformStore } from "@aicubes/kernel";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { authenticateApiKey } from "./auth";
import {
  DEFAULT_DOWNLINE_SCOPES,
  DOWNLINE_TOKEN_PREFIX,
  authenticateDownline,
  countActiveDownlines,
  createDownline,
  downlineScopes,
  listDownlines,
  revokeDownline,
} from "./downlines";

async function openTempStore(): Promise<{ store: PlatformStore; root: string; pepper: Buffer }> {
  const root = mkdtempSync(join(tmpdir(), "aicubes-downlines-"));
  const paths = resolvePaths(root);
  ensureDirs(paths);
  const store = await openStore(paths.systemDb);
  const pepper = deriveSubkey(getMasterKey(paths.masterKeyFile), "api-key-pepper");
  return { store, root, pepper };
}

describe("下線名冊", () => {
  test("建立：明文只在回應裡，資料庫只留 HMAC 與前綴", async () => {
    const { store, root, pepper } = await openTempStore();
    try {
      const { row, plain } = await createDownline(store, { label: "A 店的機器人" }, pepper);
      expect(plain.startsWith(DOWNLINE_TOKEN_PREFIX)).toBe(true);
      expect(row.label).toBe("A 店的機器人");
      expect(row.revoked_at).toBeNull();
      expect(row.scopes).toBe(DEFAULT_DOWNLINE_SCOPES.join(","));
      // 明文的任何一段都不該出現在那一列（連前綴以外都一樣）。
      expect(JSON.stringify(row)).not.toContain(plain.slice(DOWNLINE_TOKEN_PREFIX.length));

      const stored = await store.get<{ token_hash: string; prefix: string }>(
        "SELECT token_hash, prefix FROM downlines WHERE id = ?",
        row.id,
      );
      expect(stored?.token_hash).toMatch(/^[0-9a-f]{64}$/);
      expect(stored?.prefix).toBe(`${DOWNLINE_TOKEN_PREFIX}${row.id}`);
      expect(JSON.stringify(stored)).not.toContain(plain);
    } finally {
      await store.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("驗證：對的憑據過、改了任何一個字元就失敗", async () => {
    const { store, root, pepper } = await openTempStore();
    try {
      const { row, plain } = await createDownline(store, { label: "B 店的機器人" }, pepper);
      const found = await authenticateDownline(store, plain, pepper);
      expect(found?.id).toBe(row.id);

      // 換掉最後一個字元：前綴還對得上，但 HMAC 不同。
      const tampered = `${plain.slice(0, -1)}${plain.endsWith("A") ? "B" : "A"}`;
      expect(await authenticateDownline(store, tampered, pepper)).toBeNull();
      // 前綴不對、空字串、API Key 形狀：一律不放行。
      expect(await authenticateDownline(store, `${DOWNLINE_TOKEN_PREFIX}nope_x`, pepper)).toBeNull();
      expect(await authenticateDownline(store, "", pepper)).toBeNull();
      expect(await authenticateDownline(store, "sk_live_abc_123", pepper)).toBeNull();
    } finally {
      await store.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("下線憑據不是 API Key：拿它去 API Key 那條路驗一定失敗", async () => {
    const { store, root, pepper } = await openTempStore();
    try {
      const { plain } = await createDownline(store, { label: "C 店" }, pepper);
      // `authenticateApiKey()` 只認 `sk_live_`，而且查的是 api_keys 表。
      expect(await authenticateApiKey(store, plain, pepper)).toBeNull();
    } finally {
      await store.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("驗過會記 last_used_at（撤銷判斷的依據）", async () => {
    const { store, root, pepper } = await openTempStore();
    try {
      const { plain } = await createDownline(store, { label: "D 店" }, pepper);
      await authenticateDownline(store, plain, pepper);
      const [row] = await listDownlines(store);
      expect(row.last_used_at).not.toBeNull();
    } finally {
      await store.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("撤銷：立刻失效，列留著（畫面要看得出「以前有這台」）", async () => {
    const { store, root, pepper } = await openTempStore();
    try {
      const { row, plain } = await createDownline(store, { label: "E 店" }, pepper);
      expect(await revokeDownline(store, row.id)).toBe(true);
      expect(await authenticateDownline(store, plain, pepper)).toBeNull();

      const rows = await listDownlines(store);
      expect(rows).toHaveLength(1);
      expect(rows[0].revoked_at).not.toBeNull();
      expect(countActiveDownlines(rows)).toBe(0);

      // 重複撤銷＝false（呼叫端要能分辨「撤銷了」與「本來就沒有」）。
      expect(await revokeDownline(store, row.id)).toBe(false);
      expect(await revokeDownline(store, "dl_nope")).toBe(false);
    } finally {
      await store.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("空白名字不准建立；scopes 可以指定也能解析回來", async () => {
    const { store, root, pepper } = await openTempStore();
    try {
      await expect(createDownline(store, { label: "   " }, pepper)).rejects.toThrow(/名字/);
      const { row } = await createDownline(
        store,
        { label: "只給圖示", scopes: ["marketplace:read", "icons:read"] },
        pepper,
      );
      expect(downlineScopes(row)).toEqual(["marketplace:read", "icons:read"]);
    } finally {
      await store.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
