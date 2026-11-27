/**
 * 機器人與眼睛的狀態語義（平台規劃書 §5.1／§5.3）。
 *
 * 重點：**眼睛只代表核心插槽能不能運作** —— 只看身上的插槽（七個核心），
 * 下方擴充排（`place: "rack"`）的選配插槽壞掉不影響眼睛，只讓自己那張卡轉紅、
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
import { adminMarketplacePage, adminOverviewPage, adminSlotPage } from "./admin";
import { eyeState, extensionRack, robotSVG, type RobotState } from "./robot";
import { visibleHtml } from "./test-helpers";

const USER: SessionUser = {
  id: "u-test",
  email: "test@example.com",
  displayName: "測試",
  role: "system_admin",
  status: "active",
  workspaceId: null,
  workspaceSlug: null,
};

/** 可開放工作區繼承的插槽（與官方插槽定義一致）。 */
const INHERITABLE = new Set(["ai", "agent", "policy"]);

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
    place: patch.place ?? "rack",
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
 * 九個官方插槽的狀態（七個核心 ＋ marketplace、audit 兩個選配）。
 *
 * 順序與 `place` 都跟 `cubes/resources/official/slot.*.json` 一致：
 * 身上六個部位 ＋ 右腳旁的鬧鐘（schedule）；marketplace 與 audit 在擴充排。
 */
const ALL_SLOTS: SlotStatus[] = [
  status("ai", { name: "人工智慧插槽", place: "head" }),
  status("agent", { name: "代理插槽", place: "body" }),
  status("db", { name: "資料庫插槽", place: "footLeft" }),
  status("store", { name: "儲存插槽", place: "footRight" }),
  status("auth", { name: "驗證插槽", place: "badgeLeft" }),
  status("policy", { name: "政策插槽", place: "badgeRight" }),
  { ...status("marketplace", { name: "市集插槽" }), core: false },
  status("schedule", { name: "排程插槽", place: "clockRight" }),
  {
    ...status("audit", { name: "稽核插槽" }),
    core: false,
    extraLinks: [{ href: "/admin/audit", label: "稽核紀錄" }],
  },
];

/** 核心插槽的 key（身上的位置），不含 rack。 */
const BASE_SLOTS = ALL_SLOTS.filter((slot) => slot.place !== "rack").map((slot) => slot.slot);

const BODY_ONLY = ALL_SLOTS.filter((slot) => slot.place !== "rack");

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
    inheritable: INHERITABLE.has(key),
    place: slot.place,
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
    stats: { cubes: 0, skills: 0, assistants: 0, runs7d: 0, workspaces: 1 },
    runs: [],
    systemDbPath: "/tmp/platform.db",
  });
}

