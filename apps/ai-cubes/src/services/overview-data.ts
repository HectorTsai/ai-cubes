/**
 * 總覽頁的四個數字（`views/overview.ts`）。
 *
 * 抽成一條服務，是因為總覽頁有兩個分支（系統管理員＝平台預設、開發者＝自己的工作區）
 * 掛在兩個路由檔上；兩邊各撈一次 SQL 的話，哪天「已發佈」的條件改了只會改到一邊，
 * 兩顆機器人的數字就對不起來。
 *
 * **刻意只算「這一顆機器人」**：全平台的加總要逐一連線每個工作區的庫，而且只有系統
 * 管理員看得到 —— 那些統計已經從總覽移除（`docs/規格草案-工作區資料庫.md` §6），
 * 這裡只留工作區數。
 */
import type { PlatformStore, SqlParam } from "@aicubes/kernel";
import type { Deps } from "../config";
import type { OverviewStats } from "../views/overview";

/** 近 7 天＝現在往前推 7×24 小時（`runs.started_at` 是毫秒）。 */
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

async function count(store: PlatformStore, sql: string, ...params: SqlParam[]): Promise<number> {
  const row = await store.get<{ n: number }>(sql, ...params);
  return Number(row?.n ?? 0);
}

export async function overviewStats(
  deps: Deps,
  scope: "platform" | "workspace",
): Promise<OverviewStats> {
  return {
    cubes:
      scope === "platform"
        ? await count(
            deps.store,
            "SELECT COUNT(*) AS n FROM cube_versions WHERE status = 'published'",
          )
        : await count(
            deps.store,
            "SELECT COUNT(DISTINCT cube_version_id) AS n FROM cube_installations",
          ),
    skills: await count(deps.store, "SELECT COUNT(*) AS n FROM skills WHERE enabled = 1"),
    assistants: await count(deps.store, "SELECT COUNT(*) AS n FROM assistants"),
    runs7d: await count(
      deps.store,
      "SELECT COUNT(*) AS n FROM runs WHERE started_at >= ?",
      Date.now() - WEEK_MS,
    ),
    // 有效下線數（撤銷的不算）：單節點沒有工作區了，這張卡講的是「誰能來拿貨」。
    ...(scope === "platform"
      ? {
          downlines: await count(
            deps.store,
            "SELECT COUNT(*) AS n FROM downlines WHERE revoked_at IS NULL",
          ),
        }
      : {}),
  };
}
