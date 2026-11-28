/**
 * 由 cube 的 `config.schema.json` 生成的設定表單欄位。
 *
 * 這一支**只會畫欄位**，不決定存到哪裡、也不驗證（那兩件事在
 * `@aicubes/cube-loader` 的 `parseConfigValues()`）。分開的理由：存檔是伺服器端
 * 的行為，畫欄位是畫面的事；把驗證寫在畫面裡，第二個入口（例如開發者工作區）
 * 就得再抄一份，遲早兩邊不一致。
 *
 * 平台在這裡沒有「AI 欄位」「資料庫欄位」這種知識 —— 有幾個欄位、叫什麼、
 * 是數字還是選項，全部來自 cube 自己帶的那份 schema。
 *
 * 一種例外需要多說：`x-options-source` 宣告的欄位（例如模型名稱）候選值要問
 * cube 才知道。這一支只負責畫「輸入框 ＋ 抓取鈕 ＋ 選單」，真正去問端點的是
 * cube 的 `options()`，中間那一步在路由層（`POST .../config/options`）。
 *
 * 另一種例外是 `x-widget`：欄位指名平台自帶的元件（物件／陣列這種純量管線吃不下
 * 的值），整格交給 `./widgets`。 *
 * @module
 */

import type { ConfigField, ConfigSchemaDoc } from "@aicubes/cube-loader";
import { esc } from "./layout";
import { renderWidgetField } from "./widgets";

// 造型一律用 `services/uno.ts` 定義的 class：UnoCSS 是執行時掃描產生的，沒有定義的
// class 不會報錯，只會**安靜地什麼都不做**（`field`、`text-danger` 這些名字都曾在
// 這裡出現過，畫面就是「輸入框沒有框線」）。
const CHECKBOX = "checkbox";

function labelRow(forId: string | null, label: string, required: boolean): string {
  const mark = required ? `<span class="ml-0.5 text-error" aria-hidden="true">*</span>` : "";
  const text = `${esc(label)}${mark}`;
  return forId
    ? `<label class="text-sm font-medium" for="${esc(forId)}">${text}</label>`
    : `<span class="text-sm font-medium">${text}</span>`;
}

function hint(description: string): string {
  return description ? `<p class="text-xs text-base-content/50">${esc(description)}</p>` : "";
}

function currentValue(values: Record<string, unknown>, field: ConfigField): unknown {
  const value = values[field.key];
  return value === undefined || value === null ? field.default : value;
}

/**
 * 這個 `writeOnly` 欄位是不是已經存過值了。
 *
 * 跟型別無關，所以不能寫在各個型別分支裡（以前就是這樣漏掉 `select`／`boolean`／
 * `x-widget` 的提示）。判斷只看 `presentSecrets`，**不看 `values`**：`writeOnly`
 * 的值永遠不會從資料庫回填，`values` 裡有的只會是「這一輪剛打的」——那是使用者
 * 眼前看得到的值，不該被講成「已設定」。
 */
function isStored(field: ConfigField, presentSecrets?: ReadonlySet<string>): boolean {
  return field.writeOnly && presentSecrets?.has(field.key) === true;
}

/**
 * 必填要不要標在 HTML 上。
 *
 * `writeOnly` ＋ 已經存過的欄位留空＝不變更（伺服器端就是這樣判定的），所以不能
 * 標 `required` —— 瀏覽器會擋下這次送出，跟旁邊「留空不變更」的提示互相矛盾。
 * 必填仍由 `parseConfigValues()` 檢查（沒存過時照樣報錯），這裡只是不要讓瀏覽器
 * 搶先一步說「請填寫這個欄位」。
 */
function requiredAttr(field: ConfigField, stored: boolean): string {
  return field.required && !(field.writeOnly && stored) ? "required" : "";
}

/**
 * 把參數塞進 `x-data="..."`。
 *
 * JSON 本身就是合法的 JS 運算式，所以不用自己拼字串；只要處理 HTML 跳脫
 * （`"` 換成 `&quot;`，瀏覽器解析屬性時會還原）。
 */
function alpineArgs(value: unknown): string {
  return JSON.stringify(value).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}

/**
 * 動態選項欄位：手動輸入框 ＋「抓取」鈕 ＋ 抓回來之後才出現的下拉選單。
 *
 * 三個東西同時畫出來（而不是抓完再插入 DOM），是因為要**漸進增強**：
 * Alpine 沒載入時就只是普通輸入框（`name` / `value` 都在 HTML 裡），表單照樣
 * 能填能存。載入之後，兩個控制項共用同一個 `name`，靠 `disabled` 互斥 ——
 * 被 disable 的表單欄位不會送出，所以永遠只會有一個值進 `FormData`。
 */
