/**
 * 這顆 cube 的設定收斂（`loadSetting()`）與存檔驗證（`saveSetting()`）。
 *
 * 為什麼要在這裡驗：`allow` 與 `scopes` 都是**自由字串**，平台驗得過的是型別，
 * 驗不到的是「這串字的意思」。全形逗號（中文輸入法常駐）會讓整串變成一個 token，
 * 結果是「白名單非空、但誰都不 match」——所有下線一律 401，log 只說「不在白名單
 * 裡」，從症狀追回原因要繞很遠。
 *
 * 驗三件事：
 *
 *   1. 兩種分隔符（半形／全形）都認，結果都是同一份清單
 *   2. 留空的 `scopes`（門還開著）在存檔時就擋下來 —— 那等於每個下線都進不來
 *   3. 收斂後的值真的讓 `authorize()` 放行 / 拒絕該放行 / 拒絕的對象
 */
import { describe, expect, test } from "bun:test";
import cube from "./index.ts";
import type { CubeContext, CubeSettingContext } from "@aicubes/cube-sdk";

/** `create()` 的環境。 */
function createCtx(config: Record<string, unknown>): CubeContext {
  return { id: "official.downstream.basic", config, secrets: {}, log: () => {} };
}

/** `loadSetting()`／`saveSetting()` 的環境（平台只給這三個欄位）。 */
function settingCtx(): CubeSettingContext {
  return { id: "official.downstream.basic", version: "1.2.0", log: () => {} };
}

/** 跑一次存檔，回傳錯誤訊息清單（成功時回空陣列）。 */
function saveErrors(values: Record<string, unknown>): string[] {
  const result = cube.saveSetting(values, settingCtx());
  return result.ok === false ? (result.errors ?? []).map((error) => error.message) : [];
}

/** 一個已經驗明正身的下線。 */
function peer(id: string, scopes: string[] = ["marketplace:read", "marketplace:write"]) {
  return { id, label: `標籤 ${id}`, scopes };
}

describe("loadSetting()：設定頁看到的兩份清單", () => {
  test("全形逗號、頓號、分號、換行都收成半形逗號（頁面與資料庫只有一種寫法）", () => {
    const flat = cube.loadSetting(
      { data: { allow: "台北機房，hq-02、b;c\nd" }, secrets: {} },
      { id: "official.downstream.basic", version: "1.2.0", log: () => {} },
    );
    expect(flat.allow).toBe("台北機房,hq-02,b,c,d");
  });

  test("舊資料是陣列：變成逗號分隔的字串（文字框才畫得出來）", () => {
    const flat = cube.loadSetting(
      { data: { scopes: ["marketplace:read", "marketplace:write"] }, secrets: {} },
      { id: "official.downstream.basic", version: "1.2.0", log: () => {} },
    );
    expect(flat.scopes).toBe("marketplace:read,marketplace:write");
  });

  test("重複的項目去重、空白去掉", () => {
    const flat = cube.loadSetting(
      { data: { allow: " a , a ,  b " }, secrets: {} },
      { id: "official.downstream.basic", version: "1.2.0", log: () => {} },
    );
    expect(flat.allow).toBe("a,b");
  });

  test("enabled 沒設定時視為 true", () => {
    const flat = cube.loadSetting(
      { data: {}, secrets: {} },
      { id: "official.downstream.basic", version: "1.2.0", log: () => {} },
    );
    expect(flat.enabled).toBe(true);
  });
});

describe("saveSetting()：存檔時就把「看起來能開、其實誰都進不來」擋下來", () => {
  test("正常存檔：兩份清單收斂成半形逗號", () => {
    const result = cube.saveSetting({ enabled: true, allow: "台北機房，hq-02", scopes: "marketplace:read" }, settingCtx());
    expect(result.ok).toBe(true);
    expect(result.data).toEqual({ enabled: true, allow: "台北機房,hq-02", scopes: "marketplace:read" });
  });

  test("門開著卻沒有範圍：擋下來並指向開關（不是讓每個下線 401）", () => {
    const errors = saveErrors({ enabled: true, scopes: "" });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("開關");
  });

  test("門關著、沒有範圍：合法（關門本來就不需要範圍）", () => {
    expect(saveErrors({ enabled: false, scopes: "" })).toEqual([]);
  });

  test("清單用空白分隔（沒有逗號）：擋下來並說要用逗號", () => {
    const errors = saveErrors({ enabled: true, allow: "台北機房 hq-02", scopes: "marketplace:read" });
    expect(errors[0]).toContain("逗號");
  });

  test("範圍那一格貼成網址：擋下來", () => {
    const errors = saveErrors({ enabled: true, scopes: "https://example.com/scopes" });
    expect(errors[0]).toContain("網址");
  });

  test("多個問題一次列完", () => {
    const errors = saveErrors({ enabled: true, allow: "a b", scopes: "" });
    expect(errors).toHaveLength(2);
  });

  test("範圍名稱本身不列白名單（平台多一種範圍不該被這顆 cube 擋）", () => {
    expect(saveErrors({ enabled: true, scopes: "some.future:scope" })).toEqual([]);
  });
});

describe("round trip：存檔 → create() 真的照這份政策放行", () => {
  test("半形與全形逗號寫的白名單都放行同一台", async () => {
    for (const allow of ["台北機房,hq-02", "台北機房，hq-02"]) {
      const saved = cube.saveSetting({ enabled: true, allow, scopes: "marketplace:read" }, settingCtx());
      const instance = await cube.create(createCtx(saved.data as Record<string, unknown>));
      const grant = await (instance as { authorize(p: unknown): Promise<{ peerId: string } | null> }).authorize(
        peer("hq-02"),
      );
      expect(grant?.peerId).toBe("hq-02");
    }
  });

  test("不在白名單裡的下線被拒絕", async () => {
    const saved = cube.saveSetting({ enabled: true, allow: "台北機房", scopes: "marketplace:read" }, settingCtx());
    const instance = await cube.create(createCtx(saved.data as Record<string, unknown>));
    expect(
      await (instance as { authorize(p: unknown): Promise<unknown> }).authorize(peer("hq-99")),
    ).toBeNull();
  });

  test("空白＝名冊上全部放行", async () => {
    const saved = cube.saveSetting({ enabled: true, allow: "", scopes: "marketplace:read" }, settingCtx());
    const instance = await cube.create(createCtx(saved.data as Record<string, unknown>));
    const granted = (await (instance as { authorize(p: unknown): Promise<{ scopes: string[] } | null> }).authorize(
      peer("任何一台"),
    )) as { scopes: string[] } | null;
    expect(granted?.scopes).toEqual(["marketplace:read"]);
  });

  test("舊資料（全形逗號、沒經過存檔）在執行時也認得出來", async () => {
    const instance = await cube.create(
      createCtx({ enabled: true, allow: "台北機房，hq-02", scopes: "marketplace:read" }),
    );
    expect(
      await (instance as { authorize(p: unknown): Promise<{ peerId: string } | null> }).authorize(peer("hq-02")),
    ).not.toBeNull();
  });
});
