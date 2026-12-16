/**
 * 模型測試紀錄的服務層契約。
 *
 * 三件事在這裡釘住，因為它們**錯了都不會報錯**，只會讓「哪一顆模型適合」
 * 這個問題得到錯的答案：
 *
 * 1. **判定門檻**：chat／agent／翻譯／嵌入／決策各有一套，而且基礎題與完整題
 *    的門檻不同（4 題的 3 分不能拿去比 6 題的 5 分門檻）。
 * 2. **`fit_*` 旗標**：`unknown`（沒判定）必須是 NULL，不是 0 —— 沒測過與不適合
 *    是兩件事，混在一起會讓「還沒測」的模型被當成不能用。
 * 3. **身分**：端點要正規化（尾斜線、大小寫主機），不然同一顆模型會變成兩顆；
 *    金鑰要加密存放、讀出來只回「有沒有」。
 */

import { describe, expect, test } from "bun:test";
import { ensureSystemSchema, openRawStore } from "@aicubes/kernel";
import {
  MODEL_VERDICT_LABELS,
  bindingModelChoices,
  capabilityMatchesConfig,
  championGroupKeyOf,
  championGroupsOf,
  championKeyOf,
  isCurrentCapabilityProfile,
  championKeysOf,
  deleteModelTest,
  latestModelTests,
  listModelTests,
  modelHighlights,
  modelOptionLabel,
  modelProfiles,
  modelSpeedText,
  modelTestKindOfSlot,
  modelTestSummary,
  modelTestVerdict,
  modelScoreOf,
  modelTestVerdictNote,
  modelVisionStateOf,
  normalizeBaseUrl,
  previousApiKey,
  saveModelTest,
  storedCapabilityProfile,
} from "./model-tests";

const MASTER_KEY = Buffer.alloc(32, 7);

async function store() {
  const db = openRawStore(":memory:");
  await ensureSystemSchema(db);
  return db;
}

describe("modelTestVerdict：每一種 kind 的門檻", () => {
  test("chat：基礎 6 題與完整 11 題各一套（不是同一個比例）", () => {
    // 完整 11 題：≥9 好、≤6 不適合。
    expect(modelTestVerdict("chat", 9, 11)).toBe("good");
    expect(modelTestVerdict("chat", 8, 11)).toBe("fair");
    expect(modelTestVerdict("chat", 6, 11)).toBe("poor");
    // 基礎 6 題：≥5 好、≤2 不適合（3–4 是普通）。
    expect(modelTestVerdict("chat", 5, 6)).toBe("good");
    expect(modelTestVerdict("chat", 3, 6)).toBe("fair");
    expect(modelTestVerdict("chat", 2, 6)).toBe("poor");
  });

  test("agent：適合＝全部答對（基礎 4/4、完整 8/8）；少一題是普通，≤1／≤3 是不適用", () => {
    expect(modelTestVerdict("agent", 4, 4)).toBe("good");
    expect(modelTestVerdict("agent", 3, 4)).toBe("fair");
    expect(modelTestVerdict("agent", 1, 4)).toBe("poor");
    expect(modelTestVerdict("agent", 8, 8)).toBe("good");
    expect(modelTestVerdict("agent", 7, 8)).toBe("fair");
    expect(modelTestVerdict("agent", 3, 8)).toBe("poor");
    // 跑過深入題卻沒跑完（7 題）：要拿完整門檻判，不能因為分母小就變「適合」。
    expect(modelTestVerdict("agent", 6, 7)).toBe("fair");
  });

  test("翻譯：6 題 ≥5 好、≤2 不適合", () => {
    expect(modelTestVerdict("translation", 6, 6)).toBe("good");
    expect(modelTestVerdict("translation", 5, 6)).toBe("good");
    expect(modelTestVerdict("translation", 4, 6)).toBe("fair");
    expect(modelTestVerdict("translation", 2, 6)).toBe("poor");
  });

  test("嵌入：全過才是好，只差一項是普通", () => {
    expect(modelTestVerdict("embedding", 6, 6)).toBe("good");
    expect(modelTestVerdict("embedding", 5, 6)).toBe("fair");
    expect(modelTestVerdict("embedding", 3, 6)).toBe("poor");
  });

  test("決策：三題都要通，再看中位數耗時", () => {
    expect(modelTestVerdict("decision", 3, 3, { medianMs: 1_200 })).toBe("good");
    expect(modelTestVerdict("decision", 3, 3, { medianMs: 8_000 })).toBe("fair");
    expect(modelTestVerdict("decision", 3, 3, { medianMs: 20_000 })).toBe("poor");
    // 有一題失敗就是 poor，不管多快。
    expect(modelTestVerdict("decision", 2, 3, { medianMs: 500 })).toBe("poor");
  });

  test("沒有分數＝unknown（不是 poor）", () => {
    expect(modelTestVerdict("chat", null, 6)).toBe("unknown");
    expect(modelTestVerdict("chat", 3, 0)).toBe("unknown");
    expect(modelTestVerdict("agent", undefined, undefined)).toBe("unknown");
  });
});

describe("modelTestVerdictNote：沒判定時要說得出「為什麼」", () => {
  test("單題（算數／邏輯／看圖）不是壞掉：說「題目太少」，不說「沒跑完」", () => {
    expect(modelTestVerdict("chat", 0, 1)).toBe("unknown");
    const note = modelTestVerdictNote("chat", 0, 1);
    // 這句話會直接畫在畫面上：要講清楚「分數有記、整顆模型的判定不動」。
    expect(note).toContain("1 題");
    expect(note).toContain("6 題");
    expect(note).toContain("能力");
    expect(note).not.toContain("沒跑完");
  });

  test("沒有分數（能力偵測、或真的有步驟失敗）：只說沒有分數，不亂說「沒跑完」", () => {
    // 「推理測試」只跑能力偵測，本來就沒有分數 —— 跑完了卻被說「有步驟沒跑完」會誤導。
    for (const note of [modelTestVerdictNote("chat", null, null), modelTestVerdictNote("chat", 3, 0)]) {
      expect(note).toContain("沒有分數");
      expect(note).not.toContain("沒跑完");
    }
  });

  test("有判定的（6 題以上）不需要多一句話", () => {
    expect(modelTestVerdict("chat", 4, 6)).toBe("fair");
    expect(modelTestVerdictNote("chat", 4, 6)).toBe("");
    expect(modelTestVerdictNote("embedding", 5, 6)).toBe("");
  });
});

