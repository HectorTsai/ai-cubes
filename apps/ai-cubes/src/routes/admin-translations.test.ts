/**
 * 系統設定「翻譯」分頁的 HTTP 介面（v2.11.26）。
 *
 * 後台人工覆寫只寫 `data/locales/overrides/<locale>.json`；這組測試走真的
 * `adminRoutes`，確保「儲存 / 重設 / 不合法輸入」都不會碰到出廠 JSON 或自動
 * 補丁，也不可能把 placeholder 弄丟。
 */
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { ensureDirs, openStore, resolvePaths } from "@aicubes/kernel";
import type { PlatformStore } from "@aicubes/kernel";
import type { SessionUser } from "@aicubes/shared";
import type { AppConfig, Deps } from "../config";
import type { AppEnv } from "../middleware/session";
import {
  currentPlatformSettings,
  loadPlatformSettings,
  resetPlatformSettingsForTests,
  savePlatformSettings,
} from "../services/platform-settings";
import {
  configureUiTranslationStore,
  getManualUiTranslation,
  removeManualUiTranslation,
  resetUiTranslationStoreForTests,
  saveAutoUiTranslations,
} from "../services/ui-translations";
import { adminRoutes } from "./admin";
import { testDeps } from "../services/test-support";

const USER: SessionUser = {
  id: "usr_translation_test",
  email: "translation@example.com",
  displayName: "翻譯管理測試",
  role: "owner",
  status: "active",
};

describe("介面翻譯的手動覆寫", () => {
  let root: string;
  let store: PlatformStore;
  let deps: Deps;
  let app: Hono<AppEnv>;

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "aicubes-admin-translations-"));
    const paths = resolvePaths(root);
    ensureDirs(paths);
    store = await openStore(paths.systemDb);
    deps = testDeps(store, {
      port: 0,
      hostname: "127.0.0.1",
      publicUrl: "http://localhost:7000",
      internalPort: 0,
      nodeId: "test",
      paths,
      assetsRoot: join(import.meta.dir, "../../../.."),
      masterKey: Buffer.alloc(32),
      apiKeyPepper: Buffer.alloc(32),
      masterKeyFile: paths.masterKeyFile,
    } as AppConfig);
    resetPlatformSettingsForTests();
    await loadPlatformSettings(store);
    await savePlatformSettings(store, {
      ...currentPlatformSettings(),
      supportedLocales: ["zh-Hant", "en", "zh-Hans", "ja"],
    });
    configureUiTranslationStore(paths.dataDir);
    saveAutoUiTranslations("ja", { 總覽: "自動の概要" });
    app = new Hono<AppEnv>();
    app.use("*", async (c, next) => {
      c.set("user", USER);
      await next();
    });
    app.route("/", adminRoutes(deps));
  });

  afterAll(async () => {
    resetUiTranslationStoreForTests();
    resetPlatformSettingsForTests();
    await store?.close();
    if (root) rmSync(root, { recursive: true, force: true });
  });

  function post(fields: Record<string, string>) {
    return app.request("/admin/settings/translations", {
      method: "POST",
      body: new URLSearchParams(fields),
    });
  }

  test("GET 分頁看得到語言、搜尋列與目前來源", async () => {
    const res = await app.request("/admin/settings?tab=translations&locale=ja");
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("翻譯");
    expect(html).toContain("目標語言");
    expect(html).toContain("搜尋");
    expect(html).toContain("日本語");
    expect(html).toContain("缺少");

    // 清單分頁；用搜尋把要看的那幾條撈進來。
    const auto = await app.request(
      "/admin/settings?tab=translations&locale=ja&q=" + encodeURIComponent("自動の概要"),
    );
    expect(await auto.text()).toContain("自動");
    const owner = await app.request(
      "/admin/settings?tab=translations&locale=ja&q=" + encodeURIComponent("擁有者"),
    );
    expect(await owner.text()).toContain("擁有者");
  });

  test("儲存人工覆寫：寫進 overrides、導回同一語言", async () => {
    const res = await post({
      action: "save",
      locale: "ja",
      key: "擁有者",
      text: "手動のオーナー",
      q: "",
      status: "all",
      page: "1",
    });
    expect(res.status).toBe(302);
    const location = res.headers.get("location") ?? "";
    expect(location).toContain("tab=translations");
    expect(location).toContain("locale=ja");
    expect(decodeURIComponent(location)).toContain("ok=");
    expect(getManualUiTranslation("ja", "擁有者")).toBe("手動のオーナー");
    const file = join(root, "data", "locales", "overrides", "ja.json");
    expect(existsSync(file)).toBe(true);

    const view = await app.request("/admin/settings?tab=translations&locale=ja&edit=" + encodeURIComponent("擁有者"));
    const html = await view.text();
    expect(html).toContain("手動のオーナー");
    expect(html).toContain("要重設這筆人工覆寫嗎？");
    expect(html).toContain('value="reset"');
  });

  test("重設會拿掉人工覆寫，回到自動值", async () => {
    const res = await post({
      action: "reset",
      locale: "ja",
      key: "擁有者",
      q: "",
      status: "all",
      page: "1",
    });
    expect(res.status).toBe(302);
    expect(decodeURIComponent(res.headers.get("location") ?? "")).toContain("ok=");
    expect(getManualUiTranslation("ja", "擁有者")).toBeUndefined();
  });

  test("空字串是合法譯文，會原樣存下來", async () => {
    const res = await post({
      action: "save",
      locale: "ja",
      key: "擁有者",
      text: "",
      q: "",
      status: "all",
      page: "1",
    });
    expect(res.status).toBe(302);
    expect(decodeURIComponent(res.headers.get("location") ?? "")).toContain("ok=");
    expect(getManualUiTranslation("ja", "擁有者")).toBe("");
    removeManualUiTranslation("ja", "擁有者");
  });

  test("placeholder 不見了就拒收", async () => {
    const res = await post({
      action: "save",
      locale: "ja",
      key: "刪除 {name}？此動作無法復原。",
      text: "削除",
      q: "",
      status: "all",
      page: "1",
    });
    expect(res.status).toBe(302);
    expect(decodeURIComponent(res.headers.get("location") ?? "")).toContain("error=");
    expect(getManualUiTranslation("ja", "刪除 {name}？此動作無法復原。")).toBeUndefined();
  });

  test("不認得的語言或 key 都不寫", async () => {
    const badLocale = await post({
      action: "save",
      locale: "xx",
      key: "擁有者",
      text: "所有者",
      q: "",
      status: "all",
      page: "1",
    });
    expect(decodeURIComponent(badLocale.headers.get("location") ?? "")).toContain("error=");
    const badKey = await post({
      action: "save",
      locale: "ja",
      key: "這個 key 不在字典裡",
      text: "x",
      q: "",
      status: "all",
      page: "1",
    });
    expect(decodeURIComponent(badKey.headers.get("location") ?? "")).toContain("error=");
    expect(getManualUiTranslation("ja", "擁有者")).toBeUndefined();
  });
});
