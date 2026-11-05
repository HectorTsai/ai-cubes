import { db } from "./db.ts";

export interface User {
  id: number;
  email: string;
  username: string;
  avatar: string;
  bio: string;
  native_lang: string;
  xp: number;
  streak: number;
  longest_streak: number;
  last_active: string | null;
  created_at: string;
}

const SESSION_DAYS = 30;
export const SESSION_COOKIE = "lingua_sid";

export function hashPassword(password: string): string {
  return Bun.password.hashSync(password, { algorithm: "argon2id" });
}

export function verifyPassword(password: string, hash: string): boolean {
  try {
    return Bun.password.verifySync(password, hash);
  } catch {
    return false;
  }
}

function hashToken(token: string): string {
  return new Bun.CryptoHasher("sha256").update(token).digest("hex");
}

export function createSession(userId: number): { token: string; expiresAt: Date } {
  const token = crypto.randomUUID().replace(/-/g, "") + crypto.randomUUID().replace(/-/g, "");
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 86400_000);
  db.query(
    "INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?,?,?,?)",
  ).run(hashToken(token), userId, new Date().toISOString(), expiresAt.toISOString());
  return { token, expiresAt };
}

export function destroySession(token: string): void {
  db.query("DELETE FROM sessions WHERE token_hash = ?").run(hashToken(token));
}

export function userFromToken(token: string | undefined): User | null {
  if (!token) return null;
  const row = db
    .query(
      `SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.expires_at > ?`,
    )
    .get(hashToken(token), new Date().toISOString()) as User | undefined;
  return row ?? null;
}

export function parseCookies(req: Request): Record<string, string> {
  const header = req.headers.get("cookie");
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

export function userFromRequest(req: Request): User | null {
  const cookies = parseCookies(req);
  return userFromToken(cookies[SESSION_COOKIE]);
}

export function sessionCookie(token: string, expiresAt: Date): string {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Expires=${expiresAt.toUTCString()}${secure}`;
}

export function clearSessionCookie(): string {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}
