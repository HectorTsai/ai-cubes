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
import { MODEL_CHOICE_BOOT, adminSlotPage } from "./admin";
import type { SlotStatus } from "../services/bootstrap";
import type { BindingModelChoice, ModelTestRecord } from "../services/model-tests";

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
    place: "public",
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
    place: "public",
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
 * 插槽設定頁的測試鈕（v2.11.9）。
 *
 * 模型插槽（通用 `ai`／嵌入 `embedding`／決策 `systemone`）一律**沒有測試鈕**：
 * 候選模型在「模型測試」頁測過一輪，設定頁只負責「從測過的模型挑一列」。
 * v2.11.9 也把決策模型那顆「測試決策模型」對話框拿掉（`POST /bindings/:slot/decision-test`
 * 端點留給既有腳本，只是畫面沒有入口）。沒有模型欄的插槽（db 這種）維持原樣。
 */
describe("插槽設定頁：測試鈕", () => {
  test("一般插槽：維持「測試連線」", () => {
    const html = page({ doc: DOC, canTest: true });
    expect(html).toContain('formaction="/bindings/db/test"');
    expect(html).not.toContain("測試決策模型");
  });

  test("連 probe() 都沒有時，一句話說明（不會畫一顆按了才說不支援的鈕）", () => {
    const html = page({ doc: DOC, canTest: false });
    expect(html).toContain("這顆 Cube 沒有提供連線測試");
    expect(html).not.toContain("測試決策模型");
  });

  test("AI 插槽：沒有測試鈕、能力卡、測試結論卡，儲存鈕也不再被鎖", () => {
    const html = aiPage({
      modelKind: "chat",
      modelChoices: [choice({ model: "m1" })],
      // 就算這顆 Cube 有 probe()，AI 插槽的頁面也不畫「測試連線」。
      canTest: true,
    });
    expect(html).not.toContain("測試 Agent 能力");
    expect(html).not.toContain("測試連線");
    expect(html).not.toContain("測試決策模型");
    expect(html).not.toContain("模型能力");
    expect(html).not.toContain("這顆模型的測試結論");
    // 沒有能力結果也照樣可以存：這一頁不測試，不能把人鎖在「先去測」。
    expect(html).not.toContain("disabled>儲存設定");
    expect(html).toContain(">儲存設定</button>");
  });

  test("AI 插槽：端點／模型／思考等級收成 hidden，表單只留金鑰與進階參數", () => {
    const html = aiPage({ modelKind: "chat" });
    expect(html).toContain("通用模型設定");
    expect(html).toContain("data-pick-summary");
    expect(html).toContain("目前選擇");
    expect(html).toContain('type="hidden" name="baseUrl"');
    expect(html).toContain('type="hidden" name="model"');
    expect(html).toContain('type="hidden" name="defaultReasoning"');
    // 畫面上的「目前選擇」要寫出端點、模型與思考等級（中）。
    expect(html).toContain("http://dui-ai:13305/v1");
    expect(html).toContain("Qwen3.6-35B-A3B-MTP-GGUF");
    expect(html).toContain("data-pick-summary-reasoning");
    // 金鑰那格還在（它是設定，不是測試要重打的東西）。
    expect(html).toContain('name="apiKey"');
    expect(html).toContain("沿用模型測試存的那一份");
    // 欄位表不再出現端點／模型的可輸入框（只會是 hidden）。
    expect(html).not.toContain('id="cfg-baseUrl"');
    expect(html).not.toContain('id="cfg-model"');
  });

  test("嵌入插槽：端點／模型收成 hidden，只留金鑰與維度，也沒有測試鈕", () => {
    const html = adminSlotPage({
      user: USER,
      slot: "embedding",
      def: {
        ...slotDefinition("embedding"),
        name: "向量嵌入插槽",
        cubeType: "embedding-cube",
        capabilities: [{ capability: "embedding.provider", version: "^1.0" }],
      },
      slotLabels: SLOT_LABELS,
      tab: "config",
      versions: [],
      installation: AI_INSTALLATION,
      doc: EMBEDDING_DOC,
      values: { baseUrl: "http://dui-n305:11434/v1", model: "bge-m3:latest" },
      modelKind: "embedding",
      modelChoices: [choice({ model: "bge-m3:latest", reasoning: "none", tokensPerSecond: null })],
      // 就算這顆 Cube 有 probe()，模型插槽的頁面也不畫「測試連線」。
      canTest: true,
    });
    expect(html).toContain("嵌入模型設定");
    expect(html).toContain('type="hidden" name="baseUrl"');
    expect(html).toContain('type="hidden" name="model"');
    // 嵌入沒有思考等級：不出 hidden、摘要也不多那一列。
    expect(html).not.toContain('type="hidden" name="defaultReasoning"');
    expect(html).not.toContain("<dd data-pick-summary-reasoning>");
    // 金鑰與維度還是表單上的欄位（它們不是「從測試挑」的東西）。
    expect(html).toContain('name="apiKey"');
    expect(html).toContain('name="dimensions"');
    // 嵌入不量思考：那一列不該冒出「思考：」徽章，也不該講「還沒量到思考對照表」。
    expect(html).not.toContain(">思考：");
    expect(html).not.toContain('text-warning">還沒量到思考對照表');
    expect(html).not.toContain("測試連線");
    expect(html).toContain("嵌入模型：從測過的模型挑一顆");
  });

  test("決策插槽：端點／模型收成 hidden，沒有「測試決策模型」對話框", () => {
    const html = adminSlotPage({
      user: USER,
      slot: "systemone",
      def: {
        ...slotDefinition("systemone"),
        name: "決策模型插槽",
        cubeType: "systemone-cube",
        capabilities: [{ capability: "systemone.decide", version: "^1.0" }],
      },
      slotLabels: SLOT_LABELS,
      tab: "config",
      versions: [],
      installation: AI_INSTALLATION,
      doc: DECISION_DOC,
      values: { baseUrl: "http://dui-n305:11434/v1", model: "d3:2b" },
      modelKind: "decision",
      modelChoices: [
        choice({ model: "d3:2b", reasoning: "low", tokensPerSecond: null, medianMs: 795, score: 3, total: 3 }),
      ],
      canTest: true,
    });
    expect(html).toContain("決策模型設定");
    expect(html).toContain('type="hidden" name="baseUrl"');
    expect(html).toContain('type="hidden" name="model"');
    // 決策測試的對話框在 v2.11.9 一起拿掉（端點留給腳本，畫面沒有入口）。
    expect(html).not.toContain('id="decision-test"');
    expect(html).not.toContain("測試決策模型");
    expect(html).not.toContain("測試連線");
    expect(html).toContain("決策模型：從測過的模型挑一顆");
    // 決策量的是中位耗時，不是 tok/s。
    expect(html).toContain("0.8s/題");
  });

  test("翻譯插槽：挑的是「翻譯測試」的成績，同一顆模型只留一列", () => {
    const html = adminSlotPage({
      user: USER,
      slot: "translation",
      def: {
        ...slotDefinition("translation"),
        name: "翻譯插槽",
        cubeType: "translation-cube",
        capabilities: [{ capability: "translation.text", version: "^1.0" }],
      },
      slotLabels: SLOT_LABELS,
      tab: "config",
      versions: [],
      installation: AI_INSTALLATION,
      doc: TRANSLATION_DOC,
      values: { baseUrl: "http://dui-n305:11434/v1", model: "translategemma:4b" },
      modelKind: "translation",
      modelChoices: [
        choice({ model: "translategemma:4b", baseUrl: "http://dui-n305:11434/v1", reasoning: "none", points: 100 }),
        choice({ model: "translategemma:4b", baseUrl: "http://dui-n305:11434/v1", reasoning: "medium", points: 80 }),
      ],
      canTest: true,
    });
    expect(html).toContain("翻譯模型設定");
    expect(html).toContain("翻譯模型：從測過的模型挑一顆");
    expect(html).toContain('type="hidden" name="baseUrl"');
    expect(html).toContain('type="hidden" name="model"');
    // 翻譯測試沒有思考等級：不出 hidden、摘要也不多那一列、清單不畫「思考：」徽章。
    expect(html).not.toContain('type="hidden" name="defaultReasoning"');
    expect(html).not.toContain("<dd data-pick-summary-reasoning>");
    expect(html).not.toContain(">思考：");
    // 同一顆模型測過幾級都送同一組設定：清單只留分數最好的那一列（100 分）。
    expect(html.split('data-pick-model="translategemma:4b"').length - 1).toBe(1);
    expect(html).toContain("100 分");
    expect(html).not.toContain("80 分");
    // 這一頁只負責挑，沒有「測試連線」。
    expect(html).not.toContain("測試連線");
  });

  test("程式碼插槽：標題是「程式碼模型」、挑「程式測試」的成績", () => {
    const html = adminSlotPage({
      user: USER,
      slot: "coder",
      def: {
        ...slotDefinition("coder"),
        name: "程式碼插槽",
        cubeType: "coder-cube",
        capabilities: [{ capability: "coder.provider", version: "^1.0" }],
      },
      slotLabels: SLOT_LABELS,
      tab: "config",
      versions: [],
      installation: AI_INSTALLATION,
      doc: CODER_DOC,
      values: { baseUrl: "http://dui-ai:13305/v1", model: "Qwen3-Coder-Next-GGUF" },
      // v2.11.13：有自己的「程式測試」（kind code），不再借 chat 的成績。
      modelKind: "code",
      modelChoices: [
        choice({ model: "Qwen3-Coder-Next-GGUF", reasoning: "none", points: 90 }),
        choice({ model: "Qwen3-Coder-Next-GGUF", reasoning: "high", points: 70 }),
      ],
      canTest: true,
    });
    // 標題不能叫「通用模型」：這一頁挑的是寫程式的模型。
    expect(html).toContain("程式碼模型設定");
    expect(html).toContain("程式碼模型：從測過的模型挑一顆");
    expect(html).not.toContain("通用模型");
    // v2.11.16：這顆 Cube 也有 `defaultReasoning` 了 —— 同一顆模型測過的每一級
    // 各佔一列，思考等級要看得見（否則使用者不知道 90 分是哪一級量到的）。
    expect(html).toContain('type="hidden" name="defaultReasoning"');
    expect(html).toContain("<dd data-pick-summary-reasoning>");
    expect(html).toContain(">思考：關<");
    expect(html).toContain(">思考：高<");
    expect(html.split('data-pick-model="Qwen3-Coder-Next-GGUF"').length - 1).toBe(2);
    expect(html).toContain("90 分");
    expect(html).toContain("70 分");
    expect(html).not.toContain("測試連線");
  });

  test("程式碼插槽的備援模型：從測過的模型點選，不再手打 JSON", () => {
    const html = adminSlotPage({
      user: USER,
      slot: "coder",
      def: {
        ...slotDefinition("coder"),
        name: "程式碼插槽",
        cubeType: "coder-cube",
        capabilities: [{ capability: "coder.provider", version: "^1.0" }],
      },
      slotLabels: SLOT_LABELS,
      tab: "config",
      versions: [],
      installation: AI_INSTALLATION,
      doc: CODER_DOC,
      values: {
        baseUrl: "http://dui-ai:13305/v1",
        model: "Qwen3-Coder-Next-GGUF",
        fallbackModels: ["gpt-oss-120b-GGUF"],
      },
      modelKind: "code",
      modelChoices: [
        choice({ model: "gpt-oss-120b-GGUF", reasoning: "medium", points: 100 }),
        choice({ model: "Qwen4-35B-A3B-Loom", reasoning: "low", points: 80 }),
        // 別台端點的模型：換端點就是另一組設定，不該排進同一條鏈。
        choice({ model: "other-host-model", baseUrl: "http://other:8000/v1", points: 99 }),
      ],
    });
    expect(html).toContain("備援模型（依序換用）");
    expect(html).toContain("data-fallback-chain");
    // 候選：同一個端點、測過的、不含主模型。
    expect(html).toContain('data-fbc-add="gpt-oss-120b-GGUF"');
    expect(html).toContain('data-fbc-add="Qwen4-35B-A3B-Loom"');
    expect(html).not.toContain('data-fbc-add="other-host-model"');
    expect(html).not.toContain('data-fbc-add="Qwen3-Coder-Next-GGUF"');
    // 已經排進去的那一個是按下狀態（順序卡上也會寫出它的名字）。
    expect(html).toContain('data-fbc-add="gpt-oss-120b-GGUF" data-fbc-level="medium" aria-pressed="true"');
    // 只有一個 `fallbackModels` 輸入：卡片裡那個手動編輯器，而且用 `form` 屬性
    // 掛回表單（卡片畫在 `<form>` 外面，沒有這個屬性就不會被送出）。
    expect(html.split('name="fallbackModels"').length - 1).toBe(1);
    expect(html).toContain('name="fallbackModels" form="slot-settings"');
    expect(html).toContain('id="slot-settings"');
    // 手動編輯器收在 `<details>` 裡：它是出口，不是主要介面。
    expect(html).toContain("直接編輯 JSON");
    // 全量目錄（所有端點）內嵌給瀏覽器端重篩：設定頁一打開時表單常常還是預設端點
    // （`https://api.openai.com/v1`），只依存檔端點算一次的話，使用者點完模型之後
    // 備援清單會是空的。目錄有那顆別台端點的模型，但**按鈕**沒有。
    expect(html).toContain("data-fbc-catalog");
    expect(html).not.toContain('data-fbc-add="other-host-model"');
    expect(html).toContain("other-host-model");
    // 上面那張卡點下去只改 hidden input，不會觸發 input 事件：用自訂事件通知重篩。
    expect(html).toContain("aicubes:model-picked");
    // v2.11.17：cube 1.2.1 不再宣告 `maxItems` → 畫面上是「數量不限」，也不再寫死上限。
    expect(html).toContain("數量不限");
    expect(html).toContain('data-fbc-max=""');
  });

  test("備援候選跨測試種類：同一台端點上只測過對話的模型也排得進去（會標種類）", () => {
    const html = adminSlotPage({
      user: USER,
      slot: "coder",
      def: {
        ...slotDefinition("coder"),
        name: "程式碼插槽",
        cubeType: "coder-cube",
        capabilities: [{ capability: "coder.provider", version: "^1.0" }],
      },
      slotLabels: SLOT_LABELS,
      tab: "config",
      versions: [],
      installation: AI_INSTALLATION,
      doc: CODER_DOC,
      values: { baseUrl: "http://dui-ai:13305/v1", model: "Qwen3-Coder-Next-GGUF" },
      modelKind: "code",
      // 上面那張卡只列「程式測試」的證據。
      modelChoices: [choice({ model: "Qwen3-Coder-Next-GGUF", reasoning: "none", points: 90 })],
      // 備援候選另外一份：同一台端點上任何一種測試測過的都算。
      fallbackChoices: [
        choice({ model: "gpt-oss-120b-GGUF", reasoning: "medium", points: 96, evidenceKind: "code" }),
        choice({ model: "GLM-4.7-Flash-GGUF", reasoning: "medium", points: 88, evidenceKind: "chat" }),
      ],
    });
    expect(html).toContain('data-fbc-add="gpt-oss-120b-GGUF"');
    expect(html).toContain('data-fbc-add="GLM-4.7-Flash-GGUF"');
    // 成績來自對話測試 → 按鈕上要標出來，不能讓 88 分看起來像程式題的分數。
    expect(html).toContain("· 對話");
  });

  test("上限只從 schema 讀：宣告了 maxItems 的 Cube 仍然有上限", () => {
    const capped: ConfigSchemaDoc = {
      ...CODER_DOC,
      fields: CODER_DOC.fields.map((item) =>
        item.key === "fallbackModels" ? { ...item, maxItems: 2 } : item,
      ),
    };
    const html = adminSlotPage({
      user: USER,
      slot: "coder",
      def: {
        ...slotDefinition("coder"),
        name: "程式碼插槽",
        cubeType: "coder-cube",
        capabilities: [{ capability: "coder.provider", version: "^1.0" }],
      },
      slotLabels: SLOT_LABELS,
      tab: "config",
      versions: [],
      installation: AI_INSTALLATION,
      doc: capped,
      values: { baseUrl: "http://dui-ai:13305/v1", model: "Qwen3-Coder-Next-GGUF" },
      modelKind: "code",
      modelChoices: [choice({ model: "gpt-oss-120b-GGUF" })],
    });
    expect(html).toContain("最多 2 個");
    expect(html).toContain('data-fbc-max="2"');
  });

  test("嵌入的模型已鎖定：清單上說明白要換得先解鎖", () => {
    const html = adminSlotPage({
      user: USER,
      slot: "embedding",
      def: {
        ...slotDefinition("embedding"),
        name: "向量嵌入插槽",
        cubeType: "embedding-cube",
      },
      slotLabels: SLOT_LABELS,
      tab: "config",
      versions: [],
      installation: AI_INSTALLATION,
      doc: EMBEDDING_DOC,
      values: { baseUrl: "http://dui-n305:11434/v1", model: "bge-m3:latest" },
      modelKind: "embedding",
      modelChoices: [choice({ model: "bge-m3:latest", reasoning: "none", tokensPerSecond: null })],
      locks: new Map([["model", { value: "bge-m3:latest", lockedAt: 1_766_000_000_000 }]]),
    });
    expect(html).toContain("存過一次就鎖住");
    expect(html).toContain("解除鎖定");
  });
});

