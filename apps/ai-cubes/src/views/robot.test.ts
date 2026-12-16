/**
 * 機器人與眼睛的狀態語義（平台規劃書 §5.1／§5.3）。
 *
 * 重點：**眼睛只代表核心插槽能不能運作** —— 只看身上那六顆核心，
 * 公開插槽（`place: "public"`）的插槽壞掉不影響眼睛，只讓自己那張卡轉紅、
 * 出現在摘要的「選配插槽異常」。
 *
 * 插槽定義現在住在資料庫（`slots`，由市集安裝）。這一頁的函式都只吃
 * `SlotStatus`（已安裝插槽的狀態），所以測試用下面的替身就夠 —— 不必開資料庫，
 * 也不會因為新增一個插槽就得改這裡。
 */

import { describe, expect, test } from "bun:test";
import type { SessionUser, SlotDefinition } from "@aicubes/shared";
import type { SlotStatus } from "../services/bootstrap";
import { slotHref } from "../services/slots";
import type { ConfigField, ConfigSchemaDoc } from "@aicubes/cube-loader";
import { adminMarketplacePage, adminOverviewPage, adminSlotPage } from "./admin";
import { eyeState, extensionRack, robotSVG, slotDialogs, type RobotState } from "./robot";
import { visibleHtml } from "./test-helpers";

const USER: SessionUser = {
  id: "u-test",
  email: "test@example.com",
  displayName: "測試",
  role: "owner",
  status: "active",
};

function status(
  slot: string,
  patch: Partial<SlotStatus> & { name?: string; place?: SlotStatus["place"] } = {},
): SlotStatus {
  return {
    slot,
    name: patch.name ?? `${slot} 插槽`,
    nameEn: patch.nameEn ?? `${slot}-slot`,
    hint: "",
    cubeType: `${slot}-cube`,
    place: patch.place ?? "public",
    core: true,
    bound: true,
    installationId: "inst-test",
    cubeName: patch.cubeName ?? `${slot} Cube`,
    configured: true,
    error: null,
    version: null,
    update: null,
    extraLinks: [],
    ...patch,
  };
}

/**
 * 十四個官方插槽的狀態，分組與 `cubes/resources/official/slot.*.json` 一致：
 *
 * - `platform` ＋ `part: "head"`：`agent`（調度）與 `ai`（推理），兩顆都是核心，
 *   都只給 agent 用（畫在頭上，但**不對外**）。
 * - `platform` ＋ `part: "body"`（**內部**，不對外）：`policy`／`schedule`／
 *   `embedding`／`systemone` 四顆核心，加上選配的 `db`／`store`／`audit`／`upline`／
 *   `downstream`／`marketplace`／`coder`／`translation`。
 * - `public`（**公開**，對外）：`auth`／`locale`，機器人下方那一排。
 */
const ALL_SLOTS: SlotStatus[] = [
  status("agent", { name: "代理插槽", place: "platform", part: "head" }),
  status("ai", { name: "人工智慧插槽", place: "platform", part: "head" }),
  status("policy", { name: "政策插槽", place: "platform" }),
  status("schedule", { name: "排程插槽", place: "platform" }),
  status("embedding", { name: "嵌入插槽", place: "platform" }),
  status("systemone", { name: "決策模型插槽", place: "platform" }),
  { ...status("marketplace", { name: "市集插槽", place: "platform" }), core: false },
  { ...status("upline", { name: "上線插槽", place: "platform" }), core: false },
  { ...status("downstream", { name: "下線插槽", place: "platform" }), core: false },
  {
    ...status("audit", { name: "稽核插槽", place: "platform" }),
    core: false,
    extraLinks: [{ href: "/admin/audit", label: "稽核紀錄" }],
  },
  { ...status("db", { name: "資料庫插槽", place: "platform" }), core: false },
  { ...status("store", { name: "儲存插槽", place: "platform" }), core: false },
  { ...status("auth", { name: "驗證插槽", place: "public" }), core: false },
  { ...status("coder", { name: "程式碼插槽", place: "platform" }), core: false },
  { ...status("translation", { name: "翻譯插槽", place: "platform" }), core: false },
  { ...status("locale", { name: "語系插槽", place: "public" }), core: false },
];

/** 核心插槽的 key（眼睛與就緒判定看的就是這六顆，不是 `place`）。 */
const BASE_SLOTS = ALL_SLOTS.filter((slot) => slot.core).map((slot) => slot.slot);

/** 只有核心插槽 —— 「全部就緒」的那些測試用它。 */
const BODY_ONLY = ALL_SLOTS.filter((slot) => slot.core);

/** 公開插槽（機器人下方那一排）。 */
const PUBLIC_SLOTS = ALL_SLOTS.filter((slot) => slot.place === "public");

