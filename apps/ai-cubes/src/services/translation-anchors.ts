/**
 * 翻譯的「錨點」：數字、時間、日期、代號 —— 那些**跨語言也應該原樣活下來**的東西。
 *
 * ## 為什麼需要它
 *
 * 用 `C === Z` 比對翻譯是錯的（同義句太多）；但完全不比對也是錯的（翻反、漏譯、
 * 數字走鐘都放行）。中間那條線是**錨點**：日期、時間、代號、較長的數字，
 * 翻譯可以換語序、換量詞、加修飾語，但 `A-778` 不能變成 `A-779`。
 *
 * ## 為什麼不能直接 `includes()`
 *
 * 實測 Google 翻譯對同一句 `2026-12-05` 會在地化成：
 *
 * ```
 * de  05.12.2026     pt  05/12/2026     id  05-12-2026
 * ja  2026 年 12 月 5 日     nl  05-12-2026
 * ```
 *
 * 時間也一樣：`9:30` → 中文「上午9點30分」。直接比字串會把這些**正確**的譯文
 * 全部判錯。代號更麻煩：印地語把 `A-778` 轉寫成 `ए-778` —— 那不是錯，是換了字集。
 *
 * 所以這裡做三件事：
 *
 * 1. **把日期／時間解析成日期／時間**，不是比字串。
 * 2. **容許歧義**：`05.12.2026` 同時是 12 月 5 日和 5 月 12 日，兩種都算（我們只
 *    驗「來源那個日期有沒有出現」，不是驗「這個格式是哪一天」）。
 * 3. **代號容許轉寫**：`A-778` 找不到時，看它的數字核心 `778` 在不在；在就標成
 *    「已轉寫」而不是「不見了」。
 *
 * @module
 */

/** 英文月份名（含縮寫）。 */
const MONTH_NAMES: Record<string, number> = {
  january: 1,
  jan: 1,
  february: 2,
  feb: 2,
  march: 3,
  mar: 3,
  april: 4,
  apr: 4,
  may: 5,
  june: 6,
  jun: 6,
  july: 7,
  jul: 7,
  august: 8,
  aug: 8,
  september: 9,
  sep: 9,
  sept: 9,
  october: 10,
  oct: 10,
  november: 11,
  nov: 11,
  december: 12,
  dec: 12,
};

const MONTH_PATTERN = Object.keys(MONTH_NAMES).join("|");

function pad(value: number, length = 2): string {
  return String(value).padStart(length, "0");
}

/** 組出 `YYYY-MM-DD`，順手擋掉 2 月 30 日這種不存在的日期。 */
function isoDate(year: number, month: number, day: number): string | undefined {
  if (year < 1000 || year > 2999) return undefined;
  if (month < 1 || month > 12) return undefined;
  if (day < 1 || day > 31) return undefined;
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (probe.getUTCFullYear() !== year || probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day) {
    return undefined;
  }
  return `${pad(year, 4)}-${pad(month)}-${pad(day)}`;
}

/**
 * 從文字裡抓出所有可能被當成日期的值（正規化成 `YYYY-MM-DD`）。
 *
 * 同一天可能被抓出兩次（`05.12.2026` 的兩種讀法），回傳的陣列會去重。
 */
