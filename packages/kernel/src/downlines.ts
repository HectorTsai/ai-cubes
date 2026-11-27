/**
 * 下線名冊：**誰可以來我這裡拿貨**（規格 §4〈下線的門〉／〈申請制：憑據怎麼發〉）。
 *
 * 三件事刻意分開放，因為它們各自要有不同的壽命：
 *
 * | 東西 | 放哪 | 換一顆 Cube 會怎樣 |
 * | --- | --- | --- |
 * | 名冊（誰是下線） | 這裡，平台（系統工作區）的庫 | **不會**（換 Cube 不丟名冊） |
 * | 政策（放不放行） | `downstream` 插槽綁的那顆 Cube | 換 Cube 就是換政策 |
 * | 憑據驗證 | 這裡（HMAC ＋ pepper，跟 API Key 同一套） | 不關 Cube 的事 |
 *
 * ## 為什麼不用 `api_keys`
 *
 * 兩條鏈不一樣。`api_keys` 是「人 → 我的 App」（打 `/v1/runs` 跑 agent）；
 * 下線憑據是「部署 → 部署」（拿貨，不准跑 agent）。共用一張表的話，
 * 「發一支給下線」等於順手發了「可以跑我的 agent」——權限從最小變成剛好相反。
 * 所以：獨立一張表、獨立前綴（`dl_live_`）、獨立 scope 名稱（`marketplace:read`）。
 *
 * ## 憑據的形狀
 *
 * `dl_live_<id>_<secret>`，`prefix`＝`dl_live_<id>`（可以直接用它查一列，不必掃全表）。
 * 只存 HMAC(pepper)，**不存明文**：明文在建立的那一次回應裡出現，之後拿不回來。
 *
 * 撤銷＝寫 `revoked_at`（列留著，畫面上看得出「這台以前是下線」），下次驗證就失敗。
 *
 * ## 申請制（v0.13）
 *
 * 「誰是下線」有兩條路進來，終點相同：
 *
 * 1. **管理員直接發**（`createDownline`）：對方沒有申請端點、或只是台 curl。
 * 2. **對方自己按申請**（`applyDownline`）：對方在「上線插槽 → 設定」填網址、
 *    按申請 → 我這邊的「下線」頁出現一筆**未決定**的申請 → 我按同意或不同意。
 *
 * 兩邊都不必先建立信任關係：對方送出來的是**它自己的 RSA 公鑰**（私鑰永遠不出門），
 * 憑據在「同意」的那一刻才產生，而且只以那把公鑰加密後存放（`sealed_secret`）。
 * 所以就算資料庫外流、或對方的狀態查詢端點被猜到，拿到的都是一段解不開的密文；
 * 明文只存在於兩台機器各自的記憶體與加密存放區裡。
 *
 * 狀態查詢用**對方自己產生的申請編號**（128 bit 隨機，capability URL）：不必再發
 * 一支查詢用的憑據，也就不會有「查狀態的憑據」變成第二條攻擊面。
 */
import { Errors, newId, randomToken } from "@aicubes/shared";
import { hmacApiKey, safeEqualHex } from "./crypto";
import type { PlatformStore } from "./platform-store";

/** 憑據前綴。看到 `dl_live_` 就知道是下線，不是 API Key（`sk_live_`）。 */
export const DOWNLINE_TOKEN_PREFIX = "dl_live_";

/** 建立的下線預設只有拿貨權。 */
export const DEFAULT_DOWNLINE_SCOPES = ["marketplace:read"];

export interface DownlineRow {
  id: string;
  label: string;
  note: string;
  prefix: string;
  token_hash: string;
  scopes: string;
  created_at: number;
  last_used_at: number | null;
  revoked_at: number | null;
}

/** 畫面用的視圖：**不含** `token_hash`（沒有任何頁面需要它）。 */
export type DownlineView = Omit<DownlineRow, "token_hash">;

export interface DownlineInput {
  label: string;
  note?: string;
  scopes?: string[];
}

export interface CreatedDownline {
  row: DownlineView;
  /** 明文憑據。**只有這一次拿得到**（平台只存 HMAC）。 */
  plain: string;
}

