/**
 * Cube SDK：cube 模組的形狀、設定讀寫的預設實作，以及平台與 cube 之間那份
 * 「攤平 JSON」的約定。
 *
 * ### 為什麼需要這個套件
 *
 * cube 的模組在平台眼裡本來只是一坨 `unknown`：每個呼叫端自己猜形狀
 * （`typeof cube.probe === "function"` 這種判斷散在七個地方），新增一個鉤子
 * 沒有人知道，也沒有任何地方定義「一個 cube 到底可以有什麼」。這裡把約定收成
 * 一份：型別、預設值、幾個純函式。
 *
 * ### cube 不一定要 import 這個套件
 *
 * cube 是**散布物**：打成 zip 給別人安裝，`cubes/official/*` 底下甚至沒有建置
 * 步驟（直接寫 `dist/index.js`）。所以約定是**結構相容**的 —— 只要預設匯出的
 * 物件有那些方法就好，`defineCube()` 只是給「有打包工具、想拿到型別推導」的
 * cube 用的身分函式（回傳原物件，不改變任何行為）。
 *
 * ### 設定值的形狀
 *
 * 平台與 cube 之間只有一種值：**攤平的 JSON**（key 就是 schema 的欄位名）。
 * 資料庫那一側才是兩包：
 *
 *   - `data`    一般值，明文存成 JSON
 *   - `secrets` 寫得進去、讀不出來的值（schema 的 `writeOnly`），加密後逐 key 存
 *
 * 讀：`loadSetting({ data, secrets })` → 攤平 JSON（預設就是兩包合併）
 * 寫：`saveSetting(攤平 JSON)` → `{ data, secrets }`（預設按 schema 的
 *     `writeOnly` 拆）
 *
 * 這個方向的選擇是有理由的：**平台永遠只認 schema 的 key**，cube 想在 `data`
 * 裡多塞自己的衍生值（算好的 DSN、上次探測的版本號）不會被平台清掉；而
 * `writeOnly` 的分類權仍然在 schema（＝安裝時就看得到、可以稽核的資料），
 * 不是 cube 執行時的一句回傳。
 *
 * ### `writeOnly` 是什麼
 *
 * JSON Schema draft-07 的標準關鍵字，意思是**寫得進去、讀不出來**。平台把它
 * 用在兩件事上：表單不回填（只顯示「已設定」）＋ 值存進加密的 `secrets` 表而
 * 不是 `config_json`。第二件事是平台多做的 —— 標準只規定「不要出現在回應裡」。
 *
 * 典型用法：`"format": "password"` ＋ `"writeOnly": true`。
 *
 * @module
 */

/** 資料庫裡那兩包：一般值與寫得進去、讀不出來的值。 */
export interface CubeStoredSettings {
  /** `cube_installations.config_json`：明文 JSON。 */
  data: Record<string, unknown>;
  /** `secrets` 表解出來的明文（逐 key）。 */
  secrets: Record<string, string>;
}

/**
 * 攤平後的設定值：key 是 schema 的欄位名（cube 也可以放自己的 key）。
 *
 * 平台只會拿 schema 宣告的 key 去查它 —— 多出來的 key 平台不看、但會原樣傳下
 * 去，所以 cube 可以拿它當「算一次的衍生值」的暫存區。
 */
export type CubeSettingValues = Record<string, unknown>;

/** `saveSetting()` 的回傳。 */
export interface CubeSaveResult {
  /** `false` 表示拒絕存檔，`errors` 會被畫在設定頁上。省略視為成功。 */
  ok?: boolean;
  /** 要寫進 `config_json` 的完整狀態（不是差異）。省略 = 沿用平台算好的。 */
  data?: Record<string, unknown>;
  /** 要加密寫入的 key/value。省略 = 空。 */
  secrets?: Record<string, string>;
  /** 拒絕存檔的原因（一次列完，不要只回第一個）。 */
  errors?: { key?: string; message: string }[];
}

/** 傳給 `loadSetting()` / `saveSetting()` 的環境。刻意只有這幾個欄位。 */
export interface CubeSettingContext {
  /** cube id。 */
  id: string;
  /** 版本字串（診斷用）。 */
  version?: string;
  log: (...args: unknown[]) => void;
}

/** `probe()` 的回傳（見 `services/cube-settings.ts`）。 */
export interface CubeProbeResult {
  ok: boolean;
  message?: string;
  reason?: string;
  details?: { label: string; value: string }[];
  followUp?: {
    name: string;
    payload?: Record<string, unknown>;
    confirmLabel?: string;
    question?: string;
  };
}

