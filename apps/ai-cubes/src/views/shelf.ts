/**
 * 「我的貨架」頁（`/shelf`）。
 *
 * 這一頁回答三個問題，順序就是畫面由上而下：
 *
 * 1. **我有哪些貨**：`data/shelf/index.json` 的四類商品（cube／slot／skill／assistant）。
 * 2. **怎麼進來的**：上傳 zip、官方基本貨種子、從上線市集下載 —— 只有這三條路。
 * 3. **能不能用／能不能賣**：狀態欄講「裝了沒」，授權欄講「出不出貨」（僅自用＝不出貨）。
 *
 * 綁定頁只列這一頁上的商品（`services/shelf-import.ts:shelfIds`），所以「貨架沒有
 * 的東西不能綁」不是一句提示，而是一個實際的過濾。
 */

import type { PageModel, SessionUser } from "@aicubes/shared";
import { confirmAttr, esc, flashBlock, layout, pageHeader, table } from "./layout";
import { listFacts } from "./page-facts";
import {
  SHELF_ORIGIN_LABEL,
  isRedistributable,
  type ShelfEntry,
  type ShelfKind,
} from "../services/shelf";
import { t } from "../i18n";

/** 畫面與統計的固定順序：Cube 在前（最常綁），再插槽、Skill、Assistant。 */
const KIND_ORDER: ShelfKind[] = ["cube", "slot", "skill", "assistant"];

const KIND_LABEL: Record<ShelfKind, string> = {
  cube: "Cube",
  slot: "插槽定義",
  skill: "Skill",
  assistant: "Assistant",
};

/** 商品的型別標籤（`db-cube` → `Database`）；未知型別原樣顯示。 */
function typeLabel(entry: ShelfEntry): string {
  if (entry.kind !== "cube") return t(KIND_LABEL[entry.kind]);
  const key = entry.type.replace(/-cube$/, "");
  const names: Record<string, string> = {
    ai: "AI",
    agent: "Agent",
    policy: "Policy",
    db: "Database",
    store: "Store",
    auth: "Auth",
    marketplace: "Marketplace",
    schedule: "Schedule",
    audit: "Audit",
    tool: "Tool",
  };
  return names[key] ?? entry.type;
}

function sizeKb(bytes: number): string {
  return `${(bytes / 1024).toFixed(1)} KB`;
}

function iconCell(entry: ShelfEntry): string {
  const src = `/assets/shelf-icons/${encodeURIComponent(entry.id)}.png`;
  return `<img src="${esc(src)}" alt="" class="h-8 w-8 shrink-0 rounded border border-base-300 bg-base-200 object-contain" onerror="this.style.visibility='hidden'">`;
}

/**
 * 我的貨架頁。
 *
 * `states` 是「貨架目前那一版裝到哪」：`installed` 有值＝資源庫已有同一版，
 * `null`＝沒裝（可以按「安裝」）。狀態只認**目前版本**，不認「裝過舊版」——
 * 否則刪掉新版之後畫面還會說已安裝。
 */
