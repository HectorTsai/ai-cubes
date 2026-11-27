/**
 * 我的貨架（`data/shelf/`）。
 *
 * **貨架是「我要賣給下線的貨」，不是資源庫。** 每筆商品一個 zip（四類都一樣），
 * 加上 `index.json` 清單；市場 cube 只拿得到設定與檔案，所以清單是檔案、不是 DB 表
 * （`docs/規格草案-單節點架構.md` §4〈下線的貨〉）。
 *
 * 三條硬規則：
 *
 * 1. **含授權的商品可以上架，但「不出貨」**（使用者 2026-11-28 更正）。
 *    貨架是「我有的貨」：買來的付費 cube 也放在這裡，只是標成「僅自用」——
 *    下線看不到（`redistributable !== true` 的條目，marketplace cube 在端點就不列、
 *    不給檔）。這裡**不擋上架**：擋在這裡，付費商品就沒有綁定入口（綁定只選貨架上的）。
 *    平台側只記錄 `entitlement`，真正的門在出貨口。
 * 2. **種子只補缺的**（冪等）。官方基本貨種一次；之後的上架／下架不會被重建蓋掉。
 * 3. **種子的來源是 repo 的 `cubes/`，不是任何 build artifact**。以前的官方 registry 由
 *    `build:cubes` 產生，重建時整個目錄清掉 —— 拿 build artifact 當貨架，重建一次使用者的
 *    貨就沒了。那個 registry 已在 v0.13 拆掉，但這條仍要守：以後任何人想「順手用產物目錄
 *    當貨架」都應該先看到這一行。
 *
 * 商品的 id 與版本會變成檔名（`<id>@<version>.zip`、`icons/<id>.png`），而匯入的
 * zip 是外部輸入 —— `addToShelf` 因此檢查字元集，不讓 `../` 這種 id 寫到貨架外面。
 */

import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { zipSync } from "fflate";
import { packCubeDir } from "@aicubes/cube-loader";
import { AppError, compareVersions } from "@aicubes/shared";
import type { ResourceEntitlement } from "@aicubes/shared";
import type { Deps } from "../config";

/** 貨架上的商品只有四類：cube／slot／skill／assistant（與市集條目同一套 `kind`）。 */
export type ShelfKind = "cube" | "slot" | "skill" | "assistant";

/** 這件貨怎麼上架的：官方種子／自己上傳的 zip／從上線市集下載。 */
export type ShelfOrigin = "official" | "import" | "marketplace";

export const SHELF_ORIGIN_LABEL: Record<ShelfOrigin, string> = {
  official: "官方基本貨",
  import: "自行上架",
  marketplace: "市集下載",
};

/**
 * 商品的付費授權宣告。形狀定義在 `@aicubes/shared`（`resourceEntitlementSchema`），
 * 這裡只是沿用同一個型別，不再抄一份。
 *
 * **刻意不叫 `license`**：`cube.json` 的 `license` 是授權字串（`internal`／`MIT`），
 * 不是付費授權。撞名的下場是官方基本貨全被當成付費商品擋掉——實作時踩過一次。
 *
 * 第一版**只存不驗**：平台照實記錄，用途是「出不出貨」——驗證（簽章、綁定
 * installation）等工作等通訊層與下線安裝路徑（§8）。
 */
export type ShelfEntitlement = ResourceEntitlement;

export interface ShelfVersion {
  version: string;
  /** 貨架目錄內的相對檔名（`<id>@<version>.zip`）。 */
  file: string;
  sizeBytes: number;
  checksum: string;
}

/**
 * `index.json` 的條目。刻意與 `MarketplaceCubeEntry` 同一套欄位——市場 cube 換
 * `shelfDir` 就能直接讀，不需要另一份轉換（§8 第 2 項）。
 */