/** 插槽定義（給 `adminSlotPage` 用）：由狀態替身推導。 */
function slotDefinition(key: string): SlotDefinition {
  const slot = ALL_SLOTS.find((item) => item.slot === key);
  if (!slot) throw new Error(`測試沒有 ${key} 插槽`);
  return {
    key: slot.slot,
    name: slot.name,
    nameEn: slot.nameEn,
    hint: slot.hint,
    cubeType: slot.cubeType,
    core: slot.core,
    place: slot.place,
    part: slot.part,
    capabilities: [{ capability: `${key}.provider`, version: "^1.0" }],
    extraLinks: slot.extraLinks,
  };
}

const SLOT_LABELS = Object.fromEntries(ALL_SLOTS.map((slot) => [slot.slot, slot.name]));

/** 總覽頁需要的其餘參數：這些測試只關心機器人與摘要。 */
function page(statuses: SlotStatus[]): string {
  return adminOverviewPage({
    user: USER,
    slots: statuses,
    stats: { cubes: 0, skills: 0, assistants: 0, runs7d: 0 },
    runs: [],
    systemDbPath: "/tmp/platform.db",
  });
}

describe("eyeState", () => {
  test("六個核心插槽都未綁定 → 灰", () => {
    expect(eyeState(BASE_SLOTS.map(() => "unset" as const))).toBe("unset");
  });

  test("沒有任何狀態 → 灰", () => {
    expect(eyeState([])).toBe("unset");
  });

  test("任一異常 → 紅（優先於其它狀態）", () => {
    const states: RobotState[] = BASE_SLOTS.map(() => "ok");
    states[2] = "error";
    expect(eyeState(states)).toBe("error");
  });

  test("還有插槽沒綁或沒填完 → 橘", () => {
    const states: RobotState[] = BASE_SLOTS.map(() => "ok");
    states[1] = "unset";
    expect(eyeState(states)).toBe("warn");
    expect(eyeState(BASE_SLOTS.map(() => "warn" as const))).toBe("warn");
  });

  test("全部就緒 → 綠", () => {
    expect(eyeState(BASE_SLOTS.map(() => "ok" as const))).toBe("ok");
  });
});

describe("機器人 SVG", () => {
  test("眼睛只吃核心插槽（公開插槽不進來）", () => {
    expect(robotSVG(BODY_ONLY)).toContain('data-eye="ok"');
    // 公開插槽沒綁 → 眼睛還是綠的：它們不是平台執行的一部分。
    const slots = ALL_SLOTS.map((slot) =>
      slot.place === "public" ? { ...slot, bound: false, installationId: null, configured: null } : slot,
    );
    expect(robotSVG(slots)).toContain('data-eye="ok"');
  });

  test("公開插槽異常不會讓眼睛變色，也不會被畫到身上", () => {
    const svg = robotSVG([
      ...BODY_ONLY,
      status("auth", { name: "驗證插槽", error: "端點連不上", core: false }),
    ]);
    expect(svg).toContain('data-eye="ok"');
    // 公開插槽只在下方那一排（`extensionRack()`），不在 SVG 裡。
    expect(svg).not.toContain("驗證插槽");
    expect(svg).not.toContain('data-slot="auth"');
  });

  test("頭的顏色取 agent 與 agent ai 兩顆裡最差的那個", () => {
    const slots = ALL_SLOTS.map((slot) =>
      slot.slot === "ai" ? { ...slot, bound: false, installationId: null, configured: null } : slot,
    );
    const svg = robotSVG(slots);
    // 一顆就緒、一顆沒綁 → 橘（眼睛只看核心，聚合規則見 `eyeState()`）。
    expect(svg).toContain('<g class="part part-head" data-zone="head" data-state="warn">');
  });

  test("身體只看核心插槽：選配的稽核沒綁是正常狀態，不讓身體變色", () => {
    const slots = ALL_SLOTS.map((slot) =>
      slot.slot === "audit" ? { ...slot, bound: false, installationId: null, configured: null } : slot,
    );
    expect(robotSVG(slots)).toContain('data-zone="platform" data-state="ok"');
  });

  test("手腳是純裝飾：不帶狀態、不包連結", () => {
    const svg = robotSVG(ALL_SLOTS);
    expect(svg).toContain('<g class="part part-handLeft" aria-hidden="true">');
    expect(svg).toContain('<g class="part part-footRight" aria-hidden="true">');
    expect(svg).not.toContain("part-bagLeft");
    // 沒有 data-state 的肢體就是中性色（`--c-neutral`），不會被讀成「未綁定」。
    expect(svg).not.toContain('<g class="part part-handLeft" data-state');
  });

  test("兩個入口都是開清單的按鈕，不是直接連到某一顆插槽", () => {
    const svg = robotSVG(ALL_SLOTS);
    expect(svg).toContain('data-robot-dialog="head"');
    expect(svg).toContain('data-robot-dialog="platform"');
    expect(svg).toContain('href="#robot-slots-head"');
    expect(svg).toContain('href="#robot-slots-platform"');
    // 一顆插槽一頁的連結改由清單裡的那些列負責（`slotDialogs()`）。
    expect(svg).not.toContain('href="/bindings/');
  });
});