function toView(row: DownlineRow): DownlineView {
  const { token_hash: _ignored, ...view } = row;
  return view;
}

/**
 * 建立一台下線，回傳明文憑據。
 *
 * `label` 是給人看的（「A 店的機器人」）；它同時會出現在上線的稽核與貨架紀錄裡，
 * 所以不能是空的 —— 空白標籤等於「不知道這是誰」。
 */
export async function createDownline(
  store: PlatformStore,
  input: DownlineInput,
  pepper: Buffer,
): Promise<CreatedDownline> {
  const label = input.label.trim();
  if (!label) throw Errors.badRequest("下線要有名字（不能空白）");
  const id = newId("dl");
  const secret = randomToken(24);
  const plain = `${DOWNLINE_TOKEN_PREFIX}${id}_${secret}`;
  const prefix = `${DOWNLINE_TOKEN_PREFIX}${id}`;
  const scopes = (input.scopes && input.scopes.length > 0 ? input.scopes : DEFAULT_DOWNLINE_SCOPES).join(",");
  await store.run(
    `INSERT INTO downlines (id, label, note, prefix, token_hash, scopes, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    id,
    label,
    (input.note ?? "").trim(),
    prefix,
    hmacApiKey(plain, pepper),
    scopes,
    Date.now(),
  );
  const row = await store.get<DownlineRow>("SELECT * FROM downlines WHERE id = ?", id);
  if (!row) throw new Error("下線建立後讀不回來");
  return { row: toView(row), plain };
}

/**
 * 憑據 → 名冊那一列的 `prefix`。
 *
 * 形狀是 `dl_live_<id>_<secret>`，而 `id` 自己就是 `dl_<時間><隨機>`（**含一個底線**），
 * 所以不能用「第一個底線」切 —— 那會切出 `dl_live_dl`，然後誰都對不上。
 * `newId()` 的字符集是 `[0-9A-Za-z]`（時間用 base36、隨機段是 base64url 去掉 `-`／`_`），
 * 所以 id 的部分可以安全地用 `[0-9A-Za-z]+` 吃乾淨。
 */
const TOKEN_PATTERN = /^(dl_live_(dl_[0-9A-Za-z]+))_/;

function prefixOf(plain: string): string | null {
  return TOKEN_PATTERN.exec(plain)?.[1] ?? null;
}

/**
 * 驗一支下線憑據。回 `null`＝不是我們的、已撤銷、或格式不對。
 *
 * **驗過就更新 `last_used_at`**：管理員需要看得出「這台還在用」還是「發了沒用過」，
 * 那是撤銷判斷的依據。寫入失敗不影響放行（拿貨比紀錄重要），所以吞掉錯誤。
 */
export async function authenticateDownline(
  store: PlatformStore,
  plain: string,
  pepper: Buffer,
): Promise<DownlineRow | null> {
  if (!plain.startsWith(DOWNLINE_TOKEN_PREFIX)) return null;
  const prefix = prefixOf(plain);
  if (!prefix) return null;
  const row = await store.get<DownlineRow>("SELECT * FROM downlines WHERE prefix = ?", prefix);
  if (!row || row.revoked_at) return null;
  if (!safeEqualHex(hmacApiKey(plain, pepper), row.token_hash)) return null;
  try {
    await store.run("UPDATE downlines SET last_used_at = ? WHERE id = ?", Date.now(), row.id);
  } catch {
    // 只是紀錄，不擋。
  }
  return row;
}

/** 名冊（新→舊）。撤銷的也列：畫面要看得出「以前有這台」。 */
export function listDownlines(store: PlatformStore): Promise<DownlineView[]> {
  return store.all<DownlineView>(
    `SELECT id, label, note, prefix, scopes, created_at, last_used_at, revoked_at
       FROM downlines ORDER BY created_at DESC`,
  );
}

/** 撤銷。回 `false`＝本來就沒有這一列或已經撤銷過。 */
export async function revokeDownline(store: PlatformStore, id: string): Promise<boolean> {
  const existing = await store.get<{ id: string }>(
    "SELECT id FROM downlines WHERE id = ? AND revoked_at IS NULL",
    id,
  );
  if (!existing) return false;
  await store.run("UPDATE downlines SET revoked_at = ? WHERE id = ?", Date.now(), existing.id);
  return true;
}

/** 名冊那一列的 scope（逗號分隔 → 陣列）。 */
export function downlineScopes(row: { scopes: string }): string[] {
  return row.scopes
    .split(",")
    .map((scope) => scope.trim())
    .filter(Boolean);
}

/** 目前還有幾台**有效**的下線（撤銷的不算）。畫面的空狀態與計數用它。 */
export function countActiveDownlines(rows: DownlineView[]): number {
  return rows.filter((row) => !row.revoked_at).length;
}

// ───────────────────── 申請（對方按申請，我同意或不同意） ─────────────────────

/** 申請本身存下來的那格狀態。 */
export type DownlineApplicationStatus = "pending" | "approved" | "rejected" | "superseded";

/**
 * 給畫面和對方看的狀態：再加上 `revoked`（原本同意了，後來撤銷）。
 *
 * `revoked` 不寫回資料庫：真相在名冊那一列（`downlines.revoked_at`）。抄一份過來
 * 就會有兩個地方要同步，而撤銷本來就是名冊的事。
 */
export type DownlineApplicationState = DownlineApplicationStatus | "revoked";

export interface DownlineApplicationRow {
  id: string;
  label: string;
  note: string;
  /** 對方自報的網址（它的 `publicUrl`）。用來辨認「這是哪一台」與把結論推回去。 */
  source: string;
  /** 對方的 RSA 公鑰（SPKI PEM）。憑據只用它加密。 */
  public_key: string;
  status: DownlineApplicationStatus;
  /** 同意之後才有：發出去的那支憑據前綴。 */
  prefix: string | null;
  /** 同意之後才有：用對方公鑰加密的憑據。**只有對方解得開。** */
  sealed_secret: string | null;
  created_at: number;
  decided_at: number | null;
  decided_by: string | null;
  /** 最後一次把結論推給對方的時間（推失敗就是 `null`，對方會自己來查）。 */
  notified_at: number | null;
}

/** 畫面用的視圖：不含密文，改成一個 boolean（→「已封存」）。 */
export type DownlineApplicationView = Omit<DownlineApplicationRow, "sealed_secret"> & {
  sealed: boolean;
};

export interface ApplyDownlineInput {
  /** 對方自己產生的申請編號（128 bit 隨機）。同時是它查狀態的把手。 */
  id: string;
  /** 對方自報的名字（例如它的站名）。空白就給一個看得懂的名字。 */
  label?: string;
  note?: string;
  /** 對方自報的網址；也是「把結論推回去」的目標（`<source>/api/upline/decision`）。 */
  source?: string;
  /** 對方自己的 RSA 公鑰（SPKI PEM）。 */
  publicKey: string;
}

/** 申請編號的格式。128 bit 的隨機字串（對方產生），只收安全字元。 */
const APPLICATION_ID_PATTERN = /^[A-Za-z0-9_-]{16,64}$/;
/** SPKI PEM 的形狀。真正的合法性由 `openWithPrivateKey()` 那一端證明。 */
const PUBLIC_KEY_PATTERN = /^-----BEGIN PUBLIC KEY-----[\s\S]+-----END PUBLIC KEY-----\n?$/;

/**
 * 一次最多幾筆「未決定」的申請。
 *
 * 申請端點是免認證的（對方還沒有憑據，不給它開門就永遠進不來），所以一定要有
 * 上限，否則任何人都能把名冊頁灌滿。超過就回 429，請管理員先處理。
 */
export const MAX_PENDING_APPLICATIONS = 50;

/**
 * 自動核准的名冊上限（單節點規格 §4〈審查方式〉）。
 *
 * **這不是容量上限。** 下線拿貨是 HTTP 拉取，驗憑據靠 `prefix` 單列查
 * （`authenticateDownline()`），拿貨那條路根本不讀名冊——名冊 200 台或
 * 20000 台，每個請求的成本一樣。所以這個數字擋的不是頻寬或連線。
 *
 * 它擋的是「名冊還載得動、還有人看得懂」：`listDownlines()` 一次全撈，
 * 名冊頁把每一列都畫出來，`auto` 那種誰來都收的站長到幾千台時，
 * 擁有者至少還翻得動、還撤銷得掉。位元組上限與速率上限在別的地方
 * （申請表的保留策略 `MAX_APPLICATIONS_PER_SOURCE`、申請端點的限流）。
 *
 * 5000 是「官網這種節點真的會收到的量」的量級，超過就回 429 請對方走人工。
 */
export const MAX_AUTO_DOWNLINES = 5000;

/**
 * 同一個 `source` 最多留幾筆**已決定**的申請。
 *
 * 為什麼需要它：`downline_applications` 的總量原本沒有天花板。
 * `MAX_PENDING_APPLICATIONS` 只數 `pending`，而同一台重送會把上一筆標成
 * `superseded`（列永不刪除），所以不帶憑據、固定 `source` 打一萬次＝
 * pending 永遠 1（過得了那個閘）、申請表多一萬列（每列最多約 5 KB：
 * 公鑰 4096 ＋ note 500 ＋ source 500 ＋ label 120）。
 *
 * 加了這個之後，申請表是被**證明的**有界：每個 `source` 最多 1 筆 pending
 * ＋ N 筆歷史，而 pending 本身有 50 筆上限 → 整張表最多約 50 × (N+1) 列，
 * 不管外面打幾次。
 *
 * 精確的界是 **N+1 而不是 N**：prune 在「受理當下」跑，那時剛進來的那一筆還是
 * `pending`（不在 prune 範圍），它之後才被核准——所以下線那台自己送、自己核准的
 * 情況下，穩定狀態會看到 N+1 筆已決定（下次受理時才削回 N）。多一列不影響
 * 「有界」這件事，但看資料庫時不要以為漏削了一筆。
 *
 * 3 這個數字是規格原本的意思：「被取代的也留著，管理員才看得出它送過三次」。
 */
export const MAX_APPLICATIONS_PER_SOURCE = 3;

/**
 * 把某個 `source` 多出來的**已決定**申請刪掉，只留最新 N 筆。
 *
 * `pending` 一律不動（那是等人按的那一筆，也是 `MAX_PENDING_APPLICATIONS`
 * 在數的東西）。刪掉的只是歷史列，**不影響名冊**：誰能拿貨看的是
 * `downlines` 那一列，申請表是日誌不是授權。
 *
 * 回傳實際刪掉幾筆（測試與稽核用得著）。
 */
export async function pruneApplicationsForSource(
  store: PlatformStore,
  source: string,
  keep = MAX_APPLICATIONS_PER_SOURCE,
): Promise<number> {
  const before = await store.get<{ n: number }>(
    "SELECT COUNT(*) AS n FROM downline_applications WHERE source = ? AND status <> 'pending'",
    source,
  );
  if (Number(before?.n ?? 0) <= keep) return 0;
  await store.run(
    `DELETE FROM downline_applications
      WHERE source = ?
        AND status <> 'pending'
        AND id NOT IN (
          SELECT id FROM downline_applications
           WHERE source = ? AND status <> 'pending'
           ORDER BY created_at DESC, id DESC
           LIMIT ?
        )`,
    source,
    source,
    keep,
  );
  const after = await store.get<{ n: number }>(
    "SELECT COUNT(*) AS n FROM downline_applications WHERE source = ? AND status <> 'pending'",
    source,
  );
  return Math.max(0, Number(before?.n ?? 0) - Number(after?.n ?? 0));
}

function toApplicationView(row: DownlineApplicationRow): DownlineApplicationView {
  const { sealed_secret: sealed, ...view } = row;
  return { ...view, sealed: Boolean(sealed) };
}

/**
 * 受理一筆申請。**不會**產生任何憑據：同意的那一刻才產生。
 *
 * 同一台（同一個 `source`）重送時，舊的 `pending` 會被標成 `superseded`：
 * 以最新的那一筆為準。不這樣做的話，對方重裝或換金鑰金後就永遠卡在「已有一筆
 * 待決定」，而管理員看到兩筆一模一樣的申請卻不知道該按哪一個。
 */
export async function applyDownline(
  store: PlatformStore,
  input: ApplyDownlineInput,
): Promise<DownlineApplicationView> {
  const id = input.id.trim();
  if (!APPLICATION_ID_PATTERN.test(id)) {
    throw Errors.badRequest("申請編號不合法（要 16–64 個英數、`-` 或 `_`）");
  }
  const publicKey = input.publicKey.trim();
  if (!PUBLIC_KEY_PATTERN.test(publicKey) || publicKey.length > 4096) {
    throw Errors.badRequest(
      "缺少合法的 RSA 公鑰：申請要帶 `publicKey`（SPKI PEM，`-----BEGIN PUBLIC KEY-----` 開頭）",
    );
  }
  const label = (input.label ?? "").trim().slice(0, 120) || "未命名的下線";
  const source = (input.source ?? "").trim().slice(0, 500);

  const pending = await store.get<{ n: number }>(
    "SELECT COUNT(*) AS n FROM downline_applications WHERE status = 'pending'",
  );
  if (Number(pending?.n ?? 0) >= MAX_PENDING_APPLICATIONS) {
    throw Errors.quota(
      `待決定的申請已經有 ${MAX_PENDING_APPLICATIONS} 筆：請先在「下線」頁同意或拒絕，再讓對方申請`,
    );
  }

  const existing = await store.get<{ id: string }>(
    "SELECT id FROM downline_applications WHERE id = ?",
    id,
  );
  if (existing) {
    throw Errors.conflict("這個申請編號已經用過了：請重新產生一個（對方的申請程式會自己換一支）");
  }

  const now = Date.now();
  if (source) {
    // 同一台重送：舊的 pending 讓位。已決定過的不動（那是歷史，畫面上要看得到）。
    await store.run(
      "UPDATE downline_applications SET status = 'superseded', decided_at = ? WHERE status = 'pending' AND source = ?",
      now,
      source,
    );
  }

  await store.run(
    `INSERT INTO downline_applications (id, label, note, source, public_key, status, created_at)
     VALUES (?, ?, ?, ?, ?, 'pending', ?)`,
    id,
    label,
    (input.note ?? "").trim().slice(0, 500),
    source,
    publicKey,
    now,
  );
  // 每一筆申請都會讓「這一台的歷史」變長，所以就在這裡削回保留量。
  // 順序很重要：先 INSERT 再 prune，才不會把剛進來的那一筆當成多餘的刪掉
  // （它還是 `pending`，本來就不在 prune 的範圍裡）。
  await pruneApplicationsForSource(store, source);
  const row = await store.get<DownlineApplicationRow>(
    "SELECT * FROM downline_applications WHERE id = ?",
    id,
  );
  if (!row) throw new Error("申請建立後讀不回來");
  return toApplicationView(row);
}

/** 申請表（新→舊）。被取代的也留著：管理員才看得出「它送過三次」。 */
export function listDownlineApplications(store: PlatformStore): Promise<DownlineApplicationView[]> {
  return store.all<DownlineApplicationView>(
    `SELECT id, label, note, source, public_key, status, prefix, created_at, decided_at,
            decided_by, notified_at, (sealed_secret IS NOT NULL) AS sealed
       FROM downline_applications ORDER BY created_at DESC`,
  );
}

/** 目前有幾筆待決定（名冊頁的提示與計數）。 */
export function countPendingApplications(rows: DownlineApplicationView[]): number {
  return rows.filter((row) => row.status === "pending").length;
}

/** 一筆申請（含密文；只有「把結論推給對方」的流程需要它）。 */
export function getDownlineApplication(
  store: PlatformStore,
  id: string,
): Promise<DownlineApplicationRow | null> {
  return store.get<DownlineApplicationRow>("SELECT * FROM downline_applications WHERE id = ?", id);
}

export type DownlineApplicationDecision = "approved" | "rejected";

export interface DecideApplicationOptions {
  /** HMAC pepper：憑據只存 HMAC（跟 `createDownline` 同一套）。 */
  pepper: Buffer;
  /**
   * 核准時給的範圍。留空＝`DEFAULT_DOWNLINE_SCOPES`（只有拿貨）。
   *
   * 為什麼在「同意」那一刻才決定：申請人只能說「我想進來」，不能自己決定拿多少；
   * 範圍是上線的資源與風險，該由按同意的人選。
   */
  scopes?: string[];
  /**
   * 把明文憑據封存成「只有對方解得開」的字串（用對方的 RSA 公鑰加密）。
   *
   * 傳進來而不是在這裡做：金鑰操作在 `crypto.ts`，而這個模組只管名冊與申請。
   * 同意時**一定**要給它 —— 沒有它，憑據就只能存明文，那是這條路最不該發生的事。
   */
  seal: (plain: string) => string;
}

/**
 * 管理員按下同意／不同意。
 *
 * **同意＝此刻才產生憑據**：寫進名冊（HMAC）＋ 用對方公鑰封存一份放進申請列。
 * 申請人手上在那之前什麼都沒有，所以「同意」不是「開通一支既有的憑據」，
 * 而是「現在才發」。
 *
 * 回 `null`＝這一筆不存在或已經決定過了（重複按、兩個分頁同時按）。
 */
export async function decideDownlineApplication(
  store: PlatformStore,
  id: string,
  decision: DownlineApplicationDecision,
  decidedBy: string,
  options: DecideApplicationOptions,
): Promise<DownlineApplicationView | null> {
  const row = await store.get<DownlineApplicationRow>(
    "SELECT * FROM downline_applications WHERE id = ?",
    id,
  );
  if (!row || row.status !== "pending") return null;
  const now = Date.now();

  await store.transaction(async (tx) => {
    if (decision === "approved") {
      const downlineId = newId("dl");
      const secret = randomToken(24);
      const plain = `${DOWNLINE_TOKEN_PREFIX}${downlineId}_${secret}`;
      await tx.run(
        `INSERT INTO downlines (id, label, note, prefix, token_hash, scopes, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        downlineId,
        row.label,
        row.note,
        `${DOWNLINE_TOKEN_PREFIX}${downlineId}`,
        hmacApiKey(plain, options.pepper),
        (options.scopes && options.scopes.length > 0
          ? options.scopes
          : DEFAULT_DOWNLINE_SCOPES
        ).join(","),
        now,
      );
      await tx.run(
        `UPDATE downline_applications
            SET status = 'approved', decided_at = ?, decided_by = ?, prefix = ?, sealed_secret = ?
          WHERE id = ?`,
        now,
        decidedBy,
        `${DOWNLINE_TOKEN_PREFIX}${downlineId}`,
        options.seal(plain),
        id,
      );
      return;
    }
    await tx.run(
      "UPDATE downline_applications SET status = 'rejected', decided_at = ?, decided_by = ? WHERE id = ?",
      now,
      decidedBy,
      id,
    );
  });

  const updated = await store.get<DownlineApplicationRow>(
    "SELECT * FROM downline_applications WHERE id = ?",
    id,
  );
  return updated ? toApplicationView(updated) : null;
}

/** 記下「結論已經推給對方了」（推失敗就不寫，對方自己會來查）。 */
export async function markApplicationNotified(
  store: PlatformStore,
  id: string,
  at = Date.now(),
): Promise<void> {
  await store.run("UPDATE downline_applications SET notified_at = ? WHERE id = ?", at, id);
}

/**
 * 一筆申請「現在算什麼狀態」：申請表那一格 ＋ 名冊的撤銷。
 *
 * 同意了之後才撤銷，對外要講 `revoked` 而不是 `approved` —— 否則對方會繼續用
 * 一支早就被撤銷的憑據，然後在拿貨時收到 401，卻以為自己的申請還在。
 */
export async function applicationState(
  store: PlatformStore,
  row: { id: string; status: DownlineApplicationStatus; prefix: string | null },
): Promise<DownlineApplicationState> {
  if (row.status !== "approved") return row.status;
  const downline = row.prefix
    ? await store.get<{ revoked_at: number | null }>(
        "SELECT revoked_at FROM downlines WHERE prefix = ?",
        row.prefix,
      )
    : null;
  if (!downline) return "revoked";
  return downline.revoked_at ? "revoked" : "approved";
}
