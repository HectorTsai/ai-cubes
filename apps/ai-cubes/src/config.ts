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
  /**
   * **程式資產**的根目錄（`cubes/official`、`cubes/resources` 在這裡）。
   *
   * 跟 `paths.root` 不同：那是**資料**目錄（`AICUBES_ROOT`，可換、可掛載）。
   * 官方基本貨隨程式附帶，Docker 也只把程式碼放進映像，所以它永遠跟著程式碼走。
   * 以前把兩者混用，`AICUBES_ROOT` 一換就「貨架種 0 件」而畫面沒有明顯錯誤。
   */
  assetsRoot: string;
  masterKey: Buffer;
  apiKeyPepper: Buffer;
  masterKeyFile: string;
}

/**
 * 應用程式的相依。
 *
 * 單節點之後**只有一個庫**（`data/system.db`）：`store` 就是它，所有
 * `deps.store.get(...)` 都落到同一個連線。以前那個「依請求切工作區」的代理
 * 已經拿掉（`AsyncLocalStorage` 一起）。
 */
export interface Deps {
  /** 唯一的資料庫（`data/system.db`）。 */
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
    assetsRoot: join(import.meta.dir, "..", "..", ".."),
    masterKey,
    apiKeyPepper: deriveSubkey(masterKey, "api-key-pepper"),
    masterKeyFile: join(paths.dataDir, "master.key"),
  };
}
