/**
 * 語言碼：認得、收斂、挑一個。
 *
 * 放在 shared 的理由跟 `PLATFORM_SETTING_KEYS` 一樣 —— **站台設定**（預設語言、
 * 支援的語言）、**Cube manifest**（`locales`）、**翻譯服務**（`to` 目標語言）三處
 * 都要用同一套判斷。各寫一份的結果不會是錯誤訊息，而是「設定頁存進去的語言碼
 * 跟翻譯用的語言碼不一樣」，快取全部 miss 而且沒人知道為什麼。
 *
 * 這裡刻意**不帶任何清單**（「認得的語言」清單）：翻譯引擎支援的語言一直在變
 * （Google 現在 249 種，還會加），寫死一份清單等於每次它們加一個我們就要改一次
 * 程式。這裡只驗形狀；「我們支援哪些」由設定決定（`supportedLocales`）。
 */

/** BCP-47 的樣子：`en`、`zh-Hant`、`es-419`、`de-CH-1901`。 */
const LOCALE_SHAPE = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{1,8})*$/;

/** 界面的預設語言。平台本來就是繁體中文，設定壞掉時退回這裡。 */
export const DEFAULT_LOCALE = "zh-Hant";

/**
 * 把語言碼收成一致的樣子（`zh_hant` → `zh-Hant`、`EN-us` → `en-US`）。
 *
 * 形狀不對就回 `null`（呼叫端自己決定要報錯還是退回預設）。不做「認得的才放行」：
 * 見檔頭。
 */
export function normalizeLocale(tag: string | null | undefined): string | null {
  const trimmed = (tag ?? "").trim().replace(/_/g, "-");
  if (!trimmed || !LOCALE_SHAPE.test(trimmed)) return null;
  const [language, ...rest] = trimmed.split("-");
  const parts = rest.map((part) =>
    part.length === 4
      ? part[0].toUpperCase() + part.slice(1).toLowerCase() // 文字系統：Hant、Latn
      : part.length === 2 || part.length === 3
        ? part.toUpperCase() // 地區：TW、419
        : part.toLowerCase(), // 變體：1996、fonipa
  );
  return [language.toLowerCase(), ...parts].join("-");
}

/** 把一串語言碼收乾淨：去壞值、去重、保留第一次出現的順序。 */
export function normalizeLocales(tags: readonly (string | null | undefined)[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const tag of tags) {
    const normalized = normalizeLocale(tag);
    if (!normalized) continue;
    const key = normalized.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(normalized);
  }
  return out;
}

/** 解析出的偏好：`{ tag, q }`，`q` 已排序。 */
function parseAcceptLanguage(header: string | null | undefined): string[] {
  const trimmed = (header ?? "").trim();
  if (!trimmed) return [];
  return trimmed
    .split(",")
    .map((part, index) => {
      const [tag, ...params] = part.trim().split(";");
      const qParam = params.find((p) => p.trim().startsWith("q="));
      const q = qParam ? Number(qParam.trim().slice(2)) : 1;
      return { tag: tag ?? "", q: Number.isFinite(q) ? q : 1, index };
    })
    .filter((entry) => entry.q > 0 && entry.tag && entry.tag !== "*")
    .sort((a, b) => (b.q === a.q ? a.index - b.index : b.q - a.q))
    .map((entry) => entry.tag);
}

/**
 * 語言碼裡的書寫系統（script）。
 *
 * `zh-CN` 本身沒有寫 script，但中國大陸的預設是簡體、台灣／香港／澳門是繁體；
 * 不從地區推回來的話，`zh-CN` 與 `zh-Hant` 會被當成「同一個主語言」而先挑到
 * 繁體，簡體使用者的瀏覽器就永遠拿到繁體。這裡只補語言碼本身看不出的那一層，
 * 不建立語言白名單。
 */
function scriptOf(tag: string): string | null {
  const parts = tag.toLowerCase().split("-");
  for (const part of parts.slice(1)) {
    if (/^[a-z]{4}$/.test(part)) return part; // ISO 15924：Hans／Hant／Latn
  }
  if (parts[0] === "zh") {
    for (const part of parts.slice(1)) {
      if (part === "cn" || part === "sg" || part === "my") return "hans";
      if (part === "tw" || part === "hk" || part === "mo") return "hant";
    }
  }
  return null;
}

