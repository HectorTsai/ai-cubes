/**
 * 決策模型插槽的「測試」對話框（`/bindings/systemone?tab=config`）。
 *
 * ## 為什麼是對話框、而不是頁面上多一顆鈕
 *
 * 純 CPU 的模型回一題要十幾秒，三題加暖機可能接近一分鐘。按鈕按下去如果只是
 * 「頁面等一下」，使用者會以為壞掉再按一次（等於同時跑兩份推論，更慢）。所以：
 *
 * - 按下就開 `<dialog>`（原生 modal：遮罩、ESC、焦點鎖定都交給瀏覽器）。
 * - 裡面有**轉圈動畫 ＋ 目前正在測哪一步 ＋ 已花幾秒**，讓人看得出還活著。
 * - 每一步回來就把結果打在清單上，下一步換行繼續 —— 真的照順序跑四次請求，
 *   不是一條假的進度條。
 * - 跑完給一句結論：快／偏慢／**太慢，不適合當決策模型**。
 *
 * ## 資料從哪來
 *
 * 只送**表單上的值**（`FormData`）到 `/bindings/<slot>/decision-test`，跟現有的
 * 「測試連線」同一個原則：先確認再存，測試不會寫資料庫。三種題型各一題、外加
 * 暖機一題，共四次請求。
 *
 * ## 沒有 JavaScript 時
 *
 * 這顆鈕是 `type="button"`，沒有 JS 就什麼都不會發生 —— 但存檔仍然可用。測試是
 * 加值功能，不該為了它在沒有 JS 的環境偽裝出一個會動的按鈕。
 *
 * @module
 */

import { DECISION_TEST_SLOW_MS, DECISION_TEST_STEP_HINTS, DECISION_TEST_STEP_LABELS, DECISION_TEST_STEPS } from "../services/decision-test";
import type { DecisionTestStep } from "../services/decision-test";
import { esc } from "./layout";

/** 測試鈕的 id：對話框的程式用 `getElementById` 找它（一頁只有一顆）。 */
export const DECISION_TEST_BUTTON_ID = "decision-test-start";

/** 對話框的 id；測試（與程式）都靠它找元素。 */
export const DECISION_TEST_DIALOG_ID = "decision-test";

function stepRow(step: DecisionTestStep): string {
  const measured = step !== "warmup";
  return `<li class="slot-test-step flex items-start gap-2 text-sm" data-step="${esc(step)}" data-measured="${measured ? "true" : "false"}" data-label="${esc(DECISION_TEST_STEP_LABELS[step])}">
    <span class="mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center text-base-content/40" data-icon aria-hidden="true">•</span>
    <div class="min-w-0">
      <div class="font-medium">${esc(DECISION_TEST_STEP_LABELS[step])}${measured ? "" : `<span class="ml-1 text-[11px] font-normal text-base-content/40">不列入速度</span>`}</div>
      <div class="text-xs text-base-content/50" data-note>${esc(DECISION_TEST_STEP_HINTS[step])}</div>
    </div>
  </li>`;
}

/**
 * 對話框本體。放在設定表單**外面**（`<form>` 裡不能再嵌表單，而且 modal 不該
 * 隨著表單重畫被清掉）。
 */
export function decisionTestDialog(slot: string): string {
  return `<dialog id="${DECISION_TEST_DIALOG_ID}" class="ui-dialog ui-dialog-wide" aria-labelledby="decision-test-title"
    data-endpoint="/bindings/${esc(slot)}/decision-test" data-slow-ms="${DECISION_TEST_SLOW_MS}">
    <div class="ui-dialog-card">
      <div class="flex items-start justify-between gap-3">
        <div class="min-w-0">
          <h2 id="decision-test-title" class="text-base font-semibold">測試決策模型</h2>
          <p class="mt-1 text-xs leading-5 text-base-content/60">
            用設定表單上的值真的送 4 次請求（不會儲存）：暖機一次，再測是非題、選項題、評分題各一題，
            並量每一題的耗時。純 CPU 的模型可能要十幾秒才回來。
          </p>
        </div>
        <button type="button" class="btn btn-ghost btn-sm" data-test-close aria-label="關閉">✕</button>
      </div>
      <ol class="mt-4 space-y-2.5" data-test-steps>
        ${DECISION_TEST_STEPS.map(stepRow).join("")}
      </ol>
      <div class="mt-4 flex items-center gap-3 rounded-lg bg-base-200 px-3 py-2.5" data-test-live>
        <span class="slot-test-spin" aria-hidden="true"></span>
        <div class="min-w-0">
          <div class="text-sm" data-test-current>準備中…</div>
          <div class="mt-0.5 text-xs text-base-content/50" data-test-elapsed></div>
        </div>
      </div>
      <div class="mt-4 hidden" data-test-verdict role="status"></div>
      <div class="mt-5 flex flex-wrap items-center justify-end gap-2">
        <button type="button" class="btn btn-primary btn-sm hidden" data-test-rerun>再測一次</button>
        <button type="button" class="btn btn-ghost btn-sm" data-test-close>關閉</button>
      </div>
    </div>
  </dialog>`;
}

