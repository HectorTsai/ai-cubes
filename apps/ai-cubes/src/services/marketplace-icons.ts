/**
 * 市集與資源庫的圖示解析。
 *
 * 圖示有兩層，先看「這一筆自己的」，沒有才退回「這一類的」：
 *
 * 1. **每筆自己的圖示**（v7.12 起）：Cube 帶在套件裡（`cube.json` 的 `icon`，
 *    公約是根目錄的 `icon.png`），其餘資源帶在市集 registry 的 `icons/<id>.png`。
 *    MariaDB 與 SQLite 同為 `db-cube`，在畫面上要分得出來 —— 這是這一層存在的理由。
 * 2. **類型圖**（`public/icons/<name>.png`）：`ai`／`database`／`skill`…，
 *    給沒有帶圖示的第三方資源、以及舊版市集（registry 沒有 `icon` 欄）當後備。
 *
 * 這個模組只做「查表 + 讀檔」，不碰資料庫；路由（`app.ts`）與畫面（`views/admin.ts`）
 * 都走同一份對照表，才不會出現「卡片畫 A、路由給 B」。
 */
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { MarketplaceCubeEntry } from "@aicubes/shared";

/** 平台內建的類型圖示目錄（`apps/ai-cubes/public/icons`）。 */
const ICON_DIR = fileURLToPath(new URL("../../public/icons/", import.meta.url));

/** 插槽依 `key` 決定圖示（`db` → `database`）。 */
const SLOT_ICONS: Record<string, string> = {
  ai: "ai",
  agent: "agent",
  policy: "policy",
  db: "database",
  store: "store",
  auth: "auth",
  marketplace: "marketplace",
  upline: "upline",
  schedule: "schedule",
  audit: "audit",
  locale: "locale",
};

const TYPE_ICONS: Record<string, string> = {
  "ai-cube": "ai",
  "agent-cube": "agent",
  "policy-cube": "policy",
  "db-cube": "database",
  "store-cube": "store",
  "auth-cube": "auth",
  "marketplace-cube": "marketplace",
  "schedule-cube": "schedule",
  "audit-cube": "audit",
  "locale-cube": "locale",
  "tool-cube": "tool",
  skill: "skill",
  assistant: "assistant",
};

/** 圖示上限：128×128 的 PNG 約 10–20KB，64KB 已經很寬（與 cube-loader 一致）。 */
export const MAX_ICON_BYTES = 64 * 1024;

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** PNG 檔頭檢查：市集是外部來源，不能只看副檔名。 */
export function isPng(bytes: Uint8Array | null | undefined): bytes is Uint8Array {
  if (!bytes || bytes.byteLength === 0 || bytes.byteLength > MAX_ICON_BYTES) return false;
  return PNG_MAGIC.every((byte, index) => bytes[index] === byte);
}

/** 某一類型的後備圖示名稱（未知類型 → `slot`）。 */
export function fallbackIconName(type: string): string {
  return TYPE_ICONS[type] ?? "slot";
}

/** 插槽 key → 內建圖示名稱（`db` → `database`）；不是已知插槽就退回 `slot`。 */
export function slotIconName(slot: string): string {
  return SLOT_ICONS[slot] ?? "slot";
}

/** 某個市集條目的後備圖示名稱：插槽看 key，其餘看類型。 */
export function fallbackIconForEntry(entry: MarketplaceCubeEntry): string {
  if ((entry.kind ?? "cube") === "slot") {
    const key = entry.id.split(".").pop() ?? "";
    return slotIconName(key);
  }
  return fallbackIconName(entry.type);
}

/** 讀平台內建的類型圖示；沒有就回 `null`（呼叫端決定 404 或留白）。 */
export function readBundledIcon(name: string): Uint8Array | null {
  if (!/^[a-z0-9-]+$/.test(name)) return null;
  const path = `${ICON_DIR}${name}.png`;
  if (!existsSync(path)) return null;
  return new Uint8Array(readFileSync(path));
}
