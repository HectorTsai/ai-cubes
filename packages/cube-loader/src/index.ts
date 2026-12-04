import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync, existsSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { unzipSync, zipSync } from "fflate";
import { cubeManifestSchema } from "@aicubes/shared";
import type { CubeManifest, CubeVersionRecord } from "@aicubes/shared";
import { AppError } from "@aicubes/shared";
import type { PlatformStore } from "@aicubes/kernel";
import type { Paths } from "@aicubes/kernel";
import { getCubeVersionByRef } from "@aicubes/kernel";

const MAX_ZIP_BYTES = 50 * 1024 * 1024;
const MAX_UNZIPPED_BYTES = 80 * 1024 * 1024;
const RATIO_LIMIT = 200;

/** 單顆 Cube 的圖示上限：128×128 的 PNG 大約 10–20KB，64KB 已經很寬。 */
export const MAX_ICON_BYTES = 64 * 1024;

/** PNG 檔頭（`\x89PNG\r\n\x1a\n`）：不看檔名，看內容，副檔名改一改騙不過。 */
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/**
 * 驗證 manifest 宣告的圖示。
 *
 * 圖示是**套件的一部分**（跟著 zip 進 `data/cubes/<id>/<version>/`），所以安裝時就
 * 要擋掉「宣告了卻沒帶」與「帶了但不是 PNG」——不然資源庫的清單會出現破圖，
 * 而且要到有人打開頁面才會發現。
 */
export function assertCubeIcon(name: string, bytes: Uint8Array | undefined): void {
  if (!bytes) {
    throw new AppError("cube.missing_icon", 400, `icon 不存在：${name}`);
  }
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_ICON_BYTES) {
    throw new AppError(
      "cube.invalid_icon",
      400,
      `圖示大小必須在 1 byte–${MAX_ICON_BYTES / 1024}KB 之間（目前 ${bytes.byteLength} bytes）`,
    );
  }
  const isPng = PNG_MAGIC.every((byte, index) => bytes[index] === byte);
  if (!isPng) {
    throw new AppError("cube.invalid_icon", 400, `圖示必須是 PNG：${name}`);
  }
}

export interface InstallOptions {
  status?: "published" | "security_hold" | "deprecated";
  publishedAt?: number | null;
}

function assertSafePath(path: string): void {
  if (
    !path ||
    path.startsWith("/") ||
    path.includes("\\") ||
    path.includes("../") ||
    path.includes("/..") ||
    path.startsWith("..") ||
    path.includes("\0")
  ) {
    throw new AppError("cube.invalid_path", 400, `不安全的檔案路徑：${path}`);
  }
}

