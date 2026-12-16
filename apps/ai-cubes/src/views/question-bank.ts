/**
 * 「題庫」頁（`/question-banks`）：最上面出題，下面是全部題庫。
 *
 * ## 這一頁刻意只是「資料」
 *
 * 它不跑測試、不改門檻、不碰任何插槽。內建題庫唯讀（題目與評分在程式裡），
 * 自訂題目存進 `questions`；「怎麼算對」是一段 JSON（`expect_json`），不是這
 * 一頁自己發明的表單組合 —— 使用者（或右邊的助手）要表達的判定方式比表單欄位
 * 多，硬畫成一格一格只會漏。
 *
 * ## 右邊的助手
 *
 * 這一頁沒有自己的對話框：沿用 `layout()` 的全站右側面板。助手由
 * `page_assistants` 依 `/question-banks` 解析，所以「裝了出題助手」就是把這一頁
 * 對應到它；沒對應就退回全域預設（一般的聊天助手）。這一頁只負責把「有哪些題
 * 庫、表單怎麼填」寫進 `pageModel`，助手才答得出「幫我出一題翻譯題」。
 *
 * @module
 */

import type { PageModel, SessionUser } from "@aicubes/shared";
import { confirmAttr, esc, flashBlock, layout, pageHeader } from "./layout";
import { listFacts } from "./page-facts";
import {
  EXPECT_TYPE_SPECS,
  EXPECT_TYPES,
  QUESTION_BANK_KIND_LABELS,
  QUESTION_BANK_KINDS,
  QUESTION_CAPABILITY_CHOICES,
  QUESTION_DIFFICULTIES,
  QUESTION_DIFFICULTY_LABELS,
  QUESTION_LANGUAGE_SUGGESTIONS,
  bankCounts,
} from "../services/question-banks";
import type {
  QuestionBankView,
  QuestionDifficulty,
  QuestionFormValues,
  QuestionView,
} from "../services/question-banks";
import { t } from "../i18n";

/** 出題表單的預設值（新增時）。 */
export interface QuestionBankPageInput {
  user: SessionUser;
  banks: QuestionBankView[];
  /** 表單目前的值：新增＝空白、編輯＝那一道題、驗證失敗＝剛剛送出的值。 */
  values: QuestionFormValues;
  /** 有 id＝正在編輯（表單標題與按鈕會換）。 */
  editing: boolean;
  ok?: string | null;
  error?: string | null;
  /** 表單自己的錯誤（POST 驗證失敗時畫在表單上方，不是頁首的 flash）。 */
  formError?: string | null;
}

/** 難度的顏色：易＝綠、中＝黃、難＝紅。 */
const DIFFICULTY_TONE: Record<QuestionDifficulty, string> = {
  easy: "badge-success",
  medium: "badge-warning",
  hard: "badge-error",
};

function difficultyBadge(difficulty: QuestionDifficulty): string {
  return `<span class="badge ${DIFFICULTY_TONE[difficulty]} badge-sm" title="${esc(
    QUESTION_DIFFICULTY_LABELS[difficulty],
  )}">${esc(QUESTION_DIFFICULTY_LABELS[difficulty])}</span>`;
}

function languageLabel(code: string): string {
  const found = QUESTION_LANGUAGE_SUGGESTIONS.find((item) => item.code === code);
  return found ? found.label : code;
}

function capabilityLabel(id: string): string {
  if (!id) return "—";
  return QUESTION_CAPABILITY_CHOICES.find((choice) => choice.id === id)?.label ?? id;
}

/** 題幹摘要：清單只露前 80 字，完整題幹放 `title`。 */
function promptExcerpt(prompt: string): string {
  const text = prompt.replace(/\s+/g, " ").trim();
  return text.length > 80 ? `${text.slice(0, 78)}…` : text;
}

