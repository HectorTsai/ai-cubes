import { createGenerator } from "@unocss/core";
import type { UserConfig } from "@unocss/core";
import { presetWind4 } from "unocss";

/**
 * UnoCSS 採「執行時動態產生」：每個 HTML 回應掃描用到的 class，只產生需要的 CSS，
 * 不經過事先編譯的產物檔（規劃書 §4.4）。
 *
 * 顏色一律走 CSS 變數 `--c-*`：`:root` 是淺色、`.dark` 是深色，
 * 版面只寫語義 token（base-100 / base-content / primary …），切換主題時不必改任何頁面
 * （規劃書 §4.5）。
 */

const THEME_CSS = `
:root{
  color-scheme:light;
  --c-page:#f6f7f9;
  --c-base-100:#ffffff;
  --c-base-200:#f1f2f4;
  --c-base-300:#e5e7eb;
  --c-base-content:#1f2937;
  --c-hover:#f1f2f4;
  --c-primary:#2563eb;
  --c-primary-content:#ffffff;
  --c-primary-solid:#2563eb;
  --c-primary-solid-hover:#1d4ed8;
  --c-success:#059669;
  --c-warning:#d97706;
  --c-error:#dc2626;
  --c-neutral:#64748b;
  --c-info:#0284c7;
  --c-error-solid:#dc2626;
  --c-error-solid-hover:#b91c1c;
  --c-success-soft:#d1fae5;--c-success-strong:#047857;
  --c-warning-soft:#fef3c7;--c-warning-strong:#b45309;
  --c-info-soft:#e0f2fe;--c-info-strong:#0369a1;
  --c-error-soft:#fee2e2;--c-error-strong:#b91c1c;
  --c-neutral-soft:#f1f5f9;--c-neutral-strong:#475569;
  --c-primary-soft:#dbeafe;--c-primary-strong:#1d4ed8;
  /* 冠軍＝紫。**藍色不能用**：平台 §5.1 的藍是「有新版可更新」，兩件事同時出現時
     會分不出哪個藍在講什麼；紫色在站上沒有其他語義（v2.01.15）。 */
  --c-champion:#7c3aed;--c-champion-soft:#ede9fe;--c-champion-strong:#6d28d9;
  --c-success-bg:#ecfdf5;--c-warning-bg:#fffbeb;--c-info-bg:#f0f9ff;--c-error-bg:#fef2f2;
  --c-table-th:#6b7280;
  --c-table-head-border:#e5e7eb;
  --c-table-row-border:#f1f2f4;
  --c-table-hover:#fafbfc;
  /* 對話抽屜：半透明 + 背景模糊（見 SHELL_CSS）。淺色用白霧，深色用比 base-100
     略亮的藍灰，才不會把「透明」變成「更暗」。 */
  --c-shell-bg:rgb(255 255 255 / .78);
  --c-shell-shadow:-12px 0 34px -22px rgb(15 23 42 / .45);
  /* setup 精靈「現在這一步」的底色。**實色、不是半透明**：步驟列的箭頭切角要
     跟格子同一個顏色，半透明疊兩層會加倍（理由見 SETUP_CSS）。 */
  --c-setup-current:#eaf1fe;
}
.dark{
  color-scheme:dark;
  --c-page:#0b0f14;
  --c-base-100:#131922;
  --c-base-200:#0b0f14;
  --c-base-300:#26303d;
  --c-base-content:#e6edf3;
  --c-hover:rgba(255,255,255,.06);
  --c-primary:#60a5fa;
  --c-primary-content:#ffffff;
  --c-primary-solid:#2563eb;
  --c-primary-solid-hover:#1d4ed8;
  --c-success:#34d399;
  --c-warning:#fbbf24;
  --c-error:#f87171;
  --c-neutral:#94a3b8;
  --c-info:#38bdf8;
  --c-error-solid:#dc2626;
  --c-error-solid-hover:#b91c1c;
  --c-success-soft:rgba(52,211,153,.16);--c-success-strong:#6ee7b7;
  --c-warning-soft:rgba(251,191,36,.16);--c-warning-strong:#fcd34d;
  --c-info-soft:rgba(56,189,248,.16);--c-info-strong:#7dd3fc;
  --c-error-soft:rgba(248,113,113,.16);--c-error-strong:#fca5a5;
  --c-neutral-soft:rgba(148,163,184,.16);--c-neutral-strong:#cbd5e1;
  --c-primary-soft:rgba(59,130,246,.18);--c-primary-strong:#93c5fd;
  --c-champion:#a78bfa;--c-champion-soft:rgba(167,139,250,.18);--c-champion-strong:#c4b5fd;
  --c-success-bg:rgba(52,211,153,.12);--c-warning-bg:rgba(251,191,36,.12);--c-info-bg:rgba(56,189,248,.12);--c-error-bg:rgba(248,113,113,.12);
  --c-table-th:#9aa8ba;
  --c-table-head-border:#26303d;
  --c-table-row-border:#1b232e;
  --c-table-hover:rgba(255,255,255,.03);
  --c-shell-bg:rgb(26 34 47 / .82);
  --c-shell-shadow:-12px 0 34px -22px rgb(0 0 0 / .8);
  --c-setup-current:#1b2b45;
}
`;

const RESET_CSS = `
*,*::before,*::after{box-sizing:border-box}
body{margin:0;font-family:system-ui,-apple-system,"Noto Sans TC","PingFang TC","Microsoft JhengHei",sans-serif;line-height:1.6;color:var(--c-base-content);background:var(--c-page)}
[x-cloak]{display:none!important}
a{color:inherit;text-decoration:none}
table{border-collapse:collapse}
th{text-align:left;font-weight:600}
h1,h2,h3,h4,p,pre,ul,ol{margin:0}
button{font:inherit}
.theme-icon-sun{display:none}
.dark .theme-icon-sun{display:inline}
.dark .theme-icon-moon{display:none}
`;

const TABLE_CSS = `
table th{padding:.75rem 1rem;font-size:.75rem;font-weight:600;color:var(--c-table-th);border-bottom:1px solid var(--c-table-head-border);white-space:nowrap}
table td{padding:.75rem 1rem;font-size:.875rem;border-bottom:1px solid var(--c-table-row-border);vertical-align:middle}
table tbody tr:last-child td{border-bottom:0}
table tbody tr:hover{background:var(--c-table-hover)}
`;

/**
 * 插槽狀態機器人（`views/robot.ts`）。
 *
 * 一律 `currentColor`：狀態只改 `.part` 的 color，填色、線條、核心、臉全部跟著走，
 * 所以一整台是同一個色系，不會有「白線把身體切開」。
 *
 * 顏色語義（平台規劃書 §5.1）：綠＝就緒、橘＝待設定、紅＝異常、灰虛線＝未綁定。
 * 顏色取自 `--c-*` 變數，深色模式自動跟著換。
 *
 * 藍**不是**第五種狀態：狀態色一直在（橘還是橘、綠還是綠），藍是部位右上角一顆
 * 角標，表示「這個插槽的 Cube 有更新的已發佈版本」。兩件事本來就同時成立（現用的那版
 * 照常運作才會有新版的問題），把整塊塗藍會把「就緒」的綠吃掉，眼睛的聚合也會說謊。
 * 角標位置由 `views/robot.ts` 的 `UPDATE_MARK` 給（每塊零件的右上角外側）。
 */
