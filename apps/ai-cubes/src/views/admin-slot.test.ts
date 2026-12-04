/**
 * 插槽設定頁的外框（平台規劃書 §5.2：設定屬於已綁定的安裝）。
 *
 * 這裡測的是一個曾經壞掉的東西：`configFormFields()` 只回欄位、不含 `<form>`
 * （`views/cube-settings.ts` 的契約），如果 `adminSlotPage` 直接把它塞進頁面，
 * 欄位會裸著畫出來 —— **沒有表單、也沒有儲存鈕**，填完沒有下一步。所以每一條
 * 「有欄位就要有送出鈕」的斷言都不是形式主義。
 */

import { describe, expect, test } from "bun:test";
import type { ConfigField, ConfigSchemaDoc } from "@aicubes/cube-loader";
import type { InstallationView } from "@aicubes/kernel";
import type { CubeVersionRecord, SessionUser, SlotDefinition } from "@aicubes/shared";
import { adminSlotPage } from "./admin";
import type { SlotStatus } from "../services/bootstrap";

const USER: SessionUser = {
  id: "u-test",
  email: "test@example.com",
  displayName: "測試",
  role: "owner",
  status: "active",
};

/**
 * 插槽定義（測試替身）。
 *
 * 正式流程裡它來自 `slots`（市集安裝的），但 `adminSlotPage` 是純字串函式、
 * 只吃傳進來的 `def` —— 所以這裡直接寫出「已安裝的樣子」，不必開資料庫。
 */
function slotDefinition(key: string): SlotDefinition {
  const base = {
    key,
    nameEn: `${key}-slot`,
    hint: "",
    core: true,
    capabilities: [],
    extraLinks: [],
  };
  if (key === "audit") {
    return {
      ...base,
      name: "稽核插槽",
      cubeType: "audit-cube",
      core: false,
      place: "platform",
      capabilities: [{ capability: "audit.entry", version: "^1.0" }],
      extraLinks: [{ href: "/admin/audit", label: "稽核紀錄" }],
    };
  }
  return {
    ...base,
    name: "資料庫插槽",
    cubeType: "db-cube",
    place: "dev",
    capabilities: [{ capability: "db.provider", version: "^1.0" }],
  };
}

/** 插槽 key → 名字；正式流程由路由查 `slots` 後傳入。 */
const SLOT_LABELS: Record<string, string> = {
  db: "資料庫插槽",
  audit: "稽核插槽",
};

