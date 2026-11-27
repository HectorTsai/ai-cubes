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
  /** 我的貨架：`data/shelf/`（`index.json` ＋四類 zip）。它是「要賣出去的貨」，不是資源庫。 */
  shelfDir: string;
  /**
   * 上線清單的暫存：`data/cache/upline/`（規格 §4〈存放〉的第四個位置）。
   *
   * 暫存要撐過重啟，所以放檔案不放記憶體 —— 上線斷線時，「上次看到的清單」
   * 是唯一還逛得動的東西。刪掉只是變慢（下次重新抓），不影響任何資料。
   */
  uplineCacheDir: string;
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
    shelfDir: join(dataDir, "shelf"),
    uplineCacheDir: join(dataDir, "cache", "upline"),
    sharedDb: join(dataDir, "shared.db"),
    masterKeyFile: join(dataDir, "master.key"),
    jwtPublicPem: join(dataDir, "jwt-public.pem"),
  };
}

export function ensureDirs(paths: Paths): void {
  for (const dir of [
    paths.dataDir,
    paths.cubesDir,
    paths.packagesDir,
    paths.shelfDir,
    paths.uplineCacheDir,
  ]) {
    mkdirSync(dir, { recursive: true });
  }
}

export function ensureParent(file: string): void {
  mkdirSync(dirname(file), { recursive: true });
}
