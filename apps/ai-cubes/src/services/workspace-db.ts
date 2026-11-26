/**
 * 工作區的資料庫插槽：**連線在系統庫**，資料庫本身在工作區庫。
 *
 * 這是整套設計裡唯一「必須存在它所描述的資料庫外面」的東西（
 * `docs/規格草案-工作區資料庫.md` §3）：要先知道去哪個庫讀（位址、帳號、密碼），
 * 才讀得到「該去哪個庫讀」。
 *
 * 所以 `bindings` 表裡**沒有 `db` 這一列** —— `db` 插槽的答案就是
 * `workspaces.db`（完整連線 JSON，憑據以 masterKey 加密）。`resolveSlot("db")`
 * 由應用層合成一個安裝視圖傳進去（`workspace-store.ts` 的 `dbInstallationView()`）。
 */
import {
  WORKSPACE_SCHEMA_VERSION,
  encryptSecret,
  ensureWorkspaceSchema,
  getWorkspace,
  setWorkspaceDb,
} from "@aicubes/kernel";
import type { CubeVersionRecord } from "@aicubes/shared";
import type { InstallationView } from "@aicubes/kernel";
import type { Deps } from "../config";
import {
  dbInstallationView,
  openWorkspaceDatabase,
  parseWorkspaceDb,
  resolveCubeManifest,
} from "./workspace-store";
import type { WorkspaceDb } from "./workspace-store";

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
 *
 * `secrets` 是**這次表單打的新密碼**（明文，只在這支函式裡加密）。沒打的沿用
 * 舊密文 —— 管理員常常只改主機、不想重打密碼；表單也只回顯「已設定」，不回顯值。
 */
export async function rebindWorkspaceDatabase(
  deps: Deps,
  version: CubeVersionRecord,
  config: Record<string, unknown>,
  secrets: Record<string, string> = {},
): Promise<RebindResult> {
  const workspaceId = await deps.workspaces.currentId();
  if (!workspaceId) return { ok: false, reason: "還沒有工作區" };

  // 舊密文當基底：表單留空＝沿用（避免「只改 port」把密碼清掉）。
  const current = await getWorkspace(deps.system, workspaceId);
  const existing = current ? parseWorkspaceDb(current) : null;
  const sealedSecrets: Record<string, string> = { ...(existing?.secrets ?? {}) };
  for (const [key, value] of Object.entries(secrets)) {
    if (value) sealedSecrets[key] = encryptSecret(value, deps.config.masterKey);
  }

  const db: WorkspaceDb = {
    kind: "cube",
    cubeId: version.cubeId,
    version: version.version,
    entry: version.manifest.entry ?? "dist/index.js",
    config,
    ...(Object.keys(sealedSecrets).length > 0 ? { secrets: sealedSecrets } : {}),
  };

  let engine = "cube";
  try {
    const opened = await openWorkspaceDatabase(deps.config.paths, db, deps.config.masterKey);
    engine = String(opened.describe.engine ?? "cube");
    await ensureWorkspaceSchema(opened.store);
    await opened.store.close();
  } catch (error) {
    return { ok: false, reason: (error as Error).message };
  }

  await setWorkspaceDb(deps.system, workspaceId, {
    db: JSON.stringify(db),
    schemaVersion: WORKSPACE_SCHEMA_VERSION,
  });
  // 快取裡那個舊連線立刻作廢：下一個請求就會開到新庫。
  deps.workspaces.invalidate(workspaceId);
  return { ok: true, engine };
}

/**
 * 現在這個工作區的連線（總覽與 db 插槽頁要顯示「綁了哪一顆」）；憑據仍是密文。
 *
 * 這一支**不解密**：頁面只需要 `config` 與「哪幾把金鑰已設定」，不該有明文密碼
 * 流過記憶體以外的任何地方。
 */
export async function currentWorkspaceDb(deps: Deps): Promise<WorkspaceDb | null> {
  const workspaceId = await deps.workspaces.currentId();
  if (!workspaceId) return null;
  const row = await getWorkspace(deps.system, workspaceId);
  return row ? parseWorkspaceDb(row) : null;
}

/**
 * `db` 插槽的「安裝」視圖：`bindings` 沒有 `db` 那一列，插槽頁要畫設定欄位時
 * 得從系統庫的 `workspaces.db` 合成一個（跟 `resolveSlot("db")` 拿到的同一個）。
 */
export async function currentDbInstallation(deps: Deps): Promise<InstallationView | null> {
  const db = await currentWorkspaceDb(deps);
  if (!db) return null;
  const workspaceId = await deps.workspaces.currentId();
  if (!workspaceId) return null;
  let manifest;
  try {
    manifest = resolveCubeManifest(deps.config.paths, db);
  } catch {
    return null;
  }
  return dbInstallationView(workspaceId, db, manifest);
}
