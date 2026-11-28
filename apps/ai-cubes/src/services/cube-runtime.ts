/**
 * 一顆 cube 的「現在要用的設定」：把資料庫那兩包交給 cube 自己解讀。
 *
 * ## 為什麼要集中在一支
 *
 * 以前每個呼叫端各自組 `ctx.config`／`ctx.secrets`：
 *
 *   - `{ ...manifest.defaultConfig, ...installation.config }` 這一行抄了五次
 *   - 金鑰有的解、有的給 `{}`、有的只解 manifest 宣告的
 *   - 設定頁的「測試連線」拿的是**還沒存檔的表單值**，跟真正會跑的設定是兩條路
 *
 * 結果就是「測得過、跑起來不對」這種最難查的分歧。現在只有一條：
 *
 * ```text
 * 資料庫 { data, secrets }
 *        ↓ cube.loadSetting()（沒有的話＝兩包合併）
 *     攤平的值 { key: value, ... }
 *        ↓ 依 schema 的 writeOnly 拆
 *   ctx.config / ctx.secrets
 * ```
 *
 * 設定頁的顯示值、測試連線、執行請求全部走這一支，所以「畫面上看到什麼」和
 * 「cube 執行時拿到什麼」是同一份。差別只在起點：顯示與測試用的 `data` 是
 * 「表單上剛打的」（`decodeCubeSettings`），執行用的是資料庫裡那一份
 * （`resolveCubeRuntime`）。
 *
 * ## 失敗時的行為
 *
 * 一律**不丟例外**（除了讀資料庫本身出錯）：cube 的 `loadSetting` 是外部程式
 * 碼，它壞掉不該讓設定頁變 500、也不該讓每一次執行都掛掉。載入失敗或逾時就退
 * 回「兩包直接合併」（也就是沒有 `loadSetting` 時的行為），並把原因留在
 * `error` 給呼叫端記 log。
 *
 * @module
 */

import { decryptSecret, listInstallationSecrets } from "@aicubes/kernel";
import type { InstallationView } from "@aicubes/kernel";
import { loadConfigSchema, loadCubeModule, serverWidget } from "@aicubes/cube-loader";
import type { ConfigSchemaDoc } from "@aicubes/cube-loader";
import { defaultLoadSetting, moveWriteOnlyToSecrets, splitSettingValues } from "@aicubes/cube-sdk";
import type { CubeModule, CubeSettingValues, CubeStoredSettings } from "@aicubes/cube-sdk";
import type { Deps } from "../config";

/**
 * `loadSetting()` 的時限。
 *
 * 比 `probe()`（20 秒，使用者正盯著按鈕）短很多，因為它跑在**每一條**執行請求
 * 前面：讓一個壞掉的 `loadSetting` 卡 20 秒，等於整個平台跟著卡。
 */
const LOAD_SETTING_TIMEOUT_MS = 5_000;

/** 解讀後的設定。 */
export interface CubeSettingDecode {
  /** 攤平後的設定值：平台只拿 schema 的 key 去查它。 */
  flat: CubeSettingValues;
  /** `flat` 去掉 `writeOnly`。 */
  config: Record<string, unknown>;
  /** `flat` 只留金鑰欄位（字串化）。 */
  secrets: Record<string, string>;
  /** 哪些 key 算金鑰：schema 的 `writeOnly` ∪ 資料庫 `secrets` 表裡的那幾個名字。 */
  secretKeys: string[];
  /** `loadSetting()` 沒有照約定運作的原因；一切正常時是 `null`。 */
  error: string | null;
}

/** 完整的執行期設定：解讀結果 ＋ 入口模組。 */
export interface CubeRuntime extends CubeSettingDecode {
  /** 入口模組；載入失敗時是 `null`（`error` 會有原因）。 */
  module: CubeModule | null;
  /** schema 宣告 `writeOnly` 的 key（`ctx.secrets` 的界線）。 */
  writeOnlyKeys: string[];
}

