#!/usr/bin/env node
/**
 * 產生官方市集 registry（`data/marketplace/`）。
 *
 * 內容：
 *   1. `cubes/official/*` 的每個 Cube 打包成 zip；
 *   2. `cubes/resources/official/*.json` 的 Skill / Assistant 原樣複製成資源檔；
 *   3. 產生 `index.json` 供 `official.marketplace.local` 讀取。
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

const ROOT = join(import.meta.dir, "..");
const CUBES_DIR = join(ROOT, "cubes", "official");
const RESOURCES_DIR = join(ROOT, "cubes", "resources", "official");
const OUT_DIR = join(ROOT, "data", "marketplace");

interface IndexEntry {
  id: string;
  name: string;
  version: string;
  type: string;
  kind: "cube" | "skill" | "assistant";
  description?: string;
  sizeBytes: number;
  checksum: string;
  file: string;
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function collectFiles(dir: string): Record<string, Uint8Array> {
  const out: Record<string, Uint8Array> = {};
  const walk = (current: string): void => {
    for (const name of readdirSync(current)) {
      if (name === ".DS_Store") continue;
      const full = join(current, name);
      if (statSync(full).isDirectory()) walk(full);
      else out[relative(dir, full).split(sep).join("/")] = new Uint8Array(readFileSync(full));
    }
  };
  walk(dir);
  return out;
}

function buildCubes(entries: IndexEntry[]): void {
  if (!existsSync(CUBES_DIR)) return;
  for (const dirName of readdirSync(CUBES_DIR).sort()) {
    const dir = join(CUBES_DIR, dirName);
    if (!statSync(dir).isDirectory()) continue;
    const manifestPath = join(dir, "cube.json");
    if (!existsSync(manifestPath)) continue;
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
      id: string;
      name: string;
      version: string;
      type: string;
      description?: string;
    };
    const bytes = new Uint8Array(zipSync(collectFiles(dir), { level: 6 }));
    const file = `${manifest.id}@${manifest.version}.zip`;
    writeFileSync(join(OUT_DIR, file), bytes);
    entries.push({
      id: manifest.id,
      name: manifest.name,
      version: manifest.version,
      type: manifest.type,
      kind: "cube",
      description: manifest.description,
      sizeBytes: bytes.byteLength,
      checksum: sha256(bytes),
      file,
    });
    console.log(`[cube] ${manifest.id}@${manifest.version} → ${bytes.byteLength} bytes`);
  }
}

function buildResources(entries: IndexEntry[]): void {
  if (!existsSync(RESOURCES_DIR)) return;
  for (const fileName of readdirSync(RESOURCES_DIR).sort()) {
    if (!fileName.endsWith(".json")) continue;
    const raw = readFileSync(join(RESOURCES_DIR, fileName));
    let parsed: { schemaVersion?: string; kind?: string; id?: string; version?: string; payload?: { name?: string } };
    try {
      parsed = JSON.parse(raw.toString("utf8"));
    } catch (error) {
      throw new Error(`${fileName} 不是合法 JSON：${(error as Error).message}`);
    }
    const kind = parsed.kind;
    if (kind !== "skill" && kind !== "assistant") {
      throw new Error(`${fileName} 的 kind 必須是 skill 或 assistant`);
    }
    if (parsed.schemaVersion !== "1.0" || !parsed.id || !parsed.version || !parsed.payload) {
      throw new Error(`${fileName} 缺少 schemaVersion / id / version / payload`);
    }
    const file = `${parsed.id}@${parsed.version}.json`;
    writeFileSync(join(OUT_DIR, file), raw);
    entries.push({
      id: parsed.id,
      name: parsed.payload.name ?? parsed.id,
      version: parsed.version,
      type: kind,
      kind,
      sizeBytes: raw.byteLength,
      checksum: sha256(new Uint8Array(raw)),
      file,
    });
    console.log(`[${kind}] ${parsed.id}@${parsed.version} → ${raw.byteLength} bytes`);
  }
}

rmSync(OUT_DIR, { recursive: true, force: true });
mkdirSync(OUT_DIR, { recursive: true });

const entries: IndexEntry[] = [];
buildCubes(entries);
buildResources(entries);

writeFileSync(join(OUT_DIR, "index.json"), `${JSON.stringify(entries, null, 2)}\n`);
console.log(`\n[done] ${entries.length} 個條目 → ${join(OUT_DIR, "index.json")}`);
