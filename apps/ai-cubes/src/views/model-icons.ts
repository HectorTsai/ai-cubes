/**
 * 模型畫像卡片上的小圖示（內嵌 SVG）。
 *
 * ## 為什麼是內嵌 SVG，不是 emoji 也不是圖檔
 *
 * - **emoji**：同一排 emoji 在不同系統上大小、基線、顏色都不一樣，而且吃掉一個
 *   字寬的行高；畫像卡片要塞十幾個圖示，排起來會歪。
 * - **圖檔**：每個圖示要多一次請求（或一份 sprite），而且顏色寫死在檔案裡 ——
 *   這一頁的顏色代表狀態（綠＝會、黃＝部分、紅＝不會），換主題（淺色／深色）時
 *   要跟著 `--c-*` 走，圖檔做不到。
 * - **內嵌 SVG**：`stroke="currentColor"` 直接吃外層的 `text-success` 等 class，
 *   換主題不必改圖；跟著 HTML 一起送到瀏覽器，沒有額外請求。
 *
 * 圖示只負責「是哪一項能力」，狀態由外層的顏色（與 `data-state`）表達 ——
 * 同一個圖示在綠／黃／紅三種底色上都是同一個形狀。
 *
 * @module
 */

/** 24×24 的線條路徑（`fill="none"`，只描邊）。 */
const PATHS: Record<string, string> = {
  // ---- 語言能力（進階測試／代理測試量的那幾項） ----
  // Σ：多步算術。
  math: '<path d="M17.5 5H7l5 7-5 7h10.5" />',
  // 燈泡：推理／邏輯題。
  logic:
    '<path d="M9 17.5h6M10 20.5h4M12 3.5a6 6 0 0 0-3.4 10.9c.6.4.9 1 .9 1.6v1.5h5V16c0-.6.3-1.2.9-1.6A6 6 0 0 0 12 3.5z" />',
  // 清單＋勾：只輸出小寫、只輸出指定格式。
  instruction:
    '<path d="M4 6.5h9M4 12h9M4 17.5h5" /><path d="M14.5 13.5l2.3 2.3 4.2-4.6" />',
  // 大括號：只輸出 JSON。
  format: '<path d="M9.5 4c-2 0-2 4-2 8s0 8 2 8M14.5 4c2 0 2 4 2 8s0 8-2 8" />',
  // 打開的書：中文常識問答。
  knowledge:
    '<path d="M12 6.5C10 4.8 7 4.3 4 5v12.5c3-.7 6-.2 8 1.5 2-1.7 5-2.2 8-1.5V5c-3-.7-6-.2-8 1.5z" /><path d="M12 6.5v13" />',
  // 扳手：工具呼叫。
  tools:
    '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.8-3.8a6 6 0 0 1-7.9 7.9l-6.9 6.9a2.1 2.1 0 0 1-3-3l6.9-6.9a6 6 0 0 1 7.9-7.9l-3.8 3.8z" />',
  // </>：產生的程式碼真的跑起來。
  code: '<path d="M9 7l-5 5 5 5M15 7l5 5-5 5" />',
  // 筆：照資料點畫折線圖。
  draw:
    '<path d="M12 20.5h8.5" /><path d="M16.6 3.6a2.1 2.1 0 0 1 3 3L7 19.2l-4 1 1-4z" />',
  // 眼睛：數圖片裡的圓形（端點不收圖就是不會）。
  vision:
    '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" /><circle cx="12" cy="12" r="3" />',
  // ---- 模態與專用能力 ----
  // 相框＋山：文字生圖。
  image:
    '<rect x="3" y="5" width="18" height="14" rx="2" /><path d="M3 16l5-5 4 4 3-3 6 6" /><circle cx="8" cy="9.5" r="1.2" />',
  // A + 文＋箭頭：中英日互翻。
  translation:
    '<path d="M4 5.5h8M8 5.5v1.8c0 4-2 7-5 9" /><path d="M4.5 9.5h6" /><path d="M13 19.5l4.5-10 4.5 10M15 16h5" />',
  // 三個點連成三角形：向量空間。
  embedding:
    '<circle cx="5" cy="18" r="1.6" /><circle cx="12" cy="6" r="1.6" /><circle cx="19" cy="18" r="1.6" /><path d="M5 18l7-12 7 12" />',
  // 岔路：是非／選項／評分。
  decision: '<path d="M12 3.5v4M12 7.5l-7 7M12 7.5l7 7" /><path d="M5 14.5v5M19 14.5v5" />',
  // 盾牌＋勾：安全檢查。
  safety:
    '<path d="M12 3l7 3v6c0 4-3 7.2-7 9-4-1.8-7-5-7-9V6z" /><path d="M9 12l2 2 4-4" />',
  // 麥克風：語音轉文字。
  "audio-in":
    '<rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3" />',
  // 喇叭：文字轉語音。
  "audio-out":
    '<path d="M4 10v4h4l5 4V6L8 10z" /><path d="M16 9.5a4 4 0 0 1 0 5M19 6.5a8 8 0 0 1 0 11" />',
  // 播放鍵：影片理解。
  "video-in":
    '<rect x="3" y="5" width="18" height="14" rx="2" /><path d="M10 9.5l5.5 2.5-5.5 2.5z" />',
  // 攝影機：影片生成。
  "video-out":
    '<rect x="3" y="7" width="12" height="10" rx="2" /><path d="M15 11l6-3v8l-6-3z" />',
  // ---- 卡片上其他小圖示 ----
  // 星芒：會不會產生思考 token。
  thinking: '<path d="M12 3l1.9 5.6L19.5 10.5l-5.6 1.9L12 18l-1.9-5.6L4.5 10.5l5.6-1.9z" />',
  // 閃電：生成速度。
  speed: '<path d="M13 2.5L5 13.5h5l-1 8 8-11h-5z" />',
  // 時鐘：首字延遲。
  clock: '<circle cx="12" cy="12" r="8.5" /><path d="M12 7v5l3.5 2" />',
  // 獎盃：冠軍。
  trophy:
    '<path d="M8 4h8v5a4 4 0 0 1-8 0z" /><path d="M8 5.5H5v1.5a3 3 0 0 0 3 3M16 5.5h3v1.5a3 3 0 0 1-3 3" /><path d="M12 13v3M9 20.5h6M10 16h4v4.5h-4z" />',
  // 箭頭落進盤子：把這張卡片這組設定「填進上面表單」。
  pick:
    '<path d="M12 3.5v8.5" /><path d="M8.5 8.5L12 12l3.5-3.5" /><path d="M4.5 15v3.5a1.5 1.5 0 0 0 1.5 1.5h12a1.5 1.5 0 0 0 1.5-1.5V15" />',
};

/**
 * 這個 id 的路徑（能力目錄多一項而忘了畫圖示時，測試會擋下來）。
 *
 * 回傳的是 `<path>` 片段而不是整段 `<svg>`：呼叫端決定大小與顏色。
 */
export function modelIconPath(id: string): string | null {
  return PATHS[id] ?? null;
}

/** 有圖示的 id（給測試逐一驗證）。 */
export function modelIconIds(): string[] {
  return Object.keys(PATHS);
}

/**
 * 畫一個圖示。
 *
 * 不認得的 id 回空字串而不是丟錯：能力目錄可以由 Cube 帶來新的 id，畫不出圖示
 * 不該讓整頁爆掉（卡片上就是少一個小圖）。
 *
 * `stroke-width` 用 1.8：1.5 在 14px 上太細（小圖幾乎看不見），2 又會讓
 * 扳手／書這種細節糊在一起。
 */
export function modelIcon(id: string, className = "h-4 w-4"): string {
  const path = PATHS[id];
  if (!path) return "";
  return `<svg class="${className}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${path}</svg>`;
}
