/**
 * Official local-directory marketplace cube (marketplace.registry v1.0).
 *
 * 契約有四個方法：
 *   listCubes()               → 回傳 index.json 中的條目（含 kind：cube / skill / assistant / slot）
 *   fetchCube(id)             → 回傳該條目**目前版本**的檔案位元組（Cube 是 zip，其餘是 JSON）
 *   fetchCubeVersion(id, ver) → 回傳指定版本的檔案位元組（v1.4 起；舊平台不會呼叫）
 *   fetchIcon(id)             → 回傳該條目的圖示（PNG），沒有就回 null
 *
 * 這個 Cube 不碰 System DB；解壓、驗證與寫入都由 Kernel 負責。
 * index.json 格式：
 *   [{ "id", "name", "nameEn?", "version", "type", "description?", "icon?",
 *      "sizeBytes?", "checksum?", "file",
 *      "versions"?: [{ "version", "file", "sizeBytes"?, "checksum"? }] }]
 *
 * `version` / `file` 永遠是**最新版**（舊平台只看這兩個欄位，所以不能拿掉）；
 * `versions` 是同一商品的歷史版本（新→舊，含最新），平台用它列出「其他版本」與
 * 安裝舊版。沒有 `versions` 的舊 registry 只會被當成「只有目前版本」。
 *
 * `name` 是中文主名、`nameEn` 是英文副名（全小寫 kebab-case）；平台把兩行都畫出來，
 * 舊 registry 沒有 `nameEn` 就退回 id。這裡只做欄位搬運，不改名字。
 * `icon` 是 registry 內的相對路徑（`icons/<id>.png`）：舊 registry 沒有這一欄，
 * 平台就退回類型圖，不會壞。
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

    /** registry 裡的相對路徑一律限制在 registryDir 底下。 */
    function resolveInside(file) {
      const target = resolve(dir, String(file));
      if (target !== dir && !target.startsWith(dir + "/")) {
        throw new Error("registry entry escapes the marketplace directory");
      }
      return target;
    }

    function versionList(entry) {
      const list = Array.isArray(entry.versions) ? entry.versions : [];
      return list
        .filter((item) => item && typeof item.version === "string")
        .map((item) => ({
          version: String(item.version),
          file: item.file ? String(item.file) : undefined,
          sizeBytes: item.sizeBytes ? Number(item.sizeBytes) : undefined,
          checksum: item.checksum ? String(item.checksum) : undefined,
        }));
    }

    /** 依版本找檔案：`versions` 有寫就用它，舊 registry 退回到 `<id>@<version>.<ext>`。 */
    function fileOfVersion(entry, version) {
      const found = versionList(entry).find((item) => item.version === version);
      if (found?.file) return found.file;
      if (version === String(entry.version)) {
        return String(entry.file ?? `${entry.id}@${entry.version}.zip`);
      }
      // 沒有 file 的舊格式：依商品種類猜副檔名，兩種都試。
      for (const ext of ["zip", "json"]) {
        const candidate = `${entry.id}@${version}.${ext}`;
        if (existsSync(resolveInside(candidate))) return candidate;
      }
      return `${entry.id}@${version}.zip`;
    }

    return {
      async listCubes() {
        return readIndex().map((entry) => ({
          id: String(entry.id),
          name: String(entry.name ?? entry.id),
          nameEn: entry.nameEn ? String(entry.nameEn) : undefined,
          version: String(entry.version),
          type: String(entry.type),
          // 省略時視為 cube，維持舊 registry 相容。
          kind: entry.kind ? String(entry.kind) : "cube",
          description: entry.description ? String(entry.description) : undefined,
          sizeBytes: entry.sizeBytes ? Number(entry.sizeBytes) : undefined,
          checksum: entry.checksum ? String(entry.checksum) : undefined,
          versions: versionList(entry),
        }));
      },

      async fetchCube(id) {
        const entry = readIndex().find((item) => item.id === id);
        if (!entry) throw new Error(`cube not found in marketplace: ${id}`);
        const file = String(entry.file ?? `${id}@${entry.version}.zip`);
        const target = resolveInside(file);
        if (!existsSync(target)) throw new Error(`package file missing: ${file}`);
        return new Uint8Array(readFileSync(target));
      },

      /**
       * 指定版本下載。舊平台不會呼叫這個方法；沒有實作它的第三方市集，
       * 平台就只知道目前版本（安裝舊版會拿到「這個市集不保留舊版」的錯誤）。
       */
      async fetchCubeVersion(id, version) {
        const entry = readIndex().find((item) => item.id === id);
        if (!entry) throw new Error(`cube not found in marketplace: ${id}`);
        const file = fileOfVersion(entry, String(version));
        const target = resolveInside(file);
        if (!existsSync(target)) {
          throw new Error(`version file missing: ${file}`);
        }
        return new Uint8Array(readFileSync(target));
      },

      /**
       * 條目自己的圖示；沒宣告 `icon` 或檔案不見了就回 null（平台退回類型圖）。
       * 圖示是二進位，所以不放進 `listCubes()` 的清單裡，按需要才讀一次。
       */
      async fetchIcon(id) {
        const entry = readIndex().find((item) => item.id === id);
        const file = entry && entry.icon ? String(entry.icon) : "";
        if (!file) return null;
        const target = resolveInside(file);
        if (!existsSync(target)) {
          ctx.log(`icon file missing for ${id}: ${file}`);
          return null;
        }
        return new Uint8Array(readFileSync(target));
      },
    };
  },
};
