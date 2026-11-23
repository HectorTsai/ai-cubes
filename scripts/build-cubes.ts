#!/usr/bin/env node
/**
 * 產生官方市集 registry（`data/marketplace/`）。
 *
 * 內容：
 *   1. `cubes/official/*` 的每個 Cube 打包成 zip；
 *   2. `cubes/resources/official/*.json` 的 Skill / Assistant / Slot 原樣複製成資源檔；
 *   3. 每個條目的圖示複製到 `icons/<id>.png`（Cube 用 `cube.json` 的 `icon`，
 *      其餘資源用 `cubes/resources/official/icons/<檔名>.png`）；
 *   4. 產生 `index.json` 供 `official.marketplace.local` 讀取。
 *
 * 用法：`bun run build:cubes`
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
import { join, relative, sep } from "node:path";
import { zipSync } from "fflate";
import { compareVersions } from "@aicubes/shared";

const ROOT = join(import.meta.dir, "..");
const CUBES_DIR = join(ROOT, "cubes", "official");
const RESOURCES_DIR = join(ROOT, "cubes", "resources", "official");
/** 非 Cube 資源的圖示：`cubes/resources/official/icons/<資源 id>.png`。 */
const RESOURCE_ICONS_DIR = join(RESOURCES_DIR, "icons");
const OUT_DIR = join(ROOT, "data", "marketplace");
/** registry 裡的圖示一律放在這裡，`index.json` 的 `icon` 指到這個目錄。 */
const ICONS_OUT_DIR = join(OUT_DIR, "icons");
/**
 * 舊版本留在這裡，**重建 registry 時不清掉**。
 *
 * 平台自己的舊 Cube 版本會被「安全刪除／排程清理」清掉，所以「出問題時裝回舊版」
 * 唯一的可靠來源就是市集；市集不保留舊版，那個退路就不存在。檔名維持
 * `<id>@<version>.<ext>`（與目前版本同一套命名），`index.json` 的 `versions`
 * 會把它們一起列出來。
 */
const ARCHIVE_DIR = join(OUT_DIR, "archive");

/** 與 `packages/cube-loader` 的 `MAX_ICON_BYTES` 一致：128×128 PNG 約 10–20KB。 */
const MAX_ICON_BYTES = 64 * 1024;

interface IndexEntry {
  id: string;
  /** 中文主名（市集列表的主標題）。 */
  name: string;
  /** 英文副名（中文名下面那行小字）；舊資源沒填就省略，畫面退回 `id`。 */
  nameEn?: string;
  version: string;
  type: string;
  kind: "cube" | "skill" | "assistant" | "slot";
  description?: string;
  /** registry 內的圖示路徑（`icons/<id>.png`）；沒有就省略，平台退回類型圖。 */
  icon?: string;
  sizeBytes: number;
  checksum: string;
  file: string;
  /** 同一商品的歷史版本（新→舊，含目前版本）；平台用它列「其他版本」。 */
  versions?: { version: string; file: string; sizeBytes: number; checksum: string }[];
}

/** registry 檔名：`<id>@<version>.<zip|json>`。`index.json` 不符合這個規則。 */
function parsePackageFileName(
  name: string,
): { id: string; version: string; file: string } | null {
  const match = /^(.*)@([^@/]+)\.(zip|json)$/.exec(name);
  if (!match) return null;
  return { id: match[1], version: match[2], file: name };
}

/**
 * 重建前先把現有的包裝檔讀進記憶體（含 `archive/`），因為重建會清空整個目錄。
 *
 * 官方 registry 的檔案很小（每個約 20KB），全部讀進來遠比「先搬到暫存目錄、
 * 重建完再搬回來」簡單，也不會留下半途失敗的暫存狀態。
 */
function readExistingPackages(): Map<string, Uint8Array> {
  const files = new Map<string, Uint8Array>();
  if (!existsSync(OUT_DIR)) return files;
  for (const sub of ["", "archive"]) {
    const dir = sub ? join(OUT_DIR, sub) : OUT_DIR;
    if (!existsSync(dir) || !statSync(dir).isDirectory()) continue;
    for (const name of readdirSync(dir)) {
      if (!/\.(zip|json)$/.test(name) || name === "index.json") continue;
      files.set(name, new Uint8Array(readFileSync(join(dir, name))));
    }
  }
  return files;
}

