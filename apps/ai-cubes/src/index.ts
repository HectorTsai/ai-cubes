import { ensureDirs, ensureJwtKey, setSetting } from "@aicubes/kernel";
import { seedOfficialCubes } from "@aicubes/cube-loader";
import { createApp, createInternalApp } from "./app";
import { loadConfig } from "./config";
import { ensurePlatformDbBinding, openPlatformDatabase } from "./services/platform-db";
import { migrateAuditToSink, openAuditSink } from "./services/audit-sink";
import { adoptLegacyOfficialResources, ensureOfficialSlots } from "./services/bootstrap";
import { loadPlatformSettings } from "./services/platform-settings";
import { openScheduleSource } from "./services/schedule-source";
import { startScheduleEngine } from "./services/schedule-engine";

const config = loadConfig();
ensureDirs(config.paths);

// 平台自己的資料由 `db` 插槽的綁定決定放在哪（預設 official.db.sqlite →
// data/system.db）。開機的第一手資訊是 data/platform.json，因為「資料在哪個
// 資料庫」不能存在它自己描述的資料庫裡。
const platformDb = await openPlatformDatabase(config.paths);
const store = platformDb.store;
console.log(
  `[ai-cubes] platform db: ${platformDb.pointer.cubeId}@${platformDb.pointer.version} ` +
    `(${String(platformDb.describe.engine ?? "unknown")})`,
);

await ensureJwtKey(store, config.masterKey, config.paths.jwtPublicPem);

// 站台層設定（站名、開放註冊、預設助手、密碼政策）要在畫出第一個頁面之前載入：
// `layout()` 讀的是這份快取，晚了就整站先用預設站名畫一次。
await loadPlatformSettings(store);

// 把官方 Cube 匯入資源庫（插槽仍由管理員手動綁定）。每次開機都掃一次：
// `seedOfficialCubes()` 本身冪等（已裝的 version 會跳過），升級後新增的官方
// Cube（例如 audit-cube）才進得了資源庫，不必等管理員手動匯入。
const seeded = await seedOfficialCubes(store, config.paths, config.paths.root);
if (seeded.installed.length > 0) {
  console.log(`[ai-cubes] seeded ${seeded.installed.length} official cube(s) into the library`);
}
await setSetting(store, "cubes.official_seeded", true);

const deps = { store, config };

// 插槽定義也住在資料庫（`sys_slots`），由市集資源安裝。開機時只在「一個都沒有」
// 的情況下補一次：涵蓋第一次啟動與「資料庫被搬到新機器」，又不會每次開機都打市集。
// setup 完成時會再跑一次（不帶 `onlyIfEmpty`），把市集當下的版本補齊。
const slotBootstrap = await ensureOfficialSlots(deps, { onlyIfEmpty: true });
if (slotBootstrap.installed.length > 0) {
  console.log(
    `[ai-cubes] installed ${slotBootstrap.installed.length} slot definition(s) from the marketplace`,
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

// `db` 插槽的綁定不讓管理員「之後再綁」：沒有平台資料庫就跑不起來，所以開機
// 時直接補上，指向實際在用的那個 db-cube。
await ensurePlatformDbBinding(deps, platformDb.pointer);

// 稽核插槽（`audit`）：**選配、預設不綁**。開機時只載入管理員已經綁好的 Cube；
// 沒綁就讓它維持未綁定（剛 setup 完的狀態），不代綁 —— 要稽核請到
// `/admin/bindings/audit` 選一顆。載入失敗就是「這次不記稽核」，平台照常跑，
// 不退回 sys_audit_logs（見 services/audit-sink.ts）。
const audit = await openAuditSink(deps);
if (audit) {
  console.log(`[ai-cubes] audit sink: ${audit.cubeId}@${audit.version}`);
  try {
    const migration = await migrateAuditToSink(deps, audit.sink);
    if (migration.migrated > 0) {
      console.log(`[ai-cubes] migrated ${migration.migrated} legacy audit record(s) into the sink`);
    }
  } catch (error) {
    // 搬不過去就算了：稽核照寫，舊資料留在表裡，下次開機再試（遷移標記沒設）。
    console.error("[ai-cubes] 舊稽核紀錄搬移失敗，平台照常啟動：", error);
  }
} else {
  console.warn(
    "[ai-cubes] audit 插槽未綁定，平台不會記錄稽核（可在 /admin/bindings/audit 綁定一顆 audit-cube）",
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
startScheduleEngine(deps);