const ROBOT_CSS = `
.robot{width:100%;max-width:660px;margin:0 auto;display:block}
.robot .part{color:var(--c-neutral);transition:color .25s ease}
.robot .part[data-state="ok"]{color:var(--c-success)}
.robot .part[data-state="warn"]{color:var(--c-warning)}
.robot .part[data-state="error"]{color:var(--c-error)}
/* 有新版可更新：部位右上角一顆藍色角標（↑），狀態色完全不動（理由見上方註解）。
   為什麼不是「整塊轉藍／打光暈」：部位填色只有 12% 不透明度，任何在後面打的光都會
   從填色透出來，把綠的部位染成藍綠色 —— 那就等於蓋掉狀態。固體角標不會。 */
.robot .update-mark-dot{fill:var(--c-info);stroke:var(--c-base-100);stroke-width:2.4}
.robot .update-mark-arrow{fill:none;stroke:var(--c-base-100);stroke-width:2.2;stroke-linecap:round;stroke-linejoin:round}
.robot .skin{fill:color-mix(in srgb,currentColor 12%,transparent);stroke:currentColor;stroke-width:2.4;stroke-linejoin:round;transition:stroke-width .15s ease}
.robot .mech{fill:color-mix(in srgb,currentColor 26%,transparent);stroke:currentColor;stroke-width:1.6;transition:stroke-width .15s ease}
.robot .mech-stroke{fill:none;stroke:currentColor;stroke-linecap:round}
.robot .face{fill:color-mix(in srgb,currentColor 7%,transparent);stroke:currentColor;stroke-width:1.6;stroke-opacity:.5}
.robot .core,.robot .star{fill:currentColor}
.robot .hole{fill:var(--c-base-200);stroke:none}
.robot .sole{fill:color-mix(in srgb,currentColor 32%,transparent);stroke:currentColor;stroke-width:1.2}
.robot .line{fill:none;stroke:currentColor;stroke-opacity:.55}
.robot .ground{fill:none;stroke:var(--c-base-content);stroke-opacity:.08;stroke-width:1}
.robot .eye{fill:color-mix(in srgb,currentColor 40%,transparent);stroke:currentColor;stroke-width:2}
.robot .eye-core{fill:currentColor}
.robot .eyes{color:var(--c-neutral)}
.robot .eyes[data-eye="ok"]{color:var(--c-success)}
.robot .eyes[data-eye="warn"]{color:var(--c-warning)}
.robot .eyes[data-eye="error"]{color:var(--c-error)}
.robot .hit,.robot .hit-line{fill:transparent;stroke:transparent}
.robot .hit{cursor:default}
.robot .part-link{text-decoration:none}
.robot .part-link .hit,.robot .part-link .hit-line{cursor:pointer}
.robot .part-link:hover .skin,.robot .part-link:hover .mech,.robot .part-link:hover .mech-stroke,
.robot .part-link:focus-visible .skin,.robot .part-link:focus-visible .mech,.robot .part-link:focus-visible .mech-stroke{stroke:var(--c-primary);stroke-width:3;stroke-dasharray:none}
.robot .part-link:focus-visible{outline:none}
.robot .part-link:focus-visible .skin,.robot .part-link:focus-visible .mech,.robot .part-link:focus-visible .face{filter:drop-shadow(0 0 5px color-mix(in srgb,var(--c-primary) 75%,transparent))}
.robot .part[data-state="unset"] .skin,.robot .part[data-state="unset"] .mech,
.robot .part[data-state="unset"] .mech-stroke,.robot .part[data-state="unset"] .face{stroke-dasharray:7 5}
`;

/**
 * 公開插槽的直立 chip（`views/robot.ts` 的 `extensionRack`）。
 *
 * 形狀：上下長、左右短，**右上與左下切斜角**（`clip-path`）。外框是狀態色、
 * 面板是同一狀態色的淡底 —— **底色本身就是狀態**，所以 chip 裡沒有狀態圓點：
 * 一顆 6px 的點要湊近才看得出顏色，整塊底色一排看過去就分得出來。
 *
 * 為什麼要兩層：`border` 不會跟著 `clip-path` 的斜角走（斜角那兩邊會沒有框線）。
 * 外層當「框」、內層當「面板」，兩層各自切同一個斜角，斜角才會有框；內層少 1px，
 * 邊角不會蓋掉外框。
 *
 * 顏色只走 `--rack` / `--rack-strong` 兩個變數：`[data-state]` 只改這兩個，
 * 框、底、狀態字、focus 環全部跟著換，跟機器人部位同一套（綠＝就緒、橘＝待設定、
 * 紅＝異常、灰＝未綁定）。藍色 ↑ 角標是「有新版」的加註，不碰這兩個變數。
 *
 * chip 裡有兩條連結（插槽頁、插槽的資料頁），`<a>` 不能包 `<a>`，所以外層是容器，
 * `.rack-chip-main` 是主連結、`.rack-chip-link` 是資料頁。資料頁在狀態正下方、版本
 * 頁腳上方 —— 放晶片外面會把整排往下拉，放裡面只是這一張變長（`min-height`）。
 * 一個插槽可以有多條資料頁（`extraLinks` 是陣列）：`.rack-chip-links` 是直的容器，
 * 一條一行往下疊，標籤太長用省略號截掉（`title` 留全名），chip 就跟著長高。
 *
 * 骨架頁的晶片多一顆刪除鈕（`.rack-chip-actions`），它排在面板最後的版本頁腳**上方**：
 * 版本頁腳一律是面板的最後一個子元素（`margin-top:auto` 只有在直接掛在面板底下才貼得到
 * 底），刪除鈕插在它前面。兩者共用一條分隔線，否則兩條 1px 細線只隔幾 px 會像畫壞。
 */
