import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { Errors } from "@aicubes/shared";
import type { SessionUser } from "@aicubes/shared";
import { getSessionUser } from "@aicubes/kernel";
import type { Deps } from "../config";
import { t } from "../i18n";

export const SESSION_COOKIE = "cf_session";

export function setSessionCookie(
  c: Context,
  token: string,
  expiresAt: number,
  publicUrl: string,
): void {
  setCookie(c, SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "Lax",
    path: "/",
    secure: publicUrl.startsWith("https://"),
    expires: new Date(expiresAt),
  });
}

export function clearSessionCookie(c: Context): void {
  deleteCookie(c, SESSION_COOKIE, { path: "/" });
}

export interface AppEnv {
  Variables: {
    user: SessionUser | null;
    /** 這個請求的介面語言（`middleware/locale.ts` 設；見 `i18n.ts` 的說明）。 */
    locale: string;
  };
}

/**
 * 身分**只**來自 `sessions`（cookie → token hash → user）。
 *
 * 這裡刻意沒有任何「沒有身分就當管理員」的逃生門：那種設計等於讓任何未帶
 * cookie 的請求（無痕、`curl`、掃描器）都變成 `system_admin`。尚未 setup 時
 * 不需要它 —— 除了 `/setup` 以外每一頁都會先 302 過去；setup 完成後由
 * `routes/setup.ts` 直接簽發 cookie，auth 插槽尚未綁定時則由
 * `services/platform-auth.ts` 的 `platformLogin()` 用本機憑證驗證。
 */
export function sessionMiddleware(deps: Deps) {
  return async (c: Context<AppEnv>, next: () => Promise<void>) => {
    const token = getCookie(c, SESSION_COOKIE);
    // 一張票在 `sessions`、一個人在 `users`，同一個庫一次查完。
    const user = token ? await getSessionUser(deps.store, token) : null;
    c.set("user", user);
    await next();
  };
}

export function requireUser(c: Context<AppEnv>): SessionUser {
  const user = c.get("user");
  if (!user) throw Errors.unauthorized();
  return user;
}

/**
 * 操作者判定（原 `requireOwner()`）。
 *
 * 單節點只有擁有者，所以它就是「有沒有登入」；留著這一層是為了未來加角色時
 * 只改這裡。
 */
export function requireOwner(c: Context<AppEnv>): SessionUser {
  const user = requireUser(c);
  if (user.role !== "owner") throw Errors.forbidden(t("僅限擁有者"));
  return user;
}