/** 一列題目（內建與自訂共用；只有自訂有操作按鈕）。 */
function questionRow(question: QuestionView): string {
  const actions =
    question.source === "builtin"
      ? `<span class="text-xs text-base-content/40" title="${esc(t("內建題目的題幹與評分都在程式裡，不能在這一頁改"))}">${esc(t("內建"))}</span>`
      : `<div class="flex flex-wrap items-center justify-end gap-1">
           <a class="btn btn-ghost btn-xs" href="/question-banks?edit=${encodeURIComponent(question.id)}#question-form">${esc(t("編輯"))}</a>
           <form method="post" action="/question-banks/questions/${encodeURIComponent(question.id)}/toggle">
             <button type="submit" class="btn btn-ghost btn-xs">${question.enabled ? t("停用") : t("啟用")}</button>
           </form>
           <form method="post" action="/question-banks/questions/${encodeURIComponent(question.id)}/delete"
             ${confirmAttr(t("刪除這道題目？此動作無法復原。"))}>
             <button type="submit" class="btn btn-ghost btn-xs text-error-strong">${esc(t("刪除"))}</button>
           </form>
         </div>`;

  return `<tr data-question="${esc(question.id)}">
    <td class="max-w-[26rem]">
      <div class="font-medium">${esc(question.label)}</div>
      <div class="mt-0.5 text-xs text-base-content/60" title="${esc(question.prompt)}">${esc(promptExcerpt(question.prompt))}</div>
    </td>
    <td>${difficultyBadge(question.difficulty)}</td>
    <td class="whitespace-nowrap text-xs" title="${esc(question.language)}">${esc(languageLabel(question.language))}</td>
    <td class="whitespace-nowrap text-xs">${esc(capabilityLabel(question.capability))}</td>
    <td class="whitespace-nowrap text-xs">${esc(question.expectLabel)}</td>
    <td>${
      question.source === "builtin"
        ? `<span class="badge badge-ghost badge-sm">${esc(t("程式"))}</span>`
        : question.enabled
          ? `<span class="badge badge-success badge-sm">${esc(t("已啟用"))}</span>`
          : `<span class="badge badge-neutral badge-sm">${esc(t("已停用"))}</span>`
    }</td>
    <td class="text-right">${actions}</td>
  </tr>`;
}

/** 一本題庫：標題列（名稱／來源／統計）＋題目表。 */
function bankCard(bank: QuestionBankView): string {
  const counts = bankCounts(bank);
  const deleteBank = bank.builtin
    ? ""
    : `<form method="post" action="/question-banks/${encodeURIComponent(bank.id)}/delete"
         ${confirmAttr(t("刪除題庫「{name}」？底下的 {count} 道題目會一起刪掉，無法復原。", { name: bank.name, count: counts.total }))}>
         <button type="submit" class="btn btn-ghost btn-xs text-error-strong">${esc(t("刪除題庫"))}</button>
       </form>`;
  const rows = bank.questions.map(questionRow).join("");
  const body =
    bank.questions.length === 0
      ? `<div class="px-4 py-6 text-center text-sm text-base-content/50">${esc(t("這本題庫還沒有題目。用上面的表單出題，題庫選「"))}${esc(
          bank.name,
        )}${esc(t("」。"))}</div>`
      : `<div class="overflow-x-auto">
           <table class="table" data-bank-table="${esc(bank.id)}">
             <thead><tr>
               <th>${esc(t("題目"))}</th><th>${esc(t("難度"))}</th><th>${esc(t("語言"))}</th><th>${esc(t("能力"))}</th><th>${esc(t("判定"))}</th><th>${esc(t("狀態"))}</th><th class="text-right">${esc(t("操作"))}</th>
             </tr></thead>
             <tbody>${rows}</tbody>
           </table>
         </div>`;
  return `<section class="mt-6 rounded-xl border border-base-300 bg-base-100" data-bank="${esc(bank.id)}">
    <div class="flex flex-wrap items-start justify-between gap-3 border-b border-base-300 px-4 py-3">
      <div class="min-w-0">
        <div class="flex flex-wrap items-center gap-2">
          <h2 class="text-base font-semibold">${esc(bank.name)}</h2>
          ${bank.builtin ? `<span class="badge badge-ghost badge-sm">${esc(t("內建"))}</span>` : `<span class="badge badge-primary badge-sm">${esc(t("自訂"))}</span>`}
          <span class="badge badge-outline badge-sm">${esc(QUESTION_BANK_KIND_LABELS[bank.kind])}</span>
        </div>
        <p class="mt-1 text-xs leading-5 text-base-content/60">${esc(bank.description)}</p>
      </div>
      <div class="flex shrink-0 flex-wrap items-center gap-2 text-xs text-base-content/60">
        <span>${esc(t("共"))} ${counts.total} ${esc(t("題"))}</span>
        <span>${esc(t("易"))} ${counts.easy}${esc(t("／中"))} ${counts.medium}${esc(t("／難"))} ${counts.hard}</span>
        ${deleteBank}
      </div>
    </div>
    ${body}
  </section>`;
}

