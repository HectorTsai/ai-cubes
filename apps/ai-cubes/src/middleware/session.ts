import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { Errors } from "@cubeforge/shared";
import type { SessionUser } from "@cubeforge/shared";
import { getPlatformBinding, getSessionUser } from "@cubeforge/kernel";
import type { Deps } from "../config";

export const SESSION_COOKIE = "cf_session";

/** auth 插槽綁定前，任何存取者都視為系統管理員（規劃書 §10.2）。 */
const VIRTUAL_ADMIN: SessionUser = {
  id: "system",
  email: "",
  displayName: "系統管理員",
  role: "system_admin",
  status: "active",
  workspaceId: null,
  workspaceSlug: null,
};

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
    let user = token ? getSessionUser(deps.store, token) : null;
    if (!user && !getPlatformBinding(deps.store, "auth")) user = VIRTUAL_ADMIN;
    c.set("user", user);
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
