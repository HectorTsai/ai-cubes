/**
 * 骨架檢視（`/skeleton`，`views/skeleton.ts`）。
 *
 * 這一頁跟「平台綁定」畫同一台機器人，但**回答的是另一個問題**：綁定頁問「這個
 * 插槽現在能不能用」（綠／橘／紅／灰），骨架頁問「平台上有哪些插槽定義、能不能
 * 更新或刪掉」。所以測試盯的是這幾件事：
 *
 * 1. 整台是藍的（`robot-skeleton`），而且**不輸出 `data-state`** —— 一旦漏了，
 *    「未綁定」會用虛線畫出來，看起來像那一塊壞了。
 * 2. 點部位或晶片都是送 `POST /skeleton/slots/update`（更新定義），不是進插槽頁。
 * 3. 核心插槽沒有刪除鈕（`removeSlot()` 也會拒絕），選配插槽才有、而且帶 `force`。
 * 4. 擴充排最後一顆是加號，連到市集的 slot 分類。
 * 5. 「已經是最新」用跳出視窗（`<dialog>`）講，不是頁面上方一條綠字。
 * 6. 晶片裡沒有插槽的資料頁連結（`extraLinks`）—— 那是機器人頁的事。
 * 7. **晶片照定義的版本狀態講話**：定義已經是最新時不能寫「點一下更新定義」，
 *    那會讓人以為有新版可裝（v1.21 回饋）。
 */

import { describe, expect, test } from "bun:test";
import type { SessionUser } from "@aicubes/shared";
import { adminSkeletonPage, bindingViewTabs, type SkeletonSlot } from "./skeleton";
import { visibleHtml } from "./test-helpers";

const USER: SessionUser = {
  id: "u-test",
  email: "test@example.com",
  displayName: "測試",
  role: "owner",
  status: "active",
};

function slot(
  key: string,
  place: SkeletonSlot["place"],
  patch: Partial<SkeletonSlot> = {},
): SkeletonSlot {
  return {
    slot: key,
    name: patch.name ?? `${key} 插槽`,
    nameEn: `${key}-slot`,
    hint: "",
    cubeType: `${key}-cube`,
    place,
    part: patch.part,
    core: true,
    version: "1.2.0",
    resourceId: `official.slot.${key}`,
    // 預設「已經是最新」：多數插槽的定義都是這個狀態，也是最容易被寫錯的那一個
    // （晶片若一律寫「點一下更新定義」，看起來就像每一顆都有新版可裝）。
    update: "latest",
    marketVersion: "1.2.0",
    ...patch,
  };
}

/**
 * 六顆核心（頭兩顆、平台四顆）＋ 五個選配：市集／稽核／`db`／`store` 都在平台組
 * （v8.64 起 `db`／`store` 是內部插槽），`auth` 在公開組。頭的兩顆是
 * `place: "platform"` ＋ `part: "head"`（畫在頭上，但**不對外**）。
 *
 * 公開插槽那一排才是「晶片」；頭的兩顆與平台組都在對話框裡（`slotDialogs()`）。
 */
const SLOTS: SkeletonSlot[] = [
  slot("agent", "platform", { part: "head" }),
  slot("ai", "platform", { part: "head" }),
  slot("policy", "platform"),
  slot("schedule", "platform"),
  slot("embedding", "platform"),
  slot("systemone", "platform"),
  slot("marketplace", "platform", { core: false }),
  slot("audit", "platform", { core: false }),
  slot("db", "platform", { core: false }),
  slot("store", "platform", { core: false }),
  slot("auth", "public", { core: false }),
];

// 負向斷言只看得到畫面上的字：頁面資料（JSON）不算文案，見 `visibleHtml()`。
const page = (patch: Partial<Parameters<typeof adminSkeletonPage>[0]> = {}): string =>
  visibleHtml(adminSkeletonPage({ user: USER, slots: SLOTS, ...patch }));

/**
 * 只取某一顆晶片的 HTML。
 *
 * 為什麼不能直接對整頁斷言文案：晶片之外還有一整台機器人，部位上的 `aria-label`
 * 本來就寫著「點一下更新定義」—— 對整頁 `not.toContain` 會永遠失敗，`toContain`
 * 也分不出那句話到底是晶片寫的還是部位寫的。
 */
function chipOf(html: string, key: string): string {
  const at = html.indexOf(`<input type="hidden" name="slot" value="${key}" />`);
  expect(at).toBeGreaterThan(-1);
  const next = html.indexOf('<div class="rack-chip rack-chip-skeleton"', at);
  return html.slice(at, next === -1 ? undefined : next);
}

