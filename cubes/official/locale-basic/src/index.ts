/**
 * 官方語言插槽的預設實作 —— 語言插槽的預設綁定。
 *
 * ## 這個 Cube 的角色
 *
 * 它回答兩件事：**「介面的預設語言是哪一個」**與**「介面有哪些語言」**，並且
 * 是這兩件事的**唯一持有者**。平台不另存一份可編輯的設定；`<html lang>` 與
 * `Accept-Language` 的協商讀的是平台那一份快照，而快照只跟著這裡的回應走
 * （見 `apps/ai-cubes/src/services/locale.ts`）。
 *
 * 為什麼語言是「一顆 Cube 的狀態」而不是平台的設定表：使用者定案的形狀是
 * 「有語言插槽才有語言 API；沒綁定 → API 會失敗」—— 如果平台自己就有一份可讀
 * 可寫的清單，那條規則就只是裝飾（平台大可直接改自己的表）。
 *
 * ## 狀態存在哪裡
 *
 * `data/locale/config.json`（接在 `ctx.paths.dataDir` 後面，不是
 * `process.cwd()`，理由跟 `official.store.local` 一樣：資料目錄可能被搬走）。
 * 檔案不在或壞掉時回到內建三語（`zh-Hant`／`en`／`zh-Hans`，預設 `zh-Hant`）——
 * 讀不到設定就讓平台起不來是錯的優先序；下一次改設定就會寫回一份乾淨的。
 *
 * ## 契約（`locale.provider@1.0`）
 *
 * 四個方法，**全部回完整的 `{ default, supported }`**：
 *
 * - `config()` —— 讀目前設定。
 * - `setDefault({ locale })` —— 語言必須已經在支援清單裡（預設語言一定在清單裡
 *   是整個介面協商的前提；偷偷加進去會讓管理員以為自己只改了一格）。
 * - `addLocale({ locale })` —— 已在清單裡就原樣回，不當成錯誤（重複按一次
 *   「新增」不該出現紅字）。
 * - `removeLocale({ locale })` —— **不能移除預設語言**，要先換一個預設。
 *
 * 語言碼在這裡收斂成 `zh-Hant`／`en` 這種寫法。**刻意不 import
 * `@aicubes/shared`**：Cube 是 zip 散布物，裝到別台機器上沒有 `node_modules`
 * 可以解析（SDK 的檔頭也寫了同一件事）。這支小函式因此跟 `shared/locale.ts`
 * 重複 —— 兩邊的行為由各自的測試釘住；哪天規則變了，兩邊都要改。
 *
 * @module
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { CubeContext, CubeModule } from "@aicubes/cube-sdk";

/** 插槽的狀態。形狀與 `packages/shared/src/slot-api.ts` 的 `LocaleSlotConfig` 一致。 */
export interface LocaleConfig {
  default: string;
  supported: string[];
}

/** 跟平台相同的 BCP-47 形狀；只驗形狀、不列白名單（理由見 `shared/locale.ts`）。 */
const LOCALE_SHAPE = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{1,8})*$/;

/** 內建的介面語言。 */
const DEFAULT_LOCALE = "zh-Hant";

/** `zh_hant` → `zh-Hant`、`EN-us` → `en-US`；形狀不對回 `null`。 */
function normalizeLocale(tag: unknown): string | null {
  if (typeof tag !== "string") return null;
  const trimmed = tag.trim().replace(/_/g, "-");
  if (!trimmed || !LOCALE_SHAPE.test(trimmed)) return null;
  const [language, ...rest] = trimmed.split("-");
  const parts = rest.map((part) =>
    part.length === 4
      ? part[0].toUpperCase() + part.slice(1).toLowerCase()
      : part.length === 2 || part.length === 3
        ? part.toUpperCase()
        : part.toLowerCase(),
  );
  return [language.toLowerCase(), ...parts].join("-");
}

/** 去壞值、去重（不分大小寫）、保留順序。 */
function normalizeLocales(tags: unknown[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const tag of tags) {
    const normalized = normalizeLocale(tag);
    if (!normalized) continue;
    const key = normalized.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(normalized);
  }
  return out;
}

function fresh(): LocaleConfig {
  return { default: DEFAULT_LOCALE, supported: ["zh-Hant", "en", "zh-Hans"] };
}

