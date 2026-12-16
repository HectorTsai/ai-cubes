/**
 * 「模型測試」頁（`/model-tests`）：選一顆模型、跑一輪、看結果，歷史留在 DB。
 *
 * ## 這一頁不是設定頁
 *
 * 它不動任何綁定、也不寫任何 Cube 的設定：填端點＋金鑰＋模型，測完就寫一列
 * `model_tests`。想真的換模型，還是去 AI／嵌入／決策插槽的設定頁存檔 ——
 * 「先測再決定」與「存進去」是兩件事，混在一起就會出現「測完忘了存」或
 * 「存了才發現不能用」。
 *
 * ## 為什麼測的種類用切換、而不是四個表單
 *
 * 四種測試的輸入完全一樣（端點、金鑰、模型），差別只有「跑哪幾步」。四個表單
 * 等於四份同樣的欄位要各自維護，而且使用者會不知道「我剛剛填的那組端點還在
 * 不在」。切種類只換右邊的步驟清單，輸入留著。
 *
 * ## 結論由伺服器算
 *
 * 畫面只顯示每一步回來的原始結果；分數、判定（適合／普通／不適合）與
 * 「適合當 agent／翻譯／嵌入／決策」五個旗標都在 `POST /model-tests/save`
 * 由伺服器算好存進 DB，這頁再把回傳的結論畫出來。所以「這頁說 5/6、歷史說 4/6」
 * 不可能發生。
 *
 * @module
 */

import type { PageModel, ReasoningLevel, SessionUser } from "@aicubes/shared";
import { esc, flashBlock, layout, pageHeader } from "./layout";
import { listFacts } from "./page-facts";
import { modelIcon } from "./model-icons";
import {
  MODEL_CHAMPION_LABEL,
  MODEL_REASONING_LABELS,
  MODEL_TEST_KIND_LABELS,
  capabilityMatchesConfig,
  championGroupKeyOf,
  championGroupsOf,
  championKeyOf,
  championKeysOf,
  isCurrentCapabilityProfile,
  modelSpeedText,
} from "../services/model-tests";
import type {
  ModelLevelProfile,
  ModelProfile,
  ModelProfileStats,
  ModelTestKind,
} from "../services/model-tests";
import { CAPABILITY_STATE_LABELS, MODEL_CAPABILITIES } from "../services/model-capabilities";
import type { CapabilitySpec, CapabilityState } from "../services/model-capabilities";
import { PAGE_TEST_SUITES } from "../services/model-test-suites";
import type { PageTestSuite } from "../services/model-test-suites";
import { AI_TEST_CAPABILITY_PROBES } from "../services/ai-test";
import { t } from "../i18n";

function stamp(ms: number | null): string {
  if (!ms) return "—";
  return new Date(ms).toLocaleString("zh-TW", { hour12: false });
}

/**
 * 能力狀態的底色／字色：綠＝會、黃＝部分、紅＝不會。
 *
 * 顏色用 `*-soft`／`*-strong` 這組主題色（淺色是淡底深字、深色是半透明底亮字），
 * 不寫死 hex —— 換主題時整排圖示會自己跟著變。
 */
const CAPABILITY_TONE: Record<CapabilityState, string> = {
  ok: "bg-success-soft text-success-strong",
  partial: "bg-warning-soft text-warning-strong",
  fail: "bg-error-soft text-error-strong",
};

/** 沒量到的能力是**灰的**，不是紅的 —— 「沒測」不等於「不會」。 */
const CAPABILITY_UNMEASURED_TONE = "bg-base-200 text-base-content/30";

/**
 * 卡片上畫哪幾項能力：**量得到的那 12 項**（9 項對話 ＋ 翻譯／嵌入／決策）。
 *
 * 翻譯／嵌入／決策各有一種專用測試，結論只在那張 `model_tests` 列（沒有
 * `capabilities_json`），所以它們的狀態是「這一種測試最近一次的判定」換出來的
 * （{@link kindCapabilityMark}）。以前不放進來，理由是「上面那排『嵌入模型 100 分』
 * 已經講了」—— 可是那一排會被一排灰色圖示搶走目光：剛測完嵌入的模型，下面的小圖
 * 還是全部灰的，看起來像什麼都沒量到（v2.11.5）。
 *
 * 語音／生成圖片／動畫／安全檢查沒有對應的 Cube，畫出來永遠是灰的，改成在下面的
 * 說明列寫一次。
 */
const CARD_CAPABILITIES: readonly CapabilitySpec[] = MODEL_CAPABILITIES.filter(
  (spec) => spec.measuredBy !== null,
);

/**
 * 滑鼠移過去的那個小氣泡：**標題（是什麼）＋一句話（怎麼量）＋小字（什麼時候量的）**。
 *
 * 為什麼不用原生的 `title`：那是瀏覽器畫的，要等一秒、只有一行、字級不受主題控制，
 * 而卡片上的圖示（Σ、燈泡、大括號…）光看形狀分不出是哪一項能力 —— 使用者移過去
 * 就是想立刻知道「這顆圖示是什麼意思」。所以自己畫（`services/uno.ts` 的 `HINT_CSS`），
 * 同一個字串也留給 `aria-label`：讀螢幕的人、觸控裝置（沒有 hover）都還有字可聽。
 */
function hintBox(title: string, body: string, foot: string): string {
  return `<span class="mt-tip-box"><span class="mt-tip-title">${esc(title)}</span><span class="mt-tip-body">${esc(
    body,
  )}</span>${foot ? `<span class="mt-tip-foot">${esc(foot)}</span>` : ""}</span>`;
}

/** 能力格要用的最小值：狀態與量到的時間（對話能力查 `capabilities`，其餘由判定換算）。 */
interface CapabilityMark {
  state: CapabilityState;
  at: number;
}

/**
 * 沒量到的那一格，氣泡最後一行要說「按哪一顆」。對話能力是「進階測試」，翻譯／
 * 嵌入／決策各有一顆自己的鈕 —— 寫「進階測試」會讓人按錯鈕，量不到還以為壞了
 * （v2.11.5）。
 */
function unmeasuredHintOf(spec: CapabilitySpec): string {
  const kind = spec.measuredBy?.[0];
  if (!kind || kind === "chat") return t("跑一次進階測試就會量到");
  const label = PAGE_TEST_SUITES.find((suite) => suite.id === kind)?.label;
  return label ? `${t("按「")}${label}${t("」就會量到")}` : `${t("跑一次")}${MODEL_TEST_KIND_LABELS[kind]}${t("測試就會量到")}`;
}

/**
 * 一格能力：圖示＋狀態色，滑鼠移過去用氣泡說明「這顆圖示是哪一項能力、怎麼量的」。
 *
 * 圖示本身（Σ／燈泡／大括號）只表達形狀，不說明量什麼；把「怎麼量」放進氣泡，是
 * 因為那句話會隨 Cube 帶來的題目改變，寫死在卡片上會變成一大段字（v2.01.14）。
 */
function capabilityChip(spec: CapabilitySpec, snapshot: CapabilityMark | undefined): string {
  const state = snapshot?.state ?? null;
  const stateText = state ? CAPABILITY_STATE_LABELS[state] : t("還沒量到");
  const foot = snapshot ? `${stamp(snapshot.at)} ${t("量的")}` : unmeasuredHintOf(spec);
  const body = `${t("怎麼量：")}${spec.hint}`;
  const label = `${spec.label}${t("：")}${stateText}${t("。")}${body}${t("。")}${foot}`;
  return `<span role="img" data-cap="${esc(spec.id)}" data-state="${esc(state ?? "none")}" aria-label="${esc(
    label,
  )}" class="mt-tip inline-flex h-6 w-6 items-center justify-center rounded-md ${
    state ? CAPABILITY_TONE[state] : CAPABILITY_UNMEASURED_TONE
  }">${modelIcon(spec.id, "h-3.5 w-3.5")}${hintBox(`${spec.label} · ${stateText}`, body, foot)}</span>`;
}

/**
 * 翻譯／嵌入／決策沒有 `capabilities_json`：那一種測試最近一次的判定，就是這項能力
 * 的狀態（`good`／`fair`／`poor`）。
 *
 * 只看 `latest[kind]`：`unknown`（跑到一半、單題測試）代表「這一輪沒有結論」，跟
 * `applyRecord()` 對 `latest` 的規則一致 —— 拿它畫成「不會」會把一次跑壞的紀錄
 * 說成模型的問題。
 */
function kindCapabilityMark(
  profile: ModelProfileStats,
  kind: ModelTestKind,
): CapabilityMark | undefined {
  const latest = profile.latest[kind];
  if (!latest) return undefined;
  if (latest.verdict === "good") return { state: "ok", at: latest.at };
  if (latest.verdict === "fair") return { state: "partial", at: latest.at };
  if (latest.verdict === "poor") return { state: "fail", at: latest.at };
  return undefined;
}

/**
 * 「對話模型 88 分」這種一行。冠軍是分數最高的那一顆（紫底＋獎盃）。
 *
 * 分數＝品質 70% ＋速度 30%（`modelScoreOf()`）；畫面上不再出現「適合／普通／
 * 不適用」——那三個字留給資料庫的 `verdict` 與 `fit_agent` 用。
 */
function kindBadge(
  profile: ModelProfileStats,
  kind: ModelTestKind,
  champion: boolean,
  solo: boolean,
): string {
  const info = profile.latest[kind];
  const points = profile.kindPoints[kind] ?? null;
  const ratio = info && info.score !== null && info.total !== null ? `${info.score}/${info.total} ${t("題")}` : "";
  const speedText = modelSpeedText(kind, profile.kindSpeeds[kind]);
  const kindLabel = MODEL_TEST_KIND_LABELS[kind];
  const pointsText = points === null ? "—" : `${points} ${t("分")}`;
  const stale = profile.kindStale[kind] === true;
  const title = champion
    ? `${kindLabel} · ${MODEL_CHAMPION_LABEL}${t("（")}${pointsText}${t("）")}`
    : `${kindLabel} · ${pointsText}${stale ? t("（不同題組）") : ""}`;
  const body = champion
    ? t("同一個端點、同一種測試、同一個思考等級、同一套題裡分數最高（品質 70% ＋速度 30%），不是單看速度")
    : solo
      ? t("這個端點上、這個思考等級只有它一顆用目前題組測過這一種測試：沒有比較對象，所以不標冠軍（不是它輸了）。同一台機器上再測一顆就會比出來")
      : stale
      ? t("這一輪跟目前題組不是同一套題（題目改過、或題數不同）：分數照留著參考，但不能跟目前題組的分數一起排，要用同一套題重測")
      : t("分數＝品質 70% ＋速度 30%（0–100）：答對幾題、加上首字延遲");
  const foot = [ratio, speedText, solo ? t("這一組只有它一顆（沒得比）") : "", stale ? t("不同題組（重測才能跟目前題組比）") : ""].filter(Boolean).join(t("，"));
  const chip = champion
    ? `<span class="badge badge-sm badge-champion gap-0.5">${modelIcon("trophy", "h-3 w-3")}${esc(pointsText)}</span>`
    : `<span class="badge badge-sm badge-ghost">${esc(pointsText)}</span>`;
  return `<span class="mt-tip inline-flex items-center gap-1.5 whitespace-nowrap text-xs" aria-label="${esc(
    `${title}${t("。")}${foot}`,
  )}">
    <span class="text-base-content/55">${esc(kindLabel)}</span>${chip}${
      solo ? `<span class="text-[10px] text-base-content/40">${esc(t("沒得比"))}</span>` : ""
    }${stale ? `<span class="text-[10px] text-base-content/40">${esc(t("不同題組"))}</span>` : ""}${hintBox(
      title,
      body,
      foot,
    )}</span>`;
}

/**
 * 卡片第二行：會不會思考、生成速度、首字延遲。
 *
 * 這一排以前是「思考：會（88 token）　生成速度 57.5 tok/s　首字 6.2s」三個短句；
 * 現在只留圖示與數字，單位照數字寫（tok/s、s），「這格在講什麼」放滑鼠移過去的
 * 氣泡（跟能力圖示同一套 `mt-tip`）。
 */
function metaChips(profile: ModelProfileStats): string {
  const chips: string[] = [];
  if (profile.thinking === null) {
    chips.push(
      `<span class="mt-tip inline-flex items-center gap-1 text-base-content/40">${modelIcon(
        "thinking",
        "h-3.5 w-3.5",
      )}${esc(t("沒量到"))}${hintBox(
        t("思考 · 沒量到"),
        t("會不會先想再答：思考型模型先產生 reasoning token 才吐答案，首字看起來就慢"),
        t("這一顆還沒量到"),
      )}</span>`,
    );
  } else {
    const tokens = profile.thinking && profile.thinkingTokens ? ` ${profile.thinkingTokens} tok` : "";
    chips.push(
      `<span class="mt-tip inline-flex items-center gap-1 ${
        profile.thinking ? "text-primary" : "text-base-content/50"
      }">${modelIcon("thinking", "h-3.5 w-3.5")}${profile.thinking ? t("會思考") : t("不思考")}${esc(
        tokens,
      )}${hintBox(
        t("思考"),
        t("會不會先想再答：思考型模型先產生 reasoning token 才吐答案，首字看起來就慢"),
        profile.thinking && profile.thinkingTokens ? `${profile.thinkingTokens} ${t("個思考 token")}` : "",
      )}</span>`,
    );
  }
  if (profile.tokensPerSecond !== null) {
    chips.push(
      `<span class="mt-tip inline-flex items-center gap-1 text-base-content/70">${modelIcon(
        "speed",
        "h-3.5 w-3.5",
      )}${profile.tokensPerSecond.toFixed(1)} tok/s${hintBox(
        t("生成速度"),
        t("每秒吐幾個 token；同一個端點上比，越高越快"),
        `${profile.tokensPerSecond.toFixed(1)} tok/s`,
      )}</span>`,
    );
  }
  if (profile.firstTokenMs !== null) {
    chips.push(
      `<span class="mt-tip inline-flex items-center gap-1 text-base-content/70">${modelIcon(
        "clock",
        "h-3.5 w-3.5",
      )}${(profile.firstTokenMs / 1000).toFixed(1)}s${hintBox(
        t("首字延遲"),
        t("送出問題到第一個字出現要多久（排隊＋prefill；思考型模型還要先想完）"),
        `${(profile.firstTokenMs / 1000).toFixed(1)} ${t("秒")}`,
      )}</span>`,
    );
  }
  if (profile.tokensPerSecond === null && profile.firstTokenMs === null) {
    chips.push(`<span class="text-base-content/40">${esc(t("速度沒量到"))}</span>`);
  }
  return chips.join("");
}

/**
 * 卡片右下角那顆垃圾桶（24×24 線條圖示）。
 *
 * 為什麼是圖示不是「刪除」兩個字：那一行只有一個小日期，再放兩個字會把卡片
 * 下緣撐出一段空白；而卡片已經有十幾個小圖示，一顆垃圾桶＋`title` 氣泡不會
 * 讓人誤會成別的功能。
 */
function trashIcon(): string {
  return `<svg class="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M4.5 6.5h15" /><path d="M9.5 6.5V4.5h5v2" /><path d="M7.5 6.5V19h9V6.5" /><path d="M10.5 10.5v5M13.5 10.5v5" /></svg>`;
}

