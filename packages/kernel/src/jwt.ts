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

/**
 * 對外 API 的**短期存取權杖**（v8.61）。
 *
 * ## 為什麼要有它
 *
 * 機器人 API Key 是一把**永久**的根憑證：只存 hash 是好事，但一旦被寫進前端
 * 或 commit 進 repo，就等於把後端身分公開了。短期權杖把「長期秘密」與「每次
 * 呼叫用的憑證」拆開：根金鑰只在後端換票，前端拿到的票 15 分鐘就爛掉。
 *
 * ## 與既有 JWT 的分工
 *
 * 這裡的 `iss`／`aud` 與 `signEnvelope()`（內部宿主信封，`aud` 不同）、
 * `signDownlineDecision()`（上下線結論）都不同，不會互相冒用；`token_kind`
 * 再多一層保險 —— 拿內部信封來當存取權杖會過不了 `jwtVerify` 的 `aud`，
 * 拿結論 JWT 也一樣。
 *
 * ## 撤銷
 *
 * 無狀態 JWT 不能個別撤銷，所以**壽命就是撤銷機制**：預設 900 秒、上限 1 小時。
 * 根金鑰被撤銷／過期時，先前發出的權杖一併失效（驗證端每次都會回頭查根金鑰）。
 */
export const ACCESS_TOKEN_ISSUER = "aicubes.robot";
export const ACCESS_TOKEN_AUDIENCE = "aicubes.api";
export const ACCESS_TOKEN_TTL_DEFAULT_SECONDS = 900;
export const ACCESS_TOKEN_TTL_MIN_SECONDS = 60;
export const ACCESS_TOKEN_TTL_MAX_SECONDS = 3600;

export interface AccessTokenClaims {
  /** 簽發這張票的根金鑰（`api_keys.id`）。 */
  sub: string;
  scopes: string[];
  jti: string;
  exp: number;
  iat: number;
}

/** 把要求的 TTL 收進合法區間；沒給就用預設 15 分鐘。 */
export function clampAccessTokenTtl(seconds?: number | null): number {
  if (seconds === undefined || seconds === null || Number.isNaN(seconds)) {
    return ACCESS_TOKEN_TTL_DEFAULT_SECONDS;
  }
  return Math.min(
    ACCESS_TOKEN_TTL_MAX_SECONDS,
    Math.max(ACCESS_TOKEN_TTL_MIN_SECONDS, Math.floor(seconds)),
  );
}

export async function signAccessToken(
  store: PlatformStore,
  masterKey: Buffer,
  input: { apiKeyId: string; scopes: string[]; ttlSeconds?: number | null; jti?: string },
): Promise<{ token: string; jti: string; expiresAt: number; ttlSeconds: number }> {
  const key = await getActiveJwtKey(store);
  if (!key) throw new Error("JWT key not initialized");
  const ttl = clampAccessTokenTtl(input.ttlSeconds);
  const privateKey = await importPKCS8(decryptSecret(key.private_pem_enc, masterKey), "EdDSA");
  const now = Math.floor(Date.now() / 1000);
  const jti = input.jti ?? newId("jti");
  const token = await new SignJWT({ scopes: input.scopes, token_kind: "access" })
    .setProtectedHeader({ alg: "EdDSA", kid: key.kid, typ: "JWT" })
    .setIssuer(ACCESS_TOKEN_ISSUER)
    .setAudience(ACCESS_TOKEN_AUDIENCE)
    .setSubject(input.apiKeyId)
    .setJti(jti)
    .setIssuedAt(now)
    .setNotBefore(now)
    .setExpirationTime(now + ttl)
    .sign(privateKey);
  return { token, jti, expiresAt: Date.now() + ttl * 1000, ttlSeconds: ttl };
}

/**
 * 驗一張存取權杖。簽章對、`iss`／`aud` 對、沒過期、而且真的是存取權杖才回傳。
 *
 * **這裡不查根金鑰**：撤銷與否由呼叫端查（它才有 `api_keys` 的查詢語意）。
 * 純函式只回答「這張票是不是我們簽的、還沒過期」。
 */
export async function verifyAccessToken(
  store: PlatformStore,
  token: string,
): Promise<AccessTokenClaims> {
  const key = await getActiveJwtKey(store);
  if (!key) throw new Error("JWT key not initialized");
  const publicKey = await importSPKI(key.public_pem, "EdDSA");
  const { payload } = await jwtVerify(token, publicKey, {
    issuer: ACCESS_TOKEN_ISSUER,
    audience: ACCESS_TOKEN_AUDIENCE,
    algorithms: ["EdDSA"],
    clockTolerance: 5,
  });
  if (payload.token_kind !== "access") throw new Error("這不是存取權杖");
  if (typeof payload.sub !== "string" || !payload.sub) throw new Error("權杖沒有 sub");
  const scopes = payload.scopes;
  if (!Array.isArray(scopes) || scopes.some((scope) => typeof scope !== "string")) {
    throw new Error("權杖的 scopes 不合法");
  }
  return {
    sub: payload.sub,
    scopes: scopes as string[],
    jti: String(payload.jti ?? ""),
    exp: Number(payload.exp ?? 0),
    iat: Number(payload.iat ?? 0),
  };
}