/** 判定方式的說明（不是 select：型別多、參數形狀各異，畫成表格給人抄）。 */
function expectHelp(): string {
  const rows = EXPECT_TYPES.map((type) => {
    const spec = EXPECT_TYPE_SPECS[type];
    return `<tr>
      <td class="whitespace-nowrap align-top font-mono text-xs">${esc(type)}</td>
      <td class="align-top text-xs">${esc(spec.label)}<div class="text-base-content/50">${esc(spec.hint)}</div></td>
      <td class="align-top"><code class="block whitespace-pre-wrap break-all rounded bg-base-200 px-2 py-1 text-[11px]">${esc(spec.example)}</code></td>
    </tr>`;
  }).join("");
  return `<details class="mt-3 rounded-lg border border-base-300 bg-base-200/40 px-3 py-2">
    <summary class="cursor-pointer text-xs font-medium">${esc(t("判定方式怎麼填？（"))}${EXPECT_TYPES.length} ${esc(t("種，貼進下面的 JSON 框）"))}</summary>
    <div class="mt-2 overflow-x-auto">
      <table class="table"><thead><tr><th>type</th><th>${esc(t("意思"))}</th><th>${esc(t("範例"))}</th></tr></thead><tbody>${rows}</tbody></table>
    </div>
  </details>`;
}