/**
 * 一顆模型的卡片：名字、端點、思考、速度、測過哪幾種（含冠軍）、量到的能力。
 *
 * 為什麼從「一張大表」改成「一顆一張卡」：能力有十幾項，塞進表格的一格會變成
 * 一團字；而使用者真正在比的是「這顆會什麼、多快、是不是冠軍」，一顆一張卡才
 * 排得下。文字全部收成圖示＋顏色（v2.01.13），「這顆圖示是什麼、怎麼量的」放
 * 滑鼠移過去的氣泡（v2.01.14），顏色意義一頁寫一次在下面那列。
 *
 * 卡片**整張都可以點**（v2.01.17）：點下去把這一組「端點＋模型名＋卡片上選的思考級」
 * 填回上面的表單，不必手抄（v2.01.28 補上思考級）。為什麼是整張卡而不是角落一顆小按鈕：
 * 卡片上已經有十幾個小
 * 圖示，再加一顆按鈕會變成「點哪裡都怕點錯」；而整張卡可點的代價只是 hover 與
 * 焦點的視覺回饋（見 `services/uno.ts` 的 `PICK_CSS`）。
 */
function profileCard(
  profile: ModelProfile,
  champions: ReadonlySet<string>,
  solo: ReadonlySet<string>,
): string {
  const hasChampion = profile.levels.some((level) =>
    level.kinds.some((kind) =>
      champions.has(championKeyOf(profile.baseUrl, kind, profile.model, level.level)),
    ),
  );
  const capability = capabilityProfileOf(profile);
  // 推理模型才給下拉：非推理模型四級跑起來完全一樣，給了下拉只會讓人以為有差。
  const reasoning = capability?.reasoning === true;
  const nonReasoning = capability?.reasoning === false;
  // 選項照這顆模型真的分得出來的段數給 —— 跟表單是**同一條規則**（`reasoningModeOf()`）。
  //
  // 三種狀態要分開：量到不思考（一級，不給下拉）／只有開／關（兩項）／四級各自不同
  // （四級，沒跑過的那幾級照樣列，面板說「還沒測」）。兩段模型原本也列四級：低跟關、
  // 高跟中送出去的參數完全一樣，切「低」跟切「關」看到的是同一件事，卻像是四種
  // 不同的測法。
  //
  // 還沒量到對照表時只列真的跑過的那幾級：沒跑過就沒有東西可看，列四個空面板只是
  // 讓人以為「這顆有四種測法」。
  const options = cardLevelOptions(profile, capability);
  // 下拉放右上方（原本是「最近 <時間>」那格）：時間是最少看的資訊，等級是常常
  // 切換的，兩個擠在同一行時時間不該佔掉那個位置。
  const levelSwitch =
    options.length > 1
      ? `<label class="flex shrink-0 items-center gap-1.5 text-[11px] text-base-content/55" data-mt-level-switch onclick="event.stopPropagation()">
           <span>${esc(t("思考"))}</span>
           <select class="select select-bordered select-sm" data-mt-level aria-label="${esc(t("切換思考等級看那一段的結果"))}">
             ${options
               .map(
                 (option) =>
                   `<option value="${esc(option.level)}"${option.recent ? " selected" : ""}>${esc(
                     `${option.label}${option.note}`,
                   )}</option>`,
               )
               .join("")}
           </select>
         </label>`
      : "";
  return `<div class="mt-pick rounded-xl border border-base-300 bg-base-100 p-3" data-model-profile${
    hasChampion ? ' data-mt-champion="1"' : ""
  } role="button" tabindex="0" data-mt-pick data-pick-base-url="${esc(
    profile.baseUrl,
  )}" data-pick-model="${esc(profile.model)}" aria-label="${esc(
    `${t("把")} ${profile.model}${t("（")}${profile.baseUrl || t("沒有端點")}${t("）這組")}${
      reasoning
        ? t("端點、模型與卡片上選的思考等級")
        : nonReasoning
          ? t("端點與模型（量到不思考，思考會填「關」）")
          : t("端點與模型")
    }${t("填進上方表單再測一次")}`,
  )}">
    <div class="flex flex-wrap items-start justify-between gap-2">
      <div class="min-w-0">
        <div class="font-medium break-all">${esc(profile.model)}</div>
        <div class="text-[11px] text-base-content/50 break-all">${esc(profile.baseUrl || t("（沒有端點）"))}</div>
      </div>
      ${levelSwitch}
    </div>
    ${mappingLine(profile)}
    ${options
      .map((option) =>
        option.view
          ? levelPanel(profile, option.view, champions, solo, option.recent)
          : emptyLevelPanel(option),
      )
      .join("")}
    <div class="mt-2 flex items-center justify-end gap-1.5" data-mt-last-at>
      <span class="text-[11px] text-base-content/45">${esc(t("最近"))} ${esc(stamp(profile.lastAt))}</span>
      <form method="post" action="/model-tests/delete" class="inline-flex" data-mt-delete
            data-confirm="${esc(
              `${t("刪除「")}${profile.model}${t("」在這一台端點上的全部測試紀錄（所有思考等級與各種測試）？刪掉之後這張卡片會消失，無法復原。")}`,
            )}">
        <input type="hidden" name="baseUrl" value="${esc(profile.baseUrl)}" />
        <input type="hidden" name="model" value="${esc(profile.model)}" />
        <button type="submit" class="btn btn-ghost btn-xs h-6 min-h-0 w-6 px-0 text-base-content/40 hover:text-error" aria-label="${esc(
          `${t("刪除「")}${profile.model}${t("」的全部測試紀錄")}`,
        )}" title="${esc(t("刪除這顆模型的全部測試紀錄"))}">${trashIcon()}</button>
      </form>
    </div>
  </div>`;
}

/**
 * 卡片上的思考選單要給幾個選項：**跟表單同一條規則**（`reasoningModeOf()`）。
 *
 * - 量到不思考：一級，不給下拉。
 * - 只有開／關（`binary`）：兩項，只寫「關」「開」（對照表已經在同一張卡片的徽章上，
 *   不在選項裡重複「＝低」「＝中＝高」）。
 * - 四級各自不同：四級都列（沒跑過的那幾級寫「還沒測」，否則使用者不知道自己只
 *   跑了一級）。
 * - 還沒量到對照表（沒有 profile，或舊版沒留下 `mapping`）：照資料庫裡真的跑過的
 *   那幾級列。
 *
 * 選項的值一定是「面板真的畫得出來的那一級」：下拉切換是拿值去找同名的面板
 * （`data-mt-level-panel`），值跟面板對不上就會整張空白。
 */
interface CardLevelOption {
  /** 選項的值，也是面板的鍵。 */
  level: ReasoningLevel;
  /** 這一級的面板資料；null＝這一段還沒測過。 */
  view: ModelLevelProfile | null;
  /** 選項文字（「關」「開」「低」…）。 */
  label: string;
  /** 這一段含著「最近跑過的那一級」：伺服器先打開它。 */
  recent: boolean;
  /** 接在選項文字後面的補充（「（最近）」「（還沒測）」）。 */
  note: string;
}

function cardLevelOptions(
  profile: ModelProfile,
  capability: Record<string, unknown> | null,
): CardLevelOption[] {
  const groups = reasoningGroupsOf(capability?.mapping);
  // 只有**真的量到**「不會思考」才算 off：舊 profile 的 reasoning 可能是 undefined
  // （那時還沒有這個欄位），傳 false 進去會把「還沒量過」誤畫成「只剩關」。
  const measured = capability?.reasoning;
  const mode = reasoningModeOf({
    ...(typeof measured === "boolean" ? { reasoning: measured } : {}),
    groups,
  });
  const views = new Map(profile.levels.map((view) => [view.level, view] as const));
  const optionOf = (
    level: ReasoningLevel,
    label: string,
    recent: boolean,
  ): CardLevelOption => {
    const view = views.get(level) ?? null;
    const note = recent ? t("（最近）") : view ? "" : t("（還沒測）");
    return { level, view, label, recent, note };
  };
  if (mode === "four" && groups.length === 0) {
    // 還沒量到對照表：資料庫裡真的跑過的那幾級（新到舊，跟 levels 同序）。
    return profile.levels.map((view) =>
      optionOf(view.level, MODEL_REASONING_LABELS[view.level], view.level === profile.defaultLevel),
    );
  }
  if (mode === "off") {
    const level = displayLevelOf(profile);
    return [optionOf(level, MODEL_REASONING_LABELS[level], true)];
  }
  if (mode === "binary") {
    // 一段一個選項。段內可能好幾級被分開測過（低與關、中與高）—— 畫哪一級見
    // {@link bestDataLevelOf}；「最近」標在含著最近那一級的那一段上。
    return groups.map((group) =>
      optionOf(
        bestDataLevelOf(profile, group.levels) ?? (group.tone === "off" ? "none" : "medium"),
        segmentLabelOf(group),
        group.levels.includes(profile.defaultLevel),
      ),
    );
  }
  return REASONING_LEVEL_ORDER.map((level) =>
    optionOf(level, MODEL_REASONING_LABELS[level], level === profile.defaultLevel),
  );
}

/**
 * 只在這幾級裡挑「最值得畫」的那一級：有分數的測試最多的優先，平手用最近那一級。
 *
 * 不能只看「最近」：同一段裡的等級送出去的參數完全一樣，可是歷史資料會分開記
 * （Qwen3-Next 的「中」有代理 100 分，「關」只有一輪對話）。只看最近那一級，會讓
 * 畫面上原本看得到的分數突然消失 —— 資料不該因為一個沒有意義的分級標籤而不見。
 */
function bestDataLevelOf(
  profile: ModelProfile,
  allowed: readonly ReasoningLevel[],
): ReasoningLevel | null {
  let best: ReasoningLevel | null = null;
  let bestScored = -1;
  for (const view of profile.levels) {
    if (!allowed.includes(view.level)) continue;
    const scored = Object.keys(view.kindPoints).length;
    if (scored > bestScored || (scored === bestScored && view.level === profile.defaultLevel)) {
      best = view.level;
      bestScored = scored;
    }
  }
  return best;
}

/** 量到不思考的模型只畫一級：挑「最值得畫」的那一級（見 {@link bestDataLevelOf}）。 */
function displayLevelOf(profile: ModelProfile): ReasoningLevel {
  return bestDataLevelOf(profile, REASONING_LEVEL_ORDER) ?? profile.defaultLevel;
}

/**
 * 一段的選項文字：只有「關」「開」兩個字。
 *
 * **不寫「關（＝低）」「開（＝中＝高）」**（v2.01.36）：對照表就畫在同一張卡片的
 * 上方（`mappingLine()` 的徽章），下拉再說一次「哪幾級等於哪一段」只是把一行擠成
 * 兩倍寬、還跟徽章講同一件事。下拉要回答的只有「現在看的是哪一段」，而段就是兩個字。
 *
 * 看不出是關還是開的那一段（自訂 `low`＋`xhigh`）沒有段名可寫，退回列等級。
 */
function segmentLabelOf(group: ReasoningGroup): string {
  if (group.tone === "off") return t("關");
  if (group.tone === "on") return t("開");
  return group.levels.map((level) => MODEL_REASONING_LABELS[level]).join(t("＝"));
}

/**
 * 一級思考的卡片內容（思考／速度、各種測試的分數、能力圖示）。
 *
 * 每一級自己一份：分數、速度、冠軍都只在同級之間比（見 {@link championKeyOf}）。
 * `visible`＝這一段含著最近跑過的那一級（或量到不思考的唯一一段），由伺服器先打開；
 * 其餘的由卡片上的下拉切換。
 */
function levelPanel(
  profile: ModelProfile,
  view: ModelLevelProfile,
  champions: ReadonlySet<string>,
  solo: ReadonlySet<string>,
  visible: boolean,
): string {
  const kindBadges = view.kinds
    .map((kind) =>
      kindBadge(
        view,
        kind,
        champions.has(championKeyOf(profile.baseUrl, kind, profile.model, view.level)),
        solo.has(championGroupKeyOf(profile.baseUrl, kind, view.level)),
      ),
    )
    .join("");
  // 對話測試量到的那幾項有自己的能力快照；翻譯／嵌入／決策沒有，要從那一種測試
  // 最近一次的判定換算（`capabilities_json` 只有對話那一輪會寫）。
  const capabilityChips = CARD_CAPABILITIES.map((spec) => {
    const measuredBy = spec.measuredBy ?? [];
    const mark = measuredBy.includes("chat")
      ? view.capabilities[spec.id]
      : kindCapabilityMark(view, measuredBy[0] ?? "chat");
    return capabilityChip(spec, mark);
  }).join("");
  // 這一級只有「推理能力」那一輪（v2.01.29 起「基本測試」只做那件事）：沒有分數也沒有
  // 能力，全空會被讀成「跑出 0 分」，所以寫一句話說接下來要按哪一顆。
  const scored = Object.keys(view.kindPoints).length > 0;
  const emptyNote = scored
    ? ""
    : `<div class="mt-2 text-[11px] leading-5 text-base-content/50" data-mt-probe-only>${esc(t("這一級只量過推理能力（對照表）：按「進階測試」才會量到分數與速度。"))}</div>`;
  return `<div class="${visible ? "mt-2" : "mt-2 hidden"}" data-mt-level-panel="${esc(
    view.level,
  )}">
    <div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">${metaChips(view)}</div>
    ${kindBadges ? `<div class="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5">${kindBadges}</div>` : ""}
    <div class="mt-2 flex flex-wrap items-center gap-1">${capabilityChips}</div>
    ${emptyNote}
  </div>`;
}

/**
 * 這一段還沒跑過：面板說清楚「要怎麼把它變成有結果」，而不是一片空白。
 *
 * 卡片上的下拉可以切到還沒測過的段，但只有真的跑過的那幾段有分數 —— 空白會被當成
 * 「跑出 0 分」，所以寫一句話。
 */
function emptyLevelPanel(option: CardLevelOption): string {
  return `<div class="mt-2 hidden text-[11px] leading-5 text-base-content/50" data-mt-level-panel="${esc(
    option.level,
  )}">
    ${esc(t("這一級還沒測過：點這張卡會把上面的「思考」填成「"))}${esc(
      option.label,
    )}${esc(t("」（也可以自己選），再跑一次同一種測試就會有這一級的結果。"))}
  </div>`;
}

/** 這顆模型的能力 profile（推理能力偵測的結果；優先看對話那一份）。 */
function capabilityProfileOf(profile: ModelProfile): Record<string, unknown> | null {
  const stored =
    profile.capabilityProfiles.chat ?? Object.values(profile.capabilityProfiles)[0] ?? null;
  return stored?.profile ?? null;
}

/** 端點字串的比對形狀：去掉結尾斜線（`…/v1` 與 `…/v1/` 是同一台）。 */
function endpointKeyOf(baseUrl: string): string {
  const text = String(baseUrl ?? "").trim();
  let end = text.length;
  while (end > 1 && text.charAt(end - 1) === "/") end -= 1;
  return text.slice(0, end);
}

/**
 * 已經量到「推理能力對照表」的模型（鍵＝`端點\u0000模型`）。
 *
 * 為什麼這件事要告訴畫面：偵測本身是**端點＋模型的屬性**，跟選哪一級思考無關，
 * 一次要送 9 個探測（實測中位 35.9 秒、最慢 105.7 秒）。換等級或按「代理測試」時
 * 已經有對照表，就不必再等一次。伺服器執行時本來就會自己再比一次設定
 * （`capabilityMatchesConfig()`），這裡只是決定「要不要把 capabilities 那一步
 * 從這一輪拿掉」—— 猜錯最差就是照舊重跑一次，不會送錯參數。
 *
 * 除了「設定對得上」，還要求那份 profile 是現在這一版探測寫的
 * （{@link isCurrentCapabilityProfile}）：更早量到的沒有四級對照表，卡片上畫不出
 * 「思考模式」，卻已經被記成「量過」而永遠跳過偵測 —— 舊資料不會自己變好，只能
 * 當成還沒量過，讓下一次偵測補上（否則 Qwen4「怎麼沒有思考模式」無解）。
 *
 * 回傳的是「鍵 → 量到什麼」（會不會思考＋四級分成幾段），不是一串鍵：除了決定
 * 要不要跑偵測，畫面還要靠這個值決定表單上的思考選單有幾個選項 —— 不思考的只剩
 * 「關」，只有開關的只剩「關／開」（Qwen3-Next 量到「不思考」，卻因為歷史資料裡
 * 有「關」和「中」兩筆而長出四級下拉；兩段模型則會出現低／高這種送出去跟關／中
 * 完全一樣的選項）。
 */
