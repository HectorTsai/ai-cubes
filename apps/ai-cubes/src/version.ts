/**
 * 產品版本：**對外只有這一個號**（畫面上寫成 `v0.1.0`）。
 *
 * 兩個來源，優先序如下：
 * 1. `AICUBES_VERSION`：docker-compose 用它決定映像 tag，也把它傳進容器
 *    （`docker-compose.yml` 的 `environment`），所以容器裡顯示的字就是實際
 *    部署的那個 tag。
 * 2. 根目錄 `package.json` 的 `version`：直接從原始碼跑（`bun run start`）時用它。
 *
 * 兩者不同步時**顯示以 env 為準**（那才是你實際跑著的映像）。根 `package.json`、
 * `.env.example` 與 `docker-compose.yml` 的預設值由 `version.test.ts` 釘在一起，
 * 改版號要一起改。
 *
 * 規劃書的版號（平台 v8.73／應用層 v2.11.x）是另一回事，不要拿來當這個值。
 */
import rootPackage from "../../../package.json";

const SOURCE_VERSION = String(rootPackage.version ?? "0.0.0");

export function appVersion(env: Record<string, string | undefined> = process.env): string {
  const fromEnv = env.AICUBES_VERSION?.trim();
  return fromEnv || SOURCE_VERSION;
}

/** 畫面上統一的寫法：`v` ＋ 版本號。 */
export function versionLabel(env: Record<string, string | undefined> = process.env): string {
  return `v${appVersion(env)}`;
}
