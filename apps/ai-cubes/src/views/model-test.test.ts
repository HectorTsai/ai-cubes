/**
 * 「模型測試」頁的畫面契約。
 *
 * 這裡釘住的是「少了就不會有人發現」的東西：
 *
 * 1. 切換鈕與每一種測試的步驟清單都在（畫面只畫一種，其餘靠 JS 切）。
 * 2. 沒有可執行 Cube 的種類要 **disabled 並說為什麼**，不是畫一顆按了沒反應的鈕。
 * 3. 畫像要真的印出分數、判定與「適合」旗標；模型名稱一律跳脫；模型一多要分頁，
 *    而且分頁是伺服器畫的連結（`?page=`）—— 重整與貼網址都還在同一頁。
 * 4. 頁面中繼資料（`#page-model`）要能被 schema 接受 —— 它壞掉時助手只會說
 *    「頁面沒有資料」，沒有任何錯誤訊息。
 */

import { describe, expect, test } from "bun:test";
import { pageModelSchema } from "@aicubes/shared";
import type { ReasoningLevel, SessionUser } from "@aicubes/shared";
import type { ModelLevelProfile, ModelProfile, ModelProfileStats } from "../services/model-tests";
import { AI_TEST_CAPABILITY_PROBES } from "../services/ai-test";
import { MODEL_TEST_BOOT, PROFILE_PAGE_SIZE, modelTestPage } from "./model-test";

const USER: SessionUser = {
  id: "u-test",
  email: "test@example.com",
  displayName: "測試",
  role: "owner",
  status: "active",
};

/** 兩段（只有開／關）的對照表分段：關／低送 none、中／高送 on。 */
const BINARY_REASONING_GROUPS = [
  { levels: ["none", "low"], tone: "off" },
  { levels: ["medium", "high"], tone: "on" },
];

/** 一顆模型的畫像（頁面上的「模型畫像」卡片）。 */
function profile(overrides: Partial<ModelProfile> = {}): ModelProfile {
  const at = 1_766_000_120_000;
  const stats: ModelProfileStats = {
    kinds: ["chat"],
    lastAt: at,
    thinking: true,
    thinkingTokens: 88,
    firstTokenMs: 6_200,
    tokensPerSecond: 57.5,
    kindSpeeds: { chat: { tokensPerSecond: 57.5, medianMs: null } },
    kindPoints: { chat: 88 },
    kindSuites: { chat: "quality:math,quality:logic" },
    kindStale: {},
    capabilityProfiles: {},
    capabilities: {
      math: { state: "ok", at, kind: "chat", recordId: "mt_test_1" },
      logic: { state: "fail", at, kind: "chat", recordId: "mt_test_1" },
      tools: { state: "partial", at, kind: "chat", recordId: "mt_test_1" },
      vision: { state: "ok", at, kind: "chat", recordId: "mt_test_1" },
    },
    latest: { chat: { verdict: "good", score: 9, total: 11, at } },
  };
  const merged: ModelProfile = {
    baseUrl: "http://dui-ai:13305/v1",
    model: "Qwen3.6-35B-A3B-GGUF",
    modelType: "chat",
    ...stats,
    // 預設只有一級（中）：卡片的下拉要有「兩級以上」才會出現，舊測試維持原樣。
    levels: [{ level: "medium", ...stats }],
    defaultLevel: "medium",
    ...overrides,
  };
  // 覆寫的是上層欄位時，唯一的那一級也要跟著 —— 卡片看的是 levels，不是上層。
  if (!overrides.levels) {
    const level: ModelLevelProfile = {
      level: merged.defaultLevel,
      kinds: merged.kinds,
      lastAt: merged.lastAt,
      thinking: merged.thinking,
      thinkingTokens: merged.thinkingTokens,
      firstTokenMs: merged.firstTokenMs,
      tokensPerSecond: merged.tokensPerSecond,
      kindSpeeds: merged.kindSpeeds,
      kindPoints: merged.kindPoints,
      kindSuites: merged.kindSuites,
      kindStale: merged.kindStale,
      capabilities: merged.capabilities,
      capabilityProfiles: merged.capabilityProfiles,
      latest: merged.latest,
    };
    merged.levels = [level];
  }
  return merged;
}

/** 每一顆測試鈕預設「有 Cube 可跑」，只有嵌入／決策故意拿掉（測「停用要說為什麼」）。 */
function page(
  input: {
    profiles?: ModelProfile[];
    profilePage?: number;
    available?: Record<string, boolean>;
    capabilityTest?: boolean;
    /** 表單記住的思考級（cookie 帶進來的）；不填＝沒有記住，用預設中。 */
    reasoning?: ReasoningLevel | null;
  } = {},
) {
  return modelTestPage({
    user: USER,
    profiles: input.profiles ?? [],
    profilePage: input.profilePage,
    defaults: {
      baseUrl: "http://dui-ai:13305/v1",
      model: "Qwen3.6-35B-A3B-GGUF",
      reasoning: input.reasoning,
    },
    available: {
      basic: true,
      agent: true,
      math: true,
      logic: true,
      translation: true,
      embedding: false,
      reasoning: true,
      decision: false,
      vision: true,
      context: true,
      ...(input.available ?? {}),
    },
    capabilityTest: input.capabilityTest,
  });
}

/** 把畫像那一區切成每張卡（`data-model-profile` 是卡片起始標記）。 */
function cards(html: string): string[] {
  const section = html.slice(html.indexOf('id="mt-profiles"'));
  // 只留畫像那一區：後面的 <script> 與 #page-model 也含同一批字（例如 pageModel
  // 說「端點不收圖會記成不支援」），不切掉的話「卡片上沒有某句話」根本驗不到。
  const body = section.slice(0, section.indexOf("</section>"));
  return body.split("data-model-profile").slice(1);
}

/** 卡片上的一級（最近那一級、同段裡有分數的那一級…）：分數用 `kindPoints` 的數量表示。 */
function levelView(
  level: ModelLevelProfile["level"],
  kindPoints: number | Partial<Record<ModelLevelProfile["kinds"][number], number>> = 90,
): ModelLevelProfile {
  const at = 1_766_000_120_000;
  const points = (typeof kindPoints === "number" ? { chat: kindPoints } : kindPoints) as Partial<
    Record<ModelLevelProfile["kinds"][number], number>
  >;
  return {
    level,
    kinds: Object.keys(points) as ModelLevelProfile["kinds"],
    lastAt: at,
    thinking: level !== "none",
    thinkingTokens: level === "none" ? null : 160,
    firstTokenMs: 6_000,
    tokensPerSecond: 50,
    kindSpeeds: { chat: { tokensPerSecond: 50, medianMs: null } },
    kindPoints: points,
    kindSuites: { chat: "quality:math" },
    kindStale: {},
    capabilities: {},
    capabilityProfiles: {},
    latest: {},
  };
}

/** 取出表單裡的思考選單（從 `data-mt-reasoning` 到 `</select>`）。 */
function reasoningSelect(html: string): string {
  const start = html.indexOf("data-mt-reasoning");
  expect(start).toBeGreaterThan(-1);
  return html.slice(start, html.indexOf("</select>", start));
}

/** 取出 `#page-model` 裡的 JSON（助手看的那一份）。 */
function pageModelOf(html: string): unknown {
  const match = /<script type="application\/json" id="page-model">([\s\S]*?)<\/script>/.exec(html);
  expect(match).not.toBeNull();
  return JSON.parse(match?.[1] ?? "null");
}

