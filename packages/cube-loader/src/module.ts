/**
 * 把「已安裝的 cube 版本」載成模組。
 *
 * 這支存在的原因是：同一個動作（驗路徑 → `import()` → 取 `default ?? mod`）
 * 以前在七個地方各寫一次，每份的錯誤處理與路徑檢查都不太一樣：
 *
 *   - `cubeDirFor()` + `join(dir, entry)` + `existsSync`（三支）
 *   - `resolve(dir, entry)` + `startsWith(...)`（一支）
 *   - 直接相信 `plan.ai.entry`（一支，但有 `assertInside`）
 *
 * 載入器只該有一種：路徑必須落在版本目錄內、檔案必須存在、`default` 或模組
 * 本身要能當物件用。其餘的差異（要不要 `create`、要不要 `probe`）交給呼叫端
 * 用 `typeof` 判斷 —— 那些是**功能**，不是載入。
 *
 * @module
 */

import { existsSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import type { CubeModule } from "@aicubes/cube-sdk";
import type { CubeVersionRecord } from "@aicubes/shared";
import type { Paths } from "@aicubes/kernel";

/** 沒宣告入口時沿用的舊慣例。 */
export const DEFAULT_CUBE_ENTRY = "dist/index.js";

/**
 * 版本目錄裡那個入口檔的絕對路徑。
 *
 * `entry` 來自 manifest（外部輸入）：`../../` 就能讀到資料目錄外面，所以一定
 * 要用「resolve 後必須在版本目錄底下」比對，不能只看字串前綴。
 *
 * 這裡刻意自己算 `cubesDir/<id>/<version>` 而不用 `cubeDirFor()`：那支住在
 * `index.ts`，而 `index.ts` 會 re-export 這個檔案 —— 互相 import 會讓載入順序
 * 變成看不見的依賴。只有一行的路徑組合不值得換那個風險。
 */
export function cubeEntryPath(
  paths: Paths,
  version: Pick<CubeVersionRecord, "cubeId" | "version" | "manifest">,
): string {
  const dir = resolve(join(paths.cubesDir, version.cubeId, version.version));
  const entry = version.manifest.entry || DEFAULT_CUBE_ENTRY;
  const file = resolve(join(dir, entry));
  if (file !== dir && !file.startsWith(dir + sep)) {
    throw new Error(`cube 入口路徑不合法（跑到版本目錄外面）：${entry}`);
  }
  return file;
}

/**
 * 載入一顆 cube 的模組。
 *
 * 一律回傳物件：ESM 的 `default` 優先，沒有的話整份模組本身就是那個物件
 * （cube 兩種寫法都有人用，官方 cube 是 `export default { ... }`）。
 *
 * **不快取**：`import()` 在 Bun 底下本來就按路徑快取模組，這裡多做一層只會
 * 讓「換版本後載到舊的」這種事更難查。需要的話由呼叫端自己記（例如設定頁的
 * `capabilityCache` 就是按版本 id 記的）。
 */
export async function loadCubeModule(
  paths: Paths,
  version: Pick<CubeVersionRecord, "cubeId" | "version" | "manifest">,
): Promise<CubeModule> {
  const file = cubeEntryPath(paths, version);
  if (!existsSync(file)) {
    throw new Error(
      `找不到 Cube 的入口檔案（${version.manifest.entry || DEFAULT_CUBE_ENTRY}）：這個版本可能沒匯入完整`,
    );
  }
  const mod = (await import(pathToFileURL(file).href)) as { default?: CubeModule } & CubeModule;
  const cube = (mod.default ?? mod) as CubeModule;
  if (typeof cube !== "object" || cube === null) {
    throw new Error(`cube 的入口沒有匯出物件（${version.cubeId}@${version.version}）`);
  }
  return cube;
}