export function findDates(text: string): string[] {
  const found = new Set<string>();

  // 2026年12月5日／2026 年 12 月 5 日
  for (const match of text.matchAll(/(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/g)) {
    const value = isoDate(Number(match[1]), Number(match[2]), Number(match[3]));
    if (value) found.add(value);
  }

  // 2026-12-05／2026/12/05／2026.12.05（年在前面，沒有歧義）
  for (const match of text.matchAll(/(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/g)) {
    const value = isoDate(Number(match[1]), Number(match[2]), Number(match[3]));
    if (value) found.add(value);
  }

  // 05.12.2026／05/12/2026（年在後面 → 日/月 或 月/日 都可能）
  for (const match of text.matchAll(/(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})/g)) {
    const first = Number(match[1]);
    const second = Number(match[2]);
    const year = Number(match[3]);
    for (const value of [isoDate(year, second, first), isoDate(year, first, second)]) {
      if (value) found.add(value);
    }
  }

  // December 5, 2026／Dec 5 2026
  const monthFirst = new RegExp(`\\b(${MONTH_PATTERN})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})`, "gi");
  for (const match of text.matchAll(monthFirst)) {
    const month = MONTH_NAMES[match[1].toLowerCase()];
    const value = month ? isoDate(Number(match[3]), month, Number(match[2])) : undefined;
    if (value) found.add(value);
  }

  // 5 December 2026／5 Dec 2026
  const dayFirst = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(${MONTH_PATTERN})\\.?,?\\s+(\\d{4})`, "gi");
  for (const match of text.matchAll(dayFirst)) {
    const month = MONTH_NAMES[match[2].toLowerCase()];
    const value = month ? isoDate(Number(match[3]), month, Number(match[1])) : undefined;
    if (value) found.add(value);
  }

  return [...found];
}

/**
 * 從文字裡抓出時間（正規化成 `H:MM`，24 小時制不換算）。
 *
 * `9:30`／`9點30分`／`9時30分`／`09:30` 都回 `9:30`。只抓「有時有分」的，
 * 「九點半」這種純文字寫法抓不到 —— 那需要另一個語言的數字詞表，先不做。
 */
export function findTimes(text: string): string[] {
  const found = new Set<string>();
  const push = (hour: number, minute: number) => {
    if (hour < 0 || hour > 24 || minute < 0 || minute > 59) return;
    found.add(`${hour}:${pad(minute)}`);
  };

  for (const match of text.matchAll(/(\d{1,2})\s*[:：]\s*(\d{2})/g)) {
    push(Number(match[1]), Number(match[2]));
  }
  for (const match of text.matchAll(/(\d{1,2})\s*[點时時]\s*(\d{1,2})\s*分?/g)) {
    push(Number(match[1]), Number(match[2]));
  }
  return [...found];
}

/** 代號：`A-778`、`SKU-12`、`HTTP-404` 這種「字母＋連字號＋數字」。 */
export function findCodes(text: string): string[] {
  return [...new Set([...text.matchAll(/\b([A-Za-z]{1,8})-(\d{1,10})\b/g)].map((match) => `${match[1]}-${match[2]}`))];
}

/**
 * 獨立的較長數字（三位以上）：`502`、`1000`。
 *
 * 先把自己認得的日期、時間、代號遮掉再找，否則 `2026-12-05` 會被拆成
 * `2026`／`12`／`05` 三個假錨點。
 */
export function findNumbers(text: string): string[] {
  const masked = text
    .replace(/\d{4}\s*年\s*\d{1,2}\s*月\s*\d{1,2}\s*日/g, " ")
    .replace(/\d{4}[-/.]\d{1,2}[-/.]\d{1,2}/g, " ")
    .replace(/\d{1,2}[-/.]\d{1,2}[-/.]\d{4}/g, " ")
    .replace(new RegExp(`\\b(${MONTH_PATTERN})\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?,?\\s+\\d{4}`, "gi"), " ")
    .replace(new RegExp(`\\b\\d{1,2}(?:st|nd|rd|th)?\\s+(${MONTH_PATTERN})\\.?,?\\s+\\d{4}`, "gi"), " ")
    .replace(/\d{1,2}\s*[:：]\s*\d{2}/g, " ")
    .replace(/\d{1,2}\s*[點时時]\s*\d{1,2}/g, " ")
    .replace(/\b[A-Za-z]{1,8}-\d{1,10}\b/g, " ");

  const found = new Set<string>();
  for (const match of masked.matchAll(/\d{3,}/g)) found.add(match[0]);
  return [...found];
}

/** 一個錨點沒有活下來。 */
export interface AnchorIssue {
  kind: "date" | "time" | "code" | "number";
  /** 來源裡的錨點（正規化後的寫法）。 */
  anchor: string;
  /**
   * `true` 代表「字串不見了，但數字核心還在」—— 例如印地語把 `A-778` 轉寫成
   * `ए-778`。這不是錯，只是換了字集。
   */
  transliterated?: boolean;
}

/** 一次錨點比對的結果。 */
export interface AnchorCheck {
  /** 所有錨點都活下來了。 */
  ok: boolean;
  /** 檢查了幾個錨點（來源裡完全沒有錨點時是 0）。 */
  checked: number;
  /** 沒有活下來的（含轉寫的）。 */
  issues: AnchorIssue[];
}

/** 來源裡有這個日期嗎？（兩邊都用 {@link findDates} 正規化過再比） */
export function hasDate(text: string, iso: string): boolean {
  return findDates(text).includes(iso);
}

/** 來源裡有這個時間嗎？ */
export function hasTime(text: string, time: string): boolean {
  return findTimes(text).includes(time);
}

/** 代號的數字核心（`A-778` → `778`），轉寫檢查用。 */
function codeDigits(code: string): string {
  return code.slice(code.indexOf("-") + 1);
}

/**
 * 檢查來源裡的錨點有沒有全部出現在譯文裡。
 *
 * 只驗「有沒有」，**不驗位置、不驗語序** —— `訂單 A-778 已出貨` 與
 * `A-778 has shipped` 都算過。這是刻意的：語序是翻譯的自由，錨點才是約定。
 */
export function checkAnchors(source: string, target: string): AnchorCheck {
  const issues: AnchorIssue[] = [];

  const targetDates = new Set(findDates(target));
  for (const date of findDates(source)) {
    if (!targetDates.has(date)) issues.push({ kind: "date", anchor: date });
  }

  const targetTimes = new Set(findTimes(target));
  for (const time of findTimes(source)) {
    if (!targetTimes.has(time)) issues.push({ kind: "time", anchor: time });
  }

  const targetCodes = new Set(findCodes(target).map((code) => code.toUpperCase()));
  for (const code of findCodes(source)) {
    if (targetCodes.has(code.toUpperCase())) continue;
    const digits = codeDigits(code);
    // 轉寫：整段代號不見了，但 `-778` 或 `778` 還在 → 算活下來，標記起來給人看。
    if (new RegExp(`-\\s*${digits}\\b`).test(target) || new RegExp(`\\b${digits}\\b`).test(target)) {
      issues.push({ kind: "code", anchor: code, transliterated: true });
    } else {
      issues.push({ kind: "code", anchor: code });
    }
  }

  const targetNumbers = new Set(findNumbers(target));
  for (const number of findNumbers(source)) {
    if (!targetNumbers.has(number)) issues.push({ kind: "number", anchor: number });
  }

  return {
    ok: issues.every((issue) => issue.transliterated === true),
    checked: findDates(source).length + findTimes(source).length + findCodes(source).length + findNumbers(source).length,
    issues,
  };
}