describe("骨架檢視：顏色不是狀態", () => {
  test("整台機器人掛 `robot-skeleton`，部位不帶 data-state", () => {
    const html = page();
    expect(html).toContain('class="robot robot-skeleton"');
    // 部位還是畫得出來（六個身上的插槽都在）
    expect(html).toContain('class="part part-head"');
    expect(html).toContain('class="part part-body"');
    // 但不能有任何狀態色標記：骨架頁的顏色不代表就緒／待設定／異常。
    // 只看機器人那張 SVG —— 對話框裡的列有 `data-state`（那是綁定頁的語言），
    // 但那是清單，不是機器人的部位。
    const start = html.indexOf('<svg class="robot');
    const svg = html.slice(start, html.indexOf("</svg>", start));
    expect(svg).not.toContain('data-state="');
    expect(svg).not.toContain('data-eye="');
  });

  test("部位只是入口，晶片自己送 POST /skeleton/slots/update（不是進插槽頁）", () => {
    const html = page();
    // 部位點下去開那一組的對話框，不再靠一張隱藏表單代送（v2.11.3）。
    expect(html).toContain('href="#robot-slots-platform"');
    expect(html).not.toContain('id="skeleton-update"');
    // 晶片本身就是那張表單：按下去就送更新定義。
    expect(html).toContain('action="/skeleton/slots/update"');
    expect(html).toContain('<input type="hidden" name="slot" value="auth" />');
  });

  test("不再連到插槽頁（骨架不吃綁定頁）", () => {
    expect(page()).not.toContain('href="/bindings/ai"');
  });

  test("手腳是裝飾：插槽（embedding／systemone）在身體那個對話框裡，不在身上", () => {
    const html = page();
    // 只看機器人那張 SVG：左側選單本來就有 /skills、/assistants 兩個入口。
    const start = html.indexOf('<svg class="robot');
    const svg = html.slice(start, html.indexOf("</svg>", start));
    // 肢體照畫，但沒有 data-slot、也沒有 data-state。
    expect(svg).toContain('<g class="part part-handLeft" aria-hidden="true">');
    expect(svg).not.toContain('data-slot="embedding"');
    expect(svg).not.toContain('class="part part-footRight" data-state');
    // 兩個入口都在，點下去開清單。
    expect(svg).toContain('data-robot-dialog="head"');
    expect(svg).toContain('data-robot-dialog="platform"');
    expect(svg).not.toContain('href="/skills"');
    expect(svg).not.toContain('href="/assistants"');
    // 那兩顆在身體那份對話框的晶片裡，而且晶片本身就是更新表單。
    expect(html).toContain('<input type="hidden" name="slot" value="embedding" />');
    expect(html).toContain('<input type="hidden" name="slot" value="systemone" />');
  });

  test("晶片裡沒有 Cube 的資料頁連結（那是機器人頁在做的事）", () => {
    const html = page();
    expect(html).not.toContain("rack-chip-link");
    expect(html).not.toContain('href="/admin/audit"');
  });
});

