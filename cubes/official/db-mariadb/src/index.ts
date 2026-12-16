/**
 * Official MariaDB db-cube — 連到**使用者自己**的 MariaDB（BYO DB）。
 *
 * 平台不託管資料：這裡只開連線、跑語句，資料一直在使用者的伺服器上。所以這個
 * Cube 也不該有「把資料抄回平台」的行為。
 *
 * ## 契約：插槽 API 是文件，不是 SQL
 *
 * App 看到的是 `get`／`put`／`delete`／`find`／`collections`（見
 * `packages/shared/src/slot-api.ts` 的 `DB_SLOT_API`）：一份文件一列，存在
 * `{tablePrefix}cube_documents`。**一台機器人一個資料庫（或至少一個前綴）**：
 * 資料在同一個命名空間裡，不屬於某一把金鑰 —— 換一把 key 不會換一份資料。
 *
 * `query`／`select`／`exec`／交易是**平台內部**（agent 工具、稽核、migration）
 * 用的，不在插槽 API 表裡；公開入口 `/v1/slots/db/*` 叫不到它們。
 *
 * ## 為什麼有些地方特別囉唆
 *
 * 1. **維度一定先自己驗，不交給伺服器**。維度不符時 MariaDB 回的是
 *    `Incorrect vector value: '\x00\x00\x80?...'`（二進位亂碼）——看訊息的人
 *    不可能知道是自己送錯長度。所以 upsert／search 前先讀 `information_schema`
 *    的 `vector(N)` 比對，訊息寫成「這個資料表是 1536 維，你送來 768 維」。
 * 2. **能力只認實測，不認版本號**。MariaDB 13.0.2 有 `VECTOR` 與
 *    `VEC_DISTANCE_COSINE`／`VEC_DISTANCE_EUCLIDEAN`，但**沒有**
 *    `VEC_DISTANCE_DOT`。光看版本推不出這件事，所以 `probe()` 真的建一張表、
 *    真的查一次，並回報 `EXPLAIN` 有沒有用到向量索引。
 * 3. **`query()` 只准單一語句**。Bun 的 MySQL 協定允許 `select 1; select 2`
 *    回兩份結果集（實測如此），所以「一條字串跑多個語句」是真的做得到；
 *    這裡擋掉是行為約定，不是安全邊界 —— 真正的邊界是使用者的帳號權限。
 * 4. **資料庫不存在時不自己建，先問**。第一次接上一個新伺服器時，最常見的狀態
 *    就是「庫還沒開」。`CREATE DATABASE` 會動到伺服器的結構，那是管理員的決定，
 *    所以 `probe()` 只回一句「要建立嗎？」（`followUp`），使用者按下確認之後平台
 *    把同一個請求再送一次（帶 `ctx.confirm`），這時才真的建立。
 *
 * ## 給寫 cube 的人
 *
 * 這個檔案是 cube 的入口，執行在 kernel 的 worker 裡（`probe-host.ts`／
 * `options-host.ts`）。可以 `import { SQL } from "bun"`，因為平台就是 Bun；
 * 但**不要**假設 `ctx.fetch` 存在 —— 這裡不需要 HTTP。
 *
 * @module
 */

import { SQL } from "bun";
import type { ReservedSQL } from "bun";
import { randomUUID } from "node:crypto";
import type {
  CubeContext,
  CubeModule,
  CubeSaveResult,
  CubeSettingContext,
  CubeSettingValues,
} from "@aicubes/cube-sdk";

/**
 * 一列結果：欄位名 → 值。
 *
 * 這裡刻意**不**收窄值型別：驅動回什麼就傳什麼（`BIGINT` 是字串、`JSON` 已經
 * 解成物件），要不要轉是 `normalizeRows()` 與呼叫端的事。
 */
type Row = Record<string, unknown>;

/** 驅動結果集上的欄位描述；MySQL 協定的型別編號在 `type`（`normalizeRows()` 靠它挑欄位）。 */
interface ResultColumn {
  name?: unknown;
  type?: unknown;
}

/**
 * 結果集：一列一列的陣列，外加驅動掛在上面的 `columns`。
 *
 * 只有 MySQL／MariaDB 的 `columns` 會帶欄位型別（`SELECT` 才會有）；其他語句與
 * 其他驅動沒有這個屬性，所以它是 optional。
 */
type ResultRows = Row[] & { columns?: ResultColumn[] | null };

/** `tableMeta()` 的回傳：一張向量資料表實際的維度與距離函式。 */
interface TableMeta {
  table: string;
  dimensions: number;
  metric: string;
}

/** `connectionOptions()` 的覆寫：目前只有「這次要連哪一個庫」。 */
interface ConnectionOverrides {
  database?: string;
}

/** `probe()` 的向量能力實測結果。`reason` 只在不可用時有字（可用是 `null`）。 */
interface VectorProbe {
  supported: boolean;
  metrics: string[];
  indexUsed: boolean;
  reason: string | null;
}

/** 識別字：英數字與底線。跟 MariaDB 的識別字上限（64）取交集，這裡更嚴。 */
const IDENT = /^[A-Za-z0-9_]{1,48}$/;
/** 主鍵欄位長度：`varchar(48)` 在 utf8mb4 是 192 bytes，低於向量索引 256 bytes 的上限。
 *  `varchar(64)`（256 bytes）**建不起來**，實測錯誤：Primary key was too long for vector indexes。 */
const ID_MAX = 48;
/** 一次查詢最多回幾列（只截斷回傳值，不是 SQL 的 LIMIT）。 */
const MAX_QUERY_ROWS = 500;
/** 一次 upsert 最多幾筆：太多筆會讓單一 transaction 鎖住表。 */
const MAX_UPSERT_ROWS = 200;
/** KNN 一次最多回幾筆。 */
const MAX_SEARCH_LIMIT = 100;
/** `select` 一次最多回幾列（它是給 agent 用的唯讀查詢，不是匯出工具）。 */
const MAX_SELECT_LIMIT = 200;

/** 文件 API 的名稱：collection 與 id 都只准這些字元。 */
const DOC_NAME = /^[A-Za-z0-9_-]{1,64}$/;
/** `find` 一次最多回幾份文件。 */
const MAX_FIND_LIMIT = 200;
/** 文件表（會接在設定的資料表前綴後面）。 */
const DOC_TABLE = "cube_documents";
const MAX_DIMENSIONS = 16383;
/** 每個距離函式對應的 MariaDB 函式名稱。 */
const METRIC_FN: Record<string, string> = {
  cosine: "VEC_DISTANCE_COSINE",
  euclidean: "VEC_DISTANCE_EUCLIDEAN",
  dot: "VEC_DISTANCE_DOT",
};
/** `SHOW DATABASES` 會列出這幾個系統庫，設定頁選單不該出現它們。 */
const SYSTEM_DATABASES = new Set(["information_schema", "performance_schema", "mysql", "sys"]);
/**
 * 「還沒有預設資料庫」時連到哪。
 *
 * Bun 的 mariadb adapter 在 `database` 是空字串／undefined 時會**自己填 `mariadb`**，
 * 實測直接死在 `Unknown database 'mariadb'` —— 所以不能靠「不給 database」來連
 * 沒有預設庫的連線。`information_schema` 是唯一保證進得去的庫（任何帳號都可以），
 * 而且 `SHOW DATABASES` 在它上面只會列出這個帳號有權限的庫。
 */
const SYSTEM_DATABASE = "information_schema";
/**
 * 願意自動建立的名字形狀。比其他識別字寬一點（多了 `-`，實務上很常見），
 * 但**不含反引號、空白與反斜線**，所以拼進 `CREATE DATABASE` 不會變成注入。
 */
const DATABASE_NAME = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,63}$/;
/** `probe()` 的 `ctx.confirm.name`：使用者同意了「建立這個資料庫」。 */
const CONFIRM_CREATE_DATABASE = "createDatabase";

class CubeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CubeError";
  }
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * 驅動會把整數與定點數當**字串**回傳，SQLite 不會。
 *
 * 實測（MariaDB 13.0.2 + Bun 1.4）：`BIGINT` 欄位回來是 `"1795007199738"`、
 * `SUM()` 是 `"1244"`、`AVG()` 是 `"483.5000"`，只有 `COUNT(*)` 剛好是 number。
 * 平台用 `BIGINT` 存毫秒時間戳，`new Date("1795007199738")` 是 **Invalid Date**
 * —— 頁面上的時間會整片壞掉，而且是換了資料庫才會出現的那種壞。
 *
 * 所以這裡依欄位型別（`rows.columns` 的 MySQL 型別編號）把數字字串轉回 number。
 * 只轉**欄位型別本來就是數字**的值：`TEXT` 欄位存 `"1"`（`sys_settings.value`
 * 就是 JSON 字串）不會被誤轉。
 *
 * 超過 `Number.MAX_SAFE_INTEGER` 的值保持字串：轉了會失真，那種欄位本來就該由
 * 呼叫端自己決定怎麼處理。
 */
const NUMERIC_COLUMN_TYPES = new Set([0, 1, 2, 3, 8, 9, 246]);

function numberFrom(value: unknown): unknown {
  if (typeof value !== "string") return value;
  if (!/^-?\d+(?:\.\d+)?$/.test(value)) return value;
  const parsed = Number(value);
  return Number.isFinite(parsed) && Math.abs(parsed) <= Number.MAX_SAFE_INTEGER ? parsed : value;
}

function normalizeRows(rows: ResultRows): Row[] {
  const columns = Array.isArray(rows.columns) ? rows.columns : null;
  if (!columns || columns.length === 0) return rows;
  const numeric = new Set<string>();
  for (const column of columns) {
    if (column && NUMERIC_COLUMN_TYPES.has(Number(column.type))) numeric.add(String(column.name));
  }
  if (numeric.size === 0) return rows;
  return rows.map((row) => {
    const next: Row = {};
    for (const [key, value] of Object.entries(row)) {
      next[key] = numeric.has(key) ? numberFrom(value) : value;
    }
    return next;
  });
}

/**
 * 把驅動的訊息翻成「看的人知道要做什麼」的一句話。
 *
 * 實測到的原文（MariaDB 13.0.2 + Bun 1.4）：帳密錯是 `Access denied for user`、
 * 庫不存在是 `Unknown database`、連不上是 `Failed to connect`，
 * **而且主機打錯跟連接埠沒開都是後者** —— 所以不能寫成「主機不存在」。
 */
function friendly(error: unknown): CubeError {
  const message = error instanceof Error ? error.message : String(error);
  // 驅動的錯誤物件多帶 `code`／`errno`（MySQL 協定的錯誤碼），型別上不是 `Error`
  // 的標準欄位，所以只取這兩個、其餘一律不信。
  const driverError =
    error && typeof error === "object" ? (error as { code?: unknown; errno?: unknown }) : undefined;
  const code = driverError?.code;
  const errno = driverError?.errno;
  // **1044 一定要排在 1045 前面**：兩者的訊息都長成 `Access denied for user …`，
  // 但 1044 是「這個帳號沒有那個資料庫的權限」、1045 才是帳密錯。混在一起會叫
  // 人去改一組其實正確的密碼（實測：受限帳號 CREATE DATABASE 就是 1044）。
  if (errno === 1044 || /Access denied for user .* to database/.test(message)) {
    return new CubeError(
      "這個帳號沒有那個資料庫的權限（伺服器回 Access denied to database）：請找資料庫管理員開權限，或換一個帳號",
    );
  }
  if (message.startsWith("Access denied for user")) {
    return new CubeError("帳號或密碼不正確（伺服器回 Access denied）");
  }
  if (/^Unknown database/.test(message)) {
    const missing = /^Unknown database '([^']*)'/.exec(message);
    const name = missing ? missing[1] : "";
    // 「去哪一頁按哪一顆按鈕」留給呼叫端講（設定頁有 followUp 的那顆按鈕，
    // 工具錯誤則沒有那個畫面）。這裡只說「這個庫不存在」。
    return new CubeError(`找不到資料庫${name ? `「${name}」` : ""}（伺服器回 Unknown database）：請確認名稱，或把它建立起來`);
  }
  if (code === "ERR_MYSQL_CONNECTION_REFUSED" || message === "Failed to connect") {
    return new CubeError(
      "連不上資料庫伺服器：請確認位址與連接埠，以及那台主機是否允許平台連線（主機名稱打錯也會是這個訊息）",
    );
  }
  if (/Incorrect vector value/i.test(message)) {
    return new CubeError("向量的維度或內容與資料表不符（伺服器回 Incorrect vector value）");
  }
  if (/doesn't exist|does not exist/i.test(message)) {
    if (/FUNCTION/i.test(message)) {
      return new CubeError("這個伺服器沒有這個函式：版本可能太舊（向量函式需要 MariaDB 11.7 以上）");
    }
    return new CubeError("資料表不存在：請先呼叫 vector.createTable 建立");
  }
  if (/has more than 'max_user_connections'|Too many connections/i.test(message)) {
    return new CubeError("伺服器連線數已滿：請檢查這個帳號的連線上限");
  }
  if (/Connection closed|ECONNRESET/i.test(message)) {
    return new CubeError("連線被中斷：伺服器可能逾時或重啟，請再試一次");
  }
  if (/Query timeout|timed out/i.test(message)) {
    return new CubeError("操作逾時：查詢跑太久了");
  }
  return new CubeError(message);
}

function toCubeError(error: unknown): CubeError {
  return error instanceof CubeError ? error : friendly(error);
}

/** 把 async 函式包成「錯誤一定是看得懂的一句話」。 */
function run<T>(fn: () => T | Promise<T>): Promise<T> {
  return Promise.resolve()
    .then(fn)
    .catch((error) => {
      throw toCubeError(error);
    });
}

/**
 * 測試失敗時要回給平台的東西：一句話，外加**如果做得到**一個「按一下就好」的下一步。
 *
 * `followUp` 的內容平台並不懂 —— 它只負責把 `name` 與 `payload` 原樣送回來
 * （協議在 `cubes/docs/README.md`）。所以這裡可以講「資料庫不存在，要建立嗎？」
 * 而不必讓平台知道資料庫是什麼。
 */
function probeFailure(error: unknown, config: Record<string, unknown>) {
  const reason = friendly(error).message;
  const message = error instanceof Error ? error.message : String(error);
  if (!/^Unknown database/.test(message)) return { ok: false, reason };
  const database = text(config.database);
  // 名字不適合自動建立（含反引號／空白…）就不要提議：按了只會得到第二個錯誤。
  // 這裡要順便講「不能自動建立」，否則畫面上一顆按鈕都沒有，看的人不知道為什麼。
  if (!DATABASE_NAME.test(database)) {
    return {
      ok: false,
      reason: `${reason}（這個名稱含有不能自動建立的符號：請改成英數字、底線或連字號，或請資料庫管理員建立）`,
    };
  }
  return {
    ok: false,
    reason,
    followUp: {
      name: CONFIRM_CREATE_DATABASE,
      question: `伺服器上沒有資料庫「${database}」。現在建立一個嗎？會用這組帳密建一個空庫，不會動到既有的資料。`,
      confirmLabel: `建立資料庫 ${database}`,
      payload: { database },
    },
  };
}

/** 從設定與金鑰組出驅動選項。刻意用物件而不是 URL：密碼有 `@`／`/` 時 URL 會壞掉。 */
function connectionOptions(
  config: Record<string, unknown>,
  secrets: Record<string, string>,
  overrides: ConnectionOverrides = {},
): SQL.Options {
  const host = text(config.host);
  if (!host) throw new CubeError("沒有填主機位址");
  const port = Number(config.port ?? 3306);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new CubeError("連接埠必須是 1–65535 的整數");
  }
  const user = text(config.user);
  if (!user) throw new CubeError("沒有填帳號");
  const database = text(overrides.database ?? config.database);
  if (!database) throw new CubeError("沒有填資料庫名稱");

  return {
    adapter: "mariadb",
    hostname: host,
    port,
    username: user,
    // 密碼是這顆 Cube **自己**宣告的設定欄位（`config.schema.json` 的
    // `password` + `writeOnly`）：值由平台加密存放、執行時放進 `ctx.secrets`。
    password: text(secrets && secrets.password),
    database,
    tls: config.ssl === true,
    connectionTimeout: 5,
    idleTimeout: 30,
    max: 2,
    // 擺在最後：`database` 之類的覆寫要蓋得掉預設值。
    ...overrides,
  };
}

