import { ensureDirs, ensureJwtKey, getSetting, getStore, setSetting } from "@aicubes/kernel";
import { seedOfficialCubes } from "@aicubes/cube-loader";
import { createApp, createInternalApp } from "./app";
import { loadConfig } from "./config";
import { scheduleDailyCleanup } from "./services/storage";

const config = loadConfig();
ensureDirs(config.paths);

const store = getStore(config.paths.systemDb);
await ensureJwtKey(store, config.masterKey, config.paths.jwtPublicPem);

// 首次啟動：把官方 Cube 匯入資源庫（僅一次，插槽仍由管理員手動綁定）。
if (!getSetting(store, "cubes.official_seeded", false)) {
  const seeded = seedOfficialCubes(store, config.paths, config.paths.root);
  if (seeded.installed.length > 0) {
    console.log(`[ai-cubes] seeded ${seeded.installed.length} official cube(s) into the library`);
  }
  setSetting(store, "cubes.official_seeded", true);
}

const deps = { store, config };
const publicApp = createApp(deps);
const internalApp = createInternalApp(deps);

// 對外：主網站 + 公開區。
Bun.serve({
  port: config.port,
  hostname: config.hostname,
  fetch: publicApp.fetch,
  idleTimeout: 0,
});

// 內部區：只監聽本機，不對外發布 port。
Bun.serve({
  port: config.internalPort,
  hostname: "127.0.0.1",
  fetch: internalApp.fetch,
  idleTimeout: 0,
});

console.log(`[ai-cubes] public  http://${config.hostname}:${config.port}`);
console.log(`[ai-cubes] internal http://127.0.0.1:${config.internalPort}`);

// 每日凌晨清除未被綁定且安裝超過 30 天的 Cube 版本。
scheduleDailyCleanup(deps);
