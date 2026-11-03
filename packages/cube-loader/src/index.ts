import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync, existsSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { unzipSync, zipSync } from "fflate";
import { cubeManifestSchema } from "@cubeforge/shared";
import type { CubeManifest, CubeType, CubeVersionRecord } from "@cubeforge/shared";
import { AppError } from "@cubeforge/shared";
import type { Store } from "@cubeforge/kernel";
import type { Paths } from "@cubeforge/kernel";
import { getCubeVersionByRef } from "@cubeforge/kernel";

const MAX_ZIP_BYTES = 50 * 1024 * 1024;
const MAX_UNZIPPED_BYTES = 80 * 1024 * 1024;
const RATIO_LIMIT = 200;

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

export function installCubeFromZip(
  store: Store,
  paths: Paths,
  bytes: Uint8Array,
  options: InstallOptions = {},
): CubeVersionRecord {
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

  const codeTypes: CubeType[] = ["ai-cube", "agent-cube", "db-cube", "auth-cube", "policy-cube"];
  if (codeTypes.includes(manifest.type) && !manifest.entry) {
    throw new AppError("cube.missing_entry", 400, `${manifest.type} 必須宣告 entry`);
  }
  if (manifest.entry && !entries[manifest.entry]) {
    throw new AppError("cube.missing_entry", 400, `entry 不存在：${manifest.entry}`);
  }
  if (manifest.configSchema && !entries[manifest.configSchema]) {
    throw new AppError("cube.missing_schema", 400, "configSchema 不存在");
  }
  if (manifest.type === "skill-cube" && !entries["SKILL.md"]) {
    throw new AppError("cube.missing_skill", 400, "skill-cube 必須包含 SKILL.md");
  }
  if (manifest.type !== "skill-cube" && !manifest.entry) {
    throw new AppError("cube.missing_entry", 400, "cube 必須包含可執行 entry");
  }

  const existing = getCubeVersionByRef(store, manifest.id, manifest.version);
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
  store.run(
    `INSERT INTO sys_cube_versions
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

export function installCubeFromDir(
  store: Store,
  paths: Paths,
  dir: string,
  options: InstallOptions = {},
): CubeVersionRecord {
  const files = collectFiles(dir);
  const zipped = zipSync(files, { level: 6 });
  const bytes = new Uint8Array(zipped);
  return installCubeFromZip(store, paths, bytes, options);
}

export interface OfficialSeedResult {
  installed: CubeVersionRecord[];
  skipped: CubeVersionRecord[];
}

export function seedOfficialCubes(
  store: Store,
  paths: Paths,
  root: string,
): OfficialSeedResult {
  const result: OfficialSeedResult = { installed: [], skipped: [] };
  const officialRoot = join(root, "cubes", "official");
  if (!existsSync(officialRoot)) return result;
  for (const dirName of readdirSync(officialRoot)) {
    const dir = join(officialRoot, dirName);
    if (!statSync(dir).isDirectory()) continue;
    const manifest = readManifestFromDir(dir);
    const existing = getCubeVersionByRef(store, manifest.id, manifest.version);
    if (existing) {
      result.skipped.push(existing);
      continue;
    }
    const installed = installCubeFromDir(store, paths, dir, { status: "published" });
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