/**
 * v2.01.18：綁定時直接挑「測過的模型」；v2.11.8 起**一列一級思考**。
 *
 * 這一塊要回答的是「我已經在模型測試量過了，這裡還要再測一次嗎」。所以畫面必須
 * 把冠軍與判定好的模型列出來、每一列帶著那一級的結果（挑了就填進表單，並帶著
 * 那一級的思考等級），而且沒有東西可挑時要指路到模型測試。
 */
const AI_DOC: ConfigSchemaDoc = {
  title: "OpenAI 相容模型設定",
  description: "支援任何 OpenAI Chat Completions 相容端點。",
  fields: [
    field({ key: "baseUrl", label: "API 端點", required: true }),
    field({ key: "apiKey", label: "API Key", kind: "password", required: true, writeOnly: true }),
    field({ key: "model", label: "模型", required: true, optionsFrom: "models" }),
    field({
      key: "defaultReasoning",
      label: "預設推理強度",
      kind: "select",
      options: [
        { value: "none", label: "none" },
        { value: "low", label: "low" },
        { value: "medium", label: "medium" },
        { value: "high", label: "high" },
      ],
    }),
    field({ key: "temperature", label: "溫度", kind: "number" }),
  ],
};

/** 嵌入插槽的 schema（跟 `official.embedding.openai-compatible` 一樣：模型與維度是 `x-immutable`）。 */
const EMBEDDING_DOC: ConfigSchemaDoc = {
  title: "OpenAI 相容嵌入設定",
  description: "",
  fields: [
    field({ key: "baseUrl", label: "端點（根目錄）", required: true }),
    field({ key: "apiKey", label: "API Key", kind: "password", required: true, writeOnly: true }),
    field({ key: "model", label: "模型", required: true, immutable: true, optionsFrom: "models" }),
    field({ key: "dimensions", label: "維度", kind: "integer", immutable: true, optionsFrom: "dimension" }),
  ],
};

