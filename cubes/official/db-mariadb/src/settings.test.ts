/**
 * 這顆 cube 的存檔驗證（`saveSetting()`）與「前綴規則只有一份」。
 *
 * 為什麼是這顆 cube 的測試而不是平台的：`tablePrefix` 的「只能英數字與底線」平台
 * 驗不到 —— `parseConfigValues()` 只讀 `minimum`／`maximum`，JSON Schema 的
 * `pattern` 沒有人看。規則的真相在這顆 cube 手上。
 *
 * 這裡不連任何資料庫：`saveSetting()` 是純函式，`connectionOptions()`／
 * `resolveTable()` 那條路要真的連上伺服器才驗得動，交給 `probe()` 的人工驗證。
 *
 * 驗三件事：
 *
 *   1. 前綴與主機的形狀在**存檔時**就擋下來（不是等「測試設定」綠燈、查詢才炸）
 *   2. 擋下來的訊息**不重複貼出**管理員填的值（那一格可能整串是 `mysql://…:密碼@…`）
 *   3. `password` 留空＝不變更：舊值原樣回到 `secrets`，不會被清掉
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import cube from "./index.ts";
import type { CubeSettingContext } from "@aicubes/cube-sdk";

/** `saveSetting()` 的環境（平台只給這三個欄位）。 */
function settingCtx(): CubeSettingContext {
  return { id: "official.db.mariadb", version: "2.2.0", log: () => {} };
}

/** 一份正常設定（測試裡只改要驗的那一格）。 */
function values(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    host: "10.0.0.5",
    port: 3306,
    user: "aicubes",
    password: "pw-from-db",
    database: "aicubes",
    ssl: false,
    tablePrefix: "aicubes_",
    ...overrides,
  };
}

/** 跑一次存檔，回傳錯誤訊息清單（成功時回空陣列）。 */
function saveErrors(input: Record<string, unknown>): string[] {
  const result = cube.saveSetting(input, settingCtx());
  return result.ok === false ? (result.errors ?? []).map((error) => error.message) : [];
}

describe("saveSetting()：schema 表達不出來的形狀", () => {
  test("正常存檔：data 是完整狀態、密碼只在 secrets", () => {
    const result = cube.saveSetting(values(), settingCtx());
    expect(result.ok).toBe(true);
    expect(result.data).toEqual({
      host: "10.0.0.5",
      port: 3306,
      user: "aicubes",
      database: "aicubes",
      ssl: false,
      tablePrefix: "aicubes_",
    });
    expect(result.secrets).toEqual({ password: "pw-from-db" });
  });

  test("tablePrefix 有連字號：擋下來（以前 probe 綠燈、第一次 select 才炸）", () => {
    const errors = saveErrors(values({ tablePrefix: "vec-" }));
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("英數字與底線");
  });

  test("tablePrefix 超過 20 字元：擋下來", () => {
    expect(saveErrors(values({ tablePrefix: "a".repeat(21) }))).toHaveLength(1);
  });

  test("tablePrefix 留空：合法（表示不加前綴）", () => {
    expect(saveErrors(values({ tablePrefix: "" }))).toEqual([]);
  });

  test("tablePrefix 前後空白：收斂後存（平台已經 trim，這裡自己也做一次）", () => {
    const result = cube.saveSetting(values({ tablePrefix: "  aicubes_  " }), settingCtx());
    expect((result.data as Record<string, unknown>).tablePrefix).toBe("aicubes_");
  });

  test("host 貼成 mysql://：擋下來，而且訊息裡不重複那串（裡面有密碼）", () => {
    const errors = saveErrors(values({ host: "mysql://root:s3cret@10.0.0.5/aicubes" }));
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("mysql://");
    expect(errors.join()).not.toContain("s3cret");
  });

  test("host 黏了連接埠：擋下來並說出該怎麼拆", () => {
    const errors = saveErrors(values({ host: "127.0.0.1:3306" }));
    expect(errors[0]).toContain("127.0.0.1");
    expect(errors[0]).toContain("3306");
  });

  test("host 是 IPv6：放行（`::1` 的冒號不是連接埠）", () => {
    expect(saveErrors(values({ host: "::1" }))).toEqual([]);
  });

  test("host 帶 /資料庫 或 @帳號：擋下來（各說各的該填哪一格）", () => {
    expect(saveErrors(values({ host: "10.0.0.5/aicubes" }))[0]).toContain("資料庫");
    expect(saveErrors(values({ host: "root@10.0.0.5" }))[0]).toContain("@");
  });

  test("host 空字串：不在這裡擋（必填由平台的 schema 負責）", () => {
    expect(saveErrors(values({ host: "" }))).toEqual([]);
  });

  test("多個問題一次列完（不是遇到第一個就回）", () => {
    const errors = saveErrors(values({ host: "mysql://x", tablePrefix: "vec-" }));
    expect(errors).toHaveLength(2);
  });

  test("password 留空＝不變更：平台交來的是舊值，不能就此把密碼清掉", () => {
    const result = cube.saveSetting(values({ password: "old-pw" }), settingCtx());
    expect(result.secrets).toEqual({ password: "old-pw" });
  });

  test("password 完全沒給（沒有舊值）：不寫空字串（空字串不是一把空密碼）", () => {
    const input = values();
    delete input.password;
    expect(cube.saveSetting(input, settingCtx()).secrets).toEqual({});
  });

  test("password 不在 data 裡（留在 data 會讓平台搬到 secrets 並記一行放錯位置的警告）", () => {
    const result = cube.saveSetting(values(), settingCtx());
    expect(Object.hasOwn(result.data as Record<string, unknown>, "password")).toBe(false);
  });
});

describe("前綴規則只有一份", () => {
  test("`{0,20}` 這種前綴字面值在原始碼裡只出現一次（查詢、選單、probe 共用 tablePrefixOf）", () => {
    const source = readFileSync(join(import.meta.dir, "index.ts"), "utf8");
    const hits = source.match(/\{0,20\}/g) ?? [];
    expect(hits).toHaveLength(1);
    expect(source).toContain("function tablePrefixOf(");
  });
});
