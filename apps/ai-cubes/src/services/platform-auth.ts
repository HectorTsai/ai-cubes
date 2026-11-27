import { createSession, findUserByEmail } from "@aicubes/kernel";
import type { UserRow } from "@aicubes/kernel";
import { Errors } from "@aicubes/shared";
import type { Role } from "@aicubes/shared";
import type { Deps } from "../config";

export interface AuthSessionResult {
  token: string;
  expiresAt: number;
}

export interface AuthUserResult {
  id: string;
  email: string;
  displayName: string;
  role: Role;
  status: "active" | "suspended";
}

export interface PlatformLoginResult {
  user: AuthUserResult;
  session: AuthSessionResult;
}

function toUserResult(row: UserRow): AuthUserResult {
  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    role: row.role,
    status: row.status,
  };
}

/**
 * 平台登入：**只有一條路**——擁有者的本機密碼（`users.password_hash`，
 * setup 以 argon2id 寫入）。
 *
 * 以前還有第二條（`auth` 插槽的 cube 分支）；單節點之後 `auth` 回到它該在的位置：
 * 驗「擁有者 App 的終端使用者」，不是驗平台擁有者（單節點規格 §2、§3.3）。
 */
export async function platformLogin(
  deps: Deps,
  input: { email: string; password: string; ip?: string | null; userAgent?: string | null },
): Promise<PlatformLoginResult> {
  const row = await findUserByEmail(deps.store, input.email);
  if (!row || row.role !== "owner" || row.status !== "active") {
    throw Errors.unauthorized("Email 或密碼不正確");
  }
  if (!(await verifyLocalPassword(input.password, row.password_hash))) {
    throw Errors.unauthorized("Email 或密碼不正確");
  }
  const session = await createSession(
    deps.store,
    { userId: row.id },
    { ip: input.ip ?? null, userAgent: input.userAgent ?? null },
  );
  return { user: toUserResult(row), session };
}

/** 壞掉或空的雜湊一律當「不正確」，不要讓登入路徑 500。 */
async function verifyLocalPassword(password: string, hash: string): Promise<boolean> {
  if (!hash) return false;
  try {
    return await Bun.password.verify(password, hash);
  } catch {
    return false;
  }
}
