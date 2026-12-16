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
 *   scheduledFor, priority }`。`since` 是 `null` 代表剛開機：`runOnStart` 為真時
 *   補回今天那次，為假時回空陣列。同一個工作一天最多回一次，重啟不會重複執行。
 * - `describe()` —— 顯示用的時間表（driver、時區、每個工作的下一次時間）。
 * - `close()` —— 沒有資源要收，留著是契約要求。
 *
 * ## 設定（`config.schema.json`）
 *
 * `jobs`（每天幾點做什麼）與 `runOnStart`（重啟要不要補跑）都是這顆 Cube 的
 * 設定。平台只負責把 schema 畫成表單、把值傳進來。
 *
 * ## 為什麼要有 `loadSetting()`／`saveSetting()`（v1.2.0）
 *
 * `jobs` 是**陣列**，只能用平台的 `x-widget: json-editor@1` 編輯，而那個元件只驗
 * 「是物件或陣列」—— `items` 底下的 `required`／型別一個字都不看。所以一筆把
 * `at` 打成 `930` 的工作，存檔時完全沒有聲音，`normalizeJobs()` 再跳過它，於是
 * 那一筆從此不存在：時間表上沒有、`due()` 永遠不回它、每天該清的沒清。
 *
 * 這一層把「schema 說不出來的錯」搬到**存檔那一刻**講（第幾筆、哪個欄位、為什麼），
 * 並把收得掉的貼法收乾淨（全形數字／冒號、`9:05` 補零、缺 `enabled` 補 `true`）。
 * 判定規則跟 `create()` 用的完全一致（`AT`、`splitTarget()` 的點規則），所以
 * 「存得進去」與「跑得起來」是同一件事。
 *
 * ## 重要度（v1.3.0）
 *
 * `priority` 是 `low`／`medium`／`high`，缺省是 `medium`；平台排程佇列用它決定
 * 進高／中／低哪一條 queue。**平台動作（`storage.cleanup`、`audit.purge`）一律
 * 走 system，不看這個值**。舊資料沒有 priority 時照 medium 跑。
 *
 * ## 時區
 *
 * 時間用**程序所在的本地時區**（`new Date` 的 `setHours`／`getHours`），跟舊版
 * 硬編碼的 `setHours(24,0,0,0)` 行為一致。台灣沒有日光節約時間，換時區的
 * 需求（「這個工作在東京時間 09:00」）留給別的 schedule-cube。
 *
 * @module
 */
import type {
  CubeContext,
  CubeModule,
  CubeSaveResult,
  CubeSettingContext,
  CubeSettingValues,
  CubeStoredSettings,
} from "@aicubes/cube-sdk";

const DAY_MS = 24 * 60 * 60 * 1000;
/** `HH:MM`（24 小時制，允許 9:05 這種不補零的寫法）。 */
const AT = /^([01]?\d|2[0-3]):([0-5]\d)$/;

const PRIORITIES = ["low", "medium", "high"] as const;
type Priority = (typeof PRIORITIES)[number];

/** 設定裡的一筆工作（schema 宣告的形狀）。 */
interface JobConfig {
  id?: unknown;
  target?: unknown;
  at?: unknown;
  priority?: unknown;
  enabled?: unknown;
}

/** 整理過的一筆工作：`minutes` 是當天的第幾分鐘。 */
export interface DailyJob {
  id: string;
  target: string;
  minutes: number;
  at: string;
  priority: Priority;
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
  priority: Priority;
}

/**
 * 全形數字與冒號 → 半形（中文輸入法常駐時很容易打出 `９：０５`）。
 *
 * 只換這幾個字元，其餘原樣：這一支是「收斂慣性打錯的輸入法」用的，不是萬能
 * 正規化 —— 收不了的東西留給 `saveSetting()` 在存檔時講。
 */
function toHalfWidth(raw: string): string {
  return raw
    .replace(/[０-９]/g, (char) => String.fromCharCode(char.charCodeAt(0) - 0xfee0))
    .replace(/：/g, ":");
}

/** `at` 的收斂：換成半形、去前後空白。**合法與否一律由 `AT` 判定**，這裡不猜。 */
function normalizeAt(value: unknown): string {
  if (typeof value === "string") return toHalfWidth(value).trim();
  if (typeof value === "number") return String(value);
  return "";
}

/** 當天第幾分鐘 → `"HH:MM"`（補零，畫面上排得整齊）。 */
function formatAt(minutes: number): string {
  const hour = String(Math.floor(minutes / 60)).padStart(2, "0");
  const minute = String(minutes % 60).padStart(2, "0");
  return `${hour}:${minute}`;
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
    const minutes = atMinutes(normalizeAt(item.at));
    if (!id || !target || minutes === null) continue;
    if (seen.has(id)) continue;
    seen.add(id);
    jobs.push({
      id,
      target,
      minutes,
      at: formatAt(minutes),
      priority: normalizePriority(item.priority),
      enabled: item.enabled !== false,
    });
  }
  return jobs;
}

/**
 * `target` 長得像不像 `<插槽>.<動作>`。
 *
 * 跟平台的 `splitTarget()`（`apps/ai-cubes/src/services/schedule-jobs.ts`）同一條
 * 規則：只切**第一個**點，那個點不能在開頭或結尾。這裡不列白名單 —— 插槽動作是
 * 別的 cube 的事，這顆 cube 不該認識任何一個具體名字（那正是「加一種新工作不必
 * 改程式」的意思），只擋連格式都不對的錯字。
 */
function isTargetLike(target: string): boolean {
  if (/\s/.test(target)) return false;
  const dot = target.indexOf(".");
  return dot > 0 && dot < target.length - 1;
}

/** 缺值／看不懂的重要度都當 medium（舊資料不用重存就能跑）。 */
function normalizePriority(value: unknown): Priority {
  return value === "low" || value === "medium" || value === "high" ? value : "medium";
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
            priority: job.priority,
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
          const todayAt = atOfDay(now, job.minutes);
          if (since === null) {
            // 剛開機／剛接上來源：runOnStart 只補「今天已經到過」的那一次。
            // 今天還沒到的不要提前跑（昨天那次不是今天的工作；提前跑會讓
            // 半夜的測試在白天被觸發）。已到過的用今天的 scheduledFor。
            if (!runOnStart || todayAt > now) continue;
            dueJobs.push({
              id: job.id,
              target: job.target,
              scheduledFor: todayAt,
              priority: job.priority,
            });
            continue;
          }
          // 今天這個時間還沒到 → 最近一次到期是昨天（那一次可能在 since 之後）。
          const at = todayAt > now ? todayAt - DAY_MS : todayAt;
          if (at <= since) continue;
          dueJobs.push({
            id: job.id,
            target: job.target,
            scheduledFor: at,
            priority: job.priority,
          });
        }
        return dueJobs;
      },

      async close() {
        // 沒有計時器、沒有檔案 handle。
      },
    };
  },

  /**
   * 資料庫那兩包 → 這顆 cube 看到的形狀（`CubeModule.loadSetting`）。
   *
   * 只做三件**不改語意**的事：合併、`at` 換成半形並補零、`enabled` 缺省補 `true`。
   * 看不懂的工作**原樣留著**（不丟、不清）—— `loadSetting()` 的輸出就是設定頁顯示的
   * 內容，在這裡把一筆工作吃掉等於讓管理員永遠看不到它，而那正是要修的問題。
   * 丟不掉的東西留給 `saveSetting()` 在存檔那一刻講清楚。
   */
  loadSetting(stored: CubeStoredSettings, ctx: CubeSettingContext): CubeSettingValues {
    const flat: Record<string, unknown> = { ...stored.data, ...stored.secrets };
    /** `runOnStart` 沒設定＝true（跟 `create()` 的判定一致）。 */
    const base: Record<string, unknown> = { ...flat, runOnStart: flat.runOnStart !== false };
    const rawJobs = flat.jobs;
    if (!Array.isArray(rawJobs)) return base;

    const jobs = rawJobs.map((item) => {
      if (!item || typeof item !== "object" || Array.isArray(item)) return item;
      const job = item as JobConfig;
      const minutes = atMinutes(normalizeAt(job.at));
      return {
        ...job,
        at: minutes === null ? normalizeAt(job.at) : formatAt(minutes),
        // 舊資料沒有 priority 時補 medium；有寫但看不懂的值原樣留著，讓
        // saveSetting() 在存檔時指出來（不要偷偷改成 medium）。
        priority: job.priority === undefined ? "medium" : job.priority,
        enabled: job.enabled !== false,
      };
    });

    // 只有「這次才收得掉」的才記一行：全形數字／冒號、不補零的 9:05、缺 enabled。
    const repaired = jobs.filter((item, index) => {
      const before = rawJobs[index] as JobConfig | undefined;
      const after = item as JobConfig | undefined;
      return Boolean(before && after && before.at !== after.at);
    }).length;
    if (repaired > 0) ctx.log(`收斂了 ${repaired} 筆工作的時間格式（全形數字／冒號、補零）`);

    return { ...base, jobs };
  },

  /**
   * 「表單上剛填的值」→ 要落庫的兩包（`CubeModule.saveSetting`）。
   *
   * 平台那層（`parseConfigValues()`）驗的是 schema 說得出來的：`jobs` 被宣告成
   * `x-widget: json-editor@1`，而那個元件只驗「是物件或陣列」—— `items` 底下的
   * `required`／型別**一個字都不看**。於是今天一筆打錯 `at` 的工作存得進去，
   * `normalizeJobs()` 再默默 `continue` 掉它：檔案裡有、時間表上沒有、`due()` 永遠
   * 不執行，而存檔時一句話都沒有。這正是「schema 說不出來的錯」，只有這裡能擋。
   *
   * 擋的規則刻意跟 `create()` 用的判定完全一致（`AT`、`splitTarget` 的點規則），
   * 所以「存得進去」與「跑得起來」是同一件事。
   */
  saveSetting(values: CubeSettingValues, _ctx: CubeSettingContext): CubeSaveResult {
    const errors: { key?: string; message: string }[] = [];

    const rawJobs = values.jobs;
    if (rawJobs !== undefined && rawJobs !== null && !Array.isArray(rawJobs)) {
      errors.push({ key: "jobs", message: "「每日工作」必須是 JSON 陣列（外面要用 [ ] 包起來）" });
    }
    const jobs = Array.isArray(rawJobs) ? rawJobs : [];
    const normalized: Record<string, unknown>[] = [];
    /** 已經用過的 id → 第幾筆。重複的 id 會被 `create()` 跳過，等於那筆工作不存在。 */
    const seen = new Map<string, number>();

    jobs.forEach((item, index) => {
      const nth = index + 1;
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        errors.push({
          key: "jobs",
          message: `第 ${nth} 筆不是物件：一筆工作要長得像 { "id": "清理版本", "target": "storage.cleanup", "at": "09:30" }`,
        });
        return;
      }
      const job = item as JobConfig;
      const id = typeof job.id === "string" ? job.id.trim() : "";
      const target = typeof job.target === "string" ? job.target.trim() : "";
      /** 錯誤訊息裡的「第 N 筆」，有 id 就帶上，人比較好對回畫面。 */
      const where = id ? `第 ${nth} 筆（${id}）` : `第 ${nth} 筆`;

      if (!id) {
        errors.push({ key: "jobs", message: `第 ${nth} 筆沒有 id：id 是去重與記錄用的，不能空白` });
      } else if (seen.has(id)) {
        errors.push({
          key: "jobs",
          message: `${where} 的 id 跟第 ${seen.get(id)} 筆重複：同一個 id 只會執行第一次，這一筆等於不存在`,
        });
      } else {
        seen.set(id, nth);
      }

      if (!target) {
        errors.push({ key: "jobs", message: `${where} 沒有 target：要寫 <插槽>.<動作>，例：storage.cleanup` });
      } else if (!isTargetLike(target)) {
        errors.push({
          key: "jobs",
          message: `${where} 的 target「${target}」不是 <插槽>.<動作> 的形狀（例：storage.cleanup、security.scan）`,
        });
      }

      const minutes = atMinutes(normalizeAt(job.at));
      if (minutes === null) {
        errors.push({
          key: "jobs",
          message:
            typeof job.at === "number"
              ? `${where} 的時間「${job.at}」要寫成字串 "09:30"（JSON 裡少了引號就是數字）`
              : `${where} 的時間「${typeof job.at === "string" ? job.at : ""}」不是 HH:MM：24 小時制，例 09:30、23:59`,
        });
      }

      if (job.enabled !== undefined && typeof job.enabled !== "boolean") {
        errors.push({ key: "jobs", message: `${where} 的 enabled 只能是 true 或 false` });
      }

      if (
        job.priority !== undefined &&
        job.priority !== "low" &&
        job.priority !== "medium" &&
        job.priority !== "high"
      ) {
        errors.push({
          key: "jobs",
          message: `${where} 的 priority 只能是 low、medium 或 high（沒填＝medium；平台動作一律走 system）`,
        });
      }

      normalized.push({
        id,
        target,
        at: minutes === null ? normalizeAt(job.at) : formatAt(minutes),
        priority: normalizePriority(job.priority),
        enabled: job.enabled !== false,
      });
    });

    // 一次列完所有問題（不是遇到第一個就回）：管理員改一輪就好。
    if (errors.length > 0) return { ok: false, errors };

    return {
      ok: true,
      data: {
        ...values,
        runOnStart: values.runOnStart !== false,
        jobs: normalized,
      },
    };
  },
} satisfies CubeModule;