const RACK_CSS = `
.rack-chip{--rack:var(--c-neutral);--rack-strong:var(--c-neutral-strong);position:relative;display:flex;width:132px;min-height:176px;padding:1.5px;background:var(--rack);clip-path:polygon(0 0,calc(100% - 17px) 0,100% 17px,100% 100%,17px 100%,0 calc(100% - 17px));transition:background .18s ease,transform .18s ease}
.rack-chip[data-state="ok"]{--rack:var(--c-success);--rack-strong:var(--c-success-strong)}
.rack-chip[data-state="warn"]{--rack:var(--c-warning);--rack-strong:var(--c-warning-strong)}
.rack-chip[data-state="error"]{--rack:var(--c-error);--rack-strong:var(--c-error-strong)}
/* 滑過：外框轉 primary（跟機器人部位滑過時線條轉 primary 是同一套語言），面板的狀態
   淡底不動 —— 框只回答「這裡可以點」，狀態仍由面板與狀態字回答，滑開就退回狀態色。
   原本這裡寫的是 background:var(--rack)，等於沒效果（預設值就是 --rack），只剩位移。 */
.rack-chip:hover{background:var(--c-primary);transform:translateY(-2px)}
.rack-chip:has(:focus-visible) .rack-chip-face{box-shadow:inset 0 0 0 2px var(--c-primary)}
.rack-chip-face{position:relative;display:flex;flex:1;width:100%;flex-direction:column;align-items:center;padding:15px 10px 11px;background:linear-gradient(168deg,color-mix(in srgb,var(--rack) 22%,var(--c-base-100)),color-mix(in srgb,var(--rack) 6%,var(--c-base-100)));clip-path:polygon(0 0,calc(100% - 16px) 0,100% 16px,100% 100%,16px 100%,0 calc(100% - 16px))}
.rack-chip-main{display:flex;flex:1;width:100%;flex-direction:column;align-items:center;color:inherit;text-decoration:none;outline:none}
.rack-chip-icon{width:44px;height:44px;flex:none;border-radius:11px;object-fit:contain}
.rack-chip-name{margin-top:8px;max-width:100%;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font-size:12px;font-weight:600;line-height:1.25;color:var(--c-base-content);text-align:center}
.rack-chip-key{margin-top:1px;max-width:100%;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:9px;line-height:1.2;letter-spacing:.04em;text-transform:uppercase;color:color-mix(in srgb,var(--c-base-content) 42%,transparent)}
.rack-chip-state{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;margin-top:6px;max-width:100%;font-size:11px;line-height:1.3;text-align:center;color:var(--rack-strong)}
/* 「綁定 JSONL 稽核日誌」：狀態字下方的一行小字。只寫「已就緒」看不出綁了誰，
   公開插槽尤其容易被讀成沒綁定；名字太長就省略，滑過去有完整 title。 */
.rack-chip-bound{margin-top:2px;max-width:100%;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font-size:9px;line-height:1.25;text-align:center;color:color-mix(in srgb,var(--c-base-content) 55%,transparent)}
.rack-chip-links{display:flex;flex:none;flex-direction:column;gap:1px;margin-top:6px;width:100%;padding-top:4px;border-top:1px solid color-mix(in srgb,var(--rack) 20%,transparent)}
.rack-chip-link{max-width:100%;overflow:hidden;padding:3px 0;white-space:nowrap;text-overflow:ellipsis;font-size:10px;line-height:1.3;text-align:center;text-decoration-line:underline;text-decoration-style:dotted;text-decoration-thickness:1px;text-underline-offset:2px;color:color-mix(in srgb,var(--c-base-content) 72%,transparent);transition:color .15s ease}
.rack-chip-link:hover{color:var(--c-primary);text-decoration-style:solid}
.rack-chip-link:focus-visible{outline:none}
.rack-chip-version{margin-top:auto;width:100%;min-height:18px;padding-top:5px;border-top:1px solid color-mix(in srgb,var(--rack) 26%,transparent);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:10px;line-height:1.2;text-align:center;color:color-mix(in srgb,var(--c-base-content) 42%,transparent)}
.rack-chip-pin{position:absolute;left:8px;top:8px;width:16px;height:16px}
.rack-chip-pin circle{fill:var(--c-info);stroke:var(--c-base-100);stroke-width:2.2}
.rack-chip-pin path{fill:none;stroke:var(--c-base-100);stroke-width:2.2;stroke-linecap:round;stroke-linejoin:round}
`;

/**
 * setup 精靈的步驟列（`views/setup.ts` 的 `.setup-steps`／`.setup-step`）。
 *
 * 版型取自 HyperUI 的 Steps「Grouped with title and description, with highlighted
 * current step」（MIT，`hyperui.dev/components/application/steps`）：每格一個圖示
 * ＋標題＋一行說明，當前那格上底色並往右伸一個箭頭切角。這裡只重畫**顏色與尺寸**，
 * 幾何照原版：
 *
 * 1. **5 步而不是 3 步**（0 初始化 → 4 完成），一欄只剩約 120px（卡片內容寬 640 ÷ 5），
 *    所以圖示縮到 18px、說明 11px、左右留白 12px。`minmax(0,1fr)` 是必要的：純 `1fr` 的最小值
 *    跟著內容走，中文標題一長就把欄撐開、整列溢出卡片。
 * 2. **深色模式不寫 `dark:`**：本站主題是 `.dark` 祖先 ＋ CSS 變數（§4.7），
 *    兩套混用會出現「淺色對、深色某幾格還是淺色」。這裡只用 `--c-*` token。
 * 3. **當前格底色是實色 token**（`--c-setup-current`），不是半透明混合：右邊那個
 *    箭頭要跟格子**同一個顏色**，半透明疊兩層會加倍，箭頭就會浮出一塊更深的三角形。
 *
 * 箭頭是一顆 12px 的正方形轉 45°，跨在分隔線上、左右各伸出 6px（對角約 17px）。左半邊填**前一格的
 * 底色**（卡片面）、只留上右兩條框線，看起來就是「前一格咬進來一個缺口」；右半邊填
 * **當前格的底色**，看起來是「這格往右伸一個箭頭」。容器 `overflow:hidden` 只在
 * 外框裁切，所以**第一格不畫左箭頭、最後一格不畫右箭頭**（`:first-child`／
 * `:last-child`），否則會在外框切出半個三角形。
 *
 * 狀態寫成 `.is-current`／`.is-done`（特異性 0-2-0），不靠 UnoCSS 的產出順序 ——
 * 跟 `SHELL_CSS` 的 `.shell-chat.is-open` 是同一個理由（見那裡）。
 */