describe("插槽清單對話框", () => {
  test("頭的清單就是 agent 與 agent ai 兩列，連到各自的綁定頁", () => {
    const html = slotDialogs(ALL_SLOTS);
    const head = html.slice(html.indexOf('id="robot-slots-head"'), html.indexOf('id="robot-slots-platform"'));
    expect(head).toContain('href="/bindings/agent"');
    expect(head).toContain('href="/bindings/ai"');
    expect(head).not.toContain('href="/bindings/embedding"');
    // 只有兩顆核心，不必分段（「核心插槽」那行小標是給混了選配的組用的）。
    expect(head).not.toContain("選配插槽");
  });

  test("頭的兩顆是 platform ＋ part: head：畫在頭上，但**不對外**", () => {
    // 這是 v8.65 的重點：`place` 回答「對不對外」，`part` 才回答「畫在哪」。
    // 頭的兩顆不對外，所以它們的 `place` 是 platform —— 不能因為畫在頭上就變成公開。
    const html = slotDialogs(ALL_SLOTS);
    const head = html.slice(html.indexOf('id="robot-slots-head"'), html.indexOf('id="robot-slots-platform"'));
    expect(head).toContain('href="/bindings/ai"');
    // 同一顆插槽不會掉到公開插槽那一排去（那一排只收 place: public）。
    const rack = extensionRack(ALL_SLOTS);
    expect(rack).not.toContain("人工智慧插槽");
    expect(rack).not.toContain("代理插槽");
  });

  test("機器人頁只負責看：清單裡沒有刪除鈕，也沒有「安裝新插槽」", () => {
    const html = page(ALL_SLOTS);
    expect(html).not.toContain("/skeleton/slots/audit/delete");
    expect(html).not.toContain("安裝新插槽");
    // 管理動作不是這個函式的預設行為：骨架頁自己換上會送更新、帶刪除鈕的晶片
    // （`RobotViewOptions.chipOf`，見 skeleton.test.ts）。
    expect(slotDialogs(ALL_SLOTS, { manage: true })).toContain('href="/shelf"');
    expect(slotDialogs(ALL_SLOTS, { manage: true })).not.toContain(
      'action="/skeleton/slots/audit/delete"',
    );
  });

  test("平台清單分核心／選配兩段：選配沒綁是正常狀態，不該跟必綁的混在一起", () => {
    const html = slotDialogs(ALL_SLOTS);
    const platform = html.slice(html.indexOf('id="robot-slots-platform"'));
    expect(platform).toContain("核心插槽");
    expect(platform).toContain("選配插槽");
    // 四顆核心在核心那段、稽核在選配那段（順序：核心在前）。
    expect(platform.indexOf("政策插槽")).toBeLessThan(platform.indexOf("稽核插槽"));
    expect(platform).toContain("核心 4/4 就緒，選配 8 顆");
  });

  test("公開插槽不出現在對話框裡（它們直接列在機器人下方）", () => {
    const html = slotDialogs(ALL_SLOTS);
    expect(html).not.toContain('href="/bindings/auth"');
    expect(html).not.toContain('href="/bindings/locale"');
    // `db`／`store`／`coder`／`translation` 是內部插槽（`place: "platform"`），
    // 它們在身體那組的清單裡。
    expect(html).toContain('href="/bindings/db"');
    expect(html).toContain('href="/bindings/coder"');
    expect(html).toContain('href="/bindings/translation"');
  });

  test("附屬頁面（稽核紀錄）在列上，而且是獨立的連結", () => {
    const html = slotDialogs(ALL_SLOTS);
    expect(html).toContain('href="/admin/audit"');
    // `<a>` 不能包 `<a>`：那條連結擺在主要連結**外面**。
    const row = html.slice(html.indexOf('data-slot="audit"'));
    const mainEnd = row.indexOf("</a>");
    expect(row.indexOf("/admin/audit")).toBeGreaterThan(mainEnd);
  });

  test("兩個對話框都是原生 <dialog>，而且有關閉鈕與開窗程式", () => {
    const html = slotDialogs(ALL_SLOTS);
    expect(html).toContain('<dialog id="robot-slots-head" class="ui-dialog ui-dialog-rack"');
    expect(html).toContain('<dialog id="robot-slots-platform" class="ui-dialog ui-dialog-rack"');
    expect(html).toContain("data-robot-dialog-close");
    expect(html).toContain("showModal()");
  });

  test("還沒安裝定義的空組不會畫出一個空清單", () => {
    const html = slotDialogs([status("auth", { place: "public" })]);
    expect(html).toContain("還沒有安裝這一組的插槽定義");
  });
});

