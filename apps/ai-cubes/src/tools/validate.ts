/**
 * 工具參數驗證：**只支援我們自己會寫的那一小塊 JSON Schema**。
 *
 * 為什麼不裝 ajv：工具的 schema 是平台自己寫的（`src/tools/*`），不是使用者上傳的
 * 任意 schema。為了支援完整 draft 2020-12 而拉一個套件進來，換來的是我們根本不會
 * 用到的分支與一個要跟著更新的相依。這裡只實作規則裡真的會出現的關鍵字，遇到
 * 不認識的關鍵字就當作沒寫（寬鬆），但**型別、必填、多餘欄位一律嚴格**。
 *
 * 回傳 `{ ok: false }` 時 `error` 會原樣變成模型看得到的說明——所以訊息要寫給模型看：
 * 講清楚哪個欄位錯、正確的是什麼，模型才有機會自己修好再試一次。
 */

export interface ValidationResult {
  ok: boolean;
  value?: Record<string, unknown>;
  error?: string;
}

type Schema = Record<string, unknown>;

function describe(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

function checkScalar(schema: Schema, value: unknown, path: string): string | null {
  const type = schema.type;
  if (type === "string") {
    if (typeof value !== "string") return `${path} 要是字串（收到 ${describe(value)}）`;
    const maxLength = schema.maxLength;
    if (typeof maxLength === "number" && value.length > maxLength) {
      return `${path} 最多 ${maxLength} 個字元（收到 ${value.length}）`;
    }
    return null;
  }
  if (type === "number" || type === "integer") {
    if (typeof value !== "number" || Number.isNaN(value)) {
      return `${path} 要是數字（收到 ${describe(value)}）`;
    }
    if (type === "integer" && !Number.isInteger(value)) return `${path} 要是整數`;
    const min = schema.minimum;
    const max = schema.maximum;
    if (typeof min === "number" && value < min) return `${path} 不能小於 ${min}（收到 ${value}）`;
    if (typeof max === "number" && value > max) return `${path} 不能大於 ${max}（收到 ${value}）`;
    return null;
  }
  if (type === "boolean") {
    if (typeof value !== "boolean") return `${path} 要是 true/false（收到 ${describe(value)}）`;
    return null;
  }
  if (type === "array") {
    if (!Array.isArray(value)) return `${path} 要是陣列（收到 ${describe(value)}）`;
    const itemSchema = (schema.items ?? null) as Schema | null;
    if (itemSchema) {
      for (let index = 0; index < value.length; index += 1) {
        const failure = checkScalar(itemSchema, value[index], `${path}[${index}]`);
        if (failure) return failure;
      }
    }
    return null;
  }
  return null;
}

export function validateToolArgs(specParameters: Record<string, unknown>, args: unknown): ValidationResult {
  const schema = specParameters as Schema;
  if (schema.type && schema.type !== "object") {
    // 我們的工具一律收一個物件；不是物件的 schema 視同沒有參數。
    return { ok: true, value: {} };
  }
  if (args === undefined || args === null) {
    const required = Array.isArray(schema.required) ? (schema.required as string[]) : [];
    if (required.length > 0) return { ok: false, error: `缺少必填參數：${required.join("、")}` };
    return { ok: true, value: {} };
  }
  if (typeof args !== "object" || Array.isArray(args)) {
    return { ok: false, error: `參數要是一個物件（收到 ${describe(args)}）` };
  }

  const input = args as Record<string, unknown>;
  const properties = (schema.properties ?? {}) as Record<string, Schema>;
  const required = Array.isArray(schema.required) ? (schema.required as string[]) : [];
  const value: Record<string, unknown> = {};

  for (const key of required) {
    if (!(key in input)) return { ok: false, error: `缺少必填參數：${key}` };
  }

  for (const [key, raw] of Object.entries(input)) {
    const property = properties[key];
    if (!property) {
      if (schema.additionalProperties === false) {
        const known = Object.keys(properties);
        return {
          ok: false,
          error: `不認得的參數「${key}」；可用的是：${known.length > 0 ? known.join("、") : "（沒有參數）"}`,
        };
      }
      value[key] = raw;
      continue;
    }
    const failure = checkScalar(property, raw, key);
    if (failure) return { ok: false, error: failure };
    if (Array.isArray(property.enum)) {
      const allowed = property.enum as unknown[];
      if (!allowed.includes(raw)) {
        return { ok: false, error: `${key} 只能是 ${allowed.map((v) => JSON.stringify(v)).join("、")}` };
      }
    }
    value[key] = raw;
  }

  return { ok: true, value };
}