/** 把一份可能壞掉的檔案讀成「一定合法」的設定（壞掉就回內建值，不拋錯）。 */
function readConfig(file: string, log: (...args: unknown[]) => void): LocaleConfig {
  if (!existsSync(file)) return fresh();
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as { default?: unknown; supported?: unknown };
    const supported = normalizeLocales(Array.isArray(raw.supported) ? raw.supported : []);
    if (supported.length === 0) {
      log("設定檔沒有可用的語言，回到內建 zh-Hant");
      return fresh();
    }
    const wanted = normalizeLocale(raw.default);
    const defaultLocale =
      wanted && supported.some((tag) => tag.toLowerCase() === wanted.toLowerCase())
        ? wanted
        : supported[0];
    if (!wanted) log("設定檔的預設語言不合法，改用支援清單的第一個");
    else if (defaultLocale !== wanted) log(`設定檔的預設語言 ${wanted} 不在支援清單裡，改用 ${defaultLocale}`);
    return { default: defaultLocale, supported };
  } catch (error) {
    log("設定檔讀不懂，回到內建 zh-Hant：", (error as Error).message);
    return fresh();
  }
}

function writeConfig(file: string, config: LocaleConfig): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`, "utf8");
}

function clone(config: LocaleConfig): LocaleConfig {
  return { default: config.default, supported: [...config.supported] };
}

function localeOf(input: unknown, log: (...args: unknown[]) => void): string {
  const raw = (input as { locale?: unknown } | null)?.locale;
  const normalized = normalizeLocale(raw);
  if (!normalized) {
    log(`收到不合法的語言碼：${String(raw ?? "")}`);
    throw new Error(`不是有效的語言碼：${String(raw ?? "")}`);
  }
  return normalized;
}

export default {
  async create(ctx: CubeContext) {
    const dataDir =
      typeof ctx.paths?.dataDir === "string" && ctx.paths.dataDir ? ctx.paths.dataDir : process.cwd();
    const file = join(dataDir, "locale", "config.json");
    let current = readConfig(file, ctx.log);

    /** 改完立刻寫回；回傳的是「改完的樣子」而不是「改了什麼」。 */
    function save(next: LocaleConfig): LocaleConfig {
      writeConfig(file, next);
      current = next;
      ctx.log(`介面語言已更新：預設 ${next.default}，支援 ${next.supported.join("、")}`);
      return clone(current);
    }

    return {
      /** 讀目前設定（回副本，呼叫端改不到內部狀態）。 */
      async config(): Promise<LocaleConfig> {
        return clone(current);
      },

      async setDefault(input: unknown): Promise<LocaleConfig> {
        const locale = localeOf(input, ctx.log);
        if (!current.supported.some((tag) => tag.toLowerCase() === locale.toLowerCase())) {
          throw new Error(`「${locale}」不在支援清單裡：先新增這個語言，再把它設為預設`);
        }
        return save({ ...current, default: locale });
      },

      async addLocale(input: unknown): Promise<LocaleConfig> {
        const locale = localeOf(input, ctx.log);
        if (current.supported.some((tag) => tag.toLowerCase() === locale.toLowerCase())) {
          return clone(current);
        }
        // 上限跟平台設定一致（16）：超過的話平台的快照 schema 會拒絕，錯誤會
        // 延後到「存了卻沒生效」，不如在這裡就講清楚。
        if (current.supported.length >= 16) {
          throw new Error("支援的語言最多 16 個");
        }
        return save({ ...current, supported: [...current.supported, locale] });
      },

      async removeLocale(input: unknown): Promise<LocaleConfig> {
        const locale = localeOf(input, ctx.log);
        const index = current.supported.findIndex((tag) => tag.toLowerCase() === locale.toLowerCase());
        if (index < 0) return clone(current);
        if (current.supported[index].toLowerCase() === current.default.toLowerCase()) {
          throw new Error(`「${locale}」是預設語言：先換一個預設語言，再移除它`);
        }
        // 清單不能空：常態下上面那個「不能移除預設語言」已經擋掉唯一語言的情況，
        // 這裡是防禦（例如檔案被手改成預設不在清單裡之後又被讀進來）。
        if (current.supported.length <= 1) {
          throw new Error("至少要保留一個支援的語言");
        }
        return save({
          default: current.default,
          supported: current.supported.filter((_, i) => i !== index),
        });
      },

      async close(): Promise<void> {
        // 沒有常駐資源；留著是插槽契約的要求。
      },
    };
  },
} satisfies CubeModule;