describe("骨架檢視：更新、刪除與新增", () => {
  test("核心插槽沒有刪除鈕，選配插槽才有 —— 平台那一組也一樣（且帶 force＝同意直接解綁）", () => {
    const html = page();
    const deleteForms = [
      ...new Set(html.match(/action="\/skeleton\/slots\/[a-z]+\/delete"/g) ?? []),
    ].sort();
    // 選配的四顆平台插槽在清單裡、公開插槽在晶片上：兩邊都能刪定義。
    expect(deleteForms).toEqual([
      'action="/skeleton/slots/audit/delete"',
      'action="/skeleton/slots/auth/delete"',
      'action="/skeleton/slots/db/delete"',
      'action="/skeleton/slots/marketplace/delete"',
      'action="/skeleton/slots/store/delete"',
    ]);
    // 核心插槽一顆都沒有（畫出來只會給人按了被擋）。
    for (const core of ["agent", "ai", "policy", "schedule", "embedding", "systemone"]) {
      expect(html).not.toContain(`action="/skeleton/slots/${core}/delete"`);
    }
    expect(html).toContain('<input type="hidden" name="force" value="1" />');
    expect(html).toContain("刪除這個插槽定義會直接解除它的 Cube 綁定");
    // 核心插槽那顆晶片明講不能刪（官方插槽沒有「核心又在公開排」的組合，
    // 所以用一顆第三方的定義來驗；晶片那一條測試在下面）。
    const withCorePublic = [...SLOTS, slot("core-public", "public", { name: "核心公開插槽" })];
    expect(chipOf(page({ slots: withCorePublic }), "core-public")).toContain("核心插槽 · 不可刪除");
  });

  test("平台插槽那一組的清單最下面也有「安裝新插槽」（通往貨架）", () => {
    // 平台插槽不是晶片：它的新增入口在清單裡，不然「骨架頁只能刪不能加」。
    const html = page();
    const start = html.indexOf('id="robot-slots-platform"');
    expect(start).toBeGreaterThan(-1);
    const dialog = html.slice(start, html.indexOf("</dialog>", start));
    expect(dialog).toContain('href="/shelf"');
    expect(dialog).toContain("安裝新插槽");
    // 選配的那幾顆在清單裡就有刪除鈕（公開插槽是在晶片上）。
    expect(dialog).toContain('action="/skeleton/slots/db/delete"');
    // 頭那一組只有核心，不需要新增入口（頭的兩顆是平台自己的大腦）。
    const head = html.indexOf('id="robot-slots-head"');
    expect(html.slice(head, html.indexOf("</dialog>", head))).not.toContain("安裝新插槽");
  });

  test("版本頁腳永遠是最後一個、貼在最下面，刪除鈕排在它上方", () => {
    const html = page();
    const del = html.indexOf('class="rack-chip-actions"');
    expect(del).toBeGreaterThan(-1);
    // 這顆晶片（audit）的範圍：從它自己的開頭到下一張晶片（加號）為止
    const start = html.lastIndexOf('class="rack-chip rack-chip-skeleton"', del);
    expect(start).toBeGreaterThan(-1);
    const rest = html.slice(del);
    const version = rest.indexOf('class="rack-chip-version"');
    const nextChip = rest.indexOf('<a class="rack-chip');
    expect(version).toBeGreaterThan(-1);
    expect(version).toBeLessThan(nextChip); // 這個頁腳是 audit 自己的，不是下一張的
    // 版本頁腳不在更新按鈕裡面：按鈕在刪除表單之前就收掉了（`margin-top:auto` 要直接
    // 掛在面板底下才貼得到底，塞在按鈕裡只會被推到按鈕底部，刪除鈕就跑到它下面）
    expect(html.slice(start, del).match(/<\/button>/g)).toHaveLength(1);
    // 面板最後一個子元素就是版本頁腳：它後面只收容器，沒有別的內容
    const tail = html.slice(del + version).split("</div>")[0]!;
    expect(tail).toContain('class="rack-chip-version"');
    expect(tail).not.toContain("<form");
    expect(tail).not.toContain("<button");
  });

  test("最後一顆是加號晶片，連到我的貨架（插槽定義從那裡安裝）", () => {
    const html = page();
    expect(html).toContain('href="/shelf"');
    expect(html).toContain("新增插槽");
    expect(html).toContain("rack-chip-plus");
  });

  test("沒有公開插槽時只剩加號晶片（還是進得去貨架）", () => {
    const html = page({ slots: SLOTS.filter((item) => item.place !== "public") });
    // 平台那一組的晶片也有刪除鈕，所以只看公開那一排：沒有插槽就只剩加號。
    const rack = html.slice(html.indexOf("公開插槽（對外）"));
    expect(rack).toContain('href="/shelf"');
    expect(rack).toContain("rack-chip-plus");
    expect(rack).not.toContain("rack-chip-del");
  });
});

describe("骨架檢視：晶片照定義的版本狀態講話", () => {
  test("已經是最新的晶片不會叫人更新（那是「有新版」才有的說法）", () => {
    // 預設的 SLOTS 全部是最新版；稽核插槽是選配插槽，也就是使用者看到「點一下
    // 更新定義」卻點不出東西的那一顆。
    const text = chipOf(page(), "auth");
    expect(text).toContain("定義已經是最新");
    expect(text).not.toContain("點一下更新定義");
    expect(text).not.toContain("有新定義");
    // 滑鼠提示也講同一件事，不另外留一句「點一下更新」
    expect(text).toContain("定義已經是最新版");
  });

  test("有新定義的晶片才說可以更新，並寫出市集那一版", () => {
    const slots = SLOTS.map((item) =>
      item.slot === "auth" ? { ...item, update: "available" as const, marketVersion: "1.3.0" } : item,
    );
    const text = chipOf(page({ slots }), "auth");
    expect(text).toContain("有新定義 · 點一下更新");
    expect(text).toContain("市集有更新的定義 v1.3.0（目前 v1.2.0）");
    expect(text).not.toContain("定義已經是最新");
  });

  test("市集版本比較舊時說清楚不跟著降級", () => {
    const slots = SLOTS.map((item) =>
      item.slot === "auth" ? { ...item, update: "downgrade" as const, marketVersion: "1.0.0" } : item,
    );
    const text = chipOf(page({ slots }), "auth");
    expect(text).toContain("市集版本較舊");
    expect(text).not.toContain("有新定義");
    expect(text).toContain("不會降級");
  });

  test("比不出來時（沒市集／沒來源條目）維持原本的「點一下更新定義」", () => {
    const slots = SLOTS.map((item) =>
      item.slot === "auth" ? { ...item, update: "unknown" as const, marketVersion: null } : item,
    );
    const text = chipOf(page({ slots }), "auth");
    expect(text).toContain("點一下更新定義");
    expect(text).not.toContain("定義已經是最新");
  });

  test("核心晶片除了狀態，還是寫著不能刪（兩件事分開講）", () => {
    // 官方插槽裡沒有「核心又在開發排」的組合（核心全在頭與平台組），但第三方定義
    // 可以長這樣：那一顆仍然不該長出刪除鈕。
    const withCorePublic = [...SLOTS, slot("core-public", "public", { name: "核心公開插槽" })];
    const text = chipOf(page({ slots: withCorePublic }), "core-public");
    expect(text).toContain("定義已經是最新");
    expect(text).toContain("核心插槽 · 不可刪除");
    // 選配插槽沒有那一行
    expect(chipOf(page(), "auth")).not.toContain("核心插槽");
  });

  test("晶片的滑鼠提示也照版本狀態講話", () => {
    // 滑鼠停在晶片上看到的是「定義已經是最新版」，不是一句看起來像有待更新東西的說明。
    expect(chipOf(page(), "auth")).toContain("定義已經是最新版");
    expect(chipOf(page(), "auth")).not.toContain("點一下更新定義");
    const slots = SLOTS.map((item) =>
      item.slot === "ai" ? { ...item, update: "available" as const, marketVersion: "1.3.0" } : item,
    );
    const text = chipOf(page({ slots }), "ai");
    expect(text).toContain("市集有更新的定義 v1.3.0（目前 v1.2.0），點一下更新");
  });
});

