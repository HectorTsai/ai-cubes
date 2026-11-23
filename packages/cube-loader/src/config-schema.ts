/**
 * Cube 的設定表單從哪裡來：**cube 自己帶的 `config.schema.json`**，加上 manifest
 * 的 `secrets`。平台不認識任何一個 cube 的設定欄位。
 *
 * 以前 AI 插槽的 baseUrl／model／apiKey 寫死在 `/admin/ai`。那意味著「只有 AI 有
 * 設定頁」，其他四個插槽的管理員只能從綁定頁的 JSON 文字框猜欄位；而且換一個
 * AI cube（例如改吃 Azure 或本地 vLLM）時，表單不會跟著變。
 *
 * 現在：`cube 宣告 → 平台畫表單 → 值存 installation.config_json / sys_secrets`。
 *
 * ## 只支援 JSON Schema 的一個子集
 *
 * - 型別：`string` / `number` / `integer` / `boolean` / `enum`
 * - 標籤與說明：標準的 `title` / `description`
 * - 輸入型態：`format: "uri"` → url、`format: "password"` → 密碼、
 *   `format: "textarea"` → 多行（後者是平台約定，不是 JSON Schema 標準）
 * - 中文選項標籤：`x-enum-labels`（平台擴充；沒有就用值本身）
 * - 只寫不讀：`writeOnly: true`（標準關鍵字）→ 值存得起來、表單不回顯
 * - 動態選項：`x-options-source: "<name>"`（平台擴充）→ 值的候選清單由 cube 自己
 *   提供（見下節）
 *
 * ## 動態選項：清單由 cube 產生，不是平台
 *
 * 端點的模型清單要打 `GET /models` 才知道，寫死在 schema 的 `enum` 裡只會過期。
 * 但平台不該知道 `/models` 這件事 —— 那是 OpenAI 的慣例，不是每個 AI 端點都有。
 *
 * 所以 schema 只宣告「這個欄位的選項來源叫 `models`」，實際怎麼問由 cube 決定：
 * cube 匯出 `options(ctx, name)` 回傳 `[{ value, label }]`，平台負責在 worker 裡
 * 執行它、把結果畫成下拉選單。換一個 cube、換一個端點，平台一行都不用改。
 *
 * `x-options-source` 與 `enum` 同時出現時以動態為準（`enum` 留著給舊版平台讀）。
 *
 * 物件、陣列這類巢狀結構預設**不支援**（沒有對應的輸入型態，硬畫只會讓管理員
 * 更困惑），遇到就跳過該欄位。
 *
 * ## 複雜欄位：指名平台自帶的元件（`x-widget`）
 *
 * 內建輸入型態追不上所有需求（header 表、訊息陣列）。解法是讓 cube 在 schema
 * 指名一個**平台自己寫的元件**：`"x-widget": "json-editor@1"`。cube 只填名字，
 * 元件本體、樣式、驗證都在平台（見 `./widgets`），cube package 裡仍然沒有 HTML。
 *
 * 指名之後這個欄位的值就可以是物件／陣列：元件把值 `JSON.stringify` 進同名欄位，
 * `parseConfigValues()` 對它 `JSON.parse` 後原樣存進 `config_json`。
 *
 * 元件名不認得（平台較舊、或名字打錯）時**不靜默丟棄**：畫面上顯示「這裡需要
 * `xxx@1`，這版平台沒有」，而且存檔時**保留既有值不動** —— 欄位根本沒畫出來，
 * 使用者沒機會改它，清掉就是資料遺失。
 *
 * ## 壞掉的 schema 不讓頁面 500
 *
 * `loadConfigSchema()` 失敗時回一個帶原因的結果，設定頁顯示「這個 Cube 沒有提供
 * 可用設定」而不是整頁爆掉：schema 壞掉不該讓管理員連「解除綁定」都做不到。
 *
 * @module
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { CubeManifest, CubeVersionRecord } from "@aicubes/shared";
import type { Paths } from "@aicubes/kernel";
import { parseWidgetRef, serverWidget } from "./widgets";

export type ConfigFieldKind =
  | "text"
  | "url"
  | "password"
  | "textarea"
  | "number"
  | "integer"
  | "boolean"
  | "select"
  /** 由平台內建的自訂元件繪製（`x-widget`），值可以是物件／陣列。 */
  | "widget";

