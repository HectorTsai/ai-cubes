/**
 * 找 cube 的檔案在哪。
 *
 * Cube 有兩個住處：
 *
 * 1. `data/cubes/<cubeId>/<version>/` —— 從市集或資源庫安裝的（權威版本）。
 * 2. `cubes/official/<slug>/` —— 隨程式附帶的（只看目錄名，不看版本）。
 *
 * 三個 loader（稽核、排程、排程動作的通用呼叫）都要做同一件事，所以在這裡
 * 收一份：先找安裝目錄，找不到才退回隨程式附帶的那一份。
 *
 * 為什麼不把 audit-sink 那一段直接搬過來：那個 loader 已經上線、有自己的
 * 錯誤處理與測試；這次只讓新的 loader 共用，避免一次改動動到正在運作的稽核。
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { CubeManifest } from "@aicubes/shared";
import type { Deps } from "../config";

/** `official.audit.jsonl` → `audit-jsonl`（隨程式附帶的目錄名）。 */
export function cubeSlug(cubeId: string): string {
  return cubeId.replace(/^official\./, "").replace(/\./g, "-");
}

/** 候選目錄，順序就是優先序。 */
export function cubeDirCandidates(deps: Deps, cubeId: string, version: string): string[] {
  return [
    join(deps.config.paths.cubesDir, cubeId, version),
    join(deps.config.paths.root, "cubes", "official", cubeSlug(cubeId)),
  ];
}

export function readCubeManifest(dir: string): CubeManifest {
  return JSON.parse(readFileSync(join(dir, "cube.json"), "utf8")) as CubeManifest;
}

/** 找到含 `cube.json` 的那個目錄；都沒有就 `null`。 */
export function resolveCubeDir(
  deps: Deps,
  cubeId: string,
  version: string,
): { dir: string; manifest: CubeManifest } | null {
  for (const dir of cubeDirCandidates(deps, cubeId, version)) {
    if (existsSync(join(dir, "cube.json"))) {
      return { dir, manifest: readCubeManifest(dir) };
    }
  }
  return null;
}

/** 隨程式附帶的那個官方 cube 的版本（沒有就 `null`）。 */
export function shippedCubeVersion(deps: Deps, slug: string): string | null {
  const dir = join(deps.config.paths.root, "cubes", "official", slug);
  if (!existsSync(join(dir, "cube.json"))) return null;
  try {
    return readCubeManifest(dir).version;
  } catch {
    return null;
  }
}