/**
 * 對話框的行為。刻意用原生 JS 而不是 Alpine：
 *
 * - 這一段只在「這一頁、這顆插槽」需要，不必進全域的 Alpine 元件表。
 * - 測試的四次請求有取消（關視窗就 abort）與序列依賴，寫成一段小狀態機比
 *   Alpine 的 `x-data` 好讀。
 *
 * 速度判定放在這裡（門檻由 `data-slow-ms` 傳進來，只有一份定義在 server）：
 *
 * - 中位數 > 門檻 → 太慢（紅）。
 * - 中位數 > 門檻一半 → 偏慢（橘）。
 * - 其餘 → 適合（綠）。
 */
export const DECISION_TEST_BOOT = `<script>
(function () {
  var dialog = document.getElementById('${DECISION_TEST_DIALOG_ID}');
  if (!dialog) return;
  var button = document.getElementById('${DECISION_TEST_BUTTON_ID}');
  var endpoint = dialog.getAttribute('data-endpoint');
  var slowMs = Number(dialog.getAttribute('data-slow-ms')) || 3000;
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
  var formEl = null;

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
    if (elapsedEl) elapsedEl.textContent = '已花 ' + seconds(Date.now() - startedAt) + ' 秒';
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
    if (abort) { abort.abort(); abort = null; }
  }
  function finishFail(message) {
    stopRunning();
    if (liveEl) liveEl.classList.add('hidden');
    setCurrent('測試中止');
    showVerdict('error', '測試沒有完成', [message || '不確定是哪一步失敗。']);
    if (rerunEl) rerunEl.classList.remove('hidden');
  }
  function finish(measured) {
    stopRunning();
    if (liveEl) liveEl.classList.add('hidden');
    if (measured.length === 0) {
      showVerdict('error', '沒有量到任何一題的耗時', ['四步都回了成功，但沒有帶回耗時；請再測一次，或看伺服器日誌。']);
      if (rerunEl) rerunEl.classList.remove('hidden');
      return;
    }
    var sorted = measured.slice().sort(function (a, b) { return a - b; });
    var mid = Math.floor(sorted.length / 2);
    var median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
    var max = sorted[sorted.length - 1];
    var perType = '三題：' + measured.map(function (ms) { return seconds(ms) + ' 秒'; }).join('／') +
      '；中位數 ' + seconds(median) + ' 秒、最慢 ' + seconds(max) + ' 秒。';
    if (median > slowMs) {
      showVerdict('error', '太慢了：這個模型不適合當決策模型', [
        perType,
        '這個速度下每次判斷都要等 ' + seconds(median) + ' 秒，互動會像當機。建議換更快的端點或模型（例如有 GPU 的機器，或 FastFlowLM 的 d3:mini）。',
      ]);
    } else if (median > slowMs / 2) {
      showVerdict('warning', '可以用，但偏慢', [
        perType,
        '單題在 ' + seconds(slowMs / 2) + ' 秒以內才算快；這個模型勉強可用，但連續判斷時會感覺到延遲。',
      ]);
    } else {
      showVerdict('success', '適合：速度正常', [perType]);
    }
    if (rerunEl) rerunEl.classList.remove('hidden');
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
          return { ok: false, message: '平台回了非 JSON 的回應（HTTP ' + res.status + '）' };
        }).then(function (body) { resolve(body || {}); });
      }).catch(function (error) {
        if (error && error.name === 'AbortError') { resolve({ cancelled: true }); return; }
        resolve({ ok: false, message: '連不上平台：' + (error && error.message ? error.message : error) });
      });
    });
  }
  async function run() {
    if (running) return;
    if (!button || !button.closest('form')) return;
    formEl = button.closest('form');
    running = true;
    resetRows();
    if (verdictEl) { verdictEl.className = 'mt-4 hidden'; verdictEl.innerHTML = ''; }
    if (liveEl) liveEl.classList.remove('hidden');
    if (rerunEl) rerunEl.classList.add('hidden');
    startedAt = Date.now();
    ticker = setInterval(function () { setCurrent(currentEl ? currentEl.textContent : ''); }, 100);
    if (!dialog.open) dialog.showModal();

    var measured = [];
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
      setCurrent('正在測 ' + label + '…');
      var out = await postStep(step);
      if (!running) return;
      if (out.cancelled) return;
      if (!out.ok) {
        el.setAttribute('data-state', 'error');
        setIcon(el, 'error', '✗');
        var failNote = el.querySelector('[data-note]');
        if (failNote) failNote.textContent = out.message || '失敗';
        finishFail(out.message);
        return;
      }
      el.setAttribute('data-state', 'ok');
      setIcon(el, 'ok', '✓');
      var note = el.querySelector('[data-note]');
      if (note) {
        note.textContent = seconds(out.ms) + ' 秒' + (out.answer ? ' · ' + out.answer : '');
      }
      if (el.getAttribute('data-measured') === 'true' && typeof out.ms === 'number') measured.push(out.ms);
    }
    finish(measured);
  }

  if (button) button.addEventListener('click', run);
  closeEls.forEach(function (el) { el.addEventListener('click', function () { dialog.close(); }); });
  if (rerunEl) rerunEl.addEventListener('click', run);
  dialog.addEventListener('close', stopRunning);
  dialog.addEventListener('cancel', stopRunning);
})();
</script>`;