export interface ConfigFieldOption {
  value: string;
  label: string;
}

/** 一個可以畫成表單欄位的 config 屬性。 */
export interface ConfigField {
  key: string;
  label: string;
  description: string;
  kind: ConfigFieldKind;
  required: boolean;
  /** schema 宣告的預設值（只接受純量）。 */
  default: unknown;
  min: number | null;
  max: number | null;
  options: ConfigFieldOption[];
  /**
   * 值的候選清單由 cube 的哪個「選項來源」動態產生（`x-options-source`）。
   * `null` = 靜態欄位（`enum` 或純文字）。平台只把這個名字原樣轉給 cube 的
   * `options(ctx, name)`，不認識任何一個具體名稱。
   */
  optionsFrom: string | null;
  /**
   * 這個欄位交給哪個平台元件繪製（`x-widget`，例如 `json-editor@1`）。
   * `null` = 用上面那些內建輸入型態。平台只認得 `SERVER_WIDGETS` 裡的名字，
   * **不認得的時候要顯示錯誤、不能靜默丟掉欄位**（見 `widgetValid`）。
   */
  widget: string | null;
  /** `x-widget` 有沒有寫成合法的 `name@版本`。`false` 時只會顯示錯誤。 */
  widgetValid: boolean;
  /** 值寫得進去、但不回顯（API key、token 這類）。 */
  writeOnly: boolean;
  /**
   * 表單上的分段標題（`x-group`）。空字串 = 不分段。
   *
   * 一個 AI cube 可能有二十幾個欄位（對話／影像／語音／翻譯／嵌入／決策各自
   * 有模型和端點），排成一條直線等於逼管理員從頭讀到尾。分段的資訊在 schema
   * 裡而不是平台寫死：換一個 cube 就換一組段落，平台不知道有「語音」這種東西。
   */
  group: string;
  /**
   * 存過一次就鎖住（`x-immutable`）。平台把第一次存的值寫進
   * `sys_immutable_settings`，之後任何入口想改都會被拒絕，除非明確解鎖。
   *
   * 用在「改了不會報錯、只會讓既有資料對不上」的值：向量嵌入的模型與端點
   * （維度變了，舊向量就不可比）。鎖在資料層而不是只在畫面上 disable ——
   * 設定不只有一個入口。
   */
  immutable: boolean;
}

/** manifest.secrets 宣告的一把金鑰：值是另一個欄位（只寫不讀）。 */
export interface ConfigSecretField {
  key: string;
  label: string;
  description: string;
  required: boolean;
}

export interface ConfigSchemaDoc {
  title: string;
  /** schema 頂層的說明：這是什麼、東西會存到哪裡。顯示在設定頁標題下。 */
  description: string;
  fields: ConfigField[];
  secrets: ConfigSecretField[];
}

export type ConfigSchemaLoad =
  | { ok: true; doc: ConfigSchemaDoc }
  | { ok: false; reason: string };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** 純量才當預設值；物件／陣列沒有合理的預設顯示方式。 */
function scalarOrUndefined(value: unknown): unknown {
  if (value === null) return null;
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return value;
  return undefined;
}

/** 自訂元件的預設值可以是任意 JSON（元件自己知道怎麼顯示）。 */
function jsonOrUndefined(value: unknown): unknown {
  if (value === undefined) return undefined;
  try {
    return JSON.parse(JSON.stringify(value));
  } catch {
    return undefined;
  }
}