export interface ShelfEntry {
  id: string;
  name: string;
  nameEn?: string;
  version: string;
  /** cube 用 `<slot>-cube`；其餘資源用 `skill`／`assistant`／`slot`。 */
  type: string;
  kind: ShelfKind;
  description?: string;
  /** 貨架內的圖示路徑（`icons/<id>.png`），沒有就退回類型圖。 */
  icon?: string;
  /** 授權宣告；沒有這一欄＝可自由轉發（官方基本貨、自己做的）。 */
  entitlement?: ShelfEntitlement;
  /** 這件貨怎麼上架的（畫面用來分「官方基本貨」與「自己上傳的」）。 */
  origin?: ShelfOrigin;
  sizeBytes: number;
  checksum: string;
  file: string;
  /** 同一商品的歷史版本（新→舊，含目前版本）。 */
  versions: ShelfVersion[];
}

const INDEX_FILE = "index.json";
const ICONS_DIR = "icons";

export function shelfDir(deps: Deps): string {
  return deps.config.paths.shelfDir;
}

export function shelfIndexPath(deps: Deps): string {
  return join(shelfDir(deps), INDEX_FILE);
}

/**
 * 這件貨能不能**出貨**（給下線）：沒有授權宣告，或明確允許轉售。
 *
 * 不是「能不能上架」——含授權的商品照樣上架（我買來自己用的），只是不出貨。
 */
export function isRedistributable(entitlement?: ShelfEntitlement | null): boolean {
  if (!entitlement) return true;
  return entitlement.redistributable === true;
}

/** id 與版本會變成檔名，所以只收安全字元（`../` 這種 id 不許寫到貨架外面）。 */
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const SAFE_VERSION = /^[0-9A-Za-z][0-9A-Za-z.+-]*$/;

export function assertShelfRef(id: string, version: string): void {
  if (!SAFE_ID.test(id)) {
    throw new AppError("shelf.invalid_id", 400, `商品 id 含有不允許的字元：${id}`);
  }
  if (!SAFE_VERSION.test(version)) {
    throw new AppError("shelf.invalid_version", 400, `版本號含有不允許的字元：${version}`);
  }
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function sortVersions(list: ShelfVersion[]): ShelfVersion[] {
  return [...list].sort((a, b) => {
    const cmp = compareVersions(a.version, b.version);
    return cmp === null ? 0 : -cmp;
  });
}

export function readShelfIndex(deps: Deps): ShelfEntry[] {
  const file = shelfIndexPath(deps);
  if (!existsSync(file)) return [];
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    return Array.isArray(parsed) ? (parsed as ShelfEntry[]) : [];
  } catch (error) {
    // 壞掉的清單不該讓平台起不來：當成空貨架，下一次上架會重建它。
    console.warn(`[shelf] index.json 讀不懂：${(error as Error).message}`);
    return [];
  }
}

function writeShelfIndex(deps: Deps, entries: ShelfEntry[]): void {
  mkdirSync(shelfDir(deps), { recursive: true });
  writeFileSync(shelfIndexPath(deps), `${JSON.stringify(entries, null, 2)}\n`);
}

export interface AddShelfInput {
  kind: ShelfKind;
  id: string;
  name: string;
  nameEn?: string;
  version: string;
  type: string;
  description?: string;
  entitlement?: ShelfEntitlement;
  /** 怎麼上架的（預設 `import`）。 */
  origin?: ShelfOrigin;
  /** 商品的 zip 位元組（四類都是 zip，規格 §4）。 */
  bytes: Uint8Array;
  /** 商品圖示（PNG）；有就複製到 `icons/<id>.png`。 */
  icon?: Uint8Array;
}

export interface AddShelfOutcome {
  entry: ShelfEntry;
  version: ShelfVersion;
}

/**
 * 上架（同一商品同一版本已存在就更新檔案與條目，不新增重複）。
 *
 * 含授權的商品**照樣上架**：貨架是「我有的貨」，買來的付費 cube 也在這裡，
 * 只是 `redistributable` 不是 `true` 的條目不會被 marketplace cube 端出去
 * （見檔頭規則 1）。出貨的門在端點，不在這裡。
 */
