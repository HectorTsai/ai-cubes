/**
 * 把**貨架上**目前的插槽定義套用到**系統工作區**的 `slots`（等於「setup 完成」那條路徑）。
 *
 * 為什麼需要這支：`ensureOfficialSlots()` 在**開機**時只帶 `onlyIfEmpty: true`，
 * 已有定義就整批跳過。所以改了 `cubes/resources/official/slot.*.json`，重跑
 * `seedShelf()` 讓新版進貨架之後，執行中的平台不會自己換定義 ——
 * 要嘛到 `/skeleton` 按「定義更新」，要嘛跑這支（管理員維運用）。
 *
 * 用法：先停服務再跑（避免與執行中的程序同時寫 DB）。
 *   bun scripts/apply-slot-definitions.ts
 */
import { listSlots } from "@aicubes/kernel";
import { loadConfig } from "../apps/ai-cubes/src/config";
import type { Deps } from "../apps/ai-cubes/src/config";
import { createStoreProxy, openWorkspaceStores } from "../apps/ai-cubes/src/services/workspace-store";
import { ensureOfficialSlots } from "../apps/ai-cubes/src/services/bootstrap";

const config = loadConfig();
const workspaces = await openWorkspaceStores(config.paths, config.masterKey);
const deps: Deps = {
  store: createStoreProxy(workspaces),
  system: workspaces.system,
  workspaces,
  config,
};

const system = await workspaces.systemWorkspace();
if (!system) {
  console.error("平台還沒 setup：沒有系統工作區。先開服務、走完 /setup。");
  process.exit(1);
}

async function snapshot(label: string) {
  const slots = await listSlots(deps.store);
  console.log(`\n== ${label}`);
  for (const s of slots) {
    const hint = s.definition.hint ?? "";
    console.log(`  ${s.definition.key.padEnd(12)} ${s.resourceId}@${s.version}  ${hint.slice(0, 36)}…`);
  }
}

await workspaces.run(system.id, async () => {
  await snapshot("套用前");

  const result = await ensureOfficialSlots(deps);
  console.log("\n== ensureOfficialSlots 結果");
  console.log("  已安裝:", result.installed.length ? result.installed : "（無）");
  console.log("  已更新:", result.updated.length ? result.updated : "（無）");
  console.log("  失敗  :", result.failed.length ? result.failed : "（無）");

  await snapshot("套用後");

  if (result.failed.length > 0) process.exitCode = 1;
});

await workspaces.close();
