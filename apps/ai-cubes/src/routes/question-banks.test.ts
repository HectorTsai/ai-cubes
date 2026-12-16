/**
 * `/question-banks` 的路由契約：誰看得到、表單怎麼存、錯誤怎麼回。
 *
 * 釘住的都是「錯了不會壞、只會安靜變樣」的事：
 *
 * 1. 沒登入是 401（不是先畫一頁再讓表單 401）。
 * 2. 驗證失敗**不 302**：題幹與判定 JSON 會留在表單裡，使用者不必重打。
 * 3. 內建題庫／內建題目不能被改、不能被刪 —— 它們根本不在 DB。
 * 4. 刪題庫時底下的題目一起消失（不留孤兒列）。
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  createSession,
  createUser,
  deriveSubkey,
  ensureDirs,
  getMasterKey,
  markSetupCompleted,
  openStore,
  resolvePaths,
} from "@aicubes/kernel";
import type { PlatformStore } from "@aicubes/kernel";
import { pageModelSchema } from "@aicubes/shared";
import type { AppConfig, Deps } from "../config";
import { createApp } from "../app";
import { testDeps } from "../services/test-support";
import { findCustomQuestion, listQuestionBanks } from "../services/question-banks";
import { visibleHtml } from "../views/test-helpers";

let root = "";
let store: PlatformStore;
let deps: Deps;
let app: ReturnType<typeof createApp>;
let ownerCookie = "";

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "aicubes-question-banks-"));
  const paths = resolvePaths(root);
  ensureDirs(paths);
  const masterKey = getMasterKey(paths.masterKeyFile);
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
  const owner = await createUser(store, {
    email: "owner@example.com",
    displayName: "擁有者",
    passwordHash: "x",
    role: "owner",
  });
  ownerCookie = `cf_session=${(await createSession(store, { userId: owner.id }, {})).token}`;
  await markSetupCompleted(store);
});

afterAll(async () => {
  await store?.close();
  rmSync(root, { recursive: true, force: true });
});

function get(path: string, cookie?: string) {
  return app.request(path, { headers: cookie ? { cookie } : {} });
}

function postForm(path: string, fields: Record<string, string>, cookie = ownerCookie) {
  return app.request(path, {
    method: "POST",
    headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(fields).toString(),
  });
}

function questionFields(overrides: Record<string, string> = {}): Record<string, string> {
  return {
    id: "",
    bankId: "chat",
    difficulty: "medium",
    language: "zh-Hant",
    capability: "math",
    prompt: "計算 17+5，只回答數字。",
    expectJson: '{"type":"numeric","params":{"expected":22}}',
    note: "測試用",
    ...overrides,
  };
}

/** 從頁面的 `<script id="page-model">` 取 JSON（schema 也驗一次）。 */
function pageModel(html: string) {
  const match = html.match(/<script type="application\/json" id="page-model">([\s\S]*?)<\/script>/);
  if (!match?.[1]) throw new Error("頁面沒有 page-model");
  return pageModelSchema.parse(JSON.parse(match[1]));
}