describe("存一筆、查全部、取每顆模型的最新結論", () => {
  test("存進去之後：端點正規化、金鑰不回顯、fit 旗標正確", async () => {
    const db = await store();
    try {
      const chat = await saveModelTest(db, MASTER_KEY, {
        kind: "chat",
        baseUrl: "HTTP://Dui-AI:13305/v1/",
        model: "  Qwen3.6-35B-A3B-GGUF  ",
        apiKey: "sk-test-1234",
        score: 9,
        total: 11,
        metrics: { firstTokenMs: 6_200, tokensPerSecond: 57.5 },
        startedAt: 1_000,
        finishedAt: 62_000,
      });
      expect(chat.baseUrl).toBe("http://dui-ai:13305/v1");
      expect(chat.model).toBe("Qwen3.6-35B-A3B-GGUF");
      expect(chat.verdict).toBe("good");
      expect(chat.fit.chat).toBe(true);
      // 其他能力的旗標是 NULL：這一輪沒測 agent，不代表「不適合 agent」。
      expect(chat.fit.agent).toBeNull();
      // 金鑰只回「有沒有」，不回本體。
      expect(chat.hasApiKey).toBe(true);
      expect(JSON.stringify(chat)).not.toContain("sk-test-1234");
      expect(chat.durationMs).toBe(61_000);
      expect(chat.metrics.tokensPerSecond).toBe(57.5);

      const agent = await saveModelTest(db, MASTER_KEY, {
        kind: "agent",
        baseUrl: "http://dui-ai:13305/v1",
        model: "Qwen3.6-35B-A3B-GGUF",
        score: 8,
        total: 8,
        startedAt: 2_000,
      });
      expect(agent.verdict).toBe("good");
      expect(agent.fit.agent).toBe(true);
      expect(agent.fit.chat).toBeNull();

      // 沒金鑰的那一筆不會把上一筆的金鑰「繼承」過來（記錄的是這次用什麼測）。
      expect(agent.hasApiKey).toBe(false);

      const all = await listModelTests(db, {});
      expect(all).toHaveLength(2);
      // 新到舊。
      expect(all[0]?.kind).toBe("agent");

      const onlyAgent = await listModelTests(db, { fit: "agent" });
      expect(onlyAgent).toHaveLength(1);
      expect(onlyAgent[0]?.kind).toBe("agent");

      const latest = await latestModelTests(db);
      // 兩筆都是同一顆模型，但 kind 不同 → 兩個都保留（畫像要看得到兩種結論）。
      expect(latest).toHaveLength(2);

      const summary = await modelTestSummary(db, {
        baseUrl: "http://dui-ai:13305/v1",
        model: "Qwen3.6-35B-A3B-GGUF",
      });
      expect(summary.map((row) => row.kind).sort()).toEqual(["agent", "chat"]);
    } finally {
      await db.close();
    }
  });

  test("同一顆模型再測一次：清單多一列，畫像只留最新那一列", async () => {
    const db = await store();
    try {
      const base = {
        kind: "chat" as const,
        baseUrl: "http://x:1/v1",
        model: "m1",
        total: 6,
        startedAt: 1_000,
      };
      await saveModelTest(db, MASTER_KEY, { ...base, score: 6 });
      await saveModelTest(db, MASTER_KEY, { ...base, score: 2, startedAt: 2_000 });
      expect((await listModelTests(db, {})).length).toBe(2);
      const latest = await latestModelTests(db);
      expect(latest).toHaveLength(1);
      // 最新那一筆是後來的那一次（2/6 → 不適合）。
      expect(latest[0]?.score).toBe(2);
      expect(latest[0]?.verdict).toBe("poor");
    } finally {
      await db.close();
    }
  });

  test("金鑰：同一顆模型上次測的不會回顯，但可以解密出來再測一次", async () => {
    const db = await store();
    try {
      await saveModelTest(db, MASTER_KEY, {
        kind: "chat",
        baseUrl: "http://x:1/v1",
        model: "m1",
        apiKey: "sk-abc",
        score: 6,
        total: 6,
      });
      expect(await previousApiKey(db, MASTER_KEY, { baseUrl: "http://x:1/v1/", model: "m1" })).toBe(
        "sk-abc",
      );
      // 換一把主金鑰就解不開：當成沒有，讓使用者重填（不要丟錯）。
      expect(await previousApiKey(db, Buffer.alloc(32, 9), { baseUrl: "http://x:1/v1", model: "m1" })).toBeNull();
      // 不同模型不會拿到別人的金鑰。
      expect(await previousApiKey(db, MASTER_KEY, { baseUrl: "http://x:1/v1", model: "m2" })).toBeNull();
    } finally {
      await db.close();
    }
  });

  test("刪除只刪那一列", async () => {
    const db = await store();
    try {
      const first = await saveModelTest(db, MASTER_KEY, { kind: "chat", model: "m1", score: 1, total: 6 });
      await saveModelTest(db, MASTER_KEY, { kind: "chat", model: "m2", score: 1, total: 6 });
      await deleteModelTest(db, first.id);
      const rows = await listModelTests(db, {});
      expect(rows.map((row) => row.model)).toEqual(["m2"]);
    } finally {
      await db.close();
    }
  });
});

