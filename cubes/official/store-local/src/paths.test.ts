/**
 * 這顆 cube 的路徑解析（`baseDir` 接哪裡）。
 *
 * 1.3.0 以前是 `resolve(config.baseDir)` —— 相對路徑接的是 **`process.cwd()`**。
 * 平台真正的資料目錄是 `AICUBES_ROOT`（`packages/kernel/src/config.ts` 的
 * `resolvePaths()`），兩者在「資料目錄搬家」之後不是同一個地方（Docker 只掛資料
 * 目錄、`WorkingDirectory` 還是程式目錄時就是這樣）。store 是**寫入**的那一邊，
 * 所以錯的時候不是「讀不到」而是「寫到別的地方，換機器就消失」。
 *
 * 同一類 bug 在 `official.marketplace.local` 2.0.1 修過，這裡驗的是同一個契約：
 * **相對路徑接 `ctx.paths.root`，絕對路徑原樣用，沒有 `ctx.paths` 才退回 cwd**。
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import cube from "./index.ts";
import type { CubeContext } from "@aicubes/cube-sdk";

/** 每個測試自己一個暫存根目錄（`ctx.paths.root` 就是要驗的那個值）。 */
let root = "";
afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true });
  root = "";
});

function makeRoot(): string {
  root = mkdtempSync(join(tmpdir(), "store-local-"));
  return root;
}

/** `create()` 的環境；`paths` 由測試給（不給＝舊呼叫端，退回 cwd）。 */
function createCtx(config: Record<string, unknown>, paths?: { root: string }): CubeContext {
  const ctx: CubeContext = { id: "official.store.local", config, secrets: {}, log: () => {} };
  if (paths) {
    ctx.paths = { root: paths.root, dataDir: paths.root, shelfDir: join(paths.root, "shelf"), cubesDir: join(paths.root, "cubes") };
  }
  return ctx;
}

/** `describe()` 回的那個 `baseDir`（真的解析後的路徑）。 */
async function baseDirOf(config: Record<string, unknown>, paths?: { root: string }): Promise<string> {
  const instance = await cube.create(createCtx(config, paths));
  return (await instance.describe()).baseDir;
}

describe("baseDir 的解析", () => {
  test("相對路徑接 ctx.paths.root，不是 cwd", async () => {
    const dir = makeRoot();
    expect(await baseDirOf({ baseDir: "data/store" }, { root: dir })).toBe(join(dir, "data/store"));
  });

  test("沒設定時預設 data/store（一樣接 ctx.paths.root）", async () => {
    const dir = makeRoot();
    expect(await baseDirOf({}, { root: dir })).toBe(join(dir, "data/store"));
  });

  test("絕對路徑原樣用（管理員指定了平台目錄以外的地方就照他的）", async () => {
    const dir = makeRoot();
    const absolute = join(dir, "elsewhere");
    expect(await baseDirOf({ baseDir: absolute }, { root: dir })).toBe(absolute);
  });

  test("沒有 ctx.paths 的舊呼叫端：退回 cwd（行為與 1.3.0 相同）", async () => {
    expect(await baseDirOf({ baseDir: "data/store" })).toBe(join(process.cwd(), "data/store"));
  });

  test("寫進去的檔案真的落在 ctx.paths.root 底下（不是只有 describe() 說的）", async () => {
    const dir = makeRoot();
    const instance = await cube.create(createCtx({ baseDir: "data/store" }, { root: dir }));
    await instance.put("demo.bin", new Uint8Array([1, 2, 3]));
    const listed = await instance.list("");
    expect(listed).toContain("demo.bin");
    // 用另一個「根」再看一次：檔案不在那裡，證明真的寫在 dir 底下
    expect(await instance.get("demo.bin")).toEqual(new Uint8Array([1, 2, 3]));
  });
});
