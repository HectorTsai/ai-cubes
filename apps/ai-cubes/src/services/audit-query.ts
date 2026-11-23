/**
 * 稽核頁的查詢字串解析與「每頁筆數」。
 *
 * 為什麼要抽出來：`/admin/audit`（平台級）與 `/app/audit`（工作區級）是同一套
 * 篩選與分頁，只差在範圍條件。解析邏輯留在路由的話兩邊會各自漂移。
 *
 * 每頁筆數**也是 audit-cube 的設定**（`describe().pageSize`，管理員在
 * `/admin/bindings/audit` 改）：稽核早就不是平台的表，分頁大小自然跟著 cube 走。
 * 沒綁 cube、或 cube 沒宣告這個值時，平台用 200 筆當後備。
 */
import { countAudit, listAudit, listAuditActions } from "@aicubes/kernel";
import type { AuditFilter, AuditResult, AuditRow, PlatformStore } from "@aicubes/kernel";
import { auditSinkInfo } from "./audit-sink";

export const DEFAULT_AUDIT_PAGE_SIZE = 200;
export const MIN_AUDIT_PAGE_SIZE = 25;
export const MAX_AUDIT_PAGE_SIZE = 500;

const AUDIT_RESULTS: AuditResult[] = ["allow", "deny", "ok", "error"];

/** 動作名稱的合法字元（`run.execute`、`binding.platform.test`、`auth.login`…）。 */
const ACTION_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;

/** 日期輸入一律 `YYYY-MM-DD`；格式不對就當沒填，不要讓壞字串變成 `NaN` 時間戳。 */
const DAY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

/** 把設定值夾到允許範圍；壞值回到預設（設定是給人輸入的，不能讓它把頁面弄死）。 */
export function clampAuditPageSize(value: unknown): number {
  const numeric =
    typeof value === "number" ? value : Number.parseInt(String(value ?? "").trim(), 10);
  if (!Number.isFinite(numeric)) return DEFAULT_AUDIT_PAGE_SIZE;
  return Math.min(MAX_AUDIT_PAGE_SIZE, Math.max(MIN_AUDIT_PAGE_SIZE, Math.round(numeric)));
}

/**
 * 一頁幾筆：由 audit 插槽的 cube 決定（`describe().pageSize`）。
 *
 * 平台不存這個值，也就沒有「設定了但 cube 沒裝」這種不一致。
 */
export async function getAuditPageSize(): Promise<number> {
  const info = await auditSinkInfo();
  return clampAuditPageSize(info?.pageSize ?? DEFAULT_AUDIT_PAGE_SIZE);
}

/**
 * 在地時區的當天邊界。
 *
 * 結束時間用「隔天 00:00 減 1 毫秒」算，不是 `+86400000`：跨日光節約的那天
 * 少一小時會把最後一小時的紀錄濾掉。
 */
function dayBoundary(day: string, edge: "start" | "end"): number | null {
  const match = DAY_PATTERN.exec(day);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const date = Number(match[3]);
  const start = new Date(year, month - 1, date, 0, 0, 0, 0).getTime();
  if (Number.isNaN(start)) return null;
  if (edge === "start") return start;
  return new Date(year, month - 1, date + 1, 0, 0, 0, 0).getTime() - 1;
}

function normalizeDay(raw: string | undefined): string | undefined {
  const text = (raw ?? "").trim();
  return DAY_PATTERN.test(text) ? text : undefined;
}

export interface AuditFilterForm {
  action?: string;
  result?: AuditResult;
  from?: string;
  to?: string;
}

export interface AuditQueryState {
  /** 給 `listAudit`／`countAudit` 用的條件（時間已轉成毫秒）。 */
  filters: AuditFilter;
  /** 給表單回填用的原始值。 */
  form: AuditFilterForm;
  /** 1-based；**尚未**夾到總頁數，路由拿到總筆數後再夾。 */
  page: number;
  /** 分頁連結要保留的參數（只放真的有值的）。 */
  params: Record<string, string>;
}

/** 從 Hono 的 `c.req.query` 取值得來；給函式而不是 Context，測試比較好寫。 */
export function parseAuditQuery(get: (key: string) => string | undefined): AuditQueryState {
  const rawAction = (get("action") ?? "").trim();
  const action = ACTION_PATTERN.test(rawAction) ? rawAction : undefined;

  const rawResult = (get("result") ?? "").trim();
  const result = (AUDIT_RESULTS as string[]).includes(rawResult)
    ? (rawResult as AuditResult)
    : undefined;

  const from = normalizeDay(get("from"));
  const to = normalizeDay(get("to"));
  const since = from ? dayBoundary(from, "start") : null;
  const until = to ? dayBoundary(to, "end") : null;

  const rawPage = Number.parseInt((get("page") ?? "").trim(), 10);
  // 上限只是防止有人手改 query 讓 offset 變成天文數字（SQLite／MariaDB 都不喜歡）。
  const page = Number.isFinite(rawPage) && rawPage > 0 ? Math.min(rawPage, 100000) : 1;

  const params: Record<string, string> = {};
  if (action) params.action = action;
  if (result) params.result = result;
  if (from) params.from = from;
  if (to) params.to = to;

  return {
    filters: {
      action,
      result,
      since: since ?? undefined,
      until: until ?? undefined,
    },
    form: { action, result, from, to },
    page,
    params,
  };
}

/** 分頁連結：保留篩選條件，`page=1` 時省略（讓網址乾淨）。 */
export function auditQueryHref(
  basePath: string,
  params: Record<string, string>,
  page: number,
): string {
  const search = new URLSearchParams(params);
  if (page > 1) search.set("page", String(page));
  else search.delete("page");
  const query = search.toString();
  return query ? `${basePath}?${query}` : basePath;
}

export interface AuditPageData {
  logs: AuditRow[];
  total: number;
  /** 1-based，已夾在 `1..pageCount`。 */
  page: number;
  pageCount: number;
  perPage: number;
  form: AuditFilterForm;
  params: Record<string, string>;
  /** 目前資料出現過的動作名稱（篩選提示用）。 */
  actions: string[];
}

/**
 * 一頁稽核資料：解析查詢字串 → 先算總筆數 → 夾頁碼 → 取該頁。
 *
 * 先算 `total` 才夾頁碼，否則「?page=999」會拿到空頁而不是最後一頁；
 * 篩選條件同時餵給 `listAudit` 與 `countAudit`，畫面上的筆數與「共 N 筆」不會打架。
 */
export async function auditPageData(
  store: PlatformStore,
  scope: Pick<AuditFilter, "platformOnly" | "workspaceId">,
  get: (key: string) => string | undefined,
): Promise<AuditPageData> {
  const parsed = parseAuditQuery(get);
  const perPage = await getAuditPageSize();
  const filter: AuditFilter = { ...scope, ...parsed.filters };
  const total = await countAudit(store, filter);
  const pageCount = Math.max(1, Math.ceil(total / perPage));
  const page = Math.min(parsed.page, pageCount);
  const logs = await listAudit(store, {
    ...filter,
    limit: perPage,
    offset: (page - 1) * perPage,
  });
  return {
    logs,
    total,
    page,
    pageCount,
    perPage,
    form: parsed.form,
    params: parsed.params,
    actions: await listAuditActions(store, scope),
  };
}
