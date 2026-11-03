import { randomBytes } from "node:crypto";

export function newId(prefix: string): string {
  const time = Date.now().toString(36);
  const rand = randomBytes(6).toString("base64url").replace(/[-_]/g, "").slice(0, 8);
  return `${prefix}_${time}${rand}`;
}

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

export function now(): number {
  return Date.now();
}

export function slugify(input: string): string {
  const base = input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 24);
  return base || "workspace";
}
