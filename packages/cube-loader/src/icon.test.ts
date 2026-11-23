/**
 * Cube 圖示的驗證（平台規劃書 §4.4 的 manifest 契約）。
 *
 * 圖示是**套件的一部分**：`cube.json` 宣告 `icon`（套件內相對路徑，只收 PNG），
 * 安裝時就要擋掉「宣告了卻沒帶」與「帶了但不是 PNG」—— 否則要等到有人打開
 * 資源庫看到破圖才會發現。純函式測試，不必開資料庫。
 */

import { describe, expect, test } from "bun:test";
import { assertCubeIcon, MAX_ICON_BYTES } from "./index";
import { cubeManifestSchema } from "@aicubes/shared";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);

function manifest(patch: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: "1.0",
    id: "official.demo.icon",
    name: "示範",
    version: "1.0.0",
    type: "tool-cube",
    apiVersion: "^1.0.0",
    runtime: "inline",
    provides: [],
    requires: [],
    permissions: [],
    secrets: [],
    limits: { timeoutMs: 30000, maxConcurrency: 1, memoryMb: 64 },
    ...patch,
  };
}

describe("manifest 的 icon 欄位", () => {
  test("根目錄的 icon.png（官方公約）通過", () => {
    expect(cubeManifestSchema.safeParse(manifest({ icon: "icon.png" })).success).toBe(true);
  });

  test("子目錄的 PNG 也通過（第三方可以自己放）", () => {
    expect(cubeManifestSchema.safeParse(manifest({ icon: "assets/icon.png" })).success).toBe(true);
  });

  test("只收 PNG：其他副檔名被擋", () => {
    expect(cubeManifestSchema.safeParse(manifest({ icon: "icon.svg" })).success).toBe(false);
    expect(cubeManifestSchema.safeParse(manifest({ icon: "icon.jpg" })).success).toBe(false);
  });

  test("不能跳脫套件（絕對路徑、..）", () => {
    expect(cubeManifestSchema.safeParse(manifest({ icon: "/etc/icon.png" })).success).toBe(false);
    expect(cubeManifestSchema.safeParse(manifest({ icon: "../icon.png" })).success).toBe(false);
  });

  test("沒填就是沒填（第三方舊 Cube 仍可安裝）", () => {
    expect(cubeManifestSchema.safeParse(manifest()).success).toBe(true);
  });
});

describe("安裝時的圖示驗證", () => {
  test("真的 PNG 放行", () => {
    expect(() => assertCubeIcon("icon.png", PNG)).not.toThrow();
  });

  test("宣告了卻沒帶 → cube.missing_icon", () => {
    expect(() => assertCubeIcon("icon.png", undefined)).toThrow(/icon 不存在/);
    try {
      assertCubeIcon("icon.png", undefined);
    } catch (error) {
      expect((error as { code?: string }).code).toBe("cube.missing_icon");
    }
  });

  test("不是 PNG（改了副檔名也騙不過）→ cube.invalid_icon", () => {
    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
    try {
      assertCubeIcon("icon.png", svg);
      throw new Error("應該要擋下來");
    } catch (error) {
      expect((error as { code?: string }).code).toBe("cube.invalid_icon");
    }
  });

  test("超過 64KB → cube.invalid_icon", () => {
    const big = new Uint8Array(MAX_ICON_BYTES + 1);
    big.set(PNG);
    expect(() => assertCubeIcon("icon.png", big)).toThrow(/大小/);
  });
});