const SETUP_CSS = `
.setup-steps{display:grid;grid-template-columns:minmax(0,1fr);margin:0;padding:0;list-style:none;
  overflow:hidden;border:1px solid var(--c-base-300);border-radius:12px;background:var(--c-base-100)}
.setup-step{position:relative;display:flex;align-items:center;gap:.5rem;margin:0;padding:.6rem .75rem;
  border-top:1px solid var(--c-base-300);font-size:.75rem;line-height:1.25;
  color:color-mix(in srgb,var(--c-base-content) 42%,transparent);
  transition:background .16s ease,color .16s ease}
.setup-step:first-child{border-top:0}
.setup-step-icon{display:flex;flex:none;width:1.125rem;height:1.125rem}
.setup-step-icon svg{display:block;width:100%;height:100%}
/* 手機上是「圖示｜標題 說明」一行：五列直排各塞兩行的話，380px 的螢幕光步驟列就吃掉
   260px，表單被推到第一屏外面。40rem 以上才改成圖示在左、標題與說明上下疊。 */
.setup-step-text{display:flex;min-width:0;flex-direction:row;align-items:baseline;gap:.375rem}
.setup-step-title{overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font-size:.8125rem;font-weight:600}
.setup-step-desc{overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font-size:.6875rem}
/* 讀螢幕的人聽得到的「已完成」：只靠顏色深淺的話，「走過」與「還沒到」聽起來一樣。
   用 clip 的經典寫法，不為了四個字多掛一個 sr-only 工具類。 */
.setup-step-flag{position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0}
.setup-step.is-done{color:color-mix(in srgb,var(--c-base-content) 68%,transparent)}
.setup-step.is-current{color:var(--c-primary-strong);background:var(--c-setup-current)}
/* 當前格的說明壓淡一級：標題與說明同一個強度時，「擁有者」與「帳號與密碼」讀起來
   一樣重，小字反而比大字搶眼。 */
.setup-step.is-current .setup-step-desc{color:color-mix(in srgb,var(--c-primary-strong) 70%,transparent)}
@media (min-width:40rem){
  .setup-steps{grid-template-columns:repeat(5,minmax(0,1fr))}
  .setup-step{justify-content:center;gap:.375rem;padding:.7rem .75rem;border-top:0;border-left:1px solid var(--c-base-300)}
  .setup-step:first-child{border-left:0}
  .setup-step-text{flex-direction:column;align-items:center;gap:0}
  .setup-step-desc{margin-top:.125rem}
  /* 箭頭 12px（對角約 17px）：格子只有 54px 高，16px 的原版尺寸在我們這裡佔到四成，
     遠看是一排鋸齒。12px 剛好看得出是箭頭、又不吃掉標題。 */
  .setup-step.is-current::before,.setup-step.is-current::after{content:"";position:absolute;top:50%;width:.75rem;height:.75rem;
    transform:translateY(-50%) rotate(45deg);background:var(--c-base-100);
    border:1px solid var(--c-base-300);border-left:0;border-bottom:0}
  .setup-step.is-current::before{left:-.375rem}
  .setup-step.is-current::after{right:-.375rem;background:var(--c-setup-current)}
  .setup-step.is-current:first-child::before,.setup-step.is-current:last-child::after{display:none}
}
.setup-kicker{margin:0;font-size:.6875rem;font-weight:600;color:color-mix(in srgb,var(--c-base-content) 40%,transparent)}
`;

/**
 * 骨架檢視（`views/skeleton.ts`，`/skeleton`）。
 *
 * 骨架頁畫的是**插槽定義**，不是綁定狀態，所以那裡的顏色不該被理解成「綠＝就緒」。
 * 整台（含眼睛）一律藍色 —— 一眼就知道「這是骨架，不是現在跑得怎樣」。
 *
 * 這段故意排在 `ROBOT_CSS` 之後：`ROBOT_CSS` 還有 `.robot .part{color:…}` 這類
 * 同特異度的規則，後寫的贏；骨架頁另外也不輸出 `data-state`（`robotSVG` 的
 * `withState: false`），所以不會有「未綁定」的虛線跑出來。
 */
const SKELETON_CSS = `
.robot-skeleton .part{color:var(--c-info)}
.robot-skeleton .eyes{color:var(--c-info)}
.robot-skeleton .part[data-state] .skin,.robot-skeleton .part[data-state] .mech,
.robot-skeleton .part[data-state] .mech-stroke,.robot-skeleton .part[data-state] .face{stroke-dasharray:none}
/* 骨架晶片：不帶 data-state，預設的 neutral 由這裡蓋成藍色（同特異度、後寫的贏）。 */
.rack-chip-skeleton{--rack:var(--c-info);--rack-strong:var(--c-info-strong)}
/* 晶片主體是 <button>（點一下＝更新定義）：把按鈕的預設外觀全部歸零，只留版面。 */
.rack-chip-btn{display:flex;flex:1;width:100%;flex-direction:column;align-items:center;padding:0;background:none;border:0;color:inherit;text-align:inherit;cursor:pointer}
.rack-chip-btn:focus-visible{outline:2px solid var(--c-primary);outline-offset:3px;border-radius:8px}
.rack-chip-actions{display:flex;flex:none;justify-content:center;width:100%;margin-top:6px;padding-top:5px;border-top:1px solid color-mix(in srgb,var(--rack) 26%,transparent)}
/* 核心插槽的「不可刪除」註記：排在狀態句下面，字更小、更淡 —— 它是身分說明，
   不是狀態（狀態句會被「已經是最新」換掉，這一行不會）。 */
.rack-chip-core{margin-top:2px;max-width:100%;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font-size:9px;line-height:1.25;text-align:center;color:color-mix(in srgb,var(--c-base-content) 45%,transparent)}
.rack-chip-del{padding:2px 8px;background:transparent;border:1px solid color-mix(in srgb,var(--c-error) 55%,transparent);border-radius:6px;color:var(--c-error-strong);font-size:10px;line-height:1.4;cursor:pointer;transition:background .15s ease,color .15s ease,border-color .15s ease}
.rack-chip-del:hover{background:var(--c-error);border-color:var(--c-error);color:#fff}
/* 刪除表單剛好接在版本頁腳前面時，分隔線算刪除表單的（版本頁腳自己的 border-top 收掉），
   這樣「刪除在上、版本在下」只隔一條線；版本仍然貼底。 */
.rack-chip-actions+.rack-chip-version{padding-top:2px;border-top:0}
/* 加號晶片：淡藍細框 ＋ 留白面板 ＋ 一顆看得見的加號，意思是「這裡可以再長一個插槽出來」。
   外框那層是整片 --rack 底色（見上面「為什麼要兩層」），所以面板不能寫
   transparent —— 透明等於把 1.5px 的框放大成一整張深藍卡，加號（同色系）跟著消失。 */
.rack-chip-add{--rack:color-mix(in srgb,var(--c-info) 38%,var(--c-base-300));--rack-strong:var(--c-info-strong);text-decoration:none}
.rack-chip-add .rack-chip-face{justify-content:center;gap:2px;background:var(--c-base-100)}
.rack-chip-plus{display:flex;align-items:center;justify-content:center;width:44px;height:44px;border-radius:11px;border:1px dashed color-mix(in srgb,var(--c-info) 55%,transparent);background:var(--c-info-soft);color:var(--c-info-strong);font-size:26px;font-weight:300;line-height:1}
`;

/**
 * 跳出視窗（目前用在骨架頁的「已經是最新」）。
 *
 * 用原生 `<dialog>` ＋ `showModal()`：ESC 關得掉、焦點鎖在裡面、背景自動變暗、
 * 關閉後回到原本的位置 —— 這些都交給瀏覽器，不必自己畫遮罩或管 Tab 順序。
 * 這裡只補外觀：`<dialog>` 的預設 border／padding／背景，以及遮罩的顏色。
 * 標題、內文、按鈕沿用站上的工具類別（`text-base font-semibold`、`btn btn-primary`）。
 *
 * **置中要自己寫**：`presetWind4()` 的 preflight 會給 `*`／`::before`／`::after`／
 * `::backdrop` 補上 `margin:0`，把 `<dialog>` 原生的 `margin:auto` 蓋掉 —— modal 就
 * 從置中變成黏在畫面左上角。所以這裡明寫 `position:fixed` ＋ `inset:0` ＋
 * `margin:auto`（水平＋垂直都置中），再配 `height:fit-content` 讓對話框貼著內容高
 * （四邊都是 0 而高度 auto 會被拉成滿版）。
 */