describe("模型測試頁", () => {
  test("一排測試鈕與表單都在；代理測試也是這一頁的鈕（不再只能到綁定頁跑）", () => {
    const html = page();
    for (const id of ["basic", "advanced", "agent", "math", "logic", "translation", "code", "embedding", "decision", "vision", "context"]) {
      expect(html).toContain(`data-mt-suite="${id}"`);
      expect(html).toContain(`data-mt-suite-block="${id}"`);
    }
    // 「推理測試」併進「基本測試」了：兩顆鈕做同一件事只會讓人挑錯。
    expect(html).not.toContain('data-mt-suite="reasoning"');
    expect(html).toContain("代理測試");
    // 表單：端點、金鑰、模型、思考等級（不再有「額外請求參數」那格原始 JSON）。
    expect(html).toContain("data-mt-base-url");
    expect(html).toContain("data-mt-api-key");
    expect(html).toContain("data-mt-model");
    expect(html).toContain("data-mt-reasoning");
    expect(html).not.toContain("data-mt-extra");
    expect(html).toContain("data-mt-fetch-models");
    expect(html).toContain("data-mt-manual-model");
    expect(html).toContain("data-mt-model-select");
    // 「抓到 21 個卻按不出東西」就是 datalist：點一下不會展開。清單要用真的 select。
    expect(html).not.toContain("<datalist");
    expect(html).not.toContain('list="mt-model-list"');
    // 測試視窗：進度條與「現在在測哪一項」都在同一個 dialog 裡。
    expect(html).toContain("data-mt-dialog");
    expect(html).toContain("data-mt-progress");
    expect(html).toContain("data-mt-current");
    // 預設值來自目前綁定的 AI Cube。
    expect(html).toContain('value="http://dui-ai:13305/v1"');
    expect(html).toContain('value="Qwen3.6-35B-A3B-GGUF"');
  });

  test("沒有可執行 Cube 的測試：按鈕停用，並說要先裝哪一顆", () => {
    const html = page();
    expect(html).toMatch(/data-mt-suite="embedding"[^>]*disabled/);
    expect(html).toMatch(/data-mt-suite="decision"[^>]*disabled/);
    expect(html).toContain("先到「Cube 資源庫」安裝對應的官方 Cube");
  });

  test("基本測試只量推理能力：兩項逐項列出（暖機＋推理能力），不再把 6 題綁在一起", () => {
    const html = page();
    const start = html.indexOf('data-mt-suite-block="basic"');
    const end = html.indexOf('data-mt-suite-block="advanced"');
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const block = html.slice(start, end);
    expect(block).toContain("暖機");
    expect(block).toContain("推理能力");
    // 6 題搬到進階測試了：這裡一題都不該有（換等級時才不用等偵測）。
    expect(block).not.toContain('data-mt-line="quality:math"');
    expect(block).not.toContain("首字延遲");
    expect(block).toContain('max="2"');
  });

  test("推理能力那一步展開成九個小請求：預設收起來，一項一列（等的時候才不會像卡住）", () => {
    const html = page();
    const start = html.indexOf('data-mt-suite-block="basic"');
    const end = html.indexOf('data-mt-suite-block="advanced"');
    const block = html.slice(start, end);
    // 九筆＝基準×2、關×2、五個候選等級各一（見 AI_TEST_CAPABILITY_PROBES）。
    expect(AI_TEST_CAPABILITY_PROBES.length).toBe(9);
    for (const probe of AI_TEST_CAPABILITY_PROBES) {
      expect(block).toContain(`data-mt-sub="${probe.id}"`);
      expect(block).toContain(probe.label);
    }
    // 沒按下去之前不佔版面：清單是 hidden，上面那句 hint 已經說「送 9 個小請求」。
    expect(block).toContain('class="mt-1 space-y-0.5 hidden" data-mt-sub-list');
    expect(block).toContain("送 9 個小請求");
    // 沒有能力偵測那一步區塊（進階測試）不該多一份清單。
    const advanced = html.slice(html.indexOf('data-mt-suite-block="advanced"'), html.indexOf('data-mt-suite-block="agent"'));
    expect(advanced).not.toContain("data-mt-sub-list");
  });

  test("進階測試：9 項逐項列出（暖機＋首字＋速度＋6 題），沒有推理能力那一步", () => {
    const html = page();
    const start = html.indexOf('data-mt-suite-block="advanced"');
    const end = html.indexOf('data-mt-suite-block="agent"');
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const block = html.slice(start, end);
    for (const label of ["暖機", "首字延遲", "生成速度", "算數", "邏輯", "指令遵循", "JSON 格式", "常識", "工具呼叫"]) {
      expect(block).toContain(label);
    }
    expect(block).toContain('max="9"');
    expect(block).toContain('data-mt-line="quality:math"');
    // 不再偵測：對照表上次量過（伺服器從 DB 找得到就注入）。
    expect(block).not.toContain('data-mt-line="capabilities"');
  });

  test("程式測試：8 項逐項列出（暖機＋首字＋速度＋5 題程式題），每一題都真的執行", () => {
    const html = page();
    const start = html.indexOf('data-mt-suite-block="code"');
    const end = html.indexOf('data-mt-suite-block="embedding"');
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const block = html.slice(start, end);
    for (const label of [
      "暖機",
      "首字延遲",
      "生成速度",
      "字串反轉",
      "括號配對",
      "修 bug",
      "除錯（三支函式）",
      "時間解析",
    ]) {
      expect(block).toContain(label);
    }
    expect(block).toContain('max="8"');
    expect(block).toContain('data-mt-line="code:reverse"');
    expect(block).toContain('data-mt-line="code:debug"');
    // 程式測試不偵測推理能力：對照表由「基本測試」量，這裡只量速度與五題。
    expect(block).not.toContain('data-mt-line="capabilities"');
  });

  test("已經有對照表的模型：把鍵內嵌給畫面（換等級／代理測試才跳得過偵測）", () => {
    const at = 1_766_000_120_000;
    const withMapping = page({
      profiles: [
        profile({
          capabilityProfiles: {
            chat: {
              profile: {
                reasoning: true,
                mapping: { none: "none", low: "none", medium: "on", high: "on" },
                forConfig: { baseUrl: "http://dui-ai:13305/v1", model: "Qwen3.6-35B-A3B-GGUF" },
              },
              at,
            },
          },
        }),
      ],
    });
    const match = /<script type="application\/json" id="mt-known-capabilities">([\s\S]*?)<\/script>/.exec(
      withMapping,
    );
    expect(match).not.toBeNull();
    // 鍵＝端點＋NUL＋模型名（模型名或端點都可能含空白，不能用空格當分隔）。
    expect(JSON.parse(match?.[1] ?? "{}")).toEqual({
      "http://dui-ai:13305/v1\u0000Qwen3.6-35B-A3B-GGUF": {
        reasoning: true,
        groups: BINARY_REASONING_GROUPS,
      },
    });
    // 沒量過對照表的模型不列：換等級時老實跑一次偵測。
    expect(page({ profiles: [profile()] })).toContain('id="mt-known-capabilities">{}</script>');
    // 端點尾端的斜線不算不同台。
    const slashed = page({
      profiles: [
        profile({
          baseUrl: "http://dui-ai:13305/v1/",
          capabilityProfiles: {
            chat: {
              profile: {
                reasoning: true,
                mapping: { none: "none", low: "none", medium: "on", high: "on" },
                forConfig: { baseUrl: "http://dui-ai:13305/v1", model: "Qwen3.6-35B-A3B-GGUF" },
              },
              at,
            },
          },
        }),
      ],
    });
    const slashedMatch = /<script type="application\/json" id="mt-known-capabilities">([\s\S]*?)<\/script>/.exec(
      slashed,
    );
    expect(JSON.parse(slashedMatch?.[1] ?? "{}")).toEqual({
      "http://dui-ai:13305/v1\u0000Qwen3.6-35B-A3B-GGUF": {
        reasoning: true,
        groups: BINARY_REASONING_GROUPS,
      },
    });
  });

  test("舊版量測（沒有四級對照表）：當成還沒量過，下一次偵測要補上", () => {
    const at = 1_766_000_120_000;
    // Qwen4 在 2026-12-06 那一份：看得到開／關，看不到四級對照表，也沒有每一級的
    // 證據。它對「設定對不對」來說仍然有效，但卡片畫不出「思考模式」；要是還把它
    // 記成「量過」，偵測就永遠被跳過，那一行永遠空著。
    const legacy = page({
      profiles: [
        profile({
          capabilityProfiles: {
            chat: {
              profile: {
                reasoning: true,
                enable: true,
                disable: true,
                disableVia: ["reasoning_effort", "chat_template_kwargs"],
                efforts: [],
                forConfig: { baseUrl: "http://dui-ai:13305/v1", model: "Qwen3.6-35B-A3B-GGUF" },
              },
              at,
            },
          },
        }),
      ],
    });
    expect(legacy).toContain('id="mt-known-capabilities">{}</script>');
    // 非推理模型的新版量測（只留每一級的證據）仍然算量過：它本來就沒有四級可畫。
    const nonReasoning = page({
      profiles: [
        profile({
          capabilityProfiles: {
            chat: {
              profile: {
                reasoning: false,
                evidence: { levels: { low: { ok: true, thinking: false } } },
                forConfig: { baseUrl: "http://dui-ai:13305/v1", model: "Qwen3.6-35B-A3B-GGUF" },
              },
              at,
            },
          },
        }),
      ],
    });
    const nonReasoningMatch =
      /<script type="application\/json" id="mt-known-capabilities">([\s\S]*?)<\/script>/.exec(
        nonReasoning,
      );
    expect(JSON.parse(nonReasoningMatch?.[1] ?? "{}")).toEqual({
      "http://dui-ai:13305/v1\u0000Qwen3.6-35B-A3B-GGUF": {
        reasoning: false,
        groups: [],
      },
    });
  });

  test("表單的思考選單照量到的段數畫：兩段只有關／開，不思考只剩關", () => {
    const at = 1_766_000_120_000;
    const capability = (reasoning: boolean, mapping?: Record<string, string>) =>
      profile({
        capabilityProfiles: {
          chat: {
            profile: {
              reasoning,
              ...(mapping ? { mapping } : { evidence: { levels: { low: { ok: true, thinking: false } } } }),
              forConfig: { baseUrl: "http://dui-ai:13305/v1", model: "Qwen3.6-35B-A3B-GGUF" },
            },
            at,
          },
        },
      });

    // Qwen3-Next 那種：低跟關一樣、高跟中一樣 → 只給「關／開」，不列低與高。
    const binary = reasoningSelect(
      page({ profiles: [capability(true, { none: "none", low: "none", medium: "on", high: "on" })] }),
    );
    expect(binary).toContain('data-mt-mode="binary"');
    expect(binary).toContain(">關</option>");
    expect(binary).toContain(">開</option>");
    expect(binary).not.toContain(">低</option>");
    expect(binary).not.toContain(">高（最強）</option>");
    expect(binary.match(/<option/g)?.length).toBe(2);

    // 四級各自不同：四級照留（Qwen4 那種）。
    const four = reasoningSelect(
      page({ profiles: [capability(true, { none: "none", low: "low", medium: "high", high: "xhigh" })] }),
    );
    expect(four).toContain('data-mt-mode="four"');
    expect(four.match(/<option/g)?.length).toBe(4);

    // 量到不思考：只剩「關」並鎖住，不再給一個四級下拉。
    const off = reasoningSelect(page({ profiles: [capability(false)] }));
    expect(off).toContain('data-mt-mode="off"');
    expect(off).toContain(" disabled");
    expect(off).toContain(">關（不思考）</option>");
    expect(off.match(/<option/g)?.length).toBe(1);
  });

  test("代理測試：6 項逐項列出（速度與能力 + agent 基礎 4 題 + 深入 4 題）", () => {
    const html = page();
    const start = html.indexOf('data-mt-suite-block="agent"');
    const end = html.indexOf('data-mt-suite-block="math"');
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const block = html.slice(start, end);
    for (const label of ["暖機", "推理能力", "首字延遲", "生成速度", "agent 能力（基礎）", "agent 深入"]) {
      expect(block).toContain(label);
    }
    expect(block).toContain('max="6"');
    expect(block).toContain('data-mt-line="agent"');
    expect(block).toContain('data-mt-line="agent-deep"');
    // 深入題已經有題目：不能印「這一項的深入題還沒定案」（那會讓使用者以為只跑基礎）。
    expect(block).not.toContain("深入題還沒定案");
  });

  test("Cube 沒有 capabilities()：基本測試整顆不畫（它就是偵測本身），代理測試也少了那一格", () => {
    const html = page({ capabilityTest: false });
    // 留一顆按了什麼都不會跑的鈕只會讓人以為壞了。
    expect(html).not.toContain('data-mt-suite="basic"');
    expect(html).not.toContain('data-mt-suite-block="basic"');
    expect(html).toContain("沒有實作能力偵測");
    // 代理測試 6 項減 1＝5 項。
    const agent = html.slice(
      html.indexOf('data-mt-suite-block="agent"'),
      html.indexOf('data-mt-suite-block="math"'),
    );
    expect(agent).not.toContain('data-mt-line="capabilities"');
    expect(agent).toContain('max="5"');
  });

  test("上下文測試：先開設計說明（不假裝已經量到）", () => {
    const html = page();
    expect(html).toContain('data-mt-suite="context"');
    expect(html).toContain("4K → 16K → 64K → 128K");
    expect(html).toContain("塞得進去");
  });

  test("測試紀錄不再顯示：這一頁只有畫像（紀錄還在 DB，只是不畫出來）", () => {
    const html = page({ profiles: [profile()] });
    // 標題、表頭、明細、刪除鈕全部拿掉：留一半會讓人有「紀錄壞掉了」的錯覺。
    // （卡片上的垃圾桶確認字串也有「測試紀錄」四個字，所以看的是那個區塊的標題。）
    expect(html).not.toContain("測試紀錄</h2>");
    expect(html).not.toContain("量到的數字");
    expect(html).not.toContain("/model-tests/mt_test_1/delete");
    // 畫像還在，而且還看得到「最近」的時間。
    expect(html).toContain('id="mt-profiles"');
    expect(html).toContain("最近");
  });

  test("模型畫像：同一顆模型的各種結論都在（不會只剩最新那一種）", () => {
    const at = 1_766_000_120_000;
    const html = page({
      profiles: [
        profile({
          kinds: ["chat", "agent", "translation"],
          latest: {
            chat: { verdict: "good", score: 9, total: 11, at },
            agent: { verdict: "good", score: 5, total: 6, at },
            translation: { verdict: "poor", score: 2, total: 6, at },
          },
        }),
      ],
    });
    // 對話、agent、翻譯三種結論都要在同一列出現。
    expect(html).toContain("9/11");
    expect(html).toContain("5/6");
    expect(html).toContain("2/6");
    // 畫面上只留分數（v2.01.23）：那個分數是品質＋速度，判定字只留在資料庫。
    expect(html).toContain("88 分");
    expect(html).not.toContain(">適合<");
    expect(html).not.toContain(">不適用<");
  });

  test("模型畫像：看圖結論跟著模型走（不會因為換測 agent 就消失）", () => {
    const at = 1_766_000_120_000;
    const html = page({
      profiles: [
        profile({
          kinds: ["chat", "agent"],
          capabilities: {
            vision: { state: "fail", at, kind: "chat", recordId: "mt_chat" },
          },
          latest: {
            chat: { verdict: "good", score: 9, total: 11, at },
            agent: { verdict: "good", score: 5, total: 6, at },
          },
        }),
      ],
    });
    // 端點不收圖：看圖那一格是紅的（data-state=fail），不是「不支援」。
    const [card] = cards(html);
    expect(card).toMatch(/data-cap="vision" data-state="fail"/);
    expect(card).toContain("看圖：不會");
    expect(card).not.toContain("不支援");
  });

  test("卡片：推理模型給思考對照表與四級下拉，切換看各級結果（沒測過的那級說清楚）", () => {
    const at = 1_766_000_120_000;
    const level = (name: "none" | "high", points: number): ModelLevelProfile => ({
      level: name,
      kinds: ["chat"],
      lastAt: at,
      thinking: name !== "none",
      thinkingTokens: name === "none" ? null : 160,
      firstTokenMs: 6_000,
      tokensPerSecond: 50,
      kindSpeeds: { chat: { tokensPerSecond: 50, medianMs: null } },
      kindPoints: { chat: points },
      kindSuites: { chat: "quality:math" },
      kindStale: {},
      capabilities: {},
      capabilityProfiles: {},
      latest: { chat: { verdict: "good", score: 6, total: 6, at } },
    });
    const html = page({
      profiles: [
        profile({
          levels: [level("high", 98), level("none", 72)],
          defaultLevel: "high",
          capabilityProfiles: {
            chat: {
              profile: {
                reasoning: true,
                disable: true,
                mapping: { none: "none", low: "low", medium: "high", high: "xhigh" },
              },
              at,
            },
          },
        }),
      ],
    });
    // 對照表：四級各自不同＝四顆徽章，顏色照關／低／中／高（紅／黃／藍／綠）；
    // 實際送的參數（none／low／high／xhigh）不再畫在卡片上（v2.01.30）。
    expect(html).toContain("思考模式");
    expect(html).not.toContain("思考對照表");
    const [card] = cards(html);
    expect(card).not.toContain("xhigh");
    const modeBadges = card.match(/data-mt-mode="[^"]*"/g) ?? [];
    expect(modeBadges).toEqual([
      'data-mt-mode="none"',
      'data-mt-mode="low"',
      'data-mt-mode="medium"',
      'data-mt-mode="high"',
    ]);
    expect(card).toContain('badge badge-sm badge-error" data-mt-mode="none">關</span>');
    expect(card).toContain('badge badge-sm badge-warning" data-mt-mode="low">低</span>');
    expect(card).toContain('badge badge-sm badge-primary" data-mt-mode="medium">中</span>');
    expect(card).toContain('badge badge-sm badge-success" data-mt-mode="high">高</span>');
    // 下拉：四級都列，沒跑過的那幾級標「還沒測」，不是假裝有結果。
    expect(html).toContain('data-mt-level aria-label');
    expect(html).toContain("高（最近）");
    expect(html).toContain("低（還沒測）");
    expect(html).toContain("這一級還沒測過");
    // 兩級面板：預設那一級（高）看得見，關起來的那一級先藏著（由下拉切換）。
    expect(html).toContain('data-mt-level-panel="high"');
    expect(html).toContain('class="mt-2 hidden" data-mt-level-panel="none"');
  });

  test("卡片：只有開／關的模型把四級收成兩顆（關 = 低 紅、開 = 中 = 高 綠）", () => {
    const at = 1_766_000_120_000;
    const level = (name: "none" | "medium"): ModelLevelProfile => ({
      level: name,
      kinds: ["chat"],
      lastAt: at,
      thinking: name !== "none",
      thinkingTokens: name === "none" ? null : 160,
      firstTokenMs: 6_000,
      tokensPerSecond: 50,
      kindSpeeds: { chat: { tokensPerSecond: 50, medianMs: null } },
      kindPoints: { chat: 90 },
      kindSuites: { chat: "quality:math" },
      kindStale: {},
      capabilities: {},
      capabilityProfiles: {},
      latest: { chat: { verdict: "good", score: 6, total: 6, at } },
    });
    const html = page({
      profiles: [
        profile({
          levels: [level("medium"), level("none")],
          defaultLevel: "medium",
          capabilityProfiles: {
            chat: {
              profile: {
                reasoning: true,
                disable: true,
                // Qwen3-Next（reasoning_effort）的形狀：關／低都送 none、中／高都送 on。
                mapping: { none: "none", low: "none", medium: "on", high: "on" },
              },
              at,
            },
          },
        }),
      ],
    });
    const [card] = cards(html);
    // 只有兩顆：四級裡「關／低」同一段、「中／高」同一段 —— 一眼看出這顆只有開跟關。
    expect(card.match(/data-mt-mode="[^"]*"/g)).toEqual([
      'data-mt-mode="none,low"',
      'data-mt-mode="medium,high"',
    ]);
    expect(card).toContain('badge badge-sm badge-error" data-mt-mode="none,low">關 = 低</span>');
    // 「開」不是選單上的字：不寫進徽章就看不出「中」和「高」是同一個開關。
    expect(card).toContain('badge badge-sm badge-success" data-mt-mode="medium,high">開 = 中 = 高</span>');
    // 下拉只有兩項，文字就「關」「開」：對照表已經在徽章上，選項不再重複「＝低」「＝中＝高」。
    // 「開」那一段含著最近跑過的中，所以先打開。
    expect(card.match(/<option /g)).toHaveLength(2);
    expect(card).toContain('<option value="none">關</option>');
    expect(card).toContain('<option value="medium" selected>開（最近）</option>');
    // 面板也是一段一個：低／高不會各多一個（切過去只會看到一模一樣的東西）。
    expect(card).not.toContain('data-mt-level-panel="low"');
    expect(card).not.toContain('data-mt-level-panel="high"');
    expect(card).toContain('class="mt-2" data-mt-level-panel="medium"');
    expect(card).toContain('class="mt-2 hidden" data-mt-level-panel="none"');
    // 參數本身（none／on）不再畫出來。
    expect(card).not.toContain("enable_thinking");
  });

  test("卡片：兩段模型只測過低與高時，選項與面板停在真的跑過的那兩級", () => {
    const html = page({
      profiles: [
        profile({
          levels: [levelView("low", 90), levelView("high", 88)],
          defaultLevel: "low",
          capabilityProfiles: {
            chat: {
              profile: {
                reasoning: true,
                mapping: { none: "none", low: "none", medium: "on", high: "on" },
              },
              at: 1_766_000_120_000,
            },
          },
        }),
      ],
    });
    const [card] = cards(html);
    // 選項的值是「面板真的畫得出來的那一級」：段內的關鍵字（none／medium）沒有資料，
    // 拿它當值只會切到一張空白面板，所以用段裡真的跑過的低／高。
    expect(card).toContain('<option value="low" selected>關（最近）</option>');
    expect(card).toContain('<option value="high">開</option>');
    expect(card).toContain('class="mt-2" data-mt-level-panel="low"');
    expect(card).toContain('class="mt-2 hidden" data-mt-level-panel="high"');
  });

  test("卡片：同一段裡兩級都跑過，畫「有分數的那一級」（最近那一級沒有分數也不消失）", () => {
    const html = page({
      profiles: [
        profile({
          // 關只有一輪對話、低有兩份分數：只畫最近那一級（關）會讓低的分數不見。
          levels: [levelView("none", 90), levelView("low", { chat: 90, agent: 88 })],
          defaultLevel: "none",
          capabilityProfiles: {
            chat: {
              profile: {
                reasoning: true,
                mapping: { none: "none", low: "none", medium: "on", high: "on" },
              },
              at: 1_766_000_120_000,
            },
          },
        }),
      ],
    });
    const [card] = cards(html);
    // 選項仍標「最近」（這一段含著最近跑過的關），但畫的是低那一份資料。
    expect(card).toContain('<option value="low" selected>關（最近）</option>');
    expect(card).toContain('class="mt-2" data-mt-level-panel="low"');
    expect(card).not.toContain('data-mt-level-panel="none"');
  });

  test("卡片：量到不思考且「最近」那一級沒有分數時，面板照樣看得見", () => {
    const html = page({
      profiles: [
        profile({
          levels: [levelView("medium", 90), levelView("none", { chat: 90, agent: 88 })],
          defaultLevel: "medium",
          capabilityProfiles: {
            chat: { profile: { reasoning: false, evidence: { levels: {} } }, at: 1_766_000_120_000 },
          },
        }),
      ],
    });
    const [card] = cards(html);
    expect(card).not.toContain("data-mt-level ");
    expect(card).toContain('class="mt-2" data-mt-level-panel="none"');
    expect(card).not.toContain('data-mt-level-panel="medium"');
  });

  test("卡片：還沒量到對照表時只列真的跑過的那幾級（不畫四個空面板）", () => {
    const html = page({
      profiles: [
        profile({
          levels: [levelView("high", 90), levelView("none", 72)],
          defaultLevel: "high",
          capabilityProfiles: {},
        }),
      ],
    });
    const [card] = cards(html);
    expect(card.match(/<option /g)).toHaveLength(2);
    expect(card).toContain('<option value="high" selected>高（最近）</option>');
    expect(card).toContain('<option value="none">關</option>');
    expect(card).not.toContain("（還沒測）");
    expect(card).not.toContain("這一級還沒測過");
  });

  test("卡片：四級都一樣時只畫一顆（全部等價，灰色＝看不出開關）", () => {
    const at = 1_766_000_120_000;
    const html = page({
      profiles: [
        profile({
          capabilityProfiles: {
            chat: {
              profile: {
                reasoning: true,
                mapping: { none: null, low: null, medium: null, high: null },
              },
              at,
            },
          },
        }),
      ],
    });
    const [card] = cards(html);
    expect(card.match(/data-mt-mode="[^"]*"/g)).toEqual(['data-mt-mode="none,low,medium,high"']);
    expect(card).toContain('badge badge-sm badge-ghost" data-mt-mode="none,low,medium,high">關 = 低 = 中 = 高</span>');
  });

  test("卡片版面：思考下拉在右上、時間在右下（時間不再擠在標題列，也沒有下載圖案）", () => {
    const at = 1_766_000_120_000;
    const level = (name: "none" | "high"): ModelLevelProfile => ({
      level: name,
      kinds: ["chat"],
      lastAt: at,
      thinking: name !== "none",
      thinkingTokens: name === "none" ? null : 160,
      firstTokenMs: 6_000,
      tokensPerSecond: 50,
      kindSpeeds: { chat: { tokensPerSecond: 50, medianMs: null } },
      kindPoints: { chat: 90 },
      kindSuites: { chat: "quality:math" },
      kindStale: {},
      capabilities: {},
      capabilityProfiles: {},
      latest: { chat: { verdict: "good", score: 6, total: 6, at } },
    });
    const html = page({
      profiles: [
        profile({
          levels: [level("high"), level("none")],
          defaultLevel: "high",
          capabilityProfiles: {
            chat: {
              profile: {
                reasoning: true,
                disable: true,
                mapping: { none: "none", low: "low", medium: "high", high: "xhigh" },
              },
              at,
            },
          },
        }),
      ],
    });
    const [card] = cards(html);
    // 下拉跟模型名稱同一個 flex 列（右上方），不是掉到下一行自成一行。
    expect(card).toContain("items-start justify-between");
    const levelAt = card.indexOf("data-mt-level ");
    expect(levelAt).toBeGreaterThan(-1);
    // 時間在最下面（面板之後），而且靠右。
    const lastAt = card.indexOf("data-mt-last-at");
    expect(lastAt).toBeGreaterThan(card.lastIndexOf("data-mt-level-panel"));
    expect(card).toMatch(/mt-2 flex items-center justify-end[^>]*data-mt-last-at/);
    expect(card.slice(lastAt)).toContain("最近");
    // 日期右邊有一顆垃圾桶：刪掉這張卡（同一個端點＋模型的全部紀錄）。
    // 卡片整張可點，所以垃圾桶自己送 POST；送出前一定先跳確認視窗。
    const trashAt = card.indexOf("data-mt-delete");
    expect(trashAt).toBeGreaterThan(lastAt);
    expect(card).toContain('method="post" action="/model-tests/delete"');
    expect(card).toContain('name="baseUrl"');
    expect(card).toContain('name="model"');
    expect(card).toContain('data-confirm="刪除「');
    expect(card).toContain("全部測試紀錄（所有思考等級與各種測試）");
    expect(card).toContain("無法復原");
    expect(card.slice(trashAt, trashAt + 600)).toContain("<svg");
    // 下載那顆圖示（箭頭落進盤子）與它的氣泡都拿掉了：卡片本來就整張可點。
    expect(card).not.toContain("M12 3.5v8.5");
    expect(card).toContain("填進上方表單再測一次");
    // 說明也要跟上：點下去搬的是「端點＋模型＋卡片上選的思考級」。
    expect(card).toContain("端點、模型與卡片上選的思考等級");
  });

  test("只量過推理能力的那一級：卡片寫「按進階測試才會量到分數」，不假裝是 0 分", () => {
    const at = 1_766_000_120_000;
    const html = page({
      profiles: [
        profile({
          // 基本測試（v2.01.29 起只做偵測）寫的那一輪：沒有分數、沒有能力。
          kindPoints: {},
          kindSuites: {},
          capabilities: {},
          latest: {},
          levels: [
            {
              level: "medium",
              kinds: ["chat"],
              lastAt: at,
              thinking: true,
              thinkingTokens: 120,
              firstTokenMs: null,
              tokensPerSecond: null,
              kindSpeeds: {},
              kindPoints: {},
              kindSuites: {},
              kindStale: {},
              capabilities: {},
              capabilityProfiles: {},
              latest: {},
            },
          ],
          defaultLevel: "medium",
          capabilityProfiles: {
            chat: {
              profile: {
                reasoning: true,
                forConfig: { baseUrl: "http://dui-ai:13305/v1", model: "Qwen3.6-35B-A3B-GGUF" },
              },
              at,
            },
          },
        }),
      ],
    });
    expect(html).toContain("這一級只量過推理能力（對照表）：按「進階測試」才會量到分數與速度。");
  });

  test("卡片：量到不思考的模型就算歷史上有兩級，也只畫一級、不給思考選單（Qwen3-Next）", () => {
    const at = 1_766_000_120_000;
    const level = (name: "none" | "medium"): ModelLevelProfile => ({
      level: name,
      kinds: ["chat"],
      lastAt: at,
      thinking: false,
      thinkingTokens: null,
      firstTokenMs: 1_500,
      tokensPerSecond: 40,
      kindSpeeds: { chat: { tokensPerSecond: 40, medianMs: null } },
      kindPoints: { chat: 92 },
      kindSuites: { chat: "quality:math" },
      kindStale: {},
      capabilities: {},
      capabilityProfiles: {},
      latest: { chat: { verdict: "good", score: 6, total: 6, at } },
    });
    const html = page({
      profiles: [
        profile({
          model: "Qwen3-Next-80B-A3B-Instruct-GGUF",
          // 歷史資料：「關」和「中」各跑過一次（四級送出去的參數其實一樣）。
          levels: [level("medium"), level("none")],
          defaultLevel: "medium",
          capabilityProfiles: {
            chat: {
              profile: {
                reasoning: false,
                evidence: { levels: { low: { ok: true, thinking: false } } },
              },
              at,
            },
          },
        }),
      ],
    });
    const [card] = cards(html);
    // 不給下拉：那四級對它沒有意義，切了只會以為結果不同。
    expect(card).not.toContain("data-mt-level ");
    // 只畫「最近」那一級，另一級（同一次行為）不再重複畫一遍。
    expect(card.match(/data-mt-level-panel=/g)).toHaveLength(1);
    expect(card).toContain('data-mt-level-panel="medium"');
    expect(card).not.toContain('data-mt-level-panel="none"');
    // 點下去填表單時，說明要講「這顆量到不思考、思考會填關」。
    expect(card).toContain("量到不思考，思考會填「關」");
  });

  test("卡片：非推理模型不給四級下拉（四級跑起來一樣，給了下拉只會誤導）", () => {
    const at = 1_766_000_120_000;
    const html = page({
      profiles: [
        profile({
          capabilityProfiles: {
            chat: { profile: { reasoning: false, mapping: undefined }, at },
          },
        }),
      ],
    });
    expect(html).not.toContain('data-mt-level aria-label');
    expect(html).not.toContain("data-mt-mapping");
  });

  test("模型畫像：能力收成圖示＋顏色，字面說明放滑鼠提示（卡片不再一大段字）", () => {
    const html = page({ profiles: [profile()] });
    // 思考、速度、首字：圖示＋數字，不再寫「思考：會（88 token）」這種句子。
    expect(html).toContain("會思考 88 tok");
    expect(html).toContain("57.5 tok/s");
    expect(html).toContain("6.2s");
    // 量得到的能力都畫成圖示（9 項對話＋翻譯／嵌入／決策）；狀態在 data-state 上，
    // 顏色由 class 決定。
    for (const id of [
      "math",
      "logic",
      "instruction",
      "format",
      "knowledge",
      "tools",
      "code",
      "draw",
      "vision",
      "translation",
      "embedding",
      "decision",
    ]) {
      expect(html).toContain(`data-cap="${id}"`);
    }
    // 沒有 Cube 可量的（語音、生成圖片、動畫）不畫圖示，只在說明列寫一次。
    expect(html).not.toContain('data-cap="image"');
    expect(html).not.toContain('data-cap="audio-in"');
    expect(html).toMatch(/data-cap="math" data-state="ok"/);
    expect(html).toMatch(/data-cap="tools" data-state="partial"/);
    expect(html).toMatch(/data-cap="logic" data-state="fail"/);
    // 綠＝會、黃＝部分、紅＝不會；沒量到的是灰的（不是紅的）。
    expect(html).toContain("bg-success-soft");
    expect(html).toContain("bg-warning-soft");
    expect(html).toContain("bg-error-soft");
    expect(html).toMatch(/data-cap="code" data-state="none"/);
    // 圖示是真的 SVG，而且是吃 currentColor 的線條圖（換主題不必改圖）。
    expect(html).toContain("<svg");
    expect(html).toContain('stroke="currentColor"');
    // 沒量到的能力**不再**每張卡片寫一句「還沒量到：…」。
    expect(html).not.toContain("還沒量到：");
    // 說明列一頁只寫一次：顏色代表什麼、冠軍是什麼、哪些能力沒有 Cube 可量。
    expect(html).toContain("data-mt-legend");
    expect(html).toContain("冠軍＝同一端點、同一種測試、同一個思考等級、同一套題分數最高");
    // 一顆 100 分掛著卻沒有獎盃，要知道是「沒得比」不是壞掉。
    expect(html).toContain("沒得比");
    expect(html).toContain("生成圖片");
    expect(html).toContain("沒有對應的 Cube");
  });

  test("模型畫像：嵌入模型的小圖也要亮（翻譯／嵌入／決策的狀態由那一種測試的判定換算）", () => {
    const at = 1_766_000_120_000;
    const html = page({
      profiles: [
        profile({
          kinds: ["embedding", "translation"],
          thinking: null,
          thinkingTokens: null,
          firstTokenMs: null,
          tokensPerSecond: null,
          kindSpeeds: { embedding: { tokensPerSecond: null, medianMs: 120 } },
          kindPoints: { embedding: 100, translation: 71 },
          kindSuites: {},
          capabilities: {},
          latest: {
            embedding: { verdict: "good", score: 6, total: 6, at },
            translation: { verdict: "fair", score: 4, total: 6, at },
          },
        }),
      ],
    });
    // 以前這三項不放進卡片：剛測完嵌入，下面的小圖還是全灰，看起來像什麼都沒量到。
    expect(html).toMatch(/data-cap="embedding" data-state="ok"/);
    expect(html).toMatch(/data-cap="translation" data-state="partial"/);
    // 沒測過（或沒判定）的那一項是灰的，不是紅的。
    expect(html).toMatch(/data-cap="decision" data-state="none"/);
    expect(html).toContain("嵌入 · 會");
    expect(html).toContain("翻譯 · 部分");
    // 沒量到的三項要說「按哪一顆」：翻譯／嵌入／決策各有自己的鈕，不是「進階測試」。
    expect(html).toContain("按「決策測試」就會量到");
  });

  test("模型畫像：滑鼠移過圖示就講「這顆是什麼、怎麼量的」（氣泡，不是要等一秒的 title）", () => {
    const html = page({ profiles: [profile()] });
    // 每一格能力都有氣泡：標題＝能力名·狀態、內文＝怎麼量、小字＝什麼時候量的。
    expect(html).toContain("mt-tip-box");
    expect(html).toContain("算數 · 會");
    expect(html).toContain("怎麼量：多步算術、質數計數、三位數乘法（三題全過才算會）");
    expect(html).toContain("量的</span>");
    // 沒量到的也要說得出來「為什麼現在是灰的、要怎麼量」。
    expect(html).toContain("指令 · 還沒量到");
    expect(html).toContain("跑一次進階測試就會量到");
    // 圖示（Σ／燈泡／書…）光看形狀分不出是哪一項 —— 氣泡一定要有「怎麼量」那句，
    // 不能只寫「會／不會」（那是上一版被說「看不懂圖示」的原因）。
    expect(html).not.toMatch(/data-cap="math"[^>]*title=/);
    expect(html).toMatch(/data-cap="math"[^>]*aria-label="算數：會。怎麼量：/);
    // 思考／速度／首字三顆小圖示也一樣（原本是原生 title）。
    expect(html).toContain("會不會先想再答");
    expect(html).toContain("每秒吐幾個 token");
    expect(html).toContain("到第一個字出現要多久");
  });

  test("模型畫像：氣泡是純 CSS 的，樣式真的產生得出來（不然滑過去什麼都不會出現）", async () => {
    const { unoCssFor } = await import("../services/uno");
    const css = await unoCssFor(page({ profiles: [profile()] }));
    // hover 才顯示、浮在卡片上不推走版面、字色跟著主題走。
    expect(css).toContain(".mt-tip-box{");
    expect(css).toContain(".mt-tip:hover>.mt-tip-box{display:block}");
    expect(css).toContain("position:absolute");
    expect(css).toContain("pointer-events:none");
    // 氣泡要壓過兩側抽屜（fixed z-50）：只寫 40 時靠左的圖示會被左選單蓋掉一半
    // —— 實測發生過（第一張卡的「邏輯」提示被選單切掉）。
    const bubbleZ = Number(/\.mt-tip-box\{[^}]*z-index:(\d+)/.exec(css)?.[1] ?? 0);
    const drawerZ = Math.max(
      0,
      ...[...css.matchAll(/\.shell-(?:sidebar|chat)\{[^}]*z-index:(\d+)/g)].map((match) => Number(match[1])),
    );
    expect(bubbleZ).toBeGreaterThan(drawerZ);
    // 貼邊的兩顆往內收，15rem 的氣泡不會凸出去變成橫向捲軸。
    expect(css).toContain(".mt-tip:first-child>.mt-tip-box{left:0");
    expect(css).toContain(".mt-tip:last-child>.mt-tip-box{left:auto;right:0");
    // 底／字走主題色，深色模式不必另外寫 dark:。
    expect(css).toContain("background:var(--c-base-content)");
    expect(css).toContain("color:var(--c-base-100)");
  });

  test("模型畫像：卡片照傳進來的順序印（服務已把「最近」排新到舊，剛測完的排第一張）", () => {
    const at = 1_766_000_120_000;
    const html = page({
      profiles: [
        profile({ model: "剛測完的模型", lastAt: at }),
        profile({ model: "上一顆模型", lastAt: at - 60_000 }),
        profile({ model: "更早的模型", lastAt: at - 120_000 }),
      ],
    });
    const section = html.slice(html.indexOf('id="mt-profiles"'));
    const cards = [...section.matchAll(/data-model-profile/g)];
    expect(cards).toHaveLength(3);
    // 第一張卡就是第一筆：畫像這一區不重排，順序由服務決定一次。
    expect(section.indexOf("剛測完的模型")).toBeLessThan(section.indexOf("上一顆模型"));
    expect(section.indexOf("上一顆模型")).toBeLessThan(section.indexOf("更早的模型"));
  });

  test("模型名稱與端點都跳脫（不能從測試資料注入 HTML）", () => {
    const html = page({
      profiles: [
        profile({
          model: `<script>alert(1)</script>`,
          baseUrl: `http://x/"><img src=x onerror=alert(1)>`,
        }),
      ],
    });
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;script&gt;");
  });

  test("頁面中繼資料符合 schema，而且說得出「哪一顆適合 agent」", () => {
    const at = 1_766_000_120_000;
    const html = page({
      profiles: [
        profile({
          kinds: ["agent"],
          capabilities: {},
          latest: { agent: { verdict: "good", score: 6, total: 6, at } },
        }),
      ],
    });
    const parsed = pageModelSchema.safeParse(pageModelOf(html));
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(parsed.data.path).toBe("/model-tests");
    const text = parsed.data.facts.join(" ");
    expect(text).toContain("適合當 agent");
    expect(text).toContain("Qwen3.6-35B-A3B-GGUF");
  });

  test("抓清單：選單一開始是收起來的，抓完才展開並寫回輸入框", () => {
    const code = MODEL_TEST_BOOT.replace(/^<script>/, "").replace(/<\/script>$/, "");
    // 抓回來的每一顆都要變成 <option>；第一列是「從清單挑（共 N 個）」。
    expect(code).toContain("function fillModelSelect(options)");
    expect(code).toContain("__t(\"從清單挑（共 \") + options.length + __t(\" 個）\")");
    expect(code).toContain("modelSelectEl.classList.remove('hidden')");
    // 選單挑一顆要寫回輸入框（不然選了等於沒選）。
    expect(code).toContain("modelEl.value = modelSelectEl.value");
    // 抓完把輸入框收起來（一次只顯示一種），按「手動輸入」再換回來。
    expect(code).toContain("modelEl.classList.add('hidden')");
    expect(code).toContain("function showInputMode()");
    expect(code).toContain("function showSelectMode()");
    expect(code).toContain("manualModelEl.addEventListener('click', showInputMode)");
    // 選到第一列（沒有要挑清單裡的）就換回手動輸入，不會兩邊都收起來。
    expect(code).toContain("if (!modelSelectEl.value) { showInputMode(); return; }");
    // 欄位一改就記住（不用等按下測試），不然「填完重新整理」又要重打金鑰。
    expect(code).toContain("/model-tests/remember");
    expect(code).toContain("el.addEventListener('change', rememberForm)");
  });

  test("按鈕開視窗：逐步送出、進度條一格一格動、關掉視窗就停止", () => {
    const code = MODEL_TEST_BOOT.replace(/^<script>/, "").replace(/<\/script>$/, "");
    // 按鈕一律先開 dialog（沒有它，按下去只會沒有任何反應）。
    expect(code).toContain("if (!dialog.open) dialog.showModal();");
    // 進度條：每跑完一步就 +1，跑完補滿。
    expect(code).toContain("block.progress.setAttribute('value', String(results.length))");
    // 現在在測哪一項（不是只轉圈）。
    expect(code).toContain('__t("正在測：")');
    // 每一步都從 DOM 讀回來，不在前端另外抄一份清單。
    expect(code).toContain("data-mt-line");
    // 「停止」與關視窗都要真的中斷請求，不然背景還在打端點。
    expect(code).toContain("AbortController");
    expect(code).toContain("dialog.addEventListener('close'");
    expect(code).toContain("已停止（這一輪沒有寫入紀錄）");
    // 寫進 DB 後自己重整（不用再按一顆按鈕）：重整後直接落在「模型畫像」那一區。
    // 這裡踩過一個坑：`location.replace('/model-tests#mt-profiles')` 只差 hash 時
    // 瀏覽器當成同頁跳錨、文件不重載 —— 看起來就是「按了沒反應」。所以一定要
    // 真的 reload（先補 hash 再 reload，重整完才不會回到頁首）。
    expect(code).toContain("window.location.reload()");
    expect(code).toContain("window.location.hash = '#mt-profiles'");
    expect(code).not.toContain("location.replace('/model-tests#mt-profiles')");
    // 那一顆手動按鈕拿掉了：留著只會讓人以為還要再按一次。
    expect(code).not.toContain("data-mt-reload");
  });

  test("結果自己跳出來：沒有手動「重新整理看結果」，重整後落在模型畫像", () => {
    const html = page();
    // 按鈕整個拿掉（腳本裡的說明文字不算）。
    expect(html).not.toContain("重新整理看結果</button>");
    expect(html).not.toContain("data-mt-reload");
    // 自動重整的著陸點：畫像那一區要有 id，不然重整只會回到頁首。
    expect(html).toContain('id="mt-profiles"');
  });

  test("頁面腳本語法可解析（否則要到瀏覽器才整段失效）", () => {
    const code = MODEL_TEST_BOOT.replace(/^<script>/, "").replace(/<\/script>$/, "");
    // 這一段就是切種類、逐步送出、存結果的那支：少了它整頁只剩靜態表單。
    expect(code).toContain("/model-tests/run");
    expect(code).toContain("/model-tests/save");
    expect(() => new Function(code)).not.toThrow();
  });

  test("完全沒有測過任何模型時：畫像給一句話，不是空白（也沒有分頁列）", () => {
    const html = page();
    expect(html).toContain("還沒有任何模型測過");
    expect(html).not.toContain("data-mt-pagination");
  });
});

/**
 * 一個只夠跑「模型測試」頁腳本的假 DOM。
 *
 * 為什麼要有它：這裡踩過的 bug 是「測試區塊在 `<dialog>` 裡、腳本卻在
 * `[data-model-test-panel]` 那一節底下找」—— 純字串比對全綠，但按了沒反應。
 * 只有把腳本真的執行、模擬按一下，才驗得到「視窗到底有沒有開」。
 *
 * 樹照著畫面真實的結構搭：`<section data-model-test-panel>` 只放表單與按鈕，
 * `<dialog data-mt-dialog>` 是它的**兄弟**，測試區塊住在 dialog 裡。
 */
class FakeEl {
  tag: string;
  attrs: Record<string, string>;
  classes: Set<string>;
  children: FakeEl[] = [];
  listeners: Record<string, Array<() => void>> = {};
  textContent = "";
  value = "";
  open = false;
  disabled = false;
  className = "";

  constructor(tag: string, attrs: Record<string, string> = {}, classes: string[] = []) {
    this.tag = tag;
    this.attrs = attrs;
    this.classes = new Set(classes);
  }

  get classList() {
    return {
      add: (name: string) => this.classes.add(name),
      remove: (name: string) => this.classes.delete(name),
      toggle: (name: string, force?: boolean) => {
        if (force ?? !this.classes.has(name)) this.classes.add(name);
        else this.classes.delete(name);
      },
      contains: (name: string) => this.classes.has(name),
    };
  }

  /**
   * 假的 `innerHTML`：只把標籤拔掉後的字留進 `textContent`。
   *
   * 畫面把「這一輪的結論」整段用 `innerHTML` 畫（徽章＋理由），不支援的話
   * 測試只會看到空字串，驗不到「使用者到底會不會讀到那句話」。
   */
  set innerHTML(html: string) {
    this.textContent = html.replace(/<[^>]*>/g, "");
  }

  get innerHTML(): string {
    return this.textContent;
  }

  add(child: FakeEl): FakeEl {
    this.children.push(child);
    return child;
  }

  /** `<option>` 子節點（思考選單重畫後，測試要能讀到選項）。 */
  get options(): FakeEl[] {
    return this.children.filter((child) => child.tag === "option");
  }

  /** 思考選單重畫用（真的 DOM 是 `Element.replaceChildren`）。 */
  replaceChildren(...children: FakeEl[]): void {
    this.children = children;
  }

  getAttribute(name: string): string | null {
    return name in this.attrs ? this.attrs[name] : null;
  }

  setAttribute(name: string, value: string): void {
    this.attrs[name] = String(value);
  }

  removeAttribute(name: string): void {
    delete this.attrs[name];
  }

  addEventListener(type: string, fn: () => void): void {
    (this.listeners[type] ??= []).push(fn);
  }

  click(): void {
    for (const fn of this.listeners.click ?? []) fn();
  }

  /** 按一個鍵（卡片是 `role="button"`，鍵盤要能用 Enter／空白鍵按）。 */
  press(key: string): { key: string; prevented: boolean } {
    const event = { key, prevented: false, preventDefault: () => { event.prevented = true; } };
    for (const fn of this.listeners.keydown ?? []) {
      (fn as unknown as (payload: typeof event) => void)(event);
    }
    return event;
  }

  showModal(): void {
    this.open = true;
  }

  close(): void {
    this.open = false;
    for (const fn of this.listeners.close ?? []) fn();
  }

  focus(): void {}

  private walk(selector: string, out: FakeEl[]): void {
    for (const child of this.children) {
      if (matches(child, selector)) out.push(child);
      child.walk(selector, out);
    }
  }

  querySelectorAll(selector: string): FakeEl[] {
    const out: FakeEl[] = [];
    this.walk(selector, out);
    return out;
  }

  querySelector(selector: string): FakeEl | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

/** 只認頁面用到的三種選擇器：`[data-x]`、`[data-x="v"]`、`.class`（其餘退回 tag）。 */
function matches(node: FakeEl, selector: string): boolean {
  const attr = /^\[([\w-]+)(?:="([^"]*)")?\]$/.exec(selector);
  if (attr) {
    return attr[2] === undefined ? node.getAttribute(attr[1]) !== null : node.getAttribute(attr[1]) === attr[2];
  }
  if (selector.startsWith(".")) return node.classes.has(selector.slice(1));
  return node.tag === selector;
}

/** 視窗裡「測試進度」那幾格（計數、秒數、進度條、現在測哪一項、逐項清單）。 */
function addRunParts(block: FakeEl, steps: string[]): void {
  block.add(new FakeEl("span", { "data-mt-count": "" }));
  block.add(new FakeEl("span", { "data-mt-elapsed": "" }));
  block.add(new FakeEl("progress", { "data-mt-progress": "" }));
  block.add(new FakeEl("p", { "data-mt-current": "" }));
  const list = block.add(new FakeEl("ol"));
  for (const step of steps) {
    const row = list.add(new FakeEl("li", { "data-mt-line": step }));
    row.add(new FakeEl("span", { "data-icon": "" }));
    row.add(new FakeEl("div", {}, ["font-medium"])).textContent = step;
    row.add(new FakeEl("div", { "data-result": "" }, ["hidden"]));
    // 「推理能力」底下那 9 個小請求（跟伺服器畫的一樣：預設收起來）。
    if (step === "capabilities") {
      const sub = row.add(new FakeEl("ul", { "data-mt-sub-list": "" }, ["hidden"]));
      for (const probe of AI_TEST_CAPABILITY_PROBES) {
        const line = sub.add(new FakeEl("li", { "data-mt-sub": probe.id, "data-state": "pending" }));
        line.add(new FakeEl("span", { "data-sub-icon": "" })).textContent = "•";
        line.add(new FakeEl("span")).textContent = probe.label;
        line.add(new FakeEl("span", { "data-sub-detail": "" }));
      }
    }
  }
}

function fakePage() {
  const root = new FakeEl("body");
  const panel = root.add(new FakeEl("section", { "data-model-test-panel": "" }));
  for (const selector of ["data-mt-base-url", "data-mt-model", "data-mt-reasoning", "data-mt-model-select"]) {
    panel.add(new FakeEl("input", { [selector]: "" }));
  }
  // 金鑰欄帶著「記住的那把是哪一個端點的」：卡片填進別台時要說「金鑰要重打」。
  panel.add(
    new FakeEl("input", { "data-mt-api-key": "", "data-mt-key-scope": "http://dui-ai:13305/v1" }),
  );
  panel.add(new FakeEl("p", { "data-mt-pick-note": "" }, ["hidden"]));
  panel.add(new FakeEl("p", { "data-mt-reasoning-note": "" }, ["hidden"]));
  panel.add(new FakeEl("button", { "data-mt-manual-model": "" }));
  panel.add(new FakeEl("button", { "data-mt-fetch-models": "" }));
  panel.add(new FakeEl("p", { "data-mt-suite-hint": "" }));
  const buttons = {
    basic: panel.add(new FakeEl("button", { "data-mt-suite": "basic" })),
    advanced: panel.add(new FakeEl("button", { "data-mt-suite": "advanced" })),
    agent: panel.add(new FakeEl("button", { "data-mt-suite": "agent" })),
    math: panel.add(new FakeEl("button", { "data-mt-suite": "math" })),
    context: panel.add(new FakeEl("button", { "data-mt-suite": "context" })),
  };
  buttons.basic.textContent = "基本測試";
  buttons.advanced.textContent = "進階測試";
  buttons.agent.textContent = "代理測試";
  buttons.math.textContent = "算數測試";
  buttons.context.textContent = "上下文測試";

  const dialog = root.add(new FakeEl("dialog", { "data-mt-dialog": "" }));
  const title = dialog.add(new FakeEl("h2", { "data-mt-dialog-title": "" }));
  dialog.add(new FakeEl("p", { "data-mt-dialog-model": "" }));
  const verdict = dialog.add(new FakeEl("div", { "data-mt-verdict": "" }, ["hidden"]));
  const body = dialog.add(new FakeEl("div", { "data-mt-dialog-body": "" }));
  dialog.add(new FakeEl("button", { "data-mt-cancel": "" }, ["hidden"]));

  const blocks: Record<string, FakeEl> = {
    basic: body.add(new FakeEl("div", { "data-mt-suite-block": "basic", "data-kind": "chat" }, ["hidden"])),
    advanced: body.add(new FakeEl("div", { "data-mt-suite-block": "advanced", "data-kind": "chat" }, ["hidden"])),
    agent: body.add(new FakeEl("div", { "data-mt-suite-block": "agent", "data-kind": "agent" }, ["hidden"])),
    math: body.add(new FakeEl("div", { "data-mt-suite-block": "math", "data-kind": "math" }, ["hidden"])),
    context: body.add(new FakeEl("div", { "data-mt-suite-block": "context", "data-kind": "chat", "data-planned": "1" }, ["hidden"])),
  };
  addRunParts(blocks.basic, ["warmup", "capabilities"]);
  addRunParts(blocks.advanced, ["warmup", "first-token", "throughput", "quality:math", "quality:logic"]);
  addRunParts(blocks.agent, ["warmup", "capabilities", "first-token", "throughput", "agent", "agent-deep"]);
  addRunParts(blocks.math, ["math:basic"]);

  // 兩張畫像卡片（同一個端點一顆、另一個端點一顆）：測「點一張＝填那一組」。
  // 卡片上的「思考」下拉也照真的畫一顆（預設停在「最近」那一級）：填表單時要一起搬。
  const prof = root.add(new FakeEl("section", { "data-mt-profile-page": "1" }));
  const cards = {
    same: prof.add(
      new FakeEl("div", {
        "data-model-profile": "",
        "data-mt-pick": "",
        "data-pick-base-url": "http://dui-ai:13305/v1",
        "data-pick-model": "Qwen3.6-35B-A3B-GGUF",
      }),
    ),
    other: prof.add(
      new FakeEl("div", {
        "data-model-profile": "",
        "data-mt-pick": "",
        "data-pick-base-url": "http://other-box:9000/v1",
        "data-pick-model": "qwen3.5-4b-FLM",
      }),
    ),
    // 非推理模型的卡：沒有思考下拉，點它不該動到表單的思考（四級送出去一樣）。
    plain: prof.add(
      new FakeEl("div", {
        "data-model-profile": "",
        "data-mt-pick": "",
        "data-pick-base-url": "http://plain-box:8000/v1",
        "data-pick-model": "plain-embed",
      }),
    ),
  };
  const levels = {
    same: cards.same.add(new FakeEl("select", { "data-mt-level": "" })),
    other: cards.other.add(new FakeEl("select", { "data-mt-level": "" })),
  };
  levels.same.value = "high";
  levels.other.value = "none";
  return { doc: root, buttons, dialog, title, verdict, blocks, cards, levels };
}

/**
 * 真的把頁面腳本跑起來（跟瀏覽器一樣只給它 DOM、fetch 與 window.location）。
 *
 * `reload`、`fetch` 與 `setTimeout` 可以換掉：測「跑完會不會自己重整」時要假裝
 * 端點成功、數 reload 被叫幾次，並看有沒有排「幾秒後重整」的計時器。
 */
function runBoot(
  doc: FakeEl,
  options: {
    fetch?: (url: string, init?: { signal?: AbortSignal; body?: string }) => Promise<unknown>;
    reload?: () => void;
    replace?: (url: string) => void;
    setTimeout?: typeof setTimeout;
    /** 假 DOM 裡「伺服器內嵌的對照表」（`#mt-known-capabilities`：鍵 → 量到什麼）。 */
    knownCapabilities?: Record<
      string,
      boolean | { reasoning: boolean; groups?: { levels: string[]; tone: string }[] }
    >;
  } = {},
): void {
  const code = MODEL_TEST_BOOT.replace(/^<script>/, "").replace(/<\/script>$/, "");
  const scope = {
    document: {
      querySelector: (selector: string) => doc.querySelector(selector),
      querySelectorAll: (selector: string) => doc.querySelectorAll(selector),
      createElement: (tag: string) => new FakeEl(tag),
      getElementById: (id: string) => {
        if (id !== "mt-known-capabilities" || !options.knownCapabilities) return null;
        const el = new FakeEl("script");
        el.textContent = JSON.stringify(options.knownCapabilities);
        return el;
      },
    },
    window: {
      location: {
        hash: "",
        pathname: "/model-tests",
        search: "",
        reload: options.reload ?? (() => {}),
        replace: options.replace ?? (() => {}),
      },
    },
    setTimeout: options.setTimeout ?? setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    AbortController,
    fetch:
      options.fetch ??
      (() => {
        throw new Error("這一段不該打到端點");
      }),
    alert: () => {},
    __t: (key: string) => key,
  };
  new Function(...Object.keys(scope), code)(...Object.values(scope));
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("按測試鈕真的會開視窗（跑真的腳本，不是比字串）", () => {
  test("基本測試：點下去 dialog 會開、標題換成按鈕名字、只留下這一種區塊", async () => {
    const { doc, buttons, dialog, title, verdict, blocks } = fakePage();
    runBoot(doc);
    buttons.basic.click();
    await flush();
    // 這個 bug 以前長這樣：blocks 是空的（在 panel 底下找不到），openSuite
    // 第一道防線就 return，視窗沒開、console 也沒有錯。
    expect(dialog.open).toBe(true);
    expect(title.textContent).toBe("基本測試");
    expect(blocks.basic.classes.has("hidden")).toBe(false);
    expect(blocks.math.classes.has("hidden")).toBe(true);
    // 端點沒填：視窗直接說要先填，不是跑一半才失敗。
    expect(verdict.classes.has("hidden")).toBe(false);
    expect(verdict.textContent).toContain("請先填端點");
  });

  test("「上下文」這種還沒定案的：視窗一樣會開，只是不跑（不是按了沒反應）", async () => {
    const { doc, buttons, dialog, verdict, blocks } = fakePage();
    runBoot(doc);
    buttons.context.click();
    await flush();
    expect(dialog.open).toBe(true);
    expect(blocks.context.classes.has("hidden")).toBe(false);
    expect(blocks.basic.classes.has("hidden")).toBe(true);
    // 沒填端點也不會跳錯誤：這種測試本來就還沒開始跑。
    expect(verdict.classes.has("hidden")).toBe(true);
  });

  test("跑完那一輪按「關閉」：立刻重新載入頁面（不是只換 hash 的同頁跳錨）", async () => {
    const page = fakePage();
    let reloads = 0;
    const replaces: string[] = [];
    const calls: string[] = [];
    runBoot(page.doc, {
      fetch: async (url: string) => {
        calls.push(url);
        return {
          ok: true,
          status: 200,
          json: async () =>
            url.endsWith("/model-tests/run")
              ? { ok: true, step: "warmup", message: "暖機完成" }
              : { record: { model: "候選模型", verdict: "good", score: 1, total: 1 } },
        };
      },
      reload: () => {
        reloads += 1;
      },
      replace: (url) => {
        replaces.push(url);
      },
    });
    const input = (selector: string): FakeEl => page.doc.querySelector(selector)!;
    input("[data-mt-base-url]").value = "http://dui-ai:13305/v1";
    input("[data-mt-model]").value = "Qwen3.6-35B-A3B-GGUF";
    page.buttons.basic.click();
    await new Promise((resolve) => setTimeout(resolve, 30));
    // 先確認真的跑完並寫進資料庫，不然底下的「關閉就重整」根本測不到東西。
    expect(page.dialog.open).toBe(true);
    expect(calls.some((url) => url.endsWith("/model-tests/save"))).toBe(true);
    // 跑完不會自己重整（結果要留著看完）；按「關閉」才回去看畫像。
    expect(reloads).toBe(0);
    page.dialog.close();
    // 一定要真的 reload 跟伺服器要新的一份；只換 hash 的 replace 不算（那是同頁跳錨）。
    expect(reloads).toBe(1);
    expect(replaces).toEqual([]);
  });

  test("跑完就停在結果上：沒有「幾秒後自動關閉」的計時器", async () => {
    const page = fakePage();
    let reloads = 0;
    const delays: number[] = [];
    runBoot(page.doc, {
      fetch: async (url: string) => ({
        ok: true,
        status: 200,
        json: async () =>
          url.endsWith("/model-tests/run")
            ? { ok: true, step: "warmup", message: "暖機完成" }
            : { record: { model: "候選模型", verdict: "good", score: 1, total: 1 } },
      }),
      reload: () => {
        reloads += 1;
      },
      // 只記錄「排了什麼計時器」，不真的讓它響：驗的是「有沒有排自動重整」。
      setTimeout: ((_fn: () => void, ms?: number) => {
        delays.push(ms ?? 0);
        return 0;
      }) as unknown as typeof setTimeout,
    });
    const input = (selector: string): FakeEl => page.doc.querySelector(selector)!;
    input("[data-mt-base-url]").value = "http://dui-ai:13305/v1";
    input("[data-mt-model]").value = "Qwen3.6-35B-A3B-GGUF";
    page.buttons.basic.click();
    await new Promise((resolve) => setTimeout(resolve, 30));

    // 寫進資料庫了，但畫面上還停在結果：沒有排任何「等一下重整」的計時器
    // （以前是 2 秒，等於結果還沒讀完視窗就被收掉）。
    expect(reloads).toBe(0);
    expect(delays.filter((ms) => ms > 0)).toEqual([]);
    // 結果還在視窗上：列與判定都沒有被收掉。
    expect(page.verdict.classes.has("hidden")).toBe(false);
    expect(page.blocks.basic.querySelector("[data-icon]")!.textContent).toBe("✓");
  });

  test("中途按關閉／停止：沒有寫入就不重整（重整也只會看到舊資料）", async () => {
    const page = fakePage();
    let reloads = 0;
    runBoot(page.doc, {
      // 端點一直不回：停在一半。真的 AbortController 會讓 fetch 拒絕，這裡照樣模擬。
      fetch: (_url: string, init?: { signal?: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        }),
      reload: () => {
        reloads += 1;
      },
    });
    const input = (selector: string): FakeEl => page.doc.querySelector(selector)!;
    input("[data-mt-base-url]").value = "http://dui-ai:13305/v1";
    input("[data-mt-model]").value = "Qwen3.6-35B-A3B-GGUF";
    page.buttons.basic.click();
    await flush();
    page.dialog.close();
    expect(reloads).toBe(0);
  });
});

describe("連不到平台時（瀏覽器只會說 Failed to fetch）", () => {
  /**
   * 瀏覽器在「連線被拒／中途斷線」時丟的就是這一句，沒有狀態碼、沒有原因。
   * 服務重啟後的第一個 POST 最常吃到這一種（瀏覽器還握著重啟前那條 keep-alive）。
   */
  const transport = () => new TypeError("Failed to fetch");

  function fill(page: ReturnType<typeof fakePage>): void {
    const input = (selector: string): FakeEl => page.doc.querySelector(selector)!;
    input("[data-mt-base-url]").value = "http://dui-ai:13305/v1";
    input("[data-mt-model]").value = "Qwen3.6-35B-A3B-GGUF";
  }

  test("斷一次就重送：暖機還是跑得過（使用者不必自己重按）", async () => {
    const page = fakePage();
    const calls: string[] = [];
    let runs = 0;
    runBoot(page.doc, {
      fetch: async (url: string) => {
        calls.push(url);
        if (url === "/model-tests/run") {
          runs += 1;
          // 第一次＝舊連線死掉那一顆；第二次（重送）走新連線就過。
          if (runs === 1) throw transport();
          return { ok: true, status: 200, json: async () => ({ ok: true, step: "warmup", message: "暖機完成" }) };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ record: { model: "Qwen3.6-35B-A3B-GGUF", verdict: "good", score: 1, total: 1 } }),
        };
      },
    });
    fill(page);
    page.buttons.basic.click();
    await new Promise((resolve) => setTimeout(resolve, 30));
    // 重送了：兩次 /run（暖機＋推理能力 各一次成功，前面多一次失敗的重送）。
    expect(runs).toBe(3);
    expect(calls.filter((url) => url === "/model-tests/save")).toHaveLength(1);
    expect(page.verdict.classes.has("hidden")).toBe(false);
    expect(page.verdict.textContent).not.toContain("Failed to fetch");
  });

  test("一直斷：說清楚是連線中斷，而且這一輪不寫資料庫", async () => {
    const page = fakePage();
    const calls: string[] = [];
    runBoot(page.doc, {
      fetch: async (url: string) => {
        calls.push(url);
        throw transport();
      },
    });
    fill(page);
    page.buttons.basic.click();
    await new Promise((resolve) => setTimeout(resolve, 30));
    // 重送一次就放棄：兩次都送不出去，不是狂打端點。
    expect(calls.filter((url) => url === "/model-tests/run")).toHaveLength(2);
    // 連線都斷了還去存＝再失敗一次，而且畫像上會多一筆「測過、沒量到」。
    expect(calls.filter((url) => url === "/model-tests/save")).toHaveLength(0);
    const row = page.blocks.basic.querySelector('[data-mt-line="warmup"]')!;
    expect(row.querySelector("[data-result]")!.textContent).toContain("連線中斷");
    expect(row.querySelector("[data-result]")!.textContent).not.toContain("Failed to fetch");
    expect(page.verdict.textContent).toContain("連線中斷");
    expect(page.verdict.textContent).toContain("這一輪沒有寫進紀錄");
    // 沒有寫入就不重整（重整只會看到舊資料）。
    page.dialog.close();
  });

  test("只有存檔那一段斷：不重送（怕存成兩筆），畫面說連線中斷", async () => {
    const page = fakePage();
    const calls: string[] = [];
    runBoot(page.doc, {
      fetch: async (url: string) => {
        calls.push(url);
        if (url === "/model-tests/save") throw transport();
        return { ok: true, status: 200, json: async () => ({ ok: true, step: "warmup", message: "暖機完成" }) };
      },
    });
    fill(page);
    page.buttons.basic.click();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(calls.filter((url) => url === "/model-tests/save")).toHaveLength(1);
    expect(page.verdict.textContent).toContain("連線中斷");
    expect(page.verdict.textContent).not.toContain("Failed to fetch");
  });

  test("端點自己答錯（伺服器有回應）不重送、也不算連線中斷", async () => {
    const page = fakePage();
    const calls: string[] = [];
    runBoot(page.doc, {
      fetch: async (url: string) => {
        calls.push(url);
        if (url === "/model-tests/run") {
          return {
            ok: true,
            status: 200,
            json: async () => ({ ok: false, step: "warmup", message: "AI provider 400: 模型不支援" }),
          };
        }
        return { ok: true, status: 200, json: async () => ({ record: { model: "x" } }) };
      },
    });
    fill(page);
    page.buttons.basic.click();
    await new Promise((resolve) => setTimeout(resolve, 30));
    // 有回應的失敗是「這顆模型的結論」，照舊寫進資料庫（不是連線問題）。
    expect(calls.filter((url) => url === "/model-tests/run")).toHaveLength(1);
    expect(calls.filter((url) => url === "/model-tests/save")).toHaveLength(1);
    const row = page.blocks.basic.querySelector('[data-mt-line="warmup"]')!;
    expect(row.querySelector("[data-result]")!.textContent).toContain("模型不支援");
  });
});

describe("拆開推理能力之後：換思考等級不必再等偵測", () => {
  /** 這一輪實際送了哪幾步到伺服器。 */
  async function runSuiteOf(
    suite: "basic" | "advanced" | "agent",
    options: { knownCapabilities?: Record<string, boolean>; baseUrl?: string } = {},
  ): Promise<{ steps: string[]; page: ReturnType<typeof fakePage> }> {
    const page = fakePage();
    const steps: string[] = [];
    runBoot(page.doc, {
      knownCapabilities: options.knownCapabilities,
      fetch: async (url: string, init?: { body?: string }) => {
        if (url === "/model-tests/run") {
          const body = JSON.parse(String(init?.body ?? "{}")) as { step: string };
          steps.push(body.step);
          return {
            ok: true,
            status: 200,
            json: async () => ({ ok: true, step: body.step, message: "跑完" }),
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ record: { model: "Qwen3.6-35B-A3B-GGUF", verdict: "good", score: 4, total: 6 } }),
        };
      },
    });
    const input = (selector: string): FakeEl => page.doc.querySelector(selector)!;
    input("[data-mt-base-url]").value = options.baseUrl ?? "http://dui-ai:13305/v1";
    input("[data-mt-model]").value = "Qwen3.6-35B-A3B-GGUF";
    page.buttons[suite].click();
    await new Promise((resolve) => setTimeout(resolve, 40));
    return { steps, page };
  }

  test("代理測試：已經有對照表就不送 capabilities（那一列畫成「沿用上次」）", async () => {
    const { steps, page } = await runSuiteOf("agent", {
      knownCapabilities: { "http://dui-ai:13305/v1\u0000Qwen3.6-35B-A3B-GGUF": true },
    });
    expect(steps).toEqual(["warmup", "first-token", "throughput", "agent", "agent-deep"]);
    // 整列消失會讓人以為少了什麼：留著並寫清楚為什麼不用等。
    const row = page.blocks.agent.querySelector('[data-mt-line="capabilities"]')!;
    expect(row.querySelector("[data-result]")!.textContent).toContain("沿用上次量到的對照表");
    // 進度條的上限也是「這一輪真的要跑的那幾步」（5 步，不是 6）。
    expect(page.blocks.agent.querySelector("[data-mt-progress]")!.getAttribute("max")).toBe("5");
  });

  test("代理測試：沒有對照表（或端點對不上）就照舊先偵測一次", async () => {
    const noMapping = await runSuiteOf("agent");
    expect(noMapping.steps[1]).toBe("capabilities");
    // 端點不同＝另一台（鍵對不上），不能拿別台的對照表。
    const otherBox = await runSuiteOf("agent", {
      baseUrl: "http://other-box:9000/v1",
      knownCapabilities: { "http://dui-ai:13305/v1\u0000Qwen3.6-35B-A3B-GGUF": true },
    });
    expect(otherBox.steps[1]).toBe("capabilities");
  });

  test("基本測試一定自己偵測一次（跳過它就等於按了按鈕什麼都沒做）", async () => {
    const { steps } = await runSuiteOf("basic", {
      knownCapabilities: { "http://dui-ai:13305/v1\u0000Qwen3.6-35B-A3B-GGUF": true },
    });
    expect(steps).toEqual(["warmup", "capabilities"]);
  });

  test("進階測試本來就沒有偵測那一步：換等級按它就好", async () => {
    const { steps } = await runSuiteOf("advanced");
    expect(steps).toEqual(["warmup", "first-token", "throughput", "quality:math", "quality:logic"]);
  });
});