/**
 * **裝置憑證**：App 配對成功後拿到的簽章（v8.63）。
 *
 * ## 為什麼是簽章而不是「api key 加密後傳回」
 *
 * api key 本來就只是識別碼，加密沒有任何意義 —— 它能做的事，平台一查就知道；
 * 不能做的事，加密也不會讓它能做。真正要的是「一張平台簽過的、帶得出身分的票」：
 * 誰簽的（平台）、給誰（這把金鑰、這台裝置）、能幹嘛（scopes）、什麼時候過期。
 *
 * ## 與其他 JWT 的分工
 *
 * `aud` 與內部信封（`signEnvelope`）、存取權杖（`signAccessToken`）都不同，
 * `token_kind` 再多一層保險：任何一張拿去冒充另一種都會被擋掉。
 *
 * ## 期限
 *
 * **預設沒有 `exp`**：每個請求都會回查裝置與金鑰（撤銷是即時的），過期時間
 * 在這裡只會變成「每年要重配對一次」的儀式。想要硬期限的話把下面的常數改成
 * 秒數就好，簽發端會自動加上 `exp`。
 */
export const DEVICE_TOKEN_ISSUER = "aicubes.robot";
export const DEVICE_TOKEN_AUDIENCE = "aicubes.device";
/** `null` ＝不設 `exp`（見上面的說明）。 */
export const DEVICE_TOKEN_TTL_SECONDS: number | null = null;

export interface DeviceTokenClaims {
  /** 這張票代表哪把金鑰（`api_keys.id`）。 */
  apiKeyId: string;
  /** 哪一台裝置（`devices.id`）。撤銷裝置＝這張票立刻不能用。 */
  deviceId: string;
  name: string;
  scopes: string[];
  iat: number;
  exp: number | null;
}

export async function signDeviceToken(
  store: PlatformStore,
  masterKey: Buffer,
  input: { apiKeyId: string; deviceId: string; name: string; scopes: string[] },
): Promise<{ token: string; expiresAt: number | null }> {
  const key = await getActiveJwtKey(store);
  if (!key) throw new Error("JWT key not initialized");
  const privateKey = await importPKCS8(decryptSecret(key.private_pem_enc, masterKey), "EdDSA");
  const now = Math.floor(Date.now() / 1000);
  let jwt = new SignJWT({
    scopes: input.scopes,
    name: input.name,
    did: input.deviceId,
    token_kind: "device",
  })
    .setProtectedHeader({ alg: "EdDSA", kid: key.kid, typ: "JWT" })
    .setIssuer(DEVICE_TOKEN_ISSUER)
    .setAudience(DEVICE_TOKEN_AUDIENCE)
    .setSubject(input.apiKeyId)
    .setIssuedAt(now)
    .setNotBefore(now);
  if (DEVICE_TOKEN_TTL_SECONDS !== null) {
    jwt = jwt.setExpirationTime(now + DEVICE_TOKEN_TTL_SECONDS);
  }
  return {
    token: await jwt.sign(privateKey),
    expiresAt: DEVICE_TOKEN_TTL_SECONDS === null ? null : Date.now() + DEVICE_TOKEN_TTL_SECONDS * 1000,
  };
}

/**
 * 驗一張裝置憑證。**這裡只驗簽章與形狀**：裝置還核准著嗎、金鑰撤銷了嗎，
 * 由呼叫端回查（它才知道撤銷的語意）。
 */
export async function verifyDeviceToken(
  store: PlatformStore,
  token: string,
): Promise<DeviceTokenClaims> {
  const key = await getActiveJwtKey(store);
  if (!key) throw new Error("JWT key not initialized");
  const publicKey = await importSPKI(key.public_pem, "EdDSA");
  const { payload } = await jwtVerify(token, publicKey, {
    issuer: DEVICE_TOKEN_ISSUER,
    audience: DEVICE_TOKEN_AUDIENCE,
    algorithms: ["EdDSA"],
    clockTolerance: 5,
  });
  if (payload.token_kind !== "device") throw new Error("這不是裝置憑證");
  if (typeof payload.sub !== "string" || !payload.sub) throw new Error("裝置憑證沒有 sub");
  if (typeof payload.did !== "string" || !payload.did) throw new Error("裝置憑證沒有 did");
  const scopes = payload.scopes;
  if (!Array.isArray(scopes) || scopes.some((scope) => typeof scope !== "string")) {
    throw new Error("裝置憑證的 scopes 不合法");
  }
  return {
    apiKeyId: payload.sub,
    deviceId: payload.did,
    name: String(payload.name ?? ""),
    scopes: scopes as string[],
    iat: Number(payload.iat ?? 0),
    exp: payload.exp === undefined ? null : Number(payload.exp),
  };
}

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
