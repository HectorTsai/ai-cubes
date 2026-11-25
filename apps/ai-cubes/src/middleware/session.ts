import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { Errors } from "@aicubes/shared";
import type { SessionUser } from "@aicubes/shared";
import { getSessionUser } from "@aicubes/kernel";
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
    // 兩段：系統庫讀 session → 系統工作區的庫讀 user（`docs/規格草案-工作區資料庫.md` §3.2）。
    const user = token
      ? await getSessionUser(deps.system, {
          auth: () => deps.workspaces.systemWorkspaceStore(),
          workspace: (id) => deps.workspaces.forWorkspace(id),
        }, token)
      : null;
    c.set("user", user);
    // 之後每一處 `deps.store` 都落在**這個請求看的那個工作區**的庫。沒有登入
    // （`/`、`/login`、`/setup`）就維持「系統工作區」——開機動作也是那個意思。
    await deps.workspaces.run(user?.workspaceId ?? null, async () => {
      await next();
    });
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
 * （`api_keys.workspace_id NOT NULL`）；管理員也有自己的 Workspace，
 * 因此這裡只檢查「已登入且有 Workspace」，不分 system_admin / developer。
 */
export function requireWorkspaceUser(c: Context<AppEnv>): SessionUser & { workspaceId: string } {
  const user = requireUser(c);
  if (!user.workspaceId) throw Errors.forbidden("此帳號沒有工作區");
  return user as SessionUser & { workspaceId: string };
}
