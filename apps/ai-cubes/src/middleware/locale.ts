import type { Context } from "hono";
import { getCookie } from "hono/cookie";
import type { AppEnv } from "./session";
import { LOCALE_COOKIE, resolveRequestLocale, runWithLocale } from "../i18n";

/**
 * 每個請求的介面語言：cookie → `Accept-Language` → 站台預設。
 *
 * 這個 middleware 只做兩件事：把協商結果放進 `c.locale`（錯誤頁與除錯用）與
 * `AsyncLocalStorage`（`t()` 與 `currentLocale()` 讀）。語言怎麼挑、哪些語言
 * 可以選（語言插槽快照），都在 `i18n.ts`；這裡不重複一份規則。
 */
export function localeMiddleware() {
  return async (c: Context<AppEnv>, next: () => Promise<void>) => {
    const locale = resolveRequestLocale({
      cookie: getCookie(c, LOCALE_COOKIE),
      acceptLanguage: c.req.header("accept-language"),
    });
    c.set("locale", locale);
    await runWithLocale(locale, () => next());
  };
}