const DIALOG_CSS = `
.ui-dialog{position:fixed;inset:0;margin:auto;height:fit-content;max-height:calc(100vh - 2rem);border:0;padding:0;background:transparent;width:min(28rem,calc(100vw - 2rem));color:var(--c-base-content)}
.ui-dialog::backdrop{background:rgb(15 23 42 / .45)}
.ui-dialog-card{max-height:80vh;overflow:auto;border-radius:12px;background:var(--c-base-100);padding:22px;box-shadow:0 24px 60px -24px rgb(15 23 42 / .5)}
/* 插槽的模型測試（決策四步、AI 三步）要放步驟＋結果，比一般「知道了」視窗寬一點。 */
.ui-dialog-wide{width:min(38rem,calc(100vw - 2rem))}
/* 插槽清單（v2.11.3 起對話框裡是晶片）：132px 的晶片一列要放四顆，
   4×132＋3×10＝558px；扣掉 22px×2 的內距與 ~15px 的捲軸，44rem（704px）才夠。
   38rem 會變成三顆一列，12 顆平台插槽要四列。 */
.ui-dialog-rack{width:min(44rem,calc(100vw - 2rem))}
/* 測試中的轉圈：CSS 畫，不用圖檔或 GIF（少一個請求，顏色跟著主題走）。
   prefers-reduced-motion 只是放慢、不轉太快，不是停掉 —— 它同時代表「還在跑」。 */
@keyframes slot-test-spin{to{transform:rotate(360deg)}}
.slot-test-spin{display:inline-block;flex-shrink:0;width:1rem;height:1rem;border-radius:9999px;border:2px solid var(--c-base-300);border-top-color:var(--c-primary);animation:slot-test-spin .8s linear infinite}
.slot-test-spin-sm{width:.75rem;height:.75rem;border-width:2px}
@media (prefers-reduced-motion:reduce){.slot-test-spin{animation-duration:2.4s}}
/* 跑完的步驟把結果那一行染成綠／紅：一眼看得出哪一步失敗，不必重讀文字。 */
.slot-test-step[data-state="ok"] [data-note]{color:var(--c-success-strong)}
.slot-test-step[data-state="error"] [data-note]{color:var(--c-error-strong)}
`;

/**
 * 滑鼠移過去的說明氣泡（`views/model-test.ts` 的 `mt-tip`／`mt-tip-box`）。
 *
 * 為什麼自己畫、不用 `<span title="…">`：原生提示是瀏覽器畫的 —— 要停一秒才出來、
 * 只能一行（長句會被截掉）、字級與顏色不受主題控制，深色模式下常常看不清楚。
 * 而模型畫像上一排圖示（Σ、燈泡、大括號、扳手…）光看形狀分不出哪一項能力，
 * 使用者移過去就是要**立刻**知道「這顆圖示是什麼、怎麼量的」，所以自己畫一個
 * 兩三行的氣泡（標題／說明／小字），滑鼠一移上去就出現。
 *
 * 幾個刻意的決定：
 * - **純 CSS**：`:hover` 顯示，沒有 JavaScript，也沒有 Alpine 狀態要同步 ——
 *   卡片是伺服器畫的，JS 重畫只會多一份要維護的東西。
 * - **不佔版面**：`position:absolute`，氣泡浮在卡片上、不把下面的圖示推走。
 * - **顏色只走 `--c-*`**：底是 `base-content`、字是 `base-100`，淺色是深底白字、
 *   深色是亮底深字，兩種主題都夠對比，不必寫 `dark:`。
 * - **貼邊的那幾顆往內收**：氣泡比圖示寬（最大 15rem），置中對齊時第一顆會凸出
 *   左邊、最後一顆會凸出右邊（多一條橫向捲軸）。所以 `:first-child` 靠左對齊、
 *   `:last-child` 靠右對齊，其餘置中 —— 一條規則解掉，不必在每一格算位置。
 * - **`pointer-events:none`**：氣泡浮起來以後不可以蓋住滑鼠，否則滑過旁邊的圖示時
 *   會變成「氣泡擋住、提示消失」的閃爍。
 * - **`z-index:60`，要壓過兩側抽屜**：左選單與右對話是 `fixed z-50`（見 `SHELL_CSS`），
 *   而畫像卡片在窄螢幕上會貼到選單邊緣 —— 氣泡只寫 `z-40` 時，靠左那幾顆圖示的
 *   氣泡會**被選單蓋掉一半**（實測：第一張卡的「邏輯」提示被左選單切掉左邊）。提示
 *   是暫時的浮層，壓在抽屜上面才讀得到；`pointer-events:none` 讓它不會去擋選單。
 * - 觸控裝置沒有 hover：字仍然在 `aria-label` 裡（同一段話），讀螢幕聽得到。
 */
const HINT_CSS = `
.mt-tip{position:relative}
.mt-tip-box{position:absolute;z-index:60;bottom:calc(100% + .4rem);left:50%;translate:-50% 0;display:none;width:max-content;max-width:min(15rem,72vw);padding:.4rem .55rem;border-radius:8px;background:var(--c-base-content);color:var(--c-base-100);box-shadow:0 14px 28px -18px rgb(0 0 0 / .6);font-size:11px;line-height:1.5;text-align:left;white-space:normal;pointer-events:none}
.mt-tip:hover>.mt-tip-box{display:block}
.mt-tip:first-child>.mt-tip-box{left:0;translate:0 0}
.mt-tip:last-child>.mt-tip-box{left:auto;right:0;translate:0 0}
.mt-tip-title{display:block;font-weight:600}
.mt-tip-body{display:block;opacity:.82}
.mt-tip-foot{display:block;margin-top:.15rem;opacity:.62}
`;

/**
 * 可以點的模型畫像卡片（`views/model-test.ts` 的 `mt-pick`）。
 *
 * 點一張卡＝把「這一組端點＋模型名」填回上面的表單，不必手抄端點與模型名。它是
 * **一張卡整個可點**，所以三件事要一起給：
 * - `cursor:pointer` 與 hover 的邊框：不然它看起來跟旁邊的卡一樣，沒有人會去點。
 * - `:focus-visible` 的圈：卡片是 `role="button" tabindex="0"`，只用鍵盤的人要看得
 *   出現在焦點在哪一顆（沒有這條，Tab 過去完全沒有視覺回饋）。
 * - `.mt-picked`（填進去的那一張）：填完之後捲回上面，回來時要能一眼看出「剛才是
 *   按了哪一顆」—— 同一個端點常有好幾顆，填錯一顆只看欄位是分不出來的。
 *
 * 選 `.mt-pick.mt-picked` 這種雙 class 寫法：`border-color` 也是 utility
 * （`border-base-300`）在管，單一 class 的規則會**被 utilities 蓋掉**（preflights 在
 * utilities 前面），雙 class 的優先度才壓得過去。
 */