interface KnownReasoningCapability {
  /** 量到會不會思考（undefined 視為 false，跟舊版一致）。 */
  reasoning: boolean;
  /** 四級分成幾段（沒有對照表的舊資料是空的）。 */
  groups: ReasoningGroup[];
}

function knownCapabilitiesOf(
  profiles: readonly ModelProfile[],
): Record<string, KnownReasoningCapability> {
  const known: Record<string, KnownReasoningCapability> = {};
  for (const profile of profiles) {
    const stored = capabilityProfileOf(profile);
    if (!stored) continue;
    if (!capabilityMatchesConfig(stored, { baseUrl: profile.baseUrl, model: profile.model })) continue;
    if (!isCurrentCapabilityProfile(stored)) continue;
    known[`${endpointKeyOf(profile.baseUrl)}\u0000${String(profile.model).trim()}`] = {
      reasoning: stored.reasoning === true,
      groups: reasoningGroupsOf(stored.mapping),
    };
  }
  return known;
}

/** 內嵌進 `<script type="application/json">` 的 JSON：`<` 先跳脫，免得模型名提前收尾。 */
function jsonForScript(value: unknown): string {
  return JSON.stringify(value).replace(/</g, "\\u003c");
}

/**
 * 四級的順序：也是徽章顏色的順序（關紅、低黃、中藍、高綠）。
 *
 * 只有「每一級各自不同」時顏色才跟著級走；兩段（只有開／關）時，紅綠代表的是
 * 「關的那一段」與「開的那一段」，不是「關」與「低」。
 */
const REASONING_LEVEL_ORDER: readonly ReasoningLevel[] = ["none", "low", "medium", "high"];

/** 一段模式一個顏色：關＝error（紅）、低＝warning（黃）、中＝primary（藍）、高＝success（綠）。 */
const MODE_TONES: readonly string[] = ["badge-error", "badge-warning", "badge-primary", "badge-success"];

/**
 * 對照表上的一個值是哪一種模式：`"off"`／`"none"`＝關、`"on"`＝開，其餘（`null`
 * 不送、`low`／`xhigh` 這類自訂強度）看不出開關，回 `other`。
 */
function mappingTone(value: unknown): "off" | "on" | "other" {
  const text = String(value ?? "");
  if (text === "off" || text === "none") return "off";
  if (text === "on") return "on";
  return "other";
}

/** 兩個值是不是同一段（同一個值＝同一段；`null` 與字串 `"null"` 不同）。 */
function sameMappingValue(a: unknown, b: unknown): boolean {
  return (JSON.stringify(a) ?? "undefined") === (JSON.stringify(b) ?? "undefined");
}

/** 對照表上的一段：哪幾級送出去的值完全一樣，以及那一段是關還是開。 */
interface ReasoningGroup {
  levels: ReasoningLevel[];
  tone: "off" | "on" | "other";
}

/** 把 `_capabilities.mapping` 收成「幾段」：同一個值＝同一段，順序照關→低→中→高。 */
function mappingGroupsOf(mapping: unknown): { levels: ReasoningLevel[]; value: unknown }[] {
  if (!mapping || typeof mapping !== "object" || Array.isArray(mapping)) return [];
  const table = mapping as Record<string, unknown>;
  const groups: { levels: ReasoningLevel[]; value: unknown }[] = [];
  for (const level of REASONING_LEVEL_ORDER) {
    if (!(level in table)) continue;
    const value = table[level];
    const same = groups.find((group) => sameMappingValue(group.value, value));
    if (same) same.levels.push(level);
    else groups.push({ levels: [level], value });
  }
  return groups;
}

/** 分段＋每一段是關還是開（表單與 JSON 都只留這個形狀，不必再傳原始值）。 */
function reasoningGroupsOf(mapping: unknown): ReasoningGroup[] {
  return mappingGroupsOf(mapping).map((group) => ({ levels: group.levels, tone: mappingTone(group.value) }));
}

/**
 * 表單上的思考選單是哪一種：只剩關、只有開關兩段、四級都不同。
 *
 * 兩段但看不出「關的一段」與「開的一段」（例如自訂 `low`＋`xhigh`）不能算開關：
 * 那種對照表畫不成「關／開」，硬收成兩項會說錯話，所以維持四級。
 */
type ReasoningMode = "off" | "binary" | "four";

function reasoningModeOf(
  info: { reasoning?: boolean; groups?: readonly ReasoningGroup[] } | null | undefined,
): ReasoningMode {
  if (!info) return "four";
  if (info.reasoning === false) return "off";
  const groups = info.groups ?? [];
  if (groups.length === 2 && groups[0].tone === "off" && groups[1].tone === "on") return "binary";
  return "four";
}

/**
 * 三種模式各自的選項。**前端腳本裡有一份一樣的**（{@link MODEL_TEST_BOOT} 的
 * `reasoningChoices`）：那段是字串，共用不了，改這裡要一起改。
 *
 * 兩段只寫「關」「開」（v2.01.37）：跟畫像卡片下拉同一個字，對照表（關＝低、
 * 開＝中＝高）由選單下面那行提示講一次就夠，不在每個選項裡各寫一遍。
 */
function reasoningChoices(mode: ReasoningMode): { value: ReasoningLevel; label: string }[] {
  if (mode === "off") return [{ value: "none", label: t("關（不思考）") }];
  if (mode === "binary") {
    return [
      { value: "none", label: t("關") },
      { value: "medium", label: t("開") },
    ];
  }
  return [
    { value: "none", label: t("關（不要思考；回應最快）") },
    { value: "low", label: t("低") },
    { value: "medium", label: t("中（預設）") },
    { value: "high", label: t("高（最強）") },
  ];
}

/** 把一級收進這顆模型真的分得出來的那幾段（低→關、高→開；四級則原樣）。 */
function reasoningLevelFor(mode: ReasoningMode, level: ReasoningLevel | string): ReasoningLevel {
  if (mode === "off") return "none";
  if (mode === "binary") return level === "none" || level === "low" ? "none" : "medium";
  return (REASONING_LEVEL_ORDER as readonly string[]).includes(level)
    ? (level as ReasoningLevel)
    : "medium";
}

/**
 * 思考模式：這顆模型的「關／低／中／高」實際只分成幾段。
 *
 * 由基本測試的能力偵測寫進 `_capabilities.mapping`；這裡只負責畫。v2.01.30 起不再
 * 把「關 none · 低 none · 中 開（enable_thinking=true） · 高 開（enable_thinking=true）」
 * 整段字串畫在卡片上：那串長到會把一張小卡撐成兩行，而使用者真正要回答的只有
 * 一件事 —— **這顆模型有幾段**。
 *
 * - 兩段（只有開／關）：`關 = 低`（紅）＋`開 = 中 = 高`（綠），一眼看出切「低」跟
 *   切「關」一樣、切「高」跟切「中」一樣。
 * - 三、四段：一段一顆，照關／低／中／高染紅／黃／藍／綠（Qwen4 就是四顆）。
 * - 只有一段：全部等價，畫成一顆（紅＝關、綠＝開、灰＝看不出來）。
 *
 * 沒有 mapping 的舊 profile 不畫（不是每一顆 Cube 都量得出分級）。
 */
function mappingLine(profile: ModelProfile): string {
  const groups = mappingGroupsOf(capabilityProfileOf(profile)?.mapping);
  if (groups.length === 0) return "";
  const badges = groups.map((group) => modeBadge(group.levels, group.value, groups.length)).join("");
  return `<div class="mt-2 flex flex-wrap items-center gap-1 text-[11px] leading-5" data-mt-mapping>
    <span class="text-base-content/40">${esc(t("思考模式"))}</span>${badges}
  </div>`;
}

/**
 * 一段模式的徽章：把等價的等級串成「關 = 低」這種寫法，顏色回答「這是哪一段」。
 *
 * 兩段時把「關／開」也寫進徽章（`開 = 中 = 高`）：等級選單上只有關／低／中／高，
 * 沒有「開」這個字 —— 不寫出來就看不出「中」和「高」其實是同一個開關。已以「關」
 * 開頭的那一段（關、低）不重複寫兩次。
 */
function modeBadge(levels: ReasoningLevel[], value: unknown, groupCount: number): string {
  const tone = mappingTone(value);
  // 兩段＝只有開／關：一段紅、一段綠（跟「關」的紅、「開」的綠同一個語彙）。
  const twoModes = groupCount === 2 && tone !== "other";
  const stateText = tone === "off" ? t("關") : tone === "on" ? t("開") : "";
  const labels = levels.map((level) => MODEL_REASONING_LABELS[level]);
  const tokens = twoModes && labels[0] !== stateText ? [stateText, ...labels] : labels;
  const slot = REASONING_LEVEL_ORDER.indexOf(levels[0]);
  const toneClass =
    groupCount === 1
      ? tone === "off"
        ? "badge-error"
        : tone === "on"
          ? "badge-success"
          : "badge-ghost"
      : twoModes
        ? tone === "off"
          ? "badge-error"
          : "badge-success"
        : MODE_TONES[slot] ?? "badge-ghost";
  return `<span class="badge badge-sm ${toneClass}" data-mt-mode="${esc(levels.join(","))}">${esc(
    tokens.join(" = "),
  )}</span>`;
}

/**
 * 圖示與顏色的說明：**一頁只寫一次**（不是每張卡片各寫一句「綠的是會、灰的是沒量」）。
 *
 * 沒有這一列，新使用者只看得到一排彩色小圖，不知道綠／黃／紅代表什麼；而冠軍
 * 只有一顆，不寫一句「冠軍是什麼」也會被當成判定的一種。
 */
function capabilityLegend(): string {
  const dot = (tone: string, text: string): string =>
    `<span class="inline-flex items-center gap-1"><span class="h-2.5 w-2.5 rounded-full ${tone}"></span>${text}</span>`;
  return `<p class="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] leading-5 text-base-content/55" data-mt-legend>
    ${dot("bg-success", t("會"))}
    ${dot("bg-warning", t("部分"))}
    ${dot("bg-error", t("不會"))}
    ${dot("bg-base-300", t("還沒量到"))}
    <span class="inline-flex items-center gap-1"><span class="text-champion-strong">${modelIcon(
      "trophy",
      "h-3.5 w-3.5",
    )}</span>${esc(
      MODEL_CHAMPION_LABEL,
    )}${esc(t("＝同一端點、同一種測試、同一個思考等級、同一套題分數最高（品質 70%＋速度 30%）；只有一顆測過的那組標「沒得比」"))}</span>
    <span>${esc(t("語音、生成圖片、動畫目前沒有對應的 Cube，量不到。"))}</span>
  </p>`;
}

/**
 * 「這一組只有它一顆」的分組鍵（端點＋測試種類＋思考等級）。
 *
 * 冠軍是**比出來的**：一顆 100 分掛在那裡卻沒有獎盃，看起來像壞掉，其實只是這一組
 * 沒有第二顆（N305 上只有 `translategemma:4b` 測過翻譯就是這個情況，見
 * `championGroupsOf()`）。卡片要把「沒得比」與「輸了」分開講。
 */
function soloGroupsOf(profiles: readonly ModelProfile[]): ReadonlySet<string> {
  const solo = new Set<string>();
  for (const [key, group] of championGroupsOf(profiles)) {
    if (group.models.length === 1) solo.add(key);
  }
  return solo;
}

/** 助手的事實：哪些模型有分數、卻因為「這一組只有它一顆」而沒有獎盃。 */
function soloGroupNotesOf(profiles: readonly ModelProfile[]): string[] {
  return [...championGroupsOf(profiles).values()]
    .filter((group) => group.models.length === 1)
    .map(
      (group) =>
        `${group.models[0]}${t("（")}${group.baseUrl || t("沒有端點")}${t("）：")}${MODEL_TEST_KIND_LABELS[group.kind]} ${group.points} ${t("分（思考：")}${MODEL_REASONING_LABELS[group.level]}${t("）")}`,
    );
}

/** 模型畫像：每顆模型一張卡（能力、思考、速度、測過哪幾種、是不是冠軍）。 */
function profileCards(
  profiles: ModelProfile[],
  champions: ReadonlySet<string>,
  solo: ReadonlySet<string>,
): string {
  if (profiles.length === 0) {
    return `<div class="rounded-xl border border-dashed border-base-300 bg-base-100 p-6 text-center text-sm text-base-content/50">${esc(t("還沒有任何模型測過：上面選一種測試跑一輪，結果會留在這裡。"))}</div>`;
  }
  return `<div class="grid gap-3 md:grid-cols-2">${profiles
    .map((profile) => profileCard(profile, champions, solo))
    .join("")}</div>`;
}

/** 一頁幾顆模型：兩欄排版剛好 6 排。測過的模型一多，不分頁整頁會長到看不完。 */
export const PROFILE_PAGE_SIZE = 12;

/** 把 `?page=` 收成合法的頁碼（1 起算）：亂填、超過、0、負數都落在第一頁或最後一頁。 */
export function profilePageOf(total: number, requested: number): { page: number; pageCount: number } {
  const pageCount = Math.max(1, Math.ceil(total / PROFILE_PAGE_SIZE));
  const page = Number.isFinite(requested) ? Math.min(Math.max(1, Math.trunc(requested)), pageCount) : 1;
  return { page, pageCount };
}

/** 這一頁要畫的那幾張卡。 */
export function profileSlice(profiles: ModelProfile[], page: number): ModelProfile[] {
  return profiles.slice((page - 1) * PROFILE_PAGE_SIZE, page * PROFILE_PAGE_SIZE);
}

/**
 * 分頁列（伺服器畫的連結，不是 JS 翻頁）。
 *
 * 為什麼不用「載入更多」：分頁要能被重新整理、被貼上網址（`?page=2`），而且沒有
 * JavaScript 也要能用；前端翻頁兩者都做不到。頁碼只給「頭、尾與當前前後兩頁」，
 * 十幾頁以上也不會變成一整排數字。
 */
function profilePagination(page: number, pageCount: number): string {
  if (pageCount <= 1) return "";
  const link = (target: number, label: string, options: { active?: boolean; disabled?: boolean } = {}): string => {
    if (options.disabled) {
      // 停用的一頁用 disabled 的 button，不是連到 page=0 的連結（那會讓「上一頁」變成
      // 「跳回第一頁」，而且多一筆歷史）。`btn-disabled` 這個 class 這份 CSS 裡沒有，
      // 用原生的 disabled 讓 daisyUI 自己上灰。
      return `<button type="button" class="btn btn-sm btn-ghost" disabled aria-disabled="true">${esc(label)}</button>`;
    }
    const extra = options.active ? ` aria-current="page" data-mt-page-current="${target}"` : ` data-mt-page-link="${target}"`;
    return `<a class="btn btn-sm ${options.active ? "btn-active" : "btn-ghost"}" href="/model-tests?page=${target}#mt-profiles"${extra}>${esc(label)}</a>`;
  };
  const numbers: (number | "…")[] = [];
  for (let index = 1; index <= pageCount; index += 1) {
    const near = index === 1 || index === pageCount || Math.abs(index - page) <= 2;
    if (near) {
      numbers.push(index);
    } else if (numbers[numbers.length - 1] !== "…") {
      numbers.push("…");
    }
  }
  return `<nav class="mt-4 flex flex-wrap items-center justify-center gap-1" data-mt-pagination aria-label="${esc(t("模型畫像分頁"))}">
    ${link(page - 1, t("上一頁"), { disabled: page <= 1 })}
    ${numbers
      .map((item) =>
        item === "…"
          ? `<span class="px-1 text-xs text-base-content/40" aria-hidden="true">…</span>`
          : link(item, String(item), { active: item === page }),
      )
      .join("")}
    ${link(page + 1, t("下一頁"), { disabled: page >= pageCount })}
  </nav>`;
}