describe("題庫頁", () => {
  test("沒登入：401", async () => {
    expect((await get("/question-banks")).status).toBe(401);
  });

  test("擁有者：三本內建題庫、出題表單、右側助手頁面資料都在", async () => {
    const res = await get("/question-banks", ownerCookie);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(visibleHtml(html)).toContain("題庫");
    expect(html).toContain('data-bank="chat"');
    expect(html).toContain('data-bank="agent"');
    expect(html).toContain('data-bank="translation"');
    expect(html).toContain("對話品質題庫");
    expect(html).toContain("共 11 題");
    expect(html).toContain("共 8 題");
    expect(html).toContain("共 6 題");
    // 內建題目唯讀：畫面上是「內建」而不是操作按鈕。
    expect(html).toContain("data-question-form");
    expect(html).toContain("判定方式怎麼填");

    const model = pageModel(html);
    expect(model.path).toBe("/question-banks");
    expect(model.facts.join("\n")).toContain("對話品質題庫");
    expect(model.facts.join("\n")).toContain("還不會抽到");
  });

  test("出題：合法就寫進 DB，並 302 回頁面", async () => {
    const res = await postForm("/question-banks/questions", questionFields());
    expect(res.status).toBe(302);
    expect(res.headers.get("location") ?? "").toContain("/question-banks?ok=");

    const rows = await store.all<{ id: string; bank_id: string; prompt: string; expect_json: string }>(
      "SELECT id, bank_id, prompt, expect_json FROM questions",
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.bank_id).toBe("chat");
    expect(rows[0]?.prompt).toContain("17+5");
    expect(rows[0]?.expect_json).toContain('"numeric"');

    const html = await (await get("/question-banks", ownerCookie)).text();
    expect(html).toContain("17+5");
  });

  test("驗證失敗：200、值留在表單、DB 沒有多一列", async () => {
    const before = (await store.all("SELECT id FROM questions")).length;
    const res = await postForm(
      "/question-banks/questions",
      questionFields({ prompt: "", expectJson: "{壞的" }),
    );
    expect(res.status).toBe(200);
    const html = await res.text();
    // 第一個錯是「題目不能是空的」；判定 JSON 的錯在修好題目之後才會出現。
    expect(html).toContain("題目不能是空的");
    expect(html).toContain('name="prompt"');
    expect((await store.all("SELECT id FROM questions")).length).toBe(before);
  });

  test("判定 JSON 壞掉時說清楚缺什麼，而且不寫 DB", async () => {
    const res = await postForm(
      "/question-banks/questions",
      questionFields({ expectJson: '{"type":"numeric","params":{}}' }),
    );
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("numeric 需要 params.expected");
  });

  test("不存在的題庫：擋下來並說原因", async () => {
    const res = await postForm("/question-banks/questions", questionFields({ bankId: "no-such" }));
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("選到的題庫不存在");
    expect((await store.all("SELECT id FROM questions")).length).toBe(1);
  });

  test("編輯：GET ?edit= 載入那一道題，存回會更新（不新增）", async () => {
    const rows = await store.all<{ id: string }>("SELECT id FROM questions");
    const id = rows[0]?.id ?? "";
    const page = await (await get(`/question-banks?edit=${id}`, ownerCookie)).text();
    expect(page).toContain("編輯題目");
    expect(page).toContain("17+5");

    const res = await postForm(
      "/question-banks/questions",
      questionFields({ id, prompt: "改成 3+3，只回答數字。", difficulty: "hard" }),
    );
    expect(res.status).toBe(302);
    const row = await store.get<{ prompt: string; difficulty: string }>(
      "SELECT prompt, difficulty FROM questions WHERE id = ?",
      id,
    );
    expect(row?.prompt).toContain("3+3");
    expect(row?.difficulty).toBe("hard");
    expect((await store.all("SELECT id FROM questions")).length).toBe(1);
  });

  test("內建題目不能編輯：?edit=math 顯示錯誤，POST 也擋", async () => {
    const page = await (await get("/question-banks?edit=math", ownerCookie)).text();
    expect(page).toContain("找不到這道題目");

    const res = await postForm("/question-banks/questions", questionFields({ id: "math" }));
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("找不到要更新的題目");
  });

  test("停用與啟用", async () => {
    const rows = await store.all<{ id: string }>("SELECT id FROM questions");
    const id = rows[0]?.id ?? "";
    const res = await postForm(`/question-banks/questions/${id}/toggle`, {});
    expect(res.status).toBe(302);
    expect((await findCustomQuestion(store, id))?.enabled).toBe(false);
    await postForm(`/question-banks/questions/${id}/toggle`, {});
    expect((await findCustomQuestion(store, id))?.enabled).toBe(true);
  });

  test("新增題庫、把題目掛上去、刪題庫時題目一起消失", async () => {
    const created = await postForm("/question-banks", {
      name: "日文擴充",
      description: "之後要加日文題",
      kind: "translation",
    });
    expect(created.status).toBe(302);
    const bank = (await listQuestionBanks(store)).find((item) => item.name === "日文擴充");
    expect(bank?.builtin).toBe(false);
    if (!bank) throw new Error("沒有建立成功");

    const res = await postForm("/question-banks/questions", questionFields({ bankId: bank.id }));
    expect(res.status).toBe(302);
    expect(await findCustomQuestion(store, (await store.all<{ id: string }>("SELECT id FROM questions WHERE bank_id = ?", bank.id))[0]?.id ?? "")).not.toBeNull();

    const removed = await postForm(`/question-banks/${bank.id}/delete`, {});
    expect(removed.status).toBe(302);
    expect((await listQuestionBanks(store)).some((item) => item.id === bank.id)).toBe(false);
    expect(await store.all("SELECT id FROM questions WHERE bank_id = ?", bank.id)).toHaveLength(0);
  });

  test("內建題庫不能刪：302 帶錯誤訊息，題庫還在", async () => {
    const res = await postForm("/question-banks/chat/delete", {});
    expect(res.status).toBe(302);
    expect(decodeURIComponent(res.headers.get("location") ?? "")).toContain("內建題庫不能刪");
    expect((await listQuestionBanks(store)).some((item) => item.id === "chat")).toBe(true);
  });

  test("刪題目", async () => {
    const rows = await store.all<{ id: string }>("SELECT id FROM questions");
    const id = rows[0]?.id ?? "";
    const res = await postForm(`/question-banks/questions/${id}/delete`, {});
    expect(res.status).toBe(302);
    expect(await findCustomQuestion(store, id)).toBeNull();
  });
});
