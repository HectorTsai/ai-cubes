import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

export interface Paths {
  root: string;
  dataDir: string;
  /** 系統庫：`data/platform.db`（5 張表，sqlite，不經 cube）。 */
  platformDb: string;
  /** 舊版平台資料庫檔名；只給測試當暫存檔用，產品路徑不再寫它。 */
  systemDb: string;
  cubesDir: string;
  packagesDir: string;
  sharedDb: string;
  masterKeyFile: string;
  jwtPublicPem: string;
}

export function resolvePaths(root = process.env.AICUBES_ROOT || process.cwd()): Paths {
  const dataDir = join(root, "data");
  return {
    root,
    dataDir,
    platformDb: join(dataDir, "platform.db"),
    systemDb: join(dataDir, "system.db"),
    cubesDir: join(dataDir, "cubes"),
    packagesDir: join(dataDir, "cubes", "packages"),
    sharedDb: join(dataDir, "shared.db"),
    masterKeyFile: join(dataDir, "master.key"),
    jwtPublicPem: join(dataDir, "jwt-public.pem"),
  };
}

export function ensureDirs(paths: Paths): void {
  for (const dir of [paths.dataDir, paths.cubesDir, paths.packagesDir]) {
    mkdirSync(dir, { recursive: true });
  }
}

export function ensureParent(file: string): void {
  mkdirSync(dirname(file), { recursive: true });
}
