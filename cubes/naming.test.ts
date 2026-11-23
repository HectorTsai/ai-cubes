/**
 * 官方資源的命名公約（市集商品名稱一致性的守門）。
 *
 * 這一支測試守的是「畫面上那兩行字」：
 *
 *   人工智慧插槽        ← 中文主名 `name`
 *   ai-slot            ← 英文副名 `nameEn`
 *
 * 規則（平台規劃書 §2.1）：
 *
 * - `name`：中文主名，必須含中文、不得再夾 `Cube`／`cube`（插槽更一律以「插槽」
 *   結尾）。專有名詞（OpenAI、MariaDB、ReAct、JSONL）可以保留原文。
 * - `nameEn`：全小寫 kebab-case（減號分隔），並帶角色後綴 —— Cube `-cube`、插槽
 *   `-slot`、Skill `-skill`、Assistant `-assistant`。後綴是「這是什麼」的一部分：
 *   插槽的英文名不該長得像 Cube，否則就又回到「AI Cube 到底是 Cube 還是插槽」。
 * - 兩種名字在整個官方市集裡都必須唯一：兩個商品同名，管理員在選單裡分不出來。
 *
 * 第三方資源不受角色後綴限制（schema 只驗格式，沒填 `nameEn` 就退回 `id`）；
 * 這一支只管 `cubes/official/*` 與 `cubes/resources/official/*`。
 *
 * 另外守「每個官方資源都有自己的圖示」（v7.12）：名稱只解決「叫什麼」，
 * 圖示解決「一眼看出是哪一顆」—— MariaDB 與 SQLite 同為 `db-cube`。
 */

import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  assistantSchema,
  cubeManifestSchema,
  skillSchema,
  slotResourceSchema,
} from "@aicubes/shared";

const CUBES_DIR = join(import.meta.dir, "official");
const RESOURCES_DIR = join(import.meta.dir, "resources", "official");

const KEBAB = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const CJK = /[\u4e00-\u9fff]/;

interface CubeFile {
  dir: string;
  manifest: {
    id: string;
    name: string;
    nameEn?: string;
    description?: string;
    icon?: string;
  };
}

function readCubeFiles(): CubeFile[] {
  return readdirSync(CUBES_DIR)
    .filter((name) => !name.startsWith(".") && statSync(join(CUBES_DIR, name)).isDirectory())
    .filter((name) => {
      try {
        statSync(join(CUBES_DIR, name, "cube.json"));
        return true;
      } catch {
        return false;
      }
    })
    .sort()
    .map((dir) => {
      const raw = JSON.parse(readFileSync(join(CUBES_DIR, dir, "cube.json"), "utf8"));
      return { dir, manifest: raw };
    });
}

interface ResourceFile {
  file: string;
  resource: {
    id: string;
    version: string;
    kind: "slot" | "skill" | "assistant";
    payload: { name: string; nameEn?: string };
  };
}

function readResourceFiles(): ResourceFile[] {
  return readdirSync(RESOURCES_DIR)
    .filter((name) => name.endsWith(".json"))
    .sort()
    .map((file) => ({
      file,
      resource: JSON.parse(readFileSync(join(RESOURCES_DIR, file), "utf8")),
    }));
}

const cubeFiles = readCubeFiles();
const resourceFiles = readResourceFiles();

const slotFiles = resourceFiles.filter((item) => item.resource.kind === "slot");
const skillFiles = resourceFiles.filter((item) => item.resource.kind === "skill");
const assistantFiles = resourceFiles.filter((item) => item.resource.kind === "assistant");

/** 英文副名規則：kebab-case ＋ 角色後綴。 */
function expectNameEn(value: string | undefined, suffix: string, label: string): void {
  expect(value, `${label} 缺少 nameEn（英文副名）`).toBeString();
  const nameEn = value as string;
  expect(KEBAB.test(nameEn), `${label} 的 nameEn「${nameEn}」必須是全小寫 kebab-case`).toBe(true);
  expect(nameEn.endsWith(suffix), `${label} 的 nameEn「${nameEn}」必須以 ${suffix} 結尾`).toBe(true);
  expect(nameEn.includes("cube") && suffix !== "-cube", `${label} 的 nameEn 不該出現 cube`).toBe(
    false,
  );
}

describe("官方 Cube 的命名", () => {
  test("每個 cube.json 都通過 manifest schema", () => {
    for (const { dir, manifest } of cubeFiles) {
      const parsed = cubeManifestSchema.safeParse(manifest);
      expect(parsed.success, `${dir}/cube.json：${parsed.success ? "" : parsed.error.message}`).toBe(
        true,
      );
    }
  });

  test("中文主名含中文、且不再夾 Cube", () => {
    for (const { dir, manifest } of cubeFiles) {
      expect(CJK.test(manifest.name), `${dir} 的 name「${manifest.name}」必須是中文名`).toBe(true);
      expect(/cube/i.test(manifest.name), `${dir} 的 name「${manifest.name}」不該出現 Cube`).toBe(
        false,
      );
    }
  });

  test("英文副名是全小寫 kebab-case，且以 -cube 結尾", () => {
    for (const { dir, manifest } of cubeFiles) {
      expectNameEn(manifest.nameEn, "-cube", `官方 Cube ${dir}`);
    }
  });
});