/**
 * 「推理能力」底下那 9 個小請求：一行一項，按下去才展開。
 *
 * 為什麼要展開：那一步是 cube 內部跑的 9 個請求，一次 POST 要等全部跑完才有回應，
 * 慢模型要 40–60 秒；畫面只畫一列「推理能力」就是在盯著一個不會動的進度條。有了
 * 逐項清單，每跑完一個請求就打一個勾（前端輪詢 `GET /model-tests/progress`），
 * 使用者看得到「有在動、還剩幾項」。
 *
 * 伺服器先畫好、預設 `hidden`：沒按下去時不佔版面（上面那句「送 9 個小請求」
 * 已經說清楚會發生什麼）。清單同時是「這一步到底送了哪 9 個請求」的說明。
 */
function probeListMarkup(): string {
  return `<ul class="mt-1 space-y-0.5 hidden" data-mt-sub-list>
        ${AI_TEST_CAPABILITY_PROBES.map(
          (probe) => `<li class="flex items-baseline gap-1.5 text-xs leading-5 text-base-content/60" data-mt-sub="${esc(probe.id)}" data-state="pending" title="${esc(probe.hint)}">
          <span class="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center text-base-content/40" data-sub-icon aria-hidden="true">•</span>
          <span class="min-w-0">${esc(probe.label)}</span>
          <span class="ml-auto shrink-0 tabular-nums text-base-content/40" data-sub-detail></span>
        </li>`,
        ).join("")}
      </ul>`;
}

/**
 * 測試視窗裡的一個 suite 區塊：進度條、正在測哪一項、逐項清單。
 *
 * 一次只顯示按到的那一個區塊（其餘 `hidden`）：切換靠 JS，但每個區塊的步驟清單
 * 是伺服器畫好的 —— 沒有 JavaScript 時至少還看得到每一項要測什麼。
 */
function suiteDialogBlock(suite: PageTestSuite): string {
  const total = suite.steps.length;
  if (suite.planned) {
    return `<div class="hidden" data-mt-suite-block="${esc(suite.id)}" data-kind="${esc(suite.kind)}" data-planned="1">
      <p class="text-sm leading-6">${esc(suite.hint)}</p>
      <p class="mt-3 text-xs leading-5 text-base-content/60">${esc(t("還沒開始跑：要先定「每個長度跑幾題、上限到哪裡、最多花多少時間」。"))}</p>
      <ul class="mt-2 list-inside list-disc text-xs leading-6 text-base-content/60">
        <li>${esc(t("階梯：4K → 16K → 64K → 128K，每階一次，遇到「收不下」或「撈不到」就停"))}</li>
        <li>${esc(t("每一階把一個代號藏在文件中間，最後只問那個代號 —— 答對才算真的讀到"))}</li>
        <li>${esc(t("順便記首字延遲（prefill 要多久）與生成速度，看上下文一長掉多少"))}</li>
        <li>${esc(t("「塞得進去」和「讀得到」是兩件事：前者是端點上限，後者是有效上限"))}</li>
      </ul>
    </div>`;
  }
  return `<div class="hidden" data-mt-suite-block="${esc(suite.id)}" data-kind="${esc(suite.kind)}" data-depth-pending="${suite.depthPending ? "1" : "0"}">
    <p class="mb-2 text-xs leading-5 text-base-content/50">${esc(suite.hint)}</p>
    ${
      suite.depthPending
        ? `<p class="mb-2 text-xs leading-5 text-warning/90">${esc(t("這一項的深入題還沒定案：現在只跑基本那一題。"))}</p>`
        : ""
    }
    <div class="flex items-center justify-between gap-2 text-xs text-base-content/60">
      <span data-mt-count>0/${total}</span>
      <span data-mt-elapsed></span>
    </div>
    <progress class="progress progress-primary mt-1 w-full" max="${total}" data-mt-progress aria-label="${esc(t("測試進度"))}"></progress>
    <p class="mt-2 min-h-5 text-sm font-medium" data-mt-current>${esc(t("準備中…"))}</p>
    <ol class="mt-3 max-h-[45vh] space-y-1.5 overflow-auto pr-1">
      ${suite.steps
        .map(
          (step) => `<li class="flex items-start gap-2 text-sm" data-mt-line="${esc(step.step)}">
        <span class="mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center text-base-content/40" data-icon aria-hidden="true">•</span>
        <div class="min-w-0">
          <div class="font-medium">${esc(step.label)}</div>
          <div class="text-xs text-base-content/50">${esc(step.hint)}</div>
          <div class="mt-0.5 hidden text-xs" data-result></div>
          ${step.step === "capabilities" ? probeListMarkup() : ""}
        </div>
      </li>`,
        )
        .join("")}
    </ol>
  </div>`;
}

export interface ModelTestPageInput {
  user: SessionUser;
  /** 所有測過的模型（新到舊）；這裡一次給全部，畫面只畫 `profilePage` 那一頁。 */
  profiles: ModelProfile[];
  /** 畫像現在看第幾頁（1 起算；`?page=`）。 */
  profilePage?: number;
  defaults: { baseUrl: string; model: string; keyHint?: string; reasoning?: ReasoningLevel | null };
  /** 每一顆測試鈕現在有沒有可以執行的 Cube（key＝suite id）。 */
  available: Record<string, boolean>;
  /**
   * 執行這一頁的 AI Cube 有沒有實作 `capabilities()`（預設有）。
   *
   * 沒有的話「推理能力」那一格不畫：這一頁的題組是伺服器畫好的固定清單，硬跑那一步
   * 只會失敗、整輪中止（綁定頁的對話框是依能力篩步驟的，這一頁現在也照同一條規則）。
   */
  capabilityTest?: boolean;
  ok?: string | null;
  error?: string | null;
}

/** 哪些插槽提供哪一種測試（只給「還沒裝 Cube」那句提示用）。 */
const SUITE_SLOT_LABEL: Record<ModelTestKind, string> = {
  chat: "ai",
  agent: "ai",
  translation: "ai",
  code: "ai",
  embedding: "embedding",
  decision: "systemone",
};

export function modelTestPage(input: ModelTestPageInput): string {
  const { user, profiles, defaults, available, ok, error } = input;
  // 沒有 capabilities() 的那顆 Cube：能力那一格不畫（見 ModelTestPageInput.capabilityTest）。
  // 沒有 capabilities() 的那顆 Cube：能力偵測這一格不畫（見 ModelTestPageInput.capabilityTest）。
  // 「基本測試」整顆不畫 —— 它就是偵測本身，留一顆按了什麼都不會跑的鈕只會讓人以為壞了。
  const capabilityTestAvailable = input.capabilityTest !== false;
  const suites: PageTestSuite[] = PAGE_TEST_SUITES.filter(
    (suite) => capabilityTestAvailable || suite.id !== "basic",
  ).map((suite) =>
    capabilityTestAvailable
      ? suite
      : { ...suite, steps: suite.steps.filter((step) => step.step !== "capabilities") },
  );
  const capabilityTestNote = capabilityTestAvailable
    ? ""
    : `<p class="mt-2 text-xs leading-5 text-base-content/50">${esc(t("這顆 AI Cube 沒有實作能力偵測（"))}<code>capabilities()</code>${esc(t("）：「基本測試」先不畫，換思考等級時四級都會照端點預設跑（結果會一樣）。"))}</p>`;
  const first = suites.find((suite) => available[suite.id] !== false) ?? suites[0];
  const usable = (suite: PageTestSuite): boolean => suite.planned === true || available[suite.id] !== false;
  // 畫像分頁：`?page=` 收斂成合法頁碼，只把這一頁的卡片交給畫面。
  const { page: profilePage, pageCount: profilePageCount } = profilePageOf(profiles.length, input.profilePage ?? 1);
  const pagedProfiles = profileSlice(profiles, profilePage);
  // 冠軍用**全部**模型算（不是這一頁）：第 2 頁那顆如果比第 1 頁高分，第 1 頁的冠軍就該換人。
  const champions = championKeysOf(profiles);
  // 「沒得比」也要一起算：一顆 100 分掛在那裡卻沒有獎盃，看起來像壞掉（N305 上只有
  // translategemma 一顆測過翻譯，就是這個情況）。畫面上標出來，說明它沒有比較對象。
  const solo = soloGroupsOf(profiles);
  // 已經量過的模型（鍵 → 會不會思考、四級分成幾段）：內嵌給畫面，也在這裡決定
  // 思考選單一開始要畫幾個選項。表單預設那組還沒量過就照舊四級。
  const knownCapabilities = knownCapabilitiesOf(profiles);
  const defaultReasoningMode = reasoningModeOf(
    knownCapabilities[`${endpointKeyOf(defaults.baseUrl)}\u0000${String(defaults.model ?? "").trim()}`] ?? null,
  );
  const defaultReasoningLevel = reasoningLevelFor(
    defaultReasoningMode,
    // 表單記得上次選的思考級就用它（跑完一輪按「關閉」會整頁重載，沒這個值
    // 就會默默跳回「中」——使用者以為還停在「關」，接著測就記成「中」）。
    // 某顆模型分不出這一級（例如不思考、只有開關）由 reasoningLevelFor 收斂。
    defaults.reasoning ?? "medium",
  );
  const reasoningOptions = reasoningChoices(defaultReasoningMode)
    .map(
      (choice) =>
        `<option value="${esc(choice.value)}"${
          choice.value === defaultReasoningLevel ? " selected" : ""
        }>${esc(choice.label)}</option>`,
    )
    .join("");

  const suiteButtons = suites
    .map((suite) => {
      const classes = suite.id === "basic" ? "btn btn-sm btn-primary" : "btn btn-sm btn-ghost";
      return `<button type="button" class="${classes}" data-mt-suite="${esc(suite.id)}" data-hint="${esc(suite.hint)}" title="${esc(suite.hint)}"${
        usable(suite) ? "" : " disabled"
      }>${esc(suite.label)}</button>`;
    })
    .join("");

  const unavailable = suites.filter((suite) => !suite.planned && available[suite.id] === false);
  const unavailableSlots = [...new Set(unavailable.map((suite) => SUITE_SLOT_LABEL[suite.kind]))];
  const unavailableNote =
    unavailable.length > 0
      ? `<p class="mt-2 text-xs leading-5 text-base-content/50">${esc(t("還沒安裝可以跑"))} ${unavailable
          .map((suite) => `${t("「")}${suite.label}${t("」")}`)
          .join(t("、"))} ${esc(t("的 Cube（"))}${unavailableSlots.join(t("、"))} ${esc(t("插槽）——先到「Cube 資源庫」安裝對應的官方 Cube，或到總覽把它綁起來。"))}</p>`
      : "";

  const content = `
${pageHeader(
  t("模型測試"),
  t("直接填端點、金鑰與模型名，選一顆測試鈕：會開一個視窗、一格一格跑完，結果寫進系統資料庫（之後綁定插槽時可以直接挑，不必再測）。測試不會動任何綁定。"),
  `<a href="/bindings/ai?tab=config" class="btn btn-ghost btn-sm">${esc(t("去綁定 AI 插槽"))}</a>`,
  "Model Tests",
)}
${flashBlock({ ok: ok ?? undefined, error: error ?? undefined })}
<section class="mt-5 rounded-xl border border-base-300 bg-base-100 p-4" data-model-test-panel>
  <h2 class="text-base font-semibold">${esc(t("測一顆模型"))}</h2>
  <p class="mt-1 text-xs leading-5 text-base-content/60">${esc(t("填好下面的端點、金鑰與模型名，再按任何一顆測試鈕；會開一個視窗、一格一格跑，跑完寫進資料庫。慢模型可能要幾分鐘，請讓這個頁面開著。"))}</p>
  <p class="mt-1 text-xs leading-5 text-base-content/60">${esc(t("測過的模型不用重填：下面「模型畫像」的卡片點一下，那一組端點與模型名就填回上面。"))}</p>
  <p class="mt-3 hidden rounded-lg border border-primary/40 bg-primary/10 px-3 py-2 text-xs leading-5" data-mt-pick-note role="status"></p>

  <div class="mt-4 grid gap-3 md:grid-cols-2">
    <label class="form-control">
      <span class="label-text text-xs">${esc(t("端點（根目錄，例：http://dui-ai:13305/v1）"))}</span>
      <input type="url" class="input input-bordered input-sm w-full" data-mt-base-url value="${esc(defaults.baseUrl)}" placeholder="http://127.0.0.1:11434/v1" />
    </label>
    <label class="form-control">
      <span class="label-text text-xs">${esc(t("API Key（留空＝用這台瀏覽器記住的那把"))}${esc(defaults.keyHint ? `${t("（…")}${defaults.keyHint}${t("）")}` : "")}${esc(t("；永遠不回顯）"))}</span>
      <input type="password" class="input input-bordered input-sm w-full" data-mt-api-key data-mt-key-scope="${esc(
        // 記住的金鑰只對「這一個端點」有效（見 routes/model-tests.ts 的
        // rememberedApiKey）。卡片填進另一台端點時，畫面要說「金鑰得重打」，
        // 不然使用者只會看到「金鑰無效」而查錯方向。
        defaults.keyHint ? defaults.baseUrl : "",
      )}" placeholder="${esc(
        defaults.keyHint
          ? `${t("已記住（…")}${defaults.keyHint}${t("），要換直接輸入新的")}`
          : t("留空＝沿用上次測試存的金鑰"),
      )}" autocomplete="new-password" />
    </label>
    <div class="form-control">
      <label class="label-text text-xs" for="mt-model-input">${esc(t("模型名稱"))}</label>
      <div class="flex gap-2">
        <input id="mt-model-input" type="text" class="input input-bordered input-sm w-full" data-mt-model value="${esc(defaults.model)}" placeholder="${esc(t("按「抓清單」挑，或直接打"))}" />
        <select class="select select-bordered select-sm hidden w-full" data-mt-model-select aria-label="${esc(t("端點列出的模型清單"))}"></select>
        <button type="button" class="btn btn-ghost btn-sm hidden shrink-0" data-mt-manual-model>${esc(t("手動輸入"))}</button>
        <button type="button" class="btn btn-ghost btn-sm shrink-0" data-mt-fetch-models>${esc(t("抓清單"))}</button>
      </div>
    </div>
    <label class="form-control">
      <span class="label-text text-xs">${esc(t("思考（這一輪要用哪一級）"))}</span>
      <select class="select select-bordered select-sm w-full" data-mt-reasoning data-mt-mode="${defaultReasoningMode}"${
        defaultReasoningMode === "off" ? " disabled" : ""
      }>
        ${reasoningOptions}
      </select>
      <p class="mt-1 hidden text-[11px] leading-5 text-base-content/50" data-mt-reasoning-note role="status"></p>
    </label>
  </div>
  <p class="mt-2 text-xs leading-5 text-base-content/50">${esc(t("思考只是一個「意圖」：實際送出的參數由這顆模型上次"))}<b>${esc(t("基本測試"))}</b>${esc(t("量到的"))}<b>${esc(t("對照表"))}</b>${esc(t("決定（例：Qwen4 的中送 high、高送 xhigh）。對照表是端點＋模型的屬性、跟選哪一級無關，所以一顆量一次就夠；換了等級要重測請按"))}<b>${esc(t("進階測試"))}</b>${esc(t("，不必再等一次偵測。還沒量過就先按「基本測試」跑一次；沒量到對照表時，四級都會照端點預設跑，結果會一樣。"))}</p>

  <div class="mt-4 rounded-lg bg-base-200/60 p-3">
    <div class="flex flex-wrap gap-1.5" data-mt-suite-group>${suiteButtons}</div>
    <p class="mt-2 text-xs leading-5 text-base-content/60" data-mt-suite-hint>${esc(first.hint)}</p>
    ${capabilityTestNote}
    ${unavailableNote}
  </div>
</section>

<script type="application/json" id="mt-known-capabilities">${jsonForScript(knownCapabilities)}</script>

<dialog id="mt-dialog" class="ui-dialog ui-dialog-wide" data-mt-dialog aria-labelledby="mt-dialog-title">
  <div class="ui-dialog-card">
    <div class="flex items-start justify-between gap-3">
      <div class="min-w-0">
        <h2 id="mt-dialog-title" class="text-base font-semibold" data-mt-dialog-title>${esc(t("測試"))}</h2>
        <p class="text-[11px] text-base-content/50 break-all" data-mt-dialog-model></p>
      </div>
      <form method="dialog"><button class="btn btn-ghost btn-sm" aria-label="${esc(t("關閉"))}">✕</button></form>
    </div>
    <div class="mt-3" data-mt-dialog-body>${suites.map(suiteDialogBlock).join("")}</div>
    <div class="mt-3 hidden" data-mt-verdict role="status"></div>
    <div class="mt-4 flex flex-wrap justify-end gap-2">
      <button type="button" class="btn btn-ghost btn-sm hidden" data-mt-cancel>${esc(t("停止（不儲存）"))}</button>
      <form method="dialog"><button class="btn btn-sm">${esc(t("關閉"))}</button></form>
    </div>
  </div>
</dialog>

<section class="mt-6" id="mt-profiles" data-mt-profile-page="${profilePage}" data-mt-profile-pages="${profilePageCount}">
  <div class="flex flex-wrap items-baseline justify-between gap-2">
    <h2 class="text-base font-semibold">${esc(t("模型畫像"))}</h2>
    ${
      profiles.length > 0
        ? `<span class="text-[11px] text-base-content/45" data-mt-profile-total>${esc(t("共"))} ${profiles.length} ${esc(t("顆模型"))}${
            profilePageCount > 1 ? `${t("（第")} ${profilePage}${t("／")}${profilePageCount} ${t("頁）")}` : ""
          }</span>`
        : ""
    }
  </div>
  <p class="mt-1 text-xs text-base-content/60">${esc(t("每一顆模型最近一次的結論（各種測試分開看）。照「最近」新到舊排，剛測完的那顆在最前面。"))}</p>
  <div class="mt-3">${profileCards(pagedProfiles, champions, solo)}</div>
  ${profiles.length > 0 ? capabilityLegend() : ""}
  ${profilePagination(profilePage, profilePageCount)}
</section>

${MODEL_TEST_BOOT}`;

  return layout({
    title: t("模型測試"),
    user,
    active: "/model-tests",
    content,
    pageModel: pageModelOf(input),
  });
}