/** 依版本排（新→舊）；版本字串壞掉時排到最後，不讓排序炸掉整支腳本。 */
function sortVersions<T extends { version: string }>(items: T[]): T[] {
  return [...items].sort((a, b) => {
    const cmp = compareVersions(a.version, b.version);
    if (cmp === null) return 0;
    return -cmp;
  });
}

/**
 * 把一張圖示複製進 registry，回傳 `index.json` 要用的相對路徑。
 *
 * 檔名一律用**條目 id**（而不是 Cube 目錄名）：市集條目的身分證就是 id，
 * `fetchIcon(id)` 也只需要 id 就能找到檔案。
 */
function publishIcon(id: string, source: string): string {
  if (!existsSync(source)) {
    throw new Error(`圖示不存在：${source}`);
  }
  const bytes = readFileSync(source);
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_ICON_BYTES) {
    throw new Error(`圖示 ${source} 大小必須在 1 byte–${MAX_ICON_BYTES / 1024}KB 之間`);
  }
  if (!bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    throw new Error(`圖示 ${source} 必須是 PNG`);
  }
  const file = `${id}.png`;
  writeFileSync(join(ICONS_OUT_DIR, file), bytes);
  return `icons/${file}`;
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function collectFiles(dir: string): Record<string, Uint8Array> {
  const out: Record<string, Uint8Array> = {};
  const walk = (current: string): void => {
    for (const name of readdirSync(current)) {
      // 測試檔不進套件：cube 套件的內容就是執行期需要的東西，帶測試只會變大，
      // 而且被安裝到 data/cubes 之後 `bun test` 會把 cube 的測試再掃一次。
      if (name === ".DS_Store" || name.endsWith(".test.ts") || name.endsWith(".test.js")) continue;
      const full = join(current, name);
      if (statSync(full).isDirectory()) walk(full);
      else out[relative(dir, full).split(sep).join("/")] = new Uint8Array(readFileSync(full));
    }
  };
  walk(dir);
  return out;
}

function buildCubes(entries: IndexEntry[], built: Map<string, Uint8Array>): void {
  if (!existsSync(CUBES_DIR)) return;
  for (const dirName of readdirSync(CUBES_DIR).sort()) {
    const dir = join(CUBES_DIR, dirName);
    if (!statSync(dir).isDirectory()) continue;
    const manifestPath = join(dir, "cube.json");
    if (!existsSync(manifestPath)) continue;
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
      id: string;
      name: string;
      nameEn?: string;
      version: string;
      type: string;
      description?: string;
      /** 套件內的圖示（相對路徑，只收 PNG）。 */
      icon?: string;
    };
    const bytes = new Uint8Array(zipSync(collectFiles(dir), { level: 6 }));
    const file = `${manifest.id}@${manifest.version}.zip`;
    writeFileSync(join(OUT_DIR, file), bytes);
    built.set(file, bytes);
    entries.push({
      id: manifest.id,
      name: manifest.name,
      nameEn: manifest.nameEn,
      version: manifest.version,
      type: manifest.type,
      kind: "cube",
      description: manifest.description,
      // 圖示跟著套件走：zip 裡有一份（安裝後資源庫要用），registry 也放一份
      // （還沒安裝的卡片要畫）。
      icon: manifest.icon ? publishIcon(manifest.id, join(dir, manifest.icon)) : undefined,
      sizeBytes: bytes.byteLength,
      checksum: sha256(bytes),
      file,
    });
    console.log(`[cube] ${manifest.id}@${manifest.version} → ${bytes.byteLength} bytes`);
  }
}

