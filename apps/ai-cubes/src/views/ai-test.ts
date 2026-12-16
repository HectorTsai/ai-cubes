/**
 * AI 插槽的「測試」對話框。
 *
 * **v2.11.8 起設定頁不再掛這顆對話框**（測試統一在 `/model-tests`）：畫面拿掉的是
 * 入口，`/bindings/:slot/ai-test` 端點與這個模組留著給既有腳本與測試。下面的設計
 * 說明是它還在畫面上時的理由。
 *
 * ## 為什麼是對話框、而不是頁面上多一顆鈕
 *
 * 量的是「首字要等多久」與「每秒幾個 token」：慢模型光暖機就可能十幾秒，整段測試
 * 接近一分鐘。按鈕按下去如果只是「頁面等一下」，使用者會以為壞掉再按一次（等於同時
 * 跑兩份推論，更慢）。所以：
 *
 * - 按下就開 `<dialog>`（原生 modal：遮罩、ESC、焦點鎖定都交給瀏覽器）。
 * - 裡面有**轉圈動畫 ＋ 目前正在測哪一步 ＋ 已花幾秒**，讓人看得出還活著。
 * - 每一步回來就把結果打在清單上，下一步換行繼續 —— 真的照順序跑三次請求。
 * - 跑完給一句結論：快／偏慢／**太慢，不建議用這個模型**。
 *
 * ## 資料從哪來
 *
 * 只送**表單上的值**（`FormData`）到 `/bindings/<slot>/ai-test`，跟現有的
 * 「測試連線」同一個原則：先確認再存，測試不會寫資料庫。暖機、首字、生成速度共三次
 * 請求；門檻值由 server 用 `data-*` 帶進來（只有一份定義在
 * `services/ai-test.ts`）。
 *
 * ## 沒有 JavaScript 時
 *
 * 這顆鈕是 `type="button"`，沒有 JS 就什麼都不會發生 —— 但存檔仍然可用。測試是
 * 加值功能，不該為了它在沒有 JS 的環境偽裝出一個會動的按鈕。
 *
 * @module
 */

import {
  AI_TEST_SLOW_FIRST_TOKEN_MS,
  AI_TEST_SLOW_THINKING_FIRST_TOKEN_MS,
  AI_TEST_STEP_HINTS,
  AI_TEST_STEP_LABELS,
  AI_TEST_WARN_FIRST_TOKEN_MS,
  aiAgentStepsFor,
} from "../services/ai-test";
import type { ModelTestStep } from "../services/ai-test";
import {
  AGENT_BASE_GOOD_SCORE,
  AGENT_BASE_POOR_SCORE,
  AGENT_FULL_GOOD_SCORE,
  AGENT_FULL_POOR_SCORE,
  AI_AGENT_BASE_QUESTIONS,
  AI_AGENT_QUESTIONS,
} from "../services/ai-agent-quality";
import { esc } from "./layout";
import { t } from "../i18n";

/** 測試鈕的 id：對話框的程式用 `getElementById` 找它（一頁只有一顆）。 */
export const AI_TEST_BUTTON_ID = "ai-test-start";

/** 對話框的 id；測試（與程式）都靠它找元素。 */
export const AI_TEST_DIALOG_ID = "ai-test";

/**
 * 每一步「量的是什麼」：`none` 不列入判定、`ttft` 首字、`tps` 速度、`quality` 題庫。
 *
 * agent 這兩步與品質同類：都可能因為模型太慢、或端點拒收工具而整段失敗。
 */
const STEP_MEASURE: Partial<Record<ModelTestStep, "none" | "ttft" | "tps" | "quality">> = {
  warmup: "none",
  capabilities: "none",
  "first-token": "ttft",
  throughput: "tps",
  quality: "quality",
  "quality-deep": "quality",
  agent: "quality",
  "agent-deep": "quality",
  translation: "quality",
};

function stepRow(step: ModelTestStep): string {
  // 這一頁只畫 AI_TEST_STEPS／AI_AGENT_TEST_STEPS（都是題庫式或速度步）；單題步
  // （`quality:math`…）只給模型測試頁用，沒列到時照「題庫」處理即可。
  const measure = STEP_MEASURE[step] ?? "quality";
  const measured = measure !== "none";
  return `<li class="slot-test-step flex items-start gap-2 text-sm" data-step="${esc(step)}" data-measure="${measure}" data-label="${esc(AI_TEST_STEP_LABELS[step])}">
    <span class="mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center text-base-content/40" data-icon aria-hidden="true">•</span>
    <div class="min-w-0">
      <div class="font-medium">${esc(AI_TEST_STEP_LABELS[step])}${measured ? "" : `<span class="ml-1 text-[11px] font-normal text-base-content/40">${esc(t("不列入速度"))}</span>`}</div>
      <div class="text-xs text-base-content/50" data-note>${esc(AI_TEST_STEP_HINTS[step])}</div>
    </div>
  </li>`;
}

/**
 * 對話框本體。放在設定表單**外面**（`<form>` 裡不能再嵌表單，而且 modal 不該
 * 隨著表單重畫被清掉）。
 */