export function addToShelf(deps: Deps, input: AddShelfInput): AddShelfOutcome {
  assertShelfRef(input.id, input.version);
  const origin = input.origin ?? "import";

  mkdirSync(join(shelfDir(deps), ICONS_DIR), { recursive: true });
  const file = `${input.id}@${input.version}.zip`;
  writeFileSync(join(shelfDir(deps), file), input.bytes);

  let iconPath: string | undefined;
  if (input.icon && input.icon.byteLength > 0) {
    writeFileSync(join(shelfDir(deps), ICONS_DIR, `${input.id}.png`), input.icon);
    iconPath = `${ICONS_DIR}/${input.id}.png`;
  }

  const version: ShelfVersion = {
    version: input.version,
    file,
    sizeBytes: input.bytes.byteLength,
    checksum: sha256(input.bytes),
  };
  const entries = readShelfIndex(deps);
  const index = entries.findIndex((entry) => entry.id === input.id);
  if (index === -1) {
    const entry: ShelfEntry = {
      id: input.id,
      name: input.name,
      nameEn: input.nameEn,
      version: input.version,
      type: input.type,
      kind: input.kind,
      description: input.description,
      icon: iconPath,
      entitlement: input.entitlement,
      origin,
      sizeBytes: version.sizeBytes,
      checksum: version.checksum,
      file,
      versions: [version],
    };
    entries.push(entry);
    writeShelfIndex(deps, entries);
    return { entry, version };
  }

  const entry = entries[index];
  const versions = entry.versions.filter((item) => item.version !== input.version);
  versions.push(version);
  entry.versions = sortVersions(versions);
  entry.version = input.version;
  entry.file = file;
  entry.sizeBytes = version.sizeBytes;
  entry.checksum = version.checksum;
  if (input.name) entry.name = input.name;
  if (input.nameEn) entry.nameEn = input.nameEn;
  if (input.type) entry.type = input.type;
  if (input.description) entry.description = input.description;
  if (iconPath) entry.icon = iconPath;
  if (input.entitlement) entry.entitlement = input.entitlement;
  // 同一件貨可能先從市集下載、之後自己上傳新版；記最後一次是怎麼來的。
  entry.origin = origin;
  writeShelfIndex(deps, entries);
  return { entry, version };
}

/**
 * 下架。`version` 省略＝整個商品下架（檔案與圖示一起刪）；指定版本就只拿掉那一版，
 * 還有其他版本時把「目前版本」指到最新的那一版。
 *
 * 回傳 `null`＝貨架上本來就沒有這個東西（呼叫端要能分辨「刪掉了」與「沒東西」）。
 */
export function removeFromShelf(
  deps: Deps,
  id: string,
  version?: string,
): { removed: boolean } {
  const entries = readShelfIndex(deps);
  const index = entries.findIndex((entry) => entry.id === id);
  if (index === -1) return { removed: false };
  const entry = entries[index];

  const targets = version
    ? entry.versions.filter((item) => item.version === version)
    : entry.versions;
  if (targets.length === 0) return { removed: false };
  for (const item of targets) {
    rmSync(join(shelfDir(deps), item.file), { force: true });
  }

  if (version) {
    entry.versions = entry.versions.filter((item) => item.version !== version);
    if (entry.versions.length === 0) {
      entries.splice(index, 1);
      rmSync(join(shelfDir(deps), ICONS_DIR, `${id}.png`), { force: true });
    } else {
      const current = entry.versions[0];
      entry.version = current.version;
      entry.file = current.file;
      entry.sizeBytes = current.sizeBytes;
      entry.checksum = current.checksum;
    }
  } else {
    entries.splice(index, 1);
    rmSync(join(shelfDir(deps), ICONS_DIR, `${id}.png`), { force: true });
  }

  writeShelfIndex(deps, entries);
  return { removed: true };
}

export interface SeedShelfOptions {
  /**
   * 官方基本貨的來源（repo 根目錄）。預設用 `paths.root`——正式執行是 repo 根；
   * 測試請明確傳 `PROJECT_ROOT`，暫存 root 底下沒有 `cubes/`。
   */
  assetsRoot?: string;
}

export interface SeedShelfResult {
  added: number;
  skipped: number;
  failed: { ref: string; message: string }[];
}

function readPng(dir: string, rel: string | undefined): Uint8Array | undefined {
  if (!rel) return undefined;
  const full = join(dir, rel);
  if (!existsSync(full)) return undefined;
  return new Uint8Array(readFileSync(full));
}

/**
 * 種入官方基本貨（四類）：cube 用 `packCubeDir`（與安裝同一份 bytes），
 * slot／skill／assistant 包成 `entry.json` 的 zip。已存在的 id@version 一律跳過。
 */
