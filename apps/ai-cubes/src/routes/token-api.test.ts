/**
 * `POST /v1/token`（v8.61）：用**裝置憑證**換一張短期存取權杖。
 *
 * 這一條守的是**風險上限**，不是功能：
 * - 票必須比裝置憑證短命（`expires_in` 收斂）。
 * - 票不能換票（否則是無限續命）。
 * - 票的範圍只能是裝置憑證的子集（否則是提權）。
 * - 裝置一解除配對／金鑰一撤銷，已經發出去的票立刻失效（否則是「撤銷假的」）。
 *
 * 走真的 HTTP 路徑：這些判斷分散在路由（scope）、服務（查裝置與金鑰）、kernel
 * （驗簽章），只測其中一層會漏掉「scope 沒設好卻照樣打得到」。
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { SignJWT, importPKCS8 } from "jose";
import {
  decryptSecret,
  deriveSubkey,
  ensureDirs,
  ensureJwtKey,
  getActiveJwtKey,
  getMasterKey,
  openStore,
  resolvePaths,
  getRobotApiKey,
  revokeApiKey,
} from "@aicubes/kernel";
import type { PlatformStore } from "@aicubes/kernel";
import {
  ACCESS_TOKEN_AUDIENCE,
  ACCESS_TOKEN_ISSUER,
  ROBOT_API_KEY_SCOPES,
} from "@aicubes/kernel";
import type { AppConfig, Deps } from "../config";
import { createApp } from "../app";
import { pairTestDevice, testDeps } from "../services/test-support";

let root: string;
let store: PlatformStore;
let deps: Deps;
let app: ReturnType<typeof createApp>;
let deviceToken = "";
let masterKey: Buffer;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "aicubes-token-api-"));
  const paths = resolvePaths(root);
  ensureDirs(paths);
  masterKey = getMasterKey(paths.masterKeyFile);
  store = await openStore(paths.systemDb);
  deps = testDeps(store, {
    port: 0,
    hostname: "127.0.0.1",
    publicUrl: "http://localhost:7000",
    internalPort: 0,
    nodeId: "test",
    paths,
    masterKey,
    apiKeyPepper: deriveSubkey(masterKey, "api-key-pepper"),
    masterKeyFile: paths.masterKeyFile,
  } as AppConfig);
  app = createApp(deps);
  await ensureJwtKey(store, masterKey, paths.jwtPublicPem);
  // v8.63：換票的入口是裝置憑證（api key 連 `/v1/*` 都進不來）。
  deviceToken = (
    await pairTestDevice(store, deps, {
      name: "機器人",
      scopes: [...ROBOT_API_KEY_SCOPES],
    })
  ).token;
});

afterAll(async () => {
  await store.close();
  rmSync(root, { recursive: true, force: true });
});

function exchange(body?: unknown, key?: string) {
  return app.request("/v1/token", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(key ? { authorization: `Bearer ${key}` } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

/** 拿一張票去打公開插槽：**權杖一律 403**（資料門只認根金鑰）。 */
function callSlot(key: string) {
  return app.request("/v1/slots/db/collections", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
    body: "{}",
  });
}

describe("POST /v1/token", () => {
  test("沒有憑證 → 401", async () => {
    const res = await exchange();
    expect(res.status).toBe(401);
    expect((await res.json()).error.code).toBe("auth.invalid_key");
  });

  test("格式對但簽章不對的 JWT → 401", async () => {
    const res = await exchange(undefined, "aaa.bbb.ccc");
    expect(res.status).toBe(401);
  });

  test("裝置憑證 → 換到票（預設 900 秒、三個部分）", async () => {
    const res = await exchange(undefined, deviceToken);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.token_type).toBe("Bearer");
    expect(body.expires_in).toBe(900);
    expect(body.access_token.split(".")).toHaveLength(3);
    // 不指定 scopes ＝ 裝置憑證的全部**減掉 slots:invoke**（權杖永遠碰不到資料門）
    expect(body.scope.split(" ").sort()).toEqual(
      ROBOT_API_KEY_SCOPES.filter((scope) => scope !== "slots:invoke").sort(),
    );
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  test("票不能呼叫插槽（資料門只認裝置憑證）", async () => {
    const token = (await (await exchange(undefined, deviceToken)).json()).access_token;
    const res = await callSlot(token);
    expect(res.status).toBe(403);
    expect((await res.json()).error.code).toBe("auth.token_scope");
  });

  test("裝置憑證可以呼叫插槽（同樣的路徑，沒安裝 → 404）", async () => {
    const res = await callSlot(deviceToken);
    expect(res.status).toBe(404);
  });

  test("票可以收窄範圍；收窄後沒有的 scope 就是 403", async () => {
    const res = await exchange({ scopes: ["runs:create"] }, deviceToken);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.scope).toBe("runs:create");
    const models = await app.request("/v1/models", {
      headers: { authorization: `Bearer ${body.access_token}` },
    });
    expect(models.status).toBe(403);
  });

  test("要求裝置憑證沒有的 scope → 403（提權）", async () => {
    const res = await exchange({ scopes: ["admin:all"] }, deviceToken);
    expect(res.status).toBe(403);
    expect((await res.json()).error.code).toBe("auth.forbidden");
  });

  test("要求 slots:invoke → 403（權杖不發資料門的票）", async () => {
    const res = await exchange({ scopes: ["slots:invoke"] }, deviceToken);
    expect(res.status).toBe(403);
    expect((await res.json()).error.code).toBe("auth.token_scope");
  });

  test("ttl 收斂：太少 → 60、太多 → 3600", async () => {
    const low = await (await exchange({ ttl: 10 }, deviceToken)).json();
    expect(low.expires_in).toBe(60);
    const high = await (await exchange({ ttl: 99_999 }, deviceToken)).json();
    expect(high.expires_in).toBe(3600);
  });

  test("拿票換票 → 403（不能無限續命）", async () => {
    const token = (await (await exchange(undefined, deviceToken)).json()).access_token;
    const res = await exchange(undefined, token);
    expect(res.status).toBe(403);
    expect((await res.json()).error.code).toBe("auth.token_exchange_forbidden");
  });

  test("過期的票 → 401（用手工簽的過期票驗）", async () => {
    const key = await getActiveJwtKey(store);
    const privateKey = await importPKCS8(decryptSecret(key!.private_pem_enc, masterKey), "EdDSA");
    const expired = await new SignJWT({ scopes: ["runs:create"], token_kind: "access" })
      .setProtectedHeader({ alg: "EdDSA", kid: key!.kid, typ: "JWT" })
      .setIssuer(ACCESS_TOKEN_ISSUER)
      .setAudience(ACCESS_TOKEN_AUDIENCE)
      .setSubject("ak_x")
      .setIssuedAt(Math.floor(Date.now() / 1000) - 7200)
      .setExpirationTime(Math.floor(Date.now() / 1000) - 3600)
      .sign(privateKey);
    const res = await callSlot(expired);
    expect(res.status).toBe(401);
    expect((await res.json()).error.code).toBe("auth.invalid_key");
  });

  test("金鑰撤銷後，先前發出的票立刻失效", async () => {
    const issued = await (await exchange(undefined, deviceToken)).json();
    // 票本來就不能打插槽（403）；撤銷之後要變成 401
    expect((await callSlot(issued.access_token)).status).toBe(403);
    const row = await getRobotApiKey(store);
    expect(await revokeApiKey(store, row!.id)).toBe(true);
    const after = await callSlot(issued.access_token);
    expect(after.status).toBe(401);
  });
});
