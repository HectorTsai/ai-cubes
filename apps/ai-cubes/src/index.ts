import { ensureDirs, ensureJwtKey, setSetting } from "@aicubes/kernel";
import { seedOfficialCubes } from "@aicubes/cube-loader";
import { createApp, createInternalApp } from "./app";
import { loadConfig } from "./config";
import type { Deps } from "./config";
import { createStoreProxy, openWorkspaceStores } from "./services/workspace-store";
import { openAuditSink } from "./services/audit-sink";
import { adoptLegacyOfficialResources, ensureOfficialSlots } from "./services/bootstrap";
import { loadPlatformSettings } from "./services/platform-settings";
import { loadDownstreamState } from "./services/downstream";
import { loadUplineState } from "./services/upline";
import { openScheduleSource } from "./services/schedule-source";
import { startScheduleEngine } from "./services/schedule-engine";
import { seedShelf } from "./services/shelf";

const config = loadConfig();
ensureDirs(config.paths);

/**
 * 開機順序（`docs/規格草案-工作區資料庫.md` §4、§5）：
 *
 * 1. 開系統庫 `data/platform.db`（5 張表，sqlite）。
 * 2. 問它「系統工作區是哪一個」。**沒有就是還沒 setup**：照樣起服務，
 *    所有路由會把人導去 `/setup`。
 * 3. 有的話，進到那個工作區的上下文，才去碰它的庫（資源庫、插槽、稽核、排程）。
 */
const workspaces = await openWorkspaceStores(config.paths, config.masterKey);
const deps: Deps = {
  store: createStoreProxy(workspaces),
  system: workspaces.system,
  workspaces,
  config,
};

const systemWorkspace = await workspaces.systemWorkspace();
const systemStore = await workspaces.systemWorkspaceStore();

if (!systemWorkspace || !systemStore) {
  console.log("[ai-cubes] 尚未 setup：開 http://localhost:%d/setup 建立平台", config.port);
} else {
  console.log(
    `[ai-cubes] 系統工作區 ${systemWorkspace.slug}（${systemWorkspace.id}）· ` +
      `db ${String(JSON.parse(systemWorkspace.db ?? "{}").cubeId ?? "?")}`,
  );

  await workspaces.run(systemWorkspace.id, async () => {
    // 系統庫的東西（金鑰、站台設定）不跟著工作區跑；它們只有一份。
    await ensureJwtKey(deps.system, config.masterKey, config.paths.jwtPublicPem);
    // 站台層設定（站名、開放註冊、預設助手、密碼政策）要在畫出第一個頁面之前載入：
    // `layout()` 讀的是這份快取，晚了就整站先用預設站名畫一次。
    await loadPlatformSettings(deps.system);
    // 上線狀態（`/marketplace` 選單要不要出現）。跟站台設定同一個快取模式：
    // 選單是同步畫的，所以開機先讀一次，之後由 `/marketplace` 那條路由刷新。
    await loadUplineState(deps);
    // 下線的門（`/downline` 選單要不要出現）：同上，選單是同步畫的。
    await loadDownstreamState(deps);

    // 把官方 Cube 匯入**這個工作區**的資源庫（插槽仍由管理員手動綁定）。每次開機
    // 都掃一次：`seedOfficialCubes()` 本身冪等（已裝的 version 會跳過），升級後
    // 新增的官方 Cube（例如 audit-cube）才進得了資源庫。
    const seeded = await seedOfficialCubes(deps.store, config.paths, config.paths.root);
    if (seeded.installed.length > 0) {
      console.log(`[ai-cubes] seeded ${seeded.installed.length} official cube(s) into the library`);
    }
    await setSetting(deps.system, "cubes.official_seeded", true);

    // 我的貨架（`data/shelf/`）：第一次啟動／新資料庫時種入官方基本貨（四類）。
    // 種子只補缺的（冪等），之後的上架／下架不會被開機蓋掉。
    const shelfSeed = seedShelf(deps, { assetsRoot: config.paths.root });
    if (shelfSeed.added > 0) {
      console.log(`[ai-cubes] seeded ${shelfSeed.added} basic item(s) onto the shelf`);
    }
    for (const failure of shelfSeed.failed) {
      console.warn(`[ai-cubes] shelf seed failed: ${failure.ref} — ${failure.message}`);
    }

    // 插槽定義也住在工作區庫（`slots`），**從貨架**安裝（2.0.0 起不再繞經內建市集，
    // 那個市集讀的就是這個貨架）。開機時只補**還沒有的**插槽定義：涵蓋第一次啟動、
    // 「資料庫被搬到新機器」，以及「升級後多了一個新插槽」（`upline`／`downstream`）。
    // 已經裝過的舊版不在開機時自動換 —— 換版可能讓現有綁定失效（規格 §4.9），
    // 那是管理員在 `/skeleton` 上按的事。setup 完成時會再跑一次（不帶 `missingOnly`），
    // 把貨架上當下的版本補齊。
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

    // 舊的官方 Skill / Assistant 沒有來源版本（這次改版之前裝的）：補上之後市集頁才
    // 比得出「有新版」。只有真的有缺欄位的列才會去打市集，補完就只是一句 SELECT。
    const adopted = await adoptLegacyOfficialResources(deps);
    if (adopted.adopted.length > 0) {
      console.log(
        `[ai-cubes] stamped source version on ${adopted.adopted.length} official resource(s)`,
      );
    }
    for (const failure of adopted.failed) {
      console.warn(`[ai-cubes] resource source adoption failed: ${failure.ref} — ${failure.message}`);
    }

    // 稽核插槽（`audit`）：**選配、預設不綁**。開機時只載入管理員已經綁好的 Cube；
    // 沒綁就讓它維持未綁定（剛 setup 完的狀態），不代綁 —— 要稽核請到 `/bindings/audit`
    // 選一顆。載入失敗就是「這次不記稽核」，平台照常跑，不退回 audit_logs
    // （見 services/audit-sink.ts）。
    const audit = await openAuditSink(deps);
    if (audit) {
      console.log(`[ai-cubes] audit sink: ${audit.cubeId}@${audit.version}`);
    } else {
      console.warn(
        "[ai-cubes] audit 插槽未綁定，平台不會記錄稽核（可在 /bindings/audit 綁定一顆 audit-cube）",
      );
    }
  });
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
//
// 它跟其他平台東西一樣屬於**系統工作區**，所以還沒有工作區（尚未 setup）時
// 不能啟動：那時 `deps.store` 解析不到任何庫。
if (systemWorkspace && systemStore) {
  await workspaces.run(systemWorkspace.id, async () => {
    await openScheduleSource(deps);
  });
  startScheduleEngine(deps);
}