describe("公開插槽（機器人下方那一排）", () => {
  test("沒有公開插槽時顯示占位說明", () => {
    expect(extensionRack(BODY_ONLY)).toContain("公開插槽");
  });

  test("有公開插槽時渲染 chip 與狀態，且異常只在 chip 上", () => {
    const html = extensionRack([status("auth", { name: "驗證插槽", error: "端點連不上" })]);
    expect(html).toContain('href="/bindings/auth"');
    expect(html).toContain("端點連不上");
    expect(html).toContain('data-state="error"');
  });

  test("內部插槽不在這一排（它們在身體那個對話框裡）", () => {
    const html = extensionRack(ALL_SLOTS);
    expect(html).not.toContain('href="/bindings/audit"');
    expect(html).not.toContain('href="/bindings/schedule"');
    expect(html).not.toContain('href="/bindings/db"');
    expect(html).not.toContain('href="/bindings/store"');
    // coder／translation 在 v8.66 收進平台：不再排在這一排，也不再打得到。
    expect(html).not.toContain('href="/bindings/coder"');
    expect(html).not.toContain('href="/bindings/translation"');
    expect(html).toContain('href="/bindings/auth"');
    expect(html).toContain('href="/bindings/locale"');
  });

  test("已綁定的晶片寫出綁定哪顆 Cube，不是只寫「已就緒」", () => {
    // 「已就緒」單獨看會像「還沒綁定」，公開插槽尤其容易誤會。
    const bound = extensionRack([status("auth", { name: "驗證插槽", cubeName: "內建帳號" })]);
    expect(bound).toContain("已就緒");
    expect(bound).toContain('class="rack-chip-bound"');
    expect(bound).toContain("綁定 內建帳號");

    // 未綁定時不畫那一行，卡片就是灰色的「未綁定」。
    const unbound = extensionRack([
      status("auth", { name: "驗證插槽", bound: false, installationId: null, cubeName: null, version: null }),
    ]);
    expect(unbound).toContain("未綁定");
    expect(unbound).not.toContain("rack-chip-bound");
  });

  test("這一排有自己的小標與數量", () => {
    expect(extensionRack(ALL_SLOTS)).toMatch(/公開插槽（對外）<\/span>\s*<span[^>]*>2<\/span>/);
    // 數量是算出來的，不是寫死的。
    const two = [status("auth"), status("locale")];
    expect(extensionRack(two)).toMatch(/公開插槽（對外）<\/span>\s*<span[^>]*>2<\/span>/);
  });

  test("底色就是狀態：data-state 跟著插槽狀態，不再畫狀態圓點", () => {
    const html = extensionRack([status("auth", { version: "1.1.0" }), status("locale", { configured: false })]);
    expect(html).toContain('data-state="ok"');
    expect(html).toContain('data-state="warn"');
    expect(html).not.toContain("rounded-full");
  });

  test("chip 帶插槽圖示（與市集卡片同一份插槽 → 圖示對照表）", () => {
    expect(extensionRack(PUBLIC_SLOTS)).toContain("assets/icons/");
  });

  test("未綁定的 chip 是 unset、而且不寫版本", () => {
    const html = extensionRack([
      status("auth", { bound: false, installationId: null, configured: null, version: null }),
    ]);
    expect(html).toContain('data-state="unset"');
    expect(html).not.toContain(">v1.");
  });

  test("有新版可用：加藍色 ↑ 角標，狀態底色照舊（不再整張轉藍）", () => {
    const html = extensionRack([
      status("auth", {
        update: {
          slot: "auth",
          name: "驗證插槽",
          cubeId: "official.auth.demo",
          fromVersion: "1.0.0",
          toVersion: "1.1.0",
          toVersionId: "cv_auth_110",
          blockedReason: null,
        },
      }),
    ]);
    expect(html).toContain("rack-chip-pin");
    expect(html).toContain('data-state="ok"');
    expect(html).toContain("有新版本 1.1.0");
    expect(html).not.toContain("border-info");
  });

  test("沒有新版時不畫更新角標", () => {
    const html = extensionRack(ALL_SLOTS);
    expect(html).not.toContain("rack-chip-pin");
    expect(html).not.toContain("有新版本");
  });
});