/**
 * 右側助手看得到的事實：有哪些模型、最近測了什麼、哪一顆結論是「適合」。
 *
 * 只放摘要（模型名＋結論），不放端點金鑰與每一步的細節 —— 助手要回答的是
 * 「我該用哪一顆」，不是「把歷史全部念一遍」。
 */
function pageModelOf(input: ModelTestPageInput): PageModel {
  const facts: string[] = [];
  // 一條事實最多 300 字（`pageModelSchema`）：清單一律經過 `listFacts()` 分段，
  // 手寫 join 很容易在「測過 20 顆模型」時整份被 schema 判不合格。
  facts.push(
    ...listFacts(
      t("最近測試過的模型與結論"),
      input.profiles.slice(0, 16).map((profile) => {
        const kinds = profile.kinds
          .map((kind) => {
            const info = profile.latest[kind];
            const score = info && info.score !== null && info.total !== null ? ` ${info.score}/${info.total}` : "";
            const points = profile.kindPoints[kind];
            return `${MODEL_TEST_KIND_LABELS[kind]}${points === undefined ? "—" : `${points} ${t("分")}`}${score}`;
          })
          .join(t("、"));
        // 同名模型在不同端點是不同顆：事實裡帶端點，助手才不會把兩顆混在一起講。
        return `${profile.model}${t("（")}${profile.baseUrl || t("沒有端點")}${t("）：")}${kinds}`;
      }),
    ),
  );
  // 「會什麼」是這一頁最常被問的問題：把**量到**的能力寫成一句，沒量到的也講清楚。
  // 翻譯／嵌入／決策沒有 `capabilities_json`，狀態要看那一種測試最近一次的判定 ——
  // 只看 `capabilities` 會讓剛測完嵌入的模型被講成「還沒量到任何能力」。
  facts.push(
    ...listFacts(
      t("目前量到的能力"),
      input.profiles.slice(0, 10).map((profile) => {
        const bits = MODEL_CAPABILITIES.map((spec) => {
          const measuredBy = spec.measuredBy ?? [];
          if (measuredBy.length === 0) return "";
          const mark = measuredBy.includes("chat")
            ? (profile.capabilities[spec.id] ?? null)
            : (kindCapabilityMark(profile, measuredBy[0] ?? "chat") ?? null);
          return mark ? `${spec.label}${CAPABILITY_STATE_LABELS[mark.state]}` : "";
        }).filter(Boolean);
        if (bits.length === 0) return `${profile.model}${t("（")}${profile.baseUrl || t("沒有端點")}${t("）：還沒量到任何能力")}`;
        return `${profile.model}${t("：")}${bits.join(t("、"))}`;
      }),
    ),
  );
  const suitableAgent = input.profiles
    .filter((profile) => {
      const agent = profile.latest.agent;
      return agent && (agent.verdict === "good" || agent.verdict === "fair");
    })
    .map((profile) => profile.model);
  if (suitableAgent.length > 0) {
    facts.push(`${t("結論是「適合當 agent」的模型：")}${suitableAgent.join(t("、"))}${t("。")}`);
  } else {
    facts.push(t("目前沒有任何模型測過 agent 能力並得到「適合」的結論（按上面那排的「代理測試」就會量）。"));
  }
  // 冠軍：助手被問「這台機器上最好的模型」時要有答案，而且要知道是「哪一種測試」的冠軍
  // （同一顆模型可能在對話最快、在決策很慢）。
  const champions = championKeysOf(input.profiles);
  const championNotes = input.profiles
    .map((profile) => {
      const kinds = profile.kinds
        .filter((kind) => champions.has(championKeyOf(profile.baseUrl, kind, profile.model)))
        .map(
          (kind) =>
            `${MODEL_TEST_KIND_LABELS[kind]}${modelSpeedText(kind, profile.kindSpeeds[kind]) ? ` ${modelSpeedText(kind, profile.kindSpeeds[kind])}` : ""}`,
        );
      return kinds.length > 0 ? `${profile.model}${t("（")}${profile.baseUrl || t("沒有端點")}${t("）：")}${kinds.join(t("、"))}` : "";
    })
    .filter(Boolean);
  if (championNotes.length > 0) {
    facts.push(
      ...listFacts(
        t("畫像上的冠軍（同一個端點、同一種測試、同一個思考等級、同一套題裡分數最高）"),
        championNotes,
      ),
    );
  }
  // 「有分數卻不是冠軍」不一定是輸了：這一組只有一顆測過時沒有比較對象。助手被問
  // 「為什麼 X 100 分沒有獎盃」要答得出來（N305 上只有 translategemma 測過翻譯）。
  const soloNotes = soloGroupNotesOf(input.profiles);
  if (soloNotes.length > 0) {
    facts.push(
      ...listFacts(t("有分數但沒有冠軍、因為這一組只有它一顆測過（沒有比較對象，不是輸了）"), soloNotes),
    );
  }
  const visionModels = input.profiles
    .filter((profile) => profile.capabilities.vision?.state === "ok")
    .map((profile) => profile.model);
  facts.push(
    visionModels.length > 0
      ? `${t("看圖能力「會」的模型：")}${visionModels.join(t("、"))}${t("。")}`
      : t("目前沒有模型量出「看圖：會」（對話測試的看圖題會量這一項；端點不收圖會記成「不支援」）。"),
  );
  const unmeasurable = MODEL_CAPABILITIES.filter((spec) => spec.measuredBy === null).map(
    (spec) => spec.label,
  );
  facts.push(
    `${t("目前沒有測試可以量：")}${unmeasurable.join(t("、"))}${t("（沒有對應的 Cube；平台不自己連端點）。")}`,
  );
  const usable = PAGE_TEST_SUITES.filter(
    (suite) => suite.planned === true || input.available[suite.id] !== false,
  ).map((suite) => suite.label);
  facts.push(`${t("這一頁現在可以按：")}${usable.length > 0 ? usable.join(t("、")) : t("（沒有任何可執行的 Cube）")}${t("。")}`);
  facts.push(
    t("這一頁可以填端點、金鑰與模型名直接測一顆候選模型（不必先綁定）；測試不會寫入任何 Cube 設定，結果存在系統資料庫的 model_tests 表。"),
  );
  return {
    path: "/model-tests",
    title: t("模型測試"),
    summary:
      t("測一顆候選模型本身：速度、會不會思考、各項能力（推理／算數／邏輯／指令／工具／JSON／翻譯／寫程式／嵌入／決策／看圖／代理）…；結果寫進系統資料庫，可隨時查，綁定插槽時直接挑。"),
    facts,
  };
}

