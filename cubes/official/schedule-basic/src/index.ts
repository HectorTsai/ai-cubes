/**
 * Official daily schedule-cube — 排程插槽的預設綁定。
 *
 * ## 這個 Cube 的角色
 *
 * 它只回答一個問題：**「從上次問到現在，有哪些每日工作到期了？」**
 * 它不持有計時器、不執行工作、也不知道「清理」是什麼意思 —— 那三件事分別是
 * 平台（每分鐘問一次）、平台動作白名單（`services/schedule-jobs.ts`）與
 * 各個插槽自己的事。
 *
 * 為什麼不做成「Cube 自己跑 setTimeout」：Cube 的生命週期是「被載入、被呼叫、
 * 被關掉」，讓它在平台程序裡留一個永遠不停的計時器，等於開一個沒人管得住的
 * 黑洞 —— 重新載入、換綁定、關機時都收不乾淨。純函式也才測得動。
 *
 * ## 契約（`schedule.job@1.0`）
 *
 * - `due({ now, since })` —— 回傳 `(since, now]` 之間到期的 `{ id, target,
 *   scheduledFor }`。`since` 是 `null` 代表剛開機：`runOnStart` 為真時補回
 *   今天那次，為假時回空陣列。同一個工作一天最多回一次，重啟不會重複執行。
 * - `describe()` —— 顯示用的時間表（driver、時區、每個工作的下一次時間）。
 * - `close()` —— 沒有資源要收，留著是契約要求。
 *
 * ## 設定（`config.schema.json`）
 *
 * `jobs`（每天幾點做什麼）與 `runOnStart`（重啟要不要補跑）都是這顆 Cube 的
 * 設定。平台只負責把 schema 畫成表單、把值傳進來。
 *
 * ## 時區
 *
 * 時間用**程序所在的本地時區**（`new Date` 的 `setHours`／`getHours`），跟舊版
 * 硬編碼的 `setHours(24,0,0,0)` 行為一致。台灣沒有日光節約時間，換時區的
 * 需求（「這個工作在東京時間 09:00」）留給別的 schedule-cube。
 *
 * @module
 */
import type { CubeContext, CubeModule } from "@aicubes/cube-sdk";

const DAY_MS = 24 * 60 * 60 * 1000;
/** `HH:MM`（24 小時制，允許 9:05 這種不補零的寫法）。 */
const AT = /^([01]?\d|2[0-3]):([0-5]\d)$/;

/** 設定裡的一筆工作（schema 宣告的形狀）。 */
interface JobConfig {
  id?: unknown;
  target?: unknown;
  at?: unknown;
  enabled?: unknown;
}

/** 整理過的一筆工作：`minutes` 是當天的第幾分鐘。 */
export interface DailyJob {
  id: string;
  target: string;
  minutes: number;
  at: string;
  enabled: boolean;
}

/** `due()` 的輸入。 */
export interface DueInput {
  now?: number;
  since?: number | null;
}

/** `due()` 回的一筆：`scheduledFor` 是 epoch ms。 */
export interface DueJob {
  id: string;
  target: string;
  scheduledFor: number;
}

/** 把 `"9:05"` 變成當天第幾分鐘；格式不對回 `null`。 */
function atMinutes(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const match = AT.exec(value.trim());
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

/** 每個工作一筆：`id`／`target` 不合法就丟掉，不要讓一個壞設定卡住整排。 */
function normalizeJobs(raw: unknown): DailyJob[] {
  if (!Array.isArray(raw)) return [];
  const jobs: DailyJob[] = [];
  const seen = new Set<string>();
  for (const item of raw as JobConfig[]) {
    if (!item || typeof item !== "object") continue;
    const id = typeof item.id === "string" ? item.id.trim() : "";
    const target = typeof item.target === "string" ? item.target.trim() : "";
    const minutes = atMinutes(item.at);
    if (!id || !target || minutes === null) continue;
    if (seen.has(id)) continue;
    seen.add(id);
    jobs.push({
      id,
      target,
      minutes,
      at: (item.at as string).trim(),
      enabled: item.enabled !== false,
    });
  }
  return jobs;
}

/** 某一天的第 `minutes` 分鐘（本地時區），回 epoch ms。 */
function atOfDay(now: number, minutes: number): number {
  const date = new Date(now);
  date.setHours(Math.floor(minutes / 60), minutes % 60, 0, 0);
  return date.getTime();
}

/** 顯示用的下一次時間（epoch ms）。 */
function nextRun(now: number, minutes: number): number {
  let at = atOfDay(now, minutes);
  if (at <= now) at += DAY_MS;
  return at;
}

export default {
  async create(ctx: CubeContext) {
    const config = ctx.config ?? {};
    const runOnStart = config.runOnStart !== false;
    const jobs = normalizeJobs(config.jobs);

    if (jobs.length === 0) {
      ctx.log("[schedule] 沒有任何合法的每日工作");
    }

    return {
      driver: "daily",

      async describe() {
        const now = Date.now();
        return {
          driver: "daily",
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          runOnStart,
          jobs: jobs.map((job) => ({
            id: job.id,
            target: job.target,
            at: job.at,
            enabled: job.enabled,
            nextRunAt: nextRun(now, job.minutes),
          })),
        };
      },

      /**
       * `(since, now]` 之間到期的工作。
       *
       * 只看「最近一次」到期：如果平台停了三天，同一個工作也只回一次，
       * 不會一次補跑三次 —— 清理是多跑無害，但不是每個工作都能這樣假設。
       */
      async due(input: DueInput): Promise<DueJob[]> {
        const now = Number(input?.now ?? Date.now());
        const since = input?.since == null ? null : Number(input.since);
        const dueJobs: DueJob[] = [];
        for (const job of jobs) {
          if (!job.enabled) continue;
          let at = atOfDay(now, job.minutes);
          // 今天這個時間還沒到 → 最近一次到期是昨天。
          if (at > now) at -= DAY_MS;
          const reached = since === null ? runOnStart : at > since;
          if (!reached) continue;
          dueJobs.push({ id: job.id, target: job.target, scheduledFor: at });
        }
        return dueJobs;
      },

      async close() {
        // 沒有計時器、沒有檔案 handle。
      },
    };
  },
} satisfies CubeModule;