describe("機器人部位：有新版可更新（藍色光暈）", () => {
  const AI_UPDATE = {
    slot: "ai",
    name: "人工智慧插槽",
    cubeId: "official.ai.openai",
    fromVersion: "1.3.0",
    toVersion: "1.4.0",
    toVersionId: "ver-140",
    blockedReason: null,
  };

  function withUpdate(): SlotStatus[] {
    return BODY_ONLY.map((slot) => (slot.slot === "ai" ? { ...slot, version: "1.3.0", update: AI_UPDATE } : slot));
  }

  test("只有有更新的那個入口帶 data-update，狀態色照舊（綠的還是綠）", () => {
    const svg = robotSVG(withUpdate());
    expect(svg.match(/data-update="1"/g)).toHaveLength(1);
    // `ai` 在頭那一組，所以角標掛在頭；身體不受影響。
    expect(svg).toContain('data-zone="head" data-state="ok" data-update="1"');
    expect(svg).toContain('data-zone="platform" data-state="ok">');
    // 版本不只在顏色裡：tooltip 也講一次，看不到顏色的人還是知道。
    expect(svg).toContain("有 1 顆插槽可更新（人工智慧插槽 1.4.0）");
  });

  test("沒有新版時沒有任何入口標記", () => {
    expect(robotSVG(BODY_ONLY)).not.toContain('data-update="1"');
  });

  test("摘要多一段藍色的「可更新 N」，且不影響就緒判定", () => {
    const html = page(withUpdate());
    expect(html).toContain("可更新 1");
    expect(html).toContain("核心插槽全部就緒");
    // 圖例要說明藍色是什麼，不然只看到一圈藍光不知道意思。
    expect(html).toContain("有新版可更新");
  });
});

describe("平台綁定摘要", () => {
  test("核心插槽全綠但公開插槽異常 → 仍顯示全部就緒，異常另計", () => {
    // 公開插槽（core: false）：異常只算在自己那一排，不讓核心插槽變成「沒就緒」。
    const slots = [...BODY_ONLY, status("schedule-test", { error: "排程服務連不上", core: false })];
    const html = page(slots);
    expect(html).toContain("核心插槽全部就緒");
    expect(html).toContain("公開插槽異常 1");
    // 「異常 1」只應該出現在「公開插槽異常 1」裡，核心插槽那段不該有異常。
    expect(html).not.toContain(">異常 1<");
  });

  test("基本插槽有異常 → 顯示異常且不算就緒", () => {
    const slots = BODY_ONLY.map((slot) => ({ ...slot }));
    slots[0] = { ...slots[0]!, error: "版本已下架" };
    const html = page(slots);
    expect(html).not.toContain("核心插槽全部就緒");
    expect(html).toContain(">異常 1<");
  });

  test("有插槽沒填完必填設定 → 待設定，不算就緒", () => {
    const slots = BODY_ONLY.map((slot) => ({ ...slot }));
    slots[0] = { ...slots[0]!, configured: false };
    const html = page(slots);
    expect(html).toContain("待設定 1");
    expect(html).not.toContain("核心插槽全部就緒");
    // 待設定不是異常：紅字不該出現
    expect(html).not.toContain(">異常 1<");
  });
});

describe("插槽連結：一插槽一頁", () => {
  test("每個插槽（含 ai）都有自己的頁面", () => {
    for (const slot of ALL_SLOTS) {
      expect(slotHref(slot.slot)).toBe(`/bindings/${slot.slot}`);
    }
  });

  test("清單裡每一列都連到自己的插槽頁（頭兩顆、身體八顆）", () => {
    const html = slotDialogs(ALL_SLOTS);
    for (const slot of ALL_SLOTS.filter((item) => item.place !== "public")) {
      expect(html).toContain(`href="/bindings/${slot.slot}"`);
    }
    expect(html).not.toContain('href="/skills"');
    expect(html).not.toContain('href="/assistants"');
  });

  test("綁定頁只負責看：沒有表單，也沒有舊的錨點", () => {
    const html = page(ALL_SLOTS);
    expect(html).toContain('class="robot"');
    expect(html).toContain('href="/bindings/marketplace"');
    // 舊版把表單鋪在同一頁、靠 `#slot-<key>` 滾過去；現在一插槽一頁。
    expect(html).not.toContain('href="/bindings#slot-');
    expect(html).not.toContain('id="slot-');
    expect(html).not.toContain('action="/bindings/');
  });
});

