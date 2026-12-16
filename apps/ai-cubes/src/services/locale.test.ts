/**
 * 語言插槽的執行期（`services/locale.ts`）——**用真的官方 Cube 綁起來測**。
 *
 * 這一支守的是使用者定案的四句話（2026-12-08）：
 *
 * 1. 有語言插槽 → 有 API 可以讀預設語言／支援清單、設定預設、增加／移除語言；
 * 2. 沒安裝插槽 → 沒有相關 API；
 * 3. 沒綁定 Cube → API 調用會失敗；
 * 4. 綁定 Cube → API 調用會得到對應的結果。
 *
 * 所以它不 mock `loadSlotCube()`：真的把 `cubes/official/locale-basic` 安裝進
 * 資源庫、真的綁定，再從 `services/locale.ts` 呼叫。假的替身會讓「插槽定義的
 * 能力名稱」與「Cube 的 provides」各寫各的也能過，那正是這條契約最容易壞的地方。
 *
 * 另外驗快照的行為：沒有綁定時回到內建三語（不是留著上次的值），有綁定時
 * 跟著 Cube 的回應走，而 Cube 拒絕的變更不會動到快照。
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  deriveSubkey,
  ensureDirs,
  getMasterKey,
  installSlot,
  openStore,
  resolvePaths,
  setBinding,
} from "@aicubes/kernel";
import type { PlatformStore } from "@aicubes/kernel";
import { installCubeFromDir } from "@aicubes/cube-loader";
import type { AppConfig, Deps } from "../config";
import slotResource from "../../../../cubes/resources/official/slot.locale.json";
import { allUiKeys } from "../i18n";
import { ensureSystemInstallation } from "./bootstrap";
import { clearTranslationCache } from "./google-translate";
import {
  changeLocale,
  LocaleUnavailableError,
  localeSlotStatus,
  readLocaleFromSlot,
  refreshLocaleFromSlot,
} from "./locale";
import {
  currentPlatformSettings,
  loadPlatformSettings,
  resetPlatformSettingsForTests,
  saveLocaleSettings,
} from "./platform-settings";
import { seedOwner, testDeps } from "./test-support";
import { clearTranslationMemo } from "./translation";
import {
  configureUiTranslationRuntime,
  flushUiTranslationQueueForTests,
  resetUiTranslationRuntimeForTests,
} from "./ui-translation-runtime";
import {
  getAutoUiTranslation,
  isUiLocalePrewarmed,
  saveAutoUiTranslations,
} from "./ui-translations";

const PROJECT_ROOT = join(import.meta.dir, "../../../..");
const CUBE_DIR = join(PROJECT_ROOT, "cubes", "official", "locale-basic");

describe("語言插槽", () => {
  let root: string;
  let store: PlatformStore;
  let deps: Deps;
  let paths: ReturnType<typeof resolvePaths>;

  beforeEach(async () => {
    resetPlatformSettingsForTests();
    root = mkdtempSync(join(tmpdir(), "aicubes-locale-"));
    paths = resolvePaths(root);
    ensureDirs(paths);
    const masterKey = getMasterKey(paths.masterKeyFile);
    store = await openStore(paths.systemDb);
    deps = testDeps(store, {
      port: 0,
      hostname: "127.0.0.1",
      publicUrl: "http://localhost:7000",
      internalPort: 0,
      nodeId: "test",
      paths,
      masterKey,
      apiKeyPepper: deriveSubkey(masterKey, "api-key-pepper"),
      masterKeyFile: paths.masterKeyFile,
    } as AppConfig);
    await loadPlatformSettings(store);
    await seedOwner(store);
    // 插槽定義：跟貨架上的資源檔同一份（能力名稱、cube type 都在裡面）。
    await installSlot(store, {
      resourceId: slotResource.id,
      version: slotResource.version,
      definition: slotResource.payload as never,
    });
  });

  afterEach(async () => {
    await store.close();
    rmSync(root, { recursive: true, force: true });
  });

  /** 把官方語言 Cube 裝進資源庫、建安裝、綁到 `locale` 插槽。 */
  async function bindOfficialCube(): Promise<void> {
    const version = await installCubeFromDir(store, paths, CUBE_DIR, { status: "published" });
    const installationId = await ensureSystemInstallation(deps, version, {});
    await setBinding(store, { slot: "locale", installationId, bindingMode: "bound" });
  }

  describe("沒綁定時：語言 API 呼叫失敗", () => {
    test("讀設定與改設定都會失敗，而且訊息說得出是「沒綁定」", async () => {
      const status = await localeSlotStatus(deps);
      expect(status).toEqual({ installed: true, bound: false, cube: null });

      await expect(readLocaleFromSlot(deps)).rejects.toBeInstanceOf(LocaleUnavailableError);
      await expect(readLocaleFromSlot(deps)).rejects.toThrow("沒有綁定語言插槽");
      await expect(changeLocale(deps, "addLocale", "en")).rejects.toThrow("沒有綁定語言插槽");
      // 快照沒有被任何一次失敗的呼叫動到。
      expect(currentPlatformSettings().defaultLocale).toBe("zh-Hant");
      expect(currentPlatformSettings().supportedLocales).toEqual(["zh-Hant", "en", "zh-Hans"]);
    });

    test("插槽定義不在時，訊息指向「沒安裝」而不是「沒綁定」", async () => {
      await store.run("DELETE FROM slots WHERE `key` = 'locale'");
      const status = await localeSlotStatus(deps);
      expect(status).toEqual({ installed: false, bound: false, cube: null });
      await expect(changeLocale(deps, "setDefault", "en")).rejects.toThrow("沒有安裝語言插槽");
    });

    test("開機刷新：沒綁定就把快照清回內建三語（不再端著上一個語言）", async () => {
      await saveLocaleSettings(store, { defaultLocale: "en", supportedLocales: ["en", "ja"] });
      await refreshLocaleFromSlot(deps);
      expect(currentPlatformSettings().defaultLocale).toBe("zh-Hant");
      expect(currentPlatformSettings().supportedLocales).toEqual(["zh-Hant", "en", "zh-Hans"]);
    });
  });

  describe("綁定之後", () => {
    beforeEach(async () => {
      await bindOfficialCube();
      await refreshLocaleFromSlot(deps);
    });

    test("狀態與讀取：預設 zh-Hant、支援清單是內建三語", async () => {
      const status = await localeSlotStatus(deps);
      expect(status.bound).toBe(true);
      expect(status.cube).toBe("official.locale.basic@1.1.0");
      await expect(readLocaleFromSlot(deps)).resolves.toEqual({
        default: "zh-Hant",
        supported: ["zh-Hant", "en", "zh-Hans"],
      });
    });

    test("新增語言：Cube 回完整的設定，平台快照跟著換", async () => {
      const config = await changeLocale(deps, "addLocale", "ja");
      expect(config).toEqual({
        default: "zh-Hant",
        supported: ["zh-Hant", "en", "zh-Hans", "ja"],
      });
      expect(currentPlatformSettings().defaultLocale).toBe("zh-Hant");
      expect(currentPlatformSettings().supportedLocales).toEqual([
        "zh-Hant",
        "en",
        "zh-Hans",
        "ja",
      ]);
      // 重複新增不是錯誤（按兩次「新增」不該跳紅字）。
      await changeLocale(deps, "addLocale", "JA");
      expect((await readLocaleFromSlot(deps)).supported).toEqual([
        "zh-Hant",
        "en",
        "zh-Hans",
        "ja",
      ]);
    });

    test("新增語言會排入一次性預熱：只補當時缺的 key，完成後留下記號", async () => {
      const originalFetch = globalThis.fetch;
      let calls = 0;
      globalThis.fetch = (async (input: string | URL | Request) => {
        const url = new URL(String(input));
        const text = url.searchParams.get("q") ?? "";
        calls++;
        return {
          ok: true,
          status: 200,
          json: async () => [[[`${text}→ja`, text]], null, "zh-TW"],
        } as unknown as Response;
      }) as unknown as typeof fetch;
      resetUiTranslationRuntimeForTests();
      clearTranslationCache();
      clearTranslationMemo();
      configureUiTranslationRuntime(deps);
      try {
        // 先把幾乎全部 key 當成已補過，只留「擁有者」讓預熱真的打一次翻譯。
        const seeded: Record<string, string> = {};
        for (const key of allUiKeys()) {
          if (key !== "擁有者") seeded[key] = `${key}→seed`;
        }
        saveAutoUiTranslations("ja", seeded);

        await changeLocale(deps, "addLocale", "ja");
        expect(isUiLocalePrewarmed("ja")).toBe(false);
        await flushUiTranslationQueueForTests();
        expect(calls).toBe(1);
        expect(getAutoUiTranslation("ja", "擁有者")).toBe("擁有者→ja");
        expect(isUiLocalePrewarmed("ja")).toBe(true);
      } finally {
        resetUiTranslationRuntimeForTests();
        clearTranslationCache();
        clearTranslationMemo();
        globalThis.fetch = originalFetch;
      }
    });

    test("語言碼會收斂：zh_hant 這種寫法不會變成第二個語言", async () => {
      const config = await changeLocale(deps, "addLocale", "JA_jp");
      expect(config.supported).toEqual(["zh-Hant", "en", "zh-Hans", "ja-JP"]);
    });

    test("設定預設：一定要先在支援清單裡", async () => {
      await changeLocale(deps, "addLocale", "en");
      const config = await changeLocale(deps, "setDefault", "en");
      expect(config.default).toBe("en");
      expect(currentPlatformSettings().defaultLocale).toBe("en");
      // 不在清單裡的語言不能直接當預設 —— 否則「預設一定在清單裡」就破了。
      await expect(changeLocale(deps, "setDefault", "ja")).rejects.toThrow("不在支援清單裡");
      expect(currentPlatformSettings().defaultLocale).toBe("en");
    });

    test("移除語言：不能移除預設，移除後快照更新", async () => {
      await changeLocale(deps, "addLocale", "ja");
      const config = await changeLocale(deps, "removeLocale", "ja");
      expect(config.supported).toEqual(["zh-Hant", "en", "zh-Hans"]);
      expect(currentPlatformSettings().supportedLocales).toEqual(["zh-Hant", "en", "zh-Hans"]);
      await expect(changeLocale(deps, "removeLocale", "zh-Hant")).rejects.toThrow("預設語言");
      expect(currentPlatformSettings().supportedLocales).toEqual(["zh-Hant", "en", "zh-Hans"]);
    });

    test("開機刷新：有綁定就問 Cube，把快照拉回來（外部亂改快照也沒用）", async () => {
      await saveLocaleSettings(store, { defaultLocale: "de", supportedLocales: ["de"] });
      await refreshLocaleFromSlot(deps);
      expect(currentPlatformSettings().defaultLocale).toBe("zh-Hant");
      expect(currentPlatformSettings().supportedLocales).toEqual(["zh-Hant", "en", "zh-Hans"]);
    });

    test("Cube 的狀態是持久的：換一個實例（下一次載入）還讀得到", async () => {
      await changeLocale(deps, "addLocale", "ja");
      const again = await readLocaleFromSlot(deps);
      expect(again.supported).toEqual(["zh-Hant", "en", "zh-Hans", "ja"]);
    });

    test("Cube 的設定檔壞掉時回到內建值，不會讓讀取失敗（平台照常起得來）", async () => {
      mkdirSync(join(root, "data", "locale"), { recursive: true });
      writeFileSync(join(root, "data", "locale", "config.json"), "{ not json", "utf8");
      await expect(readLocaleFromSlot(deps)).resolves.toEqual({
        default: "zh-Hant",
        supported: ["zh-Hant", "en", "zh-Hans"],
      });
    });
  });
});