const PICK_CSS = `
.mt-pick{cursor:pointer;transition:border-color .12s,box-shadow .12s}
.mt-pick:hover{border-color:var(--c-primary)}
.mt-pick:focus-visible{outline:2px solid var(--c-primary);outline-offset:2px}
.mt-pick.mt-picked{border-color:var(--c-primary);box-shadow:0 0 0 1px var(--c-primary)}
`;

/**
 * 兩側抽屜（左選單／右對話）的開關狀態。
 *
 * **兩邊用同一套規則**：寬度夠時「固定張開、當成版面的一欄」，不夠時才變成可以滑出來的
 * 浮動抽屜。左選單的門檻是 `lg`（64rem），右對話是 `xl`（80rem）—— 右邊要的寬度比左邊多
 * （左 15rem ＋ 右 20rem ＋ 內容），1024px 的螢幕兩邊都固定會只剩 464px 可以看表格。
 *
 * **不要用 `translate-x-full` ＋ `:class="… translate-x-0"` 這組工具類**：Alpine 的
 * `:class` 只會「加」class，不會移除寫死在 `class` 上的那個，於是 `translate-x-0` 與
 * `translate-x-full` 同時存在；誰贏取決於 UnoCSS 的**產出順序**（不是書寫順序）。
 * 實測 `.translate-x-full` 排在 `.translate-x-0` 後面，所以永遠是「關」的那個贏 ——
 * 抽屜滑不進來，只看到 `lg:pr-[22rem]` 讓出來的一塊空白。症狀：點了「💬 對話」右邊
 * 出現一條空白的直欄。
 *
 * 這裡改成「同一個 class 的兩個狀態」：`.is-open` 多一個 class，特異性 0-2-0，
 * 無論 UnoCSS 怎麼排序都一定蓋得過 0-1-0 的基底規則。
 *
 * **底色也是這裡的事**：面板原本是 shortcut 上的 `bg-base-100`（純白／純深底）
 * ＋ `shadow-xl`，蓋在頁面上像一塊硬紙板。現在改成半透明底 ＋ `backdrop-filter`
 * 模糊，看起來是「一片霧面玻璃貼在內容上」，頁面的東西會淡淡透過來。
 * 底色寫在 CSS 而不是 shortcut，因為工具類（0-1-0）和 preflight（0-1-0）
 * 同特異性時誰贏是看產出順序 —— 這種「改了卻沒效果」的坑不要再踩一次。
 */
const SHELL_CSS = `
.shell-chat{translate:100% 0;transition:translate .2s;background:var(--c-shell-bg);box-shadow:var(--c-shell-shadow);backdrop-filter:blur(16px) saturate(1.15);-webkit-backdrop-filter:blur(16px) saturate(1.15)}
.shell-chat.is-open{translate:0 0}
/* 寬度夠（xl＝80rem）時，對話面板跟左選單一樣「固定張開、當成版面的一欄」：
   面板 translate 歸零，內容區用 .shell-main 讓出同樣的 20rem（＝面板的 w-80）。
   浮動模式那兩顆按鈕這時候要收起來 ——「💬 對話」與面板的 ✕ 都是改 Alpine 的 chatOpen，
   面板既然被 media query 鎖在 0 0，按了不會有反應，留著只會讓人以為壞掉。
   為什麼門檻選 xl 不是 lg：lg（1024px）上左 15rem ＋ 右 20rem 只剩 464px 給內容，
   表格會擠成一團；1280px（xl）剛好還有 720px。
   為什麼要 body 前綴：btn 是 shortcut（0-1-0，在 utilities 層），preflight 同特異性的
   規則排在它前面會被蓋掉 →「display:none 寫了卻沒效果」。加一個 body 變 0-1-1，跟排序無關。 */
@media (min-width:80rem){
  .shell-chat{translate:0 0}
  .shell-main{padding-right:20rem}
  body .shell-chat-toggle,body .shell-chat-close{display:none}
}
/* 沒有 backdrop-filter 的瀏覽器（半透明底會讓字浮在頁面內容上）就退回不透明底。 */
@supports not ((backdrop-filter:blur(1px)) or (-webkit-backdrop-filter:blur(1px))){.shell-chat{background:var(--c-base-100)}}
/* 對話氣泡與輸入框：不用固體底色，改成「內容色的 6%」淡淡一層。
   深色模式尤其需要 —— base-200 在那裡是頁面底色（#0b0f14），畫在淺色面板上
   會變成兩塊黑洞；6% 白霧在淺色／深色都只差一點點。 */
.shell-chat .chat-bubble,.shell-chat .textarea{background:color-mix(in srgb,var(--c-base-content) 6%,transparent)}
/* 自己的訊息跟其他氣泡用同一種做法：半透明的藍（primary 的 16%），不是實心 primary-solid。
   實心 #2563eb 在霧面面板上是一整塊深藍，跟旁邊 6% 的灰氣泡比起來重得不均勻；半透明
   會讓面板底色透上來，淺色／深色都自己變淡，不用為了主題各挑一個藍。
   字用 primary-strong：淺色 #1d4ed8、深色 #93c5fd，兩種底上都夠清楚。
   這一條寫在 shell-chat 外面：管理頁的「試聊」面板也用同一個 class。 */
.chat-bubble-self{background:color-mix(in srgb,var(--c-primary) 16%,transparent);color:var(--c-primary-strong)}
/* 助手還沒吐出第一個字時的「正在思考」指示：三個點輪流呼吸 ＋ 一行小字。
   為什麼要有：模型在思考階段（Qwen3 的 reasoning_content）不會有任何 content，實測
   首字要 9 至 20 秒才到（見 .run/probe-ttft.ts），這段時間若只留一個空氣泡，看起來就是壞掉。
   用 CSS 動畫而不是圖檔或 SVG：少一個請求，顏色走 currentColor 自己跟主題走。 */
.chat-typing{display:inline-flex;align-items:center;gap:.28rem;color:color-mix(in srgb,var(--c-base-content) 45%,transparent);font-size:.6875rem;line-height:1}
.chat-typing i{display:block;width:.375rem;height:.375rem;border-radius:9999px;background:currentColor;animation:chat-typing-bounce 1.2s ease-in-out infinite}
.chat-typing i:nth-child(2){animation-delay:.15s}
.chat-typing i:nth-child(3){animation-delay:.3s}
.chat-typing span{margin-left:.35rem}
@keyframes chat-typing-bounce{0%,80%,100%{opacity:.25;transform:translateY(0)}40%{opacity:1;transform:translateY(-.15rem)}}
@media (prefers-reduced-motion:reduce){.chat-typing i{animation:none;opacity:.5}}
/* 助手回覆的 Markdown（v2.11.7）：模型吐的是 **粗體**、清單、表格、程式碼圍籬，
   以前整段用 x-text 原樣印，使用者看到的是滿畫面的星號與 |---|。標籤由前端的
   chatMarkdown()（views/chat-markdown.ts）組出來，樣式只能寫在這裡 —— x-html
   產生的 class 不在原始 HTML 裡，UnoCSS 掃不到（跟 .chat-bubble 同一個理由）。
   字級刻意比內文小一級：右側面板只有 20rem，標題比頁面標題還大就本末倒置了。 */
.chat-md{overflow-wrap:anywhere}
.chat-md>*:first-child{margin-top:0}
.chat-md>*:last-child{margin-bottom:0}
.chat-md p{margin:.4rem 0}
.chat-md h3,.chat-md h4,.chat-md h5,.chat-md h6{margin:.7rem 0 .3rem;font-weight:600;line-height:1.35}
.chat-md h3{font-size:.95rem}
.chat-md h4{font-size:.9rem}
.chat-md h5,.chat-md h6{font-size:.85rem}
.chat-md ul,.chat-md ol{margin:.35rem 0;padding-left:1.15rem}
.chat-md ul{list-style:disc}
.chat-md ol{list-style:decimal}
.chat-md li{margin:.1rem 0}
.chat-md li::marker{color:color-mix(in srgb,var(--c-base-content) 45%,transparent)}
.chat-md code{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:.82em;padding:.05rem .25rem;border-radius:.25rem;background:color-mix(in srgb,var(--c-base-content) 10%,transparent)}
.chat-md pre{margin:.5rem 0;padding:.55rem .65rem;border-radius:.5rem;overflow-x:auto;background:color-mix(in srgb,var(--c-base-content) 8%,transparent);font-size:.72rem;line-height:1.5}
.chat-md pre code{padding:0;background:none;font-size:inherit}
.chat-md blockquote{margin:.45rem 0;padding-left:.6rem;border-left:2px solid color-mix(in srgb,var(--c-base-content) 25%,transparent);color:color-mix(in srgb,var(--c-base-content) 70%,transparent)}
.chat-md hr{margin:.7rem 0;border:0;border-top:1px solid color-mix(in srgb,var(--c-base-content) 15%,transparent)}
.chat-md a{color:var(--c-primary-strong);text-decoration:underline;text-underline-offset:2px}
.chat-md del{opacity:.65}
/* 表格：全站 table th/td 是 .75rem/1rem 的大內距（TABLE_CSS），在 20rem 的面板裡
   一列就吃掉半個畫面。這裡改小，白名單式的 nowrap 也拿掉（模型給的欄位名很長）。 */
.chat-md table{width:100%;margin:.5rem 0;font-size:.72rem}
.chat-md table th,.chat-md table td{padding:.25rem .4rem;border-bottom:1px solid color-mix(in srgb,var(--c-base-content) 12%,transparent);vertical-align:top;white-space:normal}
.chat-md table th{font-size:.7rem;font-weight:600;color:color-mix(in srgb,var(--c-base-content) 75%,transparent)}
.chat-md-tablewrap{max-width:100%;overflow-x:auto}
.shell-sidebar{translate:-100% 0;transition:translate .2s}
.shell-sidebar.is-open{translate:0 0}
@media (min-width:64rem){.shell-sidebar{translate:0 0}}
`;