describe("推理能力等的時候：九個小請求逐項打勾", () => {
  /** 等到條件成立（最多 2 秒）；輪詢與 POST 都是真的計時器，不能只 flush 一次。 */
  async function until(check: () => boolean, label: string): Promise<void> {
    const started = Date.now();
    while (!check()) {
      if (Date.now() - started > 2000) throw new Error(`等不到：${label}`);
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }

  function sub(page: ReturnType<typeof fakePage>, id: string): FakeEl {
    return page.blocks.basic.querySelector(`[data-mt-sub="${id}"]`)!;
  }

  test("跑的時候一項一項打勾；跑完照伺服器算好的清單收尾（沒送的寫沒送）", async () => {
    const page = fakePage();
    const calls: string[] = [];
    runBoot(page.doc, {
      fetch: async (url: string, init?: { body?: string }) => {
        calls.push(url);
        if (url.indexOf("/model-tests/progress") === 0) {
          // 伺服器目前看到的：基準跑完、基準重測正在跑。
          return {
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              done: false,
              events: [
                { id: "base", label: "基準", state: "done", ms: 3200 },
                { id: "base-again", label: "基準重測", state: "running" },
              ],
            }),
          };
        }
        const body = JSON.parse(String(init?.body ?? "{}")) as { step?: string };
        if (body.step === "warmup") {
          return { ok: true, status: 200, json: async () => ({ ok: true, step: "warmup", message: "暖機完成" }) };
        }
        if (body.step === "capabilities") {
          // 慢一步才回來：中間那 600 毫秒就是使用者盯著畫面的時間。
          await new Promise((resolve) => setTimeout(resolve, 600));
          return {
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              step: "capabilities",
              message: "能力偵測完成",
              profile: { reasoning: false },
              // 慢模型走有界重試：分級那五筆整段沒送，清單要寫「沒送」不是假的勾。
              breakdown: AI_TEST_CAPABILITY_PROBES.map((probe) =>
                probe.id === "base"
                  ? { id: probe.id, label: probe.label, state: "done", ms: 3200 }
                  : probe.id === "base-again"
                    ? { id: probe.id, label: probe.label, state: "done", ms: 3400 }
                    : {
                        id: probe.id,
                        label: probe.label,
                        state: "skipped",
                        note: probe.id.startsWith("level:") ? "模型太慢，跳過分級取樣" : "這一輪沒有送這個請求",
                      },
              ),
            }),
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ record: { model: "Qwen3.6-35B-A3B-GGUF", verdict: "partial", score: 0, total: 0 } }),
        };
      },
    });
    const input = (selector: string): FakeEl => page.doc.querySelector(selector)!;
    input("[data-mt-base-url]").value = "http://dui-ai:13305/v1";
    input("[data-mt-model]").value = "Qwen3.6-35B-A3B-GGUF";
    page.buttons.basic.click();

    // 清單在等的時候就展開（不是跑完才出現）。
    await until(() => !page.blocks.basic.querySelector("[data-mt-sub-list]")!.classes.has("hidden"), "清單展開");
    // 伺服器說「基準跑完了」：那一列打勾、寫出秒數（這就是「有在動」）。
    await until(() => sub(page, "base").getAttribute("data-state") === "done", "基準打勾");
    expect(sub(page, "base").querySelector("[data-sub-icon]")!.textContent).toBe("✓");
    expect(sub(page, "base").querySelector("[data-sub-detail]")!.textContent).toBe("3.2 秒");
    // 下一項還在跑：◌（不是空白、也不是勾）。
    expect(sub(page, "base-again").querySelector("[data-sub-icon]")!.textContent).toBe("◌");
    // 輪詢真的打了（沒有這個請求，畫面只能等整步跑完）。
    expect(calls.some((url) => url.indexOf("/model-tests/progress?id=") === 0)).toBe(true);

    // 跑完：照 breakdown 收尾，沒送到的分級寫「沒送」（灰的 –），不是打勾。
    await until(() => sub(page, "base-again").getAttribute("data-state") === "done", "收尾");
    expect(sub(page, "level:low").getAttribute("data-state")).toBe("skipped");
    expect(sub(page, "level:low").querySelector("[data-sub-icon]")!.textContent).toBe("–");
    expect(sub(page, "level:low").querySelector("[data-sub-detail]")!.textContent).toContain("跳過分級取樣");
    expect(sub(page, "off-kwargs").getAttribute("data-state")).toBe("skipped");
  });

  test("那一步失敗／逾時：跑中的打叉、還沒送的寫「沒送」（不要留下永遠轉圈）", async () => {
    const page = fakePage();
    let progressCalls = 0;
    runBoot(page.doc, {
      fetch: async (url: string, init?: { body?: string }) => {
        if (url.indexOf("/model-tests/progress") === 0) {
          progressCalls += 1;
          return {
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              done: false,
              events: [{ id: "base", label: "基準", state: "running" }],
            }),
          };
        }
        const body = JSON.parse(String(init?.body ?? "{}")) as { step?: string };
        if (body.step === "warmup") {
          return { ok: true, status: 200, json: async () => ({ ok: true, step: "warmup", message: "暖機完成" }) };
        }
        if (body.step === "capabilities") {
          // 撐過一次輪詢（500 毫秒）：那一項才會被畫成「跑中」，失敗時才測得到「打叉」。
          await new Promise((resolve) => setTimeout(resolve, 700));
          return {
            ok: false,
            status: 200,
            json: async () => ({ ok: false, step: "capabilities", message: "超過 120 秒還沒有回應" }),
          };
        }
        return { ok: true, status: 200, json: async () => ({ record: {} }) };
      },
    });
    const input = (selector: string): FakeEl => page.doc.querySelector(selector)!;
    input("[data-mt-base-url]").value = "http://dui-ai:13305/v1";
    input("[data-mt-model]").value = "Qwen3.6-35B-A3B-GGUF";
    page.buttons.basic.click();
    await until(() => sub(page, "base").getAttribute("data-state") === "failed", "基準打叉");
    expect(sub(page, "base").querySelector("[data-sub-detail]")!.textContent).toContain("沒有回報");
    // 根本沒輪詢過的清單（伺服器沒看到任何請求）：全部「沒送」。
    expect(sub(page, "level:high").getAttribute("data-state")).toBe("skipped");
    expect(progressCalls).toBeGreaterThan(0);
  });
});