/** `ctx.paths`：資料目錄的**實際**位置（`AICUBES_ROOT` 決定，不一定是 cwd）。 */
export interface CubePaths {
  root: string;
  dataDir: string;
  shelfDir: string;
  cubesDir: string;
}

/**
 * 傳給 `create()` 的環境。
 *
 * 欄位依「誰在呼叫」而異（worker 裡的 ai／agent 拿得到 `fetch`、設定頁的 probe
 * 拿得到 `confirm`），所以除了這幾個固定欄位之外一律開放 —— **cube 只能相信自己
 * 用到的那幾個**，不要假設別的插槽也拿得到。
 *
 * 這個型別只出現在 `import type` 裡：cube 執行時不 import 這個套件（cube 是
 * zip 散布物，裝到別台機器上沒有 `node_modules` 可解析）。
 */
export interface CubeContext {
  /** cube id（`official.policy.basic`）。 */
  id: string;
  /** 版本字串；只有部分呼叫端會給（`ai`／`agent` 的 worker 沒帶）。 */
  version?: string;
  /** schema 宣告的一般值（不含金鑰）。 */
  config: Record<string, unknown>;
  /** schema 宣告 `writeOnly`、或平台自己寫進 `secrets` 表的值。 */
  secrets: Record<string, string>;
  /** 資料目錄；只有插槽動作與排程的呼叫端會給。 */
  paths?: CubePaths;
  /** 其他插槽的把手（目前只有稽核注入 `db`）。 */
  slots?: Record<string, unknown>;
  /** 受控的 `fetch`（目前只有 worker 內的 ai cube 拿得到）。 */
  fetch?: typeof fetch;
  log: (...args: unknown[]) => void;
}

/**
 * 排程佇列呼叫 `run(action, payload)` 時附上的執行契約（v8.72）。
 *
 * 佇列執行的工作一定會帶 `signal`／`timeoutMs`／`deadlineAt`；不經過佇列的
 * 直接呼叫（測試、未來的立即執行）可以省略。`signal` 會在期限到時 abort，
 * cube 應把它傳給 fetch／可取消的 I/O，並在收到中止後盡快停止、丟錯或回失敗；
 * 平台不再等待逾時工作，晚到的結果會被忽略（見平台規劃書 §4.16）。
 */
export interface ScheduleRunPayload {
  /** 排程設定的工作 id。 */
  jobId: string;
  /** 這次到期的名義時間（epoch ms）。 */
  scheduledFor: number;
  /** 平台在期限到時 abort；排程佇列執行時一定有。 */
  signal?: AbortSignal;
  /** 這次工作的逾時上限（毫秒）。 */
  timeoutMs?: number;
  /** 期限（epoch ms）；等於開始時間＋`timeoutMs`。 */
  deadlineAt?: number;
}

/** `create()` 回傳的物件：插槽 API 的方法就掛在它上面。 */
export interface CubeInstance {
  /**
   * 排程叫用（佇列 worker 與未來的立即執行共用）。
   *
   * 排程佇列執行時，payload 的形狀是 `ScheduleRunPayload`；其餘呼叫端可能傳
   * 自己的動作參數（例如程式碼插槽的 generate）。
   */
  run?(action: string, payload?: unknown): Promise<unknown>;
  close?(): Promise<void>;
  [name: string]: unknown;
}

/**
 * 一顆 cube 的模組形狀（預設匯出的那個物件）。
 *
 * 全部 optional：平台用「有沒有這個方法」決定功能存不存在，所以一顆只實作
 * `create` 的 cube 仍然完全合法 —— 這也是既有 15 顆官方 cube 不用改的原因。
 *
 * cube 端不需要匯入任何執行期程式碼，型別用 `satisfies CubeModule` 取得即可：
 *
 * ```ts
 * import type { CubeContext, CubeModule } from "@aicubes/cube-sdk";
 *
 * export default {
 *   async create(ctx: CubeContext) { ... },
 * } satisfies CubeModule;
 * ```
 */
