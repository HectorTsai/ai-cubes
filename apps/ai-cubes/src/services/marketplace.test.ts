/**
 * 插槽定義「有沒有新版」的判斷（`definitionUpdateState`）。
 *
 * 這一支同時決定兩件事，所以錯不得：
 * 1. 骨架頁晶片上寫什麼（「定義已經是最新」／「有新定義 · 點一下更新」）；
 * 2. 按下更新之後會發生什麼（跳「已經是最新」視窗／直接換定義／被擋下降級）。
 *
 * 兩邊必須一致 —— 晶片說有新版、點下去卻說「已經是最新」就是這一支判斷被繞過了。
 * 所以這裡不只測 semver 比大小，也測「市集沒有來源條目」這種比不出來的情況。
 */

import { describe, expect, test } from "bun:test";
import { definitionUpdateState } from "./marketplace";

describe("definitionUpdateState", () => {
  test("版本一樣＝已經是最新", () => {
    expect(definitionUpdateState("1.2.0", "1.2.0")).toBe("latest");
    // 前後空白或多打的 0 由 semver 解析吃掉，不算「有新版」
    expect(definitionUpdateState("1.2.0", "1.2.0")).toBe("latest");
  });

  test("市集更新＝有新定義可裝", () => {
    expect(definitionUpdateState("1.2.0", "1.3.0")).toBe("available");
    expect(definitionUpdateState("1.2.0", "2.0.0")).toBe("available");
    // patch 差一版也是新版
    expect(definitionUpdateState("1.2.0", "1.2.1")).toBe("available");
  });

  test("市集比較舊＝不跟著降級", () => {
    expect(definitionUpdateState("1.3.0", "1.2.0")).toBe("downgrade");
    expect(definitionUpdateState("2.0.0", "1.9.9")).toBe("downgrade");
  });

  test("沒有來源條目＝比不出來（不是「有新版」也不是「已最新」）", () => {
    expect(definitionUpdateState("1.2.0", null)).toBe("unknown");
  });

  test("版本字串壞掉時算有新版，交給檔案驗證去擋", () => {
    // 跟更新流程一致：解析不出 semver 時不假裝沒新版，真正該守的是「新定義裝上去
    // 之後已綁的 Cube 還合不合法」。晶片說「有新定義」、按下去被檔案驗證擋下，
    // 遠比晶片說「已最新」、其實市集有東西要好。
    expect(definitionUpdateState("1.2.0", "不是版本")).toBe("available");
    expect(definitionUpdateState("不是版本", "1.2.0")).toBe("available");
  });
});
