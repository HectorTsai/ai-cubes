import { join } from "node:path";
import type { PlatformStore, Paths } from "@aicubes/kernel";
import { deriveSubkey, ensureDirs, getMasterKey, resolvePaths } from "@aicubes/kernel";
import type { WorkspaceStoreRouter } from "./services/workspace-store";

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

/**
 * 應用程式的相依。
 *
 * `store` 是**代理**：它指向「這一個請求看的那個工作區的庫」。所以 400 多處
 * `deps.store.get(...)` 不必知道有幾個資料庫；只有需要**系統庫**的東西
 * （`sessions`／`workspaces`／`settings`）才要明寫 `deps.system`。
 */
export interface Deps {
  /** 當前工作區的庫（代理）。 */
  store: PlatformStore;
  /** 系統庫：`data/platform.db`，5 張表。 */
  system: PlatformStore;
  /** 工作區庫的入口與快取。 */
  workspaces: WorkspaceStoreRouter;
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
