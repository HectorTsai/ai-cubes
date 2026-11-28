/**
 * Official local filesystem store-cube (MVP).
 * 平台不託管檔案；此為本機目錄儲存 provider，開發者須自備 store-cube。
 */
import { mkdirSync, readFileSync, writeFileSync, rmSync, existsSync, readdirSync } from "node:fs";
import { join, resolve, sep } from "node:path";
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
    const baseDir = resolve(String(ctx.config.baseDir || "data/store"));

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
