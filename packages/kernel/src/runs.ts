import type { Store } from "./db";

export interface RunRecord {
  id: string;
  workspaceId: string;
  apiKeyId: string | null;
  agentCube: string;
  aiCube: string;
  model: string;
}

export function startRun(store: Store, input: RunRecord): void {
  store.run(
    `INSERT INTO sys_runs
      (id, workspace_id, api_key_id, agent_cube, ai_cube, model, status, started_at)
     VALUES (?, ?, ?, ?, ?, ?, 'running', ?)`,
    input.id,
    input.workspaceId,
    input.apiKeyId,
    input.agentCube,
    input.aiCube,
    input.model,
    Date.now(),
  );
}

export function finishRun(
  store: Store,
  runId: string,
  input: {
    status: "completed" | "failed" | "denied";
    errorCode?: string | null;
    promptTokens?: number;
    completionTokens?: number;
    latencyMs: number;
  },
): void {
  store.run(
    `UPDATE sys_runs SET status = ?, error_code = ?, prompt_tokens = ?, completion_tokens = ?,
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

export function recordUsage(
  store: Store,
  input: {
    id: string;
    workspaceId: string;
    runId: string;
    model: string;
    promptTokens: number;
    completionTokens: number;
    latencyMs: number;
    status: string;
  },
): void {
  store.run(
    `INSERT INTO sys_usage_records
      (id, ts, workspace_id, run_id, model, prompt_tokens, completion_tokens, latency_ms, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    input.id,
    Date.now(),
    input.workspaceId,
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

export function usageSummary(store: Store, workspaceId: string, days = 30): UsageSummary {
  const since = Date.now() - days * 24 * 60 * 60 * 1000;
  return (
    store.get<UsageSummary>(
      `SELECT COUNT(*) AS total_runs,
              COALESCE(SUM(prompt_tokens), 0) AS total_prompt_tokens,
              COALESCE(SUM(completion_tokens), 0) AS total_completion_tokens,
              COALESCE(SUM(latency_ms), 0) AS total_latency_ms
         FROM sys_usage_records WHERE workspace_id = ? AND ts >= ?`,
      workspaceId,
      since,
    ) ?? { total_runs: 0, total_prompt_tokens: 0, total_completion_tokens: 0, total_latency_ms: 0 }
  );
}

export interface RecentRun {
  id: string;
  workspace_id: string;
  model: string | null;
  status: string;
  error_code: string | null;
  prompt_tokens: number;
  completion_tokens: number;
  latency_ms: number | null;
  started_at: number;
}

export function recentRuns(store: Store, workspaceId?: string, limit = 20): RecentRun[] {
  if (workspaceId) {
    return store.all<RecentRun>(
      "SELECT * FROM sys_runs WHERE workspace_id = ? ORDER BY started_at DESC LIMIT ?",
      workspaceId,
      limit,
    );
  }
  return store.all<RecentRun>(
    "SELECT * FROM sys_runs ORDER BY started_at DESC LIMIT ?",
    limit,
  );
}
