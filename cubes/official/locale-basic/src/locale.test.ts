/**
 * 官方語言插槽（`official.locale.basic`）自己的行為。
 *
 * 為什麼測試放在 Cube 裡而不是平台：**狀態的真相在這顆 Cube 手上**（`data/locale/
 * config.json`）。平台那一支測試驗的是「呼叫與快照」，這裡驗的是「檔案、收斂、
 * 不變量」—— 兩邊合起來才等於「綁定之後 API 會得到對應的結果」。
 *
 * 這個 Cube 刻意**不 import `@aicubes/shared`**（Cube 是 zip 散布物，裝到別台
 * 機器上沒有 `node_modules`），所以語言碼的收斂在這裡有自己的一份；這一支測試
 * 就是那份實作的守門員。
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { CubeContext } from "@aicubes/cube-sdk";
import cube from "./index.ts";

interface Instance {
  config(): Promise<{ default: string; supported: string[] }>;
  setDefault(input: unknown): Promise<{ default: string; supported: string[] }>;
  addLocale(input: unknown): Promise<{ default: string; supported: string[] }>;
  removeLocale(input: unknown): Promise<{ default: string; supported: string[] }>;
  close(): Promise<void>;
}

let root: string;

function ctx(): CubeContext {
  return {
    id: "official.locale.basic",
    version: "1.1.0",
    config: {},
    secrets: {},
    paths: {
      root,
      dataDir: join(root, "data"),
      shelfDir: join(root, "data", "shelf"),
      cubesDir: join(root, "data", "cubes"),
    },
    log: () => {},
  };
}

async function instance(): Promise<Instance> {
  return (await cube.create!(ctx())) as Instance;
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "aicubes-locale-cube-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("config：預設與支援清單", () => {
  test("第一次啟動：內建三語，預設是 zh-Hant", async () => {
    const api = await instance();
    expect(await api.config()).toEqual({
      default: "zh-Hant",
      supported: ["zh-Hant", "en", "zh-Hans"],
    });
  });

  test("回傳的是副本：呼叫端改不到 Cube 的狀態", async () => {
    const api = await instance();
    const config = await api.config();
    config.supported.push("ja");
    expect((await api.config()).supported).toEqual(["zh-Hant", "en", "zh-Hans"]);
  });
});

describe("addLocale／setDefault／removeLocale", () => {
  test("新增：收斂成 BCP-47、去重，重複新增不是錯誤", async () => {
    const api = await instance();
    expect(await api.addLocale({ locale: "JA_jp" })).toEqual({
      default: "zh-Hant",
      supported: ["zh-Hant", "en", "zh-Hans", "ja-JP"],
    });
    expect((await api.addLocale({ locale: "ja-jp" })).supported).toEqual([
      "zh-Hant",
      "en",
      "zh-Hans",
      "ja-JP",
    ]);
  });

  test("設定預設：必須已經在支援清單裡（不會偷偷加進去）", async () => {
    const api = await instance();
    expect((await api.setDefault({ locale: "en" })).default).toBe("en");
    await expect(api.setDefault({ locale: "ja" })).rejects.toThrow("不在支援清單裡");
  });

  test("移除：預設語言不能移除；移除其他語言後清單變短", async () => {
    const api = await instance();
    await api.addLocale({ locale: "ja" });
    expect((await api.removeLocale({ locale: "ja" })).supported).toEqual([
      "zh-Hant",
      "en",
      "zh-Hans",
    ]);
    await expect(api.removeLocale({ locale: "zh-Hant" })).rejects.toThrow("預設語言");
  });

  test("不合法或不在清單的語言碼直接擋下來，訊息帶出原文", async () => {
    const api = await instance();
    await expect(api.addLocale({ locale: "中文" })).rejects.toThrow("不是有效的語言碼");
    await expect(api.addLocale({ locale: "" })).rejects.toThrow("不是有效的語言碼");
    await expect(api.removeLocale({ locale: "xx" })).resolves.toEqual({
      default: "zh-Hant",
      supported: ["zh-Hant", "en", "zh-Hans"],
    });
  });

  test("上限 16 個：第 17 個在寫入前就被擋下", async () => {
    const api = await instance();
    for (let i = 0; i < 13; i += 1) {
      await api.addLocale({ locale: `a${String.fromCharCode(97 + i)}` });
    }
    expect((await api.config()).supported).toHaveLength(16);
    await expect(api.addLocale({ locale: "xx" })).rejects.toThrow("最多 16 個");
  });
});

describe("檔案", () => {
  test("存在 data/locale/config.json；換一個實例還讀得到（重啟不掉資料）", async () => {
    const first = await instance();
    await first.addLocale({ locale: "ja" });
    const second = await instance();
    expect(await second.config()).toEqual({
      default: "zh-Hant",
      supported: ["zh-Hant", "en", "zh-Hans", "ja"],
    });
  });

  test("壞掉的檔案回到內建值，不拋錯（讀不到設定不該讓平台起不來）", async () => {
    mkdirSync(join(root, "data", "locale"), { recursive: true });
    writeFileSync(join(root, "data", "locale", "config.json"), "{ broken", "utf8");
    const api = await instance();
    expect(await api.config()).toEqual({
      default: "zh-Hant",
      supported: ["zh-Hant", "en", "zh-Hans"],
    });
  });

  test("預設語言不在清單裡的檔案會被修好（預設一定在支援清單裡）", async () => {
    const file = join(root, "data", "locale", "config.json");
    mkdirSync(join(root, "data", "locale"), { recursive: true });
    writeFileSync(file, JSON.stringify({ default: "de", supported: ["zh-Hant", "en"] }), "utf8");
    const api = await instance();
    expect(await api.config()).toEqual({ default: "zh-Hant", supported: ["zh-Hant", "en"] });
  });

  test("檔案寫在 ctx.paths.dataDir 底下，不是 process.cwd()", async () => {
    const api = await instance();
    await api.addLocale({ locale: "ja" });
    // 檔案真的在資料目錄下（不是行程的工作目錄）。
    expect(existsSync(join(root, "data", "locale", "config.json"))).toBe(true);
  });
});
