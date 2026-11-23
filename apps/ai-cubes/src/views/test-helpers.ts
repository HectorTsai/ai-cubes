/**
 * 測試用：把 `<script type="application/json" id="page-model">` 拿掉。
 *
 * 為什麼需要：頁面資料（`PageModel`）是**內嵌在 HTML 裡的 JSON**，它的 `facts` 是
 * 寫給助手看的中文句子，難免會用到畫面上也有的字（「已安裝」「下載並安裝」…）。
 * 那些字出現在 JSON 裡不算「畫面上寫了」，但 `expect(html).not.toContain(...)`
 * 分不出來 —— 於是明明畫面正確，測試卻紅了（實際踩過：市集已安裝判定、骨架晶片、
 * 系統設定分頁）。
 *
 * 規則：**正向斷言**（畫面上應該出現某個字）直接對整份 HTML 做沒問題；
 * **負向斷言**（畫面上不該出現某個字）一律先過這一支。不要為了讓測試過而改文案 ——
 * 那會讓「助手看得到的資料」被測試牽著走。
 */
export function visibleHtml(html: string): string {
  return html.replace(
    /<script type="application\/json" id="page-model">[\s\S]*?<\/script>/g,
    "",
  );
}