function renderDynamicField(input: {
  field: ConfigField;
  value: unknown;
  endpoint: string;
  /** 已經存過值的 `writeOnly` 欄位（值本身不在 `values` 裡）。 */
  stored?: boolean;
}): string {
  const { field, value, endpoint, stored = false } = input;
  const id = `cfg-${field.key}`;
  const shown = String(value ?? "");
  const placeholder = field.writeOnly
    ? stored
      ? "已設定（留空不變更）"
      : "尚未設定"
    : field.default !== undefined && field.default !== null
      ? String(field.default)
      : "尚未設定";
  const required = requiredAttr(field, stored);
  const describedBy = field.description ? `aria-describedby="${id}-hint"` : "";
  const args = alpineArgs({
    key: field.key,
    source: field.optionsFrom,
    endpoint,
  });

  return `<div class="flex flex-col gap-1.5 sm:col-span-2" x-data="optionPicker(${args})">
    ${labelRow(id, field.label, field.required)}
    <div class="flex items-start gap-2">
      <div class="grid min-w-0 flex-1 gap-2">
        <input class="input input-bordered font-mono text-xs" id="${id}" type="text" name="${esc(field.key)}"
          value="${esc(shown)}" x-ref="input" :disabled="list" x-show="!list"
          placeholder="${esc(placeholder)}" ${required} ${describedBy} />
        <select class="select select-bordered font-mono text-xs" id="${id}-select" name="${esc(field.key)}"
          x-ref="select" :disabled="!list" disabled style="display: none" x-show="list"
          @change="syncFromSelect()"></select>
      </div>
      <button class="btn btn-outline btn-sm shrink-0" type="button" @click="load()" :disabled="loading">
        <span x-text="loading ? '抓取中…' : '抓取選項'"></span>
      </button>
    </div>
    <div class="flex flex-wrap items-center gap-x-3 gap-y-1">
      <p class="text-xs" x-show="status" :class="failed ? 'text-error' : 'text-base-content/50'" x-text="status"></p>
      <button type="button" class="link text-primary text-xs" x-show="list" @click="manual()">改為手動輸入</button>
    </div>
    ${field.description ? `<p class="text-xs text-base-content/50" id="${id}-hint">${esc(field.description)}</p>` : ""}
  </div>`;
}