/** 翻譯插槽的 schema（`official.translation.openai-compatible`：端點／金鑰／模型，沒有思考等級）。 */
const TRANSLATION_DOC: ConfigSchemaDoc = {
  title: "OpenAI 相容翻譯設定",
  description: "",
  fields: [
    field({ key: "baseUrl", label: "API 端點", required: true }),
    field({ key: "apiKey", label: "API Key（選填）", kind: "password", writeOnly: true }),
    field({ key: "model", label: "模型", required: true, optionsFrom: "models" }),
    field({ key: "temperature", label: "溫度", kind: "number" }),
  ],
};

/** 程式碼插槽的 schema（`official.coder.openai-compatible`：端點／金鑰／模型，沒有思考等級）。 */
const CODER_DOC: ConfigSchemaDoc = {
  title: "OpenAI 相容程式模型設定",
  description: "",
  fields: [
    field({ key: "baseUrl", label: "API 端點", required: true }),
    field({ key: "apiKey", label: "API Key", kind: "password", required: true, writeOnly: true }),
    field({ key: "model", label: "模型", required: true, optionsFrom: "models" }),
    // v1.2.0：程式碼插槽也有思考等級（四級要送什麼參數由對照表決定）。
    field({
      key: "defaultReasoning",
      label: "預設推理強度",
      kind: "select",
      default: "medium",
      options: [
        { value: "none", label: "none" },
        { value: "low", label: "low" },
        { value: "medium", label: "medium" },
        { value: "high", label: "high" },
      ],
    }),
    // v1.1.0：備援模型（設定頁改畫「從測過的模型點選」）。
    // v2.11.17（cube 1.2.1）：不再宣告 `maxItems` —— 條數不限，畫面顯示「數量不限」。
    field({
      key: "fallbackModels",
      label: "備援模型（依序換用）",
      kind: "widget",
      widget: "json-editor@1",
      default: [],
    }),
    field({ key: "temperature", label: "溫度", kind: "number" }),
  ],
};

