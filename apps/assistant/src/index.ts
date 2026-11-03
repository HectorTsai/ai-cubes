import { ensureDirs, ensureJwtKey, getStore, isBootstrapComplete } from "@cubeforge/kernel";
import { createApp } from "./app";
import { loadAssistantConfig } from "./config";

const config = loadAssistantConfig();
ensureDirs(config.paths);

const store = getStore(config.paths.systemDb);
if (isBootstrapComplete(store)) {
  await ensureJwtKey(store, config.masterKey, config.paths.jwtPublicPem);
}

const app = createApp({ store, config });

export default {
  port: config.port,
  hostname: config.hostname,
  fetch: app.fetch,
  idleTimeout: 0,
};
