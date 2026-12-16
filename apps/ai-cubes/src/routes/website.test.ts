/**
 * 公開網站路由裡跟語言有關的那一支：`POST /locale`。
 *
 * 語言本身怎麼協商由 `i18n.test.ts` 與 `packages/shared/src/locale.test.ts` 釘住；
 * 這裡只驗證「選了語言 → 寫 cookie → 導回原頁」與「不認得的語言不寫」。
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { openStore } from "@aicubes/kernel";
import type { PlatformStore } from "@aicubes/kernel";
import type { AppConfig, Deps } from "../config";
import type { AppEnv } from "../middleware/session";
import { loadPlatformSettings, resetPlatformSettingsForTests } from "../services/platform-settings";
import { testDeps } from "../services/test-support";
import { websiteRoutes } from "./website";

describe("POST /locale", () => {
  let store: PlatformStore;
  let app: Hono<AppEnv>;

  beforeAll(async () => {
    store = await openStore(":memory:");
    await loadPlatformSettings(store);
    const deps: Deps = testDeps(store, {
      publicUrl: "http://localhost:7000",
    } as unknown as AppConfig);
    app = new Hono<AppEnv>();
    app.route("/", websiteRoutes(deps));
  });

  afterAll(async () => {
    await store.close();
    resetPlatformSettingsForTests();
  });

  function post(locale: string, referer?: string) {
    return app.request("/locale", {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        ...(referer ? { referer } : {}),
      },
      body: new URLSearchParams({ locale }).toString(),
    });
  }

  test("寫下一年期的 cf_locale，導回來源頁（只取 path＋query）", async () => {
    const res = await post("en", "http://localhost:7000/admin/settings?tab=site");
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/admin/settings?tab=site");
    const cookie = res.headers.get("set-cookie") ?? "";
    expect(cookie).toContain("cf_locale=en");
    expect(cookie).toContain("Max-Age=31536000");
    expect(cookie).toContain("Path=/");
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Lax");
  });

  test("簡體中文也可以；參考頁的 host 不會被帶進 Location", async () => {
    const res = await post("zh-Hans", "https://evil.example/phish?x=1");
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/phish?x=1");
    expect(res.headers.get("set-cookie") ?? "").toContain("cf_locale=zh-Hans");
  });

  test("不在可用清單的語言不寫 cookie，但還是回原頁", async () => {
    const res = await post("ja", "http://localhost:7000/overview");
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/overview");
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  test("沒有 Referer 就回首頁", async () => {
    const res = await post("en");
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/");
  });

  test("Referer 的 path 是 protocol-relative 時導回首頁（不能開放轉址）", async () => {
    const res = await post("en", "http://localhost:7000//evil.example/x");
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/");
  });
});
