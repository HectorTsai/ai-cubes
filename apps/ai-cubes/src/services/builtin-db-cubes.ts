/**
 * setup 時可以直接選的 db-cube。
 *
 * 這時**一個工作區都還沒有**，所以不能從資源庫（工作區庫）挑 —— 那個庫正好是
 * 使用者現在要選的東西。唯一能用的來源是隨程式附帶的 `cubes/official/*`：
 * 掃目錄、看 `cube.json` 的 `type === "db-cube"`。
 *
 * 這也是「sqlite-cube 下架」之後的實際狀況：官方只剩 `official.db.mariadb`。
 * 要用別的資料庫請開發者自己上傳一顆 db-cube，之後在綁定頁換。
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseConfigSchema } from "@aicubes/cube-loader";
import type { ConfigField } from "@aicubes/cube-loader";
import type { Paths } from "@aicubes/kernel";
import type { CubeManifest } from "@aicubes/shared";

export interface BuiltinDbCube {
  cubeId: string;
  version: string;
  name: string;
  description: string;
  entry: string;
  /** 設定表單要畫哪些欄位（來自 cube 的 `config.schema.json`）。 */
  fields: ConfigField[];
  /** 需要哪些金鑰（表單當密碼欄收，加密後跟連線設定一起存進系統庫）。 */
  secrets: { key: string; required: boolean }[];
  defaultConfig: Record<string, unknown>;
}

/**
 * 已經下架的 db-cube：**目錄還在**（舊資料與 cube 自己的測試還會用到它的檔案），
 * 但 setup 平常不提供 —— 「平台不允許用 sqlite」是產品決定，不是還沒做
 * （`docs/規格草案-工作區資料庫.md` §2.6）。
 *
 * 只有設了 `AICUBES_ALLOW_SQLITE_DB=1` 才看得到它：那是給**開發與測試**用的
 * 逃生門（跑不起 MariaDB 時要有東西能驗整條 setup 流程），產品安裝不該有人
 * 去設它，而預設值就是「看不到」。
 */
const RETIRED_DB_CUBES = new Set(["official.db.sqlite"]);

function allowRetired(): boolean {
  return process.env.AICUBES_ALLOW_SQLITE_DB === "1";
}

function officialDir(paths: Paths, slug: string): string {
  return join(paths.root, "cubes", "official", slug);
}

export function listBuiltinDbCubes(paths: Paths): BuiltinDbCube[] {
  const base = join(paths.root, "cubes", "official");
  if (!existsSync(base)) return [];
  const out: BuiltinDbCube[] = [];
  for (const slug of readdirSync(base)) {
    const dir = officialDir(paths, slug);
    const manifestPath = join(dir, "cube.json");
    if (!existsSync(manifestPath)) continue;
    let manifest: CubeManifest;
    try {
      manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as CubeManifest;
    } catch {
      continue;
    }
    if (manifest.type !== "db-cube") continue;
    if (RETIRED_DB_CUBES.has(manifest.id) && !allowRetired()) continue;

    let fields: ConfigField[] = [];
    if (manifest.configSchema) {
      try {
        const raw = JSON.parse(readFileSync(join(dir, manifest.configSchema), "utf8")) as unknown;
        fields = parseConfigSchema(raw, manifest).fields;
      } catch {
        fields = [];
      }
    }
    out.push({
      cubeId: manifest.id,
      version: manifest.version,
      name: manifest.name,
      description: manifest.description ?? "",
      entry: manifest.entry ?? "dist/index.js",
      fields,
      secrets: (manifest.secrets ?? []).map((secret) => ({
        key: secret.key,
        required: secret.required,
      })),
      defaultConfig: (manifest.defaultConfig ?? {}) as Record<string, unknown>,
    });
  }
  return out.sort((left, right) => left.cubeId.localeCompare(right.cubeId));
}

/** 從表單收下來的欄位 → cube 設定（空白的欄位不寫，讓 cube 用預設值）。 */
export function collectCubeConfig(
  cube: BuiltinDbCube,
  form: (name: string) => string | null,
): Record<string, unknown> {
  const config: Record<string, unknown> = { ...cube.defaultConfig };
  for (const field of cube.fields) {
    const raw = form(`config.${field.key}`);
    if (raw === null) continue;
    const value = raw.trim();
    if (!value) continue;
    if (field.kind === "number") config[field.key] = Number(value);
    else if (field.kind === "boolean") config[field.key] = value === "true" || value === "on";
    else config[field.key] = value;
  }
  return config;
}

/**
 * 從表單收下 db-cube 的憑據（`secret.<金鑰名>`）→ 明文 map。
 *
 * 只回「這次有填的」：加密後併進 `workspaces.db`，空的不寫（換庫／換版本時才不會
 * 把舊密碼帶錯地方）。加密由呼叫端做（setup 與設定頁都有 masterKey）。
 */
export function collectCubeSecrets(
  cube: BuiltinDbCube,
  form: (name: string) => string | null,
): Record<string, string> {
  const secrets: Record<string, string> = {};
  for (const secret of cube.secrets) {
    const raw = form(`secret.${secret.key}`);
    if (raw === null) continue;
    const value = raw.trim();
    if (value) secrets[secret.key] = value;
  }
  return secrets;
}