function connect(
  config: Record<string, unknown>,
  secrets: Record<string, string>,
  overrides: ConnectionOverrides = {},
): SQL {
  return new SQL(connectionOptions(config, secrets, overrides));
}

/**
 * 建立一個空的資料庫。**只在使用者按下確認之後**才會被呼叫（`probe()` 的
 * `ctx.confirm`）：cube 不自己決定要不要動伺服器的結構。
 *
 * 名稱先過 `DATABASE_NAME` 才拼進 SQL —— 這也是為什麼這裡可以直接用樣板字串：
 * 反引號與空白根本進不來。不合法就明確回一句「請自己建」，不要偷偷改成別的名字。
 */
async function createDatabase(
  config: Record<string, unknown>,
  secrets: Record<string, string>,
  name: string,
): Promise<{ database: string; created: boolean }> {
  if (!DATABASE_NAME.test(name)) {
    throw new CubeError(
      `資料庫名稱「${name}」不能自動建立（只能用英數字、底線與連字號，最多 64 字元）：` +
        "請先在伺服器上建立，或改用一個簡單的名字",
    );
  }
  const sql = connect(config, secrets, { database: SYSTEM_DATABASE });
  try {
    const rows = await sql.unsafe(
      "SELECT SCHEMA_NAME AS name FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = ?",
      [name],
    );
    if (rows.length > 0) return { database: name, created: false };
    // 不指定 collation：`CHARACTER SET utf8mb4` 會用伺服器對這個字集的預設
    // （MariaDB 13 是 utf8mb4_uca1400_ai_ci）。指定一個固定的 collation 反而
    // 在舊伺服器上建不起來，而使用者之後可以自己改。
    await sql.unsafe(`CREATE DATABASE \`${name}\` CHARACTER SET utf8mb4`);
    return { database: name, created: true };
  } catch (error) {
    throw toCubeError(error);
  } finally {
    await closeQuietly(sql);
  }
}

async function closeQuietly(sql: SQL | null): Promise<void> {
  if (!sql) return;
  try {
    await sql.close();
  } catch {
    // 已經斷了；關不掉不算錯
  }
}

/**
 * 資料表前綴的形狀：英數字與底線，最多 20 字元（**空字串合法**＝不加前綴）。
 *
 * 這條規則只有這一份。以前它被抄了三份（`resolveTable()`、`options("tables")`、
 * `probe()`），而且三份的**反應不一樣**：`resolveTable()` 丟錯，另外兩個靜默降級成
 * 空前綴。於是填 `vec-` 的人按「測試設定」得到綠燈（probe 用空前綴建暫存表）、
 * 資料表選單列出沒有前綴的名字，等到第一次 `select()` 才炸 —— 錯的時間點離設定的
 * 時間點差了很遠。現在三處共用 `tablePrefixOf()`，並由 `saveSetting()` 在存檔時就擋。
 */
const TABLE_PREFIX = /^[A-Za-z0-9_]{0,20}$/;

/**
 * 設定裡的資料表前綴 → 實際會用的前綴。
 *
 * 不合法回 `null`，由呼叫端決定要丟錯（查詢路徑）還是降級（設定頁的探測與選單，
 * 那裡要讓管理員看得到畫面，而不是整個頁面 500）。
 */
function tablePrefixOf(config: Record<string, unknown>): string | null {
  const prefix = text(config.tablePrefix);
  return TABLE_PREFIX.test(prefix) ? prefix : null;
}

/**
 * 主機位址的形狀：回一句「哪裡不對」，`null` ＝沒問題。
 *
 * 這幾種貼法平台都驗得過（`host` 就是一個自由字串），但 `connectionOptions()` 會
 * 原樣把它當 `hostname` 送出去，結果是 DNS 查詢失敗 —— 而**錯誤訊息裡會出現整串字**，
 * 貼進來的那串連密碼一起被印在設定頁與 log 上。所以在存檔這一關就擋。
 *
 * IPv6 位址（`::1`）例外：它本來就有冒號，不能當成「位址黏了連接埠」。
 */
function hostProblemOf(host: string): string | null {
  if (!host) return null; // 必填由平台的 schema 負責
  if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(host)) {
    return "「主機位址」只填主機名稱或 IP，不要帶 mysql:// 這種開頭（帳號、密碼填下面兩格）";
  }
  if (host.includes("@")) return "「主機位址」不要帶 @：帳號與密碼填在下面兩格";
  if (host.includes("/")) return "「主機位址」不要帶 /：資料庫名稱填在「資料庫」那一格";
  if (/\s/.test(host)) return "「主機位址」中間有空白或換行：可能是複製到兩行";
  if (!host.includes("::") && /:\d+$/.test(host)) {
    return `「主機位址」不要帶連接埠：主機填 ${host.replace(/:\d+$/, "")}、連接埠填 ${host.slice(host.lastIndexOf(":") + 1)}`;
  }
  return null;
}

/**
 * 資料表全名：前綴 ＋ 名稱。
 *
 * 名稱已經帶前綴時不重複加 —— 呼叫端從 `describe()` 拿到的是全名，再拿回來用
 * 不該變成 `aicubes_aicubes_x`。
 */
function resolveTable(
  config: Record<string, unknown>,
  name: unknown,
): { full: string; quoted: string } {
  const raw = text(name);
  if (!raw) throw new CubeError("沒有指定資料表名稱");
  const prefix = tablePrefixOf(config);
  if (prefix === null) {
    throw new CubeError(
      `資料表前綴「${text(config.tablePrefix)}」不合法：只能用英數字與底線，最多 20 字元`,
    );
  }
  const full = prefix && !raw.startsWith(prefix) ? `${prefix}${raw}` : raw;
  if (!IDENT.test(full)) {
    throw new CubeError(`資料表名稱不合法：${full}（只能用英數字與底線，最多 ${ID_MAX} 字元）`);
  }
  return { full, quoted: `\`${full}\`` };
}

/**
 * 欄位名。和資料表名分開，是因為這裡沒有前綴規則：`select` 的欄位就是使用者
 * 自己表上的欄位，原樣驗證就好。
 */
function resolveColumn(name: unknown): string {
  const raw = text(name);
  if (raw === "*") return "*";
  if (!IDENT.test(raw)) {
    throw new CubeError(`欄位名稱不合法：${raw}（只能用英數字與底線，最多 ${ID_MAX} 字元）`);
  }
  return `\`${raw}\``;
}

function embeddingText(embedding: unknown, dimensions: number): string {
  if (!Array.isArray(embedding)) throw new CubeError("embedding 必須是數字陣列");
  if (embedding.length !== dimensions) {
    throw new CubeError(`這個資料表是 ${dimensions} 維，你送來 ${embedding.length} 維`);
  }
  for (const value of embedding) {
    if (typeof value !== "number" || !Number.isFinite(value)) {
      throw new CubeError("embedding 裡只能有有限數字（NaN／Infinity 不行）");
    }
  }
  // VEC_FromText 認 JSON 陣列字串；指數表示法（1e-7）實測也吃得下。
  return JSON.stringify(embedding);
}

/** JSON 欄位在 Bun 已經被解析成物件，但換驅動／舊伺服器可能回字串，所以兩種都收。 */
function parseMetadata(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") {
    try {
      return JSON.parse(value);
    } catch {
      return value;
    }
  }
  return value;
}

/**
 * 讀資料表真正的維度與距離函式。
 *
 * 維度來自 `information_schema.columns.column_type`（`vector(1536)`）；
 * 距離函式只存在於 `SHOW CREATE TABLE` 的 `DISTANCE='cosine'`。
 * 沒有這個資料表就回 `null` —— 呼叫端自行決定是「要先建立」還是「忽略」。
 */
