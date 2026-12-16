import { ensureDirs, ensureJwtKey, openSystemStore, setSetting } from "@aicubes/kernel";
import { seedOfficialCubes } from "@aicubes/cube-loader";
import { createApp, createInternalApp } from "./app";
import { loadConfig } from "./config";
import type { Deps } from "./config";
import { openAuditSink } from "./services/audit-sink";
import { ensureOfficialSlots } from "./services/bootstrap";
import { loadPlatformSettings } from "./services/platform-settings";
import { refreshLocaleFromSlot } from "./services/locale";
import { loadDownstreamState } from "./services/downstream";
import { loadUplineState } from "./services/upline";
import { openScheduleSource } from "./services/schedule-source";
import { startScheduleEngine } from "./services/schedule-engine";
import { startScheduleQueue } from "./services/schedule-queue";
import { seedShelf } from "./services/shelf";

const config = loadConfig();
ensureDirs(config.paths);

/**
 * 開機順序。
 *
 * 只有一個庫（`data/system.db`）：開得起來就是開得起來，沒有「工作區選哪個庫」
 * 這種問題，也沒有跨庫快取要清。
 *
 * 這裡做的每一件事都是**冪等**的，所以還沒 setup 也照跑：
 * 建表（`IF NOT EXISTS`）→ 貨架（純檔案）→ 資源庫／插槽定義／官方資源。
 * setup 第 0 步會再跑一次同樣的順序，結果一樣。
 */
const store = await openSystemStore(config.paths.systemDb);
const deps: Deps = { store, config };

await ensureJwtKey(store, config.masterKey, config.paths.jwtPublicPem);
// 站台層設定（站名、預設助手、密碼政策）要在畫出第一個頁面之前載入：
// `layout()` 讀的是這份快取，晚了就整站先用預設站名畫一次。
await loadPlatformSettings(store);
// 上線狀態（`/marketplace` 選單要不要出現）與下線的門（`/downline`）：選單是同步
// 畫的，所以開機先讀一次，之後由各自的頁面刷新。
await loadUplineState(deps);
await loadDownstreamState(deps);

// 我的貨架（`data/shelf/`）：純檔案操作，還沒 setup 也要先種好 ——
// setup 第 0 步的第一件事就是「貨架上有貨」。
const shelfSeed = seedShelf(deps, { assetsRoot: config.assetsRoot });
if (shelfSeed.added > 0) {
  console.log(`[ai-cubes] seeded ${shelfSeed.added} basic item(s) onto the shelf`);
}
for (const failure of shelfSeed.failed) {
  console.warn(`[ai-cubes] shelf seed failed: ${failure.ref} — ${failure.message}`);
}

// 官方 Cube 進資源庫（插槽仍由擁有者手動綁定）。每次開機都掃一次：
// `seedOfficialCubes()` 本身冪等（已裝的 version 會跳過）。
const seeded = await seedOfficialCubes(store, config.paths, config.assetsRoot);
if (seeded.installed.length > 0) {
  console.log(`[ai-cubes] seeded ${seeded.installed.length} official cube(s) into the library`);
}
await setSetting(store, "cubes.official_seeded", true);

// 插槽定義**從貨架**安裝：開機時只補還沒有的（升級後新增的插槽會自己出現），
// 已裝的舊版不在開機時換 —— 換版可能讓既有綁定失效，那是擁有者在 `/skeleton`
// 上按的事。setup 完成時會再跑一次（不帶 `missingOnly`）。
const slotBootstrap = await ensureOfficialSlots(deps, { missingOnly: true });
if (slotBootstrap.installed.length + slotBootstrap.updated.length > 0) {
  console.log(
    `[ai-cubes] slot definitions from the shelf: ${slotBootstrap.installed.length} installed, ` +
      `${slotBootstrap.updated.length} updated`,
  );
}
for (const failure of slotBootstrap.failed) {
  console.warn(`[ai-cubes] slot bootstrap failed: ${failure.ref} — ${failure.message}`);
}

// 語言插槽（`locale`）：把 `site.default_locale`／`supported_locales` 這份快照
// 拉回跟綁定的 Cube 一致（沒綁定就回到內建 `zh-Hant`）。`layout()` 是同步畫的，
// 所以這件事必須在第一個頁面之前做完；讀不到時只記警告、不讓平台起不來。
await refreshLocaleFromSlot(deps);

// 稽核插槽（`audit`）：選配、預設不綁。沒綁就是不做稽核，平台照常跑。
const audit = await openAuditSink(deps);
if (audit) {
  console.log(`[ai-cubes] audit sink: ${audit.cubeId}@${audit.version}`);
} else {
  console.warn(
    "[ai-cubes] audit 插槽未綁定，平台不會記錄稽核（可在 /bindings/audit 綁定一顆 audit-cube）",
  );
}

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

// `schedule` 插槽（核心）：載入綁定的 schedule-cube，之後每分鐘由引擎問一次
// 「有沒有到期的工作」。沒有綁定時引擎照樣跑，問不到工作就不做事 —— 綁定之後
// 下一個 tick 自動接上（換綁定／改設定會走 `reloadPlatformSlot`）。
await openScheduleSource(deps);
// 排程佇列 worker（v8.70）：先收斂上次跑一半的 running 並開始消化 queued，
// 再由排程引擎把到期工作繼續排進來。worker 沒有自己的 timer；引擎每個 tick
// 會踢一次，入隊與工作完成也會踢。
await startScheduleQueue(deps);
startScheduleEngine(deps);
