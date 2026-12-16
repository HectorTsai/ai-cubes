/**
 * 題庫頁（`/question-banks`）的路由：列出題庫、出題／改題、刪題、開關與新增題庫。
 *
 * ## 為什麼幾乎沒有「跑」的端點
 *
 * 這一頁只管理資料。真正跑題目（抽題、評分、寫 `model_tests`）是深度測試的事，
 * 等那條路接上再來加端點；先把「題目從哪裡來、怎麼編」做出來，跑測才不會被
 * 綁死在一份寫死的陣列上。
 *
 * ## 錯誤處理
 *
 * 表單驗證失敗**不 302**：把剛剛送出的值與錯誤一起畫回頁面（200，
 * `cache-control: no-store`）。題幹與判定 JSON 都很長，redirect 會把它們弄丟，
 * 使用者只會看到一句「格式錯誤」然後重打。
 *
 * 新增／刪除這種「成功就好、失敗沒什麼好重打」的動作才 302 帶 `?ok=`／`?error=`。
 *
 * @module
 */

import { Hono } from "hono";
import type { Context } from "hono";
import { writeAudit } from "@aicubes/kernel";
import type { Deps } from "../config";
import type { AppEnv } from "../middleware/session";
import { requireOwner } from "../middleware/session";
import {
  createBank,
  createQuestion,
  deleteBank,
  deleteQuestion,
  emptyQuestionForm,
  findCustomQuestion,
  listQuestionBanks,
  parseBankInput,
  parseQuestionInput,
  questionBankExists,
  questionFormValues,
  questionToForm,
  setQuestionEnabled,
  updateQuestion,
} from "../services/question-banks";
import type { QuestionFormValues } from "../services/question-banks";
import { questionBankPage } from "../views/question-bank";
import { t } from "../i18n";

/** 表單送進來的文字欄位；`File` 一律當空字串。 */
function field(body: Record<string, string | File>, key: string): string {
  const value = body[key];
  return typeof value === "string" ? value.trim() : "";
}

