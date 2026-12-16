/**
 * 錨點正規化的契約：同一天／同一時刻／同一個代號，換了寫法也要認得。
 *
 * 這裡的每一條都是實測 Google 翻譯真的會產生的寫法（`05.12.2026`、`2026 年 12
 * 月 5 日`、`上午9點30分`、`ए-778`）。它們**都是正確的譯文**，比字串會全部判錯。
 */

import { describe, expect, test } from "bun:test";
import {
  checkAnchors,
  findCodes,
  findDates,
  findNumbers,
  findTimes,
  hasDate,
  hasTime,
} from "./translation-anchors";

describe("日期", () => {
  test("ISO 原樣就是 ISO", () => {
    expect(findDates("出貨日 2026-12-05。")).toEqual(["2026-12-05"]);
    expect(findDates("2026/12/05")).toEqual(["2026-12-05"]);
    expect(findDates("2026.12.05")).toEqual(["2026-12-05"]);
  });

  test("日在前面：歧義的兩種讀法都要收", () => {
    // 德文、荷蘭文、印尼文都會這樣寫。
    expect(findDates("05.12.2026").sort()).toEqual(["2026-05-12", "2026-12-05"]);
    expect(findDates("05/12/2026").sort()).toEqual(["2026-05-12", "2026-12-05"]);
  });

  test("日文、中文的「年／月／日」", () => {
    expect(findDates("2026年12月5日")).toEqual(["2026-12-05"]);
    expect(findDates("2026 年 12 月 5 日")).toEqual(["2026-12-05"]);
  });

  test("英文的月份名，兩種語序", () => {
    expect(findDates("December 5, 2026")).toEqual(["2026-12-05"]);
    expect(findDates("Dec 5 2026")).toEqual(["2026-12-05"]);
    expect(findDates("5 December 2026")).toEqual(["2026-12-05"]);
    expect(findDates("5th Dec 2026")).toEqual(["2026-12-05"]);
  });

  test("不存在的日期不算（2 月 30 日）", () => {
    expect(findDates("2026-02-30")).toEqual([]);
  });

  test("hasDate：同一件事換寫法也認得", () => {
    expect(hasDate("Order shipped on December 5, 2026.", "2026-12-05")).toBe(true);
    expect(hasDate("Bestellung versandt am 05.12.2026.", "2026-12-05")).toBe(true);
    expect(hasDate("Order shipped on 2026-12-06.", "2026-12-05")).toBe(false);
  });
});

describe("時間", () => {
  test("冒號、中文「點／分」、日文「時／分」都認", () => {
    expect(findTimes("9:30")).toEqual(["9:30"]);
    expect(findTimes("上午9點30分開始")).toEqual(["9:30"]);
    expect(findTimes("9時30分")).toEqual(["9:30"]);
    expect(findTimes("09:30")).toEqual(["9:30"]);
  });

  test("純文字寫法抓不到（先不做數字詞表）", () => {
    expect(findTimes("上午九點半")).toEqual([]);
  });

  test("hasTime", () => {
    expect(hasTime("會議於明天上午9點30分開始。", "9:30")).toBe(true);
    expect(hasTime("會議於明天上午10點30分開始。", "9:30")).toBe(false);
  });
});

describe("代號與數字", () => {
  test("代號：字母＋連字號＋數字", () => {
    expect(findCodes("訂單 A-778 已出貨")).toEqual(["A-778"]);
    expect(findCodes("SKU-12、HTTP-404")).toEqual(["SKU-12", "HTTP-404"]);
  });

  test("日期不會被當成代號", () => {
    expect(findCodes("2026-12-05")).toEqual([]);
  });

  test("長數字：日期／時間／代號的碎片不算", () => {
    expect(findNumbers("伺服器回傳 502 錯誤")).toEqual(["502"]);
    expect(findNumbers("2026-12-05")).toEqual([]);
    expect(findNumbers("訂單 A-778")).toEqual([]);
    expect(findNumbers("9:30")).toEqual([]);
  });
});

describe("錨點比對", () => {
  test("德文把日期寫成 05.12.2026：仍然算活下來", () => {
    const result = checkAnchors("訂單 A-778 已於 2026-12-05 出貨。", "Bestellung A-778 versandt am 05.12.2026.");
    expect(result.ok).toBe(true);
    expect(result.checked).toBe(2);
    expect(result.issues).toEqual([]);
  });

  test("印地語把代號轉寫成 ए-778：不算錯，但要標記", () => {
    const result = checkAnchors("訂單 A-778 已於 2026-12-05 出貨。", "ऑर्डर ए-778 2026-12-05 को भेज दिया गया।");
    expect(result.ok).toBe(true);
    expect(result.issues).toEqual([{ kind: "code", anchor: "A-778", transliterated: true }]);
  });

  test("日期被換掉：不通過", () => {
    const result = checkAnchors("訂單 A-778 已於 2026-12-05 出貨。", "Order A-778 shipped on 2026-12-06.");
    expect(result.ok).toBe(false);
    expect(result.issues).toContainEqual({ kind: "date", anchor: "2026-12-05" });
  });

  test("時間被換掉：不通過", () => {
    const result = checkAnchors("會議 9:30 開始", "The meeting starts at 10:30.");
    expect(result.ok).toBe(false);
    expect(result.issues).toContainEqual({ kind: "time", anchor: "9:30" });
  });

  test("數字不見：不通過", () => {
    const result = checkAnchors("伺服器回傳 502 錯誤", "The server returned an error.");
    expect(result.ok).toBe(false);
    expect(result.issues).toContainEqual({ kind: "number", anchor: "502" });
  });

  test("來源沒有錨點：checked 是 0，預設通過", () => {
    const result = checkAnchors("貓在睡覺", "The cat is sleeping.");
    expect(result).toMatchObject({ ok: true, checked: 0, issues: [] });
  });
});