function parseField(key: string, spec: unknown, required: boolean): ConfigField | null {
  if (!isPlainObject(spec)) return null;
  const type = text(spec.type);
  const enumValues = Array.isArray(spec.enum) ? spec.enum : null;
  const format = text(spec.format);
  // 動態來源優先：有它就代表「清單要問 cube」，`enum` 只是給看不懂這個關鍵字的
  // 舊版平台的退路，不能拿來當唯一合法值（否則使用者選不到抓回來的新模型）。
  const optionsFrom = text(spec["x-options-source"]).trim() || null;
  // 有指名元件時，寫錯格式也**不跳過**：留給畫面顯示「這個元件名稱不合法」。
  // 靜默消失是這個模組最不想犯的錯。
  const widgetDecl = text(spec["x-widget"]).trim();
  const widgetRef = widgetDecl ? parseWidgetRef(widgetDecl) : null;

  // 支援不了的就跳過：畫一個看起來能填、送出去卻被丟掉的欄位比不畫更糟。
  // 物件／陣列有 `x-widget` 時就有地方去了，不再算「支援不了」。
  if (!enumValues && !widgetDecl && (type === "object" || type === "array")) return null;

  let kind: ConfigFieldKind;
  if (widgetDecl) kind = "widget";
  else if (enumValues && !optionsFrom) kind = "select";
  else if (type === "boolean") kind = "boolean";
  else if (type === "integer") kind = "integer";
  else if (type === "number") kind = "number";
  else if (format === "password") kind = "password";
  else if (format === "textarea") kind = "textarea";
  else if (format === "uri" || format === "url") kind = "url";
  else kind = "text";

  const labels = isPlainObject(spec["x-enum-labels"]) ? (spec["x-enum-labels"] as Record<string, unknown>) : {};
  const options = (enumValues ?? [])
    .filter((value) => typeof value === "string" || typeof value === "number" || typeof value === "boolean")
    .map((value) => ({
      value: String(value),
      label: text(labels[String(value)]) || String(value),
    }));

  return {
    key,
    label: text(spec.title) || key,
    description: text(spec.description),
    kind,
    required,
    default: widgetDecl ? jsonOrUndefined(spec.default) : scalarOrUndefined(spec.default),
    min: numberOrNull(spec.minimum),
    max: numberOrNull(spec.maximum),
    options,
    optionsFrom,
    widget: widgetRef ? widgetRef.ref : widgetDecl || null,
    widgetValid: widgetDecl ? widgetRef !== null : true,
    writeOnly: spec.writeOnly === true,
    group: text(spec["x-group"]).trim().slice(0, 40),
    immutable: spec["x-immutable"] === true,
  };
}

/**
 * 把一份 `config.schema.json` 解析成欄位清單。
 *
 * `manifest` 一併傳進來，因為「要哪幾把金鑰」宣告在 manifest 而不是 schema ——
 * cube 的程式讀的是 `ctx.secrets.OPENAI_API_KEY`，那個名字屬於 manifest。
 */
export function parseConfigSchema(raw: unknown, manifest: CubeManifest): ConfigSchemaDoc {
  const root = isPlainObject(raw) ? raw : {};
  const properties = isPlainObject(root.properties) ? root.properties : {};
  const required = Array.isArray(root.required)
    ? root.required.filter((name): name is string => typeof name === "string")
    : [];

  const fields: ConfigField[] = [];
  for (const [key, spec] of Object.entries(properties)) {
    const field = parseField(key, spec, required.includes(key));
    if (field) fields.push(field);
  }

  const secrets: ConfigSecretField[] = (manifest.secrets ?? []).map((secret) => ({
    key: secret.key,
    label: secret.key,
    description: "",
    required: secret.required,
  }));

  return {
    title: text(root.title) || `${manifest.name} 設定`,
    description: text(root.description),
    fields,
    secrets,
  };
}

