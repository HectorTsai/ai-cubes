/**
 * 工作區的資料庫插槽：**指標在系統庫**，資料庫本身在工作區庫。
 *
 * 這是整套設計裡唯一「必須存在它所描述的資料庫外面」的東西（
 * `docs/規格草案-工作區資料庫.md` §3）：要先知道去哪個庫讀，才讀得到
 * 「該去哪個庫讀」。
 *
 * 所以 `bindings` 表裡**沒有 `db` 這一列** —— `db` 插槽的答案就是
 * `workspaces.db_pointer`。`resolveSlot("db")` 由應用層合成一個安裝視圖傳進去
 * （`workspace-store.ts` 的 `dbInstallationView()`）。
 */
import {
  WORKSPACE_SCHEMA_VERSION,
  ensureWorkspaceSchema,
  setWorkspaceDb,
} from "@aicubes/kernel";
import type { CubeVersionRecord } from "@aicubes/shared";
import type { Deps } from "../config";
import { openWorkspaceDatabase } from "./workspace-store";
import type { DbPointer } from "./workspace-store";

export interface RebindResult {
  ok: boolean;
  /** 失敗原因（連不上、cube 入口不存在、權限不足…）。 */
  reason?: string;
  /** 新庫的引擎（`mariadb`、`sqlite`…），只給訊息用。 */
  engine?: string;
}

/**
 * 把**現在這個工作區**的資料庫換成指定的 db-cube 與設定。
 *
 * 這一步**不搬資料**：內部測試階段沒有資料要保（`docs/規格草案-工作區資料庫.md`
 * §7），換庫就是「在新庫上重新建一次表」。真的要有搬遷能力時，補在這裡：
 * 兩邊都開起來、逐表複製、驗列數，成功才寫指標 —— 形狀跟舊的
 * `migratePlatformData()` 一樣。
 *
 * 順序刻意是「先確認新庫可用 → 才寫指標」：寫指標是不可逆的，寧可多做一次連線。
 */
export async function rebindWorkspaceDatabase(
  deps: Deps,
  version: CubeVersionRecord,
  config: Record<string, unknown>,
): Promise<RebindResult> {
  const workspaceId = await deps.workspaces.currentId();
  if (!workspaceId) return { ok: false, reason: "還沒有工作區" };

  const pointer: DbPointer = {
    kind: "cube",
    cubeId: version.cubeId,
    version: version.version,
    entry: version.manifest.entry ?? "dist/index.js",
    config,
  };

  let engine = "cube";
  try {
    const opened = await openWorkspaceDatabase(deps.config.paths, pointer);
    engine = String(opened.describe.engine ?? "cube");
    await ensureWorkspaceSchema(opened.store);
    await opened.store.close();
  } catch (error) {
    return { ok: false, reason: (error as Error).message };
  }

  await setWorkspaceDb(deps.system, workspaceId, {
    dbPointer: JSON.stringify(pointer),
    schemaVersion: WORKSPACE_SCHEMA_VERSION,
  });
  // 快取裡那個舊連線立刻作廢：下一個請求就會開到新庫。
  deps.workspaces.invalidate(workspaceId);
  return { ok: true, engine };
}

/** 現在這個工作區的資料庫指標（總覽與 db 插槽頁要顯示「綁了哪一顆」）。 */
export async function currentDbPointer(deps: Deps): Promise<DbPointer | null> {
  const workspaceId = await deps.workspaces.currentId();
  if (!workspaceId) return null;
  const row = await (await import("@aicubes/kernel")).getWorkspace(deps.system, workspaceId);
  if (!row?.db_pointer) return null;
  try {
    return JSON.parse(row.db_pointer) as DbPointer;
  } catch {
    return null;
  }
}