async function tableMeta(sql: SQL, full: string): Promise<TableMeta | null> {
  const rows = await sql.unsafe<Row[]>(
    `SELECT column_type AS type FROM information_schema.columns
      WHERE table_schema = DATABASE() AND table_name = ? AND column_name = 'embedding'`,
    [full],
  );
  if (rows.length === 0) return null;
  const matched = /vector\((\d+)\)/i.exec(String(rows[0].type ?? ""));
  if (!matched) return null;
  const ddl = await sql.unsafe(`SHOW CREATE TABLE \`${full}\``);
  const ddlText = ddl.length > 0 ? Object.values(ddl[0]).join("\n") : "";
  // 實際輸出長這樣（反引號包住關鍵字，不是純 SQL）：
  //   VECTOR KEY `embedding` (`embedding`) `M`='8' `DISTANCE`='cosine'
  const distance = /`?DISTANCE`?\s*=\s*'([a-z]+)'/i.exec(ddlText);
  return {
    table: full,
    dimensions: Number(matched[1]),
    // 沒寫 DISTANCE 時 MariaDB 的預設是 euclidean（不是 cosine）。
    metric: distance ? distance[1].toLowerCase() : "euclidean",
  };
}

/** 實測某個距離函式存不存在；版本號推不出來（13.0.2 就缺 DOT）。 */
async function hasFunction(sql: SQL, name: string): Promise<boolean> {
  try {
    await sql.unsafe(`SELECT ${name}(VEC_FromText('[1,0]'), VEC_FromText('[0,1]')) AS d`);
    return true;
  } catch {
    return false;
  }
}

/**
 * 把一段 SQL 切成單一語句。
 *
 * 為什麼不把整包丟給驅動：MariaDB 的協定支援多語句（實測可以），但它在**第一條**
 * 失敗時就中止其餘語句，而且只回一條訊息。逐句送才指得出「第幾句、長什麼樣」——
 * 平台 migration 失敗時這是唯一能定位的線索。
 *
 * 只處理三種會讓 `;` 失去意義的情況：字串、識別字、註解。我們的 DDL 就用到
 * `'{}'`、`'[]'`、`` `key` `` 與 `--` 註解。
 */
function splitStatements(source: string): string[] {
  const parts: string[] = [];
  let current = "";
  let quote: string | null = null;
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    const next = source[i + 1];
    if (quote) {
      current += ch;
      if (ch === "\\" && quote !== "`") {
        current += next ?? "";
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === "-" && next === "-") {
      const nl = source.indexOf("\n", i);
      const end = nl === -1 ? source.length : nl;
      current += source.slice(i, end);
      i = end - 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      const close = source.indexOf("*/", i + 2);
      const end = close === -1 ? source.length : close + 2;
      current += source.slice(i, end);
      i = end - 1;
      continue;
    }
    if (ch === ";") {
      parts.push(current);
      current = "";
      continue;
    }
    current += ch;
  }
  parts.push(current);
  return parts.map((part) => part.trim()).filter((part) => part.length > 0);
}

async function releaseQuietly(conn: ReservedSQL | null): Promise<void> {
  if (!conn) return;
  try {
    await conn.release();
  } catch {
    // 連線已經斷了；釋放不掉不算錯，反正它會自己回收
  }
}

/**
 * `probe()` 的環境。
 *
 * 使用者按下 `followUp` 的確認按鈕之後，平台把**同一個請求**再送一次、只多帶
 * `ctx.confirm`（協議在 `cubes/docs/README.md`）。`CubeContext` 沒有這個欄位，
 * 所以用區域型別補上 —— 執行時照樣先做 `typeof` 檢查，形狀不對就當成沒確認。
 */
interface ProbeContext extends CubeContext {
  confirm?: { name?: unknown; payload?: { database?: unknown } | null } | null;
}

/** 文件 API 的 collection／id：英數字、底線、減號，1–64 字。 */
function docName(value: unknown, label: string): string {
  const name = String(value ?? "");
  if (!DOC_NAME.test(name)) {
    throw new CubeError(`${label} 只能是英數字、底線或減號（1–64 字）：${name}`);
  }
  return name;
}

/** 一份文件一定是一個 JSON 物件；陣列與 `null` 不是「一份文件」。 */
function readDoc(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new CubeError("doc 必須是一個 JSON 物件");
  }
  return value as Record<string, unknown>;
}