/**
 * 這個偏好能不能用某個支援的語言滿足。
 *
 * 分三級：
 * 1. **完全相同**（`en-US` 有翻譯就用 `en-US`）；
 * 2. **是同一個書寫系統**（`zh-CN` 可以滿足 `zh-Hans`；`zh-TW` 可以滿足
 *    `zh-Hant`）；
 * 3. **主語言相同**（`en-GB` 借 `en-US`）。
 *
 * 第 2 級是繁體／簡體並存的必要條件：只比主語言的話，`zh-CN` 會先撞到清單裡
 * 的 `zh-Hant`，使用者就永遠看不到簡體。第 3 級仍保留，因為 `en-GB` 與 `en-US`
 * 的差異只有地區，給他另一個地區的英文仍然看得懂。
 */
function matchRank(preference: string, supported: string): 0 | 1 | 2 | 3 {
  const a = preference.toLowerCase();
  const b = supported.toLowerCase();
  if (a === b) return 3;
  if (a.split("-")[0] !== b.split("-")[0]) return 0;
  const aScript = scriptOf(a);
  const bScript = scriptOf(b);
  if (aScript && bScript && aScript === bScript) return 2;
  return 1;
}

/**
 * 決定這次要用哪個語言。
 *
 * 優先序是**明確的表達**在**隱含的偏好**前面：使用者自己選過（cookie）就照他選
 * 的，沒選過才看 `Accept-Language`，都沒有才用平台預設。
 *
 * `Accept-Language` 要看 `q=`：瀏覽器送的是「我大概可以接受這些」，`q` 才是排序。
 * 不解析 `q` 的版本會讓 `en;q=0.9, zh-TW;q=0.8` 這種標頭永遠選到排在前面的那個。
 *
 * `supported` 給了就**只在這些語言裡挑**（站台的「支援的語言」或 App manifest 的
 * `locales`）。這是「德國使用者送 `de`」與「我們只有中文介面」之間的那條線：
 * 沒有它，協商結果會是 `de` —— 一個我們根本沒有翻譯的語言，而 `lang="de"` 配上
 * 中文內容比什麼都不設更糟（讀屏與字型都會挑錯）。
 */
export function negotiateLocale(input: {
  acceptLanguage?: string | null;
  cookie?: string | null;
  fallback?: string;
  /** 最多 16 個；不給或空陣列＝不限（只用來決定「哪個偏好優先」）。 */
  supported?: readonly string[] | null;
}): string {
  const supported = normalizeLocales(input.supported ?? []);
  const fallback = normalizeLocale(input.fallback) ?? DEFAULT_LOCALE;

  const preferences: string[] = [];
  const fromCookie = normalizeLocale(input.cookie);
  if (fromCookie) preferences.push(fromCookie);
  for (const tag of parseAcceptLanguage(input.acceptLanguage)) {
    const normalized = normalizeLocale(tag);
    if (normalized) preferences.push(normalized);
  }

  if (supported.length === 0) return preferences[0] ?? fallback;

  // 先照偏好的順序（cookie → Accept-Language 的 q 排序）；對**同一個**偏好才看
  // 命中等級（完全相同 → 同書寫系統 → 同主語言）。不能把「等級」放在「偏好」前面：
  // 使用者把 zh-CN 排在 en 前面時，英文的完全相同不能蓋過 zh-CN 的書寫系統命中，
  // 否則簡體瀏覽器永遠會被第二順位的英文搶走。
  for (const preference of preferences) {
    for (const rank of [3, 2, 1] as const) {
      const hit = supported.find((tag) => matchRank(preference, tag) === rank);
      if (hit) return hit;
    }
  }
  // 偏好全都不在支援清單裡 → 站台／App 的預設語言。它一定在清單裡（設定 schema
  // 有驗），所以不要在這裡再挑一次 `supported[0]`：那會讓「預設語言」形同虛設。
  return fallback;
}