export function shelfPage(input: {
  user: SessionUser;
  entries: ShelfEntry[];
  states: Record<string, { installed: string | null }>;
  ok?: string | null;
  error?: string | null;
}): string {
  const { user, entries, states, ok, error } = input;

  const sorted = [...entries].sort((a, b) => {
    const kind = KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind);
    if (kind !== 0) return kind;
    return a.id.localeCompare(b.id);
  });

  const counts = new Map<ShelfKind, number>();
  for (const entry of sorted) counts.set(entry.kind, (counts.get(entry.kind) ?? 0) + 1);
  const shared = sorted.filter((entry) => isRedistributable(entry.entitlement)).length;

  const chips = KIND_ORDER.map(
    (kind) =>
      `<span class="badge badge-outline badge-sm">${esc(t(KIND_LABEL[kind]))} ${counts.get(kind) ?? 0}</span>`,
  ).join("");

  const rows = sorted.map((entry) => {
    const state = states[entry.id] ?? { installed: null };
    const sellable = isRedistributable(entry.entitlement);
    const installCell = state.installed
      ? `<span class="badge badge-success badge-sm">${esc(t("已安裝"))}</span>`
      : `<form method="post" action="/shelf/${encodeURIComponent(entry.id)}/install" class="inline">
           <button class="btn btn-outline btn-primary btn-xs" type="submit">${esc(t("安裝"))}</button>
         </form>`;
    return `<tr>
      <td>
        <div class="flex items-center gap-2">
          ${iconCell(entry)}
          <div class="min-w-0">
            <div class="truncate font-medium">${esc(entry.name)}</div>
            <div class="truncate font-mono text-[11px] text-base-content/50">${esc(entry.id)}</div>
            <div class="text-[11px] text-base-content/40">${esc((entry.origin && SHELF_ORIGIN_LABEL[entry.origin]) ?? t("來源未記錄"))}</div>
          </div>
        </div>
      </td>
      <td class="whitespace-nowrap text-xs">${esc(typeLabel(entry))}</td>
      <td class="whitespace-nowrap font-mono text-xs">v${esc(entry.version)}${
        entry.versions.length > 1
          ? `<span class="ml-1 text-base-content/40">${esc(t("（共"))} ${entry.versions.length} ${esc(t("版）"))}</span>`
          : ""
      }</td>
      <td class="whitespace-nowrap">
        ${
          sellable
            ? `<span class="badge badge-ghost badge-sm">${esc(t("可出貨"))}</span>`
            : `<span class="badge badge-warning badge-sm" title="${esc(t("含授權的商品只留在自己的貨架，下線看不到"))}">${esc(t("僅自用"))}</span>`
        }
      </td>
      <td class="whitespace-nowrap">${installCell}</td>
      <td class="whitespace-nowrap text-xs text-base-content/60">${esc(sizeKb(entry.sizeBytes))}</td>
      <td class="whitespace-nowrap">
        <form method="post" action="/shelf/${encodeURIComponent(entry.id)}/remove" class="inline"
          ${confirmAttr(t("把 {name} 從貨架下架？檔案會刪掉（已經安裝的版本不受影響）。", { name: entry.id }))}>
          <button class="btn btn-ghost btn-xs text-error" type="submit">${esc(t("下架"))}</button>
        </form>
      </td>
    </tr>`;
  });

  const pageModel: PageModel = {
    path: "/shelf",
    title: t("我的貨架"),
    summary:
      t("我有的貨：Cube／插槽定義／Skill／Assistant 四類各一個 zip。匯入的 zip 會進這裡、再裝進資源庫；機器人綁定時只列這裡的商品。含授權的商品留在貨架但標「僅自用」，下線看不到。"),
    facts: [
      `${t("貨架目前共")} ${sorted.length} ${t("件：")}${KIND_ORDER.map((kind) => `${t(KIND_LABEL[kind])} ${counts.get(kind) ?? 0}`).join(t("、"))}${t("。其中可出貨")} ${shared} ${t("件、僅自用")} ${sorted.length - shared} ${t("件。")}`,
      ...listFacts(
        t("貨架上的商品（類型 · id@版本，括號是狀態）"),
        sorted.map(
          (entry) =>
            `${t(KIND_LABEL[entry.kind])} ${entry.id}@v${entry.version}${t("（")}${
              (states[entry.id] ?? { installed: null }).installed ? t("已安裝") : t("未安裝")
            }${isRedistributable(entry.entitlement) ? t("、可出貨") : t("、僅自用")}${t("）")}`,
        ),
      ),
      t("匯入：上傳 zip。Cube 的 zip 根目錄要有 cube.json（entry 與 configSchema 由系統驗證）；插槽／Skill／Assistant 的 zip 要有 entry.json（kind 分別是 slot／skill／assistant）。驗證通過就發布到資源庫並上架。"),
      t("安裝：貨架上的版本如果還不在資源庫（例如在別台裝過、或新版 zip 剛上傳），按「安裝」就把它裝進來。"),
      t("下架：把商品移出貨架並刪掉 zip；已經安裝的版本不受影響，但綁定頁就選不到它了（綁定只列貨架上的商品）。"),
      t("授權：含授權的商品（買來的付費商品）可以放在貨架，但標「僅自用」、下線看不到；只有明確允許轉售的才會出現在市集清單。"),
    ],
  };

  return layout({
    title: t("我的貨架"),
    user,
    active: "/shelf",
    pageModel,
    content: `
      ${pageHeader(
        t("我的貨架"),
        t("我有的貨：四類商品一律 zip。匯入的 zip 先上架、再裝進資源庫；機器人綁定只列這裡的商品。"),
      )}
      ${flashBlock({ ok: ok ?? undefined, error: error ?? undefined })}
      <form method="post" action="/shelf/import" enctype="multipart/form-data" class="card border border-base-300 bg-base-100">
        <div class="card-body gap-3">
          <h2 class="font-semibold">${esc(t("匯入 zip"))}</h2>
          <p class="text-xs text-base-content/60">
            ${esc(t("官網或第三方下載的 zip 從這裡進來：Cube 是"))} <span class="font-mono">cube.json</span> ${esc(t("＋ entry；\n            插槽／Skill／Assistant 是"))} <span class="font-mono">entry.json</span>${esc(t("。驗證通過就安裝並上架。"))}
          </p>
          <div class="flex flex-wrap items-center gap-3">
            <div class="min-w-0 flex-1">
              <input class="file-input file-input-bordered file-input-sm" type="file" name="package" accept=".zip" required />
            </div>
            <button class="btn btn-primary btn-sm shrink-0" type="submit">${esc(t("匯入"))}</button>
          </div>
          <p class="text-xs text-base-content/50">${esc(t("含授權的商品也可以匯入：會標成「僅自用」，不會出現在下線的市集。"))}</p>
        </div>
      </form>

      <div class="mt-5 flex flex-wrap items-center gap-2">
        <span class="badge badge-ghost badge-sm">${esc(t("共"))} ${esc(sorted.length)} ${esc(t("件"))}</span>
        ${chips}
        <span class="badge badge-warning badge-sm">${esc(t("僅自用"))} ${esc(sorted.length - shared)}</span>
      </div>

      <div class="mt-3">
        ${table(
          [t("商品"), t("類型"), t("版本"), t("授權"), t("狀態"), t("大小"), ""],
          rows,
          t("貨架是空的：上傳一個 zip，或讓官方基本貨種進來（重啟就會種）。"),
        )}
      </div>
    `,
  });
}
