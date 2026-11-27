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
  MAX_APPLICATIONS_PER_SOURCE,
  applyDownline,
  authenticateDownline,
  countActiveDownlines,
  createDownline,
  downlineScopes,
  listDownlineApplications,
  listDownlines,
  pruneApplicationsForSource,
  revokeDownline,
} from "./downlines";
import { generateDeviceKeyPair } from "./crypto";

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


/**
 * 申請表的保留策略。
 *
 * 這一組釘住的是「申請端點免認證，所以列數必須有界」這件事。原本
 * `MAX_PENDING_APPLICATIONS` 只數 `pending`，而同一台重送會把上一筆標成
 * `superseded`（永不刪除）——所以固定 `source` 打一萬次＝ pending 永遠 1、
 * 申請表多一萬列。加上保留策略之後，整張表是被證明的有界。
 */
async function seedDecidedRow(
  store: PlatformStore,
  input: { id: string; source: string; createdAt: number },
): Promise<void> {
  await store.run(
    `INSERT INTO downline_applications (id, label, note, source, public_key, status, created_at)
     VALUES (?, '歷史', '', ?, '-----BEGIN PUBLIC KEY-----x-----END PUBLIC KEY-----', 'superseded', ?)`,
    input.id,
    input.source,
    input.createdAt,
  );
}

describe("申請表的保留策略（免認證端點的列數上限）", () => {
  test("同一台一直重送：pending 永遠一筆，已決定的歷史壓在 3 筆", async () => {
    const { store, root } = await openTempStore();
    try {
      const { publicPem } = generateDeviceKeyPair();
      const source = "http://localhost:7000";
      for (let i = 0; i < 6; i += 1) {
        await applyDownline(store, {
          id: `apply_keep_${i}`.padEnd(24, "0"),
          label: "一直重送的機器人",
          source,
          publicKey: publicPem,
        });
      }
      const rows = await listDownlineApplications(store);
      expect(rows.filter((row) => row.status === "pending")).toHaveLength(1);
      expect(rows.filter((row) => row.status !== "pending")).toHaveLength(
        MAX_APPLICATIONS_PER_SOURCE,
      );
      // 上界是「一筆 pending ＋ N 筆歷史」——不管外面打幾次。
      expect(rows.length).toBe(MAX_APPLICATIONS_PER_SOURCE + 1);
    } finally {
      await store.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("留最新不是留最舊（時間用欄位講清楚，不靠同毫秒的插入順序）", async () => {
    const { store, root } = await openTempStore();
    try {
      const source = "http://ordered";
      for (let i = 0; i < 5; i += 1) {
        await seedDecidedRow(store, { id: `old_row_${i}`.padEnd(24, "0"), source, createdAt: 1000 + i });
      }
      const removed = await pruneApplicationsForSource(store, source, 3);
      expect(removed).toBe(2);
      const kept = await store.all<{ id: string }>(
        "SELECT id FROM downline_applications WHERE source = ? ORDER BY created_at ASC",
        source,
      );
      // 1000／1001 被削掉，1002／1003／1004 留著。
      expect(kept.map((row) => row.id)).toEqual([
        "old_row_2".padEnd(24, "0"),
        "old_row_3".padEnd(24, "0"),
        "old_row_4".padEnd(24, "0"),
      ]);
    } finally {
      await store.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("pending 一定不會被保留策略刪掉（那是有人在等按的那一筆）", async () => {
    const { store, root } = await openTempStore();
    try {
      const { publicPem } = generateDeviceKeyPair();
      const source = "http://localhost:7001";
      await applyDownline(store, {
        id: "apply_pending_only_01",
        label: "還沒決定",
        source,
        publicKey: publicPem,
      });
      // 保留量削到 0：已決定的全清，但 pending 一定要留著。
      await pruneApplicationsForSource(store, source, 0);
      const rows = await listDownlineApplications(store);
      expect(rows).toHaveLength(1);
      expect(rows[0].status).toBe("pending");
    } finally {
      await store.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("不同來源各算各的：一台狂送不會擠掉另一台的歷史", async () => {
    const { store, root } = await openTempStore();
    try {
      const { publicPem } = generateDeviceKeyPair();
      for (let i = 0; i < 5; i += 1) {
        await applyDownline(store, {
          id: `a_noisy_${i}`.padEnd(24, "0"),
          label: "吵的那台",
          source: "http://noisy",
          publicKey: publicPem,
        });
      }
      await applyDownline(store, {
        id: "b_quiet_0000000000000000",
        label: "安靜的那台",
        source: "http://quiet",
        publicKey: publicPem,
      });
      const quiet = await store.all<{ id: string }>(
        "SELECT id FROM downline_applications WHERE source = 'http://quiet'",
      );
      expect(quiet).toHaveLength(1);
    } finally {
      await store.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