describe("看圖（vision）", () => {
  test("三種狀態存得進去、讀得出來；沒量到是 null（不是 false）", async () => {
    const db = await store();
    try {
      const saved = await saveModelTest(db, MASTER_KEY, {
        kind: "chat",
        baseUrl: "http://x:1/v1",
        model: "m1",
        score: 4,
        total: 6,
        // 舊資料的第三種狀態（端點不收圖）：型別上已經不存在，模擬舊資料送進來。
        vision: "unsupported" as never,
      });
      // 讀出來就是「不會」—— 不替它保留第三種狀態。
      expect(saved.vision).toBe("wrong");
      // 讀回來的那一列（不是存進去的輸入）也要有。
      const rows = await listModelTests(db, {});
      expect(rows[0]?.vision).toBe("wrong");

      // 沒給就是 null：那一輪沒跑看圖題，不是「看不懂」。
      const plain = await saveModelTest(db, MASTER_KEY, {
        kind: "chat",
        model: "m2",
        score: 5,
        total: 6,
      });
      expect(plain.vision).toBeNull();
    } finally {
      await db.close();
    }
  });

  test("查詢：只挑「看得懂圖」的模型（其他頁面要問的就是這一句）", async () => {
    const db = await store();
    try {
      const base = { kind: "chat" as const, baseUrl: "http://x:1/v1", total: 6, score: 5 };
      await saveModelTest(db, MASTER_KEY, { ...base, model: "sees", vision: "ok" });
      await saveModelTest(db, MASTER_KEY, { ...base, model: "blind", vision: "wrong" });
      await saveModelTest(db, MASTER_KEY, { ...base, model: "no-mmproj", vision: "wrong" });
      await saveModelTest(db, MASTER_KEY, { ...base, model: "untested" });

      const sees = await listModelTests(db, { vision: "ok" });
      expect(sees.map((row) => row.model)).toEqual(["sees"]);
      const blind = await listModelTests(db, { vision: "wrong" });
      expect(blind.map((row) => row.model).sort()).toEqual(["blind", "no-mmproj"]);
    } finally {
      await db.close();
    }
  });

  test("不認得的狀態收成 null（亂填的字不會進 DB）", () => {
    expect(modelVisionStateOf("ok")).toBe("ok");
    expect(modelVisionStateOf("wrong")).toBe("wrong");
    // 舊資料的第三種狀態收成 wrong（端點不收圖＝現在讀不到）。
    expect(modelVisionStateOf("unsupported")).toBe("wrong");
    expect(modelVisionStateOf("true")).toBeNull();
    expect(modelVisionStateOf(1)).toBeNull();
    expect(modelVisionStateOf(undefined)).toBeNull();
  });
});

describe("能力（capabilities）", () => {
  test("存得進去、讀得出來；只留認得的能力與狀態（亂塞的不會進 DB）", async () => {
    const db = await store();
    try {
      const saved = await saveModelTest(db, MASTER_KEY, {
        kind: "chat",
        model: "m1",
        score: 9,
        total: 11,
        // 不認得的 id／狀態：前端或舊資料都可能塞，收斂成「沒有這一項」。
        capabilities: {
          math: "ok",
          tools: "partial",
          bogus: "ok",
          logic: "maybe",
        } as never,
      });
      expect(saved.capabilities).toEqual({ math: "ok", tools: "partial" });
      const rows = await listModelTests(db, {});
      expect(rows[0]?.capabilities).toEqual({ math: "ok", tools: "partial" });
    } finally {
      await db.close();
    }
  });

  test("翻譯／嵌入／決策：由判定換算那一項能力（不是前端送什麼算什麼）", async () => {
    const db = await store();
    try {
      const translation = await saveModelTest(db, MASTER_KEY, {
        kind: "translation",
        model: "mt",
        score: 5,
        total: 6,
        capabilities: { translation: "fail" },
      });
      expect(translation.capabilities.translation).toBe("ok");

      const embedding = await saveModelTest(db, MASTER_KEY, {
        kind: "embedding",
        model: "emb",
        score: 5,
        total: 6,
      });
      expect(embedding.capabilities.embedding).toBe("partial");

      const decision = await saveModelTest(db, MASTER_KEY, {
        kind: "decision",
        model: "dec",
        score: 2,
        total: 3,
        metrics: { medianMs: 1_000 },
      });
      expect(decision.capabilities.decision).toBe("fail");
    } finally {
      await db.close();
    }
  });

  test("畫像：每項能力各取最新一次，不被另一種測試蓋掉；速度／思考取最近量到的那一輪", async () => {
    const db = await store();
    try {
      const base = { kind: "chat" as const, baseUrl: "http://x:1/v1", model: "m1" };
      await saveModelTest(db, MASTER_KEY, {
        ...base,
        score: 9,
        total: 11,
        capabilities: { math: "ok", logic: "ok" },
        metrics: { firstTokenMs: 6_200, tokensPerSecond: 50, thinking: true, thinkingTokens: 120 },
        startedAt: 1_000,
        finishedAt: 2_000,
      });
      // 翻譯那一輪沒有速度／思考，也不該把語言能力的結論清掉。
      await saveModelTest(db, MASTER_KEY, {
        ...base,
        kind: "translation",
        score: 6,
        total: 6,
        startedAt: 3_000,
        finishedAt: 4_000,
      });
      // 最新一輪：算數變不會、思考關掉了、速度變快。
      await saveModelTest(db, MASTER_KEY, {
        ...base,
        score: 6,
        total: 11,
        capabilities: { math: "fail" },
        metrics: { firstTokenMs: 2_000, tokensPerSecond: 60, thinking: false },
        startedAt: 5_000,
        finishedAt: 6_000,
      });

      const profiles = await modelProfiles(db);
      expect(profiles).toHaveLength(1);
      const profile = profiles[0]!;
      // 能力各取最新：算數是最新的 fail；邏輯只有第一輪量過，仍然是 ok。
      expect(profile.capabilities.math?.state).toBe("fail");
      expect(profile.capabilities.logic?.state).toBe("ok");
      // 翻譯是判定換算的，也留著（不會因為最後一輪是對話就消失）。
      expect(profile.capabilities.translation?.state).toBe("ok");
      // 速度與思考取「最近一次量到」的那一輪。
      expect(profile.thinking).toBe(false);
      expect(profile.thinkingTokens).toBeNull();
      expect(profile.tokensPerSecond).toBe(60);
      expect(profile.firstTokenMs).toBe(2_000);
      // 測過哪幾種都列得出來。
      expect(profile.kinds.sort()).toEqual(["chat", "translation"]);
      // 每種測試的最新結論各留一份。
      expect(profile.latest.chat?.score).toBe(6);
      expect(profile.latest.translation?.verdict).toBe("good");
    } finally {
      await db.close();
    }
  });

  test("同一顆模型、不同端點：兩張畫像，速度與能力各自算", async () => {
    const db = await store();
    try {
      await saveModelTest(db, MASTER_KEY, {
        kind: "chat",
        baseUrl: "http://a:1/v1",
        model: "m1",
        score: 9,
        total: 11,
        metrics: { tokensPerSecond: 10 },
      });
      await saveModelTest(db, MASTER_KEY, {
        kind: "chat",
        baseUrl: "http://b:1/v1",
        model: "m1",
        score: 9,
        total: 11,
        metrics: { tokensPerSecond: 90 },
      });
      const profiles = await modelProfiles(db);
      // 同名模型在兩個端點上是兩顆「不同的東西」：速度、能力、金鑰都不該混在一起。
      expect(profiles).toHaveLength(2);
      const byUrl = new Map(profiles.map((profile) => [profile.baseUrl, profile]));
      expect(byUrl.get("http://a:1/v1")?.tokensPerSecond).toBe(10);
      expect(byUrl.get("http://b:1/v1")?.tokensPerSecond).toBe(90);
    } finally {
      await db.close();
    }
  });

  test("畫像：用「最近一次測試」的時間新到舊排，剛測完的那顆跑最前面", async () => {
    const db = await store();
    try {
      const save = (model: string, startedAt: number) =>
        saveModelTest(db, MASTER_KEY, {
          kind: "chat",
          baseUrl: "http://x:1/v1",
          model,
          score: 9,
          total: 11,
          startedAt,
          finishedAt: startedAt + 1_000,
        });
      await save("old", 1_000);
      await save("mid", 2_000);
      await save("new", 3_000);
      expect((await modelProfiles(db)).map((profile) => profile.model)).toEqual(["new", "mid", "old"]);

      // 再測一次最舊的那顆：它變成最新的，卡片要跑到第一張（不是留在原地）。
      await save("old", 4_000);
      const profiles = await modelProfiles(db);
      expect(profiles.map((profile) => profile.model)).toEqual(["old", "new", "mid"]);
      // 排的是卡片上印的那個時間，所以「最上面那張的時間」一定最大。
      expect(profiles[0]?.lastAt).toBe(4_000);
    } finally {
      await db.close();
    }
  });

  test("畫像：同一秒測完的兩顆，順序固定（不會每次查詢都換位）", async () => {
    const db = await store();
    try {
      const base = { kind: "chat" as const, baseUrl: "http://x:1/v1", score: 9, total: 11, startedAt: 5_000 };
      await saveModelTest(db, MASTER_KEY, { ...base, model: "b-model" });
      await saveModelTest(db, MASTER_KEY, { ...base, model: "a-model" });
      for (let index = 0; index < 3; index += 1) {
        expect((await modelProfiles(db)).map((profile) => profile.model)).toEqual(["a-model", "b-model"]);
      }
    } finally {
      await db.close();
    }
  });

  test("畫像：只測過嵌入的模型，速度與思考是 null（不是 0）", async () => {
    const db = await store();
    try {
      await saveModelTest(db, MASTER_KEY, {
        kind: "embedding",
        baseUrl: "http://x:1/v1",
        model: "emb",
        score: 6,
        total: 6,
        metrics: { dim: 1024 },
      });
      const [profile] = await modelProfiles(db);
      expect(profile?.thinking).toBeNull();
      expect(profile?.firstTokenMs).toBeNull();
      expect(profile?.tokensPerSecond).toBeNull();
      expect(profile?.capabilities.embedding?.state).toBe("ok");
    } finally {
      await db.close();
    }
  });
});