/** 讀取某個已安裝版本的設定 schema（從安裝時解壓的目錄，不是 zip）。 */
export function loadConfigSchema(paths: Paths, version: CubeVersionRecord): ConfigSchemaLoad {
  const manifest = version.manifest;
  const secrets = parseConfigSchema({}, manifest).secrets;
  const file = manifest.configSchema;
  if (!file) {
    return { ok: true, doc: { title: `${manifest.name} 設定`, description: "", fields: [], secrets } };
  }
  const path = join(paths.cubesDir, version.cubeId, version.version, file);
  if (!existsSync(path)) {
    return { ok: false, reason: `找不到 ${file}，這個版本可能沒有完整解壓，請重新匯入。` };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    return { ok: false, reason: `${file} 不是合法 JSON：${(error as Error).message}` };
  }
  try {
    return { ok: true, doc: parseConfigSchema(raw, manifest) };
  } catch (error) {
    return { ok: false, reason: `解析 ${file} 失敗：${(error as Error).message}` };
  }
}

export interface ConfigParseInput {
  /** 表單送來的原始值（都是字串；checkbox 沒勾時不會出現）。 */
  raw: Record<string, unknown>;
  /** 既有的 config：合併的起點；`writeOnly` 欄位留空時也靠它沿用。 */
  existing: Record<string, unknown>;
  /** 已經存過的 secret 名稱（判斷 required 用）。 */
  presentSecrets: Iterable<string>;
}

export interface ConfigParseResult {
  config: Record<string, unknown>;
  /** 這次要寫入 sys_secrets 的值；空物件 = 一把都沒改。 */
  secrets: Record<string, string>;
  errors: string[];
  /** 表單回填用（驗證失敗時把使用者打的字還回去）。 */
  values: Record<string, unknown>;
}

function isEmpty(value: unknown): boolean {
  return value === undefined || value === null || value === "";
}

function labelOf(field: { label: string }): string {
  return `「${field.label}」`;
}

/**
 * 把表單值變成「要寫進 DB 的 config ＋ secrets」。
 *
 * 驗證失敗會**收集所有錯誤**才回傳（不是遇到第一個就停）：一次把三個欄位標出來，
 * 比讓管理員修一個、送出、再看到下一個好。
 *
 * ### 合併，不是覆寫
 *
 * 起點是既有的 config，schema 只覆蓋它宣告的欄位、清空它宣告的欄位。
 * 這樣「schema 沒宣告的鍵」不會在每次存檔時被靜默清掉 —— 舊版本留下的鍵、
 * cube 自己寫進去的鍵都還在。整份換掉的時機只有一個：切換版本（新安裝）。
 */
