/**
 * 市集「更新」對 Cube 的那一步：就地把平台綁定的 installation 換到新版本。
 *
 * 為什麼要獨立一支（而不是塞進 `downloadMarketplaceEntry`）：
 * 下載只是把版本放進資源庫；真正會影響執行的是「插槽綁定指向哪一個版本」。
 * 換版本會動到 `bindings` 指到的 installation，而重新載入插槽（稽核、排程）
 * 要呼叫 `audit-sink`／`schedule-source`，那兩個模組都匯入 `bootstrap`，把它們
 * 拉進 `marketplace.ts` 會形成 `marketplace → audit-sink → bootstrap → marketplace`
 * 的循環匯入。這裡把它們放在服務層另一支，路徑乾淨。
 *
 * 規則（2026-11-23 決定）：
 * - **誰按更新就只更新誰**：只動平台 scope 的綁定，工作區安裝不代為更新，只回報
 *   還有幾個工作區在用舊版。
 * - **先驗再換**：契約、相依插槽、必填設定都先驗；任何一項不過就保持舊版本，
 *   並把原因帶回畫面。
 * - **db 插槽不自動換**：換版本要走 `rebindPlatformDatabase()`（可能搬檔、要重啟），
 *   那是資料庫插槽頁的流程，不能在這邊假裝一鍵完成。
 */
import {
  getInstallation,
  getCubeVersionByRef,
  listWorkspaces,
  listInstallationSecrets,
  setInstallationVersion,
  verifyAgainstScope,
  verifyBoundInstallation,
} from "@aicubes/kernel";
import type { InstallationView } from "@aicubes/kernel";
import { configReadiness, loadConfigSchema } from "@aicubes/cube-loader";
import type { Deps } from "../config";
import { reloadPlatformSlot } from "./audit-sink";

export interface CubeRebindResult {
  /** 成功換過去的插槽（`from` → `to`）。 */
  rebound: { slot: string; from: string; to: string }[];
  /** 有新版但不換的插槽（附一句原因，直接畫給管理員看）。 */
  skipped: { slot: string; from: string; to: string; reason: string }[];
  /** 還有幾個工作區安裝在用這個 Cube（不管版本；它們自己更新）。 */
  workspaceInstalls: number;
}

/**
 * 把平台綁定在這個 Cube 上的 installation 換到 `version`。
 *
 * 已經是新版、或找不到舊 installation 的列直接跳過（不列進 skipped：那不是
 * 失敗，只是沒東西可換）。`version` 必須是已安裝、且 `cubeId` 相同的版本。
 */
export async function rebindPlatformCubeVersion(
  deps: Deps,
  cubeId: string,
  version: string,
): Promise<CubeRebindResult> {
  const result: CubeRebindResult = { rebound: [], skipped: [], workspaceInstalls: 0 };
  const target = await getCubeVersionByRef(deps.store, cubeId, version);
  if (!target) return result;

  const rows = await deps.store.all<{
    slot: string;
    installation_id: string | null;
    version_id: string;
    version: string;
  }>(
    `SELECT b.slot, i.id AS installation_id, v.id AS version_id, v.version AS version
       FROM bindings b
       JOIN cube_installations i ON i.id = b.installation_id
       JOIN cube_versions v ON v.id = i.cube_version_id
      WHERE b.binding_mode = 'bound' AND v.cube_id = ?`,
    cubeId,
  );

  // 一個 store 就是一個工作區，所以這裡看到的綁定都屬於**這個**庫（管理員在
  // 系統工作區按更新時，改的就是平台自己的安裝）。別的工作區的安裝不在這個庫裡，
  // 也就不會被動到。
  for (const row of rows) {
    if (!row.installation_id) continue;
    if (row.version === version) continue;

    const installation = await getInstallation(deps.store, row.installation_id);
    if (!installation) continue;

    if (row.slot === "db") {
      result.skipped.push({
        slot: row.slot,
        from: row.version,
        to: version,
        reason: "資料庫插槽換版本會處理資料搬移並要求重啟，請到資料庫插槽頁切換",
      });
      continue;
    }

    // 新版本的必填設定先驗：少了就別換，否則換過去平台會亮紅燈還不知道為什麼。
    const schema = loadConfigSchema(deps.config.paths, target);
    if (schema.ok) {
      const secrets = (await listInstallationSecrets(deps.store, installation.id)).map(
        (secret) => secret.key,
      );
      const readiness = configReadiness(schema.doc, installation.config, secrets);
      if (readiness.missing.length > 0) {
        result.skipped.push({
          slot: row.slot,
          from: row.version,
          to: version,
          reason: `新版本需要補設定：${readiness.missing.join("、")}（請到插槽設定頁補上後再切換）`,
        });
        continue;
      }
    }

    const candidate: InstallationView = {
      ...installation,
      cubeVersionId: target.id,
      version: target,
      status: "unverified",
    };
    const check = await verifyAgainstScope(deps.store, candidate, await deps.workspaces.resolver());
    if (!check.ok) {
      result.skipped.push({
        slot: row.slot,
        from: row.version,
        to: version,
        reason: check.reasons.join("；") || "新版本不符合目前插槽的契約",
      });
      continue;
    }

    // 換版本後重新驗證；失敗就換回舊版，平台維持可用。
    await setInstallationVersion(deps.store, installation.id, target.id);
    await reloadPlatformSlot(deps, row.slot);
    const after = await verifyBoundInstallation(deps.store, installation.id, await deps.workspaces.resolver());
    if (!after.ok) {
      await setInstallationVersion(deps.store, installation.id, row.version_id);
      await reloadPlatformSlot(deps, row.slot);
      result.skipped.push({
        slot: row.slot,
        from: row.version,
        to: version,
        reason: after.reasons.join("；") || "換版後契約驗證未通過，已保留舊版本",
      });
      continue;
    }
    result.rebound.push({ slot: row.slot, from: row.version, to: version });
  }

  // 「還有幾個**其他**工作區的安裝停在舊版」：一個工作區一個庫，所以只能逐一
  // 去問（`forWorkspace()` 有連線快取）。自己這一個不算 —— 它剛剛就是被更新的
  // 那一個。
  const self = await deps.workspaces.currentId();
  let stale = 0;
  for (const workspace of await listWorkspaces(deps.system)) {
    if (workspace.id === self || !workspace.db_pointer) continue;
    const store = await deps.workspaces.forWorkspace(workspace.id);
    if (!store) continue;
    const row = await store.get<{ n: number }>(
      `SELECT COUNT(*) AS n
         FROM cube_installations i
         JOIN cube_versions v ON v.id = i.cube_version_id
        WHERE v.cube_id = ? AND v.version <> ?`,
      cubeId,
      version,
    );
    stale += Number(row?.n ?? 0);
  }
  result.workspaceInstalls = stale;
  return result;
}
