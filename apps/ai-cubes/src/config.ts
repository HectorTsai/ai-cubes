import { join } from "node:path";
import type { PlatformStore, Paths } from "@aicubes/kernel";
import { deriveSubkey, ensureDirs, getMasterKey, resolvePaths } from "@aicubes/kernel";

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
  store: PlatformStore;
  config: AppConfig;
}

export function loadConfig(): AppConfig {
  const paths = resolvePaths();
  ensureDirs(paths);
  const masterKey = getMasterKey(paths.masterKeyFile);
  return {
    port: Number(process.env.AICUBES_PORT || 7000),
    hostname: process.env.AICUBES_HOST || "0.0.0.0",
    publicUrl: process.env.AICUBES_PUBLIC_URL || "http://localhost:7000",
    internalPort: Number(process.env.AICUBES_INTERNAL_PORT || 8788),
    nodeId: process.env.AICUBES_NODE_ID || "node-01",
    paths,
    masterKey,
    apiKeyPepper: deriveSubkey(masterKey, "api-key-pepper"),
    masterKeyFile: join(paths.dataDir, "master.key"),
  };
}
