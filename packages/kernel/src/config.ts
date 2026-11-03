import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

export interface Paths {
  root: string;
  dataDir: string;
  systemDb: string;
  cubesDir: string;
  packagesDir: string;
  workspacesDir: string;
  sharedDb: string;
  masterKeyFile: string;
  jwtPublicPem: string;
}

export function resolvePaths(root = process.env.CUBEFORGE_ROOT || process.cwd()): Paths {
  const dataDir = join(root, "data");
  return {
    root,
    dataDir,
    systemDb: join(dataDir, "system.db"),
    cubesDir: join(dataDir, "cubes"),
    packagesDir: join(dataDir, "cubes", "packages"),
    workspacesDir: join(dataDir, "workspaces"),
    sharedDb: join(dataDir, "shared.db"),
    masterKeyFile: join(dataDir, "master.key"),
    jwtPublicPem: join(dataDir, "jwt-public.pem"),
  };
}

export function ensureDirs(paths: Paths): void {
  for (const dir of [paths.dataDir, paths.cubesDir, paths.packagesDir, paths.workspacesDir]) {
    mkdirSync(dir, { recursive: true });
  }
}

export function ensureParent(file: string): void {
  mkdirSync(dirname(file), { recursive: true });
}
