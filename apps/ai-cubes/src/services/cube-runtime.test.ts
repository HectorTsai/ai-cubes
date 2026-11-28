/**
 * `services/cube-runtime.ts`：cube 的 `loadSetting()` / `saveSetting()`。
 *
 * 這裡驗的是**契約**，不是實作細節：
 *
 * - 沒實作那兩個方法時，行為等於「資料庫兩包直接合併／按 schema 的 `writeOnly` 拆」
 *   —— 既有 15 顆官方 cube 就是靠這條路繼續跑。
 * - `loadSetting()` 是唯一決定「cube 看到什麼形狀」的地方，而且壞掉要能退回原值
 *   （它跑在每一條執行請求前面）。
 * - 金鑰的判定是 `writeOnly` ∪ 資料庫 `secrets` 表的名字：平台自己也會往那裡寫值
 *   （`UPLINE_TOKEN` 不是任何一個 schema 欄位），那些值不能跑進 `ctx.config`。
 * - `saveSetting()` 拒絕＝整份不寫；它把金鑰塞進 `data`＝搬到加密那一包，不是擋下來。
 *
 * 用真的檔案（暫存目錄裡的一顆假 cube），因為風險就在「路徑怎麼拼、模組怎麼載、
 * 逾時怎麼收」—— 全部 mock 掉就什麼都沒驗到。
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { encryptSecret, ensureDirs, getMasterKey, openStore, resolvePaths, upsertInstallationSecret } from "@aicubes/kernel";
import type { InstallationView, PlatformStore } from "@aicubes/kernel";
import type { AppConfig, Deps } from "../config";
import {
  composedSettingValues,
  displayValuesOf,
  resolveCubeRuntime,
  runCubeSaveSetting,
} from "./cube-runtime";
import { testDeps } from "./test-support";
import type { ConfigSchemaDoc } from "@aicubes/cube-loader";

const ENTRY = "dist/index.js";

const SCHEMA = {
  title: "Stub 設定",
  properties: {
    baseUrl: { type: "string" },
    model: { type: "string" },
    apiKey: { type: "string", writeOnly: true },
  },
  required: ["baseUrl"],
};

function writeCube(cubesDir: string, body: string, options: { schema?: boolean } = {}): void {
  const dir = join(cubesDir, "test.stub", "1.0.0");
  mkdirSync(join(dir, "dist"), { recursive: true });
  writeFileSync(join(dir, "dist", "index.js"), body, "utf8");
  if (options.schema !== false) {
    writeFileSync(join(dir, "config.schema.json"), JSON.stringify(SCHEMA), "utf8");
  }
}

function installation(config: Record<string, unknown> = { baseUrl: "http://x", model: "m" }): InstallationView {
  return {
    id: "inst_stub",
    cubeVersionId: "cv_test_stub_1.0.0",
    config,
    status: "active",
    isolationLevel: "worker",
    version: {
      id: "cv_test_stub_1.0.0",
      cubeId: "test.stub",
      version: "1.0.0",
      type: "db-cube",
      name: "Stub",
      manifest: {
        schemaVersion: "1.0",
        id: "test.stub",
        name: "Stub",
        version: "1.0.0",
        type: "db-cube",
        apiVersion: "^1.0.0",
        runtime: "worker",
        entry: ENTRY,
        configSchema: "config.schema.json",
        defaultConfig: { model: "default-model" },
        limits: { timeoutMs: 5000, maxConcurrency: 1, memoryMb: 32 },
        permissions: [],
        provides: [],
        requires: [],
      },
    } as never,
  } as InstallationView;
}

describe("cube-runtime", () => {
  let root: string;
  let cubesDir: string;
  let store: PlatformStore;
  let deps: Deps;

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), "aicubes-cube-runtime-"));
    const paths = resolvePaths(root);
    ensureDirs(paths);
    cubesDir = paths.cubesDir;
    store = await openStore(paths.systemDb);
    deps = testDeps(store, { paths, masterKey: getMasterKey(paths.masterKeyFile) } as unknown as AppConfig);
  });

  afterEach(async () => {
    await store.close();
    rmSync(root, { recursive: true, force: true });
  });

  test("沒有 loadSetting：兩包直接合併，金鑰留在 secrets", async () => {
    writeCube(cubesDir, "export default { create() {} };");
    await upsertInstallationSecret(
      store,
      "inst_stub",
      "apiKey",
      encryptSecret("sk-stored", deps.config.masterKey),
    );
    const runtime = await resolveCubeRuntime(deps, installation());
    expect(runtime.module).not.toBeNull();
    expect(runtime.flat).toMatchObject({ baseUrl: "http://x", model: "m", apiKey: "sk-stored" });
    // 沒存的欄位用 manifest.defaultConfig 補（cube 看到的永遠是完整的資料）。
    expect(runtime.config).toEqual({ baseUrl: "http://x", model: "m" });
    expect(runtime.secrets).toEqual({ apiKey: "sk-stored" });
    expect(runtime.error).toBeNull();
  });

  test("loadSetting 決定 cube 看到的形狀（含改名）", async () => {
    writeCube(
      cubesDir,
      `export default {
        loadSetting(stored) {
          return { ...stored.data, apiKey: stored.secrets.apiKey ?? "", dsn: "built:" + stored.data.baseUrl };
        },
      };`,
    );
    await upsertInstallationSecret(
      store,
      "inst_stub",
      "apiKey",
      encryptSecret("sk-stored", deps.config.masterKey),
    );
    const runtime = await resolveCubeRuntime(deps, installation());
    expect(runtime.flat.dsn).toBe("built:http://x");
    expect(runtime.config.dsn).toBe("built:http://x");
    // `apiKey` 是 schema 的 writeOnly：即使 loadSetting 把它放回攤平的那一包，
    // 也只會出現在 secrets。
    expect(runtime.config.apiKey).toBeUndefined();
    expect(runtime.secrets.apiKey).toBe("sk-stored");
  });

  test("平台自己寫進 secrets 的名字（不是 schema 欄位）仍然算金鑰", async () => {
    writeCube(cubesDir, "export default { create() {} };");
    await upsertInstallationSecret(
      store,
      "inst_stub",
      "UPLINE_TOKEN",
      encryptSecret("tok-1", deps.config.masterKey),
    );
    const runtime = await resolveCubeRuntime(deps, installation());
    expect(runtime.secrets.UPLINE_TOKEN).toBe("tok-1");
    expect(runtime.config.UPLINE_TOKEN).toBeUndefined();
  });

  test("loadSetting 丟例外：退回原值，並留下原因", async () => {
    writeCube(
      cubesDir,
      `export default {
        loadSetting() { throw new Error("壞了"); },
      };`,
    );
    const runtime = await resolveCubeRuntime(deps, installation());
    expect(runtime.flat).toMatchObject({ baseUrl: "http://x", model: "m" });
    expect(runtime.error).toContain("壞了");
  });

  test("入口載入失敗：module 是 null，設定照樣回得去", async () => {
    // 完全不寫檔案：模組載不起來（換版本換壞了、zip 沒解完）。
    const runtime = await resolveCubeRuntime(deps, installation());
    expect(runtime.module).toBeNull();
    expect(runtime.error).toContain("找不到 Cube 的入口檔案");
    expect(runtime.config).toEqual({ baseUrl: "http://x", model: "m" });
  });

  test("沒實作 saveSetting：ok，且不覆寫平台算好的兩包", async () => {
    writeCube(cubesDir, "export default { create() {} };");
    const runtime = await resolveCubeRuntime(deps, installation());
    const outcome = await runCubeSaveSetting(installation(), runtime.module, { baseUrl: "http://y" }, []);
    expect(outcome).toEqual({ ok: true, errors: [] });
    expect(outcome.data).toBeUndefined();
    expect(outcome.secrets).toBeUndefined();
  });

  test("saveSetting 拒絕：整份不寫，錯誤照原文回傳", async () => {
    writeCube(
      cubesDir,
      `export default {
        saveSetting() {
          return { ok: false, errors: [{ key: "baseUrl", message: "連不上" }, "還有一個問題"] };
        },
      };`,
    );
    const runtime = await resolveCubeRuntime(deps, installation());
    const outcome = await runCubeSaveSetting(installation(), runtime.module, {}, []);
    expect(outcome.ok).toBe(false);
    expect(outcome.errors).toEqual(["baseUrl：連不上", "還有一個問題"]);
    expect(outcome.data).toBeUndefined();
  });

  test("saveSetting 把金鑰放進 data：搬到 secrets，不是擋下來", async () => {
    writeCube(
      cubesDir,
      `export default {
        saveSetting(values) {
          return { data: { ...values, apiKey: "sk-typed" }, secrets: {} };
        },
      };`,
    );
    const runtime = await resolveCubeRuntime(deps, installation());
    const outcome = await runCubeSaveSetting(
      installation(),
      runtime.module,
      { baseUrl: "http://z", apiKey: "sk-typed" },
      runtime.secretKeys,
    );
    expect(outcome.ok).toBe(true);
    expect(outcome.data).toEqual({ baseUrl: "http://z" });
    expect(outcome.secrets).toEqual({ apiKey: "sk-typed" });
  });

  test("saveSetting 成功：data 與 secrets 原樣採用", async () => {
    writeCube(
      cubesDir,
      `export default {
        saveSetting(values) {
          return { data: { endpoint: values.baseUrl, model: values.model }, secrets: { apiKey: values.apiKey } };
        },
      };`,
    );
    const runtime = await resolveCubeRuntime(deps, installation());
    const outcome = await runCubeSaveSetting(
      installation(),
      runtime.module,
      { baseUrl: "http://w", model: "m2", apiKey: "sk-2" },
      runtime.secretKeys,
    );
    expect(outcome.data).toEqual({ endpoint: "http://w", model: "m2" });
    expect(outcome.secrets).toEqual({ apiKey: "sk-2" });
  });

  test("displayValuesOf：金鑰不進畫面，只回「有沒有設定過」", () => {
    const displayed = displayValuesOf({
      flat: { baseUrl: "http://x", apiKey: "sk-live", UPLINE_TOKEN: "" },
      secretKeys: ["apiKey", "UPLINE_TOKEN"],
    });
    expect(displayed.values).toEqual({ baseUrl: "http://x" });
    expect(displayed.presentSecrets).toEqual(["apiKey"]);
  });

  test("composedSettingValues：表單狀態＝攤平值 ＋ 這一輪的解析結果", () => {
    const doc = {
      title: "",
      description: "",
      fields: [
        { key: "baseUrl", writeOnly: false, kind: "text" },
        { key: "model", writeOnly: false, kind: "text" },
        { key: "apiKey", writeOnly: true, kind: "password" },
      ],
    } as unknown as ConfigSchemaDoc;
    const composed = composedSettingValues(
      // `flat` 是這顆 cube 解讀後的完整狀態（含已存的 apiKey 與它自己塞的 dsn）。
      { baseUrl: "http://old", model: "m", apiKey: "sk-stored", dsn: "kept" },
      doc,
      // 這一輪：改了 baseUrl、清掉 model（非必填留空）、apiKey 留空不變更。
      { config: { baseUrl: "http://new" }, secrets: {} },
    );
    expect(composed).toEqual({ baseUrl: "http://new", apiKey: "sk-stored", dsn: "kept" });
  });

  test("composedSettingValues：剛貼的金鑰要進得去（不能被「留空不變更」吃掉）", () => {
    const doc = {
      title: "",
      description: "",
      fields: [{ key: "apiKey", writeOnly: true, kind: "password" }],
    } as unknown as ConfigSchemaDoc;
    const composed = composedSettingValues({ apiKey: "sk-old" }, doc, {
      config: {},
      secrets: { apiKey: "sk-new" },
    });
    expect(composed.apiKey).toBe("sk-new");
  });
});