/** 決策插槽的 schema（`official.systemone.jev-compatible`：只有端點／金鑰／模型，沒有思考等級）。 */
const DECISION_DOC: ConfigSchemaDoc = {
  title: "Jev 相容決策模型設定",
  description: "",
  fields: [
    field({ key: "baseUrl", label: "端點（根目錄）", required: true }),
    field({ key: "apiKey", label: "API Key（選填）", kind: "password", writeOnly: true }),
    field({ key: "model", label: "模型", required: true, optionsFrom: "models" }),
  ],
};

const AI_INSTALLATION = {
  ...INSTALLATION,
  config: { baseUrl: "http://dui-ai:13305/v1", model: "Qwen3.6-35B-A3B-MTP-GGUF" },
} as unknown as InstallationView;

function aiPage(extra: Partial<Parameters<typeof adminSlotPage>[0]>): string {
  return adminSlotPage({
    user: USER,
    slot: "ai",
    def: {
      ...slotDefinition("ai"),
      name: "人工智慧插槽",
      nameEn: "ai-slot",
      cubeType: "ai-cube",
      capabilities: [{ capability: "ai.provider", version: "^1.0" }],
    },
    slotLabels: SLOT_LABELS,
    tab: "config",
    versions: [],
    installation: AI_INSTALLATION,
    doc: AI_DOC,
    values: { baseUrl: "http://dui-ai:13305/v1", model: "Qwen3.6-35B-A3B-MTP-GGUF" },
    ...extra,
  });
}