/** 只給 `Promise.race` 用的計時器；`finally` 一定要清掉。 */
async function withTimeout<T>(work: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label}逾時（${ms / 1000} 秒）`)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function messageOf(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  const text = String(error ?? "").trim();
  return text || "cube 沒有回報原因";
}

/** 這個安裝裡「寫得進去、讀不出來」的欄位名（schema 說了算；schema 壞掉＝沒有）。 */
export function writeOnlyKeysOf(deps: Deps, installation: InstallationView): string[] {
  const schema = loadConfigSchema(deps.config.paths, installation.version);
  if (!schema.ok) return [];
  return schema.doc.fields.filter((field) => field.writeOnly).map((field) => field.key);
}

/** 這個安裝存過的全部金鑰，解密後回傳。解不開的跳過（一把壞掉不該拖垮整包）。 */
export async function decryptedSecrets(
  deps: Deps,
  installationId: string,
): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const stored of await listInstallationSecrets(deps.store, installationId)) {
    try {
      out[stored.key] = decryptSecret(stored.valueEnc, deps.config.masterKey);
    } catch (error) {
      console.warn(`[cube] 金鑰解不開，略過 ${stored.key}：${messageOf(error)}`);
    }
  }
  return out;
}

/**
 * 把一包「已儲存形狀」的設定交給 cube 解讀，再依 schema 拆成 `config`／`secrets`。
 *
 * 起點刻意是參數而不是資料庫：設定頁的「測試連線」要拿**表單上剛打的**那份值，
 * 但它必須和存檔後執行時看到的是同一種形狀。
 */
export async function decodeCubeSettings(
  deps: Deps,
  installation: InstallationView,
  module: CubeModule | null,
  stored: CubeStoredSettings,
): Promise<CubeSettingDecode & { writeOnlyKeys: string[] }> {
  const version = installation.version;
  const writeOnlyKeys = writeOnlyKeysOf(deps, installation);
  let error: string | null = null;
  let flat: CubeSettingValues = defaultLoadSetting(stored);

  if (module && typeof module.loadSetting === "function") {
    try {
      const loaded = await withTimeout(
        Promise.resolve(
          module.loadSetting(stored, {
            id: version.cubeId,
            version: version.version,
            log: (...args: unknown[]) => console.log(`[cube:${version.cubeId}]`, ...args),
          }),
        ),
        LOAD_SETTING_TIMEOUT_MS,
        "讀取設定",
      );
      // 回傳不是物件就當它沒做事：寧可用資料庫原值，也不要把 `undefined` 傳下去。
      if (typeof loaded === "object" && loaded !== null && !Array.isArray(loaded)) {
        flat = loaded as CubeSettingValues;
      } else if (loaded !== undefined) {
        error = "loadSetting() 回傳的不是物件，已改用資料庫原值";
      }
    } catch (cause) {
      error = `loadSetting() 失敗：${messageOf(cause)}`;
    }
  }
  if (error) console.warn(`[cube] ${version.cubeId}@${version.version} ${error}`);

  // `writeOnly`（寫得進去、讀不出來）是「這個值不該被讀回去」的界線，但**不是**
  // 秘密的唯一來源：平台自己也會
  // 往 `secrets` 表寫值（例如申請核准後寫進 `UPLINE_TOKEN`，它根本不是任何一顆
  // cube 的 schema 欄位）。所以金鑰的判定是兩者的聯集 —— 只要它來自加密那一包，
  // 就不能出現在 `ctx.config` 裡。
  const secretKeys = new Set([...writeOnlyKeys, ...Object.keys(stored.secrets)]);
  const split = splitSettingValues(flat, secretKeys);
  return {
    flat,
    config: split.config,
    secrets: split.secrets,
    writeOnlyKeys,
    secretKeys: [...secretKeys],
    error,
  };
}

/**
 * 讀出這顆 cube 現在要用的設定（資料庫那一份）。
 *
 * `stored.data` 以 manifest 的 `defaultConfig` 為底再蓋上已存的值：沒存過的欄位
 * 才會有預設值，cube 看到的永遠是一份完整的資料（它不需要知道哪些是預設）。
 */
export async function resolveCubeRuntime(
  deps: Deps,
  installation: InstallationView,
): Promise<CubeRuntime> {
  const version = installation.version;
  const data: Record<string, unknown> = {
    ...((version.manifest.defaultConfig as Record<string, unknown> | undefined) ?? {}),
    ...installation.config,
  };
  const secrets = await decryptedSecrets(deps, installation.id);

  let module: CubeModule | null = null;
  let loadError: string | null = null;
  try {
    module = await loadCubeModule(deps.config.paths, version);
  } catch (cause) {
    loadError = `載入失敗：${messageOf(cause)}`;
    console.warn(`[cube] ${version.cubeId}@${version.version} ${loadError}`);
  }

  const decoded = await decodeCubeSettings(deps, installation, module, { data, secrets });
  return {
    ...decoded,
    module,
    error: decoded.error ?? loadError,
  };
}

/** 設定頁按「儲存」時給 `saveSetting()` 的時限（使用者正在等）。 */
const SAVE_SETTING_TIMEOUT_MS = 15_000;

export interface CubeSaveOutcome {
  /** `false` ＝ 這個存檔請求被拒絕（`errors` 會畫在表單上）。 */
  ok: boolean;
  /** 要寫進 `config_json` 的完整狀態；`undefined` ＝ 用平台自己算好的。 */
  data?: Record<string, unknown>;
  /** 要加密寫入的 key/value；`undefined` ＝ 用平台自己算好的。 */
  secrets?: Record<string, string>;
  errors: string[];
}

function saveErrorsOf(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item) => {
      if (typeof item === "string") return item.trim();
      const row = (typeof item === "object" && item !== null ? item : {}) as Record<string, unknown>;
      const message = String(row.message ?? "").trim();
      if (!message) return "";
      const key = String(row.key ?? "").trim();
      return key && !message.includes(key) ? `${key}：${message}` : message;
    })
    .filter((item) => item.length > 0);
}

/**
 * 把「表單上現在的整份值」交給 cube 的 `saveSetting()`，換成要落庫的兩包。
 *
 * 三個約定：
 *
 * 1. 沒實作 `saveSetting()`（或模組載不起來）→ 回 `{ ok: true }` 且不帶
 *    `data`／`secrets`，呼叫端沿用平台自己按 schema 切的那一份。**既有 15 顆
 *    cube 因此完全不用改。**
 * 2. 回傳 `ok: false`（或陣列格式的 `errors`）→ 整份不寫，錯誤畫在表單上。
 * 3. 丟例外／逾時 → 也是「不寫」。存檔失敗時靜靜存進去是最糟的結果：畫面說
 *    成功、跑起來才知道少了什麼。
 *
 * 回來的 `data` 會再過一次 `moveWriteOnlyToSecrets()`：金鑰只能在加密那一包，
 * 不管 cube 把它放在哪裡。
 */
export async function runCubeSaveSetting(
  installation: InstallationView,
  module: CubeModule | null,
  values: Record<string, unknown>,
  secretKeys: Iterable<string>,
): Promise<CubeSaveOutcome> {
  if (!module || typeof module.saveSetting !== "function") return { ok: true, errors: [] };
  const version = installation.version;
  let raw: unknown;
  try {
    raw = await withTimeout(
      Promise.resolve(
        module.saveSetting(values, {
          id: version.cubeId,
          version: version.version,
          log: (...args: unknown[]) => console.log(`[cube:${version.cubeId}]`, ...args),
        }),
      ),
      SAVE_SETTING_TIMEOUT_MS,
      "儲存設定",
    );
  } catch (cause) {
    return { ok: false, errors: [`saveSetting() 失敗：${messageOf(cause)}`] };
  }
  if (raw === undefined || raw === null) return { ok: true, errors: [] };
  const result = (typeof raw === "object" && raw !== null ? raw : {}) as {
    ok?: unknown;
    data?: unknown;
    secrets?: unknown;
    errors?: unknown;
  };
  const errors = saveErrorsOf(result.errors);
  if (result.ok === false || errors.length > 0) {
    return { ok: false, errors: errors.length > 0 ? errors : ["Cube 拒絕了這份設定（沒有說明原因）"] };
  }
  const data =
    typeof result.data === "object" && result.data !== null && !Array.isArray(result.data)
      ? (result.data as Record<string, unknown>)
      : undefined;
  const rawSecrets = typeof result.secrets === "object" && result.secrets !== null ? result.secrets : undefined;
  const secrets: Record<string, string> = {};
  for (const [key, value] of Object.entries(rawSecrets ?? {})) {
    if (value === undefined || value === null) continue;
    const text = typeof value === "string" ? value : String(value);
    if (text.trim() !== "") secrets[key] = text;
  }
  const guarded = data
    ? moveWriteOnlyToSecrets(data, secrets, secretKeys)
    : moveWriteOnlyToSecrets({}, secrets, secretKeys);
  if (guarded.moved.length > 0) {
    console.warn(
      `[cube] ${version.cubeId} 的 saveSetting() 把金鑰放進了 data（${guarded.moved.join("、")}），已改存進加密的 secrets`,
    );
  }
  return {
    ok: true,
    // 只有 cube 真的回了 data 才交出去：沒回就讓平台自己算好的那份留下來。
    data: data ? guarded.data : undefined,
    secrets: guarded.secrets,
    errors: [],
  };
}

/**
 * 給畫面用的設定值：**寫得進去、讀不出來的欄位不能出現在 HTML 裡**。
 *
 * 表單對 `writeOnly` 只顯示「已設定／尚未設定」，值本身由 `presentSecrets`
 * 決定 —— 把值塞進 `values` 會讓金鑰直接印在 `<input value="...">` 上。
 */
export function displayValuesOf(runtime: {
  flat: Record<string, unknown>;
  secretKeys: string[];
}): { values: Record<string, unknown>; presentSecrets: string[] } {
  const secretKeys = new Set(runtime.secretKeys);
  const values: Record<string, unknown> = {};
  const presentSecrets: string[] = [];
  for (const [key, value] of Object.entries(runtime.flat)) {
    if (secretKeys.has(key)) {
      if (value !== undefined && value !== null && String(value).trim() !== "") presentSecrets.push(key);
      continue;
    }
    values[key] = value;
  }
  return { values, presentSecrets };
}

/**
 * 這顆 cube 在**表單上看起來的樣子**：`flat` 為底，蓋上這一輪解析出來的值。
 *
 * 為什麼不是直接拿 `parseConfigValues()` 的 `config` 去呼叫 `saveSetting()`：
 *
 * - 那個 `config` 只有「一般欄位」，金鑰在另一個袋子裡，cube 收到的是半份狀態
 * - `writeOnly` 留空＝不變更，那個值只存在資料庫／`flat` 裡，不補進去 cube 就看不到
 * - 使用者清空一個非必填欄位時，`config` 是「沒有這個 key」，而 `flat` 還留著舊值
 *
 * 所以規則是逐欄位對照 schema：有解析結果就用它、沒有且是 `writeOnly` 就沿用舊值、
 * 沒有且不是 `writeOnly` 就是被清掉了。schema 沒宣告的 key 原樣留著（cube 自己塞
 * 進 `data` 的衍生值不能因為一次存檔就不見）。
 */
export function composedSettingValues(
  flat: Record<string, unknown>,
  doc: ConfigSchemaDoc | null,
  parsed: { config: Record<string, unknown>; secrets: Record<string, string> },
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...flat };
  for (const field of doc?.fields ?? []) {
    // 自訂元件不存在時畫面上根本沒有這一格，表單裡也就沒有它的值：照「空值＝清空」
    // 走下去會把使用者原本的設定刪掉（`parseConfigValues` 也是這樣跳過的）。
    if (field.kind === "widget" && !serverWidget(field.widget)) continue;
    const key = field.key;
    if (key in parsed.config) {
      next[key] = parsed.config[key];
      continue;
    }
    if (key in parsed.secrets) {
      next[key] = parsed.secrets[key];
      continue;
    }
    if (field.writeOnly) continue;
    delete next[key];
  }
  return next;
}