describe("冠軍（v2.01.23）：同一個端點、同一種測試分數最高的那一顆", () => {
  /** 存一筆 chat／decision 紀錄；`firstTokenMs` 決定速度那 30%。 */
  async function save(
    db: Awaited<ReturnType<typeof store>>,
    input: {
      model: string;
      baseUrl?: string;
      kind?: "chat" | "decision";
      score: number;
      total: number;
      firstTokenMs?: number;
      tokensPerSecond?: number;
      medianMs?: number;
      startedAt: number;
    },
  ) {
    const metrics: Record<string, unknown> = {};
    if (input.firstTokenMs !== undefined) metrics.firstTokenMs = input.firstTokenMs;
    if (input.tokensPerSecond !== undefined) metrics.tokensPerSecond = input.tokensPerSecond;
    if (input.medianMs !== undefined) metrics.medianMs = input.medianMs;
    return saveModelTest(db, MASTER_KEY, {
      kind: input.kind ?? "chat",
      baseUrl: input.baseUrl ?? "http://dui-ai:13305/v1",
      model: input.model,
      score: input.score,
      total: input.total,
      metrics,
      startedAt: input.startedAt,
      finishedAt: input.startedAt + 1_000,
    });
  }

  test("分數＝品質 70% ＋速度 30%（首字 2 秒滿分、30 秒 0 分）", () => {
    expect(modelScoreOf({ score: 6, total: 6, metrics: { firstTokenMs: 2_000 } })).toBe(100);
    expect(modelScoreOf({ score: 6, total: 6, metrics: { firstTokenMs: 30_000 } })).toBe(70);
    expect(modelScoreOf({ score: 3, total: 6, metrics: { firstTokenMs: 2_000 } })).toBe(65);
    // 沒量到速度：只算品質，不亂給 0 拖低。
    expect(modelScoreOf({ score: 6, total: 6, metrics: {} })).toBe(100);
    expect(modelScoreOf({ score: null, total: null, metrics: {} })).toBeNull();
  });

  test("冠軍＝分數最高；快但答錯的不會贏過慢但全對；同分並列", async () => {
    const db = await store();
    try {
      await save(db, { model: "快的 4/6", score: 4, total: 6, firstTokenMs: 2_000, startedAt: 1_000 });
      await save(db, { model: "慢的 6/6", score: 6, total: 6, firstTokenMs: 20_000, startedAt: 2_000 });
      const profiles = await modelProfiles(db);
      const keys = championKeysOf(profiles);
      // 快的：67×0.7 + 100×0.3 ≈ 77；慢的：100×0.7 + 36×0.3 ≈ 81。
      expect(keys.has(championKeyOf("http://dui-ai:13305/v1", "chat", "慢的 6/6"))).toBe(true);
      expect(keys.has(championKeyOf("http://dui-ai:13305/v1", "chat", "快的 4/6"))).toBe(false);

      // 同分：兩顆都是冠軍（不偷偷用名字決定）。
      await save(db, { model: "一樣好", score: 6, total: 6, firstTokenMs: 20_000, startedAt: 3_000 });
      const tied = championKeysOf(await modelProfiles(db));
      expect(tied.has(championKeyOf("http://dui-ai:13305/v1", "chat", "慢的 6/6"))).toBe(true);
      expect(tied.has(championKeyOf("http://dui-ai:13305/v1", "chat", "一樣好"))).toBe(true);
    } finally {
      await db.close();
    }
  });

  test("決策也是比分數（中位耗時只算進速度那 30%）", async () => {
    const db = await store();
    try {
      await save(db, { model: "快決策", kind: "decision", score: 3, total: 3, firstTokenMs: 1_200, startedAt: 1_000 });
      await save(db, {
        model: "慢決策",
        kind: "decision",
        score: 3,
        total: 3,
        firstTokenMs: 9_000,
        medianMs: 9_000,
        startedAt: 2_000,
      });
      const profiles = await modelProfiles(db);
      const keys = championKeysOf(profiles);
      expect(keys.has(championKeyOf("http://dui-ai:13305/v1", "decision", "快決策"))).toBe(true);
      expect(keys.has(championKeyOf("http://dui-ai:13305/v1", "decision", "慢決策"))).toBe(false);
      // 速度那一欄照樣分 kind 存：決策看中位耗時。
      const slow = profiles.find((profile) => profile.model === "慢決策");
      expect(slow?.kindSpeeds.decision?.medianMs).toBe(9_000);
    } finally {
      await db.close();
    }
  });

  test("題目改版後不拿舊題組的分數決冠軍（v2.01.24）", async () => {
    const db = await store();
    try {
      const baseUrl = "http://dui-ai:13305/v1";
      const items = (ids: string[]) => ({ items: ids.map((id) => ({ id, ok: true })) });
      // 舊題組：6/6、首字 1 秒 → 100 分。
      await saveModelTest(db, MASTER_KEY, {
        kind: "agent",
        baseUrl,
        model: "舊題組滿分",
        score: 6,
        total: 6,
        metrics: { firstTokenMs: 1_000 },
        details: items(["args", "multi", "result", "structured", "error", "instruction"]),
        startedAt: 1_000,
        finishedAt: 2_000,
      });
      // 新題組（多了更難的多步串接）：6/6、首字 2.6 秒 → 99 分。
      await saveModelTest(db, MASTER_KEY, {
        kind: "agent",
        baseUrl,
        model: "新題組 99",
        score: 6,
        total: 6,
        metrics: { firstTokenMs: 2_600 },
        details: items(["args", "chain", "result", "structured", "error", "instruction"]),
        startedAt: 5_000,
        finishedAt: 6_000,
      });
      const profiles = await modelProfiles(db);
      const old = profiles.find((profile) => profile.model === "舊題組滿分");
      const fresh = profiles.find((profile) => profile.model === "新題組 99");
      // 舊題組照實標，分數留著參考；目前題組不會被它壓過去。
      expect(old?.kindStale.agent).toBe(true);
      expect(fresh?.kindStale.agent).toBe(false);
      // 目前題組只有一顆跑過：沒有比較對象，不發冠軍。
      expect(championKeysOf(profiles).size).toBe(0);

      // 第二顆也用新題組跑完，才開始比 —— 而且只跟新題組比。
      await saveModelTest(db, MASTER_KEY, {
        kind: "agent",
        baseUrl,
        model: "新題組 100",
        score: 6,
        total: 6,
        metrics: { firstTokenMs: 1_000 },
        details: items(["args", "chain", "result", "structured", "error", "instruction"]),
        startedAt: 7_000,
        finishedAt: 8_000,
      });
      const keys = championKeysOf(await modelProfiles(db));
      expect(keys.has(championKeyOf(baseUrl, "agent", "新題組 100"))).toBe(true);
      expect(keys.has(championKeyOf(baseUrl, "agent", "新題組 99"))).toBe(false);
      expect(keys.has(championKeyOf(baseUrl, "agent", "舊題組滿分"))).toBe(false);

      // 綁定清單：目前題組先排，舊題組排在後面並帶著 stale 旗標。
      const choices = await bindingModelChoices(db, "agent");
      expect(choices.map((choice) => choice.model)).toEqual(["新題組 100", "新題組 99", "舊題組滿分"]);
      expect(choices[2]?.stale).toBe(true);
    } finally {
      await db.close();
    }
  });

  test("不同端點不互相比：各自只有一顆時誰都不是冠軍", async () => {    const db = await store();
    try {
      await save(db, {
        model: "A 機器上的",
        baseUrl: "http://a:1/v1",
        score: 6,
        total: 6,
        tokensPerSecond: 90,
        startedAt: 1_000,
      });
      await save(db, {
        model: "B 機器上的",
        baseUrl: "http://b:2/v1",
        score: 6,
        total: 6,
        tokensPerSecond: 10,
        startedAt: 2_000,
      });
      expect(championKeysOf(await modelProfiles(db)).size).toBe(0);

      // 「沒得比」要說得出來是哪一組、幾分：畫面標「沒得比」、助手也要答得出來
      // 「100 分為什麼沒有獎盃，因為這一台只有它一顆測過翻譯」。
      const groups = championGroupsOf(await modelProfiles(db));
      const solo = groups.get(championGroupKeyOf("http://a:1/v1", "chat", "medium"));
      expect(solo?.models).toEqual(["A 機器上的"]);
      expect(solo?.best).toEqual(["A 機器上的"]);
      expect(solo?.points).toBe(100);
    } finally {
      await db.close();
    }
  });

});