const config: UserConfig = {
  presets: [presetWind4()],
  theme: {
    colors: {
      page: "var(--c-page)",
      "base-100": "var(--c-base-100)",
      "base-200": "var(--c-base-200)",
      "base-300": "var(--c-base-300)",
      "base-content": "var(--c-base-content)",
      hover: "var(--c-hover)",
      primary: "var(--c-primary)",
      "primary-content": "var(--c-primary-content)",
      "primary-solid": "var(--c-primary-solid)",
      "primary-solid-hover": "var(--c-primary-solid-hover)",
      "primary-soft": "var(--c-primary-soft)",
      "primary-strong": "var(--c-primary-strong)",
      champion: "var(--c-champion)",
      "champion-soft": "var(--c-champion-soft)",
      "champion-strong": "var(--c-champion-strong)",
      success: "var(--c-success)",
      warning: "var(--c-warning)",
      error: "var(--c-error)",
      neutral: "var(--c-neutral)",
      info: "var(--c-info)",
      "error-solid": "var(--c-error-solid)",
      "error-solid-hover": "var(--c-error-solid-hover)",
      "success-soft": "var(--c-success-soft)",
      "success-strong": "var(--c-success-strong)",
      "success-bg": "var(--c-success-bg)",
      "warning-soft": "var(--c-warning-soft)",
      "warning-strong": "var(--c-warning-strong)",
      "warning-bg": "var(--c-warning-bg)",
      "info-soft": "var(--c-info-soft)",
      "info-strong": "var(--c-info-strong)",
      "info-bg": "var(--c-info-bg)",
      "error-soft": "var(--c-error-soft)",
      "error-strong": "var(--c-error-strong)",
      "error-bg": "var(--c-error-bg)",
      "neutral-soft": "var(--c-neutral-soft)",
      "neutral-strong": "var(--c-neutral-strong)",
    },
  },
  shortcuts: [
    // ---- button ----
    [
      "btn",
      "inline-flex items-center justify-center gap-1.5 rounded-lg border border-transparent px-3 py-2 text-sm font-medium cursor-pointer transition-colors select-none disabled:opacity-40 disabled:cursor-not-allowed",
    ],
    ["btn-primary", "bg-primary-solid text-primary-content hover:bg-primary-solid-hover"],
    ["btn-error", "bg-error-solid text-white hover:bg-error-solid-hover"],
    ["btn-ghost", "bg-transparent hover:bg-hover"],
    ["btn-outline", "border-base-300 bg-transparent hover:bg-hover"],
    ["btn-sm", "px-2.5 py-1.5 text-xs"],
    ["btn-xs", "px-2 py-1 text-[11px]"],
    // ---- card ----
    ["card", "rounded-xl bg-base-100"],
    ["card-body", "p-5"],
    // ---- badge ----
    ["badge", "inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium"],
    ["badge-sm", "px-2 py-0 text-[11px]"],
    ["badge-xs", "px-1.5 py-0 text-[10px]"],
    ["badge-success", "bg-success-soft text-success-strong"],
    ["badge-warning", "bg-warning-soft text-warning-strong"],
    // 藍＝有新版可更新（平台規劃書 §5.1）：只加註，不覆蓋插槽狀態色。
    ["badge-info", "bg-info-soft text-info-strong"],
    ["badge-error", "bg-error-soft text-error-strong"],
    ["badge-neutral", "bg-neutral-soft text-neutral-strong"],
    ["badge-primary", "bg-primary-soft text-primary-strong"],
    // 冠軍用的紫：跟「適合（綠）／普通（黃）／不適用（紅）」分得開，也不是藍色（那是有新版）。
    ["badge-champion", "bg-champion-soft text-champion-strong"],
    ["badge-outline", "border border-base-300 text-base-content/70"],
    ["badge-ghost", "bg-base-200 text-base-content/70"],
    // ---- table ----
    ["table", "w-full text-left text-sm"],
    // ---- alert ----
    ["alert", "flex items-start gap-2 rounded-lg px-4 py-3 text-sm"],
    ["alert-error", "bg-error-bg text-error-strong"],
    ["alert-success", "bg-success-bg text-success-strong"],
    ["alert-warning", "bg-warning-bg text-warning-strong"],
    ["alert-info", "bg-info-bg text-info-strong"],
    // ---- link ----
    // 顏色**不要**寫成 `link-primary`：UnoCSS 的 preset 有比對 `link-*` 的動態規則，
    // 會把這個名字吃掉，shortcut 展開的結果完全不會出現在產出的 CSS 裡（實測
    // `link-primary`、`link-strong` 都產不出規則，`link` 本身正常）。寫 `link text-primary`。
    ["link", "cursor-pointer underline-offset-2 hover:underline"],
    // ---- form controls ----
    ["input", "w-full rounded-lg border border-base-300 bg-base-100 px-3 py-2 text-sm outline-none focus:border-primary"],
    ["input-bordered", ""],
    ["input-sm", "px-2.5 py-1.5 text-xs"],
    ["select", "w-full rounded-lg border border-base-300 bg-base-100 px-3 py-2 text-sm outline-none focus:border-primary"],
    ["select-bordered", ""],
    ["select-sm", "px-2.5 py-1.5 text-xs"],
    ["textarea", "w-full rounded-lg border border-base-300 bg-base-100 px-3 py-2 text-sm outline-none focus:border-primary"],
    ["textarea-bordered", ""],
    ["textarea-sm", "px-2.5 py-1.5 text-xs"],
    ["checkbox", "h-4 w-4 rounded border-base-300 accent-blue-600"],
    ["checkbox-sm", "h-3.5 w-3.5"],
    ["checkbox-primary", "accent-blue-600"],
    // 三選一的單選鈕（開發者政策）。跟 checkbox 同一組尺寸。
    ["radio", "h-4 w-4 rounded-full border-base-300 accent-blue-600"],
    ["radio-sm", "h-3.5 w-3.5"],
    ["file-input", "block w-full text-xs"],
    // `file-input-bordered`／`file-input-sm` **展開不出任何 CSS**：`file-` 開頭的名字
    // 會被 presetWind4 的 `file:` 變體機制接走（`file-input` 自己產出的是
    // `.file-input::file-selector-button{…}`，樣式只到「選擇檔案」那顆按鈕），
    // 而 `file-input-bordered` 連 matched 都是 0（實測）。所以它們從一開始就是
    // 寫了沒效果的字 —— 明確定義成空別名，讓 `EMPTY_SHORTCUT_ALIASES` 自動算到，
    // 「class 有沒有真的產生規則」那支測試才不會為了這幾個名字一直誤報。
    // 要真的給檔案欄位加框，得改名字（不要以 `file-` 開頭）或直接寫 utilities。
    ["file-input-bordered", ""],
    ["file-input-sm", ""],
    ["progress", "h-2 w-full overflow-hidden rounded-full accent-blue-600"],
    ["progress-primary", "accent-blue-600"],
    ["progress-warning", "accent-amber-500"],
    ["progress-error", "accent-red-600"],
    ["label", "block"],
    ["label-text", "block text-xs font-medium text-base-content/70"],
    // 只給大小與斷行，顏色留給呼叫端（`label-text-alt text-base-content/50`）：
    // 兩邊都寫 `color` 的話，誰贏取決於產生順序，不是 class 的書寫順序。
    ["label-text-alt", "block text-xs"],
    ["form-control", "block space-y-1"],
    // ---- shell（左側選單 / 右側對話） ----
    ["shell-sidebar", "fixed inset-y-0 left-0 z-50 w-60 overflow-y-auto border-r border-base-300 bg-base-100 p-3"],
    // 底色、陰影與磨砂效果在 `SHELL_CSS`（見那裡的理由），這裡只管尺寸與排版。
    ["shell-chat", "fixed inset-y-0 right-0 z-50 flex w-80 max-w-full flex-col border-l border-base-300"],
    ["nav-link", "block rounded-lg px-3 py-2 text-sm font-medium text-base-content/70 hover:bg-hover"],
    ["nav-link-active", "block rounded-lg px-3 py-2 text-sm font-medium bg-primary-solid text-primary-content"],
  ],
  // Alpine 動態切換的 class 不在 HTML 字面中，需明確保留。
  // （抽屜的開／關走 `SHELL_CSS` 的 `.is-open`；固定張開時的留白走 `.shell-main`，
  // 　都不需要 pr-[22rem] 這類工具類 —— 那兩個 safelist 條目已經移除。）
  safelist: [
    "hidden",
    "block",
  ],
  preflights: [
    { getCSS: () => THEME_CSS },
    { getCSS: () => RESET_CSS },
    { getCSS: () => TABLE_CSS },
    { getCSS: () => ROBOT_CSS },
    { getCSS: () => SETUP_CSS },
    { getCSS: () => RACK_CSS },
    { getCSS: () => SKELETON_CSS },
    { getCSS: () => DIALOG_CSS },
    { getCSS: () => HINT_CSS },
    { getCSS: () => PICK_CSS },
    { getCSS: () => SHELL_CSS },
  ],
};

