import { join } from "node:path";
import type { Store, Paths } from "@cubeforge/kernel";
import { deriveSubkey, ensureDirs, getMasterKey, resolvePaths } from "@cubeforge/kernel";

/** 單一 Ai-Cubes 服務的執行期設定：主網站 / 公開區 / 內部區共用同一程序。 */
export interface AppConfig {
  /** 對外服務（主網站 + 公開區）的埠。 */
  port: number;
  hostname: string;
  publicUrl: string;
  /** 內部區（/internal/v1/*）的埠，只綁定 127.0.0.1。 */
  internalPort: number;
  nodeId: string;
  paths: Paths;
  masterKey: Buffer;
  apiKeyPepper: Buffer;
  masterKeyFile: string;
}

export interface Deps {
  store: Store;
  config: AppConfig;
}

export function loadConfig(): AppConfig {
  const paths = resolvePaths();
  ensureDirs(paths);
  const masterKey = getMasterKey(paths.masterKeyFile);
  return {
    port: Number(process.env.CUBEFORGE_PORT || 8787),
    hostname: process.env.CUBEFORGE_HOST || "0.0.0.0",
    publicUrl: process.env.CUBEFORGE_PUBLIC_URL || "http://localhost:8787",
    internalPort: Number(process.env.CUBEFORGE_INTERNAL_PORT || 8788),
    nodeId: process.env.CUBEFORGE_NODE_ID || "node-01",
    paths,
    masterKey,
    apiKeyPepper: deriveSubkey(masterKey, "api-key-pepper"),
    masterKeyFile: join(paths.dataDir, "master.key"),
  };
}