export interface CubeModule {
  /** 建實例。回傳的物件上就是這顆 cube 的插槽 API 方法。 */
  create?: (ctx: CubeContext) => unknown | Promise<unknown>;
  /** 資料庫兩包 → 攤平 JSON。省略 = 兩包直接合併。 */
  loadSetting?: (
    stored: CubeStoredSettings,
    ctx: CubeSettingContext,
  ) => CubeSettingValues | Promise<CubeSettingValues>;
  /** 攤平 JSON → 兩包。省略 = 平台按 schema 的 `writeOnly` 拆。 */
  saveSetting?: (
    values: CubeSettingValues,
    ctx: CubeSettingContext,
  ) => CubeSaveResult | Promise<CubeSaveResult>;
  /** 設定頁「測試連線」。 */
  probe?: (ctx: CubeContext) => unknown | Promise<unknown>;
  /**
   * 設定頁「偵測模型能力」（AI 插槽用）：只探測、不寫任何設定。
   *
   * 回傳形狀由那顆 Cube 決定（AI Cube 目前回 `{ ok, profile }`），平台只負責
   * 把結果原樣收下、在存檔時一起寫進設定。
   */
  capabilities?: (ctx: CubeContext) => unknown | Promise<unknown>;
  /** 設定頁「動態選項」（`x-options-source`）。 */
  options?: (ctx: CubeContext, source: string) => unknown | Promise<unknown>;
}

/**
 * 標記一顆 cube。回傳原物件，**不做任何事** —— 它存在只是為了讓運算式有型別
 * 可推導（少了它，編譯器只會看到一個匿名物件）。
 */
export function defineCube<T extends CubeModule>(cube: T): T {
  return cube;
}

/** `loadSetting` 的預設實作：兩包直接合併（secrets 蓋過 data 的同名 key）。 */
export function defaultLoadSetting(stored: CubeStoredSettings): CubeSettingValues {
  return { ...stored.data, ...stored.secrets };
}

/**
 * 把攤平的值拆成 `ctx.config` 與 `ctx.secrets`。
 *
 * 界線只看 schema 宣告的 `writeOnly`：那是「寫得進去、讀不出來」的欄位，也就是
 * cube 執行時應該從 `ctx.secrets` 拿的東西。其他一律進 `ctx.config`。
 *
 * 值一律轉字串才放進 `secrets`（`ctx.secrets` 的型別是 `Record<string, string>`，
 * 而且它要能被加密成文字）；空字串與 `undefined` 不放 —— 「沒填」和「填了空字串」
 * 在秘密欄位上都要能被 cube 當成「沒有這把金鑰」。
 */
export function splitSettingValues(
  values: CubeSettingValues,
  writeOnlyKeys: Iterable<string>,
): { config: Record<string, unknown>; secrets: Record<string, string> } {
  const writeOnly = new Set(writeOnlyKeys);
  const config: Record<string, unknown> = {};
  const secrets: Record<string, string> = {};
  for (const [key, value] of Object.entries(values)) {
    if (writeOnly.has(key)) {
      if (value === undefined || value === null) continue;
      const text = typeof value === "string" ? value : String(value);
      if (text.trim() === "") continue;
      secrets[key] = text;
      continue;
    }
    config[key] = value;
  }
  return { config, secrets };
}

/**
 * 把 `saveSetting()` 回傳的 `data` 裡不該出現的值搬進 `secrets`。
 *
 * `writeOnly` 的欄位只能在加密的那一側。cube 若把金鑰放進 `data`（寫錯、或想
 * 繞過加密），平台**不擋這次存檔，只是把它搬到加密那一包** —— 擋下來只會讓
 * 管理員看到一句他無法處理的錯誤，而搬過去對結果是等價的。搬了會回報，讓寫錯
 * 的那顆 cube 在 log 裡看得到。
 */
export function moveWriteOnlyToSecrets(
  data: Record<string, unknown>,
  secrets: Record<string, string>,
  writeOnlyKeys: Iterable<string>,
): { data: Record<string, unknown>; secrets: Record<string, string>; moved: string[] } {
  const writeOnly = new Set(writeOnlyKeys);
  const nextData: Record<string, unknown> = {};
  const nextSecrets: Record<string, string> = { ...secrets };
  const moved: string[] = [];
  for (const [key, value] of Object.entries(data)) {
    if (!writeOnly.has(key)) {
      nextData[key] = value;
      continue;
    }
    moved.push(key);
    if (value === undefined || value === null) continue;
    const text = typeof value === "string" ? value : String(value);
    if (text.trim() === "") continue;
    // 已經是秘密的那一份優先：那是 cube 明確回報要加密的值。
    if (!nextSecrets[key]) nextSecrets[key] = text;
  }
  return { data: nextData, secrets: nextSecrets, moved };
}