describe("綁定插槽時的模型清單標註（v2.01.13）", () => {
  test("清單上的每一行：冠軍 🏆、適合 ✅、普通 ⚠️、不適用 ⛔、沒測過只有名字", async () => {
    const db = await store();
    try {
      const baseUrl = "http://dui-ai:13305/v1";
      await saveModelTest(db, MASTER_KEY, {
        kind: "chat",
        baseUrl,
        model: "最快的",
        score: 6,
        total: 6,
        metrics: { tokensPerSecond: 90 },
        startedAt: 1_000,
      });
      await saveModelTest(db, MASTER_KEY, {
        kind: "chat",
        baseUrl,
        model: "普通的",
        score: 4,
        total: 6,
        metrics: { tokensPerSecond: 2.7 },
        startedAt: 2_000,
      });
      await saveModelTest(db, MASTER_KEY, {
        kind: "chat",
        baseUrl,
        model: "不能用的",
        score: 1,
        total: 6,
        startedAt: 3_000,
      });
      const highlights = await modelHighlights(db, { baseUrl, kind: "chat" });
      expect(modelOptionLabel("最快的", highlights.get("最快的"), "chat")).toBe(
        "🏆 最快的 · 6/6 · 90.0 tok/s",
      );
      expect(modelOptionLabel("普通的", highlights.get("普通的"), "chat")).toBe("⚠️ 普通的 · 4/6");
      expect(modelOptionLabel("不能用的", highlights.get("不能用的"), "chat")).toBe("⛔ 不能用的 · 1/6");
      // 沒測過：不標任何東西（清單一長，每行多「沒測過」三個字反而看不到重點）。
      expect(modelOptionLabel("沒測過的", highlights.get("沒測過的"), "chat")).toBe("沒測過的");
      // 只測過翻譯的模型，在 AI 插槽的清單上不算「測過」。
      await saveModelTest(db, MASTER_KEY, {
        kind: "translation",
        baseUrl,
        model: "只測過翻譯",
        score: 5,
        total: 6,
        startedAt: 4_000,
      });
      const after = await modelHighlights(db, { baseUrl, kind: "chat" });
      expect(after.has("只測過翻譯")).toBe(false);
    } finally {
      await db.close();
    }
  });

  test("速度的字：決策是「x.xs/題」、其餘是 tok/s", () => {
    expect(modelSpeedText("chat", { tokensPerSecond: 57.5, medianMs: null })).toBe("57.5 tok/s");
    expect(modelSpeedText("decision", { tokensPerSecond: null, medianMs: 1_234 })).toBe("1.2s/題");
    expect(modelSpeedText("chat", null)).toBe("");
  });

  test("插槽對到哪一種測試：ai→chat、agent→agent、embedding→embedding、systemone→decision、translation→translation、coder→code", () => {
    expect(modelTestKindOfSlot("ai")).toBe("chat");
    expect(modelTestKindOfSlot("agent")).toBe("agent");
    expect(modelTestKindOfSlot("embedding")).toBe("embedding");
    expect(modelTestKindOfSlot("systemone")).toBe("decision");
    // 翻譯插槽的模型欄也是 baseUrl＋model，挑的清單要跟「翻譯測試」同一套成績。
    expect(modelTestKindOfSlot("translation")).toBe("translation");
    // v2.11.13 起有「程式測試」（kind code）：程式碼插槽挑的是那一份成績，
    // 不是 chat 的（聊天很會、寫程式很爛的模型不該排前面）。
    expect(modelTestKindOfSlot("coder")).toBe("code");
    expect(modelTestKindOfSlot("db")).toBeNull();
    expect(modelTestKindOfSlot("marketplace")).toBeNull();
  });
});