export function questionBankRoutes(deps: Deps) {
  const router = new Hono<AppEnv>();

  /** 把「表單失敗」畫回頁面：值留著、錯誤畫在表單上方。 */
  async function renderFormError(c: Context<AppEnv>, values: QuestionFormValues, message: string) {
    const user = requireOwner(c);
    const banks = await listQuestionBanks(deps.store);
    return c.html(
      questionBankPage({
        user,
        banks,
        values,
        editing: values.id !== "",
        error: null,
        formError: message,
      }),
      200,
      { "cache-control": "no-store" },
    );
  }

  router.get("/question-banks", async (c) => {
    const user = requireOwner(c);
    const banks = await listQuestionBanks(deps.store);
    const editId = (c.req.query("edit") ?? "").trim();
    let values = emptyQuestionForm(banks);
    let editing = false;
    let error = c.req.query("error") ?? null;
    if (editId) {
      const question = await findCustomQuestion(deps.store, editId);
      if (question) {
        values = questionToForm(question);
        editing = true;
      } else {
        error = t("找不到這道題目：可能已經被刪除，或是內建題目（內建題目不能在這一頁編輯）。");
      }
    }
    return c.html(
      questionBankPage({
        user,
        banks,
        values,
        editing,
        ok: c.req.query("ok") ?? null,
        error,
      }),
    );
  });

  router.post("/question-banks", async (c) => {
    const user = requireOwner(c);
    const body = (await c.req.parseBody()) as Record<string, string | File>;
    const parsed = parseBankInput({
      name: field(body, "name"),
      description: field(body, "description"),
      kind: field(body, "kind"),
    });
    if (!parsed.ok) {
      return c.redirect(`/question-banks?error=${encodeURIComponent(parsed.error)}`);
    }
    const id = await createBank(deps.store, parsed.value);
    await writeAudit(deps.store, {
      actorType: "user",
      actorId: user.id,
      action: "question_bank.create",
      resource: id,
      result: "ok",
    });
    return c.redirect(
      `/question-banks?ok=${encodeURIComponent(`${t("已建立題庫「")}${parsed.value.name}${t("」")}`)}`,
    );
  });

  router.post("/question-banks/:id/delete", async (c) => {
    const user = requireOwner(c);
    const id = c.req.param("id");
    const removed = await deleteBank(deps.store, id);
    if (removed === null) {
      return c.redirect(
        `/question-banks?error=${encodeURIComponent(t("刪不掉：內建題庫不能刪，或這本題庫已經不在了。"))}`,
      );
    }
    await writeAudit(deps.store, {
      actorType: "user",
      actorId: user.id,
      action: "question_bank.delete",
      resource: id,
      result: "ok",
    });
    return c.redirect(
      `/question-banks?ok=${encodeURIComponent(`${t("已刪除題庫（連同")} ${removed} ${t("道題目）")}`)}`,
    );
  });

  // 新增與更新共用同一支：表單帶著 id 就是更新。題目 id 由伺服器給，
  // 不讓表單自己指定「我要改哪一列」以外的東西。
  router.post("/question-banks/questions", async (c) => {
    const user = requireOwner(c);
    const body = (await c.req.parseBody()) as Record<string, string | File>;
    const values = questionFormValues(body);
    const parsed = parseQuestionInput(values);
    if (!parsed.ok) return renderFormError(c, values, parsed.error);
    if (!(await questionBankExists(deps.store, parsed.input.bankId))) {
      return renderFormError(c, values, t("選到的題庫不存在（可能剛剛被刪掉了），請重新選一本。"));
    }
    if (parsed.input.id) {
      const updated = await updateQuestion(deps.store, parsed.input.id, parsed.input);
      if (!updated) {
        return renderFormError(c, values, t("找不到要更新的題目：可能已經被刪除，或那是內建題目。"));
      }
      await writeAudit(deps.store, {
        actorType: "user",
        actorId: user.id,
        action: "question.update",
        resource: parsed.input.id,
        result: "ok",
      });
      return c.redirect(`/question-banks?ok=${encodeURIComponent(t("題目已更新"))}`);
    }
    const id = await createQuestion(deps.store, parsed.input, user.id);
    await writeAudit(deps.store, {
      actorType: "user",
      actorId: user.id,
      action: "question.create",
      resource: id,
      result: "ok",
    });
    return c.redirect(`/question-banks?ok=${encodeURIComponent(t("已新增題目"))}`);
  });

  router.post("/question-banks/questions/:id/toggle", async (c) => {
    const user = requireOwner(c);
    const id = c.req.param("id");
    const question = await findCustomQuestion(deps.store, id);
    if (!question) {
      return c.redirect(
        `/question-banks?error=${encodeURIComponent(t("找不到這道題目：內建題目不能停用。"))}`,
      );
    }
    await setQuestionEnabled(deps.store, id, !question.enabled);
    await writeAudit(deps.store, {
      actorType: "user",
      actorId: user.id,
      action: "question.toggle",
      resource: id,
      result: "ok",
    });
    return c.redirect(
      `/question-banks?ok=${encodeURIComponent(question.enabled ? t("題目已停用") : t("題目已啟用"))}`,
    );
  });

  router.post("/question-banks/questions/:id/delete", async (c) => {
    const user = requireOwner(c);
    const id = c.req.param("id");
    const removed = await deleteQuestion(deps.store, id);
    if (!removed) {
      return c.redirect(
        `/question-banks?error=${encodeURIComponent(t("找不到這道題目：可能已經被刪除，或那是內建題目。"))}`,
      );
    }
    await writeAudit(deps.store, {
      actorType: "user",
      actorId: user.id,
      action: "question.delete",
      resource: id,
      result: "ok",
    });
    return c.redirect(`/question-banks?ok=${encodeURIComponent(t("題目已刪除"))}`);
  });

  return router;
}
