import { describe, expect, test } from "bun:test";
import { compareVersions, satisfies, validRange } from "./semver";
import { satisfiesVersion, verifyCapabilities } from "./schemas";
import type { CubeCapability } from "./types";

describe("validRange", () => {
  test("接受 semver、^ 與 ~ 範圍", () => {
    expect(validRange("1.2.3")).toBe("1.2.3");
    expect(validRange("^1.2.0")).toBe("^1.2.0");
    expect(validRange("~1.2.0")).toBe("~1.2.0");
    expect(validRange("1.0")).toBe("1.0");
    expect(validRange("^1.0.0-rc.1")).toBe("^1.0.0-rc.1");
  });

  test("拒絕非 semver 輸入", () => {
    expect(validRange("abc")).toBeNull();
    expect(validRange(">=1.0.0")).toBeNull();
    expect(validRange("*")).toBeNull();
    expect(validRange("")).toBeNull();
  });
});

describe("satisfies", () => {
  test("^ 範圍：同主版本內向上相容", () => {
    expect(satisfies("1.0.0", "^1.0.0")).toBe(true);
    expect(satisfies("1.9.9", "^1.0.0")).toBe(true);
    expect(satisfies("2.0.0", "^1.0.0")).toBe(false);
    expect(satisfies("0.9.0", "^1.0.0")).toBe(false);
  });

  test("^ 對 0.x 採較嚴格上界", () => {
    expect(satisfies("0.1.0", "^0.1.0")).toBe(true);
    expect(satisfies("0.1.9", "^0.1.0")).toBe(true);
    expect(satisfies("0.2.0", "^0.1.0")).toBe(false);
    // 0.0.x 只允許 patch 內變動
    expect(satisfies("0.0.5", "^0.0.5")).toBe(true);
    expect(satisfies("0.0.6", "^0.0.5")).toBe(false);
  });

  test("~ 範圍：只允許 patch 變動", () => {
    expect(satisfies("1.2.0", "~1.2.0")).toBe(true);
    expect(satisfies("1.2.9", "~1.2.0")).toBe(true);
    expect(satisfies("1.3.0", "~1.2.0")).toBe(false);
  });

  test("精確版本只有完全相符才成立", () => {
    expect(satisfies("1.2.3", "1.2.3")).toBe(true);
    expect(satisfies("1.2.4", "1.2.3")).toBe(false);
  });

  test("寬鬆解析部分版本（1 / 1.0 / 1.0.0 等價）", () => {
    expect(satisfies("1.0.0", "1")).toBe(true);
    expect(satisfies("1.0.5", "1.0")).toBe(true);
    expect(satisfies("1.1.0", "1.0")).toBe(false);
    expect(satisfies("1.0", "1.0.0")).toBe(true);
  });

  test("prerelease 低於同號正式版", () => {
    expect(satisfies("1.0.0-beta.1", "^1.0.0")).toBe(false);
    expect(satisfies("1.0.0", "^1.0.0-beta.1")).toBe(true);
  });

  test("非法輸入一律回傳 false", () => {
    expect(satisfies("not-a-version", "^1.0.0")).toBe(false);
    expect(satisfies("1.0.0", "not-a-range")).toBe(false);
  });
});

describe("satisfiesVersion", () => {
  test("range 需合法，version 需為完整 semver", () => {
    expect(satisfiesVersion("^1.0.0", "1.2.3")).toBe(true);
    expect(satisfiesVersion("~1.2.0", "1.2.5")).toBe(true);
    expect(satisfiesVersion("~1.2.0", "1.3.0")).toBe(false);
  });

  test("version 不合法時回傳 false 而非丟錯", () => {
    expect(satisfiesVersion("^1.0.0", "not-a-version")).toBe(false);
    expect(satisfiesVersion("bogus-range", "1.0.0")).toBe(false);
  });

  test("Cube capability 常見的 `1.0` 寫法可被比對", () => {
    expect(satisfiesVersion("1.0", "1.0")).toBe(true);
  });
});

describe("verifyCapabilities", () => {
  const capability = (capability: string, version: string): CubeCapability => ({
    capability,
    version,
  });

  test("能力齊全且版本相容時通過", () => {
    const provided = [capability("ai.provider", "1.0"), capability("db.provider", "1.0")];
    const required = [capability("ai.provider", "1.0")];
    const result = verifyCapabilities(provided, required);
    expect(result.ok).toBe(true);
    expect(result.missing).toEqual([]);
    expect(result.incompatible).toEqual([]);
  });

  test("缺少能力時列出 missing", () => {
    const result = verifyCapabilities([capability("ai.provider", "1.0")], [
      capability("store.provider", "1.0"),
    ]);
    expect(result.ok).toBe(false);
    expect(result.missing).toEqual(["store.provider"]);
  });

  test("版本不相容時列在 incompatible", () => {
    const result = verifyCapabilities([capability("ai.provider", "1.0")], [
      capability("ai.provider", "^2.0.0"),
    ]);
    expect(result.ok).toBe(false);
    expect(result.incompatible.length).toBe(1);
  });

  test("沒有 requires 一律通過", () => {
    expect(verifyCapabilities([], []).ok).toBe(true);
  });
});

describe("compareVersions", () => {
  test("依 major / minor / patch 排序", () => {
    expect(compareVersions("1.2.3", "1.2.4")).toBe(-1);
    expect(compareVersions("1.3.0", "1.2.9")).toBe(1);
    expect(compareVersions("2.0.0", "1.9.9")).toBe(1);
    expect(compareVersions("1.2.3", "1.2.3")).toBe(0);
  });

  test("寬鬆版本與 prerelease", () => {
    expect(compareVersions("1.0", "1.0.0")).toBe(0);
    expect(compareVersions("1.7", "1.7.0")).toBe(0);
    expect(compareVersions("1.0.0-beta.1", "1.0.0")).toBe(-1);
    expect(compareVersions("1.0.0-beta.2", "1.0.0-beta.10")).toBe(-1);
  });

  test("非法輸入回傳 null", () => {
    expect(compareVersions("abc", "1.0.0")).toBeNull();
    expect(compareVersions("1.0.0", "1.x")).toBeNull();
  });
});