describe("官方插槽的命名", () => {
  test("每個插槽資源都通過 schema", () => {
    for (const { file, resource } of slotFiles) {
      const parsed = slotResourceSchema.safeParse(resource);
      expect(parsed.success, `${file}：${parsed.success ? "" : parsed.error.message}`).toBe(true);
    }
  });

  test("中文主名以「插槽」結尾，不再叫 Cube", () => {
    for (const { file, resource } of slotFiles) {
      const { name } = resource.payload;
      expect(name.endsWith("插槽"), `${file} 的 name「${name}」必須以「插槽」結尾`).toBe(true);
      expect(/cube/i.test(name), `${file} 的 name「${name}」不該出現 Cube`).toBe(false);
    }
  });

  test("英文副名是全小寫 kebab-case，且以 -slot 結尾", () => {
    for (const { file, resource } of slotFiles) {
      expectNameEn(resource.payload.nameEn, "-slot", `插槽資源 ${file}`);
    }
  });
});

describe("官方 Skill／Assistant 的命名", () => {
  test("資源都通過各自的 schema", () => {
    for (const { file, resource } of skillFiles) {
      const parsed = skillSchema.safeParse(resource.payload);
      expect(parsed.success, `${file}：${parsed.success ? "" : parsed.error.message}`).toBe(true);
    }
    for (const { file, resource } of assistantFiles) {
      const parsed = assistantSchema.safeParse(resource.payload);
      expect(parsed.success, `${file}：${parsed.success ? "" : parsed.error.message}`).toBe(true);
    }
  });

  test("英文副名以 -skill／-assistant 結尾", () => {
    for (const { file, resource } of skillFiles) {
      expectNameEn(resource.payload.nameEn, "-skill", `Skill ${file}`);
    }
    for (const { file, resource } of assistantFiles) {
      expectNameEn(resource.payload.nameEn, "-assistant", `Assistant ${file}`);
    }
  });
});

describe("名稱不重複", () => {
  test("中文主名在官方市集裡唯一", () => {
    const names = [
      ...cubeFiles.map((item) => item.manifest.name),
      ...resourceFiles.map((item) => item.resource.payload.name),
    ];
    expect(new Set(names).size, `重複的中文名：${names.join("、")}`).toBe(names.length);
  });

  test("英文副名在官方市集裡唯一", () => {
    const names = [
      ...cubeFiles.map((item) => item.manifest.nameEn),
      ...resourceFiles.map((item) => item.resource.payload.nameEn),
    ];
    expect(names.every((name) => typeof name === "string")).toBe(true);
    expect(new Set(names).size, `重複的英文副名：${names.join("、")}`).toBe(names.length);
  });
});

/**
 * 圖示也是官方資源的一部分（v7.12）。
 *
 * 規則很簡單，但要有人守著 —— 少一張圖就會在畫面上退回類型圖，而「退回類型圖」
 * 本身看不出是漏了還是刻意的：
 *
 * - Cube：`cube.json` 宣告 `icon: "icon.png"`，而且套件根目錄真的有這張 PNG
 *   （圖示跟著 zip 走，安裝後資源庫要畫它）。
 * - 其餘資源：`cubes/resources/official/icons/<資源檔名>.png`（檔名就是資源的
 *   `id`，市集 registry 的 `icon` 指到它）。
 *
 * 兩者都必須是真正的 PNG（看檔頭，不看副檔名），而且不能超過 64KB。
 */
const PNG_HEAD = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const RESOURCE_ICONS_DIR = join(RESOURCES_DIR, "icons");
const MAX_ICON_BYTES = 64 * 1024;

function readPng(path: string, label: string): Buffer {
  expect(existsSync(path), `${label}：找不到 ${path}`).toBe(true);
  const bytes = readFileSync(path);
  expect(PNG_HEAD.every((byte, index) => bytes[index] === byte), `${label} 不是 PNG`).toBe(true);
  expect(bytes.byteLength <= MAX_ICON_BYTES, `${label} 超過 64KB`).toBe(true);
  return bytes;
}

describe("官方資源的圖示", () => {
  test("每顆 Cube 都帶自己的 icon.png，manifest 也宣告它", () => {
    for (const { dir, manifest } of cubeFiles) {
      expect(manifest.icon, `${dir} 沒宣告 icon`).toBe("icon.png");
      readPng(join(CUBES_DIR, dir, "icon.png"), `Cube ${dir}`);
    }
  });

  test("每個 Skill／Assistant／插槽都有對應的 icons/<id>.png", () => {
    for (const { resource } of resourceFiles) {
      readPng(join(RESOURCE_ICONS_DIR, `${resource.id}.png`), `資源 ${resource.id}`);
    }
  });

  test("icons/ 目錄裡沒有多出來、對不到資源的圖", () => {
    const known = new Set(resourceFiles.map((item) => `${item.resource.id}.png`));
    for (const name of readdirSync(RESOURCE_ICONS_DIR).sort()) {
      if (!name.endsWith(".png")) continue;
      expect(known.has(name), `icons/${name} 對不到任何資源`).toBe(true);
    }
  });
});