describe("端點正規化", () => {
  test("尾斜線與主機大小寫不該把同一顆模型拆成兩顆", () => {
    expect(normalizeBaseUrl("HTTP://Dui-AI:13305/v1/")).toBe("http://dui-ai:13305/v1");
    expect(normalizeBaseUrl("  http://dui-ai:13305/v1//  ")).toBe("http://dui-ai:13305/v1");
    expect(normalizeBaseUrl("")).toBe("");
    // 解析不了的（例如只有主機名）原樣去尾斜線，不丟錯。
    expect(normalizeBaseUrl("dui-ai:13305/v1/")).toBe("dui-ai:13305/v1");
  });
});

describe("綁定時直接挑測過的模型（v2.01.18）", () => {
  const BASE = "http://dui-ai:13305/v1";

  /** 一份「這顆模型會思考、關得掉」的能力 profile（內容是那顆 Cube 自己產生的）。 */
  function profileFor(model: string, extraBody: Record<string, unknown> = {}) {
    return {
      probedAt: 1_766_000_000_000,
      forConfig: { baseUrl: BASE, model, extraBody },
      reasoning: true,
      defaultThinking: true,
      enable: true,
      disable: true,
      disableVia: ["chat_template_kwargs"],
      efforts: ["low", "medium", "high"],
      summary: ["會思考（預設就在想）", "可以關閉思考"],
      evidence: { default: { ms: 900, thinking: true, score: 120 } },
    };
  }

  test("能力 profile 跟著紀錄走：同一顆模型、同一種測試取最新的一份", async () => {
    const db = await store();
    try {
      await saveModelTest(db, MASTER_KEY, {
        kind: "chat",
        baseUrl: BASE,
        model: "A",
        score: 4,
        total: 6,
        details: { capabilityProfile: profileFor("A") },
        startedAt: 1_000,
      });
      // 舊的一輪沒有 profile（v2.01.18 之前跑的），新的有：要拿到新的那一份。
      await saveModelTest(db, MASTER_KEY, {
        kind: "chat",
        baseUrl: BASE,
        model: "A",
        score: 6,
        total: 6,
        startedAt: 3_000,
      });
      const [a] = await modelProfiles(db);
      expect(a?.capabilityProfiles.chat?.profile.forConfig).toMatchObject({ model: "A" });
      const stored = await storedCapabilityProfile(db, { baseUrl: BASE, model: "A" });
      expect(stored?.profile.forConfig).toMatchObject({ model: "A" });
      // 沒存過的模型：null（不是空物件 —— 空物件會被當成「有一份可以用的結果」）。
      expect(await storedCapabilityProfile(db, { baseUrl: BASE, model: "沒有這顆" })).toBeNull();
    } finally {
      await db.close();
    }
  });

  test("能不可以沿用：端點尾斜線不算改、額外參數沒填等於 {}、換模型就是不算", () => {
    const profile = profileFor("A") as Record<string, unknown>;
    expect(capabilityMatchesConfig(profile, { baseUrl: `${BASE}/`, model: "A" })).toBe(true);
    expect(capabilityMatchesConfig(profile, { baseUrl: BASE, model: "A", extraBody: {} })).toBe(true);
    expect(capabilityMatchesConfig(profile, { baseUrl: BASE, model: "B" })).toBe(false);
    expect(capabilityMatchesConfig(profile, { baseUrl: "http://other:1/v1", model: "A" })).toBe(false);
    // 額外請求參數不一樣就不算：那顆 Cube 也只認一模一樣的那一組。
    expect(
      capabilityMatchesConfig(profileFor("A", { reasoning_effort: "low" }), {
        baseUrl: BASE,
        model: "A",
        extraBody: { reasoning_effort: "high" },
      }),
    ).toBe(false);
    // 沒有 forConfig 的（壞資料）一律不算。
    expect(capabilityMatchesConfig({ reasoning: true }, { baseUrl: BASE, model: "A" })).toBe(false);
  });

  test("現在這一版探測才算量過：沒有四級對照表、也沒有每一級證據的舊資料要重測", () => {
    // 推理模型：新版一定會留 mapping（有分級、或至少「只認開／關」的歸法）。
    expect(isCurrentCapabilityProfile({ reasoning: true, mapping: { none: "none", medium: "on" } })).toBe(
      true,
    );
    // 非推理模型沒有四級好寫，但新版會留下每一級各自回了什麼。
    expect(isCurrentCapabilityProfile({ reasoning: false, evidence: { levels: { low: {} } } })).toBe(
      true,
    );
    // 舊版（2026-12-06 那批，Qwen4 就是）：只有 enable／disable／efforts，
    // 兩個憑據都沒有 —— 卡片畫不出對照表，也不能被記成「量過」。
    expect(
      isCurrentCapabilityProfile({
        reasoning: true,
        enable: true,
        disable: true,
        disableVia: ["reasoning_effort"],
        efforts: [],
        evidence: { default: { ms: 500, thinking: true, score: 9 } },
      }),
    ).toBe(false);
    expect(isCurrentCapabilityProfile(null)).toBe(false);
  });

  test("挑模型的清單：冠軍最前面，再照判定與速度；沒有這種測試的模型不列", async () => {
    const db = await store();
    try {
      await saveModelTest(db, MASTER_KEY, {
        kind: "chat",
        baseUrl: BASE,
        model: "慢但適合",
        score: 6,
        total: 6,
        metrics: { tokensPerSecond: 12, firstTokenMs: 12_000 },
        startedAt: 1_000,
      });
      await saveModelTest(db, MASTER_KEY, {
        kind: "chat",
        baseUrl: BASE,
        model: "冠軍",
        score: 6,
        total: 6,
        metrics: { tokensPerSecond: 90, firstTokenMs: 2_000 },
        details: { capabilityProfile: profileFor("冠軍") },
        startedAt: 2_000,
      });
      await saveModelTest(db, MASTER_KEY, {
        kind: "chat",
        baseUrl: BASE,
        model: "不適用",
        score: 1,
        total: 6,
        startedAt: 3_000,
      });
      // 只有翻譯紀錄的模型：不算「測過對話」，不該出現在 AI 插槽的清單裡。
      await saveModelTest(db, MASTER_KEY, {
        kind: "translation",
        baseUrl: BASE,
        model: "只測過翻譯",
        score: 6,
        total: 6,
        startedAt: 4_000,
      });
      const choices = await bindingModelChoices(db, "chat");
      expect(choices.map((choice) => choice.model)).toEqual(["冠軍", "慢但適合", "不適用"]);
      expect(choices[0]?.champion).toBe(true);
      // 冠軍帶著那份能力 profile（挑了它就不必再測）與那次的額外請求參數。
      expect(choices[0]?.capability?.forConfig).toMatchObject({ model: "冠軍" });
      expect(choices[0]?.extraBody).toEqual({});
      // 沒量到推理能力的那幾顆：capability 是 null（畫面要說「還是要按一次測試」）。
      expect(choices[1]?.capability).toBeNull();
      // evidence 不塞進畫面（幾 KB 的除錯資料，Cube 讀 `_capabilities` 時不看它）。
      expect(choices[0]?.capability?.evidence).toBeUndefined();
      expect(choices[0]?.capability?.reasoning).toBe(true);
    } finally {
      await db.close();
    }
  });

  test("一列一級（v2.11.8）：同一顆模型測過關與高 → 兩列，各自的分數與速度", async () => {
    const db = await store();
    try {
      // 「高」那一輪量到思考對照表（基本測試）；「關」那一輪只跑了題。
      await saveModelTest(db, MASTER_KEY, {
        kind: "chat",
        baseUrl: BASE,
        model: "Qwen4",
        reasoning: "high",
        score: 6,
        total: 6,
        metrics: { tokensPerSecond: 80 },
        details: { capabilityProfile: profileFor("Qwen4") },
        startedAt: 1_000,
      });
      await saveModelTest(db, MASTER_KEY, {
        kind: "chat",
        baseUrl: BASE,
        model: "Qwen4",
        reasoning: "none",
        score: 5,
        total: 6,
        metrics: { tokensPerSecond: 120 },
        startedAt: 2_000,
      });
      const choices = await bindingModelChoices(db, "chat");
      // 一顆模型兩級＝兩列，不是只留「預設那一級」。
      expect(choices.map((choice) => choice.reasoning).sort()).toEqual(["high", "none"]);
      const none = choices.find((choice) => choice.reasoning === "none");
      const high = choices.find((choice) => choice.reasoning === "high");
      expect(none?.tokensPerSecond).toBe(120);
      expect(high?.tokensPerSecond).toBe(80);
      expect(none?.score).toBe(5);
      expect(high?.score).toBe(6);
      // 「關」這一級自己沒量到對照表，但同一顆模型的「高」量到了：沿用那一份。
      // （forConfig 只比端點／模型／額外參數，不含思考等級。）
      expect(none?.capability?.forConfig).toMatchObject({ model: "Qwen4" });
      expect(none?.extraBody).toEqual({});
    } finally {
      await db.close();
    }
  });

  test("程式碼插槽沿用對話測試量到的思考對照表（v2.11.16：對照表是端點＋模型的屬性）", async () => {
    const db = await store();
    try {
      // 「基本測試」量到推理能力（kind chat）—— 這才是對照表的來源。
      await saveModelTest(db, MASTER_KEY, {
        kind: "chat",
        baseUrl: BASE,
        model: "Coder",
        score: 6,
        total: 6,
        details: { capabilityProfile: profileFor("Coder") },
        startedAt: 1_000,
      });
      // 「程式測試」只有成績，題組裡沒有量推理能力那一步，所以沒有自己的 profile。
      await saveModelTest(db, MASTER_KEY, {
        kind: "code",
        baseUrl: BASE,
        model: "Coder",
        score: 4,
        total: 5,
        metrics: { tokensPerSecond: 50 },
        startedAt: 2_000,
      });

      const choices = await bindingModelChoices(db, "code");
      const coder = choices.find((choice) => choice.model === "Coder");
      // 不跨種類沿用時這裡是 null，畫面會說「還沒量到對照表」—— 而同一顆模型
      // 在對話插槽明明調得動思考，使用者只能看到一個自相矛盾的畫面。
      expect(coder?.capability?.forConfig).toMatchObject({ model: "Coder" });
      expect(coder?.capability?.reasoning).toBe(true);
    } finally {
      await db.close();
    }
  });

  test("備援候選（anyKind，v2.11.17）：只測過對話的模型也列得進來，並標出成績的來源", async () => {
    const db = await store();
    try {
      await saveModelTest(db, MASTER_KEY, {
        kind: "chat",
        baseUrl: BASE,
        model: "只會聊天",
        score: 6,
        total: 6,
        startedAt: 1_000,
      });
      await saveModelTest(db, MASTER_KEY, {
        kind: "code",
        baseUrl: BASE,
        model: "會寫程式",
        score: 4,
        total: 5,
        startedAt: 2_000,
      });

      // 預設只認插槽自己的種類：程式插槽看不到「只會聊天」。
      const codeOnly = await bindingModelChoices(db, "code");
      expect(codeOnly.map((choice) => choice.model)).toEqual(["會寫程式"]);

      // anyKind（備援候選）：兩顆都在 —— 備援鏈只記名字，端點沿用主模型那一個。
      const anyKind = await bindingModelChoices(db, "code", { anyKind: true });
      expect(anyKind.map((choice) => choice.model).sort()).toEqual(["只會聊天", "會寫程式"].sort());
      expect(anyKind.find((choice) => choice.model === "只會聊天")?.evidenceKind).toBe("chat");
      expect(anyKind.find((choice) => choice.model === "會寫程式")?.evidenceKind).toBe("code");
    } finally {
      await db.close();
    }
  });
});