/** 出題表單（新增與編輯共用）。 */
function questionForm(values: QuestionFormValues, banks: QuestionBankView[], editing: boolean): string {
  const bankOptions = banks
    .map(
      (bank) =>
        `<option value="${esc(bank.id)}"${bank.id === values.bankId ? " selected" : ""}>${esc(
          bank.name,
        )}${bank.builtin ? t("（內建）") : ""}</option>`,
    )
    .join("");
  const difficultyOptions = QUESTION_DIFFICULTIES.map(
    (difficulty) =>
      `<option value="${esc(difficulty)}"${difficulty === values.difficulty ? " selected" : ""}>${esc(
        QUESTION_DIFFICULTY_LABELS[difficulty],
      )}${esc(t("（"))}${esc(difficulty)}${esc(t("）"))}</option>`,
  ).join("");
  const capabilityOptions = [
    `<option value=""${values.capability === "" ? " selected" : ""}>${esc(t("未分類"))}</option>`,
    ...QUESTION_CAPABILITY_CHOICES.map(
      (choice) =>
        `<option value="${esc(choice.id)}"${choice.id === values.capability ? " selected" : ""}>${esc(
          choice.label,
        )}</option>`,
    ),
  ].join("");
  const languageList = QUESTION_LANGUAGE_SUGGESTIONS.map(
    (item) => `<option value="${esc(item.code)}">${esc(item.label)}</option>`,
  ).join("");

  return `<form method="post" action="/question-banks/questions" class="mt-4" data-question-form>
    <input type="hidden" name="id" value="${esc(values.id)}" />
    <div class="grid gap-3 md:grid-cols-4">
      <label class="form-control md:col-span-2">
        <span class="label-text text-xs">${esc(t("題庫"))}</span>
        <select class="select select-bordered select-sm w-full" name="bankId">${bankOptions}</select>
      </label>
      <label class="form-control">
        <span class="label-text text-xs">${esc(t("難度"))}</span>
        <select class="select select-bordered select-sm w-full" name="difficulty">${difficultyOptions}</select>
      </label>
      <label class="form-control">
        <span class="label-text text-xs">${esc(t("語言（BCP-47）"))}</span>
        <input class="input input-bordered input-sm w-full" name="language" list="qb-languages" value="${esc(
          values.language,
        )}" placeholder="zh-Hant" />
      </label>
      <label class="form-control md:col-span-2">
        <span class="label-text text-xs">${esc(t("能力標籤"))}</span>
        <select class="select select-bordered select-sm w-full" name="capability">${capabilityOptions}</select>
      </label>
      <label class="form-control md:col-span-2">
        <span class="label-text text-xs">${esc(t("備註（給人看的；例如「這題抓什麼」）"))}</span>
        <input class="input input-bordered input-sm w-full" name="note" maxlength="500" value="${esc(
          values.note,
        )}" placeholder="${esc(t("例：只檢查語氣，不檢查文筆"))}" />
      </label>
    </div>
    <label class="form-control mt-3">
      <span class="label-text text-xs">${esc(t("題目（送給模型的話，上限 2000 字）"))}</span>
      <textarea class="textarea textarea-bordered w-full text-sm" name="prompt" rows="4" maxlength="2000" required placeholder="${esc(t("例：把下面這句話翻成英文，只輸出譯文：貓在睡覺。"))}">${esc(
        values.prompt,
      )}</textarea>
    </label>
    <label class="form-control mt-3">
      <span class="label-text text-xs">${esc(t("判定方式（JSON："))}<code>{"type":"…","params":{…}}</code>${esc(t("）"))}</span>
      <textarea class="textarea textarea-bordered w-full font-mono text-xs" name="expectJson" rows="3" required>${esc(
        values.expectJson,
      )}</textarea>
    </label>
    ${expectHelp()}
    <datalist id="qb-languages">${languageList}</datalist>
    <div class="mt-4 flex items-center gap-2">
      <button type="submit" class="btn btn-primary btn-sm">${editing ? t("儲存題目") : t("新增題目")}</button>
      ${
        editing
          ? `<a class="btn btn-ghost btn-sm" href="/question-banks#question-form">${esc(t("取消"))}</a>`
          : ""
      }
    </div>
  </form>`;
}

/** 新增題庫的表單（收在 details 裡，不跟出題表單搶版面）。 */
function bankForm(): string {
  const kindOptions = QUESTION_BANK_KINDS.map(
    (kind) => `<option value="${esc(kind)}">${esc(QUESTION_BANK_KIND_LABELS[kind])}</option>`,
  ).join("");
  return `<details class="mt-3 rounded-lg border border-base-300">
    <summary class="cursor-pointer px-3 py-2 text-xs font-medium">${esc(t("＋ 新增一本題庫"))}</summary>
    <form method="post" action="/question-banks" class="grid gap-3 px-3 pb-3 md:grid-cols-4">
      <label class="form-control md:col-span-2">
        <span class="label-text text-xs">${esc(t("名稱"))}</span>
        <input class="input input-bordered input-sm w-full" name="name" maxlength="120" required placeholder="${esc(t("例：日文翻譯擴充"))}" />
      </label>
      <label class="form-control">
        <span class="label-text text-xs">${esc(t("種類"))}</span>
        <select class="select select-bordered select-sm w-full" name="kind">${kindOptions}</select>
      </label>
      <label class="form-control">
        <span class="label-text text-xs">${esc(t("說明（選填）"))}</span>
        <input class="input input-bordered input-sm w-full" name="description" maxlength="500" placeholder="${esc(t("這本題庫收什麼"))}" />
      </label>
      <div class="md:col-span-4">
        <button type="submit" class="btn btn-outline btn-sm">${esc(t("建立題庫"))}</button>
      </div>
    </form>
  </details>`;
}