function buildResources(entries: IndexEntry[], built: Map<string, Uint8Array>): void {
  if (!existsSync(RESOURCES_DIR)) return;
  for (const fileName of readdirSync(RESOURCES_DIR).sort()) {
    if (!fileName.endsWith(".json")) continue;
    const raw = readFileSync(join(RESOURCES_DIR, fileName));
    let parsed: {
      schemaVersion?: string;
      kind?: string;
      id?: string;
      version?: string;
      payload?: {
        name?: string;
        nameEn?: string;
        /** Skill / Assistant 的說明。 */
        description?: string;
        /** 插槽沒有 description，`hint` 就是它的一句話說明。 */
        hint?: string;
      };
    };
    try {
      parsed = JSON.parse(raw.toString("utf8"));
    } catch (error) {
      throw new Error(`${fileName} 不是合法 JSON：${(error as Error).message}`);
    }
    const kind = parsed.kind;
    // 三種非 Cube 資源共用同一套封套：skill / assistant 寫進各自的表，
    // slot 寫進 `sys_slots`（插槽定義）。三者都是 JSON、都有版本。
    if (kind !== "skill" && kind !== "assistant" && kind !== "slot") {
      throw new Error(`${fileName} 的 kind 必須是 skill、assistant 或 slot`);
    }
    if (parsed.schemaVersion !== "1.0" || !parsed.id || !parsed.version || !parsed.payload) {
      throw new Error(`${fileName} 缺少 schemaVersion / id / version / payload`);
    }
    const file = `${parsed.id}@${parsed.version}.json`;
    writeFileSync(join(OUT_DIR, file), raw);
    built.set(file, new Uint8Array(raw));
    // 非 Cube 資源的圖示放 `cubes/resources/official/icons/<資源 id>.png`：
    // 它們的發佈物就是那個 JSON，圖示不塞進封套（型別與 DB 都不用動），
    // 由 registry 另外帶著走。
    const iconSource = join(RESOURCE_ICONS_DIR, `${parsed.id}.png`);
    entries.push({
      id: parsed.id,
      name: parsed.payload.name ?? parsed.id,
      nameEn: parsed.payload.nameEn,
      version: parsed.version,
      type: kind,
      kind,
      // 卡片與表格都要說明：Skill / Assistant 用 `description`，插槽用 `hint`。
      description: parsed.payload.description ?? parsed.payload.hint,
      icon: existsSync(iconSource) ? publishIcon(parsed.id, iconSource) : undefined,
      sizeBytes: raw.byteLength,
      checksum: sha256(new Uint8Array(raw)),
      file,
    });
    console.log(`[${kind}] ${parsed.id}@${parsed.version} → ${raw.byteLength} bytes`);
  }
}

// 先留舊檔（含 archive/），重建會把整個目錄清掉。
const existingPackages = readExistingPackages();

rmSync(OUT_DIR, { recursive: true, force: true });
mkdirSync(OUT_DIR, { recursive: true });
mkdirSync(ICONS_OUT_DIR, { recursive: true });

const entries: IndexEntry[] = [];
/** 這次重建產生的「目前版本」檔案；其餘一律視為舊版。 */
const built = new Map<string, Uint8Array>();
buildCubes(entries, built);
buildResources(entries, built);

// 舊檔（含已從來源移除的商品）通通留著，但只有這次重建的版本放在根目錄；
// 其他版本收進 archive/，`versions` 才不會跟著重建消失。
const allPackages = new Map<string, Uint8Array>(existingPackages);
for (const [name, bytes] of built) allPackages.set(name, bytes);

mkdirSync(ARCHIVE_DIR, { recursive: true });
for (const [name, bytes] of allPackages) {
  if (built.has(name)) continue;
  writeFileSync(join(ARCHIVE_DIR, name), bytes);
}

// 每個條目補上 `versions`（新→舊，含目前版本）。只列「同一商品」的檔案：
// 條目 id 是商品的身分證，不是檔名的前綴猜測。
// 舊版放在 archive/ 底下，`file` 一定要帶上目錄（市集用 `resolve(dir, file)` 讀檔）。
for (const entry of entries) {
  const versions = sortVersions(
    [...allPackages.entries()]
      .map(([name, bytes]) => {
        const parsed = parsePackageFileName(name);
        if (!parsed || parsed.id !== entry.id) return null;
        return {
          version: parsed.version,
          file: built.has(name) ? name : `archive/${name}`,
          sizeBytes: bytes.byteLength,
          checksum: sha256(bytes),
        };
      })
      .filter((item): item is NonNullable<typeof item> => item !== null),
  );
  entry.versions = versions;
}

writeFileSync(join(OUT_DIR, "index.json"), `${JSON.stringify(entries, null, 2)}\n`);
console.log(
  `\n[done] ${entries.length} 個條目、${allPackages.size} 個版本檔（archive ${allPackages.size - built.size}）→ ${join(OUT_DIR, "index.json")}`,
);