describe("點畫像卡片：把那一組端點與模型填回上面的表單", () => {
  /** 表單裡的某個欄位。 */
  function field(doc: FakeEl, selector: string): FakeEl {
    return doc.querySelector(selector)!;
  }

  test("卡片帶著「點下去要填什麼」，而且看得出來可以點（不只靠滑鼠 hover）", () => {
    const html = page({ profiles: [profile()] });
    const card = cards(html)[0];
    // 端點與模型名帶在卡片上：填進表單不必經過伺服器再問一次。
    expect(card).toContain("data-mt-pick");
    expect(card).toContain('data-pick-base-url="http://dui-ai:13305/v1"');
    expect(card).toContain('data-pick-model="Qwen3.6-35B-A3B-GGUF"');
    // 整張卡是 role="button"：鍵盤 Tab 得到、Enter 按得下去。
    expect(card).toContain('role="button"');
    expect(card).toContain('tabindex="0"');
    expect(card).toContain("mt-pick");
    // 說明寫在 aria-label 上（讀螢幕的人一樣知道點下去會怎樣），頁面標題下也有一句
    // 「測過的模型不用重填…」—— 不再每張卡掛一顆下載圖示＋氣泡。
    expect(card).toContain("填進上方表單再測一次");
    expect(html).toContain("測過的模型不用重填");
  });

  test("端點與模型名跳脫後才進 data 屬性（卡片不是注入點）", () => {
    const html = page({
      profiles: [profile({ model: `x" onmouseover="alert(1)`, baseUrl: `http://x/"><b>` })],
    });
    const card = cards(html)[0];
    expect(card).not.toContain('onmouseover="alert(1)"');
    expect(card).not.toContain(`"><b>`);
    expect(card).toContain("&quot;");
  });

  test("點一張卡：端點與模型名填進去、視窗不會自己開、也不偷偷記住表單", async () => {
    const page = fakePage();
    const calls: string[] = [];
    const delays: number[] = [];
    runBoot(page.doc, {
      fetch: async (url: string) => {
        calls.push(url);
        return { ok: true, status: 200, json: async () => ({}) };
      },
      // 只記「排了什麼計時器」：記住表單是 400ms 的 debounce，排了就是有偷記。
      setTimeout: ((_fn: () => void, ms?: number) => {
        delays.push(ms ?? 0);
        return 0;
      }) as unknown as typeof setTimeout,
    });
    page.cards.same.click();
    await flush();
    expect(field(page.doc, "[data-mt-base-url]").value).toBe("http://dui-ai:13305/v1");
    expect(field(page.doc, "[data-mt-model]").value).toBe("Qwen3.6-35B-A3B-GGUF");
    // 只填不跑：要跑哪一種測試是使用者的決定。
    expect(page.dialog.open).toBe(false);
    // 也不記住：只是「看一下別台有什麼模型」不該把原本記住的金鑰清掉。
    expect(calls).toEqual([]);
    expect(delays).toEqual([]);
    // 填完要講一句「填到哪裡去了」，否則捲回去只看到欄位變了。
    const note = field(page.doc, "[data-mt-pick-note]");
    expect(note.classes.has("hidden")).toBe(false);
    expect(note.textContent).toContain("已填入：Qwen3.6-35B-A3B-GGUF");
    expect(note.textContent).toContain("http://dui-ai:13305/v1");
  });

  test("換點另一張：欄位跟著換，圈只留在剛點的那一張", async () => {
    const page = fakePage();
    runBoot(page.doc);
    page.cards.same.click();
    await flush();
    expect(page.cards.same.classes.has("mt-picked")).toBe(true);
    page.cards.other.click();
    await flush();
    expect(field(page.doc, "[data-mt-base-url]").value).toBe("http://other-box:9000/v1");
    expect(field(page.doc, "[data-mt-model]").value).toBe("qwen3.5-4b-FLM");
    expect(page.cards.other.classes.has("mt-picked")).toBe(true);
    expect(page.cards.same.classes.has("mt-picked")).toBe(false);
  });

  test("卡片上選的思考級也一起填進表單（不再只有端點與模型名跟著換）", async () => {
    const page = fakePage();
    runBoot(page.doc);
    // 使用者在卡片右上把思考切到「高（還沒測）」：表單還停在預設的中。
    page.levels.same.value = "high";
    page.cards.same.click();
    await flush();
    expect(field(page.doc, "[data-mt-reasoning]").value).toBe("high");
    // 提示要說出來，否則捲回去只看到欄位變了、不知道跑的是哪一級。
    expect(field(page.doc, "[data-mt-pick-note]").textContent).toContain("思考");
    // 換點另一張（那一張停在不同級）：思考跟著換，不是留著上一張的。
    page.levels.other.value = "none";
    page.cards.other.click();
    await flush();
    expect(field(page.doc, "[data-mt-reasoning]").value).toBe("none");
  });

  test("點「量到不思考」的卡片：思考自動變「關」並鎖住，那一輪也真的記成「關」", async () => {
    const page = fakePage();
    const sent: Record<string, unknown>[] = [];
    runBoot(page.doc, {
      knownCapabilities: {
        "http://plain-box:8000/v1\u0000plain-embed": false,
        "http://dui-ai:13305/v1\u0000Qwen3.6-35B-A3B-GGUF": true,
      },
      fetch: async (url: string, init?: { body?: string }) => {
        if (url === "/model-tests/run") {
          sent.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
          return { ok: true, status: 200, json: async () => ({ ok: true, step: "warmup", message: "跑完" }) };
        }
        return { ok: true, status: 200, json: async () => ({ record: {} }) };
      },
    });
    const select = field(page.doc, "[data-mt-reasoning]") as FakeEl & { disabled?: boolean };
    const note = field(page.doc, "[data-mt-reasoning-note]");
    // 使用者可能剛看過會思考的模型，停在「低」：這顆不思考的卡不能沿用那個值。
    select.value = "low";
    page.cards.plain.click();
    await flush();
    expect(field(page.doc, "[data-mt-base-url]").value).toBe("http://plain-box:8000/v1");
    expect(select.value).toBe("none");
    expect(select.disabled).toBe(true);
    expect(note.classes.has("hidden")).toBe(false);
    expect(note.textContent).toContain("不會思考");
    expect(field(page.doc, "[data-mt-pick-note]").textContent).toContain("不思考");
    // 紀錄是照送出的值是寫的：不填「關」的話，資料庫會多一筆「中（思考）」。
    page.buttons.basic.click();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(sent.length).toBeGreaterThan(0);
    expect(sent[0]?.reasoning).toBe("none");
  });

  test("自動填的「關」會還原：換回會思考的模型時回到自己上次選的那一級，自己選的關不還原", async () => {
    const page = fakePage();
    runBoot(page.doc, {
      knownCapabilities: {
        "http://plain-box:8000/v1\u0000plain-embed": false,
        "http://dui-ai:13305/v1\u0000Qwen3.6-35B-A3B-GGUF": true,
      },
    });
    const select = field(page.doc, "[data-mt-reasoning]") as FakeEl & { disabled?: boolean };
    page.cards.plain.click();
    await flush();
    expect(select.value).toBe("none");
    // 點會思考的那張卡：它自己有下拉，照它顯示的那一級（高）。
    page.cards.same.click();
    await flush();
    expect(select.disabled).toBe(false);
    expect(select.value).toBe("high");
    // 手打模型名（會思考的那顆）時，剛才自動填的「關」要還原成「高」——那是他
    // 上一次真的選的級，不是一律回中（回中會讓人以為自己的選擇被洗掉了）。
    page.cards.plain.click();
    await flush();
    expect(select.value).toBe("none");
    const modelInput = field(page.doc, "[data-mt-model]");
    modelInput.value = "Qwen3.6-35B-A3B-GGUF";
    modelInput.listeners.input?.forEach((fn) => fn());
    expect(select.value).toBe("high");
    // 使用者自己把選單改成「關」：那是他的選擇，換模型也不該被改掉。
    select.value = "none";
    select.listeners.change?.forEach((fn) => fn());
    modelInput.value = "Qwen3.6-35B-A3B-GGUF";
    modelInput.listeners.input?.forEach((fn) => fn());
    expect(select.value).toBe("none");
  });

  test("填到別台端點：先講「金鑰要重打」（記住的那把只對原本的端點有效）", async () => {
    const page = fakePage();
    runBoot(page.doc);
    page.cards.same.click();
    await flush();
    // 同一個端點：沿用記住的金鑰就好，不要嚇人。
    expect(field(page.doc, "[data-mt-pick-note]").textContent).not.toContain("金鑰要重打");
    page.cards.other.click();
    await flush();
    const note = field(page.doc, "[data-mt-pick-note]").textContent;
    expect(note).toContain("金鑰要重打");
    expect(note).toContain("http://dui-ai:13305/v1");
  });

  test("鍵盤：Enter 與空白鍵都填得進去，其他鍵不動（卡片是 role=button）", async () => {
    const page = fakePage();
    runBoot(page.doc);
    page.cards.same.press("a");
    await flush();
    expect(field(page.doc, "[data-mt-model]").value).toBe("");
    const enter = page.cards.same.press("Enter");
    await flush();
    expect(enter.prevented).toBe(true);
    expect(field(page.doc, "[data-mt-model]").value).toBe("Qwen3.6-35B-A3B-GGUF");
    // 空白鍵也要能用（瀏覽器對 button 的預設行為）。
    field(page.doc, "[data-mt-model]").value = "";
    page.cards.same.press(" ");
    await flush();
    expect(field(page.doc, "[data-mt-model]").value).toBe("Qwen3.6-35B-A3B-GGUF");
  });

  test("卡片可點的樣子是 CSS 給的（游標、hover 邊框、鍵盤焦點圈、填過的那張留圈）", async () => {
    const { unoCssFor } = await import("../services/uno");
    const css = await unoCssFor(page({ profiles: [profile()] }));
    expect(css).toContain(".mt-pick{cursor:pointer");
    expect(css).toContain(".mt-pick:hover{border-color:var(--c-primary)}");
    expect(css).toContain(".mt-pick:focus-visible{outline:2px solid var(--c-primary)");
    // 雙 class 才壓得過 utilities 的 `border-base-300`（preflights 在 utilities 前面）。
    expect(css).toContain(".mt-pick.mt-picked{border-color:var(--c-primary)");
  });
});