export function aiTestDialog(slot: string, canCapability = true): string {
  const steps = aiAgentStepsFor(canCapability);
  return `<dialog id="${AI_TEST_DIALOG_ID}" class="ui-dialog ui-dialog-wide" aria-labelledby="ai-test-title"
    data-endpoint="/bindings/${esc(slot)}/ai-test"
    data-slow-ttft-ms="${AI_TEST_SLOW_FIRST_TOKEN_MS}" data-warn-ttft-ms="${AI_TEST_WARN_FIRST_TOKEN_MS}"
    data-slow-thinking-ms="${AI_TEST_SLOW_THINKING_FIRST_TOKEN_MS}"
    data-base-good-score="${AGENT_BASE_GOOD_SCORE}" data-base-poor-score="${AGENT_BASE_POOR_SCORE}"
    data-full-good-score="${AGENT_FULL_GOOD_SCORE}" data-full-poor-score="${AGENT_FULL_POOR_SCORE}"
    data-save-endpoint="/bindings/${esc(slot)}/agent-test/save">
    <div class="ui-dialog-card">
      <div class="flex items-start justify-between gap-3">
        <div class="min-w-0">
          <h2 id="ai-test-title" class="text-base font-semibold">${esc(t("測試這顆模型的 Agent 能力"))}</h2>
          <p class="mt-1 text-xs leading-5 text-base-content/60">
            ${esc(t("用設定表單上的值真的送一輪請求：暖機、"))}<span class="font-medium">${esc(t("推理能力"))}</span>${esc(t("、"))}
            <span class="font-medium">${esc(t("首字延遲"))}</span>${esc(t("，再跑"))} <span class="font-medium">${AI_AGENT_QUESTIONS.length} ${esc(t("題 agent 題"))}</span>
            ${esc(t("（工具參數、多步串接、讀懂工具回傳、JSON 計畫、陣列裡挑對再彙總、換一條路、修好參數、嚴格格式）。\n            結論會寫進系統資料庫的「模型測試」紀錄，在左側選單的"))}
            <a href="/model-tests" class="link" target="_blank" rel="noreferrer">${esc(t("模型測試"))}</a> ${esc(t("頁查得到。\n            測試本身不會存設定；按「儲存設定」才會把能力結果一起寫進這顆 Cube。"))}
          </p>
        </div>
        <button type="button" class="btn btn-ghost btn-sm" data-test-close aria-label="${esc(t("關閉"))}">✕</button>
      </div>
      <ol class="mt-4 space-y-2.5" data-test-steps>
        ${steps.map(stepRow).join("")}
      </ol>
      <div class="mt-4 hidden" data-capability-block></div>
      <div class="mt-4 hidden" data-quality-block></div>
      <div class="mt-4 hidden rounded-lg border border-warning/40 bg-warning/10 px-3 py-2.5" data-test-deep>
        <p class="text-sm font-semibold">${esc(t("基礎"))} ${AI_AGENT_BASE_QUESTIONS.length} ${esc(t("題測完了"))}</p>
        <p class="mt-1 text-xs leading-5 text-base-content/70">
          ${esc(t("深入"))} ${AI_AGENT_QUESTIONS.length - AI_AGENT_BASE_QUESTIONS.length} ${esc(t("題會測「訂單列表裡挑對那一筆再彙總」、「提醒額度用完時換一個工具」、\n          「工具報錯時修好參數」與「嚴格格式（三行、每行 - 開頭）」，大約再 1–2 分鐘。\n          覺得這顆模型不行就直接換一顆 —— 不跑也不影響已經量到的速度與基礎分數。"))}
        </p>
        <div class="mt-2 flex flex-wrap gap-2">
          <button type="button" class="btn btn-primary btn-sm" data-deep="yes">${esc(t("繼續深入測試"))}</button>
          <button type="button" class="btn btn-ghost btn-sm" data-deep="no">${esc(t("夠了，看結果"))}</button>
        </div>
      </div>
      <div class="mt-4 flex items-center gap-3 rounded-lg bg-base-200 px-3 py-2.5" data-test-live>
        <span class="slot-test-spin" aria-hidden="true"></span>
        <div class="min-w-0">
          <div class="text-sm" data-test-current>${esc(t("準備中…"))}</div>
          <div class="mt-0.5 text-xs text-base-content/50" data-test-elapsed></div>
        </div>
      </div>
      <div class="mt-4 hidden" data-test-verdict role="status"></div>
      <div class="mt-5 flex flex-wrap items-center justify-end gap-2">
        <span class="mr-auto hidden text-xs text-success" data-test-unlocked>${esc(t("✓ 已解鎖頁面下方的「儲存設定」：關掉這個視窗再按它就會寫入。"))}</span>
        <button type="button" class="btn btn-primary btn-sm hidden" data-test-rerun>${esc(t("再測一次"))}</button>
        <button type="button" class="btn btn-ghost btn-sm" data-test-close>${esc(t("關閉"))}</button>
      </div>
    </div>
  </dialog>`;
}

/**
 * 對話框的行為。刻意用原生 JS 而不是 Alpine：
 *
 * - 這一段只在「這一頁、這顆插槽」需要，不必進全域的 Alpine 元件表。
 * - 三次請求有取消（關視窗就 abort）與序列依賴，寫成一段小狀態機比 Alpine 的
 *   `x-data` 好讀。
 *
 * 判定放在這裡（門檻由 `data-*` 傳進來，只有一份定義在 server）：
 *
 * - 首字 > 慢門檻，或生成速度 < 慢門檻 → 太慢（紅，建議不要用）。
 * - 沒有到慢門檻、但超過偏慢門檻 → 偏慢（橘）。
 * - 其餘 → 適合（綠）。
 */
