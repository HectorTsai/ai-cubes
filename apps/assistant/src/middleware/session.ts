import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { Errors } from "@cubeforge/shared";
import type { SessionUser } from "@cubeforge/shared";
import { getSessionUser } from "@cubeforge/kernel";
import type { Deps } from "../config";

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
  };
}

export function sessionMiddleware(deps: Deps) {
  return async (c: Context<AppEnv>, next: () => Promise<void>) => {
    const token = getCookie(c, SESSION_COOKIE);
    c.set("user", token ? getSessionUser(deps.store, token) : null);
    await next();
  };
}

export function requireUser(c: Context<AppEnv>): SessionUser {
  const user = c.get("user");
  if (!user) throw Errors.unauthorized();
  return user;
}

export function requireAdmin(c: Context<AppEnv>): SessionUser {
  const user = requireUser(c);
  if (user.role !== "system_admin") throw Errors.forbidden("僅限系統管理員");
  return user;
}

export function requireDeveloper(c: Context<AppEnv>): SessionUser & { workspaceId: string } {
  const user = requireUser(c);
  if (!user.workspaceId) throw Errors.forbidden("此帳號沒有工作區");
  return user as SessionUser & { workspaceId: string };
}