function choice(patch: Partial<BindingModelChoice> & { model: string }): BindingModelChoice {
  return {
    baseUrl: "http://dui-ai:13305/v1",
    reasoning: "medium",
    verdict: "good",
    points: 100,
    score: 6,
    total: 6,
    champion: false,
    stale: false,
    tokensPerSecond: 40,
    medianMs: null,
    testedAt: 1_766_000_000_000,
    capability: null,
    extraBody: null,
    evidenceKind: "chat",
    ...patch,
  };
}

describe("設定頁：從測過的模型挑一顆（v2.01.18 ▸ v2.11.8 一列一級）", () => {
  test("冠軍與「適合」的列在上面，其他測過的收在下面；每一列帶著那一組設定與思考等級", () => {
    const html = aiPage({
      modelKind: "chat",
      modelChoices: [
        choice({
          model: "冠軍模型",
          reasoning: "high",
          champion: true,
          tokensPerSecond: 89.1,
          capability: { forConfig: { baseUrl: "http://dui-ai:13305/v1", model: "冠軍模型", extraBody: {} }, reasoning: true },
          extraBody: {},
        }),
        choice({ model: "適合模型", reasoning: "medium", tokensPerSecond: 40 }),
        choice({ model: "普通模型", reasoning: "none", verdict: "fair", score: 4 }),
      ],
    });
    expect(html).toContain("通用模型：從測過的模型挑一顆");
    // 冠軍那一段：紫色徽章 ＋ 那一顆的名字與速度。
    expect(html).toContain("badge-champion");
    expect(html).toContain("冠軍模型");
    expect(html).toContain("89.1 tok/s");
    // 思考等級是那一列的一部分（不是整顆模型一個值）。
    expect(html).toContain("思考：高");
    expect(html).toContain("思考：中");
    expect(html).toContain("思考：關");
    // 適合的在前，普通的收進「其他測過的模型」。
    expect(html).toContain("其他測過的模型（1 列");
    expect(html).toContain("普通模型");
    // 每一列都是可點的，而且帶著「填哪一組」（缺了它按下去只能填端點）。
    expect(html).toContain("data-mc-pick");
    expect(html).toContain('data-pick-model="冠軍模型"');
    expect(html).toContain('data-pick-base-url="http://dui-ai:13305/v1"');
    expect(html).toContain('data-pick-reasoning="high"');
    // 有量到思考對照表的那一列：能力結果跟著那一列（挑了就不必再測）。
    expect(html).toContain('data-pick-profile="{&quot;forConfig&quot;');
    // 沒有量到的照實說；挑了仍然可以存。
    expect(html).toContain("還沒量到思考對照表");
    expect(html).toContain("挑了可以存");
    expect(html).toContain("不必在這裡再測一次");
    // 這一頁不再提供「在這裡測」的按鈕。
    expect(html).not.toContain("測試 Agent 能力");
  });

  test("同一顆模型測過兩級：兩列都在，各自的分數與速度（不是合成一列）", () => {
    const html = aiPage({
      modelKind: "chat",
      modelChoices: [
        choice({ model: "Qwen4", reasoning: "none", points: 100, tokensPerSecond: 106.8 }),
        choice({ model: "Qwen4", reasoning: "high", points: 99, tokensPerSecond: 81.5 }),
      ],
    });
    expect(html).toContain('data-pick-reasoning="none"');
    expect(html).toContain('data-pick-reasoning="high"');
    expect(html).toContain("106.8 tok/s");
    expect(html).toContain("81.5 tok/s");
    expect(html).toContain("思考：關");
    expect(html).toContain("思考：高");
  });

  test("一顆都沒測過：指路到模型測試（不是畫一片空白）", () => {
    const html = aiPage({ modelKind: "chat", modelChoices: [] });
    expect(html).toContain("通用模型：從測過的模型挑一顆");
    expect(html).toContain("先到模型測試測一顆");
    expect(html).toContain('href="/model-tests"');
  });

  test("沒有模型欄的插槽（db）：不會冒出模型清單", () => {
    const html = page({});
    expect(html).not.toContain("從測過的模型挑一顆");
  });

  test("點一列：端點、模型、思考等級、額外參數與對照表都填進表單，摘也要更新", () => {
    type Listener = (event: { preventDefault(): void; key?: string }) => void;
    function fakeEl(attrs: Record<string, string> = {}) {
      const listeners: Record<string, Listener> = {};
      const classes = new Set<string>();
      return {
        value: "",
        textContent: "",
        classes,
        getAttribute: (key: string) => attrs[key] ?? null,
        addEventListener: (type: string, fn: Listener) => {
          listeners[type] = fn;
        },
        fire: (type: string, event: { preventDefault(): void; key?: string } = { preventDefault() {} }) =>
          listeners[type]?.(event),
        dispatchEvent: (event: { type: string }) => listeners[event.type]?.({ preventDefault() {} }),
        classList: {
          add: (token: string) => classes.add(token),
          remove: (token: string) => classes.delete(token),
          toggle: (token: string, on: boolean) => (on ? classes.add(token) : classes.delete(token)),
        },
      };
    }
    class FakeEvent {
      type: string;
      constructor(type: string) {
        this.type = type;
      }
    }
    const rows = [
      fakeEl({
        "data-pick-base-url": "http://dui-ai:13305/v1",
        "data-pick-model": "Qwen4",
        "data-pick-reasoning": "none",
        "data-pick-extra": "{}",
        "data-pick-profile": '{"forConfig":{"model":"Qwen4"}}',
      }),
      fakeEl({
        "data-pick-base-url": "http://other:8000/v1",
        "data-pick-model": "GLM",
        "data-pick-reasoning": "high",
        "data-pick-extra": '{"chat_template_kwargs":{"enable_thinking":true}}',
        "data-pick-profile": "",
      }),
    ];
    const baseUrl = fakeEl();
    const model = fakeEl();
    const reasoning = fakeEl();
    const extra = fakeEl();
    const profile = fakeEl();
    const note = fakeEl();
    const sumBase = fakeEl();
    const sumModel = fakeEl();
    const sumLevel = fakeEl();
    const fields: Record<string, ReturnType<typeof fakeEl>> = {
      baseUrl,
      model,
      defaultReasoning: reasoning,
      extraBody: extra,
      _capabilities: profile,
    };
    const form = {
      querySelector(selector: string) {
        const byData: Record<string, ReturnType<typeof fakeEl>> = {
          "[data-pick-summary-baseurl]": sumBase,
          "[data-pick-summary-model]": sumModel,
          "[data-pick-summary-reasoning]": sumLevel,
        };
        if (selector in byData) return byData[selector];
        const match = /\[name="([^"]+)"\]$/.exec(selector);
        return match ? (fields[match[1] ?? ""] ?? null) : null;
      },
      scrollIntoView() {},
    };
    const choices = {
      querySelectorAll: () => rows,
      querySelector: () => note,
    };
    const document = {
      querySelector: (selector: string) =>
        selector === "[data-model-choices]" ? choices : selector === "[data-slot-settings-form]" ? form : null,
    };
    const code = MODEL_CHOICE_BOOT.replace(/^<script>/, "").replace(/<\/script>$/, "");
    new Function("document", "Event", "__t", code)(document, FakeEvent, (key: string) => key);

    rows[0]!.fire("click");
    expect(baseUrl.value).toBe("http://dui-ai:13305/v1");
    expect(model.value).toBe("Qwen4");
    // 思考等級跟著那一列走（這是 v2.11.8 的重點：不是只填端點與模型）。
    expect(reasoning.value).toBe("none");
    expect(extra.value).toBe("{}");
    expect(profile.value).toContain('"forConfig"');
    // 摘要把「目前選擇」換成剛才點的那一列。
    expect(sumBase.textContent).toBe("http://dui-ai:13305/v1");
    expect(sumModel.textContent).toBe("Qwen4");
    expect(sumLevel.textContent).toBe("關");
    // 提示句要寫出思考等級與「不必再測」。
    expect(note.classes.has("hidden")).toBe(false);
    expect(note.textContent).toContain("已填入：Qwen4");
    expect(note.textContent).toContain("思考 關");
    expect(note.textContent).toContain("不必再測一次");
    // 點過的那一列留圈，其他列不會。
    expect(rows[0]!.classes.has("mt-picked")).toBe(true);
    expect(rows[1]!.classes.has("mt-picked")).toBe(false);

    // 鍵盤也走同一條路（Tab 到列上按 Enter）。
    let prevented = false;
    rows[1]!.fire("keydown", {
      key: "Enter",
      preventDefault() {
        prevented = true;
      },
    });
    expect(prevented).toBe(true);
    expect(model.value).toBe("GLM");
    expect(reasoning.value).toBe("high");
    expect(extra.value).toContain("enable_thinking");
    // 那一列沒有對照表：提示要說「還是可以存，但推理強度不會有作用」。
    expect(profile.value).toBe("");
    expect(note.textContent).toContain("還沒量到思考對照表");
  });
});

