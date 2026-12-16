/**
 * 產品版本號（畫面上的 `v0.1.0`）的守門員。
 *
 * 對外只有這一個號；規劃書版號（平台 v8.73／應用層 v2.11.x）是另一回事。
 * 這裡釘住兩件事：
 * 1. 顯示的號從哪裡來 —— 容器的 `AICUBES_VERSION`（映像 tag）優先，沒有才用
 *    根 `package.json` 的 `version`；
 * 2. 四處的號必須一致 —— 根與各 workspace 的 `package.json`、`.env.example`、
 *    兩個 compose 檔（原始碼 build 與 GHCR 現成映像）的預設、README 的設定表。
 *    改一個沒改其他就紅。
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { layout } from "./views/layout";
import { landingPage } from "./views/public";
import { appVersion, versionLabel } from "./version";

const ROOT = join(import.meta.dir, "../../..");
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");
const readJson = (rel: string) => JSON.parse(read(rel)) as { version?: string };

const VERSION = String(readJson("package.json").version);

/** 首頁與頁尾讀 `process.env.AICUBES_VERSION`，而 `bun test` 會自動吃本機 `.env`
 *  （本機開發把它設成 `0.1.0-dev`）。要驗「原始碼的版號」就把這個變數釘住，
 *  不然測試結果會跟著每個人的 `.env` 跑。 */
function withVersionEnv<T>(value: string, fn: () => T): T {
  const before = process.env.AICUBES_VERSION;
  process.env.AICUBES_VERSION = value;
  try {
    return fn();
  } finally {
    if (before === undefined) delete process.env.AICUBES_VERSION;
    else process.env.AICUBES_VERSION = before;
  }
}

describe("產品版本", () => {
  test("沒設 AICUBES_VERSION 就用根 package.json 的 version", () => {
    expect(appVersion({})).toBe(VERSION);
    expect(appVersion({ AICUBES_VERSION: "   " })).toBe(VERSION);
  });

  test("容器的 AICUBES_VERSION 優先：顯示的就是實際部署的映像 tag", () => {
    expect(appVersion({ AICUBES_VERSION: "9.9.9" })).toBe("9.9.9");
    expect(appVersion({ AICUBES_VERSION: " 9.9.9 " })).toBe("9.9.9");
    expect(versionLabel({ AICUBES_VERSION: "9.9.9" })).toBe("v9.9.9");
  });

  test("畫面上統一寫成 v0.1.0", () => {
    expect(versionLabel({})).toBe(`v${VERSION}`);
    expect(VERSION).toMatch(/^\d+\.\d+\.\d+$/);
  });

  test("所有 workspace 的 package.json 都是同一個號", () => {
    const manifests = ["package.json", "apps/ai-cubes/package.json"];
    for (const name of readdirSync(join(ROOT, "packages"))) {
      const dir = join(ROOT, "packages", name);
      if (statSync(join(dir, "package.json")).isFile()) manifests.push(`packages/${name}/package.json`);
    }
    expect(manifests.length).toBeGreaterThan(2);
    for (const manifest of manifests) {
      expect({ manifest, version: readJson(manifest).version }).toEqual({ manifest, version: VERSION });
    }
  });

  test(".env.example 與兩個 compose 檔的預設也是同一個號", () => {
    expect(read(".env.example")).toContain(`AICUBES_VERSION=${VERSION}`);
    for (const file of ["docker-compose.yml", "docker-compose.ghcr.yml"]) {
      const text = read(file);
      const composeDefaults = [...text.matchAll(/AICUBES_VERSION:-([0-9][^\s}]*)/g)];
      // 剛好兩處：「映像 tag」與「傳進容器的 environment」，都用同一個預設。
      expect({ file, count: composeDefaults.length }).toEqual({ file, count: 2 });
      for (const match of composeDefaults) expect({ file, tag: match[1] }).toEqual({ file, tag: VERSION });
      // 傳進容器的那一行少了，首頁就會退回 package.json 的號（見下方顯示測試）。
      expect(text).toMatch(/environment:[\s\S]*AICUBES_VERSION:\s*\$\{AICUBES_VERSION:-/);
    }
    // 現成映像那條路徑要真的指向 GHCR 的映像，而且不能順手把 build: 帶進來
    // （有 build: 的 compose 檔在只有 compose 檔、沒有原始碼的機器上會失敗）。
    const imageCompose = read("docker-compose.ghcr.yml");
    expect(imageCompose).toContain("ghcr.io/hectortsai/ai-cubes:${AICUBES_VERSION:-");
    expect(imageCompose).not.toMatch(/^\s*build:/m);
    // README 的設定表也寫著同一個號。
    expect(read("README.md")).toContain(`| \`AICUBES_VERSION\` | \`${VERSION}\` |`);
  });

  test("首頁看得到版本（徽章與頁尾）", () => {
    const html = withVersionEnv(VERSION, () => landingPage());
    expect(html).toContain(`data-app-version>v${VERSION}<`);
    expect(html).toContain(`· <span class="font-mono">v${VERSION}</span>`);
  });

  test("登入後的頁尾也看得到版本", () => {
    const html = withVersionEnv(VERSION, () => layout({ title: "Overview", user: null, content: "" }));
    expect(html).toContain(`· <span class="font-mono">v${VERSION}</span>`);
  });
});