export const AI_TEST_BOOT = `<script>
(function () {
  var dialog = document.getElementById('${AI_TEST_DIALOG_ID}');
  if (!dialog) return;
  var button = document.getElementById('${AI_TEST_BUTTON_ID}');
  var endpoint = dialog.getAttribute('data-endpoint');
  var slowTtft = Number(dialog.getAttribute('data-slow-ttft-ms')) || 5000;
  var warnTtft = Number(dialog.getAttribute('data-warn-ttft-ms')) || 2500;
  var slowTps = Number(dialog.getAttribute('data-slow-tps')) || 10;
  var warnTps = Number(dialog.getAttribute('data-warn-tps')) || 25;
  var slowThinkingMs = Number(dialog.getAttribute('data-slow-thinking-ms')) || 30000;
  // 兩套品質門檻：只跑基礎 6 題時用 base，跑完 11 題才用 full。
  var baseGood = Number(dialog.getAttribute('data-base-good-score')) || ${AGENT_BASE_GOOD_SCORE};
  var basePoor = Number(dialog.getAttribute('data-base-poor-score')) || ${AGENT_BASE_POOR_SCORE};
  var fullGood = Number(dialog.getAttribute('data-full-good-score')) || ${AGENT_FULL_GOOD_SCORE};
  var fullPoor = Number(dialog.getAttribute('data-full-poor-score')) || 6;
  var stepEls = Array.prototype.slice.call(dialog.querySelectorAll('[data-step]'));
  var liveEl = dialog.querySelector('[data-test-live]');
  var currentEl = dialog.querySelector('[data-test-current]');
  var elapsedEl = dialog.querySelector('[data-test-elapsed]');
  var verdictEl = dialog.querySelector('[data-test-verdict]');
  var rerunEl = dialog.querySelector('[data-test-rerun]');
  var closeEls = Array.prototype.slice.call(dialog.querySelectorAll('[data-test-close]'));
  var running = false;
  var abort = null;
  var ticker = null;
  var startedAt = 0;
  var formEl = button ? button.closest('form') : null;
  var results = {};
  var saveEl = formEl ? formEl.querySelector('#slot-save') : null;
  var profileEl = formEl ? formEl.querySelector('input[name="_capabilities"]') : null;
  var defaultEl = formEl ? formEl.querySelector('select[name="defaultReasoning"]') : null;
  var requireCapability = formEl ? formEl.getAttribute('data-requires-capability') === '1' : false;
  // 對話框裡不再放「儲存設定」：它只是替頁面那顆按下送出，畫面上兩顆按鈕會讓人
  // 以為要按兩次。測完只解鎖頁面那顆，並在這裡寫清楚要去按它。
  var unlockedEl = dialog.querySelector('[data-test-unlocked]');
  var dirtySinceTest = false;
  var capabilityEl = dialog.querySelector('[data-capability-block]');
  var qualityEl = dialog.querySelector('[data-quality-block]');
  var deepEl = dialog.querySelector('[data-test-deep]');
  var pendingDeep = null;
  // 這次測試實際用的推理強度（開始跑的那一刻抄下來）。要在結論裡說清楚，否則
  // 「我明明選了 none，怎麼還在思考」永遠查不到答案。
  var levelUsed = '';

  function saveState() {
    if (!requireCapability || !saveEl) return;
    var tested = !!(profileEl && profileEl.value.trim());
    saveEl.disabled = !tested;
    var lock = formEl ? formEl.querySelector('[data-capability-lock]') : null;
    if (!lock) return;
    lock.classList.toggle('hidden', tested);
    if (!tested) {
      // 兩種「不能存」的原因要說不同的話：第一次是還沒測，改過設定是測過又改了。
      lock.textContent = dirtySinceTest
        ? __t("設定改了，要重新按「測試 Agent 能力」才能儲存。")
        : __t("請先按「測試 Agent 能力」完成推理能力偵測，儲存鈕才會解鎖。");
    }
  }

  function unlockSave() {
    if (saveEl) saveEl.disabled = false;
    dirtySinceTest = false;
    if (unlockedEl) unlockedEl.classList.remove('hidden');
  }

  function renderCapability(lines, recommend) {
    if (!capabilityEl) return;
    capabilityEl.classList.remove('hidden');
    capabilityEl.innerHTML = __t("\\u003cdiv class=\\"rounded-lg bg-base-200 px-3 py-2.5\\">\\u003cdiv class=\\"text-sm font-semibold\\">推理能力\\u003c/div>\\u003cul class=\\"mt-1 list-inside list-disc text-xs text-base-content/70\\">\\u003c/ul>\\u003c/div>");
    var list = capabilityEl.querySelector('ul');
    (lines || []).forEach(function (line) {
      var item = document.createElement('li');
      item.textContent = line;
      list.appendChild(item);
    });
    // 建議值**只當提示**，不會替你改掉已選的等級：使用者的選擇就是這次要測的條件
    // （想驗證「關掉思考後答案還對不對」的人，被程式偷偷改回 medium 就白測了）。
    if (recommend && recommend.suggested) {
      // 非推理模型（測不到思考）選哪一級都一樣，硬說「照你選的測」會讓人以為
      // 換等級會改變結果；這裡只建議改成 none。
      var notThinking = (lines || []).some(function (line) {
        return String(line).indexOf(__t("測不到思考")) >= 0;
      });
      var hint = document.createElement('p');
      hint.className = 'mt-2 text-xs leading-5 text-base-content/60';
      hint.textContent = notThinking
        ? __t("這顆模型測不到思考（不會先想），推理強度選哪一級都不影響速度；建議設成「") + recommend.suggested + __t("」。")
        : !recommend.level
          ? __t("建議的預設推理強度是「") + recommend.suggested + __t("」。")
          : recommend.level === recommend.suggested
            ? __t("建議的預設推理強度是「") + recommend.suggested + __t("」，正好是這次測的值。")
            : __t("建議的預設推理強度是「") + recommend.suggested + __t("」，但這次照你選的「") + recommend.level + __t("」測（不會自動改掉你的選擇）。");
      capabilityEl.querySelector('div').appendChild(hint);
    }
  }

  // 看圖能力的說法：三種狀態都要有人話，不能只印 ok/unsupported 這種代號。
  var VISION_TEXT = {
    ok: __t("看得懂圖片"),
    wrong: __t("看得到圖片，但答錯"),
    unsupported: __t("不支援圖片（端點不收圖）")
  };

  /**
   * 把看圖結果併進 _capabilities（還沒存檔的那份能力 profile）。
   *
   * 為什麼要併進去：能力 profile 是**存檔時才寫**的東西，看圖
   * 是在品質步驟量的，不併進去，下次打開設定頁就查不到這顆模型看不看得懂圖片。
   * 沒有 profile（例如這顆 Cube 沒有能力偵測）就只顯示在對話框裡，不假造一份。
   */
  function mergeVision(state) {
    if (!profileEl || !state) return;
    var raw = profileEl.value.trim();
    if (!raw) return;
    try {
      var profile = JSON.parse(raw);
      if (!profile || typeof profile !== 'object' || Array.isArray(profile)) return;
      profile.platform = Object.assign({}, profile.platform, { vision: state });
      profileEl.value = JSON.stringify(profile);
    } catch (error) {
      // profile 壞掉就不動它：那是能力偵測的產物，不該被這裡蓋掉。
    }
  }

  /**
   * 兩段品質合起來看：基礎 6 題一定有，深入 5 題可能使用者跳過。
   *
   * 分數分開算會讓畫面出現兩個「回答品質」區塊，合併成一份才好讀。
   */
  function combinedQuality() {
    var base = results['agent'] && results['agent'].ok ? results['agent'].quality : null;
    var deep = results['agent-deep'] && results['agent-deep'].ok ? results['agent-deep'].quality : null;
    if (!base) return deep || null;
    if (!deep) return base;
    return {
      score: base.score + deep.score,
      total: base.total + deep.total,
      items: (base.items || []).concat(deep.items || []),
      vision: deep.vision || base.vision
    };
  }

  /** 問「要不要深入測試」；回 true＝繼續。使用者關窗或按「夠了」都回 false。 */
  function askDeep() {
    if (!deepEl) return Promise.resolve(true);
    return new Promise(function (resolve) {
      pendingDeep = resolve;
      deepEl.classList.remove('hidden');
      setCurrent('基礎 ${AI_AGENT_BASE_QUESTIONS.length} 題測完了：要不要繼續深入測試？');
    });
  }

  function answerDeep(value) {
    if (deepEl) deepEl.classList.add('hidden');
    // 按了要立刻看得到回饋：不寫這行的話，按「繼續」到下一列開始跑之間會靜止半秒，
    // 使用者會以為按鈕沒反應（正是這個 bug 的兩種長相之一）。
    if (value) setCurrent('正在跑深入 ${AI_AGENT_QUESTIONS.length - AI_AGENT_BASE_QUESTIONS.length} 題（挑對再彙總、換工具、修參數、嚴格格式）…');
    var resolve = pendingDeep;
    pendingDeep = null;
    if (resolve) resolve(value);
  }

  function renderQuality(quality) {
    if (!qualityEl || !quality) return;
    qualityEl.classList.remove('hidden');
    qualityEl.innerHTML = __t("\\u003cdiv class=\\"rounded-lg bg-base-200 px-3 py-2.5\\">\\u003cdiv class=\\"text-sm font-semibold\\">Agent 能力 \\u003cspan class=\\"font-mono\\">\\u003c/span>\\u003c/div>\\u003cul class=\\"mt-1 space-y-1 text-xs\\">\\u003c/ul>\\u003c/div>");
    qualityEl.querySelector('.font-mono').textContent = quality.score + '/' + quality.total;
    var list = qualityEl.querySelector('ul');
    // 看圖那一題改由下面那行 👁 呈現（會分「看不懂」與「端點不收圖」）。
    // 兩邊都畫就會出現兩條「看圖」，一條還帶著原始 500 錯誤訊息。
    var hasVisionLine = !!quality.vision;
    (quality.items || []).forEach(function (item) {
      if (hasVisionLine && item.id === 'vision') return;
      var row = document.createElement('li');
      row.className = item.ok ? 'text-success' : 'text-error';
      row.textContent = (item.ok ? '✓ ' : '✗ ') + item.label +
        (item.ok ? '' : __t("：") + (item.error || item.answer || __t("沒有答對")));
      list.appendChild(row);
    });
    // 看圖是「能力」不是「分數」：單獨寫一行，答錯時也說得出是看不懂還是端點不收圖。
    if (quality.vision) {
      var visionRow = document.createElement('li');
      visionRow.className = quality.vision.state === 'ok' ? 'text-success' : 'text-warning';
      visionRow.textContent = __t("👁 看圖：") + (VISION_TEXT[quality.vision.state] || quality.vision.state);
      list.appendChild(visionRow);
    }
  }

  if (formEl) {
    saveState();
    // 只有「會讓這份結果失效」的欄位才清掉 profile：能力偵測的結果是為**一組設定**
    // 量的（端點、模型、額外請求參數，見 Cube 的 forConfig）。溫度、長度上限、
    // 預設推理強度改了，那份結果仍然算數 —— 以前一律清掉，於是「挑一顆測過的模型，
    // 順手把溫度調成 0.3」就得整個重測一次（v2.01.18 修掉）。
    var IDENTITY_FIELDS = ['baseUrl', 'model', 'extraBody'];
    var dirty = function (event) {
      var target = event.target;
      if (!target || !target.name || target.name === '_capabilities') return;
      if (IDENTITY_FIELDS.indexOf(target.name) === -1) return;
      if (profileEl) profileEl.value = '';
      if (capabilityEl) { capabilityEl.classList.add('hidden'); capabilityEl.innerHTML = ''; }
      if (qualityEl) { qualityEl.classList.add('hidden'); qualityEl.innerHTML = ''; }
      if (deepEl) deepEl.classList.add('hidden');
      dirtySinceTest = true;
      if (unlockedEl) unlockedEl.classList.add('hidden');
      saveState();
    };
    formEl.addEventListener('input', dirty);
    formEl.addEventListener('change', dirty);
  }

  function seconds(ms) {
    return (ms / 1000).toFixed(ms < 10000 ? 1 : 0);
  }
  function stopTicker() {
    if (ticker) { clearInterval(ticker); ticker = null; }
  }
  function setIcon(el, state, text) {
    var icon = el.querySelector('[data-icon]');
    if (!icon) return;
    icon.textContent = text;
    icon.className = 'mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center ' + (
      state === 'ok' ? 'text-success' :
      state === 'error' ? 'text-error' :
      state === 'active' ? 'text-primary' : 'text-base-content/40'
    );
  }
  function resetRows() {
    results = {};
    stepEls.forEach(function (el) {
      el.setAttribute('data-state', 'idle');
      setIcon(el, 'idle', '•');
      var note = el.querySelector('[data-note]');
      var hint = el.getAttribute('data-hint');
      if (note && hint) note.textContent = hint;
    });
  }
  // 每一列的提示文字在開始前先記下來（跑完會被結果蓋掉，重跑要能還原）。
  stepEls.forEach(function (el) {
    var note = el.querySelector('[data-note]');
    if (note) el.setAttribute('data-hint', note.textContent);
  });
  function setCurrent(text) {
    if (currentEl) currentEl.textContent = text;
    if (elapsedEl) elapsedEl.textContent = __t("已花 ") + seconds(Date.now() - startedAt) + __t(" 秒");
  }
  function showVerdict(kind, title, body) {
    if (!verdictEl) return;
    verdictEl.className = 'mt-4 alert alert-' + kind + ' items-start text-sm';
    verdictEl.innerHTML = '<div><p class="font-semibold"></p><div class="mt-1 space-y-1 text-xs"></div></div>';
    verdictEl.querySelector('p').textContent = title;
    var box = verdictEl.querySelector('div.text-xs');
    body.forEach(function (line) { var p = document.createElement('p'); p.textContent = line; box.appendChild(p); });
  }
  function stopRunning() {
    running = false;
    stopTicker();
    answerDeep(false);
    if (abort) { abort.abort(); abort = null; }
  }
  function finishFail(message) {
    stopRunning();
    if (liveEl) liveEl.classList.add('hidden');
    setCurrent(__t("測試中止"));
    showVerdict('error', __t("測試沒有完成"), [message || __t("不確定是哪一步失敗。")]);
    if (rerunEl) rerunEl.classList.remove('hidden');
  }
  function finish() {
    stopRunning();
    if (liveEl) liveEl.classList.add('hidden');
    var ttft = null;
    var tps = null;
    var thinking = false;
    var thinkingTokens = 0;
    var thoughtOnly = false;
    var waitedMs = 0;
    // agent 分兩段：只跑基礎題時用 base 門檻，深入題也跑完才用 full 門檻。
    var quality = combinedQuality();
    var deepDone = !!(results['agent-deep'] && results['agent-deep'].ok);
    var goodScore = deepDone ? fullGood : baseGood;
    var poorScore = deepDone ? fullPoor : basePoor;
    var capabilityLines = [];
    stepEls.forEach(function (el) {
      var step = el.getAttribute('data-step');
      var out = results[step];
      if (!out || !out.ok) return;
      if (step === 'capabilities' && Array.isArray(out.summary)) capabilityLines = out.summary;
      var measure = el.getAttribute('data-measure');
      if (measure === 'ttft') {
        if (typeof out.firstTokenMs === 'number') ttft = out.firstTokenMs;
        if (out.thinking) {
          thinking = true;
          thinkingTokens = Number(out.thinkingTokens) || 0;
          waitedMs = Number(out.ms) || 0;
          if (typeof out.firstTokenMs !== 'number') thoughtOnly = true;
        }
      }
      if (measure === 'tps') {
        if (typeof out.tokensPerSecond === 'number') tps = out.tokensPerSecond;
        // 「有沒有量到速度」跟「是不是全在思考」是兩件事：速度量到了，一樣要判
        // 思考型（否則 11/11 全部答對會被說成「適合」，但其實一個答案字都沒有）。
        if (out.thinking) {
          thinking = true;
          thinkingTokens = Math.max(thinkingTokens, Number(out.thinkingTokens) || 0);
          waitedMs = Math.max(waitedMs, Number(out.ms) || 0);
          if (typeof out.firstTokenMs !== 'number') thoughtOnly = true;
        }
      }
    });
    if (ttft === null && tps === null && !thinking) {
      showVerdict('error', __t("沒有量到任何速度"), [__t("三步都回了成功，但沒有帶回首字或 token 數；請再測一次，或看伺服器日誌。")]);
      if (rerunEl) rerunEl.classList.remove('hidden');
      return;
    }
    var lines = [];
    if (ttft !== null) {
      lines.push(__t("首字延遲 ") + seconds(ttft) + __t(" 秒（") + seconds(slowTtft) + __t(" 秒以內才算快）。"));
    }
    if (tps !== null) {
      lines.push(__t("生成速度 ") + tps.toFixed(1) + __t(" 個 token/秒（") + slowTps + __t(" 個以上才算快）。"));
    }
    if (thinkingTokens > 0) {
      lines.push(__t("其中約 ") + thinkingTokens + __t(" 個 token 是思考，不是答案。"));
    }
    if (ttft === null) lines.push(__t("首字延遲沒有量到。"));
    if (tps === null) lines.push(__t("生成速度沒有量到。"));
    // 畫面上只顯示分數（品質 70% ＋速度 30%，跟詳情頁同一條公式）：判定字只留在
    // 資料庫給 fit_agent 用。沒量到速度就只算品質，不亂扣。
    var scorePoints = null;
    if (quality && quality.total) {
      var qualityRatio = Math.max(0, Math.min(1, quality.score / quality.total));
      var speedRatio = ttft === null ? null : Math.max(0, Math.min(1, (30000 - ttft) / 28000));
      scorePoints =
        speedRatio === null
          ? Math.round(qualityRatio * 100)
          : Math.round((qualityRatio * 0.7 + speedRatio * 0.3) * 100);
    }
    // 伺服器算好的分數優先（同一條公式，而且用逐題平均耗時；這裡只有首字延遲）。
    var effectivePoints =
      savedRecord && typeof savedRecord.points === 'number' ? savedRecord.points : scorePoints;
    var pointsText = effectivePoints === null ? '' : effectivePoints + __t(" 分");
    if (quality) {
      var visionUnmeasured = !!(quality.vision && quality.vision.state === 'unsupported');
      var failedLabels = [];
      var wrongLabels = [];
      var timeoutLabels = [];
      var skippedLabels = [];
      quality.items.forEach(function (item) {
        // 「端點不收圖」不是答錯：那份 500 不該出現在「答錯：…」裡。
        if (item.ok || (visionUnmeasured && item.id === 'vision')) return;
        failedLabels.push(item.label);
        // 三種「沒拿到分」要分開講：答錯（有答案、判錯）、逾時（上限內沒回完，
        // 多半是還在想）、沒跑（總時間用完）。全部寫成「答錯」會把一顆慢模型
        // 判成不會，換模型時就換錯（Sage 在一句「只輸出小寫英文」上想了 2,300+
        // 個 token，畫面卻說它「答錯」）。
        if (item.failure === 'timeout') timeoutLabels.push(item.label);
        else if (item.failure === 'skipped') skippedLabels.push(item.label);
        else wrongLabels.push(item.label);
      });
      var reasonParts = [];
      if (wrongLabels.length) reasonParts.push(__t("答錯：") + wrongLabels.join(__t("、")));
      if (timeoutLabels.length) reasonParts.push(__t("逾時：") + timeoutLabels.join(__t("、")));
      if (skippedLabels.length) reasonParts.push(__t("沒跑：") + skippedLabels.join(__t("、")));
      lines.push(
        __t("agent 能力 ") + quality.score + '/' + quality.total +
        (reasonParts.length ? __t("（") + reasonParts.join(__t("；")) + __t("）") : __t("（全部答對）")) + __t("。")
      );
      if (timeoutLabels.length) {
        lines.push(
          __t("「逾時」不算答錯：") + timeoutLabels.join(__t("、")) +
          __t(" 在時間上限內沒回完（思考型模型很常見）：那不是答錯，是沒量到。") +
          __t("它仍算在分母（沒有分數），所以分數看起來偏低不代表模型不會；") +
          __t("想知道它到底會不會，把推理強度改成 none 再測一次，或換一顆更快的模型。")
        );
      }
      if (skippedLabels.length) {
        lines.push(
          __t("「沒跑」是整個步驟的總時間用完，不是模型答錯；但那幾題沒有分數、仍算在分母，") +
          __t("所以這些分數反映的是「跑得完幾題」，不是「會不會」。")
        );
      }
      if (visionUnmeasured) {
        lines.push(__t("看圖這一項沒有量到：端點不收圖片（llama-server 沒掛 mmproj），不是模型答錯，也不計入上面的分數。"));
      }
      // 「關掉思考很快，但分數只有 3/6 是爛還是正常？」要有人回答。推理型模型的心算
      // 是走思考鏈的，關掉就掉分是它的特性，不是模型壞掉；不說清楚，使用者會
      // 把一顆沒問題的模型換掉，或者以為平台把答案算錯。
      // 這裡看的是「這顆模型會思考」（能力偵測），不是「這次真的想了」——
      // 就是想關掉才不會想，用 thinking 判斷反而永遠不觸發。
      var isThinkingModel = capabilityLines.some(function (line) {
        return String(line).indexOf(__t("會思考")) >= 0;
      });
      if (levelUsed === 'none' && isThinkingModel && failedLabels.length) {
        lines.push(
          __t("這次是關著思考測的：推理型模型的算術與多步推理靠思考鏈，關掉就會掉分。") +
          __t("想知道「") + failedLabels.join(__t("、")) + __t("」是它不會、還是只是不思考，") +
          __t("把推理強度改回 medium 再按「再測一次」，多花幾秒而已。")
        );
      }
      // 走到這裡詢問區塊一定已經關掉了（按「夠了」或關窗），所以不能再叫使用者去按
      // 「繼續深入測試」——那顆按鈕已經不在畫面上，要指到真的還在的「再測一次」。
      if (!deepDone) {
        lines.push(
          '這次只測了基礎 ${AI_AGENT_BASE_QUESTIONS.length} 題（深入 ${AI_AGENT_QUESTIONS.length - AI_AGENT_BASE_QUESTIONS.length} 題沒跑）；想更了解這顆模型，按「再測一次」會跑完整 ${AI_AGENT_QUESTIONS.length} 題。'
        );
      }
    }
    if (savedRecord) {
      var savedScore = savedRecord.score !== null && savedRecord.score !== undefined && savedRecord.total
        ? __t("（") + savedRecord.score + '/' + savedRecord.total + __t("）")
        : '';
      var savedPoints = typeof savedRecord.points === 'number' ? savedRecord.points + __t(" 分") : '—';
      lines.push(__t("已寫入「模型測試」紀錄：") + (savedRecord.model || '') + ' ' + savedPoints + savedScore + __t("，在左側選單的模型測試頁查得到。"));
    }
    if (capabilityLines.length) lines.push(__t("能力：") + capabilityLines.join(__t("；")) + __t("。"));

    // 「我明明把推理強度關掉了，怎麼還在思考？」要有人回答：先講這次到底用哪一級，
    // 真看到思考時再說清楚是「模型關不掉」還是「端點忽略」。
    var LEVEL_TEXT = { none: __t("none（不思考）"), low: 'low', medium: 'medium', high: 'high' };
    if (levelUsed) {
      lines.push(__t("這次測試用的推理強度：") + (LEVEL_TEXT[levelUsed] || levelUsed) + __t("。"));
    }
    var levelNote = '';
    if (thinking && levelUsed === 'none') {
      var cannotDisable = capabilityLines.some(function (line) {
        return String(line).indexOf(__t("無法完全關閉思考")) >= 0;
      });
      levelNote = cannotDisable
        ? __t("你選的是 none（不思考），能力偵測也說這顆模型「無法完全關閉思考」：關閉參數被忽略，選 none 只能退到它能給的最低等級，所以還是會想。要量到「不思考」的速度，得換一顆能關思考的模型（例如 Qwen3 系列）。")
        : __t("你選的是 none（不思考），端點卻還是讓模型思考：這條端點不接受（或忽略）關閉思考的參數，換一顆模型或端點再試。");
    }
    // 「再關一次思考」的建議只在還沒選 none 時才成立；已經 none 了還叫人家關，
    // 等於叫他做一件已經做過的事。
    var reopenAdvice = levelUsed === 'none'
      ? ''
      : __t("關掉思考再測一次（在「額外請求參數」加 chat_template_kwargs，或按表單上的「關閉 Qwen3 思考」），就會看到回答本身的速度。");

    // 品質太低就沒什麼好說的：速度再快，格式與工具呼叫會出錯。
    if (quality && quality.score <= poorScore) {
      showVerdict('error', pointsText ? pointsText + __t("：不建議當 agent") : __t("不建議當 agent"), lines.concat([
        quality.total + __t(" 題只通過 ") + quality.score + __t(" 題；選工具、填參數或讀懂工具回傳都會出錯。"),
        __t("聊天可能還是能用，但不要拿它當 agent 的主要模型。"),
      ]));
      if (rerunEl) rerunEl.classList.remove('hidden');
      unlockSave();
      return;
    }

    // 思考型模型：等待主要來自「想」，不是端點慢。這不是放水 ——
    // 真的慢（吞吐低、或想到 30 秒還沒開始回答）還是會掉到下面的「太慢」。
    if (thinking && (thoughtOnly || ttft === null || ttft > warnTtft)) {
      if (ttft !== null && ttft > slowThinkingMs) {
        showVerdict('error', pointsText + __t("：太慢（連思考都太久）"), lines.concat([
          __t("已經等了 ") + seconds(ttft) + __t(" 秒才看到第一個字，這顆模型想得太久（或端點一直在排隊）；不建議直接拿來對話。"),
        ], levelNote ? [levelNote] : []));
      } else if (thoughtOnly || ttft === null) {
        showVerdict('warning', __t("思考型模型：想太久，還沒開始回答"), lines.concat([
          __t("等了 ") + seconds(waitedMs) + __t(" 秒，模型還在想（約 ") + thinkingTokens + __t(" 個 token），一個答案字都還沒出現。"),
          // 額度是**測試自己**給的 1024（見 ai-test.ts 的 THROUGHPUT_REQUEST），
          // 不是設定頁的「回覆長度」——叫使用者去調表單只會白忙一場。
          (tps !== null
            ? __t("這不是端點慢：token 產得出來（") + tps.toFixed(1) + __t(" 個/秒），")
            : __t("這不是端點慢：")) +
            __t("是思考把這一步的 1024 個 token 額度吃光了。") + reopenAdvice,
        ], levelNote ? [levelNote] : []));
      } else {
        showVerdict('warning', __t("思考型模型：回答前會先想 ") + seconds(ttft) + __t(" 秒"), lines.concat([
          __t("這 ") + seconds(ttft) + __t(" 秒是模型在思考（約 ") + thinkingTokens + __t(" 個 token），不是端點慢") +
            (tps !== null ? __t("；生成速度 ") + tps.toFixed(1) + __t(" 個 token/秒，沒有問題。") : __t("。")),
          reopenAdvice ? __t("想快一點就關掉思考：同一顆模型的首字可以從 ") + seconds(ttft) + __t(" 秒降到 0.2 秒以內（在「額外請求參數」加 chat_template_kwargs，或按表單上的「關閉 Qwen3 思考」）。") : '',
        ].filter(Boolean), levelNote ? [levelNote] : []));
      }
      if (rerunEl) rerunEl.classList.remove('hidden');
      unlockSave();
      return;
    }

    var tooSlow = (ttft !== null && ttft > slowTtft) || (tps !== null && tps < slowTps);
    var slowish = (ttft !== null && ttft > warnTtft) || (tps !== null && tps < warnTps);
    if (tooSlow) {
      showVerdict('error', pointsText + __t("：太慢，不建議用"), lines.concat([
        __t("每次對話都要等這麼久，互動會像當機。建議換更快的模型或端點（有 GPU 的機器），或先關掉思考模式再測一次。"),
      ]));
    } else if (quality && quality.score < goodScore) {
      showVerdict('warning', pointsText + __t("：速度可以，但有缺口（") + quality.score + '/' + quality.total + __t("）"), lines.concat([
        __t("速度沒有問題，但 ") + quality.total + __t(" 題只通過 ") + quality.score + __t(" 題；多步驟的任務可能出錯，建議換更大的模型或先讓它只做單一工具的工作。"),
      ]));
    } else if (slowish) {
      showVerdict('warning', pointsText + __t("：偏慢"), lines.concat([
        __t("還是可以用，但連續對話會感覺到延遲；只偶爾問一兩個問題就沒關係。"),
      ]));
    } else {
      showVerdict('success', (pointsText ? pointsText + __t("：") : '') + __t("速度與品質都正常"), lines);
    }
    if (rerunEl) rerunEl.classList.remove('hidden');
    unlockSave();
  }
  function postStep(step) {
    return new Promise(function (resolve) {
      var fd = new FormData(formEl);
      fd.set('step', step);
      abort = new AbortController();
      fetch(endpoint, {
        method: 'POST', body: fd, headers: { accept: 'application/json' },
        credentials: 'same-origin', signal: abort.signal
      }).then(function (res) {
        return res.json().catch(function () {
          return { ok: false, message: __t("平台回了非 JSON 的回應（HTTP ") + res.status + __t("）") };
        }).then(function (body) { resolve(body || {}); });
      }).catch(function (error) {
        if (error && error.name === 'AbortError') { resolve({ cancelled: true }); return; }
        resolve({ ok: false, message: __t("連不上平台：") + (error && error.message ? error.message : error) });
      });
    });
  }
  /** 這次的結論寫進 model_tests（kind=agent）；存不起來不影響測試本身的結論。 */
  var savedRecord = null;
  async function saveAgentTest() {
    var saveEndpoint = dialog.getAttribute('data-save-endpoint');
    if (!saveEndpoint) return;
    var steps = stepEls
      .map(function (el) { return el.getAttribute('data-step'); })
      .filter(function (step) { return results[step] && results[step].ok; })
      .map(function (step) {
        var row = { step: step };
        var out = results[step];
        Object.keys(out).forEach(function (key) { row[key] = out[key]; });
        return row;
      });
    if (steps.length === 0) return;
    try {
      var res = await fetch(saveEndpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ steps: steps, profile: profileEl ? profileEl.value : '' })
      });
      var data = await res.json().catch(function () { return {}; });
      if (res.ok && data && data.record) savedRecord = data.record;
    } catch (error) {
      // 存紀錄失敗（資料庫忙、還沒建表）不該蓋掉「這顆模型適不適合」的結論。
      savedRecord = null;
    }
  }

  async function run() {
    if (running) return;
    if (!button || !button.closest('form')) return;
    running = true;
    resetRows();
    // 推理強度是這次測試的「條件」，跑之前先抄下來：能力偵測那一步不會再改它，
    // 但如果使用者中途改了（modal 開著時其實點不到），結論要說的是真正送出去的值。
    levelUsed = defaultEl ? defaultEl.value : '';
    savedRecord = null;
    if (unlockedEl) unlockedEl.classList.add('hidden');
    if (capabilityEl) { capabilityEl.classList.add('hidden'); capabilityEl.innerHTML = ''; }
    if (qualityEl) { qualityEl.classList.add('hidden'); qualityEl.innerHTML = ''; }
    if (deepEl) deepEl.classList.add('hidden');
    if (verdictEl) { verdictEl.className = 'mt-4 hidden'; verdictEl.innerHTML = ''; }
    if (liveEl) liveEl.classList.remove('hidden');
    if (rerunEl) rerunEl.classList.add('hidden');
    startedAt = Date.now();
    ticker = setInterval(function () { setCurrent(currentEl ? currentEl.textContent : ''); }, 100);
    if (!dialog.open) dialog.showModal();

    for (var i = 0; i < stepEls.length; i++) {
      if (!running) return;
      var el = stepEls[i];
      var step = el.getAttribute('data-step');
      var label = el.getAttribute('data-label') || step;
      el.setAttribute('data-state', 'active');
      setIcon(el, 'active', '');
      var icon = el.querySelector('[data-icon]');
      if (icon) { icon.textContent = ''; icon.className = 'mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center text-primary'; }
      var spinner = document.createElement('span');
      spinner.className = 'slot-test-spin slot-test-spin-sm';
      if (icon) icon.appendChild(spinner);
      setCurrent(__t("正在測 ") + label + '…');
      var out = await postStep(step);
      if (!running) return;
      if (out.cancelled) return;
      if (!out.ok) {
        el.setAttribute('data-state', 'error');
        setIcon(el, 'error', '✗');
        var failNote = el.querySelector('[data-note]');
        if (failNote) failNote.textContent = out.message || __t("失敗");
        finishFail(out.message);
        return;
      }
      results[step] = out;
      el.setAttribute('data-state', 'ok');
      setIcon(el, 'ok', '✓');
      if (step === 'capabilities') {
        // 建議值只顯示、不寫回表單（v1.97.4）：這裡以前會把使用者的選擇蓋成
        // 「建議的 medium」，而能力偵測是**第一步**，於是後面首字／生成速度／
        // 品質全都用 medium 去測 —— 使用者明明先選了「無（none）」。
        renderCapability(out.summary || [], {
          suggested: out.recommendedDefault || '',
          level: levelUsed
        });
        if (out.profile && profileEl) profileEl.value = JSON.stringify(out.profile);
        saveState();
        unlockSave();
      }
      if ((step === 'agent' || step === 'agent-deep') && out.quality) {
        renderQuality(combinedQuality());
        // 看圖結果併進 _capabilities：存檔之後才查得到「看不看得懂圖片」。
        if (out.quality.vision) mergeVision(out.quality.vision.state);
        unlockSave();
      }
      var note = el.querySelector('[data-note]');
      if (note) {
        if (step === 'capabilities') {
          note.textContent = (out.summary || []).join(__t("、")) || __t("能力偵測完成");
        } else if ((step === 'agent' || step === 'agent-deep') && out.quality) {
          note.textContent = __t("通過 ") + out.quality.score + '/' + out.quality.total + __t(" 題（") +
            (step === 'agent' ? __t("基礎") : __t("深入")) + __t("）");
        } else if (typeof out.tokensPerSecond === 'number') {
          note.textContent = out.tokensPerSecond.toFixed(1) + __t(" 個 token/秒") +
            (out.completionTokens
              ? __t("（") + out.completionTokens + __t(" 個 token") + (out.thinking ? __t("，都在思考") : '') + __t("）")
              : '');
        } else if (out.thinking && typeof out.firstTokenMs !== 'number') {
          // 只有秒數、沒有 token 數的寫法（「18 秒」）會被讀成「速度量到了」；
          // 說清楚是「都在思考、還沒開始回答」，跟結論同一句話。
          note.textContent = seconds(out.ms) + __t(" 秒都在思考（") + (out.completionTokens || 0) +
            __t(" 個 token），還沒開始回答");
        } else if (typeof out.firstTokenMs === 'number') {
          note.textContent = seconds(out.firstTokenMs) + __t(" 秒到第一個字") + (out.answer ? ' · ' + out.answer : '');
        } else {
          note.textContent = seconds(out.ms) + __t(" 秒") + (out.answer ? ' · ' + out.answer : '');
        }
      }
      // 基礎題跑完、下一列是深入測試：先問，不問就直接往下跑等於強迫每顆都測完整 8 題。
      if (step === 'agent') {
        var next = stepEls[i + 1];
        if (next && next.getAttribute('data-step') === 'agent-deep') {
          var goDeeper = await askDeep();
          if (!running) return;
          if (!goDeeper) {
            next.setAttribute('data-state', 'idle');
            setIcon(next, 'idle', '–');
            var skipNote = next.querySelector('[data-note]');
            if (skipNote) skipNote.textContent = '沒有跑（分數只算基礎 ${AI_AGENT_BASE_QUESTIONS.length} 題）';
            break;
          }
        }
      }
    }
    await saveAgentTest();
    finish();
  }

  if (button) button.addEventListener('click', run);
  // 「繼續深入測試／夠了，看結果」這兩顆按鈕一定要有人聽：只畫出按鈕不綁事件，
  // 按下去 askDeep() 的 promise 永遠不會 resolve，畫面就卡在「基礎題測完了」。
  if (deepEl) deepEl.addEventListener('click', function (event) {
    var btn = event.target && event.target.closest ? event.target.closest('[data-deep]') : null;
    if (!btn) return;
    answerDeep(btn.getAttribute('data-deep') === 'yes');
  });
  closeEls.forEach(function (el) { el.addEventListener('click', function () { dialog.close(); }); });
  if (rerunEl) rerunEl.addEventListener('click', run);
  dialog.addEventListener('close', stopRunning);
  dialog.addEventListener('cancel', stopRunning);
})();
</script>`;
