/**
 * Official local filesystem store-cube (MVP).
 * 平台不託管檔案；此為本機目錄儲存 provider，開發者須自備 store-cube。
 */
import { mkdirSync, readFileSync, writeFileSync, rmSync, existsSync, readdirSync } from "node:fs";
import { isAbsolute, join, resolve, sep } from "node:path";
import type { CubeContext, CubeModule } from "@aicubes/cube-sdk";

/** `store.provider ^1.0` 的介面（平台只用這幾個方法）。 */
export interface LocalStoreInstance {
  put(key: string, bytes: Uint8Array): Promise<{ key: string; size: number }>;
  get(key: string): Promise<Uint8Array | null>;
  delete(key: string): Promise<{ key: string }>;
  list(prefix?: string): Promise<string[]>;
  describe(): Promise<{ engine: string; baseDir: string; note: string }>;
}

export default {
  async create(ctx: CubeContext): Promise<LocalStoreInstance> {
    // 相對路徑要接在**平台實際的資料目錄**後面（`ctx.paths.root` ＝ `AICUBES_ROOT`），
    // 不是 `process.cwd()`。這兩者在「資料目錄搬家」（Docker 掛載、`AICUBES_ROOT`
    // 指到別處）之後不是同一個地方，而 store 是**寫入**的那一邊：接 cwd 的版本會
    // 把使用者上傳的檔案寫到一個平台上層備份不會備到、換機器就消失的目錄，而且
    // 畫面上完全看不出來（`describe()` 會顯示那個錯的路徑，看起來一切正常）。
    // 同一類 bug 在 `official.marketplace.local` 2.0.1 修過（貨架接 cwd → 對外回空
    // 清單），這裡是 1.3.1。
    const configured = String(ctx.config.baseDir || "data/store");
    const root = typeof ctx.paths?.root === "string" && ctx.paths.root ? ctx.paths.root : process.cwd();
    const baseDir = resolve(isAbsolute(configured) ? configured : join(root, configured));

    const resolveKey = (key: string): string => {
      const target = resolve(baseDir, String(key));
      if (target !== baseDir && !target.startsWith(baseDir + sep)) {
        throw new Error(`store key escapes base dir: ${key}`);
      }
      return target;
    };

    return {
      async put(key, bytes) {
        const target = resolveKey(key);
        mkdirSync(join(target, ".."), { recursive: true });
        writeFileSync(target, bytes);
        return { key, size: bytes.length };
      },
      async get(key) {
        const target = resolveKey(key);
        return existsSync(target) ? new Uint8Array(readFileSync(target)) : null;
      },
      async delete(key) {
        const target = resolveKey(key);
        if (existsSync(target)) rmSync(target, { force: true });
        return { key };
      },
      async list(prefix = "") {
        const target = resolveKey(prefix);
        return existsSync(target) ? readdirSync(target) : [];
      },
      async describe() {
        return {
          engine: "local-fs",
          baseDir,
          note: "平台不託管檔案；開發者須自備 store-cube。",
        };
      },
    };
  },
} satisfies CubeModule;
