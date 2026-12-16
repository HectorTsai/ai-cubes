/**
 * 裝置配對（v8.63）：`POST /v1/device/pair`、`/admin/keys/pairing/approve`、
 * `POST /v1/device/pair` 換簽章、解除配對，以及「重新產生金鑰前必須先解除配對」。
 *
 * 這一條守的還是**風險上限**，不是功能：
 *
 * - 註冊要 api key，但**光有 api key 什麼都打不開** —— 它只能送出一筆 pending。
 * - 核准要瀏覽器 session ＋ 一組「只出現在那台機器 log 上」的配對碼。
 * - 簽章**只發一次**；再要一次是 409（不然洩漏的 api key 就能重新要一張）。
 * - 解除配對＝簽章下一個請求就 401（不是「等它過期」）。
 * - 有已核准裝置時**不能重新產生金鑰**（一台機器人一把金鑰、一個裝置）。
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  ROBOT_API_KEY_SCOPES,
  closePairingWindow,
  createApiKey,
  createSession,
  createUser,
  deriveSubkey,
  ensureDirs,
  ensureJwtKey,
  getApprovedDevice,
  getMasterKey,
  listDevices,
  openPairingWindow,
  openStore,
  registerDevice,
  resolvePaths,
} from "@aicubes/kernel";
import type { PlatformStore } from "@aicubes/kernel";
import type { AppConfig, Deps } from "../config";
import { createApp } from "../app";
import { testDeps } from "../services/test-support";

let root: string;
let store: PlatformStore;
let deps: Deps;
let app: ReturnType<typeof createApp>;
let ownerCookie = "";
let robotKey = "";
let deviceToken = "";
let masterKey: Buffer;

const CODE = "314159";

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "aicubes-device-"));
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

  const owner = await createUser(store, {
    email: "owner@example.com",
    displayName: "擁有者",
    passwordHash: "x",
    role: "owner",
  });
  ownerCookie = `cf_session=${(await createSession(store, { userId: owner.id }, {})).token}`;
});

afterAll(async () => {
  await store.close();
  rmSync(root, { recursive: true, force: true });
});

function pair(body: { api_key?: string; name?: string; code?: string }) {
  return app.request("/v1/device/pair", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function register(name: string, apiKey = robotKey, code = CODE) {
  return pair({ api_key: apiKey, name, code });
}

function admin(path: string, form?: Record<string, string>) {
  return app.request(path, {
    method: "POST",
    headers: {
      cookie: ownerCookie,
      ...(form ? { "content-type": "application/x-www-form-urlencoded" } : {}),
    },
    ...(form ? { body: new URLSearchParams(form).toString() } : {}),
  });
}

function approve(code = CODE) {
  return admin("/admin/keys/pairing/approve", { code });
}

describe("裝置配對", () => {
  test("還沒有 API Key：送申請直接 401（那把金鑰不存在）", async () => {
    const res = await pair({ api_key: "sk_live_nope_nope_nope", name: "prod-backend", code: CODE });
    expect(res.status).toBe(401);
    expect((await res.json()).error.code).toBe("auth.invalid_key");
  });

  test("有金鑰但窗口沒開：403 pairing.closed", async () => {
    const created = await createApiKey(
      store,
      "owner@example.com",
      { name: "機器人 API Key", scopes: [...ROBOT_API_KEY_SCOPES] },
      deps.config.apiKeyPepper,
    );
    robotKey = created.plain;
    await closePairingWindow(store);

    const res = await register("prod-backend");
    expect(res.status).toBe(403);
    expect((await res.json()).error.code).toBe("pairing.closed");
  });

  test("配對碼不是 6 位數字 → 400（不要讓打錯的碼變成一次申請）", async () => {
    await openPairingWindow(store);
    const short = await register("prod-backend", robotKey, "12");
    expect(short.status).toBe(400);
    const letters = await register("prod-backend", robotKey, "abcdef");
    expect(letters.status).toBe(400);
  });

  test("窗口開著：申請變成一筆 pending；重送同一組碼不會多一列", async () => {
    const res = await register("prod-backend");
    expect(res.status).toBe(202);
    const body = await res.json();
    expect(body.status).toBe("pending");
    expect(body.device).toBe("prod-backend");

    const again = await register("prod-backend");
    expect(again.status).toBe(202);
    expect((await listDevices(store)).filter((device) => device.status === "pending")).toHaveLength(
      1,
    );
  });

  test("長時間沒人理的 pending 不會無限長：上限 5 筆，第 6 筆 429", async () => {
    // 前面已經有 1 筆；再鋪 4 筆別人的申請，剛好滿 5。
    //
    // 這裡直接寫 `devices`（不經過 api key）：一台機器人只有一把金鑰，硬造四把
    // 會把後面的「重新產生」測試弄髒 —— 要驗的只是 pending 的數量上限。
    for (let index = 0; index < 4; index += 1) {
      await registerDevice(store, {
        name: `dev-${index}`,
        apiKeyId: `ak_intruder_${index}`,
        code: `10000${index}`,
      });
    }
    const overflow = await register("dev-overflow", robotKey, "999999");
    expect(overflow.status).toBe(429);
    expect((await overflow.json()).error.code).toBe("pairing.too_many");
  });

  test("碼不對不能核准（打錯的碼只會得到一句話，不會核准別人的申請）", async () => {
    const res = await approve("000000");
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toContain("error=");
    expect(await getApprovedDevice(store)).toBeNull();
  });

  test("核准：一台被核准，其他 pending 一起作廢", async () => {
    const pending = (await listDevices(store)).filter((device) => device.status === "pending");
    expect(pending).toHaveLength(5);

    const res = await approve();
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toContain("ok=");

    const approved = await getApprovedDevice(store);
    expect(approved?.name).toBe("prod-backend");
    const after = await listDevices(store);
    expect(after.filter((device) => device.status === "pending")).toHaveLength(0);
    expect(after.filter((device) => device.status === "revoked").length).toBeGreaterThanOrEqual(4);
  });

  test("核准之後：輪詢拿到簽章，而且只發一次", async () => {
    const res = await register("prod-backend");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.status).toBe("approved");
    expect(body.token.split(".")).toHaveLength(3);
    expect(body.token_type).toBe("Bearer");
    deviceToken = body.token;

    const again = await register("prod-backend");
    expect(again.status).toBe(409);
    expect((await again.json()).error.code).toBe("pairing.token_issued");
  });

  test("簽章可以打 /v1/*；api key 不行（它只是配對用的識別碼）", async () => {
    const withKey = await app.request("/v1/models", {
      headers: { authorization: `Bearer ${robotKey}` },
    });
    expect(withKey.status).toBe(401);
    expect((await withKey.json()).error.code).toBe("auth.invalid_key");

    // 簽章過得了認證：這裡沒有 ai 插槽，所以是 502 而不是 401。
    const withToken = await app.request("/v1/models", {
      headers: { authorization: `Bearer ${deviceToken}` },
    });
    expect(withToken.status).toBe(502);
    expect((await withToken.json()).error.code).toBe("agent.unavailable");
  });

  test("有已核准裝置時不能重新產生金鑰（要先解除配對）", async () => {
    const res = await admin("/admin/keys/rotate");
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toContain("error=");
  });

  test("解除配對：整支 `/v1/*` 回到 404，之後才能重新產生金鑰", async () => {
    const approved = await getApprovedDevice(store);
    expect(approved).not.toBeNull();

    const res = await admin(`/admin/keys/devices/${approved!.id}/revoke`);
    expect(res.status).toBe(302);
    expect(await getApprovedDevice(store)).toBeNull();

    // 沒有已核准的裝置＝這台機器人的 API 又不存在了（連「你的憑證是誰」都不回答）。
    const after = await app.request("/v1/models", {
      headers: { authorization: `Bearer ${deviceToken}` },
    });
    expect(after.status).toBe(404);

    // 解除後重新產生：真的換了一把（回的是「新的 API Key 已產生」那一頁）。
    const rotate = await admin("/admin/keys/rotate");
    expect(rotate.status).toBe(200);
    const html = await rotate.text();
    expect(html).toContain("新的 API Key 已產生");
    const match = html.match(/sk_live_[A-Za-z0-9_-]{20,}/);
    expect(match).not.toBeNull();
    expect(match![0]).not.toBe(robotKey);
    robotKey = match![0];
  });

  test("新金鑰產生後：舊裝置還是 revoked，配對可以重新開始（舊簽章回不來）", async () => {
    expect(await getApprovedDevice(store)).toBeNull();
    const stale = await app.request("/v1/models", {
      headers: { authorization: `Bearer ${deviceToken}` },
    });
    expect(stale.status).toBe(404);

    await openPairingWindow(store);
    const res = await register("proxy-2", robotKey, "271828");
    expect(res.status).toBe(202);
    expect((await res.json()).status).toBe("pending");
  });
});