function field(patch: Partial<ConfigField> & { key: string; label: string }): ConfigField {
  return {
    description: "",
    kind: "text",
    required: false,
    default: undefined,
    min: null,
    max: null,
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

const DOC: ConfigSchemaDoc = {
  title: "資料庫連線",
  description: "資料留在你自己的伺服器上。",
  fields: [
    field({ key: "host", label: "主機", required: true }),
    field({ key: "port", label: "連接埠", kind: "integer", default: 3306 }),
    field({ key: "password", label: "密碼", kind: "password", writeOnly: true }),
  ],
  // 寫得進去、讀不出來的欄位（以前是 manifest 宣告的 secrets）現在就是一個 writeOnly 的普通欄位。
  // 金鑰這種東西沒有專屬欄位型別，平台也不會多知道一個字。
};

const INSTALLATION = {
  id: "inst-test",
  cubeVersionId: "ver-test",
  config: { host: "db.local", port: 3306 },
  status: "active",
  isolationLevel: "process",
  version: {
    id: "ver-test",
    cubeId: "official.db.mariadb",
    version: "1.3.0",
    type: "db-cube",
    name: "MariaDB",
    manifest: { name: "MariaDB", version: "1.3.0", type: "db-cube", entry: "dist/index.js" },
    zipPath: "/tmp/x.zip",
    checksum: "x",
    sizeBytes: 1,
    status: "published",
    publishedAt: 1,
    createdAt: 1,
  },
} as unknown as InstallationView;

function page(extra: Partial<Parameters<typeof adminSlotPage>[0]>): string {
  return adminSlotPage({
    user: USER,
    slot: "db",
    def: slotDefinition("db"),
    slotLabels: SLOT_LABELS,
    tab: "config",
    versions: [],
    installation: INSTALLATION,
    ...extra,
  });
}

describe("插槽設定頁：schema 欄位表單", () => {
  test("有 schema 就要有 <form> 與「儲存設定」鈕，而且 POST 回同一個插槽", () => {
    const html = page({ doc: DOC, values: { host: "db.local", port: 3306 } });
    expect(html).toContain('action="/bindings/db/settings"');
    expect(html).toContain('method="post"');
    expect(html).toContain(">儲存設定</button>");
    // 欄位本身（含金鑰欄位）也要在表單裡，否則存檔時會被當成「使用者清空它」。
    expect(html).toContain('name="host"');
    expect(html).toContain('name="password"');
    // 沒有錯誤時不該出現紅字警報。
    expect(html).not.toContain("alert-error");
  });

  test("標題與說明來自 cube 的 schema，不是平台寫死", () => {
    const html = page({ doc: DOC });
    expect(html).toContain("資料庫連線");
    expect(html).toContain("資料留在你自己的伺服器上。");
  });

  test("驗證失敗時把每一條錯誤都列出來，並回填使用者剛打的值", () => {
    const html = page({
      doc: DOC,
      values: { host: "db.local", port: "abc" },
      configErrors: ["「連接埠」必須是數字", "「密碼」尚未設定"],
    });
    expect(html).toContain("有 2 項要修正，這次沒有存進去");
    expect(html).toContain("「連接埠」必須是數字");
    expect(html).toContain("「密碼」尚未設定");
    // 回填的是使用者送出的值（host=db.local），不是已存的設定。
    expect(html).toContain('value="db.local"');
    // 錯誤畫面照樣要能再送一次，不然修完就卡住了。
    expect(html).toContain(">儲存設定</button>");
  });

  test("讀不到 schema 時退回 JSON，但仍然要有儲存鈕，並說出原因", () => {
    const html = page({ doc: null, schemaError: "找不到 config.schema.json" });
    expect(html).toContain('name="config"');
    expect(html).toContain(">儲存設定</button>");
    expect(html).toContain("讀不到這顆 Cube 的設定表單");
    expect(html).toContain("找不到 config.schema.json");
  });

  test("還沒綁定時沒有表單，只有一句話說明先去綁定", () => {
    const html = adminSlotPage({
      user: USER,
      slot: "db",
      def: slotDefinition("db"),
      slotLabels: SLOT_LABELS,
      tab: "config",
      versions: [],
      installation: null,
    });
    expect(html).not.toContain('action="/bindings/db/settings"');
    expect(html).toContain("先在「綁定與版本」頁籤選一個版本");
  });
});

describe("插槽頁：附屬頁面（extraLinks）", () => {
  test("定義了幾條就在標題列給幾顆按鈕（多條不必改程式）", () => {
    const html = page({
      slot: "audit",
      def: {
        ...slotDefinition("audit"),
        extraLinks: [
          { href: "/admin/audit", label: "稽核紀錄" },
          { href: "/admin/audit/export", label: "匯出稽核" },
        ],
      },
    });
    expect(html).toContain('href="/admin/audit"');
    expect(html).toContain('href="/admin/audit/export"');
    expect(html).toContain("稽核紀錄");
    expect(html).toContain("匯出稽核");
  });

  test("定義裡沒有附屬頁面時，標題列就不多按鈕", () => {
    const html = page({ slot: "db" });
    expect(html).not.toContain("稽核紀錄");
    expect(html).not.toContain('href="/admin/audit"');
  });
});

describe("插槽頁：綁定中的 Cube 有新版", () => {
  const BASE: SlotStatus = {
    slot: "db",
    name: "資料庫插槽",
    nameEn: "db-slot",
    hint: "",
    cubeType: "db-cube",
    place: "dev",
    core: true,
    bound: true,
    installationId: "inst-test",
    cubeName: "official.db.sqlite",
    configured: null,
    error: null,
    version: "1.3.0",
    update: null,
    extraLinks: [],
  };

  test("可以更新的插槽：講清楚從哪一版到哪一版，並給「更新」按鈕", () => {
    const html = page({
      tab: "bind",
      status: {
        ...BASE,
        update: {
          slot: "db",
          name: "資料庫插槽",
          cubeId: "official.db.mariadb",
          fromVersion: "1.3.0",
          toVersion: "1.4.0",
          toVersionId: "ver-140",
          blockedReason: null,
        },
      },
    });
    expect(html).toContain("有新版本 1.4.0（目前 1.3.0）");
    expect(html).toContain('action="/bindings/update"');
    expect(html).toContain('name="slot" value="db"');
    // 更新會沿用設定與金鑰，這句話要在畫面上（不然管理員不敢按）。
    expect(html).toContain("沿用現在的設定與金鑰");
  });

  test("被阻擋的插槽（db）只說明原因，不給會失敗的按鈕", () => {
    const html = page({
      tab: "bind",
      status: {
        ...BASE,
        update: {
          slot: "db",
          name: "資料庫插槽",
          cubeId: "official.db.mariadb",
          fromVersion: "1.3.0",
          toVersion: "1.4.0",
          toVersionId: "ver-140",
          blockedReason: "資料庫插槽要手動改綁：換版本等於換掉 App 的資料庫，請從插槽頁處理",
        },
      },
    });
    expect(html).toContain("有新版本 1.4.0（目前 1.3.0）");
    expect(html).toContain("換掉 App 的資料庫");
    expect(html).not.toContain('action="/bindings/update"');
  });

  test("沒有新版時不畫更新提示", () => {
    const html = page({ tab: "bind", status: BASE });
    expect(html).not.toContain("有新版本");
  });
});

describe("插槽設定頁：測試連線", () => {
  test("cube 有 probe() 時，測試鈕用 formaction 送同一個表單（不必另存一次）", () => {
    const html = page({ doc: DOC, canTest: true });
    expect(html).toContain('formaction="/bindings/db/test"');
    expect(html).toContain(">測試連線</button>");
    // 測試是第二顆送出鈕，不是另一張表單：表單值才送得到。
    expect(html).toContain(">儲存設定</button>");
  });

  test("cube 沒有 probe() 時不畫測試鈕", () => {
    const html = page({ doc: DOC, canTest: false });
    expect(html).not.toContain(">測試連線</button>");
    expect(html).toContain(">儲存設定</button>");
  });

  test("測試結果：成功時把 details 畫出來", () => {
    const html = page({
      doc: DOC,
      canTest: true,
      probe: {
        ok: true,
        message: "連線成功",
        details: [
          { label: "伺服器", value: "MariaDB 11.8" },
          { label: "向量檢索", value: "可用（cosine）" },
        ],
      },
    });
    expect(html).toContain("連線成功");
    expect(html).toContain("MariaDB 11.8");
    expect(html).toContain("向量檢索");
    expect(html).toContain("alert-success");
  });

  test("測試失敗的 followUp 會變成一顆按鈕：只有按下它才帶 confirm", () => {
    const html = page({
      doc: DOC,
      canTest: true,
      probe: {
        ok: false,
        message: "找不到資料庫「a」",
        details: [],
        followUp: {
          label: "建立資料庫 a",
          name: "createDatabase",
          payload: { database: "a" },
          question: "伺服器上沒有資料庫「a」。現在建立嗎？",
        },
      },
    });
    expect(html).toContain("alert-error");
    expect(html).toContain("找不到資料庫「a」");
    expect(html).toContain("現在建立嗎");
    // confirm 是「按鈕的 name/value」而不是 hidden：按「測試連線」時不會被帶上，
    // 才不會出現「測一下就順便建立資料庫」。
    expect(html).toContain('name="confirm" value="createDatabase"');
    // payload 原樣送回 cube（平台不懂它的內容）。
    expect(html).toContain("confirmPayload");
    expect(html).toContain("&quot;database&quot;");
  });
});

/**
 * 綁定頁的插槽依賴（`requiresSlots`，平台規劃書 §4.3）。
 *
 * 畫面要能回答「為什麼這顆 Cube 選不動」：`<option>` 停用 + 寫缺哪個插槽，
 * 上方再一段警示連到那個插槽的綁定頁。真正擋人的是路由與契約驗證，但沒有
 * 這一層，管理員只會看到一個選了沒反應的下拉選單。
 */
describe("插槽綁定頁：缺必要插槽的版本", () => {
  const AUDIT_DB = {
    id: "ver-audit-db",
    cubeId: "official.audit.db",
    version: "1.0.0",
    type: "audit-cube",
    name: "DB 稽核日誌",
    manifest: {
      name: "DB 稽核日誌",
      version: "1.0.0",
      type: "audit-cube",
      requiresSlots: ["db"],
    },
    zipPath: "/tmp/x.zip",
    checksum: "x",
    sizeBytes: 1,
    status: "published",
    publishedAt: 1,
    createdAt: 1,
  } as unknown as CubeVersionRecord;

  const AUDIT_JSONL = {
    ...AUDIT_DB,
    id: "ver-audit-jsonl",
    cubeId: "official.audit.jsonl",
    name: "JSONL 稽核日誌",
    manifest: { name: "JSONL 稽核日誌", version: "1.0.0", type: "audit-cube" },
  } as unknown as CubeVersionRecord;

  function bindPage(extra: Partial<Parameters<typeof adminSlotPage>[0]>): string {
    return adminSlotPage({
      user: USER,
      slot: "audit",
      def: slotDefinition("audit"),
      slotLabels: SLOT_LABELS,
      tab: "bind",
      versions: [AUDIT_DB, AUDIT_JSONL],
      installation: null,
      ...extra,
    });
  }

  test("缺插槽的版本被停用、寫出缺哪一個，並連到那個插槽的綁定頁", () => {
    const html = bindPage({ missingSlots: { "ver-audit-db": [{ slot: "db", installed: true }] } });
    expect(html).toContain("disabled>DB 稽核日誌 · 1.0.0（需先綁定 db）");
    // 不缺的版本不受影響。
    expect(html).toContain(">JSONL 稽核日誌 · 1.0.0</option>");
    expect(html).toContain("有些版本現在不能選用");
    expect(html).toContain('href="/bindings/db?tab=bind">資料庫插槽');
  });

  test("沒有提供插槽要求的 API 的版本也被停用，並寫出缺哪個 API", () => {
    const html = bindPage({
      missingCapabilities: { "ver-audit-jsonl": ["audit.entry"] },
    });
    expect(html).toContain(
      "disabled>JSONL 稽核日誌 · 1.0.0（缺少插槽要求的 API audit.entry）",
    );
    expect(html).toContain("有些版本現在不能選用");
    expect(html).toContain("沒有提供插槽要求的 API");
    // 插槽要求本身也寫在選單下面，管理員知道「為什麼這個 API 是必要的」。
    expect(html).toContain("這個插槽要求");
    expect(html).toContain("audit.entry@^1.0");
  });

  test("現在綁著的那個版本即使缺插槽也不鎖（要看得出正在用的是哪個）", () => {
    const bound = {
      ...INSTALLATION,
      cubeVersionId: "ver-audit-db",
      version: AUDIT_DB,
    } as unknown as InstallationView;
    const html = bindPage({
      installation: bound,
      missingSlots: { "ver-audit-db": [{ slot: "db", installed: true }] },
    });
    expect(html).toContain('value="ver-audit-db" selected >');
    expect(html).not.toContain("disabled>DB 稽核日誌");
  });

  test("沒有缺插槽的版本時不畫警示", () => {
    const html = bindPage({});
    expect(html).not.toContain("有些版本現在不能選用");
    expect(html).not.toContain("disabled>");
  });
});

/**
 * 「貼金鑰 → 按測試 → 按儲存」這條路上，畫面上那一格不能自己消失。
 *
 * 金鑰欄平常一律空的（已存的值不回填），但**這一輪剛打的那個**要留在畫面上：
 * 測試會把整頁重畫一次，不留就等於使用者接著按儲存時送出空白 —— 設定存進去了、
 * 金鑰沒存，插槽永遠停在待設定。
 *
 * 這件事跟「AI 插槽」無關：任何 cube 只要在 schema 裡宣告 `writeOnly` 欄位，
 * 走的就是同一條路（以前 AI 有一份平台自己寫死的表單，現在沒有了）。
 */
describe("插槽設定頁：金鑰欄的回填與「存了但沒完成」的提醒", () => {
  test("回填剛打的金鑰，已存的那個不回填（只有提示）", () => {
    const typed = page({ doc: DOC, values: { host: "db.local", port: 3306, password: "p@ss" } });
    expect(typed).toContain('name="password"');
    expect(typed).toContain('value="p@ss"');

    const stored = page({
      doc: DOC,
      values: { host: "db.local", port: 3306 },
      presentSecrets: ["password"],
    });
    expect(stored).toContain('name="password"');
    expect(stored).not.toContain('value="p@ss"');
    expect(stored).toContain("已設定（留空不變更）");
  });

  test("「存了但還沒完成」用橘色提醒，而且不會同時出現綠色成功訊息", () => {
    const html = page({
      doc: DOC,
      values: { host: "db.local", port: 3306 },
      warn: "設定已儲存，但還缺 密碼：這個插槽會一直顯示「待設定」。",
    });
    expect(html).toContain("alert-warning");
    expect(html).toContain("還缺 密碼");
    expect(html).not.toContain("alert-success");
  });
});

/**
 * 決策模型插槽的測試鈕（v1.92）：畫的是會開對話框的「測試決策模型」，
 * 不是一次性的「測試連線」。
 *
 * 兩顆鈕不並存：決策測試已經涵蓋「端點通不通」，多一顆 `probe()` 鈕只會讓人
 * 不知道該按哪個；而且決策測試要逐步顯示進度，`probe()` 的「一次呼叫、一個結果」
 * 撐不起來（見 `services/decision-test.ts`）。
 */
describe("插槽設定頁：決策模型的測試鈕", () => {
  test("有決策能力：畫「測試決策模型」＋對話框，沒有 formaction 的測試連線", () => {
    const html = page({ doc: DOC, canDecisionTest: true, canTest: true });
    expect(html).toContain("測試決策模型");
    expect(html).toContain('id="decision-test"');
    expect(html).toContain('data-endpoint="/bindings/db/decision-test"');
    expect(html).toContain("data-test-current");
    // 測試走 JS（要逐步顯示），所以這顆是 type=button，不是會送出的 submit。
    expect(html).toContain('id="decision-test-start"');
    expect(html).not.toContain('formaction="/bindings/db/test"');
  });

  test("沒有決策能力：維持原本的「測試連線」，也不多畫對話框", () => {
    const html = page({ doc: DOC, canDecisionTest: false, canTest: true });
    expect(html).toContain('formaction="/bindings/db/test"');
    expect(html).not.toContain('id="decision-test"');
    expect(html).not.toContain("測試決策模型");
  });

  test("連 probe() 都沒有時，一句話說明（不會畫一顆按了才說不支援的鈕）", () => {
    const html = page({ doc: DOC, canDecisionTest: false, canTest: false });
    expect(html).toContain("這顆 Cube 沒有提供連線測試");
    expect(html).not.toContain("測試決策模型");
  });
});

/**
 * AI 插槽的測試鈕（v1.93）：畫的是會開對話框的「測試 AI 模型」，
 * 量首字延遲與生成速度，太慢就說不建議用。
 *
 * 三顆鈕互斥（AI 模型／決策模型／測試連線）：模型測試已經涵蓋「端點通不通」，
 * 而它要逐步顯示進度，`probe()` 的「一次呼叫、一個結果」撐不起來
 * （見 `services/ai-test.ts`）。
 */
describe("插槽設定頁：AI 模型的測試鈕", () => {
  test("有 ai.provider 能力：畫「測試 AI 模型」＋對話框，沒有 formaction 的測試連線", () => {
    const html = page({ doc: DOC, canAiTest: true, canTest: true });
    expect(html).toContain("測試 AI 模型");
    expect(html).toContain('id="ai-test"');
    expect(html).toContain('data-endpoint="/bindings/db/ai-test"');
    expect(html).toContain("data-test-current");
    // 測試走 JS（要逐步顯示），所以這顆是 type=button，不是會送出的 submit。
    expect(html).toContain('id="ai-test-start"');
    expect(html).not.toContain('formaction="/bindings/db/test"');
  });

  test("只有決策能力：畫「測試決策模型」，不畫 AI 的對話框", () => {
    const html = page({ doc: DOC, canAiTest: false, canDecisionTest: true, canTest: true });
    expect(html).toContain("測試決策模型");
    expect(html).not.toContain('id="ai-test"');
    expect(html).not.toContain("測試 AI 模型");
  });

  test("兩種能力都給：AI 的鈕優先，不會同時畫兩個對話框", () => {
    const html = page({ doc: DOC, canAiTest: true, canDecisionTest: true, canTest: true });
    expect(html).toContain("測試 AI 模型");
    expect(html).not.toContain("測試決策模型");
    expect(html).not.toContain('id="decision-test"');
  });

  test("模型能力卡：看圖結果（平台量的）顯示出來，Cube 的 summary 照樣在", () => {
    const html = page({
      doc: DOC,
      canCapabilityTest: true,
      canAiTest: true,
      values: {
        host: "db.local",
        _capabilities: {
          probedAt: 1,
          forConfig: { baseUrl: "x", model: "m" },
          summary: ["會思考", "可以關閉思考"],
          platform: { vision: "ok" },
        },
      },
    });
    expect(html).toContain("會思考");
    expect(html).toContain("看得懂圖片");
    expect(html).toContain("data-vision");
  });

  test("看圖結果是不支援時，卡片寫「端點不收圖」而不是「看得懂」", () => {
    const html = page({
      doc: DOC,
      canCapabilityTest: true,
      canAiTest: true,
      values: {
        host: "db.local",
        _capabilities: {
          probedAt: 1,
          forConfig: { baseUrl: "x", model: "m" },
          summary: ["不支援推理分級"],
          platform: { vision: "unsupported" },
        },
      },
    });
    expect(html).toContain("不支援圖片");
    // 只看卡片那一行：boot 腳本裡本來就有「看得懂圖片」這串字（三種狀態的說法）。
    expect(html).not.toContain("👁 看得懂圖片");
  });

  test("都沒有能力：維持原本的「測試連線」", () => {
    const html = page({ doc: DOC, canAiTest: false, canDecisionTest: false, canTest: true });
    expect(html).toContain('formaction="/bindings/db/test"');
    expect(html).not.toContain("測試 AI 模型");
    expect(html).not.toContain('id="ai-test"');
  });

  test("還沒測：儲存鈕鎖住，原因那一行留給前端填（一句話說不完兩種情況）", () => {
    const html = page({ doc: DOC, canCapabilityTest: true, canAiTest: true });
    expect(html).toContain('data-requires-capability="1"');
    // 提示位要一直存在：只在「還沒測」時渲染，測過又改設定就沒有字能解釋儲存鈕為何變灰。
    expect(html).toContain("data-capability-lock");
    expect(html).toContain("disabled>儲存設定");
  });

  test("測過了：儲存鈕不再鎖，提示位仍在（改設定時要換一句話）", () => {
    const html = page({
      doc: DOC,
      canCapabilityTest: true,
      canAiTest: true,
      values: {
        host: "db.local",
        _capabilities: { probedAt: 1, forConfig: { baseUrl: "x", model: "m" }, summary: [] },
      },
    });
    expect(html).not.toContain("disabled>儲存設定");
    expect(html).toContain("data-capability-lock");
  });
});