describe("思考選單只列這顆模型真的分得出來的段數", () => {
  const DEFAULT_KEY = "http://dui-ai:13305/v1\u0000Qwen3.6-35B-A3B-GGUF";
  const field = (root: FakeEl, selector: string): FakeEl => root.querySelector(selector)!;
  const labels = (select: FakeEl): string[] => select.options.map((option) => option.textContent);

  test("兩段模型：只剩關／開；選「開」記成中（低／高不再列出來）", async () => {
    const page = fakePage();
    // 表單預設就是這顆（端點＋模型名），啟動時才會去查它量到什麼。
    field(page.doc, "[data-mt-base-url]").value = "http://dui-ai:13305/v1";
    field(page.doc, "[data-mt-model]").value = "Qwen3.6-35B-A3B-GGUF";
    runBoot(page.doc, {
      knownCapabilities: {
        [DEFAULT_KEY]: { reasoning: true, groups: BINARY_REASONING_GROUPS },
      },
    });
    const select = field(page.doc, "[data-mt-reasoning]");
    expect(labels(select)).toEqual(["關", "開"]);
    expect(select.value).toBe("medium");
    // 卡片上停在「高」（歷史資料有這一級）：填進來收成「開」，不是留著一個選單
    // 上根本沒有的高。
    page.cards.same.click();
    await flush();
    expect(select.value).toBe("medium");
    expect(field(page.doc, "[data-mt-pick-note]").textContent).toContain("思考 開");
  });

  test("換成還沒量過的模型：四級照留（不能替使用者猜）", () => {
    const page = fakePage();
    field(page.doc, "[data-mt-base-url]").value = "http://dui-ai:13305/v1";
    field(page.doc, "[data-mt-model]").value = "Qwen3.6-35B-A3B-GGUF";
    runBoot(page.doc, {
      knownCapabilities: {
        [DEFAULT_KEY]: { reasoning: true, groups: BINARY_REASONING_GROUPS },
      },
    });
    const select = field(page.doc, "[data-mt-reasoning]");
    const modelInput = field(page.doc, "[data-mt-model]");
    modelInput.value = "someone-new";
    modelInput.listeners.input?.forEach((fn) => fn());
    expect(labels(select)).toEqual(["關（不要思考；回應最快）", "低", "中（預設）", "高（最強）"]);
    expect(select.value).toBe("medium");
  });

  test("一開始就是伺服器畫的「關」（量到不思考）：換成會思考的模型要還原，不是卡在關", () => {
    const page = fakePage();
    field(page.doc, "[data-mt-base-url]").value = "http://plain-box:8000/v1";
    field(page.doc, "[data-mt-model]").value = "plain-embed";
    const select = field(page.doc, "[data-mt-reasoning]");
    // 真的頁面：伺服器已經照那顆模型畫成「只剩關」，值是 none。
    select.setAttribute("data-mt-mode", "off");
    select.value = "none";
    runBoot(page.doc, {
      knownCapabilities: { "http://plain-box:8000/v1\u0000plain-embed": false },
    });
    const modelInput = field(page.doc, "[data-mt-model]");
    modelInput.value = "Qwen3.6-35B-A3B-GGUF";
    modelInput.listeners.input?.forEach((fn) => fn());
    // 伺服器填的關是自動的（不是使用者選的）：換成會思考的模型要回到上一次選的級。
    expect(select.value).toBe("medium");
  });

  test("量到不思考的模型：只剩「關」並鎖住，不再列四級", async () => {
    const page = fakePage();
    runBoot(page.doc, {
      knownCapabilities: { "http://plain-box:8000/v1\u0000plain-embed": false },
    });
    const select = field(page.doc, "[data-mt-reasoning]");
    page.cards.plain.click();
    await flush();
    expect(labels(select)).toEqual(["關（不思考）"]);
    expect(select.value).toBe("none");
    expect(select.disabled).toBe(true);
  });

  test("伺服器畫的「關」若是記住的選擇：換去不思考的卡再換回來，還原成「關」不是「中」", async () => {
    const page = fakePage();
    field(page.doc, "[data-mt-base-url]").value = "http://dui-ai:13305/v1";
    field(page.doc, "[data-mt-model]").value = "Qwen3.6-35B-A3B-GGUF";
    const select = field(page.doc, "[data-mt-reasoning]");
    // 真的頁面：cookie 記住使用者上次選「關」，伺服器畫成四級選單、值是 none。
    select.setAttribute("data-mt-mode", "four");
    select.value = "none";
    runBoot(page.doc, {
      knownCapabilities: {
        [DEFAULT_KEY]: { reasoning: true, groups: [] },
        "http://plain-box:8000/v1\u0000plain-embed": false,
      },
    });
    expect(select.value).toBe("none");
    page.cards.plain.click();
    await flush();
    expect(select.value).toBe("none");
    // 手打回會思考的模型：還原的是使用者真的選過的「關」，不是預設「中」。
    const modelInput = field(page.doc, "[data-mt-model]");
    modelInput.value = "Qwen3.6-35B-A3B-GGUF";
    modelInput.listeners.input?.forEach((fn) => fn());
    await flush();
    expect(select.value).toBe("none");
  });

  test("改思考級就記住表單（不必先按任何測試）", async () => {
    const page = fakePage();
    const calls: string[] = [];
    const pending: Array<() => void> = [];
    runBoot(page.doc, {
      fetch: async (url: string) => {
        calls.push(url);
        return { ok: true, status: 200, json: async () => ({ ok: true }) };
      },
      setTimeout: ((fn: () => void) => {
        pending.push(fn);
        return 0;
      }) as unknown as typeof setTimeout,
    });
    field(page.doc, "[data-mt-base-url]").value = "http://dui-ai:13305/v1";
    field(page.doc, "[data-mt-model]").value = "Qwen3.6-35B-A3B-GGUF";
    const select = field(page.doc, "[data-mt-reasoning]");
    select.value = "high";
    select.listeners.change?.forEach((fn) => fn());
    pending.forEach((fn) => fn());
    await flush();
    expect(calls).toContain("/model-tests/remember");
  });
});

