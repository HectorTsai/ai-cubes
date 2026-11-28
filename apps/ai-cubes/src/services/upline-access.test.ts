/**
 * 「給不給下線用」的存放（`settings` 的 `upline.access.<slot>`）。
 *
 * 這裡只驗**讀寫與壞值的退路**：路由與對外廣告在 `routes/upline-access.test.ts`，
 * 畫面在 `views/upline-share.test.ts`。
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { ensureDirs, getSetting, openStore, resolvePaths, setSetting } from "@aicubes/kernel";
import type { PlatformStore } from "@aicubes/kernel";
import {
  UPLINE_ACCESS_DEFAULT,
  loadUplineAccess,
  saveUplineAccess,
  uplineAccessFor,
  uplineAccessKey,
} from "./upline-access";

let root: string;
let store: PlatformStore;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "aicubes-upline-access-"));
  const paths = resolvePaths(root);
  ensureDirs(paths);
  store = await openStore(paths.systemDb);
});

afterAll(async () => {
  await store?.close();
  rmSync(root, { recursive: true, force: true });
});

test("沒設定過就是 fallback：與加這個開關之前的行為一致", async () => {
  expect(UPLINE_ACCESS_DEFAULT).toBe("fallback");
  for (const slot of ["ai", "agent", "systemone"]) {
    expect(await uplineAccessFor(store, slot)).toBe("fallback");
  }
  expect(await loadUplineAccess(store)).toEqual({
    ai: "fallback",
    agent: "fallback",
    systemone: "fallback",
  });
});

test("存了讀得回來，而且只寫這一顆的 key", async () => {
  await saveUplineAccess(store, "agent", "off");
  expect(await uplineAccessFor(store, "agent")).toBe("off");
  expect(await uplineAccessFor(store, "ai")).toBe("fallback");
  expect(await getSetting<string>(store, uplineAccessKey("agent"), "")).toBe("off");
  // 只留一個 key，不是把整組設定抄一份。
  expect(await getSetting<string>(store, uplineAccessKey("ai"), "未寫")).toBe("未寫");
});

test("手改壞的值退回預設，不是讓整台的上線清單變空", async () => {
  await setSetting(store, uplineAccessKey("systemone"), "only");
  expect(await uplineAccessFor(store, "systemone")).toBe("fallback");
});

test("不是可繼承的插槽就丟錯：不留下一個永遠不會被讀的 key", async () => {
  await expect(saveUplineAccess(store, "policy", "off")).rejects.toThrow(/不是可以給下線/);
  await expect(saveUplineAccess(store, "ai", "only" as never)).rejects.toThrow(/不認識/);
  expect(await getSetting<string>(store, uplineAccessKey("policy"), "未寫")).toBe("未寫");
});
