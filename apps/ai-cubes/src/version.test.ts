/**
 * 產品版本號（畫面上的 `v0.1.0`）的守門員。
 *
 * 對外只有這一個號；規劃書版號（平台 v8.73／應用層 v2.11.x）是另一回事。
 * 這裡釘住兩件事：
 * 1. 顯示的號從哪裡來 —— 容器的 `AICUBES_VERSION`（映像 tag）優先，沒有才用
 *    根 `package.json` 的 `version`；
 * 2. 四處的號必須一致 —— 根與各 workspace 的 `package.json`、`.env.example`、
 *    `docker-compose.yml` 的預設、README 的設定表。改一個沒改其他就紅。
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

  test(".env.example 與 docker-compose 的預設也是同一個號", () => {
    expect(read(".env.example")).toContain(`AICUBES_VERSION=${VERSION}`);
    const composeDefaults = [...read("docker-compose.yml").matchAll(/AICUBES_VERSION:-([0-9][^\s}]*)/g)];
    // 至少「映像 tag」與「傳進容器的 environment」兩處，都用同一個預設。
    expect(composeDefaults.length).toBeGreaterThanOrEqual(2);
    for (const match of composeDefaults) expect(match[1]).toBe(VERSION);
    // 傳進容器的那一行少了，首頁就會退回 package.json 的號（見下方顯示測試）。
    expect(read("docker-compose.yml")).toMatch(/environment:[\s\S]*AICUBES_VERSION:\s*\$\{AICUBES_VERSION:-/);
    // README 的設定表也寫著同一個號。
    expect(read("README.md")).toContain(`| \`AICUBES_VERSION\` | \`${VERSION}\` |`);
  });

  test("首頁看得到版本（徽章與頁尾）", () => {
    const html = landingPage();
    expect(html).toContain(`data-app-version>v${VERSION}<`);
    expect(html).toContain(`· <span class="font-mono">v${VERSION}</span>`);
  });

  test("登入後的頁尾也看得到版本", () => {
    const html = layout({ title: "Overview", user: null, content: "" });
    expect(html).toContain(`· <span class="font-mono">v${VERSION}</span>`);
  });
});