describe("思考選單的預設值：重新整理後停在實際選的那一級（v2.01.39）", () => {
  const at = 1_766_000_120_000;
  const capability = (reasoning: boolean, mapping?: Record<string, string>) =>
    profile({
      capabilityProfiles: {
        chat: {
          profile: {
            reasoning,
            ...(mapping ? { mapping } : { evidence: { levels: { low: { ok: true, thinking: false } } } }),
            forConfig: { baseUrl: "http://dui-ai:13305/v1", model: "Qwen3.6-35B-A3B-GGUF" },
          },
          at,
        },
      },
    });

  test("四級模型記住「關」：畫成 selected（跑完一輪重載不會被洗回中）", () => {
    const select = reasoningSelect(page({ reasoning: "none" }));
    expect(select).toContain('data-mt-mode="four"');
    expect(select).toContain('<option value="none" selected>');
    expect(select).not.toContain('<option value="medium" selected>');
  });

  test("四級模型記住「高」：一樣停在「高」", () => {
    const select = reasoningSelect(page({ reasoning: "high" }));
    expect(select).toContain('<option value="high" selected>');
    expect(select).not.toContain('<option value="medium" selected>');
  });

  test("兩段模型：記住「關」收斂成關、記住「高」收斂成開（低／高不畫出來）", () => {
    const binary = [capability(true, { none: "none", low: "none", medium: "on", high: "on" })];
    const off = reasoningSelect(page({ profiles: binary, reasoning: "none" }));
    expect(off).toContain('data-mt-mode="binary"');
    expect(off).toContain('<option value="none" selected>');
    const on = reasoningSelect(page({ profiles: binary, reasoning: "high" }));
    expect(on).toContain('<option value="medium" selected>');
  });

  test("量到不思考：記住哪一級都只能停在「關」，不給一個跑起來也一樣的「中」", () => {
    const select = reasoningSelect(page({ profiles: [capability(false)], reasoning: "high" }));
    expect(select).toContain('data-mt-mode="off"');
    expect(select).toContain('<option value="none" selected>');
    expect(select).toContain(" disabled");
  });

  test("沒有記住（第一次來、舊 cookie）：維持原本的預設「中」", () => {
    expect(reasoningSelect(page({ reasoning: null }))).toContain('<option value="medium" selected>');
    expect(reasoningSelect(page())).toContain('<option value="medium" selected>');
  });
});