/** `where` 的等值比對：JSON 值逐字比，物件／陣列的順序也一致才算相等。 */
function sameJson(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

export default {
  /**
   * 執行時拿到的資料庫把手。
   *
   * 連線是**延後建立**的：管理員只按「測試連線」時不該開一份連線池；真的下語句
   * 才連。連線失敗因此也會在第一次操作時才出現（驅動行為），錯誤訊息已經翻好。
   */
  async create(ctx: CubeContext) {
    const config = ctx.config ?? {};
    const secrets = ctx.secrets ?? {};
    /** 連線池。延後建立：管理員只按「測試連線」時不該開一份池。 */
    let sql: SQL | null = null;
    /** 交易中釘住的那一條連線。有值時**所有**查詢都要走它。 */
    let pinned: ReservedSQL | null = null;
    /** 每個資料表的維度／metric 快取；同一個 worker 內重複查表不用再問。 */
    const cache = new Map<string, TableMeta>();

    const pool = () => (sql ??= connect(config, secrets));

    /**
     * 查詢要走哪一條連線。
     *
     * 交易期間一定要走 `pinned`：池子裡每次呼叫可能拿到不同連線，`BEGIN` 在一條、
     * `INSERT` 在另一條的話，交易等於不存在（Bun 的池子就是這樣）。
     */
    const db = () => pinned ?? pool();

    /** 文件表全名（不帶反引號）：設定的前綴 ＋ `cube_documents`。 */
    function documentsTableName(): string {
      const prefix = tablePrefixOf(config);
      if (prefix === null) {
        throw new CubeError(
          `資料表前綴「${text(config.tablePrefix)}」不合法：只能用英數字與底線，最多 20 字元`,
        );
      }
      return `${prefix}${DOC_TABLE}`;
    }

    /** 文件表全名（帶反引號，給 SQL 用）。 */
    function documentsTable(): string {
      return `\`${documentsTableName()}\``;
    }

    /**
     * 建文件表（第一次用到才建），順便把舊版留下的 `api_key` 欄位收掉。
     *
     * 一份文件一列：`(collection, doc_id)` 是主鍵。同一台機器人的資料在同一個
     * 命名空間裡；不同機器人靠不同的資料庫或 `tablePrefix` 分開。
     */
    let documentsReady: Promise<void> | null = null;
    function ensureDocuments(): Promise<void> {
      documentsReady ??= (async () => {
        const table = documentsTableName();
        // 舊版的表有 `api_key` 欄位（多 App 共用一個資料庫時的命名空間）。先把它
        // 改名成備份表，建好新表再把資料併進來 —— 這條路可以重跑，中途失敗不會
        // 弄丟資料（MariaDB 的 DDL 不是交易，所以只好讓每一步都冪等）。
        const columns = await db().unsafe<Row[]>(
          `SELECT COLUMN_NAME AS name FROM information_schema.COLUMNS
           WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?`,
          [table],
        );
        if (columns.some((column) => String(column.name) === "api_key")) {
          await db().unsafe(`DROP TABLE IF EXISTS \`${table}_v1\``);
          await db().unsafe(`RENAME TABLE \`${table}\` TO \`${table}_v1\``);
        }
        await db().unsafe(
          `CREATE TABLE IF NOT EXISTS \`${table}\` (
            collection VARCHAR(64) NOT NULL,
            doc_id VARCHAR(64) NOT NULL,
            body LONGTEXT NOT NULL,
            updated_at BIGINT NOT NULL,
            PRIMARY KEY (collection, doc_id)
          ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
        );

        // 上一次遷移留下的備份表：資料併進來（舊的 key 各自一份，取最新的一份），
        // 併完就刪掉。`ON DUPLICATE KEY` 讓這一步重跑也不會出錯。
        const leftovers = await db().unsafe<Row[]>(
          `SELECT TABLE_NAME AS name FROM information_schema.TABLES
           WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?`,
          [`${table}_v1`],
        );
        if (leftovers.length > 0) {
          // 同一份文件可能在舊表裡有好幾列（各把 key 各一列）：取 `updated_at`
          // 最新的那一份。用 `VALUES()` 比時間，不依賴列的處理順序。
          await db().unsafe(
            `INSERT INTO \`${table}\` (collection, doc_id, body, updated_at)
             SELECT collection, doc_id, body, updated_at FROM \`${table}_v1\`
             ON DUPLICATE KEY UPDATE
               body = IF(VALUES(updated_at) >= updated_at, VALUES(body), body),
               updated_at = GREATEST(updated_at, VALUES(updated_at))`,
          );
          await db().unsafe(`DROP TABLE \`${table}_v1\``);
        }
      })();
      return documentsReady;
    }

    /**
     * 結束交易。`commit()` 與 `rollback()` 只差一個字，共用這段。
     *
     * 先把 `pinned` 清掉才送 COMMIT／ROLLBACK，避免指令本身又走回同一個分支。
     */
    async function endTransaction(command: string): Promise<{ ok: true }> {
      if (!pinned) throw new CubeError("沒有進行中的交易");
      const conn = pinned;
      pinned = null;
      let failure: unknown = null;
      try {
        await conn.unsafe(command);
      } catch (error) {
        failure = error;
      } finally {
        await releaseQuietly(conn);
      }
      if (failure) throw toCubeError(failure);
      return { ok: true };
    }

    async function meta(full: string): Promise<TableMeta | null> {
      // `has()` 已經確認過才取；`Map.get()` 的型別仍帶 `undefined`，所以這裡明確收掉。
      if (cache.has(full)) return cache.get(full)!;
      const value = await tableMeta(db(), full);
      if (value) cache.set(full, value);
      return value;
    }

    return {
      async close() {
        await releaseQuietly(pinned);
        pinned = null;
        await closeQuietly(sql);
        sql = null;
      },

      ping() {
        return run(async () => {
          const rows = await db().unsafe<Row[]>("SELECT VERSION() AS version, DATABASE() AS `database`");
          const row = rows[0] ?? {};
          return { ok: true, engine: "mariadb", version: String(row.version ?? ""), database: String(row.database ?? "") };
        });
      },

      /**
       * 這個連線實際上有什麼能力。
       *
       * `delete`／`insert` 這種明顯的東西不列 —— 列了只會讓人以為平台在檢查權限。
       */
      describe() {
        return run(async () => {
          const rows = await db().unsafe<Row[]>("SELECT VERSION() AS version, DATABASE() AS `database`");
          const row = rows[0] ?? {};
          const metrics: string[] = [];
          for (const [metric, fn] of Object.entries(METRIC_FN)) {
            if (await hasFunction(db(), fn)) metrics.push(metric);
          }
          return {
            engine: "mariadb",
            version: String(row.version ?? ""),
            database: String(row.database ?? ""),
            isolation: "external",
            tablePrefix: text(config.tablePrefix),
            vector: { supported: metrics.length > 0, metrics },
            // 這一顆可以當平台資料庫（db.platform@1.0）：有 exec() 與交易。
            platformDatabase: { exec: true, transaction: true },
            note: "資料在使用者自己的 MariaDB 上；平台不備份、不複製。",
          };
        });
      },

      /**
       * 文件 API —— 公開入口 `/v1/slots/db/*` 用的那一組。
       *
       * 這五個方法才是 App 看得到的 db 插槽。`query`／`select`／`exec` 是平台
       * 內部（agent 工具、稽核、migration）用的，**不在插槽 API 表裡**，公開
       * 入口叫不到。
       *
       * **資料屬於這台機器人，不屬於某一把金鑰**：同一個 `collection`／`id` 不管
       * 用哪一把金鑰打，都是同一份文件。這裡沒有 DDL、沒有欄位、沒有遷移 ——
       * 文件是 JSON，引擎只負責存。
       */
      get(input: { collection?: unknown; id?: unknown } = {}) {
        return run(async () => {
          const collection = docName(input.collection, "collection");
          const id = docName(input.id, "id");
          await ensureDocuments();
          const rows = await db().unsafe<Row[]>(
            `SELECT body FROM ${documentsTable()} WHERE collection = ? AND doc_id = ?`,
            [collection, id],
          );
          const body = rows[0]?.body;
          return {
            id,
            doc: typeof body === "string" ? (JSON.parse(body) as Record<string, unknown>) : null,
          };
        });
      },

      put(input: { collection?: unknown; id?: unknown; doc?: unknown } = {}) {
        return run(async () => {
          const collection = docName(input.collection, "collection");
          const doc = readDoc(input.doc);
          const id =
            input.id === undefined || input.id === null || input.id === ""
              ? randomUUID()
              : docName(input.id, "id");
          const body = JSON.stringify(doc);
          await ensureDocuments();
          const existing = await db().unsafe<Row[]>(
            `SELECT 1 AS ok FROM ${documentsTable()} WHERE collection = ? AND doc_id = ?`,
            [collection, id],
          );
          const now = Date.now();
          await db().unsafe(
            `INSERT INTO ${documentsTable()} (collection, doc_id, body, updated_at)
             VALUES (?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE body = ?, updated_at = ?`,
            [collection, id, body, now, body, now],
          );
          return { id, created: existing.length === 0 };
        });
      },

      delete(input: { collection?: unknown; id?: unknown } = {}) {
        return run(async () => {
          const collection = docName(input.collection, "collection");
          const id = docName(input.id, "id");
          await ensureDocuments();
          const result = (await db().unsafe(
            `DELETE FROM ${documentsTable()} WHERE collection = ? AND doc_id = ?`,
            [collection, id],
          )) as { affectedRows?: number } | undefined;
          return { id, deleted: Number(result?.affectedRows ?? 0) > 0 };
        });
      },

      find(
        input: {
          collection?: unknown;
          where?: unknown;
          limit?: unknown;
          offset?: unknown;
        } = {},
      ) {
        return run(async () => {
          const collection = docName(input.collection, "collection");
          const where =
            input.where === undefined || input.where === null ? {} : readDoc(input.where);
          const limit = Math.min(Math.max(Number(input.limit ?? 50) || 50, 1), MAX_FIND_LIMIT);
          const offset = Math.max(Number(input.offset ?? 0) || 0, 0);
          await ensureDocuments();
          const rows = await db().unsafe<Row[]>(
            `SELECT doc_id, body FROM ${documentsTable()}
             WHERE collection = ?
             ORDER BY updated_at DESC, doc_id ASC`,
            [collection],
          );
          const matched = rows
            .map((row) => ({
              id: String(row.doc_id ?? ""),
              doc: JSON.parse(String(row.body ?? "{}")) as Record<string, unknown>,
            }))
            .filter((entry) =>
              Object.entries(where).every(([key, value]) => sameJson(entry.doc[key], value)),
            );
          const docs = matched.slice(offset, offset + limit);
          return {
            docs,
            count: matched.length,
            truncated: offset + docs.length < matched.length,
          };
        });
      },

      collections() {
        return run(async () => {
          await ensureDocuments();
          const rows = await db().unsafe<Row[]>(
            `SELECT DISTINCT collection FROM ${documentsTable()} ORDER BY collection ASC`,
          );
          return { collections: rows.map((row) => String(row.collection ?? "")) };
        });
      },

      /**
       * 跑一條語句。**只准一條**（Bun 的協定允許分號串接，實測會回多份結果集）。
       *
       * 回傳的列數會被截到 `MAX_QUERY_ROWS`；`truncated` 為真時呼叫端要自己加
       * LIMIT，不要以為那就是全部。
       */
      query(input: { statement?: unknown; params?: unknown; maxRows?: unknown } = {}) {
        return run(async () => {
          let body = String(input.statement ?? "").trim();
          if (!body) throw new CubeError("沒有 SQL 可執行");
          // 允許結尾一個分號（複製貼上時很常見），其餘一律視為多語句。
          body = body.replace(/;\s*$/, "");
          if (body.includes(";")) {
            throw new CubeError("一次只能執行一條語句：請拿掉中間的分號");
          }
          const params = input.params === undefined ? [] : input.params;
          if (!Array.isArray(params)) throw new CubeError("params 必須是陣列");
          const maxRows = Math.min(Math.max(Number(input.maxRows ?? MAX_QUERY_ROWS) || MAX_QUERY_ROWS, 1), MAX_QUERY_ROWS);
          const rows = await db().unsafe(body, params);
          const list = Array.isArray(rows) ? normalizeRows(rows) : [];
          return {
            rows: list.slice(0, maxRows),
            rowCount: Math.min(list.length, maxRows),
            truncated: list.length > maxRows,
          };
        });
      },

      /**
       * 一次跑多條語句（DDL）。**平台 migration 靠這個方法**，所以它是
       * `db.platform` 的硬條件之一（見 cube.json 的 provides）。
       *
       * 逐句送而不是整包丟給驅動：MariaDB 支援多語句，但中途失敗就中止、
       * 只回一條訊息。逐句送才說得出「第幾句壞掉」。
       *
       * 交易中不准呼叫：DDL 會**隱式提交**（實測：BEGIN → INSERT → CREATE TABLE
       * → ROLLBACK，INSERT 的資料還在）。與其讓呼叫端以為自己有交易保護，
       * 不如直接拒絕。
       */
      exec(input: { sql?: unknown } = {}) {
        return run(async () => {
          if (pinned) {
            throw new CubeError("交易中不能執行 exec：DDL 會隱式提交，交易會無聲消失");
          }
          const statements = splitStatements(String(input.sql ?? ""));
          if (statements.length === 0) throw new CubeError("沒有 SQL 可執行");
          const started = Date.now();
          for (let index = 0; index < statements.length; index += 1) {
            const statement = statements[index];
            try {
              await pool().unsafe(statement);
            } catch (error) {
              throw new CubeError(
                `第 ${index + 1}/${statements.length} 句失敗：${friendly(error).message}` +
                  `｜${statement.replace(/\s+/g, " ").slice(0, 160)}`,
              );
            }
          }
          return { ok: true, statements: statements.length, elapsedMs: Date.now() - started };
        });
      },

      /**
       * 開一個交易。連線會被 `reserve()` 釘住，直到 `commit()`／`rollback()`。
       *
       * 沒有這個，平台的 `bootstrapSystemAdmin` 與「搬資料到新資料庫」就只能
       * 在沒有交易保護的情況下跑 —— 所以它是綁定前的硬條件。
       */
      begin() {
        return run(async () => {
          if (pinned) throw new CubeError("已經在交易中，不支援巢狀交易");
          const conn = await pool().reserve();
          try {
            await conn.unsafe("BEGIN");
          } catch (error) {
            await releaseQuietly(conn);
            throw error;
          }
          pinned = conn;
          return { ok: true };
        });
      },

      commit() {
        return run(() => endTransaction("COMMIT"));
      },

      rollback() {
        return run(() => endTransaction("ROLLBACK"));
      },

      /**
       * 唯讀查詢：給 agent 用的結構化 `SELECT`。
       *
       * 為什麼不叫 agent 自己寫 SQL 就好 —— `query` 吃的是字串，平台沒有任何
       * 辦法把「只能碰 customers」套在一段文字上。這裡的 `table` 是**參數**，
       * 所以助手給的資料表白名單可以直接變成參數的 enum，模型填別的名字會停在
       * 驗證那一關，不會走到 SQL。要限制得住，查詢就得長這個樣子。
       *
       * `where` 只做等值（欄位 → 值），不支援運算子：需要複雜條件時那是
       * 「該建一張檢視表」或「該寫專屬工具」的訊號，不是放寬這裡。
       */
      select(
        input: {
          table?: unknown;
          columns?: unknown;
          where?: unknown;
          orderBy?: { column?: unknown; direction?: unknown } | null;
          limit?: unknown;
        } = {},
      ) {
        return run(async () => {
          const { full, quoted } = resolveTable(config, input.table);
          const columns =
            Array.isArray(input.columns) && input.columns.length > 0
              ? input.columns.map(resolveColumn)
              : ["*"];

          const clauses: string[] = [];
          const params: unknown[] = [];
          if (input.where !== undefined && input.where !== null) {
            if (typeof input.where !== "object" || Array.isArray(input.where)) {
              throw new CubeError("where 必須是物件（欄位 → 等值）");
            }
            for (const [key, value] of Object.entries(input.where)) {
              if (value !== null && typeof value === "object") {
                throw new CubeError(`where.${key} 只能是字串、數字、布林或 null（等值比較）`);
              }
              clauses.push(`${resolveColumn(key)} = ?`);
              params.push(value);
            }
          }

          let orderSql = "";
          if (input.orderBy !== undefined && input.orderBy !== null) {
            if (typeof input.orderBy !== "object" || Array.isArray(input.orderBy)) {
              throw new CubeError(
                'orderBy 必須是物件，例如 { column: "created_at", direction: "desc" }',
              );
            }
            const direction =
              text(input.orderBy.direction).toLowerCase() === "desc" ? "DESC" : "ASC";
            orderSql = ` ORDER BY ${resolveColumn(input.orderBy.column)} ${direction}`;
          }

          const limit = Math.min(Math.max(Number(input.limit ?? 50) || 50, 1), MAX_SELECT_LIMIT);
          const rows = await db().unsafe(
            `SELECT ${columns.join(", ")} FROM ${quoted}` +
              `${clauses.length > 0 ? ` WHERE ${clauses.join(" AND ")}` : ""}` +
              `${orderSql} LIMIT ${limit}`,
            params,
          );
          const list = Array.isArray(rows) ? normalizeRows(rows) : [];
          return {
            table: full,
            rows: list,
            rowCount: list.length,
            // 剛好回滿就代表「可能還有」；呼叫端要縮小條件或加 orderBy 分頁。
            truncated: list.length >= limit,
          };
        });
      },

      vector: {
        /**
         * 建一張向量資料表（已存在就不動），並比對既有表的維度與距離函式。
         *
         * 為什麼「已存在」還要檢查：維度不同時，之後每一次 upsert 都會失敗在
         * 看不懂的二進位錯誤上；距離函式不同時查詢會**靜默**退化成全表掃描
         * （結果正確、慢很多），這兩種都要在建表時就講清楚。
         */
        createTable(
          input: { table?: unknown; dimensions?: unknown; metric?: unknown; m?: unknown } = {},
        ) {
          return run(async () => {
            const { full, quoted } = resolveTable(config, input.table);
            const dimensions = Number(input.dimensions);
            if (!Number.isInteger(dimensions) || dimensions < 1 || dimensions > MAX_DIMENSIONS) {
              throw new CubeError(`維度必須是 1–${MAX_DIMENSIONS} 的整數（實測上限 16383）`);
            }
            const metric = text(input.metric) || "cosine";
            if (!METRIC_FN[metric]) {
              throw new CubeError(`不支援的距離函式：${metric}（可用 cosine／euclidean／dot）`);
            }
            // 這個伺服器有沒有那個函式是實測才知道的：13.0.2 有 COSINE／EUCLIDEAN
            // 但沒有 DOT。先問清楚，否則建表會死在「語法錯誤」，看不出是缺函式。
            if (!(await hasFunction(db(), METRIC_FN[metric]))) {
              throw new CubeError(
                `這個 MariaDB 沒有 ${metric} 的距離函式（${METRIC_FN[metric]}）；` +
                  "請改用 cosine 或 euclidean，或先升級伺服器",
              );
            }
            const m = Number(input.m ?? 8);
            if (!Number.isInteger(m) || m < 3 || m > 200) {
              throw new CubeError("向量索引的 M 必須是 3–200 的整數");
            }

            const existing = await tableMeta(db(), full);
            if (existing) {
              if (existing.dimensions !== dimensions) {
                throw new CubeError(
                  `資料表 ${full} 已存在，維度是 ${existing.dimensions}，不是 ${dimensions}；` +
                    "要換維度請先 dropTable（資料會一起刪掉）",
                );
              }
              if (existing.metric !== metric) {
                throw new CubeError(
                  `資料表 ${full} 已存在，向量索引用的距離函式是 ${existing.metric}，不是 ${metric}；` +
                    "查詢用不同函式時無法使用索引（會退化成全表掃描，結果正確但慢很多）",
                );
              }
              cache.set(full, existing);
              return { created: false, ...existing };
            }

            // 主鍵只能是字串：varchar(48)（見檔頭的 256 bytes 說明）。
            await db().unsafe(
              `CREATE TABLE ${quoted} (
                id varchar(${ID_MAX}) NOT NULL PRIMARY KEY,
                embedding VECTOR(${dimensions}) NOT NULL,
                metadata JSON,
                created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
                VECTOR INDEX (embedding) M=${m} DISTANCE=${metric}
              ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            );
            const created = { table: full, dimensions, metric };
            cache.set(full, created);
            return { created: true, ...created };
          });
        },

        /**
         * 寫入或更新。同一批在同一個 transaction 裡：要嘛全進去，要嘛全沒進去。
         *
         * `metadata` 會被存成 JSON，`vector.search` 的 `where` 就是查它的鍵。
         */
        upsert(input: { table?: unknown; rows?: unknown } = {}) {
          return run(async () => {
            const { full, quoted } = resolveTable(config, input.table);
            const rows = Array.isArray(input.rows) ? input.rows : [];
            if (rows.length === 0) throw new CubeError("rows 是空的");
            if (rows.length > MAX_UPSERT_ROWS) {
              throw new CubeError(`一次最多 ${MAX_UPSERT_ROWS} 筆，請分批送`);
            }
            const known = await meta(full);
            if (!known) throw new CubeError(`資料表 ${full} 不存在：請先呼叫 vector.createTable`);

            const statement = `INSERT INTO ${quoted} (id, embedding, metadata) VALUES (?, VEC_FromText(?), ?)
              ON DUPLICATE KEY UPDATE embedding = VALUES(embedding), metadata = VALUES(metadata)`;
            // 先全部驗過再一次寫：不要寫到第 30 筆才發現第 31 筆維度不對。
            const prepared = rows.map((row, index) => {
              const id = text(row && row.id);
              if (!id) throw new CubeError(`第 ${index + 1} 筆沒有 id`);
              if (id.length > ID_MAX) throw new CubeError(`第 ${index + 1} 筆的 id 超過 ${ID_MAX} 字元`);
              return {
                id,
                embedding: embeddingText(row.embedding, known.dimensions),
                metadata: row.metadata === undefined ? null : JSON.stringify(row.metadata),
              };
            });

            await db().transaction(async (tx) => {
              for (const row of prepared) {
                await tx.unsafe(statement, [row.id, row.embedding, row.metadata]);
              }
            });
            return { upserted: prepared.length, table: full, dimensions: known.dimensions };
          });
        },

        /**
         * KNN 查詢：回距離最近的 `limit` 筆。
         *
         * `where` 是 metadata 的等值篩選（物件）。鍵只能是英數字與底線；值以字串
         * 比較 —— 存進去的 JSON 是數字 `2` 時，`{ n: 2 }` 與 `{ n: "2" }` 都會命中，
         * 但存成 `2.0` 的字串表示不同，這點刻在 MariaDB 的 `JSON_VALUE` 上。
         */
        search(
          input: {
            table?: unknown;
            metric?: unknown;
            limit?: unknown;
            embedding?: unknown;
            where?: unknown;
          } = {},
        ) {
          return run(async () => {
            const { full, quoted } = resolveTable(config, input.table);
            const known = await meta(full);
            if (!known) throw new CubeError(`資料表 ${full} 不存在：請先呼叫 vector.createTable`);
            const metric = text(input.metric) || known.metric;
            const fn = METRIC_FN[metric];
            if (!fn) throw new CubeError(`不支援的距離函式：${metric}`);
            if (metric !== known.metric) {
              // 不是錯，但很慢；寧可講清楚也不要讓它默默變慢。
              ctx.log &&
                ctx.log(
                  `[${ctx.id}] search 用 ${metric}，但索引是 ${known.metric}：這次查詢不會用到向量索引`,
                );
            }
            const limit = Math.min(Math.max(Number(input.limit ?? 10) || 10, 1), MAX_SEARCH_LIMIT);
            const vector = embeddingText(input.embedding, known.dimensions);

            const clauses: string[] = [];
            const params: unknown[] = [vector];
            const where = input.where;
            if (where !== undefined && where !== null) {
              if (typeof where !== "object" || Array.isArray(where)) {
                throw new CubeError("where 必須是物件（metadata 的等值條件）");
              }
              for (const [key, value] of Object.entries(where)) {
                if (!/^[A-Za-z0-9_]{1,64}$/.test(key)) {
                  throw new CubeError(`where 的鍵不合法：${key}（只能用英數字與底線）`);
                }
                if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") {
                  throw new CubeError(`where.${key} 只能是字串、數字或布林`);
                }
                clauses.push(`JSON_VALUE(metadata, '$.${key}') = ?`);
                params.push(String(value));
              }
            }

            const rows = await db().unsafe<Row[]>(
              `SELECT id, ${fn}(embedding, VEC_FromText(?)) AS distance, metadata, created_at
                 FROM ${quoted}
                ${clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : ""}
                ORDER BY distance ASC
                LIMIT ${limit}`,
              params,
            );
            return {
              table: full,
              metric,
              rows: rows.map((row) => ({
                id: row.id,
                distance: Number(row.distance),
                metadata: parseMetadata(row.metadata),
                createdAt: row.created_at ?? null,
              })),
            };
          });
        },

        /** 刪掉整個向量資料表。名稱一樣走前綴規則，避免誤刪別人的表。 */
        dropTable(input: { table?: unknown } = {}) {
          return run(async () => {
            const { full, quoted } = resolveTable(config, input.table);
            await db().unsafe(`DROP TABLE IF EXISTS ${quoted}`);
            cache.delete(full);
            return { dropped: full };
          });
        },
      },
    };
  },

  /**
   * 設定頁的「資料庫」下拉選單。平台不知道資料庫清單長什麼樣，只有這個 Cube 知道。
   */
  async options(ctx: CubeContext, source: string) {
    if (source !== "databases" && source !== "tables") {
      throw new CubeError(`這個 Cube 沒有「${source}」這種選項來源`);
    }
    const config = ctx.config ?? {};
    // 「有哪些資料庫」**不能**用設定裡的那個庫連：那個庫正是可能還不存在（或還沒
    // 填）的那一個，連上去只會得到 Unknown database，等於第一次設定時永遠列不出清單。
    // 所以這個來源一律連系統庫；查表（`tables`）才需要真正的目標庫。
    const sql =
      source === "databases"
        ? connect(config, ctx.secrets ?? {}, { database: SYSTEM_DATABASE })
        : connect(config, ctx.secrets ?? {});
    try {
      if (source === "tables") {
        // 助手頁的「可以碰哪些表」。回傳的是**邏輯名稱**（拿掉前綴），因為
        // `select({table})` 收的就是邏輯名稱；label 保留全名，管理員才認得出
        // 是哪一張表。
        const prefix = tablePrefixOf(config) ?? "";
        const rows = await sql.unsafe<Row[]>(
          `SELECT table_name AS name FROM information_schema.tables
            WHERE table_schema = DATABASE() ORDER BY table_name`,
        );
        return rows
          .map((row) => String(row.name ?? ""))
          .filter((name) => name && IDENT.test(name) && name !== "vec_probe")
          .map((name) => {
            const logical = prefix && name.startsWith(prefix) ? name.slice(prefix.length) : name;
            return { value: logical, label: name };
          })
          .filter((option) => option.value && IDENT.test(option.value));
      }
      const rows = await sql.unsafe<Row[]>("SHOW DATABASES");
      return rows
        .map((row) => String(row.Database ?? ""))
        .filter((name) => name && !SYSTEM_DATABASES.has(name))
        .map((name) => ({ value: name, label: name }));
    } catch (error) {
      throw toCubeError(error);
    } finally {
      await closeQuietly(sql);
    }
  },

  /**
   * 設定頁的「測試設定」按鈕。
   *
   * 真的做事：連線、抓版本、逐個試距離函式、建一張暫存向量表、寫兩筆、查一次、
   * 看 `EXPLAIN` 有沒有用到索引，最後把表刪掉。回傳的 `indexUsed` 是這裡唯一
   * 能證明「向量檢索真的會快」的證據。
   *
   * 失敗一律回 `{ ok: false, reason }`，不丟例外：呼叫端要能把原因畫在畫面上。
   * 有一種失敗多帶一個 `followUp`（「資料庫不存在，要不要建？」）：平台把它畫成
   * 一顆按鈕，按下去就是把**同一個請求**再送一次、只多帶 `ctx.confirm`。所以這裡
   * 是「先建立、再照原本的流程測一次」，一次呼叫就只回一份結果。
   */
  async probe(ctx: ProbeContext) {
    const started = Date.now();
    const config = ctx.config ?? {};
    const secrets = ctx.secrets ?? {};
    let sql: SQL | null = null;
    let probeTable: string | null = null;
    /** 這一輪是不是因為使用者按下確認而先建立了資料庫（要寫進 details 讓人看到）。 */
    let seeded: { database: string; created: boolean } | null = null;
    try {
      const confirm = ctx.confirm && typeof ctx.confirm === "object" ? ctx.confirm : null;
      if (confirm && text(confirm.name) === CONFIRM_CREATE_DATABASE) {
        const wanted = text(confirm.payload && confirm.payload.database);
        // 表單可能在拿到問題之後又被改過：名字對不上就當作沒確認過，
        // 下面照常連線、照常再問一次（問新的名字）。
        if (wanted && wanted === text(config.database)) {
          seeded = await createDatabase(config, secrets, wanted);
        }
      }

      sql = connect(config, secrets);
      const info = await sql.unsafe<Row[]>("SELECT VERSION() AS version, DATABASE() AS `database`");
      const row = info[0] ?? {};
      const version = String(row.version ?? "");

      const metrics: string[] = [];
      for (const [metric, fn] of Object.entries(METRIC_FN)) {
        if (await hasFunction(sql, fn)) metrics.push(metric);
      }

      const prefix = tablePrefixOf(config) ?? "";
      probeTable = `${prefix}vec_probe_${Math.random().toString(36).slice(2, 8)}`;
      let vector: VectorProbe = { supported: false, metrics, indexUsed: false, reason: null };

      try {
        await sql.unsafe(
          `CREATE TABLE \`${probeTable}\` (
            id varchar(${ID_MAX}) NOT NULL PRIMARY KEY,
            embedding VECTOR(4) NOT NULL,
            VECTOR INDEX (embedding) M=8 DISTANCE=cosine
          ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
        );
        await sql.unsafe(
          `INSERT INTO \`${probeTable}\` (id, embedding) VALUES (?, VEC_FromText(?)), (?, VEC_FromText(?))`,
          ["a", "[1,0,0,0]", "b", "[0,1,0,0]"],
        );
        const knn = await sql.unsafe<Row[]>(
          `SELECT id, VEC_DISTANCE_COSINE(embedding, VEC_FromText(?)) AS distance
             FROM \`${probeTable}\` ORDER BY distance ASC LIMIT 2`,
          ["[1,0,0,0]"],
        );
        const plan = await sql.unsafe<Row[]>(
          `EXPLAIN SELECT id FROM \`${probeTable}\`
             ORDER BY VEC_DISTANCE_COSINE(embedding, VEC_FromText(?)) LIMIT 2`,
          ["[1,0,0,0]"],
        );
        vector = {
          supported: knn.length > 0 && knn[0].id === "a",
          metrics,
          indexUsed: Boolean(plan[0] && plan[0].key),
          reason: null,
        };
      } catch (error) {
        // 最常見的是版本太舊：`VECTOR` 這個型別不存在 → 語法錯誤。
        const message = error instanceof Error ? error.message : String(error);
        vector = {
          supported: false,
          metrics,
          indexUsed: false,
          reason: /syntax|VECTOR/i.test(message)
            ? `這個伺服器不支援向量資料表（${version}）：需要 MariaDB 11.7 以上，向量索引需要 11.8 以上`
            : toCubeError(error).message,
        };
      }

      // 「剛才那個問題的答案是『建好了』」要看得見，否則按完確認只會看到
      // 一個跟之前一模一樣的畫面，沒人知道到底做了什麼。
      const databaseNote = seeded ? (seeded.created ? "（剛剛建立）" : "（本來就存在）") : "";
      return {
        ok: true,
        details: [
          { label: "伺服器", value: version },
          {
            label: "資料庫",
            value: `${String(row.database ?? "")}${databaseNote} @ ${text(config.host)}:${Number(config.port ?? 3306)}`,
          },
          { label: "延遲", value: `${Date.now() - started} ms` },
          {
            label: "向量檢索",
            value: vector.supported
              ? `可用（${metrics.join("、")}；向量索引${vector.indexUsed ? "確實被使用" : "存在但這次查詢沒用到"}）`
              : vector.reason || "不可用",
          },
        ],
      };
    } catch (error) {
      return probeFailure(error, config);
    } finally {
      if (probeTable) {
        try {
          // `probeTable` 有值代表上面 `sql = connect(...)` 已經跑過（兩個都在同一個
          // try 裡），所以這裡的 `sql` 一定不是 null；保留原本的呼叫形狀。
          await sql!.unsafe(`DROP TABLE IF EXISTS \`${probeTable}\``);
        } catch {
          // 表刪不掉就算了：清理不是測試的重點，別讓它蓋掉真正的結果
        }
      }
      await closeQuietly(sql);
    }
  },

  /**
   * 「表單上剛填的值」→ 要落庫的兩包（`CubeModule.saveSetting`）。
   *
   * 平台那層（`parseConfigValues()`）驗的是 schema 說得出來的：型別、必填、
   * `minimum`／`maximum`（連接埠 1–65535 就是它擋的）。擋不了的是**字串的形狀**
   * —— 平台不支援 JSON Schema 的 `pattern`（`packages/cube-loader/src/config-schema.ts`
   * 只讀 `minimum`／`maximum`），所以「只能英數字與底線」這句話寫得進 description、
   * 進不了驗證器。於是：
   *
   * - **資料表前綴**填 `vec-`：存得進去 → 按「測試設定」得到**綠燈**（`probe()` 用
   *   空前綴建暫存表）→ 資料表選單列出沒有前綴的名字 → 第一次 `select()` 才炸
   *   「資料表前綴只能用英數字與底線」。錯的時間點離設定差了很遠，這是這顆 Cube
   *   最難查的一種錯。
   * - **主機位址**貼成 `mysql://root:密碼@10.0.0.5/db`：連線只會回一個 DNS 錯誤，
   *   而錯誤訊息裡**帶著那串密碼**（DNS 查不到的主機名稱就是整串字）。所以這裡
   *   直接擋，並說出「主機只填名稱或 IP、帳密填下面兩格、連接埠填連接埠那一格」。
   *
   * 兩件都只擋**平台驗不過、或驗得過但一定連不上**的值；能連上的設定一律不動。
   * `password` 是 `writeOnly`：表單留空＝不變更，平台交給這裡的是**舊值**，所以
   * 一定要原樣放回 `secrets` —— 少了它，存一次任何欄位就會把密碼清掉。
   */
  saveSetting(values: CubeSettingValues, _ctx: CubeSettingContext): CubeSaveResult {
    const errors: { key?: string; message: string }[] = [];

    const prefix = typeof values.tablePrefix === "string" ? values.tablePrefix.trim() : "";
    if (!TABLE_PREFIX.test(prefix)) {
      errors.push({
        key: "tablePrefix",
        message: `「資料表前綴」只能用英數字與底線、最多 20 字元；現在是「${prefix}」。留空表示不加前綴`,
      });
    }

    const host = typeof values.host === "string" ? values.host.trim() : "";
    const hostProblem = hostProblemOf(host);
    if (hostProblem) errors.push({ key: "host", message: hostProblem });

    // 一次列完所有問題（不是遇到第一個就回）：管理員改一輪就好。
    if (errors.length > 0) return { ok: false, errors };

    const data: Record<string, unknown> = { ...values, tablePrefix: prefix, host };
    // 密碼只放加密那一包：留在 `data` 裡平台會搬過去並記一行「放錯位置」的警告。
    delete data.password;
    const secrets: Record<string, string> = {};
    const password = typeof values.password === "string" ? values.password : "";
    if (password !== "") secrets.password = password;
    return { ok: true, data, secrets };
  },
} satisfies CubeModule;
