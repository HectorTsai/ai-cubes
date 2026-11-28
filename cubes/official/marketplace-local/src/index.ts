/**
 * 我的貨架端點（`marketplace.registry` v1.0）—— 2.0.0 起改成讀貨架。
 *
 * 1.x 讀的是 `data/marketplace/`（`bun run build:cubes` 產生的 build artifact，看起來
 * 像官方市集但其實只是內建的 zip）。2.0.0 換成 `data/shelf/`：**這是「我要賣給下線的
 * 貨」**，由平台自己寫（種子、上架、下架、匯入），跟 build 產物無關，重建程式不會被清掉。
 *
 * 契約四方法不變（id、capability 也不變）：
 *   listCubes()               → 回傳 index.json 中的條目（含 kind：cube / skill / assistant / slot）
 *   fetchCube(id)             → 回傳該條目**目前版本**的檔案位元組（四類都是 zip）
 *   fetchCubeVersion(id, ver) → 回傳指定版本的檔案位元組
 *   fetchIcon(id)             → 回傳該條目的圖示（PNG），沒有就回 null
 *
 * 這個 Cube 不碰 System DB；解壓、驗證與寫入都由 Kernel 負責。
 * index.json 格式（與舊 registry 同一套欄位，所以換目錄不用換格式）：
 *   [{ "id", "name", "nameEn?", "version", "type", "kind", "description?", "icon?",
 *      "sizeBytes?", "checksum?", "file", "entitlement"?,
 *      "versions"?: [{ "version", "file", "sizeBytes"?, "checksum"? }] }]
 *
 * `version` / `file` 永遠是**最新版**；`versions` 是同一商品的歷史版本（新→舊，含最新）。
 *
 * ## 2.0.1：相對路徑接「資料目錄」，不是 `process.cwd()`
 *
 * 2.0.0 把預設值 `data/shelf` 接在 `process.cwd()` 後面。平台在資料目錄不等於工作
 * 目錄時（Docker 掛載、`AICUBES_ROOT` 指到別處）就會讀到另一個 `data/shelf` ——
 * 對外端點一直回空清單，而畫面上什麼錯都沒有。現在接 `ctx.paths.root`（loader 給的
 * 實際資料目錄），沒有 `ctx.paths` 時才退回 `process.cwd()`（舊宿主照樣能跑）。
 *
 * **含授權的商品不會被端出去。** 平台那一側（`services/shelf.ts` 的 `addToShelf`）就不
 * 讓它進 `index.json`，這裡再擋一次是因為「出貨」是最後一道門：清單被手改、或未來有人
 * 直接寫 index 時，擋在端點上才真的擋得住。只有明確 `entitlement.redistributable: true`
 * （可轉售授權）才放行——跟平台的 `isRedistributable()` 同一條規則。
 */