/**
 * 右側助手看得到的事實：有哪幾本題庫、各有幾題、表單怎麼填、判定的型別。
 *
 * 只寫摘要，不寫每一道題的全文 —— 助手要回答「幫我出一題」而不是「把題庫
 * 念一遍」。自訂題目「還沒接上跑測」這件事一定要寫：否則使用者加了題目會以為
 * 分數會變。
 */
function pageModelOf(input: QuestionBankPageInput): PageModel {
  const facts: string[] = [];
  facts.push(
    ...listFacts(
      t("題庫（名稱：來源、題數、難度分布）"),
      input.banks.map((bank) => {
        const counts = bankCounts(bank);
        return `${bank.name}${t("（")}${bank.builtin ? t("內建") : t("自訂")}${t("／")}${QUESTION_BANK_KIND_LABELS[bank.kind]}${t("）：共")} ${counts.total} ${t("題（易")} ${counts.easy}${t("、中")} ${counts.medium}${t("、難")} ${counts.hard}${t("）")}`;
      }),
    ),
  );
  facts.push(
    t("出題：最上面的表單選題庫、難度（易／中／難）、語言（BCP-47 代碼）、能力標籤，填題目與判定方式 JSON，再按新增題目。"),
    `${t("判定方式是一段 JSON：{\"type\":\"…\",\"params\":{…}}；型別有")} ${EXPECT_TYPES.join(t("、"))}${t("。頁面上的「判定方式怎麼填？」有每一種的範例。")}`,
    t("難度只是給畫面看的標籤，不影響任何門檻；語言記的是題目原文的語言（翻譯題不是記譯文）。"),
    t("自訂題目目前只寫進資料庫：模型測試頁的固定題組還不會抽到它們，等深度測試接上跑測流程才會用到。"),
    t("內建題庫（對話／代理／翻譯）的題目與評分都在程式裡，這一頁唯讀；要加題請用自訂題庫。"),
    t("右邊的對話框可以協助出題：在「助手」把這一頁（/question-banks）對應到出題助手，沒對應就是全域預設的聊天助手。"),
  );
  const editing = input.editing ? t("編輯模式：表單目前載入一道既有題目，按儲存題目會覆蓋它。") : t("新增模式：表單是空的，按新增題目會寫進所選題庫。");
  facts.push(editing);
  return {
    path: "/question-banks",
    title: t("題庫"),
    summary:
      t("題庫頁：最上面出題（題幹、難度、語言、能力、判定方式），下面是全部題庫——三本內建（唯讀、程式評分）與使用者自訂的題庫。這一頁只管理資料，不跑測試。"),
    facts,
  };
}

export function questionBankPage(input: QuestionBankPageInput): string {
  const { user, banks, values, editing, ok, error, formError } = input;
  const formErrorBlock = formError
    ? `<div class="alert alert-error mb-4"><span>${esc(formError)}</span></div>`
    : "";
  const content = `
${pageHeader(
  t("題庫"),
  t("最上面出題，下面是全部題庫。內建題庫（對話／代理／翻譯）唯讀，題目與評分都在程式裡；自訂題目的題幹、難度、語言與判定方式存進資料庫。難度只是標籤，不影響門檻。"),
  `<a class="btn btn-primary btn-sm" href="#question-form">${esc(t("＋ 出題"))}</a>`,
  "Question Banks",
)}
${flashBlock({ ok: ok ?? undefined, error: error ?? undefined })}
<section id="question-form" class="mt-5 rounded-xl border border-base-300 bg-base-100 p-4">
  <h2 class="text-base font-semibold">${editing ? t("編輯題目") : t("出題")}</h2>
  <p class="mt-1 text-xs leading-5 text-base-content/60">${esc(t("自己出題，或讓右邊的 AI 對話幫你想題目與判定方式（把它的回答貼進來就好）。題目加了之後不會馬上影響分數：這一頁只管資料，跑測流程之後才接。"))}</p>
  ${formErrorBlock}
  ${questionForm(values, banks, editing)}
  ${bankForm()}
</section>
${banks.map(bankCard).join("")}
`;

  return layout({
    title: t("題庫"),
    user,
    active: "/question-banks",
    content,
    pageModel: pageModelOf(input),
  });
}