describe("eyeState", () => {
  test("七個核心插槽都未綁定 → 灰", () => {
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
  test("眼睛只吃身上的核心插槽（選配插槽不進來）", () => {
    expect(robotSVG(BODY_ONLY)).toContain('data-eye="ok"');
  });

  test("擴充插槽異常不會讓眼睛變色，也不會被畫到身上", () => {
    const slots = [
      ...BODY_ONLY,
      status("schedule-test", { error: "排程服務連不上" }),
    ];
    const svg = robotSVG(slots);
    expect(svg).toContain('data-eye="ok"');
    expect(svg).not.toContain('data-slot="schedule-test"');
  });

  test("左右手是捷徑：固定綠色，但不會把眼睛點亮", () => {
    // 七個核心插槽全部未綁 → 眼睛灰；兩隻手仍然綠（它們沒有東西可以綁）。
    const svg = robotSVG(
      BODY_ONLY.map((slot) => ({
        ...slot,
        bound: false,
        installationId: null,
        configured: null,
      })),
    );
    expect(svg).toContain('data-eye="unset"');
    for (const link of ["skills", "assistants"]) {
      expect(svg).toMatch(
        new RegExp(`<g class="part part-hand\\w+" data-link="${link}" data-state="ok">`),
      );
    }
    // 手不是插槽：沒有 data-slot，所以既不算「x / 6」，也不進 `states`。
    expect(svg).not.toContain('data-slot="skills"');
    expect(svg).toContain("不需要綁定");
  });
});

describe("擴充排", () => {
  test("沒有擴充插槽時顯示占位說明", () => {
    expect(extensionRack(BODY_ONLY)).toContain("擴充插槽");
  });

  test("有擴充插槽時渲染 chip 與狀態，且異常只在 chip 上", () => {
    const html = extensionRack([status("schedule-test", { error: "排程服務連不上" })]);
    expect(html).toContain('href="/bindings/schedule-test"');
    expect(html).toContain("排程服務連不上");
    expect(html).toContain('data-state="error"');
  });

  test("audit chip 多一個「稽核紀錄」連結（那一頁不在選單裡）", () => {
    const html = extensionRack(ALL_SLOTS);
    expect(html).toContain('href="/admin/audit"');
    expect(html).toContain("稽核紀錄");
    // 只是多一條連結，插槽本身的綁定頁還是在。
    expect(html).toContain('href="/bindings/audit"');
    // 只有 audit 有附屬頁面，marketplace 不會跟著多一條。
    expect(html.match(/class="rack-chip-link"/g)).toHaveLength(1);
    // 連結在 chip **裡面**（狀態下方、版本頁腳上方），不是掛在晶片外面：
    // 插槽帶好幾條連結時，掛外面會把整排往下拉長。
    const audit = ALL_SLOTS.find((slot) => slot.slot === "audit")!;
    const one = extensionRack([audit]);
    const main = one.indexOf('class="rack-chip-main"');
    const link = one.indexOf('class="rack-chip-link"');
    const version = one.indexOf('class="rack-chip-version"');
    expect(main).toBeGreaterThan(-1);
    expect(link).toBeGreaterThan(main);
    expect(version).toBeGreaterThan(link);
    expect(one).not.toContain('<a class="rack-chip"');
  });

  test("一個插槽可以帶多條附屬連結：照定義順序一條一行往下疊", () => {
    const multi: SlotStatus = {
      ...status("audit", { name: "稽核插槽" }),
      extraLinks: [
        { href: "/admin/audit", label: "稽核紀錄" },
        { href: "/admin/audit/export", label: "匯出稽核" },
        { href: "/admin/audit/stats", label: "稽核統計" },
      ],
    };
    const html = extensionRack([multi]);
    expect(html.match(/class="rack-chip-link"/g)).toHaveLength(3);
    const first = html.indexOf("稽核紀錄");
    const second = html.indexOf("匯出稽核");
    const third = html.indexOf("稽核統計");
    expect(first).toBeGreaterThan(-1);
    expect(second).toBeGreaterThan(first);
    expect(third).toBeGreaterThan(second);
    // 三條都在同一張 chip 裡、版本頁腳之前：chip 往下長高，頁腳永遠貼底。
    expect(html.match(/class="rack-chip"/g)).toHaveLength(1);
    expect(html.indexOf('class="rack-chip-version"')).toBeGreaterThan(third);
    // 標籤太長會被省略號截掉，所以每一條都帶 title。
    expect(html).toContain('title="稽核紀錄"');
  });

  test("沒有附屬連結時不畫容器，也不留一條空的虛線", () => {
    const html = extensionRack([status("marketplace")]);
    expect(html).not.toContain("rack-chip-links");
  });

  test("已綁定的晶片寫出綁定哪顆 Cube，不是只寫「已就緒」", () => {
    // 「已就緒」單獨看會像「還沒綁定」，擴充插槽尤其容易誤會。
    const bound = extensionRack([status("audit", { name: "稽核插槽", cubeName: "JSONL 稽核日誌" })]);
    expect(bound).toContain("已就緒");
    expect(bound).toContain('class="rack-chip-bound"');
    expect(bound).toContain("綁定 JSONL 稽核日誌");
    expect(bound).toContain("稽核插槽（audit-slot）：已就緒，綁定 JSONL 稽核日誌");

    // 未綁定時不畫那一行，卡片就是灰色的「未綁定」。
    const unbound = extensionRack([
      status("audit", { name: "稽核插槽", bound: false, installationId: null, cubeName: null, version: null }),
    ]);
    expect(unbound).toContain("未綁定");
    expect(unbound).not.toContain("rack-chip-bound");
  });

  test("擴充排有自己的小標與數量", () => {
    // 擴充排有兩個選配插槽（市集、稽核）→ 小標旁邊寫 2。
    expect(extensionRack(ALL_SLOTS)).toMatch(/擴充插槽<\/span>\s*<span[^>]*>2<\/span>/);
    // 數量是算出來的，不是寫死的：三個 rack 插槽就寫 3。
    const threeRack = [status("audit"), status("sandbox"), status("backup")];
    expect(extensionRack(threeRack)).toMatch(/擴充插槽<\/span>\s*<span[^>]*>3<\/span>/);
  });

  test("只有核心插槽佔身上的位子；市集退到擴充排", () => {
    const html = extensionRack(ALL_SLOTS);
    // 市集是選配（v1.3.0 起 `place: "rack"`），所以它在擴充排、不在身上。
    expect(html).toContain('href="/bindings/marketplace"');
    expect(html).not.toContain('href="/bindings/schedule"');
    const svg = robotSVG(ALL_SLOTS);
    expect(svg).toContain('class="part part-clockRight" data-slot="schedule"');
    expect(svg).not.toContain("part-bagLeft");
  });

  test("底色就是狀態：data-state 跟著插槽狀態，不再畫狀態圓點", () => {
    // chip 的框與底都由 `[data-state]` 決定（`services/uno.ts` 的 RACK_CSS），
    // 所以這裡驗的是「狀態有沒有傳到 chip 上」—— 圓點是上一版的做法，不該再出現。
    const html = extensionRack([
      status("audit", { version: "1.1.0" }),
      status("marketplace", { place: "rack", configured: false },
      ),
    ]);
    expect(html).toContain('data-state="ok"');
    expect(html).toContain('data-state="warn"');
    expect(html).not.toContain("rounded-full");
  });

  test("chip 帶插槽圖示（與市集卡片同一份插槽 → 圖示對照表）", () => {
    const html = extensionRack(ALL_SLOTS);
    expect(html).toContain('src="/assets/icons/audit.png"');
  });

  test("身上每個插槽的 tooltip 講的是自己的位置", () => {
    const svg = robotSVG(ALL_SLOTS);
    expect(svg).toContain("排程插槽（右腳旁）");
    // 市集現在是擴充排的 chip，不是身上的部位，所以沒有部位 tooltip。
    expect(svg).not.toContain("市集插槽（");
  });

  test("未綁定的 chip 是 unset、而且不寫版本", () => {
    const html = extensionRack([
      status("audit", { bound: false, installationId: null, configured: null, version: null }),
    ]);
    expect(html).toContain('data-state="unset"');
    expect(html).not.toContain(">v1.");
  });

  test("有新版可用：加藍色 ↑ 角標，狀態底色照舊（不再整張轉藍）", () => {
    const html = extensionRack([
      status("audit-test", {
        place: "rack",
        update: {
          slot: "audit-test",
          name: "稽核插槽",
          cubeId: "official.audit.demo",
          fromVersion: "1.0.0",
          toVersion: "1.1.0",
          toVersionId: "cv_audit_110",
          blockedReason: null,
        },
      }),
    ]);
    // 藍＝加註：角標在，狀態（ok）也在，兩個一起成立。
    expect(html).toContain("rack-chip-pin");
    expect(html).toContain('data-state="ok"');
    // 文字也講一次，不靠顏色（滑過或讀螢幕的人都拿得到版本）。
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
  const DB_UPDATE = {
    slot: "db",
    name: "資料庫插槽",
    cubeId: "official.db.mariadb",
    fromVersion: "1.3.0",
    toVersion: "1.4.0",
    toVersionId: "ver-140",
    blockedReason: null,
  };

  function withUpdate(): SlotStatus[] {
    return BODY_ONLY.map((slot) => (slot.slot === "db" ? { ...slot, version: "1.3.0", update: DB_UPDATE } : slot));
  }

  test("只有有更新的那個部位帶 data-update，狀態色照舊（綠的還是綠）", () => {
    const svg = robotSVG(withUpdate());
    expect(svg.match(/data-update="1"/g)).toHaveLength(1);
    expect(svg).toContain('data-slot="db" data-state="ok" data-update="1"');
    // 版本不只在顏色裡：tooltip 也講一次，看不到顏色的人還是知道。
    expect(svg).toContain("有新版本 1.4.0（目前 1.3.0）");
  });

  test("沒有新版時沒有任何部位標記", () => {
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
  test("基本插槽全綠但擴充插槽異常 → 仍顯示全部就緒，異常另計", () => {
    const slots = [...BODY_ONLY, status("schedule-test", { error: "排程服務連不上" })];
    const html = page(slots);
    expect(html).toContain("核心插槽全部就緒");
    expect(html).toContain("擴充插槽異常 1");
    // 「異常 1」只應該出現在「擴充插槽異常 1」裡，基本插槽那段不該有異常。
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

  test("機器人身上每個部位都連到自己的插槽頁", () => {
    const svg = robotSVG(ALL_SLOTS);
    for (const slot of BODY_ONLY) {
      expect(svg).toContain(`href="/bindings/${slot.slot}"`);
    }
    // 左右手仍是原有的管理頁，不會被當成插槽。
    expect(svg).toContain('href="/skills"');
    expect(svg).toContain('href="/assistants"');
  });

  test("`handLink: false` 時手照畫，只是不包連結（骨架頁用）", () => {
    const svg = robotSVG(ALL_SLOTS, { handLink: false });
    // 手還在 —— 切掉會變成斷手。
    expect(svg).toContain("part part-handLeft");
    expect(svg).toContain("part part-handRight");
    // 但不再包成連結：點下去不會跳頁、不進 Tab 順序、沒有 hover。
    expect(svg).not.toContain('href="/skills"');
    expect(svg).not.toContain('href="/assistants"');
    // 插槽部位照舊有連結。
    expect(svg).toContain('href="/bindings/ai"');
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
      developerAccess: "off",
      status: { ...slot, bound: false, installationId: null, configured: null },
      ...patch,
    });
  }

  /** 一個已綁定的安裝（AI 插槽的設定頁要看到表單，必須有安裝）。 */
  function installed(key: string, config: Record<string, unknown> = {}): Parameters<typeof adminSlotPage>[0]["installation"] {
    return {
      id: "inst-test",
      workspaceId: null,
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

  test("只有可繼承的插槽顯示開發者政策（三選一，由插槽定義決定）", () => {
    for (const slot of ALL_SLOTS) {
      const html = slotPage(slot.slot, { tab: "bind" });
      expect(html.includes('name="developerAccess"')).toBe(INHERITABLE.has(slot.slot));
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

  test("AI 插槽的設定頁籤是有名字的欄位，不是 JSON", () => {
    const html = slotPage("ai", {
      tab: "config",
      installation: installed("ai", { baseUrl: "https://api.openai.com/v1", model: "gpt-4.1-mini" }),
      hasSecret: true,
    });
    expect(html).toContain('action="/bindings/ai/settings"');
    for (const name of ["baseUrl", "model", "temperature", "maxTokens", "apiKey", "extraBody"]) {
      expect(html).toContain(`name="${name}"`);
    }
    expect(html).not.toContain('name="config"');
    expect(html).toContain("金鑰已設定");
    // 端點與模型直接顯示在表單上，不必去翻 JSON。
    expect(html).toContain("https://api.openai.com/v1");
    expect(html).toContain("gpt-4.1-mini");
  });

  test("AI 設定頁有「測試設定」鈕，送到 /test", () => {
    const html = slotPage("ai", { tab: "config", installation: installed("ai", {}), hasSecret: false });
    expect(html).toContain('formaction="/bindings/ai/test"');
    expect(html).toContain("測試設定");
    expect(html).toContain("金鑰未設定");
  });

  test("AI 設定頁有「抓取模型」鈕，抓到的清單換成下拉選單", () => {
    const html = slotPage("ai", { tab: "config", installation: installed("ai", {}), hasSecret: false });
    // 一顆按鈕，打的是同一條 JSON 路由（不是重畫整頁）。
    expect(html).toContain("抓取模型");
    expect(html).toContain("/bindings/ai/models");
    // 文字框與下拉選單共用 name=model，靠 disabled 互斥；沒有 JS 時看得到文字框。
    expect(html).toContain('x-ref="modelInput"');
    expect(html).toContain('x-ref="modelSelect"');
    expect(html).toContain("改為手動輸入");
    expect(html).toContain("aiModelPicker");
  });

  test("測試結果畫回設定頁上方", () => {
    const html = slotPage("ai", {
      tab: "config",
      installation: installed("ai", {}),
      probe: { ok: false, message: "端點回應 401：invalid key" },
    });
    expect(html).toContain("alert-error");
    expect(html).toContain("invalid key");
  });

  test("存過的額外請求參數畫成縮排 JSON，而且有一鍵關思考", () => {
    const html = slotPage("ai", {
      tab: "config",
      installation: installed("ai", {
        extraBody: { chat_template_kwargs: { enable_thinking: false } },
      }),
      hasSecret: true,
    });
    // 縮排 JSON：管理員要看得懂自己存了什麼，而不是一長串。
    expect(html).toContain("&quot;chat_template_kwargs&quot;: {");
    expect(html).toContain("&quot;enable_thinking&quot;: false");
    // Qwen3 關思考是最常見的一組，不該逼人背 JSON。
    expect(html).toContain("關閉 Qwen3 思考");
    expect(html).toContain("fillNoThinking");
  });

  test("沒填額外請求參數時那一格是空的（不是「{}」）", () => {
    const html = slotPage("ai", {
      tab: "config",
      installation: installed("ai", { baseUrl: "https://api.openai.com/v1", model: "gpt-4.1-mini" }),
      hasSecret: true,
    });
    const box = html.slice(html.indexOf('name="extraBody"'));
    const textarea = box.slice(box.indexOf(">") + 1, box.indexOf("</textarea>"));
    expect(textarea.trim()).toBe("");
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
      developerAccess: "off",
      status: { ...slot, bound: false, installationId: null, configured: null },
    });
    expect(html).toContain("資料庫插槽");
    expect(html).toContain("db-slot");
  });
});