export function parseConfigValues(doc: ConfigSchemaDoc, input: ConfigParseInput): ConfigParseResult {
  const errors: string[] = [];
  const config: Record<string, unknown> = { ...input.existing };
  const values: Record<string, unknown> = {};
  const present = new Set(input.presentSecrets);

  for (const field of doc.fields) {
    const rawValue = input.raw[field.key];

    // 自訂元件不存在就**整格跳過**：畫面沒有畫出這個欄位，表單裡自然也沒有它的值，
    // 照下面的「空值 = 刪除」走下去會把使用者原本的設定清掉 —— 那不是他能阻止的事。
    // 只有「欄位存在、使用者有機會改」才輪得到清空。
    const widget = field.kind === "widget" ? serverWidget(field.widget) : null;
    if (field.kind === "widget" && !widget) continue;

    // 先原樣放進 values：驗證失敗時要讓使用者看到**自己打的字**，不是 schema 的
    // 預設值。`writeOnly` 例外 —— 它的內容不該出現在下一次回應的 HTML 裡。
    if (field.kind !== "boolean" && !field.writeOnly && typeof rawValue === "string") {
      values[field.key] = rawValue;
    }

    if (field.kind === "boolean") {
      const checked = rawValue === "1" || rawValue === "on" || rawValue === "true";
      config[field.key] = checked;
      values[field.key] = checked;
      continue;
    }

    const stringValue = typeof rawValue === "string" ? rawValue.trim() : "";

    // 自訂元件：值是 JSON 文字，解析後**原樣**存（不猜型別、不塞回字串）。
    if (field.kind === "widget" && widget) {
      if (!stringValue) {
        if (field.required) errors.push(`${labelOf(field)}必填`);
        else delete config[field.key];
        continue;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(stringValue);
      } catch (error) {
        errors.push(`${labelOf(field)}不是合法 JSON：${(error as Error).message}`);
        continue;
      }
      const problem = widget.validate(parsed);
      if (problem) {
        errors.push(`${labelOf(field)}${problem}`);
        continue;
      }
      config[field.key] = parsed;
      continue;
    }

    if (field.kind === "number" || field.kind === "integer") {
      if (!stringValue) {
        if (field.required) errors.push(`${labelOf(field)}必填`);
        else delete config[field.key];
        continue;
      }
      const number = Number(stringValue);
      if (!Number.isFinite(number)) {
        errors.push(`${labelOf(field)}必須是數字`);
        continue;
      }
      if (field.kind === "integer" && !Number.isInteger(number)) {
        errors.push(`${labelOf(field)}必須是整數`);
        continue;
      }
      if (field.min !== null && number < field.min) {
        errors.push(`${labelOf(field)}不能小於 ${field.min}`);
        continue;
      }
      if (field.max !== null && number > field.max) {
        errors.push(`${labelOf(field)}不能大於 ${field.max}`);
        continue;
      }
      config[field.key] = number;
      continue;
    }

    if (field.kind === "select") {
      if (!stringValue) {
        if (field.required) errors.push(`${labelOf(field)}必填`);
        else delete config[field.key];
        continue;
      }
      if (!field.options.some((option) => option.value === stringValue)) {
        const allowed = field.options.map((option) => option.label).join("、");
        errors.push(`${labelOf(field)}必須是 ${allowed} 其中一個`);
        continue;
      }
      config[field.key] = stringValue;
      continue;
    }

    // 文字類（text／url／password／textarea）
    if (!stringValue) {
      if (field.writeOnly && !isEmpty(input.existing[field.key])) {
        // 只寫欄位留空 = 不變更。表單不回填，所以這裡也不能放進 values。
        config[field.key] = input.existing[field.key];
        continue;
      }
      if (field.required) errors.push(`${labelOf(field)}必填`);
      else delete config[field.key];
      continue;
    }
    if (field.kind === "url") {
      let url: URL | null = null;
      try {
        url = new URL(stringValue);
      } catch {
        url = null;
      }
      if (!url || (url.protocol !== "http:" && url.protocol !== "https:")) {
        errors.push(`${labelOf(field)}必須是 http(s) 網址`);
        continue;
      }
    }
    config[field.key] = stringValue;
    if (!field.writeOnly) values[field.key] = stringValue;
  }

  const secrets: Record<string, string> = {};
  for (const secret of doc.secrets) {
    const rawValue = input.raw[`secret_${secret.key}`];
    const stringValue = typeof rawValue === "string" ? rawValue.trim() : "";
    if (stringValue) {
      secrets[secret.key] = stringValue;
      continue;
    }
    if (secret.required && !present.has(secret.key)) {
      errors.push(`${labelOf(secret)}尚未設定`);
    }
  }

  return { config, secrets, errors, values };
}

export interface ConfigReadiness {
  /** 有沒有「必填」項目可以判定；沒有就別把它算成待設定，否則每個 cube 都會亮紅燈。 */
  judgeable: boolean;
  configured: boolean;
  /** 還缺什麼（給機器人 tooltip 與設定頁用）。 */
  missing: string[];
}

/** 這個安裝的必填設定／金鑰齊了嗎？（給插槽狀態與機器人上色用） */
export function configReadiness(
  doc: ConfigSchemaDoc,
  config: Record<string, unknown>,
  presentSecrets: Iterable<string>,
): ConfigReadiness {
  const present = new Set(presentSecrets);
  const missing: string[] = [];

  for (const field of doc.fields) {
    if (!field.required) continue;
    const value = config[field.key];
    if (isEmpty(value) || (typeof value === "number" && !Number.isFinite(value))) {
      missing.push(field.label);
    }
  }
  for (const secret of doc.secrets) {
    if (secret.required && !present.has(secret.key)) missing.push(secret.label);
  }

  const judgeable = doc.fields.some((field) => field.required) || doc.secrets.some((secret) => secret.required);
  return { judgeable, configured: missing.length === 0, missing };
}