function renderField(
  field: ConfigField,
  values: Record<string, unknown>,
  optionsEndpoint: string,
  locked?: { value: unknown; lockedAt: number },
  /** 已經存過值的 `writeOnly` 欄位（值本身不在 `values` 裡，只在這裡有名字）。 */
  presentSecrets?: ReadonlySet<string>,
): string {
  // 鎖住的欄位畫成唯讀，而且要**照樣送出原本的值**：用 disabled 的話欄位不會
  // 進 FormData，存檔時會被當成「使用者清空它」而刪掉 —— 那就變成「畫面上不能改，
  // 但存一次檔就消失」。readonly 兩者都對。
  if (locked) {
    const id = `cfg-${field.key}`;
    const shown = String(locked.value ?? "");
    const when = new Date(locked.lockedAt).toISOString().slice(0, 10);
    return `<div class="flex flex-col gap-1.5 sm:col-span-2">
      ${labelRow(id, field.label, field.required)}
      <input class="input input-bordered bg-base-200 font-mono text-xs" id="${id}" type="text" name="${esc(field.key)}"
        value="${esc(shown)}" readonly aria-describedby="${id}-locked" />
      <p class="text-xs text-warning" id="${id}-locked">🔒 ${esc(when)} 鎖定為「${esc(shown)}」。這個值一改，用舊值產生的資料就對不上了 —— 要換請先按上面的「解除鎖定」。</p>
    </div>`;
  }
  // 「這一格有沒有值」要在進入型別分支**之前**算好：`select`／`boolean`／
  // `x-widget` 各有各的畫法，但「上次設過了嗎」是同一件事。
  const stored = isStored(field, presentSecrets);

  // 指名了平台元件（`x-widget`）的欄位交給那一支畫：它的值是物件／陣列，
  // 這裡的純量邏輯套不上去。
  if (field.kind === "widget") {
    return renderWidgetField(field, currentValue(values, field), { stored });
  }

  if (field.optionsFrom) {
    return renderDynamicField({ field, value: currentValue(values, field), endpoint: optionsEndpoint, stored });
  }

  const id = `cfg-${field.key}`;
  const value = currentValue(values, field);
  const required = requiredAttr(field, stored);
  const describedBy = field.description ? `aria-describedby="${id}-hint"` : "";

  // 只有一個選項的選項欄位：畫成下拉框會讓人以為「這裡可以選」。
  // 用唯讀文字 ＋ hidden，值仍然送得出去（存檔時不會被當成清空）。
  if (field.kind === "select" && field.options.length === 1) {
    const only = field.options[0];
    return `<div class="flex flex-col gap-1.5">
      ${labelRow(null, field.label, field.required)}
      <p class="text-sm text-base-content/60" ${describedBy}>${esc(only.label)}</p>
      <input type="hidden" name="${esc(field.key)}" value="${esc(only.value)}" />
      ${field.description ? `<p class="text-xs text-base-content/50" id="${id}-hint">${esc(field.description)}</p>` : ""}
    </div>`;
  }

  let control: string;
  if (field.kind === "boolean") {
    const checked = value === true || value === "true" ? "checked" : "";
    // 不要為了「沒勾也送 0」再加一個同名 hidden：表單會送出兩個值，伺服器收到
    // 陣列、把欄位當成沒填，勾了也存不起來。「沒勾 = 名字不在表單裡」就是 false。
    //
    // 勾選框沒有「留空」這種狀態：值不回填時它一定是「未勾」，而存檔時**沒勾就是
    // 明確的 false**（伺服器端也不會因為 `writeOnly` 就當成不變更）。所以這一格
    // 不能跟著其他欄位寫「留空不變更」——那會讓管理員以為不勾就維持原值。
    const storedNote =
      field.writeOnly && stored
        ? `<p class="pl-6 text-xs text-warning" id="${id}-stored">已設定過（值不回填，所以勾選框一律從未勾開始）。存檔時以你現在勾的狀態為準，不勾＝關閉。</p>`
        : "";
    return `<div class="flex flex-col gap-1.5">
      <label class="flex cursor-pointer items-center gap-2 text-sm" for="${id}">
        <input class="${CHECKBOX}" id="${id}" type="checkbox" name="${esc(field.key)}" value="1" ${checked} />
        <span class="font-medium">${esc(field.label)}${field.required ? `<span class="ml-0.5 text-error" aria-hidden="true">*</span>` : ""}</span>
      </label>
      ${field.description ? `<p class="pl-6 text-xs text-base-content/50" id="${id}-hint">${esc(field.description)}</p>` : ""}
      ${storedNote}
    </div>`;
  }

  if (field.kind === "select") {
    // 沒有「目前值」可以標 `selected`（`writeOnly` 的值不回填），所以「這一格是空
    // 的」不代表沒設定過 —— 空選項的標籤要說清楚，不然管理員會以為沒設過，選了
    // 別的選項還以為只是補上。
    const emptyLabel = field.writeOnly && stored ? "— 已設定（留空不變更）—" : "— 未設定 —";
    const options = [`<option value="">${esc(emptyLabel)}</option>`]
      .concat(
        field.options.map(
          (option) =>
            `<option value="${esc(option.value)}" ${String(value ?? "") === option.value ? "selected" : ""}>${esc(option.label)}</option>`,
        ),
      )
      .join("");
    control = `<select class="select select-bordered" id="${id}" name="${esc(field.key)}" ${required} ${describedBy}>${options}</select>`;
  } else if (field.kind === "textarea") {
    // `<textarea>` 的內容就是值，本來沒有「預設文字」可言；但已存過的 `writeOnly`
    // 欄位是空的，沒有這行 placeholder 就完全看不出存過了（其他型別都有得講）。
    const placeholder = field.writeOnly && stored ? `placeholder="已設定（留空不變更）"` : "";
    control = `<textarea class="textarea textarea-bordered h-auto py-2" id="${id}" name="${esc(field.key)}" rows="4" ${placeholder} ${required} ${describedBy}>${esc(String(value ?? ""))}</textarea>`;
  } else {
    const type =
      field.kind === "password" ? "password" : field.kind === "url" ? "url" : field.kind === "number" || field.kind === "integer" ? "number" : "text";
    const min = field.min !== null ? `min="${field.min}"` : "";
    const max = field.max !== null ? `max="${field.max}"` : "";
    const step = field.kind === "integer" ? `step="1"` : field.kind === "number" ? `step="any"` : "";
    // 只有「這一輪剛打的」會出現在 `values`：已存的金鑰值永遠不從 DB 回填到
    // 表單（只回一個「已設定」的提示），所以這裡照樣顯示就好，不會洩漏。
    const shown = String(value ?? "");
    const placeholder = field.writeOnly
      ? stored
        ? "已設定（留空不變更）"
        : "尚未設定"
      : field.default !== undefined && field.default !== null
        ? String(field.default)
        : "";
    control = `<input class="input input-bordered ${field.kind === "url" || field.kind === "password" ? "font-mono text-xs" : ""}" id="${id}" type="${type}" name="${esc(field.key)}"
      value="${esc(shown)}" ${field.writeOnly ? 'autocomplete="off"' : ""} placeholder="${esc(placeholder)}"
      ${required} ${min} ${max} ${step} ${describedBy} />`;
  }

  return `<div class="flex flex-col gap-1.5">
    ${labelRow(id, field.label, field.required)}
    ${control}
    ${field.description ? `<p class="text-xs text-base-content/50" id="${id}-hint">${esc(field.description)}</p>` : ""}
  </div>`;
}

