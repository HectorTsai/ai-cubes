import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { Errors } from "@aicubes/shared";
import type { SessionUser } from "@aicubes/shared";
import { getPlatformBinding, getSessionUser } from "@aicubes/kernel";
import type { Deps } from "../config";

export const SESSION_COOKIE = "cf_session";

/** auth 插槽綁定前，任何存取者都視為系統管理員（規劃書 §1.3）。 */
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
    let user = token ? await getSessionUser(deps.store, token) : null;
    if (!user && !(await getPlatformBinding(deps.store, "auth"))) user = VIRTUAL_ADMIN;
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

/**
 * API Keys、用量、綁定等資源都掛在 Workspace 上，與角色無關
 * （`sys_api_keys.workspace_id NOT NULL`）；管理員也有自己的 Workspace，
 * 因此這裡只檢查「已登入且有 Workspace」，不分 system_admin / developer。
 */
export function requireWorkspaceUser(c: Context<AppEnv>): SessionUser & { workspaceId: string } {
  const user = requireUser(c);
  if (!user.workspaceId) throw Errors.forbidden("此帳號沒有工作區");
  return user as SessionUser & { workspaceId: string };
}