import { readFileSync, existsSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import type { CubeContext, CubeModule } from "@aicubes/cube-sdk";

/** 出貨授權宣告（只有 `redistributable: true` 才放行）。 */
interface ShelfEntitlement {
  redistributable?: unknown;
  [key: string]: unknown;
}

/** `index.json` 裡的一個版本（歷史版本清單）。 */
interface ShelfVersion {
  version?: unknown;
  file?: unknown;
  sizeBytes?: unknown;
  checksum?: unknown;
}

/** `index.json` 裡的一個條目（欄位照舊 registry，所以換目錄不用換格式）。 */
interface ShelfEntry {
  id?: unknown;
  name?: unknown;
  nameEn?: unknown;
  version?: unknown;
  type?: unknown;
  kind?: unknown;
  description?: unknown;
  icon?: unknown;
  sizeBytes?: unknown;
  checksum?: unknown;
  file?: unknown;
  entitlement?: ShelfEntitlement | null;
  versions?: ShelfVersion[];
}

export default {
  async create(ctx: CubeContext) {
    // `shelfDir` 是 2.0.0 的設定鍵；`registryDir` 只在「舊安裝留下的設定」裡還會出現
    // （設定是 `{...defaultConfig, ...installation.config}` 合的，舊的鍵不會被清掉），
    // 留著當退路，不要因為一個殘留的鍵就讓貨架整片空掉。
    const configured = String(ctx.config.shelfDir || ctx.config.registryDir || "data/shelf");
    // 相對路徑要接在**平台實際的資料目錄**後面：`process.cwd()` 在「資料目錄搬家」
    // 之後不是同一個地方，而那正是這個端點唯一會對外說謊的方式（回空清單）。
    const base = typeof ctx.paths?.root === "string" && ctx.paths.root ? ctx.paths.root : process.cwd();
    const dir = resolve(isAbsolute(configured) ? configured : join(base, configured));

    function readIndex(): ShelfEntry[] {
      const indexPath = join(dir, "index.json");
      if (!existsSync(indexPath)) {
        ctx.log(`no index.json at ${indexPath}; shelf is empty`);
        return [];
      }
      const parsed = JSON.parse(readFileSync(indexPath, "utf8")) as unknown;
      if (!Array.isArray(parsed)) throw new Error("index.json must be an array");
      return parsed as ShelfEntry[];
    }

    /** 只有可出貨的貨才端出去：沒有授權宣告，或明確允許轉售。 */
    function sellable(entry: ShelfEntry | null | undefined): boolean {
      const entitlement = entry && entry.entitlement;
      if (!entitlement) return true;
      return entitlement.redistributable === true;
    }

    function findSellable(id: string): ShelfEntry | null {
      const entry = readIndex().find((item) => item && item.id === id);
      if (!entry) return null;
      if (!sellable(entry)) {
        ctx.log(`entry is not redistributable, refusing to serve: ${id}`);
        return null;
      }
      return entry;
    }

    /** 貨架裡的相對路徑一律限制在 shelfDir 底下。 */
    function resolveInside(file: unknown): string {
      const target = resolve(dir, String(file));
      if (target !== dir && !target.startsWith(dir + "/")) {
        throw new Error("shelf entry escapes the shelf directory");
      }
      return target;
    }

    function versionList(entry: ShelfEntry) {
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

    /** 依版本找檔案：`versions` 有寫就用它，舊格式退回到 `<id>@<version>.<ext>`。 */
    function fileOfVersion(entry: ShelfEntry, version: string): string {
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
        return readIndex()
          .filter(sellable)
          .map((entry) => ({
            id: String(entry.id),
            name: String(entry.name ?? entry.id),
            nameEn: entry.nameEn ? String(entry.nameEn) : undefined,
            version: String(entry.version),
            type: String(entry.type),
            // 省略時視為 cube，維持舊格式相容。
            kind: entry.kind ? String(entry.kind) : "cube",
            description: entry.description ? String(entry.description) : undefined,
            sizeBytes: entry.sizeBytes ? Number(entry.sizeBytes) : undefined,
            checksum: entry.checksum ? String(entry.checksum) : undefined,
            versions: versionList(entry),
          }));
      },

      async fetchCube(id: string) {
        const entry = findSellable(id);
        if (!entry) throw new Error(`cube not found on the shelf: ${id}`);
        const file = String(entry.file ?? `${id}@${entry.version}.zip`);
        const target = resolveInside(file);
        if (!existsSync(target)) throw new Error(`package file missing: ${file}`);
        return new Uint8Array(readFileSync(target));
      },

      /**
       * 指定版本下載。沒有實作它的市集，平台就只知道目前版本
       * （安裝舊版會拿到「這個市集不保留舊版」的錯誤）。
       */
      async fetchCubeVersion(id: string, version: string) {
        const entry = findSellable(id);
        if (!entry) throw new Error(`cube not found on the shelf: ${id}`);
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
      async fetchIcon(id: string): Promise<Uint8Array | null> {
        const entry = findSellable(id);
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
} satisfies CubeModule;