describe("思考等級：同一顆模型四份結果（v2.01.25）", () => {
  test("不同等級各存一列：畫像合成一份，每一級自己一份分數與思考量", async () => {
    const db = await store();
    try {
      const baseUrl = "http://dui-ai:13305/v1";
      const save = (
        reasoning: "none" | "low" | "medium" | "high",
        score: number,
        firstTokenMs: number,
        startedAt: number,
      ) =>
        saveModelTest(db, MASTER_KEY, {
          kind: "chat",
          baseUrl,
          model: "Qwen4",
          reasoning,
          score,
          total: 6,
          metrics: { firstTokenMs },
          startedAt,
          finishedAt: startedAt + 1_000,
        });
      await save("none", 3, 1_000, 1_000);
      await save("high", 6, 5_000, 2_000);
      const [profile] = await modelProfiles(db);
      expect(profile?.model).toBe("Qwen4");
      // 一份畫像、兩級結果。
      expect(profile?.levels.map((level) => level.level).sort()).toEqual(["high", "none"]);
      // 預設（卡片先看）的是最近那一輪的等級，不是固定的 medium。
      expect(profile?.defaultLevel).toBe("high");
      const none = profile?.levels.find((level) => level.level === "none");
      const high = profile?.levels.find((level) => level.level === "high");
      expect(none?.latest.chat?.score).toBe(3);
      expect(high?.latest.chat?.score).toBe(6);
      // 上層摘要仍是最新一輪（給不在乎等級的地方用）。
      expect(profile?.latest.chat?.score).toBe(6);
    } finally {
      await db.close();
    }
  });

  test("冠軍只在同一級之間比：關的 100 分不會贏過高的 99 分", async () => {
    const db = await store();
    try {
      const baseUrl = "http://dui-ai:13305/v1";
      const save = (model: string, reasoning: "none" | "high", score: number, startedAt: number) =>
        saveModelTest(db, MASTER_KEY, {
          kind: "chat",
          baseUrl,
          model,
          reasoning,
          score,
          total: 6,
          metrics: { firstTokenMs: 2_000 },
          startedAt,
          finishedAt: startedAt + 1_000,
        });
      await save("關掉的滿分", "none", 6, 1_000);
      await save("關掉的 5 分", "none", 5, 2_000);
      await save("高的一顆", "high", 6, 3_000);
      const keys = championKeysOf(await modelProfiles(db));
      // 關這一級有兩顆：滿分那顆是冠軍。
      expect(keys.has(championKeyOf(baseUrl, "chat", "關掉的滿分", "none"))).toBe(true);
      // 高只有一顆：沒有比較對象，不發冠軍（也不能拿關的分數來充數）。
      expect(keys.has(championKeyOf(baseUrl, "chat", "高的一顆", "high"))).toBe(false);
      // 關的冠軍不會被誤記成「高」的冠軍。
      expect(keys.has(championKeyOf(baseUrl, "chat", "關掉的滿分", "high"))).toBe(false);
    } finally {
      await db.close();
    }
  });

  test("舊紀錄沒有思考等級：照 medium 算（不是變成第五級或消失）", async () => {
    const db = await store();
    try {
      // 直接寫一列沒有 reasoning 的紀錄（模擬 2.01.24 之前）。
      await db.run(
        `INSERT INTO model_tests (id, kind, base_url, model, score, total, verdict, started_at, finished_at)
         VALUES ('mt_old_1', 'chat', 'http://dui-ai:13305/v1', '舊模型', 6, 6, 'good', 1000, 2000)`,
      );
      const [profile] = await modelProfiles(db);
      expect(profile?.levels.map((level) => level.level)).toEqual(["medium"]);
      expect(profile?.defaultLevel).toBe("medium");
    } finally {
      await db.close();
    }
  });
});