/**
 * 右側助手（v2.11.6）：插槽頁的 `pageModel.facts` 要帶上畫面那一批資料。
 *
 * 2026-12-10 實測（代理插槽）：`facts` 只寫「兩個分頁怎麼用」，問「Agent 模型我
 * 應該選誰」助手只能回「我沒有模型清單或效能資料」—— 畫面上明明有 100 分、
 * 107.5 tok/s 的候選。這裡守的是 `page-facts.ts` 那條規則：同一批資料餵畫面，
 * 也要餵 facts（含「不同題組不能比」這種判斷規則，不然助手會亂排名）。
 */
function pageFacts(html: string): string[] {
  const match = /<script type="application\/json" id="page-model">([\s\S]*?)<\/script>/.exec(html);
  if (!match) throw new Error("頁面沒有 page-model");
  const model = JSON.parse(match[1] ?? "{}") as { facts?: string[] };
  return model.facts ?? [];
}

const AGENT_DEF = {
  ...slotDefinition("agent"),
  name: "代理插槽",
  nameEn: "agent-slot",
  cubeType: "agent-cube",
  capabilities: [{ capability: "agent.provider", version: "^1.0" }],
};

function agentPage(extra: Partial<Parameters<typeof adminSlotPage>[0]>): string {
  return adminSlotPage({
    user: USER,
    slot: "agent",
    def: AGENT_DEF,
    slotLabels: SLOT_LABELS,
    tab: "config",
    versions: [],
    installation: {
      ...INSTALLATION,
      config: { baseUrl: "http://dui-ai:13305/v1", model: "GLM-4.7-Flash-GGUF" },
    } as unknown as InstallationView,
    doc: AI_DOC,
    values: { baseUrl: "http://dui-ai:13305/v1", model: "GLM-4.7-Flash-GGUF" },
    modelKind: "agent",
    modelChoices: [
      choice({
        model: "Qwen4-35B-A3B-Loom",
        champion: true,
        points: 100,
        tokensPerSecond: 107.5,
        capability: {
          forConfig: { baseUrl: "http://dui-ai:13305/v1", model: "Qwen4-35B-A3B-Loom", extraBody: {} },
        },
      }),
      choice({ model: "GLM-4.7-Flash-GGUF", points: 95, tokensPerSecond: 63.5 }),
      choice({ model: "Orinth-1.5-35B-A3B-Loom", points: 99, stale: true }),
    ],
    ...extra,
  });
}