describe("插槽設定頁", () => {
  function slotPage(key: string, patch: Partial<Parameters<typeof adminSlotPage>[0]> = {}): string {
    const slot = ALL_SLOTS.find((item) => item.slot === key)!;
    return adminSlotPage({
      user: USER,
      slot: key,
      def: slotDefinition(key),
      slotLabels: SLOT_LABELS,
      versions: [],
      installation: null,
      status: { ...slot, bound: false, installationId: null, configured: null },
      ...patch,
    });
  }

  /** 一個已綁定的安裝（AI 插槽的設定頁要看到表單，必須有安裝）。 */
  function installed(key: string, config: Record<string, unknown> = {}): Parameters<typeof adminSlotPage>[0]["installation"] {
    return {
      id: "inst-test",
      cubeVersionId: "cv-test",
      config,
      status: "active",
      isolationLevel: "worker",
      version: {
        id: "cv-test",
        cubeId: `official.${key}`,
        version: "1.0.0",
        type: key === "ai" ? "ai-cube" : `${key}-cube`,
        name: "測試 Cube",
        manifest: {} as never,
        zipPath: "",
        checksum: "",
        sizeBytes: 0,
        status: "published",
        publishedAt: null,
        createdAt: 0,
      },
    } as Parameters<typeof adminSlotPage>[0]["installation"];
  }

  test("兩個頁籤都連回同一個插槽頁", () => {
    for (const slot of ALL_SLOTS) {
      const html = slotPage(slot.slot);
      expect(html).toContain(`href="/bindings/${slot.slot}?tab=bind"`);
      expect(html).toContain(`href="/bindings/${slot.slot}?tab=config"`);
    }
  });

  test("綁定頁籤的版本表單送回同一個插槽的 POST", () => {
    for (const slot of ALL_SLOTS) {
      const html = slotPage(slot.slot, { tab: "bind" });
      expect(html).toContain(`action="/bindings/${slot.slot}"`);
    }
  });

  test("沒有開發者政策（三選一隨多租戶一起拿掉）", () => {
    // 單節點只有一台機器人：插槽綁了就是自己用，沒有「要不要外借」可以選。
    for (const slot of ALL_SLOTS) {
      const html = slotPage(slot.slot, { tab: "bind" });
      expect(html).not.toContain('name="developerAccess"');
      expect(html).not.toContain("開發者政策");
    }
  });

  test("核心插槽沒有「移除插槽」，選配插槽才有", () => {
    for (const slot of ALL_SLOTS) {
      const html = slotPage(slot.slot, { tab: "bind" });
      expect(html.includes(`action="/skeleton/slots/${slot.slot}/delete"`)).toBe(!slot.core);
    }
  });

  test("沒綁定時，設定頁籤請使用者先選版本", () => {
    const html = slotPage("agent", { tab: "config" });
    expect(html).toContain("先在「綁定與版本」頁籤選一個版本");
    expect(html).not.toContain('name="config"');
  });

  test("非 AI 插槽的設定頁籤是 Cube 的 JSON，送到 /settings", () => {
    const html = slotPage("agent", { tab: "config", installation: installed("agent", { foo: "bar" }) });
    expect(html).toContain('action="/bindings/agent/settings"');
    expect(html).toContain('name="config"');
    expect(html).toContain("foo");
  });

  /**
   * AI 插槽沒有任何專屬表單了：它走的是每一顆 Cube 都走的那條路 ——
   * 欄位來自那顆 Cube 的 `config.schema.json`。以前這裡有一份平台自己寫死的表單
   * （端點、模型、溫度、金鑰…），換一顆吃別的端點、用別把金鑰的 Cube 就失效。
   */
  function field(patch: Partial<ConfigField> & { key: string; label: string }): ConfigField {
    return {
      description: "",
      kind: "text",
      required: false,
      default: undefined,
      min: null,
      max: null,
      maxItems: null,
      options: [],
      optionsFrom: null,
      widget: null,
      widgetValid: true,
      writeOnly: false,
      group: "",
      immutable: false,
      ...patch,
    };
  }

  const AI_DOC: ConfigSchemaDoc = {
    title: "OpenAI 相容模型設定",
    description: "",
    fields: [
      field({ key: "baseUrl", label: "API 端點", kind: "url", required: true }),
      field({ key: "apiKey", label: "API Key", kind: "password", writeOnly: true, required: true }),
      field({ key: "model", label: "模型", optionsFrom: "models" }),
    ],
  };

  test("AI 插槽的設定頁也是 schema 欄位，不是 JSON", () => {
    const html = slotPage("ai", {
      tab: "config",
      installation: installed("ai", { baseUrl: "https://api.openai.com/v1", model: "gpt-4.1-mini" }),
      doc: AI_DOC,
      // v2.11.9：模型插槽的端點／模型是「從測過的模型挑一顆」決定的（hidden input），
      // 這一頁仍然是 schema 欄位，只是那兩格不再有可編輯的框。
      modelKind: "chat",
    });
    expect(html).toContain('action="/bindings/ai/settings"');
    for (const name of ["baseUrl", "model", "apiKey"]) {
      expect(html).toContain(`name="${name}"`);
    }
    expect(html).not.toContain('name="config"');
    // 端點與模型直接顯示在表單上，不必去翻 JSON。
    expect(html).toContain("https://api.openai.com/v1");
    expect(html).toContain("gpt-4.1-mini");
  });

  test("AI 設定頁沒有測試鈕：候選模型在「模型測試」頁測，設定頁只負責挑", () => {
    const html = slotPage("ai", {
      tab: "config",
      installation: installed("ai", {}),
      doc: AI_DOC,
      modelKind: "chat",
      canTest: true,
    });
    expect(html).not.toContain('formaction="/bindings/ai/test"');
    expect(html).not.toContain("測試連線");
  });

  test("模型清單由 Cube 提供：schema 宣告 x-options-source 就出現「抓取選項」", () => {
    const html = slotPage("ai", { tab: "config", installation: installed("ai", {}), doc: AI_DOC });
    expect(html).toContain("抓取選項");
    expect(html).toContain("&quot;source&quot;:&quot;models&quot;");
    expect(html).toContain("/bindings/ai/config/options");
  });

  test("測試結果畫回設定頁上方", () => {
    const html = slotPage("ai", {
      tab: "config",
      installation: installed("ai", {}),
      doc: AI_DOC,
      probe: { ok: false, message: "端點回應 401：invalid key" },
    });
    expect(html).toContain("alert-error");
    expect(html).toContain("invalid key");
  });

  test("沒有可選版本時提示先去 Cube 管理發布", () => {
    expect(slotPage("policy", { tab: "bind" })).toContain("沒有已發布的");
  });
});