describe("模型畫像分頁", () => {
  const at = 1_766_000_120_000;
  /** N 顆模型，新到舊（模型-01 最新）—— 順序由服務決定，這裡只是照著給。 */
  const many = (count: number, extra: Partial<ModelProfile> = {}): ModelProfile[] =>
    Array.from({ length: count }, (_, index) =>
      profile({ model: `模型-${String(index + 1).padStart(2, "0")}`, lastAt: at - index * 1_000, ...extra }),
    );
  /** 只看畫像那一區（`#page-model` 的 JSON 也有模型名，不能整頁搜）。 */
  const profilesSection = (html: string): string => html.slice(html.indexOf('id="mt-profiles"'), html.indexOf("<script>", html.indexOf('id="mt-profiles"')));

  test("一頁 12 張卡；超過就給頁碼與「下一頁」，而且網址帶著 ?page（重整還在第 2 頁）", () => {
    const html = page({ profiles: many(25) });
    const section = profilesSection(html);
    expect([...section.matchAll(/data-model-profile/g)]).toHaveLength(PROFILE_PAGE_SIZE);
    // 這一頁有哪些、少了哪些。
    expect(section).toContain("模型-01");
    expect(section).not.toContain("模型-13");
    // 總數與頁碼：一眼知道還有幾頁。
    expect(section).toContain("共 25 顆模型（第 1／3 頁）");
    expect(section).toContain('href="/model-tests?page=2#mt-profiles"');
    // 第一頁的「上一頁」是停用的（是 span，不是連到 page=0 的連結）。
    expect(section).toMatch(/aria-disabled="true">上一頁</);
    expect(section).toContain('data-mt-page-current="1"');
  });

  test("第 2 頁接下去；前後都有得按", () => {
    const html = page({ profiles: many(25), profilePage: 2 });
    const section = profilesSection(html);
    expect([...section.matchAll(/data-model-profile/g)]).toHaveLength(PROFILE_PAGE_SIZE);
    expect(section).toContain("模型-13");
    expect(section).not.toContain("模型-01");
    expect(section).toContain("（第 2／3 頁）");
    expect(section).toContain('href="/model-tests?page=1#mt-profiles"');
    expect(section).toContain('href="/model-tests?page=3#mt-profiles"');
    expect(section).toContain('data-mt-page-current="2"');
  });

  test("最後一頁只剩零頭；「下一頁」停用", () => {
    const html = page({ profiles: many(25), profilePage: 3 });
    const section = profilesSection(html);
    expect([...section.matchAll(/data-model-profile/g)]).toHaveLength(1);
    expect(section).toContain("模型-25");
    expect(section).toMatch(/aria-disabled="true">下一頁</);
  });

  test("亂填的頁碼收斂：?page=99 落在最後一頁、?page=0 與負數落在第一頁", () => {
    const last = profilesSection(page({ profiles: many(25), profilePage: 99 }));
    expect(last).toContain("（第 3／3 頁）");
    for (const requested of [0, -5, Number.NaN]) {
      const first = profilesSection(page({ profiles: many(25), profilePage: requested }));
      expect(first).toContain("（第 1／3 頁）");
      expect(first).toContain("模型-01");
    }
  });

  test("一頁裝得下就不畫分頁列（不要為了 3 顆模型畫一排頁碼）", () => {
    const html = page({ profiles: many(12) });
    expect(html).not.toContain("data-mt-pagination");
    expect(html).toContain("共 12 顆模型");
    // 只有一頁時，?page=2 也只是回到第 1 頁，不是空白。
    const second = profilesSection(page({ profiles: many(12), profilePage: 2 }));
    expect(second).toContain("模型-01");
  });

  test("冠軍：同一端點、同一種測試分數最高的那一顆（不是只看速度）", () => {
    const at = 1_766_000_120_000;
    const html = page({
      profiles: [
        profile({
          model: "快的 4/6",
          tokensPerSecond: 90,
          kindSpeeds: { chat: { tokensPerSecond: 90, medianMs: null } },
          kindPoints: { chat: 76 },
          latest: { chat: { verdict: "fair", score: 4, total: 6, at } },
        }),
        profile({
          model: "慢的 6/6",
          tokensPerSecond: 10,
          kindSpeeds: { chat: { tokensPerSecond: 10, medianMs: null } },
          kindPoints: { chat: 88 },
          latest: { chat: { verdict: "good", score: 6, total: 6, at } },
        }),
      ],
    });
    const cardsHtml = cards(html);
    const winner = cardsHtml.find((card) => card.includes('data-mt-champion="1"')) ?? "";
    const loser = cardsHtml.find((card) => !card.includes('data-mt-champion="1"')) ?? "";
    // 快但答錯（4/6）不是冠軍：分數低就是低。
    expect(winner).toContain("慢的 6/6");
    expect(winner).toContain("88 分");
    expect(loser).toContain("快的 4/6");
    expect(loser).toContain("76 分");
    // 冠軍是紫色＋獎盃，氣泡說清楚「分數最高」不是「最快」。
    expect(winner).toContain("badge-champion");
    expect(winner).toContain("分數最高");
    expect(loser).not.toContain("data-mt-champion");
  });

  test("只有一顆測過的組標「沒得比」：100 分掛著卻沒有獎盃不是壞掉", () => {
    const at = 1_766_000_120_000;
    const translation = (model: string, baseUrl: string, points: number, score: number) =>
      profile({
        model,
        baseUrl,
        kinds: ["translation"],
        thinking: null,
        thinkingTokens: null,
        firstTokenMs: null,
        tokensPerSecond: null,
        kindSpeeds: { translation: { tokensPerSecond: null, medianMs: null } },
        kindPoints: { translation: points },
        kindSuites: { translation: "translate:6" },
        capabilities: {},
        latest: { translation: { verdict: score === 6 ? "good" : "fair", score, total: 6, at } },
      });
    const html = page({
      profiles: [
        // N305 上只有它一顆測過翻譯：沒有比較對象，不是它輸了。
        translation("translategemma:4b", "http://dui-n305:11434/v1", 100, 6),
        // 另一台有兩顆一起比：88 分是那一組最高的。
        translation("Qwen3-Next-80B-A3B-Instruct-GGUF", "http://dui-ai:13305/v1", 88, 5),
        translation("翻譯差一點的", "http://dui-ai:13305/v1", 76, 4),
      ],
    });
    const cardsHtml = cards(html);
    const soloCard = cardsHtml.find((card) => card.includes("translategemma:4b")) ?? "";
    const comparedCard = cardsHtml.find((card) => card.includes("Qwen3-Next-80B")) ?? "";
    const lostCard = cardsHtml.find((card) => card.includes("翻譯差一點的")) ?? "";
    // 只看那一行的 aria-label：卡片區塊切到最後一張時會連下面的說明列一起帶進來，
    // 而說明列自己就寫著「沒得比」。
    const badgeLabel = (card: string): string => card.match(/aria-label="(翻譯模型[^"]*)"/)?.[1] ?? "";
    // 100 分、但沒有獎盃：同一組沒有第二顆，標「沒得比」而不是讓它看起來壞掉。
    expect(soloCard).toContain("100 分");
    expect(soloCard).toContain("沒得比");
    expect(soloCard).not.toContain("badge-champion");
    expect(soloCard).not.toContain('data-mt-champion="1"');
    // 氣泡說清楚「沒有比較對象，不是它輸了」。
    expect(soloCard).toContain("沒有比較對象");
    expect(soloCard).toContain("不是它輸了");
    // 另一台有對手：88 分是那一組最高的，照樣領先 + 獎盃，也沒有「沒得比」。
    expect(comparedCard).toContain("88 分");
    expect(comparedCard).toContain("badge-champion");
    expect(badgeLabel(comparedCard)).not.toContain("沒得比");
    // 真的比輸的那一顆：沒有獎盃、也沒有「沒得比」（那是兩件事）。
    expect(lostCard).toContain("76 分");
    expect(lostCard).not.toContain("badge-champion");
    expect(badgeLabel(lostCard)).not.toContain("沒得比");

    // 助手也要答得出來：有分數、沒有冠軍，是因為這一組只有它一顆。
    const parsed = pageModelSchema.safeParse(pageModelOf(html));
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    const facts = parsed.data.facts.join(" ");
    expect(facts).toContain("畫像上的冠軍（同一個端點、同一種測試、同一個思考等級、同一套題裡分數最高）");
    expect(facts).toContain("沒有比較對象");
    expect(facts).toContain("translategemma:4b");
  });

  test("決策模型也是比分數（中位耗時只影響速度那 30%）", () => {
    const at = 1_766_000_120_000;
    const decision = (model: string, medianMs: number, points: number) =>
      profile({
        model,
        kinds: ["decision"],
        thinking: null,
        thinkingTokens: null,
        firstTokenMs: null,
        tokensPerSecond: null,
        kindSpeeds: { decision: { tokensPerSecond: null, medianMs } },
        kindPoints: { decision: points },
        capabilities: {},
        latest: { decision: { verdict: "good", score: 3, total: 3, at } },
      });
    const html = page({ profiles: [decision("快決策（1.2 秒）", 1_200, 92), decision("慢決策（9 秒）", 9_000, 71)] });
    const cardsHtml = cards(html);
    const winner = cardsHtml.find((card) => card.includes('data-mt-champion="1"')) ?? "";
    expect(winner).toContain("快決策");
    expect(winner).toContain("92 分");
    expect(winner).toContain("1.2s/題");
  });

  test("助手拿到的是全部模型，不是這一頁（可回答「哪顆適合 agent」）", () => {
    const profiles = many(25);
    // 第 20 顆（不在第 1 頁）測過 agent 且結論適合。
    profiles[19] = profile({
      model: "模型-20",
      lastAt: at - 19 * 1_000,
      kinds: ["agent"],
      latest: { agent: { verdict: "good", score: 6, total: 6, at } },
    });
    const html = page({ profiles });
    const parsed = pageModelSchema.safeParse(pageModelOf(html));
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(parsed.data.facts.join(" ")).toContain("模型-20");
  });
});