export function seedShelf(deps: Deps, options: SeedShelfOptions = {}): SeedShelfResult {
  const root = options.assetsRoot ?? deps.config.paths.root;
  const result: SeedShelfResult = { added: 0, skipped: 0, failed: [] };
  const have = new Set(readShelfIndex(deps).flatMap((entry) => entry.versions.map((v) => `${entry.id}@${v.version}`)));

  const cubesRoot = join(root, "cubes", "official");
  const resourcesRoot = join(root, "cubes", "resources", "official");
  // 兩邊都不在＝`assetsRoot` 指到不是程式根目錄（`AICUBES_ROOT` 換過、Docker 只掛了
  // `data/`…）。這時貨架會「成功但種 0 件」，而貨架是自舉唯一的來源 —— 新機開起來
  // 就是一片空白，卻沒有任何錯誤訊息。寧可講出來。
  if (!existsSync(cubesRoot) && !existsSync(resourcesRoot)) {
    result.failed.push({
      ref: root,
      message: "找不到 cubes/：官方基本貨不在這個目錄，assetsRoot 要指向程式根目錄（不是資料目錄）",
    });
    return result;
  }

  if (existsSync(cubesRoot)) {
    for (const dirName of readdirSync(cubesRoot).sort()) {
      const dir = join(cubesRoot, dirName);
      if (!statSync(dir).isDirectory()) continue;
      const manifestPath = join(dir, "cube.json");
      if (!existsSync(manifestPath)) continue;
      try {
        const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
          id: string;
          name?: string;
          nameEn?: string;
          version: string;
          type: string;
          description?: string;
          icon?: string;
          entitlement?: ShelfEntitlement;
        };
        const ref = `${manifest.id}@${manifest.version}`;
        if (have.has(ref)) {
          result.skipped += 1;
          continue;
        }
        const shelved = addToShelf(deps, {
          kind: "cube",
          id: manifest.id,
          name: manifest.name ?? manifest.id,
          nameEn: manifest.nameEn,
          version: manifest.version,
          type: manifest.type,
          description: manifest.description,
          entitlement: manifest.entitlement,
          origin: "official",
          bytes: packCubeDir(dir),
          icon: readPng(dir, manifest.icon),
        });
        if (shelved) result.added += 1;
      } catch (error) {
        result.failed.push({ ref: dirName, message: (error as Error).message });
      }
    }
  }

  const resourceIcons = join(resourcesRoot, "icons");
  if (existsSync(resourcesRoot)) {
    for (const fileName of readdirSync(resourcesRoot).sort()) {
      if (!fileName.endsWith(".json")) continue;
      try {
        const raw = new Uint8Array(readFileSync(join(resourcesRoot, fileName)));
        const envelope = JSON.parse(new TextDecoder().decode(raw)) as {
          kind?: string;
          id?: string;
          version?: string;
          payload?: { name?: string; nameEn?: string; description?: string; hint?: string };
          entitlement?: ShelfEntitlement;
        };
        const kind = envelope.kind;
        if (kind !== "slot" && kind !== "skill" && kind !== "assistant") {
          throw new Error(`kind 必須是 slot／skill／assistant（實際：${kind ?? "空"}）`);
        }
        if (!envelope.id || !envelope.version) throw new Error("缺少 id 或 version");
        const ref = `${envelope.id}@${envelope.version}`;
        if (have.has(ref)) {
          result.skipped += 1;
          continue;
        }
        const shelved = addToShelf(deps, {
          kind,
          id: envelope.id,
          name: envelope.payload?.name ?? envelope.id,
          nameEn: envelope.payload?.nameEn,
          version: envelope.version,
          type: kind,
          description: envelope.payload?.description ?? envelope.payload?.hint,
          entitlement: envelope.entitlement,
          origin: "official",
          bytes: new Uint8Array(zipSync({ "entry.json": raw }, { level: 6 })),
          icon: readPng(resourceIcons, `${envelope.id}.png`),
        });
        if (shelved) result.added += 1;
      } catch (error) {
        result.failed.push({ ref: fileName, message: (error as Error).message });
      }
    }
  }

  return result;
}