/**
 * 整份表單的內容（不含 `<form>`）。
 *
 * `values` 是「現在要顯示的值」：正常情況是安裝的 config，驗證失敗時是使用者
 * 剛剛輸入的內容 —— 讓他把錯的那一格改掉，而不是重打其他三格。
 *
 * 金鑰欄例外：已存的值永遠不回填，只有 `secret_<key>`（這一輪剛貼上的）會回填。
 */
export function configFormFields(input: {
  doc: ConfigSchemaDoc;
  values: Record<string, unknown>;
  presentSecrets: string[];
  /** 動態選項要 POST 去哪（`/bindings/<slot>/config/options`）。 */
  optionsEndpoint: string;
  /** 已鎖住的欄位（`x-immutable` 第一次存檔之後）。沒有就是空的。 */
  locks?: Map<string, { value: unknown; lockedAt: number }>;
}): string {
  const { doc, values, presentSecrets, optionsEndpoint } = input;
  const locks = input.locks ?? new Map();
  const present = new Set(presentSecrets);

  if (doc.fields.length === 0) {
    return `<p class="text-sm text-base-content/50">這個 Cube 沒有可設定的項目。</p>`;
  }

  const fieldBlocks = groupFields(doc.fields).map((group) => {
    const inner = group.fields
      .map((field) => renderField(field, values, optionsEndpoint, locks.get(field.key), present))
      .join("");
    const grid = `<div class="grid gap-4 sm:grid-cols-2">${inner}</div>`;
    if (!group.title) return grid;
    // 分段用 fieldset／legend，不是 div＋標題：螢幕閱讀器與「按 Tab 跳欄位」
    // 都會把同一段當成一個群組。
    return `<fieldset class="border-t border-base-300 pt-4">
      <legend class="px-0 pb-3 text-xs font-semibold tracking-wide text-base-content/60 uppercase">${esc(group.title)}</legend>
      ${grid}
    </fieldset>`;
  });
  return fieldBlocks.join("");
}

/**
 * 依 `x-group` 把欄位切成幾段（沒有 `x-group` 的歸在 `title: ""`）。
 *
 * 用「第一次出現的順序」而不是「連續區塊」：schema 是手寫的，把兩個同段欄位
 * 中間插進一個別段欄位太容易發生，而那時畫面會出現兩個同標題的框 —— 看起來
 * 像 bug，實際上只是排序。合併就不會。
 */
function groupFields(fields: ConfigField[]): { title: string; fields: ConfigField[] }[] {
  const order: string[] = [];
  const buckets = new Map<string, ConfigField[]>();
  for (const field of fields) {
    const title = field.group;
    let bucket = buckets.get(title);
    if (!bucket) {
      bucket = [];
      buckets.set(title, bucket);
      order.push(title);
    }
    bucket.push(field);
  }
  return order.map((title) => ({ title, fields: buckets.get(title) ?? [] }));
}

/**
 * 「已鎖定的設定」那一塊：一個獨立的小表單，放在設定表單**外面**。
 *
 * 為什麼不是放在欄位旁邊的按鈕：解鎖一定要 POST（它是會改資料的動作），而
 * 設定表單已經是一個 `<form>`，巢狀表單在 HTML 裡不合法。用 `formaction` 硬塞
 * 進去更糟 —— 那個按鈕會變成表單的「預設送出鈕」，使用者在任何輸入框按 Enter
 * 都會**解鎖**。所以獨立一張卡。
 *
 * 沒有鎖住的欄位時回空字串，畫面上不會多出一個空盒子。
 */