describe("每一步的勾要照「答對」畫，不是照「請求跑完」", () => {
  /** 把表單填好再按鈕（不然 openSuite 第一道防線就擋掉了）。 */
  function fill(page: ReturnType<typeof fakePage>): void {
    const input = (selector: string): FakeEl => page.doc.querySelector(selector)!;
    input("[data-mt-base-url]").value = "http://dui-ai:13305/v1";
    input("[data-mt-model]").value = "qwen3.5-4b-FLM";
  }

  function runWith(page: ReturnType<typeof fakePage>, run: unknown, save: unknown): void {
    runBoot(page.doc, {
      fetch: async (url: string) => ({
        ok: true,
        status: 200,
        json: async () => (url.endsWith("/model-tests/run") ? run : save),
      }),
      reload: () => {},
    });
  }

  test("算數答錯 0/1：那一步是 ✗（不是綠色 ✓），並寫出模型答了什麼", async () => {
    const page = fakePage();
    runWith(
      page,
      {
        ok: true,
        step: "math:basic",
        message: "答對 0/1 題",
        quality: {
          score: 0,
          total: 1,
          items: [{ id: "math", label: "多步算術", ok: false, answer: "420" }],
        },
      },
      { ok: true, record: { model: "qwen3.5-4b-FLM", verdict: "unknown", score: 0, total: 1 }, verdictNote: "" },
    );
    fill(page);
    page.buttons.math.click();
    await new Promise((resolve) => setTimeout(resolve, 30));

    const row = page.blocks.math.querySelector('[data-mt-line="math:basic"]')!;
    const icon = row.querySelector("[data-icon]")!;
    // 以前這裡是 ✓＋text-success：伺服器的 ok 只代表「請求跑完」，答錯也是 true。
    expect(icon.textContent).toBe("✗");
    expect(icon.className).toContain("text-error");
    const result = row.querySelector("[data-result]")!;
    expect(result.textContent).toContain("答對 0/1 題");
    expect(result.textContent).toContain("420");
    // 訊息裡本來就有「答對 0/1 題」，不要再贅一次。
    expect([...result.textContent.matchAll(/答對 0\/1 題/g)]).toHaveLength(1);
    expect(result.className).toContain("text-error");
  });

  test("全對：✓；部分對：◐（不要把所有「跑完」都畫成一樣）", async () => {
    const allRight = fakePage();
    runWith(
      allRight,
      {
        ok: true,
        step: "math:basic",
        message: "答對 1/1 題",
        quality: { score: 1, total: 1, items: [{ id: "math", label: "多步算術", ok: true, answer: "594" }] },
      },
      { ok: true, record: { model: "m", verdict: "unknown", score: 1, total: 1 } },
    );
    fill(allRight);
    allRight.buttons.math.click();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(allRight.blocks.math.querySelector("[data-icon]")!.textContent).toBe("✓");

    const partial = fakePage();
    runWith(
      partial,
      {
        ok: true,
        step: "math:basic",
        message: "答對 3/6 題",
        quality: { score: 3, total: 6, items: [] },
      },
      { ok: true, record: { model: "m", verdict: "fair", score: 3, total: 6 } },
    );
    fill(partial);
    partial.buttons.math.click();
    await new Promise((resolve) => setTimeout(resolve, 30));
    const icon = partial.blocks.math.querySelector("[data-icon]")!;
    expect(icon.textContent).toBe("◐");
    expect(icon.className).toContain("text-warning");
  });

  test("嵌入的檢查沒過也要畫出來（伺服器同樣回 ok:true）", async () => {
    const page = fakePage();
    runWith(
      page,
      {
        ok: true,
        step: "math:basic",
        message: "維度檢查有 1 項沒過（見明細）",
        checks: [
          { id: "dim-consistent", label: "維度一致", ok: true },
          { id: "dim-nonzero", label: "不是零向量", ok: false },
        ],
      },
      { ok: true, record: { model: "m", verdict: "fair", score: 1, total: 2 } },
    );
    fill(page);
    page.buttons.math.click();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(page.blocks.math.querySelector("[data-icon]")!.textContent).toBe("◐");
  });

  test("單題跑完的結論：說「題目太少、判定不動」，不再寫「有步驟沒跑完」", async () => {
    const page = fakePage();
    runWith(
      page,
      {
        ok: true,
        step: "math:basic",
        message: "答對 0/1 題",
        quality: { score: 0, total: 1, items: [{ id: "math", label: "多步算術", ok: false, answer: "420" }] },
      },
      {
        ok: true,
        record: { model: "qwen3.5-4b-FLM", verdict: "unknown", score: 0, total: 1 },
        verdictNote: "只測了 1 題（判整顆模型要 6 題），所以整顆模型維持上一次的判定；這一輪的結果記在「能力」上。",
      },
    );
    fill(page);
    page.buttons.math.click();
    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(page.verdict.classes.has("hidden")).toBe(false);
    // 沒有分數就印「—」：畫面不再出現「沒判定」這種判定字。
    expect(page.verdict.textContent).toContain("—");
    expect(page.verdict.textContent).toContain("只測了 1 題");
    expect(page.verdict.textContent).not.toContain("沒跑完");
  });
});
