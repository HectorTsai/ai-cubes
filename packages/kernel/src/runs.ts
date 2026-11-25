import type { PlatformStore } from "./platform-store";

export interface RunRecord {
  id: string;
  apiKeyId: string | null;
  agentCube: string;
  aiCube: string;
  model: string;
}

export async function startRun(store: PlatformStore, input: RunRecord): Promise<void> {
  await store.run(
    `INSERT INTO runs
      (id, api_key_id, agent_cube, ai_cube, model, status, started_at)
     VALUES (?, ?, ?, ?, ?, 'running', ?)`,
    input.id,
    input.apiKeyId,
    input.agentCube,
    input.aiCube,
    input.model,
    Date.now(),
  );
}

export async function finishRun(
  store: PlatformStore,
  runId: string,
  input: {
    status: "completed" | "failed" | "denied";
    errorCode?: string | null;
    promptTokens?: number;
    completionTokens?: number;
    latencyMs: number;
  },
): Promise<void> {
  await store.run(
    `UPDATE runs SET status = ?, error_code = ?, prompt_tokens = ?, completion_tokens = ?,
      latency_ms = ?, finished_at = ? WHERE id = ?`,
    input.status,
    input.errorCode ?? null,
    input.promptTokens ?? 0,
    input.completionTokens ?? 0,
    input.latencyMs,
    Date.now(),
    runId,
  );
}

export async function recordUsage(
  store: PlatformStore,
  input: {
    id: string;
    runId: string;
    model: string;
    promptTokens: number;
    completionTokens: number;
    latencyMs: number;
    status: string;
  },
): Promise<void> {
  await store.run(
    `INSERT INTO usage_records
      (id, ts, run_id, model, prompt_tokens, completion_tokens, latency_ms, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    input.id,
    Date.now(),
    input.runId,
    input.model,
    input.promptTokens,
    input.completionTokens,
    input.latencyMs,
    input.status,
  );
}

export interface UsageSummary {
  total_runs: number;
  total_prompt_tokens: number;
  total_completion_tokens: number;
  total_latency_ms: number;
}

const EMPTY_USAGE: UsageSummary = {
  total_runs: 0,
  total_prompt_tokens: 0,
  total_completion_tokens: 0,
  total_latency_ms: 0,
};

export async function usageSummary(store: PlatformStore, days = 30): Promise<UsageSummary> {
  const since = Date.now() - days * 24 * 60 * 60 * 1000;
  return (
    (await store.get<UsageSummary>(
      `SELECT COUNT(*) AS total_runs,
              COALESCE(SUM(prompt_tokens), 0) AS total_prompt_tokens,
              COALESCE(SUM(completion_tokens), 0) AS total_completion_tokens,
              COALESCE(SUM(latency_ms), 0) AS total_latency_ms
         FROM usage_records WHERE ts >= ?`,
      since,
    )) ?? EMPTY_USAGE
  );
}

export interface RecentRun {
  id: string;
  model: string | null;
  status: string;
  error_code: string | null;
  prompt_tokens: number;
  completion_tokens: number;
  latency_ms: number | null;
  started_at: number;
}

export async function recentRuns(store: PlatformStore, limit = 20): Promise<RecentRun[]> {
  return store.all<RecentRun>("SELECT * FROM runs ORDER BY started_at DESC LIMIT ?", limit);
}

/** 匿名系統健康度：各 Cube 的成功 / 錯誤次數（跨所有租戶彙總，不含個別內容）。 */
export interface CubeHealthRow {
  cube: string;
  role: string;
  total: number;
  ok: number;
  failed: number;
}

export async function cubeHealth(store: PlatformStore): Promise<CubeHealthRow[]> {
  return store.all<CubeHealthRow>(
    `SELECT cube, role, COUNT(*) AS total,
            COALESCE(SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END), 0) AS ok,
            COALESCE(SUM(CASE WHEN status <> 'completed' THEN 1 ELSE 0 END), 0) AS failed
       FROM (
         SELECT agent_cube AS cube, 'agent' AS role, status FROM runs WHERE agent_cube IS NOT NULL
         UNION ALL
         SELECT ai_cube AS cube, 'ai' AS role, status FROM runs WHERE ai_cube IS NOT NULL
       ) AS combined
      GROUP BY cube, role
      ORDER BY total DESC`,
  );
}

export interface ErrorCodeRow {
  error_code: string;
  n: number;
}

export async function errorCodeBreakdown(
  store: PlatformStore,
  limit = 5,
): Promise<ErrorCodeRow[]> {
  return store.all<ErrorCodeRow>(
    `SELECT error_code, COUNT(*) AS n FROM runs
      WHERE error_code IS NOT NULL
      GROUP BY error_code ORDER BY n DESC LIMIT ?`,
    limit,
  );
}
