/**
 * Official local-directory marketplace cube (marketplace.registry v1.0).
 *
 * 契約只有兩個方法：
 *   listCubes()      → 回傳 index.json 中的條目（含 kind：cube / skill / assistant）
 *   fetchCube(id)    → 回傳該條目的檔案位元組（Cube 是 zip，Skill / Assistant 是 JSON）
 *
 * 這個 Cube 不碰 System DB；解壓、驗證與寫入都由 Kernel 負責。
 * index.json 格式：[{ "id", "name", "version", "type", "description?", "sizeBytes?", "checksum?", "file" }]
 */
import { readFileSync, existsSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";

export default {
  async create(ctx) {
    const dir = resolve(
      isAbsolute(String(ctx.config.registryDir || ""))
        ? String(ctx.config.registryDir)
        : join(process.cwd(), String(ctx.config.registryDir || "data/marketplace")),
    );

    function readIndex() {
      const indexPath = join(dir, "index.json");
      if (!existsSync(indexPath)) {
        ctx.log(`no index.json at ${indexPath}; marketplace is empty`);
        return [];
      }
      const parsed = JSON.parse(readFileSync(indexPath, "utf8"));
      if (!Array.isArray(parsed)) throw new Error("index.json must be an array");
      return parsed;
    }

    return {
      async listCubes() {
        return readIndex().map((entry) => ({
          id: String(entry.id),
          name: String(entry.name ?? entry.id),
          version: String(entry.version),
          type: String(entry.type),
          // 省略時視為 cube，維持舊 registry 相容。
          kind: entry.kind ? String(entry.kind) : "cube",
          description: entry.description ? String(entry.description) : undefined,
          sizeBytes: entry.sizeBytes ? Number(entry.sizeBytes) : undefined,
          checksum: entry.checksum ? String(entry.checksum) : undefined,
        }));
      },

      async fetchCube(id) {
        const entry = readIndex().find((item) => item.id === id);
        if (!entry) throw new Error(`cube not found in marketplace: ${id}`);
        const file = String(entry.file ?? `${id}@${entry.version}.zip`);
        // 只允許讀取 registryDir 底下的檔案。
        const target = resolve(dir, file);
        if (target !== dir && !target.startsWith(dir + "/")) {
          throw new Error("registry entry escapes the marketplace directory");
        }
        if (!existsSync(target)) throw new Error(`package file missing: ${file}`);
        return new Uint8Array(readFileSync(target));
      },
    };
  },
};