/**
 * 市集的「已安裝」判定：Skill / Assistant 沒有版本維度，識別碼是 `<kind>.<slug>`。
 * 原本一律用 `<id>@<version>` 比對，導致 setup 已匯入的四項永遠顯示「下載並安裝」。
 *
 * 插槽不一樣：它是**就地更新**（同一個 key 換版本），所以比的是版本，舊版要能按
 * 「更新」。
 */
describe("市集已安裝判定", () => {
  const entry = (patch: Partial<Parameters<typeof adminMarketplacePage>[0]["entries"][number]> = {}) =>
    ({
      id: "skill.tone-formal",
      name: "正式語氣",
      version: "1.0.0",
      type: "skill",
      kind: "skill",
      description: "以正式、專業的繁體中文回覆。",
      sizeBytes: 100,
      checksum: "0".repeat(64),
      ...patch,
    }) as Parameters<typeof adminMarketplacePage>[0]["entries"][number];

  function page(
    entries: ReturnType<typeof entry>[],
    installedRefs: string[] = [],
    installedSlotVersions: Record<string, string> = {},
    extra: { filterType?: string | null; page?: number } = {},
  ): string {
    // 負向斷言只看得到畫面上的字：頁面資料（JSON）不算文案，見 `visibleHtml()`。
    return visibleHtml(
      adminMarketplacePage({
        user: USER,
        available: true,
        entries,
        installedRefs,
        installedSlotVersions,
        ...extra,
      }),
    );
  }

  test("已匯入的 Skill 顯示「已安裝」，不再給下載鈕", () => {
    const html = page([entry()], ["skill.tone-formal"]);
    expect(html).toContain("已安裝");
    expect(html).not.toContain("下載並安裝");
  });

  test("已匯入的 Assistant 顯示「已安裝」", () => {
    const html = page(
      [entry({ id: "assistant.page-helper", name: "頁面助手", type: "assistant", kind: "assistant" })],
      ["assistant.page-helper"],
    );
    expect(html).toContain("已安裝");
    expect(html).not.toContain("下載並安裝");
  });

  test("沒有版本資訊的 id 也能對上（不帶 @1.0.0）", () => {
    // 模擬「DB 裡有、但市集版本是別的字串」：識別碼只看 id，版本不影響判定。
    const html = page([entry({ version: "2.0.0" })], ["skill.tone-formal"]);
    expect(html).toContain("已安裝");
  });

  test("Cube 仍以 cubeId@version 判定，未安裝才給下載鈕", () => {
    const cube = entry({
      id: "official.ai.openai-compatible",
      name: "OpenAI 相容模型",
      type: "ai-cube",
      kind: "cube",
    });
    expect(page([cube], ["official.ai.openai-compatible@1.0.0"])).toContain("已安裝");
    // 版本不同 → 那是另一份，仍要能下載。
    expect(page([cube], ["official.ai.openai-compatible@0.9.0"])).toContain("下載並安裝");
  });

  test("未匯入的 Skill 仍有下載鈕", () => {
    expect(page([entry()])).toContain("下載並安裝");
  });

  test("中文主名下面那一行是英文副名，不是內部 id", () => {
    const html = page([entry({ name: "稽核插槽", nameEn: "audit-slot" })]);
    expect(html).toContain(">稽核插槽<");
    expect(html).toContain("audit-slot");
    // 內部 id 退到 tooltip，不再搶那一行小字。
    expect(html).toContain(`title="skill.tone-formal"`);
  });

  test("沒有 nameEn 的舊資源退回 id（不會留空一行）", () => {
    const html = page([entry({ id: "skill.legacy", nameEn: undefined })]);
    expect(html).toContain(">skill.legacy<");
  });

  test("插槽：裝了同一版顯示「已安裝」，舊版給「更新」", () => {
    const slot = entry({
      id: "official.slot.audit",
      name: "稽核插槽",
      type: "slot",
      kind: "slot",
    });
    const current = page([slot], [], { "official.slot.audit": "1.0.0" });
    expect(current).toContain("已安裝");
    expect(current).not.toContain("下載並安裝");

    const outdated = page([slot], [], { "official.slot.audit": "0.9.0" });
    expect(outdated).toContain("已安裝 v0.9.0");
    expect(outdated).toContain(">更新</button>");
  });

  test("類型標籤一律英文：插槽是 Slot，不是「插槽」", () => {
    const slot = entry({
      id: "official.slot.audit",
      name: "稽核插槽",
      type: "slot",
      kind: "slot",
    });
    const html = page([slot]);
    // 分類 chip 與卡片右上角的 badge 都是英文。
    expect(html).toContain(">Slot<span");
    expect(html).toContain('badge-sm">Slot</span>');
    expect(html).not.toContain(">插槽<");
  });

  test("分類篩選：只留該類型，其他類型不渲染", () => {
    const slot = entry({
      id: "official.slot.audit",
      name: "稽核插槽",
      type: "slot",
      kind: "slot",
    });
    const ai = entry({
      id: "official.ai.openai-compatible",
      name: "OpenAI 相容模型",
      type: "ai-cube",
      kind: "cube",
    });
    const html = page([slot, ai], [], {}, { filterType: "slot" });
    expect(html).toContain("稽核插槽");
    expect(html).not.toContain("OpenAI 相容模型");
    // 其他分類還是有入口（切回去不必按上一頁）。
    expect(html).toContain("/marketplace?type=ai-cube");

    const all = page([slot, ai]);
    expect(all).toContain("OpenAI 相容模型");
    expect(all).toContain(">All<span");
  });

  test("資源變多時分頁：一頁九張卡，第二頁接得住", () => {
    const many = Array.from({ length: 10 }, (_, index) =>
      entry({
        id: `skill.s${index + 1}`,
        name: `資源${String(index + 1).padStart(2, "0")}`,
        type: "skill",
        kind: "skill",
      }),
    );
    const first = page(many);
    expect(first).toContain("資源09");
    expect(first).not.toContain("資源10");
    expect(first).toContain("第 1 / 2 頁");
    expect(first).toContain("/marketplace?page=2");

    const second = page(many, [], {}, { page: 2 });
    expect(second).toContain("資源10");
    expect(second).not.toContain("資源09");
  });

  test("篩選後的頁碼超出範圍會夾回第一頁，不會空白", () => {
    const slot = entry({
      id: "official.slot.audit",
      name: "稽核插槽",
      type: "slot",
      kind: "slot",
    });
    const html = page([slot], [], {}, { page: 5 });
    expect(html).toContain("稽核插槽");
  });

  test("網址上的分類不存在時回到全部，不會停在空白頁", () => {
    const slot = entry({
      id: "official.slot.audit",
      name: "稽核插槽",
      type: "slot",
      kind: "slot",
    });
    const ai = entry({
      id: "official.ai.openai-compatible",
      name: "OpenAI 相容模型",
      type: "ai-cube",
      kind: "cube",
    });
    const html = page([slot, ai], [], {}, { filterType: "gone-cube" });
    expect(html).toContain("稽核插槽");
    expect(html).toContain("OpenAI 相容模型");
  });

  test("沒有說明的資源顯示提示，不留空白", () => {
    const html = page([entry({ description: undefined })]);
    expect(html).toContain("這個資源還沒有提供說明。");
  });
});


/**
 * 名稱的顯示方式：中文主名 ＋ 英文副名（小字）。
 *
 * 市集、擴充排、插槽頁三處都要有那一行英文，否則非中文使用者還是只能看中文。
 */
describe("英文副名（nameEn）", () => {
  test("擴充排的卡片有英文副名", () => {
    const html = page(ALL_SLOTS);
    expect(html).toContain("audit-slot");
    expect(html).toContain("audit-slot");
  });

  test("插槽頁的頁首有英文副名", () => {
    const slot = ALL_SLOTS.find((item) => item.slot === "db")!;
    const html = adminSlotPage({
      user: USER,
      slot: "db",
      def: slotDefinition("db"),
      slotLabels: SLOT_LABELS,
      versions: [],
      installation: null,
      status: { ...slot, bound: false, installationId: null, configured: null },
    });
    expect(html).toContain("資料庫插槽");
    expect(html).toContain("db-slot");
  });
});
