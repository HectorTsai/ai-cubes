/**
 * 把「這一頁的清單」變成助手看得到的事實（`pageModel.facts`）。
 *
 * 為什麼需要這支：頁面的 HTML 是用資料直接產生的，`pageModel` 卻是另外手寫的摘要。
 * v1.33～v1.35 只寫「這一頁在做什麼、按鈕怎麼看」，於是「支援哪些資料庫」「有哪些
 * Cube 版本」這類問題，助手一律回「頁面資料沒有提到」（2026-11-23 實測，市集頁）。
 * 規則：**同一批資料餵畫面，也要餵 facts**，而且一條放不下要自動分段。
 *
 * 限制（`pageModelSchema` 與 kernel）：單條 ≤300 字、最多 24 條、整份 2000 字後截斷。
 * 所以這裡預設一條 300 字就換行成「（續）」，讓重要的事實排在前面不會被截掉。
 */

/** 單條事實的硬上限（`pageModelSchema.facts` 每一條 300 字）。 */
const FACT_MAX_CHARS = 300;

/** 打包時留 1 個字給結尾的「。」，不然剛好 300 字會被判不合格。 */
const FACT_BUDGET = FACT_MAX_CHARS - 1;

/**
 * 一個清單變成 1～N 條事實。
 *
 * @param label 事實開頭的描述，例如「資源庫裡的版本」。
 * @param items 清單本身，通常直接來自畫面的同一批資料（不要另外手打）。
 * @returns 每條都 ≤300 字；空清單回一句「目前沒有資料」而不是空字串（空的會被濾掉）。
 */
export function listFacts(label: string, items: string[]): string[] {
  if (items.length === 0) return [`${label}：目前沒有資料。`];

  const header = `${label}（共 ${items.length} 筆）：`;
  const continued = `${label}（續）：`;
  const facts: string[] = [];
  let current = header;
  let started = false;

  for (const raw of items) {
    const item = raw.trim();
    if (!item) continue;
    const addition = started ? `、${item}` : item;
    if (started && current.length + addition.length > FACT_BUDGET) {
      facts.push(current);
      current = `${continued}${item}`;
      continue;
    }
    current += addition;
    started = true;
  }
  facts.push(current);
  return facts.map((fact) => {
    const withStop = fact.endsWith("。") ? fact : `${fact}。`;
    if (withStop.length <= FACT_MAX_CHARS) return withStop;
    // 單一項目本身就超過上限（例如超長的 id）：硬切，否則整份 `pageModel` 會被
    // schema 判不合格，`/app/chat` 直接 400 —— 助手看不到資料比少一段嚴重。
    return `${fact.slice(0, FACT_MAX_CHARS - 1)}…`;
  });
}