function checksum(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export function readManifestFromDir(dir: string): CubeManifest {
  const raw = JSON.parse(readFileSync(join(dir, "cube.json"), "utf8"));
  const parsed = cubeManifestSchema.safeParse(raw);
  if (!parsed.success) {
    throw new AppError("cube.invalid_manifest", 400, "cube.json 驗證失敗", parsed.error.flatten());
  }
  return parsed.data as CubeManifest;
}

export async function installCubeFromZip(
  store: PlatformStore,
  paths: Paths,
  bytes: Uint8Array,
  options: InstallOptions = {},
): Promise<CubeVersionRecord> {
  if (bytes.byteLength > MAX_ZIP_BYTES) {
    throw new AppError("cube.too_large", 400, "zip 超過 50MB 上限");
  }
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(bytes) as Record<string, Uint8Array>;
  } catch (error) {
    throw new AppError("cube.invalid_zip", 400, `無法解壓縮：${(error as Error).message}`);
  }

  let total = 0;
  const names = Object.keys(entries);
  for (const name of names) {
    assertSafePath(name);
    total += entries[name].byteLength;
  }
  if (total > MAX_UNZIPPED_BYTES) {
    throw new AppError("cube.zip_bomb", 400, "解壓後檔案過大");
  }
  if (bytes.byteLength > 0 && total / bytes.byteLength > RATIO_LIMIT) {
    throw new AppError("cube.zip_bomb", 400, "壓縮比異常");
  }

  const manifestRaw = entries["cube.json"];
  if (!manifestRaw) throw new AppError("cube.missing_manifest", 400, "缺少 cube.json");
  let manifestJson: unknown;
  try {
    manifestJson = JSON.parse(new TextDecoder().decode(manifestRaw));
  } catch {
    throw new AppError("cube.invalid_manifest", 400, "cube.json 不是合法 JSON");
  }
  const parsed = cubeManifestSchema.safeParse(manifestJson);
  if (!parsed.success) {
    throw new AppError("cube.invalid_manifest", 400, "manifest 驗證失敗", parsed.error.flatten());
  }
  const manifest = parsed.data as CubeManifest;

  // 以 runtime 判斷是否需要 entry，避免型別白名單限制 Cube 擴充。
  if (manifest.runtime === "worker" && !manifest.entry) {
    throw new AppError("cube.missing_entry", 400, `${manifest.type} 必須宣告 entry`);
  }
  if (manifest.entry && !entries[manifest.entry]) {
    throw new AppError("cube.missing_entry", 400, `entry 不存在：${manifest.entry}`);
  }
  if (manifest.configSchema && !entries[manifest.configSchema]) {
    throw new AppError("cube.missing_schema", 400, "configSchema 不存在");
  }
  if (manifest.icon) assertCubeIcon(manifest.icon, entries[manifest.icon]);

  const existing = await getCubeVersionByRef(store, manifest.id, manifest.version);
  if (existing) {
    throw new AppError("cube.version_exists", 409, `版本已存在：${manifest.id}@${manifest.version}`);
  }

  const versionId = `cv_${manifest.id.replace(/[^a-z0-9]/g, "_")}_${manifest.version.replace(/[^0-9a-z]/g, "_")}`;
  const cubeDir = join(paths.cubesDir, manifest.id, manifest.version);
  mkdirSync(cubeDir, { recursive: true });
  for (const [name, content] of Object.entries(entries)) {
    const target = join(cubeDir, name);
    mkdirSync(join(target, ".."), { recursive: true });
    writeFileSync(target, content);
  }

  mkdirSync(paths.packagesDir, { recursive: true });
  const zipPath = join(paths.packagesDir, `${manifest.id}@${manifest.version}.zip`);
  writeFileSync(zipPath, bytes);

  const checksumHex = checksum(bytes);
  const now = Date.now();
  await store.run(
    `INSERT INTO cube_versions
      (id, cube_id, version, type, name, manifest_json, zip_path, checksum, size_bytes, status, published_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    versionId,
    manifest.id,
    manifest.version,
    manifest.type,
    manifest.name,
    JSON.stringify(manifest),
    zipPath,
    checksumHex,
    bytes.byteLength,
    options.status ?? "published",
    options.publishedAt === undefined ? now : options.publishedAt,
    now,
  );

  return {
    id: versionId,
    cubeId: manifest.id,
    version: manifest.version,
    type: manifest.type,
    name: manifest.name,
    manifest,
    zipPath,
    checksum: checksumHex,
    sizeBytes: bytes.byteLength,
    status: options.status ?? "published",
    publishedAt: options.publishedAt === undefined ? now : options.publishedAt,
    createdAt: now,
  };
}

function collectFiles(dir: string): Record<string, Uint8Array> {
  const out: Record<string, Uint8Array> = {};
  const walk = (current: string): void => {
    for (const name of readdirSync(current)) {
      // 測試檔不進套件：套件是「要安裝／要賣的東西」，測試不該跟著出貨。
      if (name.endsWith(".test.ts") || name.endsWith(".test.js")) continue;
      const full = join(current, name);
      const stat = statSync(full);
      if (stat.isDirectory()) {
        walk(full);
      } else {
        const rel = relative(dir, full).split(sep).join("/");
        out[rel] = new Uint8Array(readFileSync(full));
      }
    }
  };
  walk(dir);
  return out;
}

/**
 * 把一個 Cube 目錄打包成 zip 位元組（不寫檔、不碰 DB）。
 *
 * 抽出來給兩條路共用：安裝（`installCubeFromDir`）與貨架種子（`services/shelf.ts`）——
 * 種子放進貨架的 zip 必須跟安裝用的是**同一份**，否則「貨架上這顆」與「庫裡這顆」
 * 遲早會是兩份不同的東西。
 */
export function packCubeDir(dir: string): Uint8Array {
  return new Uint8Array(zipSync(collectFiles(dir), { level: 6 }));
}

export async function installCubeFromDir(
  store: PlatformStore,
  paths: Paths,
  dir: string,
  options: InstallOptions = {},
): Promise<CubeVersionRecord> {
  return installCubeFromZip(store, paths, packCubeDir(dir), options);
}

export interface OfficialSeedResult {
  installed: CubeVersionRecord[];
  skipped: CubeVersionRecord[];
}

export async function seedOfficialCubes(
  store: PlatformStore,
  paths: Paths,
  root: string,
): Promise<OfficialSeedResult> {
  const result: OfficialSeedResult = { installed: [], skipped: [] };
  const officialRoot = join(root, "cubes", "official");
  if (!existsSync(officialRoot)) return result;
  for (const dirName of readdirSync(officialRoot)) {
    const dir = join(officialRoot, dirName);
    if (!statSync(dir).isDirectory()) continue;
    if (!existsSync(join(dir, "cube.json"))) continue;
    const manifest = readManifestFromDir(dir);
    const existing = await getCubeVersionByRef(store, manifest.id, manifest.version);
    if (existing) {
      result.skipped.push(existing);
      continue;
    }
    const installed = await installCubeFromDir(store, paths, dir, { status: "published" });
    result.installed.push(installed);
  }
  return result;
}

export function zipPathFor(paths: Paths, cubeId: string, version: string): string {
  return join(paths.packagesDir, `${cubeId}@${version}.zip`);
}

export function cubeDirFor(paths: Paths, cubeId: string, version: string): string {
  return join(paths.cubesDir, cubeId, version);
}

export function verifyCubeChecksum(paths: Paths, cubeId: string, version: string, expected: string): boolean {
  const file = zipPathFor(paths, cubeId, version);
  if (!existsSync(file)) return false;
  const actual = checksum(new Uint8Array(readFileSync(file)));
  return actual === expected;
}

// Re-export config-schema and widgets for view rendering
import {
  parseConfigSchema,
  loadConfigSchema,
  parseConfigValues,
  configReadiness,
} from "./config-schema";
import {
  parseWidgetRef,
  serverWidget,
  SERVER_WIDGETS,
  KNOWN_WIDGET_REFS,
} from "./widgets";
import type {
  ConfigFieldKind,
  ConfigFieldOption,
  ConfigField,
  ConfigSchemaDoc,
  ConfigSchemaLoad,
  ConfigParseInput,
  ConfigParseResult,
  ConfigReadiness,
} from "./config-schema";
import type { WidgetRef, ServerWidget } from "./widgets";

// 載入 cube 模組的唯一入口（驗路徑 → import → 取 default）。見 `module.ts`。
export { loadCubeModule, cubeEntryPath, DEFAULT_CUBE_ENTRY } from "./module";

export {
  parseConfigSchema,
  loadConfigSchema,
  parseConfigValues,
  configReadiness,
  type ConfigFieldKind,
  type ConfigFieldOption,
  type ConfigField,
  type ConfigSchemaDoc,
  type ConfigSchemaLoad,
  type ConfigParseInput,
  type ConfigParseResult,
  type ConfigReadiness,
  parseWidgetRef,
  serverWidget,
  SERVER_WIDGETS,
  KNOWN_WIDGET_REFS,
  type WidgetRef,
  type ServerWidget,
};

// 外觀模板（`ui.json`）：型別、校驗器、以及跟視圖共用的 class 紀律正則。
export {
  parseUiTemplate,
  classProblem,
  PALETTE_CLASS,
  HEX_COLOR,
  DARK_VARIANT_CLASS,
  CLASS_FORBIDDEN,
  UI_TAGS,
  UI_PARTS,
  CONTROL_KINDS,
  type UiTemplate,
  type UiNode,
  type UiPart,
  type ControlKind,
  type ParseUiTemplateResult,
} from "./ui-template";
