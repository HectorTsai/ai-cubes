import { writeFileSync } from "node:fs";
import {
  SignJWT,
  exportPKCS8,
  exportSPKI,
  generateKeyPair,
  importPKCS8,
  importSPKI,
  jwtVerify,
} from "jose";
import type { EnvelopeClaims } from "@aicubes/shared";
import { newId } from "@aicubes/shared";
import type { PlatformStore } from "./platform-store";
import { decryptSecret, encryptSecret } from "./crypto";

export interface JwtKeyRow {
  id: string;
  kid: string;
  alg: string;
  public_pem: string;
  private_pem_enc: string;
  active: number;
  created_at: number;
}

export async function ensureJwtKey(
  store: PlatformStore,
  masterKey: Buffer,
  publicPemPath: string,
): Promise<JwtKeyRow> {
  const existing = await store.get<JwtKeyRow>(
    "SELECT * FROM sys_jwt_keys WHERE active = 1 ORDER BY created_at DESC LIMIT 1",
  );
  if (existing) {
    writeFileSync(publicPemPath, existing.public_pem);
    return existing;
  }
  const { publicKey, privateKey } = await generateKeyPair("Ed25519", { extractable: true });
  const publicPem = await exportSPKI(publicKey);
  const privatePem = await exportPKCS8(privateKey);
  const row: JwtKeyRow = {
    id: newId("jwk"),
    kid: newId("kid"),
    alg: "EdDSA",
    public_pem: publicPem,
    private_pem_enc: encryptSecret(privatePem, masterKey),
    active: 1,
    created_at: Date.now(),
  };
  await store.run(
    `INSERT INTO sys_jwt_keys (id, kid, alg, public_pem, private_pem_enc, active, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    row.id,
    row.kid,
    row.alg,
    row.public_pem,
    row.private_pem_enc,
    row.active,
    row.created_at,
  );
  writeFileSync(publicPemPath, publicPem);
  return row;
}

export function getActiveJwtKey(store: PlatformStore): Promise<JwtKeyRow | null> {
  return store.get<JwtKeyRow>(
    "SELECT * FROM sys_jwt_keys WHERE active = 1 ORDER BY created_at DESC LIMIT 1",
  );
}

export const ENVELOPE_TTL_SECONDS = 60;

export async function signEnvelope(
  store: PlatformStore,
  masterKey: Buffer,
  claims: EnvelopeClaims,
): Promise<string> {
  const key = await getActiveJwtKey(store);
  if (!key) throw new Error("JWT key not initialized");
  const privateKey = await importPKCS8(decryptSecret(key.private_pem_enc, masterKey), "EdDSA");
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT(claims as unknown as Record<string, unknown>)
    .setProtectedHeader({ alg: "EdDSA", kid: key.kid, typ: "JWT" })
    .setIssuedAt(now)
    .setNotBefore(now)
    .setExpirationTime(now + ENVELOPE_TTL_SECONDS)
    .sign(privateKey);
}

export async function verifyEnvelope(
  token: string,
  publicPem: string,
  issuer: string,
  audience: string,
): Promise<EnvelopeClaims> {
  const publicKey = await importSPKI(publicPem, "EdDSA");
  const { payload } = await jwtVerify(token, publicKey, {
    issuer,
    audience,
    algorithms: ["EdDSA"],
    clockTolerance: 5,
  });
  return payload as unknown as EnvelopeClaims;
}