describe("插槽頁：右側助手看得到模型候選（v2.11.6）", () => {
  test("設定分頁：facts 列出候選的分數、速度、端點與量測時間", () => {
    const facts = pageFacts(agentPage({}));
    const all = facts.join("\n");
    expect(all).toContain("Agent 模型：從測過的模型挑一顆");
    expect(all).toContain("Qwen4-35B-A3B-Loom｜思考：中｜冠軍｜100 分｜107.5 tok/s");
    expect(all).toContain("GLM-4.7-Flash-GGUF｜思考：中｜95 分｜63.5 tok/s");
    // 端點要帶著：同名模型在不同端點是不同顆，助手才不會把兩顆混在一起講。
    expect(all).toContain("http://dui-ai:13305/v1");
    // 那一次沒量到推理能力的那一顆：要講「挑它要補測」，不能講成可以直接存。
    expect(all).toContain("還沒量到思考對照表");
  });

  test("設定分頁：不同題組的模型在 facts 裡就標「不能比」，助手不會拿來排名", () => {
    const all = pageFacts(agentPage({})).join("\n");
    expect(all).toContain("Orinth-1.5-35B-A3B-Loom｜思考：中｜99 分");
    expect(all).toContain("不同題組，不能跟目前題組比高低");
    // 「怎麼比」的規則本身也要在 facts 裡（分數只在同一套題組內可比、頁面沒有價格）。
    expect(all).toContain("只有同一個端點、同一種測試、同一套題組、同一個思考等級的分數能互相比");
    expect(all).toContain("頁面上沒有價格資料");
  });

  test("設定分頁：說出表單目前填的是哪一顆（助手才知道「我現在用哪個」）", () => {
    const all = pageFacts(agentPage({})).join("\n");
    expect(all).toContain("表單目前填的端點與模型：http://dui-ai:13305/v1｜GLM-4.7-Flash-GGUF");
  });

  test("一顆都沒測過：facts 講「清單是空的」並指到模型測試，不是靜靜不寫", () => {
    const all = pageFacts(agentPage({ modelChoices: [] })).join("\n");
    expect(all).toContain("現在是空的");
    expect(all).toContain("先到「模型測試」測一顆");
  });

  test("只跑過單題、沒有結論的模型：facts 寫「沒有結論」，不是假裝有分數", () => {
    const all = pageFacts(
      agentPage({
        modelChoices: [choice({ model: "bge-m3:latest", verdict: "unknown", points: null, score: null, total: null })],
      }),
    ).join("\n");
    expect(all).toContain("bge-m3:latest｜思考：中｜沒有結論");
  });

  test("沒有模型欄的插槽（db）：facts 不會冒出模型清單", () => {
    const all = pageFacts(page({})).join("\n");
    expect(all).not.toContain("從測過的模型挑一顆");
  });

  test("綁定分頁：facts 列出可選版本與停用原因（「有哪些版本」答得出來）", () => {
    const version = {
      ...INSTALLATION.version,
      id: "ver-agent",
      cubeId: "official.agent-slot",
      name: "Agent 插槽",
      version: "1.2.0",
      type: "agent-cube",
    } as unknown as CubeVersionRecord;
    const html = adminSlotPage({
      user: USER,
      slot: "agent",
      def: AGENT_DEF,
      slotLabels: SLOT_LABELS,
      tab: "bind",
      versions: [version],
      installation: null,
      missingCapabilities: { "ver-agent": ["agent.provider"] },
    });
    const all = pageFacts(html).join("\n");
    expect(all).toContain("可以綁定的版本（Cube 名稱 · 版本；括號是停用原因）");
    expect(all).toContain("目前沒有綁定任何版本");
    expect(all).toContain("Agent 插槽 · 1.2.0（缺 API agent.provider）");
  });
});