/**
 * 展開成空字串的 shortcut：寫在 markup 裡**不會產生任何 CSS**。
 *
 * 這幾個（`input-bordered`、`select-bordered`…）是從 DaisyUI 的寫法沿用下來的
 * 別名 —— 真正的造型在同組的 `input`／`select`／`textarea`。留著它們是為了讓
 * 舊 markup 不必改，但它們**什麼都不做**，所以「class 有沒有真的產生規則」
 * 這種檢查要把它們排除，否則會一直誤報。
 *
 * 由 `config.shortcuts` **算出來**而不是手抄一份名單：手抄的名單遲早會漏掉新增的
 * 空別名，而那時測試的失敗訊息會指向一個其實沒問題的 class。
 */
export const EMPTY_SHORTCUT_ALIASES: ReadonlySet<string> = new Set(
  ((config.shortcuts ?? []) as unknown as Array<[string, string]>)
    .filter((entry) => Array.isArray(entry) && entry.length >= 2 && String(entry[1]).trim() === "")
    .map((entry) => String(entry[0])),
);

let generatorPromise: ReturnType<typeof createGenerator> | null = null;
function generator() {
  if (!generatorPromise) generatorPromise = createGenerator(config);
  return generatorPromise;
}

const cache = new Map<string, string>();
const CACHE_LIMIT = 100;

function fingerprint(html: string): string {
  let hash = 0;
  for (let index = 0; index < html.length; index += 1) {
    hash = (hash * 31 + html.charCodeAt(index)) | 0;
  }
  return `${html.length}:${hash}`;
}

/** 掃描 HTML 內的 class，回傳這次回應需要的 CSS。 */
export async function unoCssFor(html: string): Promise<string> {
  const key = fingerprint(html);
  const cached = cache.get(key);
  if (cached) return cached;

  const uno = await generator();
  const { css } = await uno.generate(html, { preflights: true });

  if (cache.size >= CACHE_LIMIT) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, css);
  return css;
}