describe("骨架檢視：按了更新但版本一樣", () => {
  test("用跳出視窗講，不是頁面上方一條綠字", () => {
    const html = page({ notice: "「稽核插槽」目前是 v1.2.0，市集上沒有更新的版本。" });
    expect(html).toContain('<dialog id="skeleton-notice"');
    expect(html).toContain("已經是最新");
    expect(html).toContain("市集上沒有更新的版本");
    expect(html).toContain("知道了");
    // 一定要自己打開：<dialog> 沒 showModal() 就永遠不顯示
    expect(html).toContain('document.getElementById("skeleton-notice")?.showModal()');
    // 綠字提示條不能同時出現（會變成講兩次）
    expect(html).not.toContain('class="alert alert-success');
  });

  test("沒有 notice 時不畫視窗", () => {
    // 機器人那兩個插槽清單的對話框一直在，這裡只看 notice 那一顆。
    expect(page()).not.toContain('id="skeleton-notice"');
  });
});

describe("骨架檢視：定義更新會讓現有 Cube 失效時", () => {
  test("顯示確認卡，並說明會解除綁定（不是默默解掉）", () => {
    const html = page({
      force: {
        slot: "audit",
        name: "稽核插槽",
        cubeRef: "official.audit.jsonl@1.1.0",
        reasons: ["audit 插槽的 API 版本不相容：audit.entry@1.0 不滿足 ^2.0"],
      },
    });
    expect(html).toContain("新定義與目前綁定的 Cube 不相容");
    expect(html).toContain("official.audit.jsonl@1.1.0");
    expect(html).toContain("audit.entry@1.0 不滿足 ^2.0");
    expect(html).toContain("<strong>解除這個插槽的綁定</strong>");
    // 那一顆「強制更新」就是帶 force 的更新，不是另一支路由
    expect(html).toContain('action="/skeleton/slots/update"');
    expect(html).toContain('<input type="hidden" name="force" value="1" />');
  });

  test("沒有被擋下時不畫確認卡", () => {
    expect(page()).not.toContain("新定義與目前綁定的 Cube 不相容");
  });

  test("降級：確認卡說明要從哪一版退到哪一版，按鈕是「確認降級」", () => {
    const html = page({
      force: {
        slot: "audit",
        name: "稽核插槽",
        cubeRef: null,
        reasons: [],
        downgrade: "1.0.0",
        installedVersion: "1.2.0",
      },
    });
    expect(html).toContain("從 v1.2.0 降級到 v1.0.0");
    expect(html).toContain("確認降級並更新");
    // 走的是同一支更新路由，帶 force=1。
    expect(html).toContain('action="/skeleton/slots/update"');
    expect(html).toContain('<input type="hidden" name="force" value="1" />');
    // 降級本身沒有「不相容」的文案（沒有綁定、沒有能力問題）。
    expect(html).not.toContain("與目前綁定的 Cube 不相容");
  });
});

describe("兩個檢視的頁籤", () => {
  test("機器人與骨架互為頁籤，骨架頁選中骨架", () => {
    expect(bindingViewTabs("skeleton")).toContain('aria-selected="true"');
    expect(bindingViewTabs("skeleton")).toContain('href="/skeleton"');
    expect(bindingViewTabs("robot")).toContain('href="/overview"');
    expect(page()).toContain('role="tablist"');
  });
});
