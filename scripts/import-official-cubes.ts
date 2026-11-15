#!/usr/bin/env node
/**
 * 將官方 cube 目錄打包成 zip 並導入系統資料庫。
 *
 * 使用方式：
 *   bun run scripts/import-official-cubes.ts
 */

import { mkdirSync, readFileSync, writeFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { zipSync } from "fflate";
import { installCubeFromZip } from "@aicubes/cube-loader";
import { getStore, ensureJwtKey, ensureDirs } from "@aicubes/kernel";
import { loadConfig } from "../apps/ai-cubes/src/config";

const ROOT = join(import.meta.dir, "..");
const CUBES_DIR = join(ROOT, "cubes", "official");
const STORE_DIR = join(ROOT, "data");

const config = loadConfig();
ensureDirs(config.paths);

const store = getStore(config.paths.systemDb);
await ensureJwtKey(store, config.masterKey, config.paths.jwtPublicPem);

// 1. 打包所有官方 cube
const zips: { id: string; name: string; bytes: Uint8Array }[] = [];
const cubeDirs = readdirSync(CUBES_DIR).sort();

for (const dir of cubeDirs) {
  const cubePath = join(CUBES_DIR, dir);
  const files = readdirSync(cubePath);
  const fileMap: Record<string, Uint8Array> = {};

  for (const file of files) {
    const filePath = join(cubePath, file);
    if (file === "dist" && readdirSync(filePath).includes("index.js")) {
      // 將 dist/index.js 放入 zip 根目錄
      const distFiles = readdirSync(filePath);
      for (const df of distFiles) {
        fileMap[`dist/${df}`] = readFileSync(join(filePath, df));
      }
    } else {
      fileMap[file] = readFileSync(filePath);
    }
  }

  const bytes = new Uint8Array(zipSync(fileMap));
  zips.push({ id: dir, name: dir, bytes });
  console.log(`[zip] ${dir} → ${bytes.byteLength} bytes`);
}

// 2. 寫入 zip 檔案到 dist/
const distDir = join(ROOT, "dist", "cubes");
mkdirSync(distDir, { recursive: true });

for (const { id, bytes } of zips) {
  const zipPath = join(distDir, `${id}.zip`);
  writeFileSync(zipPath, bytes);
  console.log(`[write] ${zipPath}`);
}

// 3. 導入到 store
console.log(`\n[import] 開始導入 ${zips.length} 個 cube...`);

for (const { id, bytes } of zips) {
  const record = installCubeFromZip(store, config.paths, bytes);
  console.log(`[ok] ${record.name} ${record.version} (${record.type})`);
}

console.log(`\n[done] 共 ${zips.length} 個 cube 已導入 store。`);
console.log(`      前往 /admin/bindings 綁定到各插槽。`);
