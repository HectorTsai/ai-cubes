import { ensureDirs, ensureJwtKey, getStore } from "@cubeforge/kernel";
import { createApp, createInternalApp } from "./app";
import { loadConfig } from "./config";

const config = loadConfig();
ensureDirs(config.paths);

const store = getStore(config.paths.systemDb);
await ensureJwtKey(store, config.masterKey, config.paths.jwtPublicPem);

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
