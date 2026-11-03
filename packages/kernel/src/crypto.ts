import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const KEY_PREFIX = "v1";

export function getMasterKey(masterKeyFile: string): Buffer {
  const env = process.env.CUBEFORGE_MASTER_KEY;
  if (env) {
    const key = Buffer.from(env, "base64");
    if (key.length !== 32) throw new Error("CUBEFORGE_MASTER_KEY must be 32 bytes (base64)");
    return key;
  }
  if (existsSync(masterKeyFile)) {
    const key = Buffer.from(readFileSync(masterKeyFile, "utf8").trim(), "base64");
    if (key.length !== 32) throw new Error("master.key is invalid");
    return key;
  }
  const key = randomBytes(32);
  writeFileSync(masterKeyFile, key.toString("base64"), { mode: 0o600 });
  return key;
}

export function encryptSecret(plain: string, key: Buffer): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const enc = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${KEY_PREFIX}:${iv.toString("base64url")}:${tag.toString("base64url")}:${enc.toString("base64url")}`;
}

export function decryptSecret(sealed: string, key: Buffer): string {
  const [prefix, ivB64, tagB64, dataB64] = sealed.split(":");
  if (prefix !== KEY_PREFIX || !ivB64 || !tagB64 || !dataB64) {
    throw new Error("unsupported sealed secret format");
  }
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(ivB64, "base64url"));
  decipher.setAuthTag(Buffer.from(tagB64, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(dataB64, "base64url")), decipher.final()]).toString("utf8");
}

export function sha256Hex(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function hmacApiKey(plain: string, key: Buffer): string {
  return createHmac("sha256", key).update(plain).digest("hex");
}

export function deriveSubkey(key: Buffer, label: string): Buffer {
  return createHmac("sha256", key).update(label).digest();
}

export function safeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
}

export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(",")}}`;
}
