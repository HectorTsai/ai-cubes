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
    "SELECT * FROM jwt_keys WHERE active = 1 ORDER BY created_at DESC LIMIT 1",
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
    `INSERT INTO jwt_keys (id, kid, alg, public_pem, private_pem_enc, active, created_at)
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
    "SELECT * FROM jwt_keys WHERE active = 1 ORDER BY created_at DESC LIMIT 1",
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

/**
 * 「申請結論」的 JWT：上線 → 下線，告知同意或拒絕（規格 §4〈申請制〉）。
 *
 * ## 為什麼不是「帶了密碼的 POST」或「先用申請編號去查」
 *
 * 下線的收件端點（`/api/upline/decision`）是**免認證**的：上線不一定進得來
 * （NAT、防火牆），而「誰都能打」的東西一定要有辦法分辨真假。所以結論本身帶簽章：
 *
 * - `iss`＝上線的公開網址（對方在畫面上比對得到）
 * - `aud`＝申請編號（這一張只對這一筆申請有效，不能拿去騙別台）
 * - 簽章金鑰＝上線平台自己的 Ed25519 金鑰（`/.well-known/aicubes` 上有公鑰）
 *
 * 下線在申請時就**釘住**那把公鑰（存在申請列裡）。所以就算申請編號外流，
 * 別人偽造一張「同意」也過不了簽章驗證。
 *
 * ## 憑據為什麼在 JWT 裡？
 *
 * 同意時產生的下線憑據用**對方自己的公鑰**加密（`sealed`），封在 claims 裡。
 * 只有對方解得開，而 JWT 本身過期就沒用（10 分鐘）。它跟「對方自己來查狀態」
 * 走同一條路（查詢端點回傳的是同一段密文），所以推的失敗不影響正確性。
 */
export const DECISION_TTL_SECONDS = 600;

/** 結論的 subject：這是「給某筆申請的結論」，不是一般的訪問票。 */
export const DECISION_SUBJECT = "downline.decision";

export interface DownlineDecisionClaims {
  /** `approved` 或 `rejected`。 */
  status: "approved" | "rejected";
  /** 已用對方公鑰封存的憑據（同意時才有）。 */
  sealed?: string;
  iss?: string;
  aud?: string;
  exp?: number;
  iat?: number;
}

/** 簽一張結論 JWT（`issuer`＝這台上線的公開網址）。 */
export async function signDownlineDecision(
  store: PlatformStore,
  masterKey: Buffer,
  issuer: string,
  applicationId: string,
  claims: { status: "approved" | "rejected"; sealed?: string },
): Promise<string> {
  const key = await getActiveJwtKey(store);
  if (!key) throw new Error("JWT key not initialized");
  const privateKey = await importPKCS8(decryptSecret(key.private_pem_enc, masterKey), "EdDSA");
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ status: claims.status, ...(claims.sealed ? { sealed: claims.sealed } : {}) })
    .setProtectedHeader({ alg: "EdDSA", kid: key.kid, typ: "JWT" })
    .setIssuer(issuer)
    .setAudience(applicationId)
    .setSubject(DECISION_SUBJECT)
    .setIssuedAt(now)
    .setExpirationTime(now + DECISION_TTL_SECONDS)
    .sign(privateKey);
}

/**
 * 驗一張結論 JWT。
 *
 * `publicPem` 是**申請時釘住**的上線公鑰（信任的錨）；`applicationId` 綁住這一筆申請。
 * 驗不過（簽章不對、`aud` 不是這一筆、過期）一律 throw —— 呼叫端就當成「沒收到」，
 * 讓定時查詢那條路接手。
 */
export async function verifyDownlineDecision(
  token: string,
  publicPem: string,
  applicationId: string,
): Promise<DownlineDecisionClaims> {
  if (!publicPem) throw new Error("這一筆申請沒有釘住上線的公鑰：不能用推的結論，只能自己去查");
  const publicKey = await importSPKI(publicPem, "EdDSA");
  const { payload } = await jwtVerify(token, publicKey, {
    // 不驗 `iss`：信任的錨是**申請時釘住的那把公鑰**（只對這一筆申請有效，靠 `aud` 綁定）。
    // 上線的公開網址與它對外宣稱的 `iss` 可能不同（反向代理、內外網址不一致），
    // 硬驗那一個字串只會讓「推」在很正常的情況下失效。
    audience: applicationId,
    subject: DECISION_SUBJECT,
    algorithms: ["EdDSA"],
    clockTolerance: 5,
  });
  const status = payload.status;
  if (status !== "approved" && status !== "rejected") {
    throw new Error(`結論 JWT 的 status 不合法：${String(status)}`);
  }
  return {
    status,
    ...(typeof payload.sealed === "string" ? { sealed: payload.sealed } : {}),
  };
}