export function immutableLocksCard(input: {
  doc: ConfigSchemaDoc;
  locks: Map<string, { value: unknown; lockedAt: number; lockedBy?: string | null }>;
  slot: string;
}): string {
  const { doc, locks, slot } = input;
  const rows = doc.fields
    .filter((field) => field.immutable && locks.has(field.key))
    .map((field) => {
      const lock = locks.get(field.key);
      if (!lock) return "";
      const when = new Date(lock.lockedAt).toISOString().slice(0, 10);
      return `<li class="flex flex-wrap items-center justify-between gap-2 border-t border-base-300 py-2 first:border-t-0">
        <div class="min-w-0">
          <p class="text-sm">${esc(field.label)}</p>
          <p class="font-mono text-xs break-all text-base-content/60">${esc(String(lock.value ?? ""))}</p>
          <p class="text-xs text-base-content/50">${esc(when)} 鎖定${lock.lockedBy ? `（${esc(lock.lockedBy)}）` : ""}</p>
        </div>
        <button class="btn btn-ghost btn-sm shrink-0" type="submit" name="key" value="${esc(field.key)}">解除鎖定</button>
      </li>`;
    })
    .filter(Boolean);
  if (rows.length === 0) return "";
  return `<form method="post" action="/bindings/${esc(slot)}/config/unlock" class="card max-w-2xl p-5">
    <h2 class="text-sm font-semibold">已鎖定的設定</h2>
    <p class="mt-1.5 text-xs leading-relaxed text-base-content/60">
      這些值存過一次就鎖住：改掉它不會有任何錯誤，但用舊值產生的資料會全部對不上。
      確定要換再解鎖 —— 解鎖之後要自己重建那些資料。
    </p>
    <ul class="mt-3 flex flex-col">${rows.join("")}</ul>
  </form>`;
}

/**
 * Alpine 元件：`x-options-source` 欄位的「抓取選項」。
 *
 * 沒有它，畫面上的抓取鈕按了什麼都不會發生（`optionPicker` 未定義 → Alpine 只
 * 在 console 抱怨一行，使用者看到的是「按鈕壞了」）。用 `Alpine.data` 註冊而不是
 * 全域函式：Alpine 的 `x-data` 會把參數當成 factory 的參數傳進來，不必自己在
 * DOM 上找 JSON。
 *
 * 打的是 `POST /bindings/<slot>/config/options?source=<來源>`，body 就是
 * 整張表單 —— 用**還沒存檔的值**去問（第一次設定時資料庫還沒存過，已存的值是空的）。
 */
export const OPTION_PICKER_BOOT = `
  <script>
    document.addEventListener('alpine:init', function () {
      Alpine.data('optionPicker', function (args) {
        var config = args || {};
        return {
          loading: false,
          list: false,
          status: '',
          failed: false,
          key: config.key || '',
          source: config.source || '',
          endpoint: config.endpoint || '',
          form() {
            return this.$root.closest('form');
          },
          async load() {
            if (this.loading) return;
            var form = this.form();
            if (!form) return;
            this.loading = true;
            this.failed = false;
            this.status = '';
            try {
              var res = await fetch(this.endpoint + '?source=' + encodeURIComponent(this.source), {
                method: 'POST',
                headers: { accept: 'application/json' },
                body: new FormData(form)
              });
              var body = await res.json().catch(function () { return null; });
              if (!res.ok) {
                throw new Error((body && body.error && body.error.message) || ('HTTP ' + res.status));
              }
              var options = (body && body.options) || [];
              if (!options.length) throw new Error('伺服器沒有回報任何選項');
              this.apply(options);
              this.status = '抓到 ' + options.length + ' 個選項；選一個，或按下面的「改為手動輸入」自己打。';
            } catch (error) {
              this.failed = true;
              this.status = (error && error.message) || '抓取失敗';
            } finally {
              this.loading = false;
            }
          },
          apply(options) {
            var select = this.$refs.select;
            var input = this.$refs.input;
            var current = (input.value || '').trim();
            var values = options.map(function (option) { return option.value; });
            var items = options.slice();
            // 目前值不在清單裡（例如手動打過、或權限剛被收回）時留在最上面：
            // 直接換掉會讓使用者一按抓取就默默丟掉原本的值。
            if (current && values.indexOf(current) === -1) {
              items.unshift({ value: current, label: current + '（目前值，不在清單中）' });
            }
            select.innerHTML = '';
            for (var index = 0; index < items.length; index++) {
              var option = document.createElement('option');
              option.value = items[index].value;
              option.textContent = items[index].label;
              select.appendChild(option);
            }
            select.value = current || items[0].value;
            this.list = true;
            this.syncFromSelect();
          },
          syncFromSelect() {
            var value = this.$refs.select.value;
            if (value) this.$refs.input.value = value;
          },
          manual() {
            this.list = false;
            this.status = '';
          }
        };
      });
    });
  </script>`;
