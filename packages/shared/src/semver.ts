/**
 * 最小 SemVer 範圍判定（僅支援版本驗證所需的 ^ / ~ / 精確版本）。
 *
 * 介面刻意對齊 `semver` 套件的 satisfies / validRange，
 * 之後可直接替換為官方套件而不改呼叫端。
 */

interface ParsedVersion {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
}

/**
 * 版本寬鬆解析：允許部分版本（1 / 1.0 / 1.0.0）。
 * Cube 的 capability 常寫成 `1.0`，需視為 1.0.0 才能比對。
 */
const VERSION_RE = /^(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;
const RANGE_RE = /^[~^]?\d+(?:\.\d+){0,2}(?:-[0-9A-Za-z.-]+)?$/;

function parse(input: string): ParsedVersion | null {
  const match = VERSION_RE.exec(input.trim());
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2] ?? 0),
    patch: Number(match[3] ?? 0),
    prerelease: match[4] ? match[4].split(".") : [],
  };
}

function comparePrerelease(a: string[], b: string[]): number {
  if (a.length === 0 && b.length === 0) return 0;
  if (a.length === 0) return 1;
  if (b.length === 0) return -1;
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    const left = a[i];
    const right = b[i];
    if (left === undefined) return -1;
    if (right === undefined) return 1;
    if (left === right) continue;
    const leftNumeric = /^\d+$/.test(left);
    const rightNumeric = /^\d+$/.test(right);
    if (leftNumeric && rightNumeric) return Number(left) < Number(right) ? -1 : 1;
    if (leftNumeric) return -1;
    if (rightNumeric) return 1;
    return left < right ? -1 : 1;
  }
  return 0;
}

function compare(a: ParsedVersion, b: ParsedVersion): number {
  if (a.major !== b.major) return a.major < b.major ? -1 : 1;
  if (a.minor !== b.minor) return a.minor < b.minor ? -1 : 1;
  if (a.patch !== b.patch) return a.patch < b.patch ? -1 : 1;
  return comparePrerelease(a.prerelease, b.prerelease);
}

/**
 * 比較兩個版本的先後：`a < b` → -1、相同 → 0、`a > b` → 1；無法解析回 `null`。
 *
 * 只給「哪一個版本比較新」用（資源庫的安全刪除、綁定頁的更新提示），
 * 不是範圍判定 —— 範圍請用 `satisfies()`。
 */
export function compareVersions(a: string, b: string): number | null {
  const left = parse(a);
  const right = parse(b);
  if (!left || !right) return null;
  return compare(left, right);
}

/** 回傳正規化後的範圍字串；不合法則回傳 null（對齊 semver.validRange）。 */
export function validRange(range: string): string | null {
  return RANGE_RE.test(range.trim()) ? range.trim() : null;
}

interface Bounds {
  lower: ParsedVersion;
  lowerInclusive: boolean;
  upper: ParsedVersion;
  upperInclusive: boolean;
}

function boundsOf(range: string): Bounds | null {
  const normalized = validRange(range);
  if (!normalized) return null;

  const operator = normalized[0] === "^" || normalized[0] === "~" ? normalized[0] : "";
  const raw = operator ? normalized.slice(1) : normalized;
  const [core, prerelease] = raw.split("-", 2);
  const parts = core.split(".").map(Number);
  const [major, minor, patch] = [
    parts[0],
    parts[1] ?? 0,
    parts[2] ?? 0,
  ];
  const lower: ParsedVersion = {
    major,
    minor,
    patch,
    prerelease: prerelease ? prerelease.split(".") : [],
  };

  if (operator === "^") {
    const upper =
      major > 0
        ? { major: major + 1, minor: 0, patch: 0, prerelease: [] }
        : minor > 0
          ? { major: 0, minor: minor + 1, patch: 0, prerelease: [] }
          : { major: 0, minor: 0, patch: patch + 1, prerelease: [] };
    return { lower, lowerInclusive: true, upper, upperInclusive: false };
  }

  if (operator === "~") {
    const upper =
      parts.length >= 2
        ? { major, minor: minor + 1, patch: 0, prerelease: [] }
        : { major: major + 1, minor: 0, patch: 0, prerelease: [] };
    return { lower, lowerInclusive: true, upper, upperInclusive: false };
  }

  if (parts.length === 3) {
    return { lower, lowerInclusive: true, upper: lower, upperInclusive: true };
  }
  if (parts.length === 2) {
    return {
      lower,
      lowerInclusive: true,
      upper: { major, minor: minor + 1, patch: 0, prerelease: [] },
      upperInclusive: false,
    };
  }
  return {
    lower,
    lowerInclusive: true,
    upper: { major: major + 1, minor: 0, patch: 0, prerelease: [] },
    upperInclusive: false,
  };
}

/** version 是否落在 range（^ / ~ / 精確版本）內。 */
export function satisfies(version: string, range: string): boolean {
  const parsed = parse(version);
  const bounds = boundsOf(range);
  if (!parsed || !bounds) return false;

  const lowerDiff = compare(parsed, bounds.lower);
  if (lowerDiff < 0 || (lowerDiff === 0 && !bounds.lowerInclusive)) return false;

  const upperDiff = compare(parsed, bounds.upper);
  if (upperDiff > 0 || (upperDiff === 0 && !bounds.upperInclusive)) return false;

  return true;
}
