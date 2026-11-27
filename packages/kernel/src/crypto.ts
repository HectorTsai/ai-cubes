import {
  constants,
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  privateDecrypt,
  publicEncrypt,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const KEY_PREFIX = "v1";

export function getMasterKey(masterKeyFile: string): Buffer {
  const env = process.env.AICUBES_MASTER_KEY;
  if (env) {
    const key = Buffer.from(env, "base64");
    if (key.length !== 32) throw new Error("AICUBES_MASTER_KEY must be 32 bytes (base64)");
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

/**
 * 「只有對方解得開」的資料封存（申請制用它送下線憑據）。
 *
 * ## 為什麼是 RSA ＋ OAEP，不是再包一層 AES
 *
 * 要傳的東西很短（一支 `dl_live_…`），而每一筆申請都有自己的金鑰對、
 * 只用一次。直接 RSA-OAEP 就夠了，而且**解不開就是解不開**：沒有「共用金鑰
 * 洩漏就全部完蛋」的問題。憑據比一顆 2048-bit 金鑰能塞的（190 bytes）小得多。
 *
 * 對方送過來的是**公鑰**，私鑰從頭到尾沒有離開過它自己。所以上線這一端：
 * 存密文、推密文、把密文放在查詢端點上，都不需要信任自己的資料庫。
 */
export interface DeviceKeyPair {
  /** SPKI PEM（`-----BEGIN PUBLIC KEY-----`）。要交給對方。 */
  publicPem: string;
  /** PKCS8 PEM（`-----BEGIN PRIVATE KEY-----`）。**不要出門、不要進日誌。** */
  privatePem: string;
}

/** 產生一把給申請用的 RSA 金鑰（2048 bit，OAEP-SHA256 用）。 */
export function generateDeviceKeyPair(): DeviceKeyPair {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  return { publicPem: publicKey, privatePem: privateKey };
}

/** 從私鑰（PKCS8 PEM）算出對應的公鑰（SPKI PEM）。申請列只存私鑰，畫面要現算。 */
export function publicPemFromPrivate(privatePem: string): string {
  return createPublicKey(privatePem).export({ type: "spki", format: "pem" }).toString();
}

/**
 * 公鑰指紋：**SPKI DER** 的 sha256，取前 16 個 hex，四碼一組（`a1b2 c3d4 e5f6 7a8b`）。
 *
 * ## 為什麼要有它
 *
 * 申請制的信任錨是「第一次接觸」（TOFU）：對方把公鑰送過來、這邊把它釘住，中間
 * 只有 TLS 撐著。TLS 被破的中間人可以換掉那把公鑰（此後憑據就加密給攻擊者），
 * 而畫面上看不出任何異狀 —— 除非**兩台各自顯示同一把公鑰的指紋**，讓人用講的
 * 對一次。指紋本身不是秘密（公鑰本來就公開）。
 *
 * ## 為什麼是 DER 而不是 PEM 字串
 *
 * PEM 的換行寬度、結尾換行、註解都可能不同，同一把金鑰會算出不同指紋。DER 是
 * 唯一的二進位表示，所以「我這邊算的」跟「對方那邊算的」一定相同。
 *
 * ## 為什麼是 16 個 hex（64 bit）而不是 8 個（32 bit）
 *
 * 指紋要擋的是「有人特地生成一把撞得上指紋的金鑰」。32 bit 對有心人是有可能的
 * （幾天的 GPU 就能撞到），64 bit 不可能（差異是指數級的）。四碼一組是給人唸的
 * 長度上限：大約信用卡號的份量。
 */
export function publicKeyFingerprint(publicPem: string): string {
  const der = createPublicKey(publicPem).export({ type: "spki", format: "der" });
  const hex = createHash("sha256").update(der).digest("hex").slice(0, 16);
  return hex.replace(/(.{4})(?=.)/g, "$1 ");
}

/** 用對方的公鑰封存一段文字（回 base64）。公鑰壞掉會 throw。 */
export function sealToPublicKey(publicPem: string, plain: string): string {
  const key = createPublicKey(publicPem);
  const sealed = publicEncrypt(
    { key, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" },
    Buffer.from(plain, "utf8"),
  );
  return sealed.toString("base64");
}

/** 用自己的私鑰解開封存（回原文）。不是給自己的、或壞掉，一律 throw。 */
export function openWithPrivateKey(privatePem: string, sealed: string): string {
  const key = createPrivateKey(privatePem);
  const plain = privateDecrypt(
    { key, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" },
    Buffer.from(sealed, "base64"),
  );
  return plain.toString("utf8");
}