export const MODEL_TEST_BOOT = `<script>
(function () {
  var panel = document.querySelector('[data-model-test-panel]');
  if (!panel) return;
  var dialog = document.querySelector('[data-mt-dialog]');
  var suiteButtons = Array.prototype.slice.call(panel.querySelectorAll('[data-mt-suite]'));
  var suiteHintEl = panel.querySelector('[data-mt-suite-hint]');
  var baseUrlEl = panel.querySelector('[data-mt-base-url]');
  var apiKeyEl = panel.querySelector('[data-mt-api-key]');
  var modelEl = panel.querySelector('[data-mt-model]');
  var reasoningEl = panel.querySelector('[data-mt-reasoning]');
  // 清單用真正的下拉選單，不是 datalist：datalist 在 Chrome 要打字或按方向鍵才
  // 會冒出來（點一下沒反應），實際用起來就是「抓到 21 個，可是按了沒東西」。
  var modelSelectEl = panel.querySelector('[data-mt-model-select]');
  var manualModelEl = panel.querySelector('[data-mt-manual-model]');
  var fetchModelsEl = panel.querySelector('[data-mt-fetch-models]');
  var dialogTitleEl = dialog ? dialog.querySelector('[data-mt-dialog-title]') : null;
  var dialogModelEl = dialog ? dialog.querySelector('[data-mt-dialog-model]') : null;
  var verdictEl = dialog ? dialog.querySelector('[data-mt-verdict]') : null;
  var cancelEl = dialog ? dialog.querySelector('[data-mt-cancel]') : null;
  // 畫像卡片在 panel **外面**（它在下面的 #mt-profiles 那一節）：找卡片要用 document，
  // 在 panel 底下找永遠是空的（跟測試區塊那次是同一個坑）。
  var pickCards = Array.prototype.slice.call(document.querySelectorAll('[data-mt-pick]'));
  var pickNoteEl = panel.querySelector('[data-mt-pick-note]');
  var reasoningNoteEl = panel.querySelector('[data-mt-reasoning-note]');

  /**
   * 已經有「推理能力對照表」的模型（伺服器內嵌的 JSON，鍵＝端點＋NUL＋模型名）。
   *
   * 值是「量到什麼」：會不會思考（決定要不要跑偵測），以及四級分成幾段（決定
   * 表單上的思考選單有幾個選項 —— 量到不思考的只剩「關」、只有開關的只剩
   * 「關／開」，低與高跟關、中送出去的參數完全一樣，列出來只會讓人以為有差）。
   *
   * 沒有這一段（舊頁面、測試的假 DOM）就是空的：等於照舊每一輪都偵測一次，
   * 功能不會壞。用 NUL 當分隔（模型名或端點都可能含空白）。
   */
  var knownCapabilities = (function () {
    var el = typeof document.getElementById === 'function' ? document.getElementById('mt-known-capabilities') : null;
    if (!el) return {};
    var map = {};
    try {
      var parsed = JSON.parse(el.textContent || '{}');
      if (parsed && typeof parsed === 'object' && Object.prototype.toString.call(parsed) !== '[object Array]') {
        Object.keys(parsed).forEach(function (key) {
          var raw = parsed[key];
          // 舊格式／舊測試只給 boolean（會不會思考），沒有分段：當成四級。
          if (raw === true || raw === false) {
            map[String(key)] = { reasoning: raw, groups: [] };
            return;
          }
          if (!raw || typeof raw !== 'object' || Object.prototype.toString.call(raw) === '[object Array]') return;
          var groups = [];
          if (Object.prototype.toString.call(raw.groups) === '[object Array]') {
            raw.groups.forEach(function (group) {
              if (!group || Object.prototype.toString.call(group.levels) !== '[object Array]') return;
              groups.push({
                levels: group.levels.map(String),
                tone: String(group.tone || 'other')
              });
            });
          }
          map[String(key)] = { reasoning: raw.reasoning === true, groups: groups };
        });
      }
    } catch (error) {
      return {};
    }
    return map;
  })();


  /**
   * 每一個 suite 區塊（伺服器畫好的）：步驟、進度條、目前那一項。
   *
   * 步驟直接讀 DOM 的順序，不在前端另外抄一份清單 —— 抄一份就會出現「畫面列 10 項、
   * 程式送 9 步」這種兩邊漂移。
   */
  var blocks = {};
  // 區塊在 <dialog> 裡，dialog 不在 [data-model-test-panel] 那一節裡面（它是
  // 那一節的兄弟）。所以在 panel 底下找永遠是空的 —— 按鈕點了看起來沒事，
  // 其實是 openSuite 拿不到 block 就直接 return 了。
  Array.prototype.forEach.call(document.querySelectorAll('[data-mt-suite-block]'), function (el) {
    var rows = Array.prototype.slice.call(el.querySelectorAll('[data-mt-line]'));
    blocks[el.getAttribute('data-mt-suite-block')] = {
      el: el,
      kind: el.getAttribute('data-kind') || 'chat',
      planned: el.getAttribute('data-planned') === '1',
      rows: rows,
      progress: el.querySelector('[data-mt-progress]'),
      count: el.querySelector('[data-mt-count]'),
      current: el.querySelector('[data-mt-current]'),
      elapsed: el.querySelector('[data-mt-elapsed]')
    };
  });

  // saved ＝ 這一輪的結果真的寫進資料庫了。關視窗時靠它決定「要不要立刻重整」：
  // 中途停止的那一輪沒有寫入，重整也只會看到舊資料，沒有意義。
  // profile ＝ 這次「基本測試」剛量到的推理能力對照表（capabilities 步驟的回傳）。
  // 後面的首字／速度／品質步驟要把它帶回去，Cube 才翻譯得出「中→high」這種值；
  // 沒帶也沒關係：伺服器會退到這顆模型上一次測試留下的那一份（對不上就不算）。
  // progressId ＝ 這一輪「推理能力」的逐項進度存在哪個 id（見 tickProbe）。
  // probe ＝ 正在等的那一步（跑完就清掉；輪詢靠它判斷還要不要問）。
  // transportFailed ＝ 這一輪是「連不到平台」而斷的（不是模型答錯、也不是端點慢）。
  // 這種失敗沒有東西可以寫進資料庫：寫了只會讓畫像以為「測過、沒量到」。
  var state = { suite: null, kind: 'chat', running: false, aborted: false, saved: false, startedAt: 0, timer: null, controller: null, profile: null, progressId: '', probe: null, transportFailed: false };

  function hide(el) { if (el) el.classList.add('hidden'); }
  function show(el) { if (el) el.classList.remove('hidden'); }
  function buttonOf(id) {
    return suiteButtons.filter(function (button) { return button.getAttribute('data-mt-suite') === id; })[0] || null;
  }
  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, function (ch) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch];
    });
  }

  function payload() {
    var body = {
      kind: state.kind,
      suite: state.suite || '',
      baseUrl: baseUrlEl ? baseUrlEl.value.trim() : '',
      apiKey: apiKeyEl ? apiKeyEl.value.trim() : '',
      model: modelEl ? modelEl.value.trim() : ''
    };
    body.reasoning = knownNonReasoning() ? 'none' : reasoningEl ? reasoningEl.value : 'medium';
    if (state.profile) body.profile = state.profile;
    return body;
  }

  function validate() {
    var body = payload();
    if (!body.baseUrl) return __t("請先填端點（例：http://dui-ai:13305/v1）");
    if (!body.model) return __t("請先填模型名稱（可以按「抓清單」挑一個）");
    return null;
  }

  // 瀏覽器對「連線被拒／中途斷線」只丟 TypeError 的幾句原文（Failed to fetch、
  // network error、Load failed）。這些字照抄給使用者看等於沒說，而且會讓人以為
  // 是模型或端點的問題 —— 其實是這一頁與平台自己的連線死了（見 layout 的同一張表）。
  var TRANSPORT_ERROR = /failed to fetch|networkerror|network error|load failed|network connection was lost|terminated/i;

  function isTransportError(error) {
    if (!error) return false;
    if (error.name === 'AbortError') return false;
    var raw = error && error.message ? error.message : String(error);
    return TRANSPORT_ERROR.test(raw);
  }

  function humanMessage(error) {
    if (isTransportError(error)) {
      return __t("連線中斷（平台可能正在重啟或連不上）：請按「關閉」回到畫像、重新整理這一頁再測一次");
    }
    return error && error.message ? error.message : String(error);
  }

  /**
   * 打平台自己的路由。
   *
   * ## 為什麼要重送一次
   *
   * 這一頁的網址就是平台本身，瀏覽器丟「Failed to fetch」代表**瀏覽器到平台**
   * 這一段斷了，不是端點的問題。最常見的成因是服務剛重啟：瀏覽器還握著重啟前那條
   * keep-alive 連線，第一個 POST 直接吃到 RST —— 那筆請求根本沒進到伺服器（沒有
   * 回應、資料庫也沒有紀錄），換一條新連線重送就會過。所以這裡重送一次。
   *
   * **存檔不重送**：那一支會寫資料庫，第一次到底有沒有寫進去我們看不出來，重送
   * 可能存成兩筆（畫像上多一輪一模一樣的結果）。寧可讓使用者看到「連線中斷」。
   */
  function post(url, body, signal) {
    function attempt() {
      return fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: signal
      }).then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (data) {
          if (!res.ok) throw new Error(data.message || ('HTTP ' + res.status));
          return data;
        });
      });
    }
    if (url === '/model-tests/save') return attempt();
    return attempt().catch(function (error) {
      // 按了「停止」就不必再送：那個失敗是我們自己 abort 的。
      if (!isTransportError(error)) throw error;
      if (signal && signal.aborted) throw error;
      return attempt();
    });
  }

  function resetRun(block) {
    block.rows.forEach(function (row) {
      var icon = row.querySelector('[data-icon]');
      if (icon) {
        icon.textContent = '•';
        icon.className = 'mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center text-base-content/40';
      }
      var result = row.querySelector('[data-result]');
      if (result) { result.textContent = ''; result.className = 'mt-0.5 hidden text-xs'; }
      // 「推理能力」底下那 9 個小請求：收起來、全部回到「還沒跑」。
      resetProbe(row);
    });
    if (block.progress) {
      // 沒有 value＝瀏覽器畫不確定進度的動畫：第一步還在跑時就有東西在動，
      // 不會讓 20 秒的暖機看起來像卡住。
      block.progress.removeAttribute('value');
      block.progress.setAttribute('max', String(block.rows.length));
    }
    if (block.count) block.count.textContent = '0/' + block.rows.length;
    if (block.current) block.current.textContent = __t("準備中…");
    if (block.elapsed) block.elapsed.textContent = '';
    hide(verdictEl);
    state.saved = false;
    state.transportFailed = false;
  }

  /**
   * 一步「跑完了」不等於「答對了」。
   *
   * 伺服器的 ok 只代表這一步跑出了結果：品質題答錯、嵌入檢查沒過都還是
   * ok: true（那是刻意的 —— 答錯不是「測試壞掉」，判定與分數另外算）。
   * 畫面的勾如果照 ok 畫，算數答錯 0/1 也會是一個綠色 ✓，看起來就是
   * 「算數測試過了」。所以這裡照分數畫：全對 ✓、全錯 ✗、部分 ◐。
   */
  function stepState(outcome) {
    if (!outcome || outcome.ok !== true) return 'fail';
    var score = null;
    var total = null;
    if (outcome.quality) {
      score = outcome.quality.score;
      total = outcome.quality.total;
    } else if (Array.isArray(outcome.checks) && outcome.checks.length > 0) {
      score = outcome.checks.filter(function (check) { return check.ok; }).length;
      total = outcome.checks.length;
    }
    if (typeof score !== 'number' || typeof total !== 'number' || total <= 0) return 'ok';
    if (score === total) return 'ok';
    return score === 0 ? 'fail' : 'partial';
  }

  var STEP_ICON = { ok: '✓', partial: '◐', fail: '✗' };
  var STEP_TONE = { ok: 'text-success', partial: 'text-warning', fail: 'text-error' };

  function paint(row, outcome) {
    var state = stepState(outcome);
    var icon = row.querySelector('[data-icon]');
    if (icon) {
      icon.textContent = STEP_ICON[state];
      icon.className = 'mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center ' + STEP_TONE[state];
    }
    var result = row.querySelector('[data-result]');
    if (!result) return;
    result.classList.remove('hidden');
    result.className = 'mt-0.5 text-xs ' + STEP_TONE[state];
    var text = outcome.message || '';
    // 答錯時把「模型到底答了什麼」寫出來：只寫「答對 0/1 題」看不出是答錯、
    // 是解析不到，還是根本沒回話。品質步驟的 message 已經是「答對 x/y 題」，
    // 所以不再重複加一次。
    if (outcome.quality && state !== 'ok') {
      var wrong = (outcome.quality.items || [])
        .filter(function (item) { return !item.ok; })
        .map(function (item) {
          return item.label + __t("：") + (item.answer ? __t("答「") + item.answer + __t("」") : (item.error || __t("沒有答案")));
        });
      if (wrong.length > 0) text += __t("（") + wrong.join(__t("；")) + __t("）");
    }
    if (outcome.dim) text += __t("（") + outcome.dim + __t(" 維）");
    result.textContent = text;
  }

  // 「推理能力」那一步的一行一項：圖示與顏色照狀態換（跑完打勾、失敗打叉）。
  var PROBE_ICON = { pending: '•', running: '◌', done: '✓', failed: '✗', skipped: '–' };
  var PROBE_TONE = {
    pending: 'text-base-content/40',
    running: 'text-primary',
    done: 'text-success',
    failed: 'text-error',
    skipped: 'text-base-content/30'
  };

  function probeRowsOf(row) {
    return Array.prototype.slice.call(row.querySelectorAll('[data-mt-sub]'));
  }

  function paintProbeRow(sub, state, detail) {
    sub.setAttribute('data-state', state);
    var icon = sub.querySelector('[data-sub-icon]');
    if (icon) {
      icon.textContent = PROBE_ICON[state] || PROBE_ICON.pending;
      icon.className = 'inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center ' + (PROBE_TONE[state] || PROBE_TONE.pending);
    }
    var detailEl = sub.querySelector('[data-sub-detail]');
    if (detailEl) detailEl.textContent = detail || '';
  }

  /** 一筆逐項結果的一行字：幾秒 ＋ 為什麼（HTTP 狀態／逾時／跳過的理由）。 */
  function probeDetail(line) {
    var parts = [];
    if (typeof line.ms === 'number') parts.push((line.ms / 1000).toFixed(1) + __t(" 秒"));
    if (line.note) parts.push(line.note);
    return parts.join(' · ');
  }

  /** 重設成「還沒跑」：上面那一列清單收起來（按下去才展開）。 */
  function resetProbe(row) {
    var list = row.querySelector('[data-mt-sub-list]');
    if (list) list.classList.add('hidden');
    probeRowsOf(row).forEach(function (sub) { paintProbeRow(sub, 'pending', ''); });
  }

  /** 開始等「推理能力」：清單展開，每一項都還沒跑。 */
  function beginProbe(row) {
    var list = row.querySelector('[data-mt-sub-list]');
    if (list) list.classList.remove('hidden');
    probeRowsOf(row).forEach(function (sub) { paintProbeRow(sub, 'pending', ''); });
  }

  /**
   * 伺服器說「現在跑到第幾個」：把已經送出去的請求畫成跑中／跑完／失敗。
   *
   * 只畫伺服器真的看到的那幾筆 —— 還沒送出去的維持「•」，所以畫面是
   * 「跑完 x／9」一路長出來，不是先畫一個假的進度。
   */
  function paintProbeEvents(row, events) {
    var byId = {};
    events.forEach(function (event) { if (event && event.id) byId[event.id] = event; });
    probeRowsOf(row).forEach(function (sub) {
      var event = byId[sub.getAttribute('data-mt-sub')];
      if (!event) return;
      if (event.state === 'running') paintProbeRow(sub, 'running', '');
      else paintProbeRow(sub, event.state === 'done' ? 'done' : 'failed', probeDetail(event));
    });
  }

  /**
   * 跑完的最終結果（伺服器算好的 breakdown）。
   *
   * 為什麼不靠最後一次輪詢：輪詢可能比 POST 的回應早一點到，那時最後一項還停在
   * 「跑中」；POST 帶回來的 breakdown 才是完整、也算過「沒送」的清單。
   */
  function paintProbeBreakdown(row, breakdown) {
    var byId = {};
    breakdown.forEach(function (line) { if (line && line.id) byId[line.id] = line; });
    probeRowsOf(row).forEach(function (sub) {
      var line = byId[sub.getAttribute('data-mt-sub')];
      if (!line) return;
      paintProbeRow(sub, line.state, probeDetail(line));
    });
  }

  /**
   * 輪詢「推理能力」現在跑到第幾個小請求（每 500 毫秒一次，跟已經花幾秒同一個節拍）。
   *
   * 那一步是一次 POST 等 9 個請求跑完，中間沒有回應可以更新畫面；有這個輪詢，
   * 使用者才看得到「有在動」。打不到就算了（下一次再問），不能讓一次失敗的
   * 輪詢把整輪測試弄成錯誤。
   */
  function tickProbe() {
    var probe = state.probe;
    if (!probe || !state.progressId) return;
    fetch('/model-tests/progress?id=' + encodeURIComponent(state.progressId))
      .then(function (res) { return res.json(); })
      .then(function (data) {
        // 已經換到下一步（或中止）就不要再畫了：那會把舊的清單蓋回來。
        if (state.probe !== probe) return;
        if (data && Array.isArray(data.events)) paintProbeEvents(probe.row, data.events);
      })
      .catch(function () {
        // 端點暫時打不到：下一個節拍再問。
      });
  }

  function tick() {
    var block = blocks[state.suite];
    if (!block || !block.elapsed || !state.startedAt) return;
    block.elapsed.textContent = __t("已花 ") + Math.round((Date.now() - state.startedAt) / 1000) + __t(" 秒");
    tickProbe();
  }

  /** 這一輪「推理能力」的進度存在哪一個 id 底下（只給這一頁自己看）。 */
  function newProgressId() {
    return 'mt-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
  }

  /**
   * 這一輪的結論一列。
   *
   * note 是伺服器給的「為什麼沒判定」：單題測試（算數／邏輯／看圖）不是壞掉，
   * 是題目太少、整顆模型的判定不動。以前一律寫「沒判定（有步驟沒跑完）」，
   * 明明跑完了卻像失敗。
   */
  function showVerdict(record, note) {
    if (!verdictEl) return;
    show(verdictEl);
    verdictEl.className = 'mt-3 rounded-lg border border-base-content/20 bg-base-100 px-3 py-2.5 text-sm';
    var visionText = record.vision
      ? ({ ok: __t("看得懂圖片"), wrong: __t("看不懂圖片") }[record.vision] || record.vision)
      : '';
    var fits = [];
    if (record.fit) {
      if (record.fit.agent === true) fits.push('agent');
      if (record.fit.chat === true) fits.push(__t("對話"));
      if (record.fit.translation === true) fits.push(__t("翻譯"));
      if (record.fit.embedding === true) fits.push(__t("嵌入"));
      if (record.fit.decision === true) fits.push(__t("決策"));
      if (record.fit.code === true) fits.push(__t("寫程式"));
    }
    var bits = [];
    if (record.score !== null && record.score !== undefined) {
      bits.push('<span class="text-xs text-base-content/60">' + record.score + '/' + record.total + '</span>');
    }
    if (visionText) bits.push('<span class="text-xs text-base-content/60">👁 ' + visionText + '</span>');
    if (fits.length) bits.push(__t("\\u003cspan class=\\"text-xs text-base-content/60\\">可當：") + fits.join(__t("、")) + '</span>');
    verdictEl.innerHTML = '<div class="flex flex-wrap items-center gap-2">' +
      '<span class="font-semibold">' + escapeHtml(record.model || '') + '</span>' +
      '<span class="badge badge-sm">' + (record.points === null || record.points === undefined ? '—' : record.points + __t(" 分")) + '</span>' +
      bits.join('') + '</div>' +
      (note ? '<p class="mt-1.5 text-xs leading-5 text-base-content/60">' + escapeHtml(note) + '</p>' : '');
  }

  /**
   * 真的重新跟伺服器要一次這一頁。
   *
   * 這裡踩過的坑：原本是 location.replace 到「#mt-profiles」的同一個路徑。可是
   * 路徑一樣、只差 hash 的網址，瀏覽器當成**同頁跳錨**，文件根本沒重載 ——
   * 畫像與紀錄都是伺服器從資料庫畫的，沒重載就看不到新寫進去的那一輪。
   * 症狀就是「按了關閉、什麼都沒變」，看起來像自動重整沒做。
   *
   * 所以先補上 hash（瀏覽器會把捲動位置帶到「模型畫像」），再強制 reload()。
   */
  function reloadToProfiles() {
    if (window.location.hash !== '#mt-profiles') {
      window.location.hash = '#mt-profiles';
    }
    window.location.reload();
  }

  async function runSuite(suiteId) {
    var block = blocks[suiteId];
    if (!block || block.planned) return;
    state.running = true;
    state.aborted = false;
    state.startedAt = Date.now();
    state.timer = setInterval(tick, 500);
    tick();
    show(cancelEl);
    var results = [];
    // 這一輪真的要跑的步驟。已經有對照表時，代理測試不必再偵測一次
    // （見 capabilityKnown）：把那一列留著、畫成「沿用上次」，而不是整列消失 ——
    // 使用者才知道「為什麼這一輪不用等」。
    var plan = block.rows;
    var reused = [];
    if (suiteId !== 'basic' && capabilityKnown()) {
      plan = [];
      block.rows.forEach(function (row) {
        if (row.getAttribute('data-mt-line') === 'capabilities') reused.push(row);
        else plan.push(row);
      });
    }
    var total = plan.length;
    if (block.progress) block.progress.setAttribute('max', String(total));
    if (block.count) block.count.textContent = '0/' + total;
    reused.forEach(function (row) {
      paint(row, { ok: true, message: __t("沿用上次量到的對照表（這一輪不用再偵測）") });
    });
    try {
      for (var index = 0; index < total; index += 1) {
        if (state.aborted) break;
        var row = plan[index];
        var step = row.getAttribute('data-mt-line');
        var labelEl = row.querySelector('.font-medium');
        var label = labelEl ? labelEl.textContent : step;
        if (block.current) block.current.textContent = __t("正在測：") + label + __t("（第 ") + (index + 1) + '/' + total + __t(" 項）");
        // 「推理能力」要等 9 個小請求跑完才有回應：先展開逐項清單，等的時候靠
        // tickProbe 輪詢打勾（見 tick）。其他步驟沒有這個東西，state.probe 保持 null。
        if (step === 'capabilities') {
          state.progressId = newProgressId();
          beginProbe(row);
          state.probe = { row: row };
        }
        state.controller = new AbortController();
        var body = Object.assign(payload(), { step: step });
        if (step === 'capabilities') body.progressId = state.progressId;
        var outcome;
        try {
          outcome = await post('/model-tests/run', body, state.controller.signal);
        } catch (error) {
          if (state.aborted) break;
          // 連不到平台（重送一次也沒過）：這不是「這顆模型測不過」，是這一頁跟平台
          // 斷了。記下來，這一輪不寫資料庫（見下面的收尾）。
          if (isTransportError(error)) state.transportFailed = true;
          outcome = { ok: false, step: step, message: humanMessage(error) };
        }
        state.controller = null;
        state.probe = null;
        if (state.aborted) break;
        results.push(outcome);
        // 推理能力那一步的回傳就是對照表：留著給後面的步驟注入（見 payload()）。
        if (outcome && outcome.step === 'capabilities' && outcome.ok && outcome.profile) {
          state.profile = outcome.profile;
        }
        // 逐項清單用 POST 回來的結果收尾：輪詢可能比回應早一點到，最後一項
        // 還停在「跑中」；breakdown 才是完整、也算過「沒送」的版本。
        if (step === 'capabilities') {
          if (outcome && Array.isArray(outcome.breakdown)) {
            paintProbeBreakdown(row, outcome.breakdown);
          } else {
            probeRowsOf(row).forEach(function (sub) {
              var subState = sub.getAttribute('data-state');
              if (subState === 'running') paintProbeRow(sub, 'failed', __t("沒有回報（失敗或逾時）"));
              else if (subState === 'pending') paintProbeRow(sub, 'skipped', __t("沒送"));
            });
          }
        }
        paint(row, outcome);
        if (block.progress) block.progress.setAttribute('value', String(results.length));
        if (block.count) block.count.textContent = results.length + '/' + total;
        if (!outcome.ok) {
          if (block.current) block.current.textContent = __t("中止：") + (outcome.message || __t("這一步失敗"));
          break;
        }
      }
      if (state.aborted) {
        if (block.current) block.current.textContent = __t("已停止（這一輪沒有寫入紀錄）");
        return;
      }
      if (state.transportFailed) {
        // 連線斷了還去 save 只是再失敗一次，而且會把「連線中斷」當成一筆測試結果
        // 寫進資料庫 —— 畫像上就變成「這顆測過、沒量到」，看起來像模型的問題。
        if (block.current) block.current.textContent = __t("沒有寫入：連線中斷，這一輪不算");
        if (verdictEl) {
          show(verdictEl);
          verdictEl.className = 'mt-3 rounded-lg border border-error/40 bg-error/10 px-3 py-2 text-sm text-error';
          verdictEl.textContent =
            __t("連線中斷（平台可能正在重啟或連不上）：這一輪沒有寫進紀錄。") +
            __t("請按「關閉」回到畫像、重新整理這一頁，再測一次。");
        }
        hide(cancelEl);
        return;
      }
      if (block.current) block.current.textContent = results.length > 0 ? __t("正在寫入結果…") : __t("沒有結果可以存");
      // 寫入已經開始就不能再「停止」：那會讓畫面說「沒有寫入」但紀錄其實正在寫。
      // 寫入中關視窗也一樣：請求不帶 signal，讓它寫完。
      hide(cancelEl);
      if (results.length > 0) {
        var saved = await post('/model-tests/save', Object.assign(payload(), {
          steps: results,
          startedAt: state.startedAt,
          finishedAt: Date.now()
        }));
        state.saved = true;
        showVerdict(saved.record || {}, saved.verdictNote || '');
        // **不自動關閉、也不倒數重整**：跑完就停在這裡，結果看到完。
        // 以前是 2 秒後自動 reload（等於把視窗收掉），慢題跑完一句話還沒讀完
        // 畫面就跳走了。要回畫像看最新結果是「關閉視窗」那個動作（見 close 處理）。
        if (block.current) block.current.textContent = __t("這一輪跑完了：結果在上面，看完按「關閉」回到模型畫像。");
        if (block.progress) block.progress.setAttribute('value', String(total));
        // 寫入途中就按了關閉：視窗已經收起來，沒有人會看到結果，資料也已經
        // 進資料庫了，直接重整（不然使用者只看到舊的畫像）。
        if (!dialog.open) { reloadToProfiles(); return; }
      }
    } catch (error) {
      if (verdictEl) {
        show(verdictEl);
        verdictEl.className = 'mt-3 rounded-lg border border-error/40 bg-error/10 px-3 py-2 text-sm text-error';
        verdictEl.textContent = humanMessage(error);
      }
    } finally {
      state.running = false;
      // 中止或被丟出去：不要再輪詢了（那一輪已經沒有東西會回來）。
      state.probe = null;
      if (state.timer) { clearInterval(state.timer); state.timer = null; }
      hide(cancelEl);
    }
  }

  async function openSuite(suiteId) {
    if (state.running) return;
    var button = buttonOf(suiteId);
    var block = blocks[suiteId];
    if (!button || !block || !dialog) return;
    state.suite = suiteId;
    state.kind = block.kind;
    if (dialogTitleEl) dialogTitleEl.textContent = button.textContent.trim();
    if (dialogModelEl) {
      dialogModelEl.textContent = (modelEl ? modelEl.value.trim() : '') || __t("（還沒填模型名稱）");
    }
    Array.prototype.forEach.call(document.querySelectorAll('[data-mt-suite-block]'), function (el) {
      el.classList.toggle('hidden', el.getAttribute('data-mt-suite-block') !== suiteId);
    });
    resetRun(block);
    if (!dialog.open) dialog.showModal();
    if (block.planned) return;
    var problem = validate();
    if (problem) {
      show(verdictEl);
      verdictEl.className = 'mt-3 rounded-lg border border-error/40 bg-error/10 px-3 py-2 text-sm text-error';
      verdictEl.textContent = problem;
      return;
    }
    await runSuite(suiteId);
  }

  function stopRun() {
    state.aborted = true;
    if (state.controller) {
      try { state.controller.abort(); } catch (error) { /* 已經結束就沒差 */ }
      state.controller = null;
    }
  }

  if (dialog) {
    // 關視窗（ESC／✕／關閉鈕）就是停止：不然跑完的結果會落在看不見的視窗裡。
    dialog.addEventListener('close', function () {
      if (state.running) stopRun();
      state.suite = null;
      // 關視窗才重整：跑完不會自己跳走（2 秒太短，結果還沒看完）。
      // 這一輪已經寫進資料庫，重整才看得到剛測完的那顆在畫像最前面。
      if (state.saved) reloadToProfiles();
    });
  }
  if (cancelEl) cancelEl.addEventListener('click', stopRun);

  suiteButtons.forEach(function (button) {
    button.addEventListener('click', function () { openSuite(button.getAttribute('data-mt-suite')); });
    button.addEventListener('mouseenter', function () {
      if (suiteHintEl) suiteHintEl.textContent = button.getAttribute('data-hint') || '';
    });
    button.addEventListener('focus', function () {
      if (suiteHintEl) suiteHintEl.textContent = button.getAttribute('data-hint') || '';
    });
  });

  // 畫像卡片：點一下、或用鍵盤 Enter／空白鍵，把那一組設定填回上面。
  // 卡片是 role="button" tabindex="0"（伺服器畫的），所以鍵盤也要能按。
  pickCards.forEach(function (card) {
    card.addEventListener('click', function () { fillFromPick(card); });
    card.addEventListener('keydown', function (event) {
      var key = event && event.key;
      if (key !== 'Enter' && key !== ' ' && key !== 'Spacebar') return;
      // 卡片裡的下拉（思考等級）與垃圾桶（刪這張卡）有自己的鍵盤行為：在那裡
      // 按空白鍵是要展開選單、按 Enter 是要送出刪除，不是要「點卡片填表單」。
      // 事件從那兩顆冒上來時直接放行。
      if (
        event.target &&
        event.target.closest &&
        event.target.closest('[data-mt-level], [data-mt-delete]')
      ) {
        return;
      }
      if (event.preventDefault) event.preventDefault();
      fillFromPick(card);
    });
  });

  // 卡片右下角的垃圾桶：整個卡片都是 role=button，點到垃圾桶不能變成「填回表單」。
  // 送出前先跳確認視窗（刪的是這顆模型在這一台端點上的全部紀錄，救不回來）。
  // 確認字串放在 data-confirm（不是內嵌在 onsubmit 裡）：模型名是使用者填的，
  // 直接塞進 JS 字串會被引號截斷。
  Array.prototype.forEach.call(document.querySelectorAll('[data-mt-delete]'), function (form) {
    function stop(event) { event.stopPropagation(); }
    form.addEventListener('click', stop);
    form.addEventListener('mousedown', stop);
    form.addEventListener('submit', function (event) {
      var text = String(form.getAttribute('data-confirm') || __t("刪除這顆模型的全部測試紀錄？"));
      var confirmed =
        typeof window === 'undefined' ||
        typeof window.confirm !== 'function' ||
        window.confirm(text);
      if (!confirmed && event.preventDefault) event.preventDefault();
    });
  });

  // 卡片上的「思考等級」下拉：只切換那一張卡片裡的面板，不要觸發「點卡片填表單」。
  // 卡片是 role=button，點任何地方都會填表單；下拉的 click 一定要擋住冒泡。
  Array.prototype.forEach.call(document.querySelectorAll('[data-mt-level]'), function (select) {
    function stop(event) { event.stopPropagation(); }
    select.addEventListener('click', stop);
    select.addEventListener('mousedown', stop);
    select.addEventListener('change', function () {
      var card = select.closest('[data-mt-pick]');
      if (!card) return;
      var level = select.value;
      Array.prototype.forEach.call(card.querySelectorAll('[data-mt-level-panel]'), function (panel) {
        panel.classList.toggle('hidden', panel.getAttribute('data-mt-level-panel') !== level);
      });
    });
  });

  function modelText() {
    return modelEl ? modelEl.value.trim() : '';
  }

  /**
   * 眼前這一組「端點＋模型」是不是已經量過對照表了。
   *
   * 只有「這一輪不是基本測試」才問：基本測試的用途就是量對照表，跳過它等於按了
   * 按鈕什麼都沒做（要重新量請按基本測試）。端點尾端的斜線不算不同台，跟
   * trimSlash 一致的看法。
   */
  function capabilityKnown() {
    return knownCapability() !== null;
  }

  /**
   * 眼前這一組「端點＋模型」上次量到什麼（沒量過回 null）。
   *
   * 端點尾端的斜線不算不同台，跟 trimSlash 一致的看法；模型名去頭尾空白，
   * 跟伺服器寫鍵時的做法一致。
   */
  function knownCapability() {
    var baseUrl = trimSlash(baseUrlEl ? baseUrlEl.value.trim() : '');
    var model = modelText();
    if (!baseUrl || !model) return null;
    var key = baseUrl + '\\u0000' + model;
    return Object.prototype.hasOwnProperty.call(knownCapabilities, key) ? knownCapabilities[key] : null;
  }

  /**
   * 眼前這一組是不是「量到不會思考」的模型。
   *
   * 這種模型四級送出去完全一樣（Cube 對沒有對照表的模型一律不送思考參數），
   * 所以表單上的思考選單只剩「關」—— 否則使用者點了一張「不思考」的卡片，
   * 看起來思考停在「中」，按下去也真的記成一筆「中」的結果。
   */
  function knownNonReasoning() {
    var info = knownCapability();
    return !!info && info.reasoning === false;
  }

  /**
   * 眼前這顆模型（量到的話）的思考選單要給哪幾種：只剩關／開關兩段／四級都列。
   *
   * 兩段要剛好是「關的一段」＋「開的一段」才算開關；其餘（沒量過、三級以上、
   * 自訂強度）都照四級。規則跟伺服器畫表單、畫卡片徽章時同一條。
   */
  function reasoningModeForModel() {
    var info = knownCapability();
    if (!info) return 'four';
    if (info.reasoning === false) return 'off';
    var groups = info.groups || [];
    if (groups.length === 2 && groups[0].tone === 'off' && groups[1].tone === 'on') return 'binary';
    return 'four';
  }

  /**
   * 三種模式各自的選項。
   *
   * **跟伺服器的 reasoningChoices 是同一份說法**：兩邊各寫一份（這段是字串，
   * 共用不了），改一邊要一起改，不然表單一開始畫的跟換模型後重畫的會不一樣。
   */
  function reasoningChoices(mode) {
    if (mode === 'off') return [{ value: 'none', label: __t("關（不思考）") }];
    if (mode === 'binary') {
      return [
        { value: 'none', label: __t("關") },
        { value: 'medium', label: __t("開") }
      ];
    }
    return [
      { value: 'none', label: __t("關（不要思考；回應最快）") },
      { value: 'low', label: __t("低") },
      { value: 'medium', label: __t("中（預設）") },
      { value: 'high', label: __t("高（最強）") }
    ];
  }

  /** 把一級收進這顆模型真的分得出來的那幾段（低→關、高→開；四級則原樣）。 */
  function reasoningLevelFor(mode, level) {
    if (mode === 'off') return 'none';
    if (mode === 'binary') return level === 'none' || level === 'low' ? 'none' : 'medium';
    return level === 'none' || level === 'low' || level === 'medium' || level === 'high'
      ? level
      : 'medium';
  }

  /** 眼前選單上那一級叫什麼（開關模型是「開」，不是「中」）。 */
  function reasoningLabelOf(value) {
    var text = '';
    var options = reasoningEl ? reasoningEl.options : null;
    if (options) {
      for (var i = 0; i < options.length; i += 1) {
        if (String(options[i].value) === String(value)) {
          text = String(options[i].textContent || '');
          break;
        }
      }
    }
    if (!text) text = { none: __t("關"), low: __t("低"), medium: __t("中"), high: __t("高") }[value] || String(value);
    var cut = text.indexOf(__t("（"));
    return cut > 0 ? text.slice(0, cut) : text;
  }

  /** 重畫思考選單的選項（同一個模式不重畫：重畫會把焦點與已選的值弄掉）。 */
  function renderReasoningOptions(mode) {
    if (!reasoningEl || typeof document.createElement !== 'function') return;
    var options = reasoningChoices(mode).map(function (choice) {
      var option = document.createElement('option');
      option.value = choice.value;
      option.textContent = choice.label;
      return option;
    });
    if (typeof reasoningEl.replaceChildren === 'function') {
      reasoningEl.replaceChildren.apply(reasoningEl, options);
    }
  }

  // 表單上的「關」是不是被自動填上去的：量到不思考的模型只剩「關」，但換回會思考
  // 的模型時不能沿用那個「關」（否則會拿著關著思考的設定去測），要還原成上一級。
  var autoReasoningOff = false;
  // 選單現在畫的是哪一種（初次是伺服器畫的，見 data-mt-mode）。
  var reasoningMode = reasoningEl ? String(reasoningEl.getAttribute('data-mt-mode') || 'four') : 'four';
  // 使用者上一次真的選了哪一級（含「關」）：從「只剩關」的模型換回來時還原它，
  // 不是一律回中。初次的值就是伺服器畫的那一級 —— 表單記得上一次選了「關」時，
  // 這裡也要從「關」開始，否則換一顆模型再換回來就被洗成「中」。
  // 伺服器因為「量到不思考」而畫的「關」不算使用者的選擇（mode 是 off）。
  var lastSelectedLevel = 'medium';
  if (reasoningEl && reasoningMode !== 'off') {
    var initialReasoning = String(reasoningEl.value || '');
    if (
      initialReasoning === 'none' ||
      initialReasoning === 'low' ||
      initialReasoning === 'medium' ||
      initialReasoning === 'high'
    ) {
      lastSelectedLevel = initialReasoning;
    }
  }
  // 第一次進來時，伺服器畫的「關」也是自動填的：那顆模型量到不思考，不是使用者選的。
  var reasoningSynced = false;

  /**
   * 表單的思考選單：依這顆模型量到的段數決定選項，並把值收進它分得出來的那幾段。
   *
   * 為什麼要收（而不是留著低／高）：低跟關、高跟中送出去的參數完全一樣，留著只會
   * 讓人以為測的是不同的東西。填「關」也不是裝飾：紀錄是照著這個值寫進資料庫的，
   * 不填的話，點一張「不思考」的卡片、按基本測試，資料庫就多一筆「中（思考）」。
   */
  function syncReasoningAvailability() {
    if (!reasoningEl) return;
    var mode = reasoningModeForModel();
    if (!reasoningSynced) {
      reasoningSynced = true;
      if (mode === 'off' && reasoningMode === 'off' && reasoningEl.value === 'none') {
        autoReasoningOff = true;
      }
    }
    var level = reasoningLevelFor(mode, String(reasoningEl.value || 'medium'));
    if (mode === 'off') {
      if (reasoningEl.value !== 'none') {
        autoReasoningOff = true;
        level = 'none';
      }
    } else if (autoReasoningOff) {
      autoReasoningOff = false;
      level = mode === 'four' ? lastSelectedLevel : 'medium';
    }
    if (mode !== reasoningMode) {
      reasoningMode = mode;
      reasoningEl.setAttribute('data-mt-mode', mode);
      renderReasoningOptions(mode);
    }
    reasoningEl.value = level;
    reasoningEl.disabled = mode === 'off';
    if (reasoningNoteEl) {
      reasoningNoteEl.textContent =
        mode === 'off'
          ? __t("這顆模型上次基本測試量到不會思考：四級送出去的參數完全一樣，所以只剩「關」。")
          : mode === 'binary'
            ? __t("這顆模型只有開跟關：低跟關一樣、高跟中一樣，選單只留這兩段。")
            : '';
      if (mode === 'off' || mode === 'binary') show(reasoningNoteEl); else hide(reasoningNoteEl);
    }
  }

  /**
   * 兩種模式互換：抓完清單＝下拉選單（輸入框收起來），按「手動輸入」再換回來。
   *
   * 為什麼不兩個都開著：並排會讓人以為「上面打一半、下面又選一個」是兩件事，
   * 而且選了之後輸入框還留著舊字看起來像沒生效。一次只顯示一種，畫面上就只有
   * 一個「模型名稱」，兩邊的值仍然是同一個（選單選了會寫回輸入框）。
   */
  function showInputMode() {
    if (modelEl) modelEl.classList.remove('hidden');
    if (modelSelectEl) modelSelectEl.classList.add('hidden');
    if (manualModelEl) manualModelEl.classList.add('hidden');
    if (modelEl) modelEl.focus();
  }

  function showSelectMode() {
    if (modelSelectEl) modelSelectEl.classList.remove('hidden');
    if (modelEl) modelEl.classList.add('hidden');
    if (manualModelEl) manualModelEl.classList.remove('hidden');
  }

  /**
   * 比端點時忽略結尾的斜線：…/v1 與 …/v1/ 是同一台。
   *
   * 不用正則：這支腳本住在樣板字串裡，正則裡的反斜線要先跳脫兩層，寫錯就變成
   * 以兩條斜線開頭的註解，整段腳本語法壞掉（這裡踩過一次）。
   */
  function trimSlash(value) {
    var text = String(value || '');
    while (text.length > 1 && text.charAt(text.length - 1) === '/') text = text.slice(0, -1);
    return text;
  }

  function sameEndpoint(left, right) {
    return trimSlash(left) === trimSlash(right);
  }

  /**
   * 卡片上「思考」下拉現在停在哪一級（沒有下拉＝非推理模型，回 null）。
   *
   * 為什麼要讀下拉而不是讀卡片上的 data 屬性：同一張卡有四級，「使用者現在看的
   * 是哪一級」只有下拉知道；伺服器畫的預設值切過下拉之後就不準了。
   *
   * 標籤另外從選項的字取（「高（最強）（還沒測）」→「高」）：括號是給人看的補充，
   * 填進表單的提示只留等級本身。取不到就退回送出值（例：high），至少不是空的。
   */
  function cardLevel(card) {
    var select = card.querySelector('[data-mt-level]');
    if (!select) return null;
    var value = String(select.value || '');
    if (!value) return null;
    var option = select.options && select.options[select.selectedIndex];
    var label = option ? String(option.textContent || '') : '';
    var cut = label.indexOf(__t("（"));
    if (cut > 0) label = label.slice(0, cut);
    return { value: value, label: label || value };
  }

  /**
   * 點一張畫像卡片＝把那一組「端點＋模型名＋思考級」填回上面的表單（不自動開跑）。
   *
   * 為什麼只填、不順便跑：跑一輪要好幾分鐘，而且「要跑哪一種測試」是使用者的決定
   * （基本／算數／翻譯…）。這裡只把欄位準備好，按了測試鈕才真的動。
   *
   * 為什麼**不**順手 rememberForm()：記住的表單只有一份，而「端點換了、金鑰留空」
   * 會把舊端點記住的金鑰清掉（見 routes/model-tests.ts 的 rememberForm）。只是
   * 「看一下別台上有什麼模型」就把原本那台的金鑰弄掉，代價太高 —— 真的按下去跑的
   * 時候 run／save 本來就會記。
   */
  function fillFromPick(card) {
    // 跑一半的時候改欄位，會讓「這一輪測的是誰」跟畫面上寫的不一樣。
    if (state.running) return;
    var baseUrl = card.getAttribute('data-pick-base-url') || '';
    var model = card.getAttribute('data-pick-model') || '';
    if (baseUrlEl) baseUrlEl.value = baseUrl;
    if (modelEl) modelEl.value = model;
    // 思考也一起搬（v2.01.28）：卡片顯示哪一級，填進表單的就該是哪一級。
    // 以前只搬端點與模型名，於是在卡片上切到「高（還沒測）」再點卡片，表單還停在
    // 預設的「中」—— 卡片上看的是高、真的送出去的卻是中，跑完才發現測錯級。
    // 沒有下拉的卡片（量到不思考，四級送出去完全一樣）由 syncReasoningAvailability()
    // 自己把表單走到「關」：不填的話，點一張「不思考」的卡片按下去，資料庫會多一筆
    // 「中（思考）」—— 使用者看到的是「這顆明明不思考，為什麼記成中」。
    var level = cardLevel(card);
    if (level && reasoningEl) {
      autoReasoningOff = false;
      reasoningEl.value = level.value;
      // 卡片上真的選了哪一級就記著（含「關」）：切到別張卡、或之後手打別的模型名，
      // 該還原的是使用者真的選過的那一級，不是一律回中。
      lastSelectedLevel = level.value;
    }
    syncReasoningAvailability();
    var pickedLevel = reasoningEl ? reasoningLabelOf(reasoningEl.value) : '';
    // 抓過清單的話欄位停在「下拉選單」，填進去的名字在選單裡看不到（等於看起來
    // 沒填）：切回手動輸入，值才看得見。
    showInputMode();
    if (modelSelectEl) modelSelectEl.value = '';
    // 只在填進來的那一張留圈：同一個端點常有好幾顆，只看欄位分不出剛按了哪一顆。
    pickCards.forEach(function (el) { el.classList.toggle('mt-picked', el === card); });
    if (pickNoteEl) {
      var scope = apiKeyEl ? (apiKeyEl.getAttribute('data-mt-key-scope') || '') : '';
      var text = __t("已填入：") + (model || __t("（沒有模型名）")) + __t("（") + (baseUrl || __t("沒有端點")) + __t("）") +
        (knownNonReasoning()
          ? __t(" · 思考 關（這顆量到不思考）")
          : pickedLevel
            ? __t(" · 思考 ") + pickedLevel
            : '') +
        __t(" —— 在上面挑一種測試按下去才會開始跑。");
      // 記住的金鑰只對記住的那個端點有效（rememberedApiKey 會比對端點），換一台
      // 就得重打；先講，才不會變成「金鑰無效」而往錯的方向查。
      if (scope && !sameEndpoint(scope, baseUrl)) {
        text += __t(" 金鑰要重打：這台瀏覽器記住的那把是「") + scope + __t("」的。");
      }
      pickNoteEl.textContent = text;
      show(pickNoteEl);
    }
    // 欄位在上面、卡片在下面：捲回去才看得到「填到哪裡去了」。
    if (panel && typeof panel.scrollIntoView === 'function') {
      panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    // 鍵盤按 Enter 的人：焦點留在卡片上的話，下一個 Tab 會跑到「下一張卡」而不是
    // 上面那排測試鈕。把焦點交回表單，接著按 Enter 就能跑。
    var next = suiteButtons.filter(function (button) { return !button.disabled; })[0];
    if (next && typeof next.focus === 'function') next.focus({ preventScroll: true });
  }

  /**
   * 把抓回來的清單畫成下拉選單（select），而不是塞進 datalist。
   *
   * datalist 只有「在輸入框裡打字」或「按方向鍵」時才會冒出來，點一下沒反應 ——
   * 使用者看到「抓到 21 個」卻找不到東西可挑，就是這個原因。用真正的 select
   * 才會一按就展開；清單沒有的名字按「手動輸入」照樣可以手打。
   */
  function fillModelSelect(options) {
    if (!modelSelectEl) return;
    while (modelSelectEl.firstChild) modelSelectEl.removeChild(modelSelectEl.firstChild);
    var placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = __t("從清單挑（共 ") + options.length + __t(" 個）");
    modelSelectEl.appendChild(placeholder);
    options.forEach(function (option) {
      var item = document.createElement('option');
      item.value = String(option.value);
      // 伺服器給的 label 已經是「整行字」（🏆 冠軍、✅ 適合、分數、速度）：照用。
      // 以前會再接一次「（模型名）」，加上標記之後就變成同一顆名字講兩次。
      item.textContent = option.label ? String(option.label) : item.value;
      modelSelectEl.appendChild(item);
    });
    // 已經手打過的模型若剛好在清單裡，順便把選單停在那一顆（讓兩邊看起來一致）。
    var current = modelText();
    var matched = options.some(function (option) { return String(option.value) === current; });
    modelSelectEl.value = matched ? current : '';
    // 抓完才換成下拉選單：抓不到清單時留在手動輸入，不會兩邊都空著。
    if (options.length > 0) showSelectMode();
  }

  async function fetchModels() {
    if (!fetchModelsEl) return;
    var body = payload();
    if (!body.baseUrl) { alert(__t("請先填端點")); return; }
    fetchModelsEl.disabled = true;
    try {
      var data = await post('/model-tests/models', body);
      var options = Array.isArray(data.options) ? data.options : [];
      fillModelSelect(options);
      fetchModelsEl.textContent = __t("抓到 ") + options.length + __t(" 個");
    } catch (error) {
      fetchModelsEl.textContent = __t("抓不到清單");
      alert(error && error.message ? error.message : String(error));
    } finally {
      fetchModelsEl.disabled = false;
      setTimeout(function () { fetchModelsEl.textContent = __t("抓清單"); }, 4000);
    }
  }

  if (fetchModelsEl) fetchModelsEl.addEventListener('click', fetchModels);
  // 下拉選單挑一顆就寫回輸入框；輸入框手打時，兩邊對不上就把選單歸回「從清單挑」。
  if (modelSelectEl) modelSelectEl.addEventListener('change', function () {
    // 選到第一列（「從清單挑」）＝沒有要選清單裡的東西，換回手動輸入。
    if (!modelSelectEl.value) { showInputMode(); return; }
    if (modelEl) modelEl.value = modelSelectEl.value;
    syncReasoningAvailability();
    rememberForm();
  });
  if (manualModelEl) manualModelEl.addEventListener('click', showInputMode);

  /**
   * 欄位一改就記住（端點／金鑰／模型名）—— 不必等按下測試。
   *
   * 沒有這一段時，最常被抱怨的正是「填完、重新整理，金鑰又要重打」：cookie 只會在
   * run／save／models 時更新，而那些人根本還沒按。延遲 400ms 是為了不要每個字都送。
   */
  var rememberTimer = null;
  function rememberForm() {
    if (rememberTimer) clearTimeout(rememberTimer);
    rememberTimer = setTimeout(function () {
      rememberTimer = null;
      var body = payload();
      if (!body.baseUrl && !body.model) return;
      try {
        fetch('/model-tests/remember', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body)
        }).catch(function () { /* 記不住不影響測試：下次再填 */ });
      } catch (error) {
        // fetch 連呼叫都失敗（舊瀏覽器、被 CSP 擋掉）：記不住不影響測試。
      }
    }, 400);
  }
  [baseUrlEl, apiKeyEl, modelEl].forEach(function (el) {
    if (el) el.addEventListener('change', rememberForm);
  });
  if (modelEl) modelEl.addEventListener('input', function () {
    if (!modelSelectEl || modelSelectEl.classList.contains('hidden')) return;
    var current = modelText();
    var found = Array.prototype.some.call(modelSelectEl.options, function (option) {
      return option.value === current;
    });
    modelSelectEl.value = found ? current : '';
  });

  // 表單上的思考選單跟著「眼前這一組是哪顆模型」走：手打、選單挑、點卡片都要重算
  // （點卡片與選單是直接寫 value，不會觸發 input，所以在各自的地方另外呼叫）。
  // 使用者自己動過選單就別再自動還原：那是他的選擇；順便把「真的選了哪一級」記起來，
  // 從「只剩關」的模型換回來時才還原得對（不是一律回中）。
  if (reasoningEl) {
    reasoningEl.addEventListener('change', function () {
      autoReasoningOff = false;
      if (reasoningEl.value) lastSelectedLevel = reasoningEl.value;
      // 思考級也是表單的一部分：改了就記住，重新整理（或跑完一輪重載）不會跳回預設。
      rememberForm();
    });
  }
  [baseUrlEl, modelEl].forEach(function (el) {
    if (!el) return;
    el.addEventListener('input', syncReasoningAvailability);
    el.addEventListener('change', syncReasoningAvailability);
  });
  syncReasoningAvailability();

  var firstButton = suiteButtons.filter(function (button) { return !button.disabled; })[0];
  if (firstButton && suiteHintEl) suiteHintEl.textContent = firstButton.getAttribute('data-hint') || '';
})();
</script>`;
