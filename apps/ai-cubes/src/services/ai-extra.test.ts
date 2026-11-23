/**
 * 「額外請求參數」那一格的解析規則。
 *
 * 這格的值會**原樣進到對端點的請求內容**，所以錯的方式比對的多：
 * 打錯一個括號會被當成 JSON 物件以外的東西、寫了 `temperature` 會被平台蓋掉
 * （存得進去但沒有作用）、存成陣列更是端點的直接 400。這些都在存檔前擋下來。
 */

import { describe, expect, test } from "bun:test";
import { RESERVED_EXTRA_BODY_KEYS, formatExtraBody, parseExtraBody } from "./ai-extra";

describe("parseExtraBody", () => {
  test("空字串＝沒有額外參數（清空後存檔是合法操作）", () => {
    expect(parseExtraBody("")).toEqual({ ok: true, value: {}, error: null });
    expect(parseExtraBody("  \n ")).toEqual({ ok: true, value: {}, error: null });
  });

  test("合法物件原樣通過（巢狀結構不攤平）", () => {
    const result = parseExtraBody('{"chat_template_kwargs":{"enable_thinking":false}}');
    expect(result.ok).toBe(true);
    expect(result.value).toEqual({ chat_template_kwargs: { enable_thinking: false } });
  });

  test("不是 JSON 就回錯誤，不要讓它變成空物件", () => {
    const result = parseExtraBody("{chat_template_kwargs: false}");
    expect(result.ok).toBe(false);
    expect(result.value).toEqual({});
    expect(result.error).toContain("不是合法 JSON");
  });

  test("陣列、null、純量都不算「物件」", () => {
    for (const raw of ["[]", "null", "42", '"x"', "true"]) {
      const result = parseExtraBody(raw);
      expect(result.ok).toBe(false);
      expect(result.error).toContain("必須是一個 JSON 物件");
    }
  });

  test("平台自己帶的欄位要擋下來（寫了也不會生效）", () => {
    // 空的 `{}` 可以，帶值的 `{}` 裡卻不能有保留字。
    const result = parseExtraBody('{"temperature":0.2}');
    expect(result.ok).toBe(false);
    expect(result.error).toContain("temperature");
    expect(result.error).toContain("不會生效");

    const stream = parseExtraBody('{"stream":false}');
    expect(stream.ok).toBe(false);
    expect(stream.error).toContain("stream");
  });

  test("保留字清單與 cube 的合併順序一致", () => {
    // 少列一個＝那一欄在畫面上「存得進去、跑起來沒作用」，最難查的那種。
    const expected: string[] = [
      "max_tokens",
      "messages",
      "model",
      "stream",
      "stream_options",
      "temperature",
    ];
    const actual: string[] = [...RESERVED_EXTRA_BODY_KEYS];
    expect(actual.sort()).toEqual(expected.sort());
  });
});

describe("formatExtraBody", () => {
  test("物件畫成縮排 JSON，管理員看得出結構", () => {
    expect(formatExtraBody({ a: { b: 1 } })).toBe('{\n  "a": {\n    "b": 1\n  }\n}');
  });

  test("空物件與空值都畫成空白（等於「還沒填」）", () => {
    expect(formatExtraBody({})).toBe("");
    expect(formatExtraBody(null)).toBe("");
    expect(formatExtraBody(undefined)).toBe("");
  });

  test("字串原樣回傳：重畫表單時還是使用者剛打的原文", () => {
    expect(formatExtraBody('{"broken": ')).toBe('{"broken": ');
  });
});
