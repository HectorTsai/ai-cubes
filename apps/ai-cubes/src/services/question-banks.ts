/**
 * 題庫：**內建題目的目錄** ＋ **使用者自己出的題目**。
 *
 * ## 為什麼內建題庫不進資料庫
 *
 * `chat`／`agent`／`translation` 三本題庫的每一題都帶著一段判定程式（真的跑
 * 程式、比工具呼叫、解析 SVG、算數字）。那不是一個欄位放得下的東西，所以它們
 * 留在程式裡，這一層只把它們**整理成畫面要的清單**（題幹、難度、語言、能力）。
 *
 * 使用者自己出的題目相反：題幹、難度、語言、能力標籤與「怎麼算對」全部是資料
 * （`questions` 表）。出題不需要改程式 —— 這是「題庫可以慢慢長」的前提。
 *
 * ## 「怎麼算對」是資料，不是程式
 *
 * `expect_json` 是 `{"type":"…","params":{…}}`。型別清單
 * （{@link EXPECT_TYPE_SPECS}）同時是**畫面的說明**與**存檔時的驗證**；等深度
 * 測試接上跑測流程，評分器也讀同一份清單。一份定義、三個地方用，才不會出現
 * 「頁面收得進去、跑測看不懂」的題目。
 *
 * 現在只驗形狀、**還沒有真的跑**：自訂題目不會被 `/model-tests` 的固定題組
 * 使用。這點在頁面上要講清楚，不能讓使用者以為加了題目就會影響分數。
 *
 * ## 難度與語言
 *
 * 難度只有三級（易／中／難），是給畫面的標籤，**不影響任何門檻**。語言用
 * BCP-47（`zh-Hant`、`en`、`ja`…）：翻譯題的「語言」記的是**題目原文**的語言，
 * 不是譯文 —— 之後要挑「同一個語言對」的題目時，才不會把方向搞反。
 *
 * @module
 */

import type { PlatformStore } from "@aicubes/kernel";
import { newId } from "@aicubes/shared";
import { AI_AGENT_QUESTIONS } from "./ai-agent-quality";
import { AI_QUALITY_QUESTIONS } from "./ai-quality";
import type { AiQualityQuestion } from "./ai-quality";
import { AI_TRANSLATION_QUESTIONS } from "./ai-translation-quality";
import { MODEL_CAPABILITIES } from "./model-capabilities";

/** 難度三級。畫面標籤是「易／中／難」。 */
export const QUESTION_DIFFICULTIES = ["easy", "medium", "hard"] as const;

export type QuestionDifficulty = (typeof QUESTION_DIFFICULTIES)[number];

export const QUESTION_DIFFICULTY_LABELS: Record<QuestionDifficulty, string> = {
  easy: "易",
  medium: "中",
  hard: "難",
};

/** 題庫餵給哪一種測試（`other`＝還沒有對應的測試）。 */
export const QUESTION_BANK_KINDS = ["chat", "agent", "translation", "other"] as const;

export type QuestionBankKind = (typeof QUESTION_BANK_KINDS)[number];

export const QUESTION_BANK_KIND_LABELS: Record<QuestionBankKind, string> = {
  chat: "對話",
  agent: "代理",
  translation: "翻譯",
  other: "其他",
};

/** 題目來源：內建的（程式裡、唯讀）或自訂的（資料庫）。 */
export type QuestionSource = "builtin" | "user";

/**
 * 「怎麼算對」的型別清單。
 *
 * `example` 是**完整的 JSON 字串**：頁面直接貼給使用者抄，不另外維護一份範例。
 * `params` 的形狀由 {@link parseExpect} 逐型別檢查 —— 只驗「這個型別一定有
 * 它需要的東西」，不驗語意（那是跑測的事）。
 */
export const EXPECT_TYPE_SPECS = {
  reference: {
    label: "參考答案",
    hint: "還沒有自動評分：只記錄標準答案，之後由評分器或人來對。",
    example: '{"type":"reference","params":{"answer":"594"}}',
  },
  exact: {
    label: "完全相符",
    hint: "去掉空白、標點與大小寫後逐字比較。",
    example: '{"type":"exact","params":{"expected":"hello world"}}',
  },
  contains_all: {
    label: "包含全部關鍵詞",
    hint: "答案必須同時出現這些字（翻譯題最常用）。",
    example: '{"type":"contains_all","params":{"keywords":["會議","9:30"]}}',
  },
  contains_any: {
    label: "包含任一個關鍵詞",
    hint: "出現其中一個就算過（例如「玉山」或「A」）。",
    example: '{"type":"contains_any","params":{"keywords":["玉山","A"]}}',
  },
  excludes: {
    label: "不得出現",
    hint: "出現任何一個就不算過（例如客套話）。",
    example: '{"type":"excludes","params":{"keywords":["希望對你有幫助","請參考"]}}',
  },
  regex: {
    label: "正規表達式",
    hint: "答案要符合這個 pattern（JavaScript 語法）。",
    example: '{"type":"regex","params":{"pattern":"^\\\\s*\\\\d+\\\\s*$"}}',
  },
  numeric: {
    label: "數字",
    hint: "答案裡要有這個數字；可給容差（預設 0）。",
    example: '{"type":"numeric","params":{"expected":594,"tolerance":0}}',
  },
  json: {
    label: "JSON 欄位",
    hint: "答案要能 parse 成 JSON，而且指定欄位等於指定值。",
    example: '{"type":"json","params":{"fields":{"name":"小明","age":12}}}',
  },
  tool_calls: {
    label: "工具呼叫",
    hint: "要呼叫指定工具，參數也要對；`ordered` 決定要不要照順序。",
    example:
      '{"type":"tool_calls","params":{"calls":[{"name":"get_time","args":{"timezone":"Asia/Taipei"}}],"ordered":true}}',
  },
  language: {
    label: "語言",
    hint: "輸出的文字系統要對（例如 zh→en 不該殘留中文、zh→ja 要有假名）。",
    example: '{"type":"language","params":{"script":"latin"}}',
  },
  code_run: {
    label: "執行程式",
    hint: "把答案當程式碼跑測試案例（在沙箱裡，不會碰平台）。",
    example:
      '{"type":"code_run","params":{"entry":"reverseWords","tests":[{"args":["a b c"],"expect":"c b a"}]}}',
  },
  svg: {
    label: "SVG 結構",
    hint: "解析 SVG，檢查元素數量、座標或 viewBox。",
    example: '{"type":"svg","params":{"points":4,"viewBox":"0 0 200 200"}}',
  },
} as const;

export type ExpectType = keyof typeof EXPECT_TYPE_SPECS;

export const EXPECT_TYPES = Object.keys(EXPECT_TYPE_SPECS) as ExpectType[];

/** 存進 `expect_json` 的形狀。 */
export interface ExpectSpec {
  type: ExpectType;
  params: Record<string, unknown>;
}

/**
 * 語言的建議清單（BCP-47）。**只是 datalist**：可以自己填別的值。
 *
 * 這裡不求「Google 翻譯全部語言」，只放常見的；表單是自由輸入，之後要把
 * Tier A／B／C 的正式清單補進來時，不必動 DB 或驗證。
 */
export const QUESTION_LANGUAGE_SUGGESTIONS: readonly { code: string; label: string }[] = [
  { code: "zh-Hant", label: "繁體中文" },
  { code: "zh-Hans", label: "簡體中文" },
  { code: "en", label: "英文" },
  { code: "ja", label: "日文" },
  { code: "ko", label: "韓文" },
  { code: "vi", label: "越南文" },
  { code: "th", label: "泰文" },
  { code: "id", label: "印尼文" },
  { code: "ms", label: "馬來文" },
  { code: "tl", label: "菲律賓文" },
  { code: "hi", label: "印地文" },
  { code: "bn", label: "孟加拉文" },
  { code: "ta", label: "坦米爾文" },
  { code: "te", label: "泰盧固文" },
  { code: "mr", label: "馬拉地文" },
  { code: "gu", label: "古吉拉特文" },
  { code: "pa", label: "旁遮普文" },
  { code: "ur", label: "烏爾都文" },
  { code: "ar", label: "阿拉伯文" },
  { code: "fa", label: "波斯文" },
  { code: "he", label: "希伯來文" },
  { code: "tr", label: "土耳其文" },
  { code: "ru", label: "俄文" },
  { code: "uk", label: "烏克蘭文" },
  { code: "pl", label: "波蘭文" },
  { code: "cs", label: "捷克文" },
  { code: "sk", label: "斯洛伐克文" },
  { code: "hu", label: "匈牙利文" },
  { code: "ro", label: "羅馬尼亞文" },
  { code: "bg", label: "保加利亞文" },
  { code: "el", label: "希臘文" },
  { code: "de", label: "德文" },
  { code: "fr", label: "法文" },
  { code: "es", label: "西班牙文" },
  { code: "pt", label: "葡萄牙文" },
  { code: "it", label: "義大利文" },
  { code: "nl", label: "荷蘭文" },
  { code: "sv", label: "瑞典文" },
  { code: "da", label: "丹麥文" },
  { code: "no", label: "挪威文" },
  { code: "fi", label: "芬蘭文" },
  { code: "et", label: "愛沙尼亞文" },
  { code: "lv", label: "拉脫維亞文" },
  { code: "lt", label: "立陶宛文" },
  { code: "sl", label: "斯洛維尼亞文" },
  { code: "hr", label: "克羅埃西亞文" },
  { code: "sr", label: "塞爾維亞文" },
  { code: "sw", label: "史瓦希里文" },
  { code: "af", label: "南非荷蘭文" },
  { code: "am", label: "阿姆哈拉文" },
  { code: "ne", label: "尼泊爾文" },
  { code: "si", label: "僧伽羅文" },
  { code: "km", label: "高棉文" },
  { code: "lo", label: "寮文" },
  { code: "my", label: "緬甸文" },
  { code: "ka", label: "喬治亞文" },
  { code: "hy", label: "亞美尼亞文" },
  { code: "az", label: "亞塞拜然文" },
  { code: "kk", label: "哈薩克文" },
  { code: "uz", label: "烏茲別克文" },
  { code: "mn", label: "蒙古文" },
];

/** 能力標籤的候選：直接用模型畫像那一份目錄，兩邊講同一組 id。 */
export const QUESTION_CAPABILITY_CHOICES = MODEL_CAPABILITIES.map((spec) => ({
  id: spec.id,
  label: spec.label,
}));

/** 內建題庫的識別碼（＝`questions.bank_id` 可能填的值）。 */
export const BUILTIN_BANK_KEYS = ["chat", "agent", "translation"] as const;

export type BuiltinBankKey = (typeof BUILTIN_BANK_KEYS)[number];

export interface BuiltinBankSpec {
  key: BuiltinBankKey;
  name: string;
  description: string;
  kind: QuestionBankKind;
}

/**
 * 三本內建題庫。名稱與說明是給人看的；題目本身在各自的服務裡。
 *
 * 加一本內建題庫＝這裡多一列 ＋ 下面的 {@link BUILTIN_QUESTIONS} 多一份
 * ＋ 題目自己的陣列。**這不是「慢慢加題」的路**：要加題請用頁面上的自訂題庫。
 */
export const BUILTIN_BANKS: readonly BuiltinBankSpec[] = [
  {
    key: "chat",
    name: "對話品質題庫",
    description:
      "對話與推理：多步算術、邏輯、指令、JSON、常識、工具選擇、質數、乘法、寫程式、畫圖、看圖（11 題，全部由程式評分）。",
    kind: "chat",
  },
  {
    key: "agent",
    name: "代理題庫",
    description:
      "代理真正要做的事：工具參數、多步串接、讀工具結果、結構化輸出、錯誤恢復、指令格式、過濾與彙總、換工具（8 題，全部由程式評分）。",
    kind: "agent",
  },
  {
    key: "translation",
    name: "翻譯題庫",
    description:
      "中英日互譯、數字與代號保留、只輸出譯文不廢話（6 題，全部由程式評分）。",
    kind: "translation",
  },
];

/**
 * 內建題目的難度／語言／能力標籤。
 *
 * 為什麼要另外一張表：題目本身的型別（{@link AiQualityQuestion}）只管「怎麼
 * 問、怎麼判」，沒有難度這種給人看的欄位。這一張表讓畫面能標「易／中／難」，
 * 又不必改題目定義。**漏掉一題不會壞**（預設中／zh-Hant／未分類），但
 * `question-banks.test.ts` 會把「每一題都有標籤」釘住。
 */
const BUILTIN_QUESTION_META: Record<
  string,
  { difficulty: QuestionDifficulty; language: string; capability: string }
> = {
  // chat：基礎 6 題 ＋ 深入 5 題
  math: { difficulty: "medium", language: "zh-Hant", capability: "math" },
  logic: { difficulty: "easy", language: "zh-Hant", capability: "logic" },
  instruction: { difficulty: "easy", language: "zh-Hant", capability: "instruction" },
  format: { difficulty: "easy", language: "zh-Hant", capability: "format" },
  knowledge: { difficulty: "easy", language: "zh-Hant", capability: "knowledge" },
  tool: { difficulty: "medium", language: "zh-Hant", capability: "tools" },
  prime: { difficulty: "medium", language: "zh-Hant", capability: "math" },
  multiply: { difficulty: "medium", language: "zh-Hant", capability: "math" },
  code: { difficulty: "hard", language: "zh-Hant", capability: "code" },
  svg: { difficulty: "hard", language: "zh-Hant", capability: "draw" },
  vision: { difficulty: "medium", language: "zh-Hant", capability: "vision" },
  // agent：基礎 4 題 ＋ 深入 4 題
  "agent-tool-args": { difficulty: "medium", language: "zh-Hant", capability: "tools" },
  "agent-tool-chain": { difficulty: "hard", language: "zh-Hant", capability: "tools" },
  "agent-tool-result": { difficulty: "medium", language: "zh-Hant", capability: "tools" },
  "agent-structured": { difficulty: "easy", language: "zh-Hant", capability: "format" },
  "agent-tool-error": { difficulty: "hard", language: "zh-Hant", capability: "tools" },
  "agent-instruction": { difficulty: "easy", language: "zh-Hant", capability: "instruction" },
  "agent-tool-filter": { difficulty: "hard", language: "zh-Hant", capability: "tools" },
  "agent-tool-switch": { difficulty: "hard", language: "zh-Hant", capability: "tools" },
  // translation：語言＝題目原文的語言
  "translate-zh-en-basic": { difficulty: "easy", language: "zh-Hant", capability: "translation" },
  "translate-en-zh-number": { difficulty: "easy", language: "en", capability: "translation" },
  "translate-zh-ja": { difficulty: "medium", language: "zh-Hant", capability: "translation" },
  "translate-ja-zh": { difficulty: "medium", language: "ja", capability: "translation" },
  "translate-zh-en-ids": { difficulty: "hard", language: "zh-Hant", capability: "translation" },
  "translate-en-zh-tech": { difficulty: "medium", language: "en", capability: "translation" },
};

/** 內建題目（照題庫分組）。 */
const BUILTIN_QUESTIONS: Record<BuiltinBankKey, readonly AiQualityQuestion[]> = {
  chat: AI_QUALITY_QUESTIONS,
  agent: AI_AGENT_QUESTIONS,
  translation: AI_TRANSLATION_QUESTIONS,
};

/** 一道題目在畫面上的樣子（內建與自訂共用）。 */
export interface QuestionView {
  id: string;
  bankId: string;
  /** 一句話標題：內建題目有 `label`；自訂題目取題幹第一行。 */
  label: string;
  /** 完整題幹（滑鼠移過去時看）。 */
  prompt: string;
  difficulty: QuestionDifficulty;
  language: string;
  /** 能力 id（{@link QUESTION_CAPABILITY_CHOICES}）；空字串＝未分類。 */
  capability: string;
  source: QuestionSource;
  enabled: boolean;
  /** 判定方式的一句話（內建＝「程式判定」、自訂＝型別名稱）。 */
  expectLabel: string;
  /** 自訂題目的原始判定 JSON（編輯時放回表單）；內建題目是空字串。 */
  expectJson: string;
  note: string;
  updatedAt: number;
}

/** 一本題庫在畫面上的樣子。 */
export interface QuestionBankView {
  id: string;
  name: string;
  description: string;
  kind: QuestionBankKind;
  builtin: boolean;
  questions: QuestionView[];
}

/** 一列自訂題目（資料庫的原始形狀）。 */
interface QuestionRow {
  id: string;
  bank_id: string;
  difficulty: string;
  language: string;
  capability: string;
  prompt: string;
  expect_json: string;
  note: string;
  enabled: number;
  created_at: number;
  updated_at: number;
}

/** 一本自訂題庫（資料庫的原始形狀）。 */
interface BankRow {
  id: string;
  name: string;
  description: string;
  kind: string;
  created_at: number;
  updated_at: number;
}

function asDifficulty(value: string): QuestionDifficulty {
  return (QUESTION_DIFFICULTIES as readonly string[]).includes(value)
    ? (value as QuestionDifficulty)
    : "medium";
}

function asKind(value: string): QuestionBankKind {
  return (QUESTION_BANK_KINDS as readonly string[]).includes(value)
    ? (value as QuestionBankKind)
    : "other";
}

/** 題幹的第一行（給清單用；太長就截掉）。 */
export function titleOfPrompt(prompt: string): string {
  const firstLine = prompt.split(/\r?\n/, 1)[0]?.trim() ?? "";
  const text = firstLine || prompt.trim();
  return text.length > 60 ? `${text.slice(0, 58)}…` : text;
}

/** 內建題目的題幹：第一則 `user` 訊息。 */
function builtinPrompt(question: AiQualityQuestion): string {
  const message = question.messages.find((item) => item.role === "user");
  return message?.content ?? "";
}

/** 內建題目的能力標籤（找不到就未分類）。 */
function builtinMeta(question: AiQualityQuestion): {
  difficulty: QuestionDifficulty;
  language: string;
  capability: string;
} {
  return (
    BUILTIN_QUESTION_META[question.id] ?? {
      difficulty: "medium",
      language: "zh-Hant",
      capability: "",
    }
  );
}

/** 內建題目 → 畫面用的題目。 */
function builtinView(bank: BuiltinBankKey, question: AiQualityQuestion): QuestionView {
  const meta = builtinMeta(question);
  return {
    id: question.id,
    bankId: bank,
    label: question.label,
    prompt: builtinPrompt(question),
    difficulty: meta.difficulty,
    language: meta.language,
    capability: meta.capability,
    source: "builtin",
    enabled: true,
    expectLabel: "程式判定",
    expectJson: "",
    note: question.hint,
    updatedAt: 0,
  };
}

/** 自訂題目 → 畫面用的題目（壞掉的 `expect_json` 只讓判定標籤變「壞掉的設定」）。 */
function customView(row: QuestionRow): QuestionView {
  let label = "自訂判定";
  try {
    const spec = JSON.parse(row.expect_json) as ExpectSpec;
    if (spec && typeof spec.type === "string" && spec.type in EXPECT_TYPE_SPECS) {
      label = EXPECT_TYPE_SPECS[spec.type as ExpectType].label;
    } else {
      label = "壞掉的判定設定";
    }
  } catch {
    label = "壞掉的判定設定";
  }
  return {
    id: row.id,
    bankId: row.bank_id,
    label: titleOfPrompt(row.prompt),
    prompt: row.prompt,
    difficulty: asDifficulty(row.difficulty),
    language: row.language,
    capability: row.capability,
    source: "user",
    enabled: row.enabled !== 0,
    expectLabel: label,
    expectJson: row.expect_json,
    note: row.note,
    updatedAt: row.updated_at,
  };
}

/** 一本自訂題庫 → 畫面用的題庫。 */
function customBankView(row: BankRow, questions: QuestionView[]): QuestionBankView {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    kind: asKind(row.kind),
    builtin: false,
    questions,
  };
}

/**
 * 全部題庫：三本內建（程式）＋ 自訂（資料庫），內建排在前面。
 *
 * 內建題庫**沒有資料庫那一列**，所以「題庫存不存在」有兩種答案；把合併集中在
 * 這一支，路由與畫面都不必自己判斷兩次。
 */
export async function listQuestionBanks(store: PlatformStore): Promise<QuestionBankView[]> {
  const banks: QuestionBankView[] = BUILTIN_BANKS.map((bank) => ({
    id: bank.key,
    name: bank.name,
    description: bank.description,
    kind: bank.kind,
    builtin: true,
    questions: BUILTIN_QUESTIONS[bank.key].map((question) => builtinView(bank.key, question)),
  }));

  const bankRows = await store.all<BankRow>(
    "SELECT id, name, description, kind, created_at, updated_at FROM question_banks ORDER BY created_at ASC, id ASC",
  );
  const questionRows = await store.all<QuestionRow>(
    "SELECT id, bank_id, difficulty, language, capability, prompt, expect_json, note, enabled, created_at, updated_at FROM questions ORDER BY updated_at DESC, id ASC",
  );
  const byBank = new Map<string, QuestionView[]>();
  for (const row of questionRows) {
    const list = byBank.get(row.bank_id) ?? [];
    list.push(customView(row));
    byBank.set(row.bank_id, list);
  }

  // 自訂題目也可以掛在內建題庫底下：合併進那個題庫，順序是「內建先、自訂後」。
  for (const bank of banks) {
    const extra = byBank.get(bank.id);
    if (extra && extra.length > 0) bank.questions = [...bank.questions, ...extra];
  }

  for (const row of bankRows) {
    banks.push(customBankView(row, byBank.get(row.id) ?? []));
  }
  return banks;
}

/** 找一道**自訂**題目（內建題目不在 DB，回 `null`）。 */
export async function findCustomQuestion(
  store: PlatformStore,
  id: string,
): Promise<QuestionView | null> {
  const row = await store.get<QuestionRow>(
    "SELECT id, bank_id, difficulty, language, capability, prompt, expect_json, note, enabled, created_at, updated_at FROM questions WHERE id = ?",
    id,
  );
  return row ? customView(row) : null;
}

/** 題庫是否存在（內建 key 或資料庫那一列）。 */
export async function questionBankExists(
  store: PlatformStore,
  id: string,
): Promise<boolean> {
  if ((BUILTIN_BANK_KEYS as readonly string[]).includes(id)) return true;
  const row = await store.get<{ id: string }>("SELECT id FROM question_banks WHERE id = ?", id);
  return Boolean(row);
}

/** 出題表單送進來的原始值（未驗證）。 */
export interface QuestionFormValues {
  id: string;
  bankId: string;
  difficulty: string;
  language: string;
  capability: string;
  prompt: string;
  expectJson: string;
  note: string;
}

/** 從 `parseBody()` 的結果取表單值。 */
export function questionFormValues(
  body: Record<string, string | File>,
): QuestionFormValues {
  const text = (key: string): string =>
    typeof body[key] === "string" ? (body[key] as string).trim() : "";
  return {
    id: text("id"),
    bankId: text("bankId"),
    difficulty: text("difficulty") || "medium",
    language: text("language") || "zh-Hant",
    capability: text("capability"),
    prompt: text("prompt"),
    expectJson: text("expectJson"),
    note: text("note"),
  };
}

/** 驗證過的題目輸入。 */
export interface QuestionInput {
  id: string;
  bankId: string;
  difficulty: QuestionDifficulty;
  language: string;
  capability: string;
  prompt: string;
  expect: ExpectSpec;
  note: string;
}

/** 驗證結果：`ok: false` 時的 `error` 直接畫在表單上方。 */
export type QuestionParseResult =
  | { ok: true; input: QuestionInput }
  | { ok: false; error: string };

/**
 * 解析並驗證 `expect_json`。
 *
 * 只驗「這個型別需要的欄位在不在、型別對不對」。例如 `numeric` 一定要有
 * `expected` 數字；`contains_all` 一定要有非空的 `keywords` 陣列。**不驗語意**
 * （答案對不對是跑測的事），但錯誤訊息要講清楚缺什麼，否則使用者只知道「存不
 * 進去」。
 */
export function parseExpect(raw: string): { ok: true; spec: ExpectSpec } | { ok: false; error: string } {
  const text = raw.trim();
  if (!text) return { ok: false, error: "請填判定方式（JSON），例如 " + EXPECT_TYPE_SPECS.reference.example };
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { ok: false, error: "判定方式不是合法的 JSON" };
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { ok: false, error: "判定方式必須是 JSON 物件：{\"type\":\"…\",\"params\":{…}}" };
  }
  const record = value as Record<string, unknown>;
  const type = String(record.type ?? "");
  if (!EXPECT_TYPES.includes(type as ExpectType)) {
    return {
      ok: false,
      error: `不認識的判定型別「${type || "(空)"}」；可用：${EXPECT_TYPES.join("、")}`,
    };
  }
  const params = record.params;
  if (!params || typeof params !== "object" || Array.isArray(params)) {
    return { ok: false, error: "判定方式缺少 params 物件" };
  }
  const p = params as Record<string, unknown>;
  const fail = (message: string): { ok: false; error: string } => ({ ok: false, error: message });
  const isNonEmptyString = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";
  const keywordList = (key: string): string[] | null => {
    const list = p[key];
    if (!Array.isArray(list) || list.length === 0) return null;
    const cleaned = list.filter(isNonEmptyString).map((item) => item.trim());
    return cleaned.length === list.length ? cleaned : null;
  };

  switch (type as ExpectType) {
    case "reference": {
      if (!isNonEmptyString(p.answer)) return fail("reference 需要 params.answer（參考答案）");
      break;
    }
    case "exact": {
      if (!isNonEmptyString(p.expected)) return fail("exact 需要 params.expected（要完全相符的文字）");
      break;
    }
    case "contains_all":
    case "contains_any": {
      if (!keywordList("keywords")) return fail(`${type} 需要 params.keywords（非空的字串陣列）`);
      break;
    }
    case "excludes": {
      if (!keywordList("keywords")) return fail("excludes 需要 params.keywords（非空的字串陣列）");
      break;
    }
    case "regex": {
      if (!isNonEmptyString(p.pattern)) return fail("regex 需要 params.pattern（正規表達式字串）");
      try {
        new RegExp(p.pattern);
      } catch {
        return fail("regex 的 pattern 不是合法的 JavaScript 正規表達式");
      }
      break;
    }
    case "numeric": {
      if (typeof p.expected !== "number" || !Number.isFinite(p.expected)) {
        return fail("numeric 需要 params.expected（數字）");
      }
      if (p.tolerance !== undefined && (typeof p.tolerance !== "number" || !Number.isFinite(p.tolerance) || p.tolerance < 0)) {
        return fail("numeric 的 params.tolerance 必須是非負數");
      }
      break;
    }
    case "json": {
      const fields = p.fields;
      if (!fields || typeof fields !== "object" || Array.isArray(fields) || Object.keys(fields).length === 0) {
        return fail("json 需要 params.fields（物件：欄位 → 期望值）");
      }
      break;
    }
    case "tool_calls": {
      const calls = p.calls;
      if (!Array.isArray(calls) || calls.length === 0) return fail("tool_calls 需要 params.calls（非空陣列）");
      for (const call of calls) {
        if (!call || typeof call !== "object" || Array.isArray(call)) return fail("tool_calls 的每一個 call 都要是物件");
        const row = call as Record<string, unknown>;
        if (!isNonEmptyString(row.name)) return fail("tool_calls 的每一個 call 都要有 name");
        if (row.args !== undefined && (row.args === null || typeof row.args !== "object" || Array.isArray(row.args))) {
          return fail("tool_calls 的 args 要是物件");
        }
      }
      if (p.ordered !== undefined && typeof p.ordered !== "boolean") return fail("tool_calls 的 params.ordered 必須是 true／false");
      break;
    }
    case "language": {
      if (!isNonEmptyString(p.script)) return fail("language 需要 params.script（例如 latin／han／kana）");
      break;
    }
    case "code_run": {
      if (!isNonEmptyString(p.entry)) return fail("code_run 需要 params.entry（函式名稱）");
      const tests = p.tests;
      if (!Array.isArray(tests) || tests.length === 0) return fail("code_run 需要 params.tests（非空陣列）");
      for (const test of tests) {
        if (!test || typeof test !== "object" || Array.isArray(test)) return fail("code_run 的每一個 test 都要是物件");
        const row = test as Record<string, unknown>;
        if (!Array.isArray(row.args)) return fail("code_run 的每一個 test 都要有 args 陣列");
        if (!("expect" in row)) return fail("code_run 的每一個 test 都要有 expect");
      }
      break;
    }
    case "svg": {
      if (Object.keys(p).length === 0) return fail("svg 需要至少一個參數（例如 points 或 viewBox）");
      break;
    }
  }
  return { ok: true, spec: { type: type as ExpectType, params: p } };
}

/**
 * 驗證整份題目輸入（不含「題庫存不存在」那個非同步檢查）。
 *
 * 題庫存在與否由路由先查（它本來就要查 DB），這裡只做純字串／JSON 的驗證
 * —— 讓這支可以單獨測試，錯誤訊息也不會因為順序不同而漂移。
 */
export function parseQuestionInput(values: QuestionFormValues): QuestionParseResult {
  if (!values.bankId) return { ok: false, error: "請選一個題庫" };
  const difficulty = values.difficulty as QuestionDifficulty;
  if (!QUESTION_DIFFICULTIES.includes(difficulty)) {
    return { ok: false, error: "難度只能是 easy／medium／hard" };
  }
  if (!/^[A-Za-z0-9-]{2,16}$/.test(values.language)) {
    return { ok: false, error: "語言要用 BCP-47 代碼（例如 zh-Hant、en、ja），2–16 個英數字或減號" };
  }
  const capability = values.capability;
  if (capability && !QUESTION_CAPABILITY_CHOICES.some((choice) => choice.id === capability)) {
    return { ok: false, error: `不認識的能力標籤「${capability}」` };
  }
  const prompt = values.prompt.trim();
  if (prompt.length === 0) return { ok: false, error: "題目不能是空的" };
  if (prompt.length > 2000) return { ok: false, error: "題目太長（上限 2000 字）" };
  if (values.note.length > 500) return { ok: false, error: "備註太長（上限 500 字）" };
  const expect = parseExpect(values.expectJson);
  if (!expect.ok) return { ok: false, error: expect.error };
  return {
    ok: true,
    input: {
      id: values.id,
      bankId: values.bankId,
      difficulty,
      language: values.language,
      capability,
      prompt,
      expect: expect.spec,
      note: values.note,
    },
  };
}

/** 新增一道自訂題目；回傳新 id。 */
export async function createQuestion(
  store: PlatformStore,
  input: QuestionInput,
  actorId: string,
): Promise<string> {
  const id = newId("q");
  const now = Date.now();
  await store.run(
    `INSERT INTO questions (id, bank_id, difficulty, language, capability, prompt, expect_json, note, enabled, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
    id,
    input.bankId,
    input.difficulty,
    input.language,
    input.capability,
    input.prompt,
    JSON.stringify(input.expect),
    input.note,
    actorId,
    now,
    now,
  );
  return id;
}

/** 更新一道自訂題目；`false`＝找不到那一列。 */
export async function updateQuestion(
  store: PlatformStore,
  id: string,
  input: QuestionInput,
): Promise<boolean> {
  const existing = await store.get<{ id: string }>("SELECT id FROM questions WHERE id = ?", id);
  if (!existing) return false;
  await store.run(
    `UPDATE questions SET bank_id = ?, difficulty = ?, language = ?, capability = ?, prompt = ?, expect_json = ?, note = ?, updated_at = ? WHERE id = ?`,
    input.bankId,
    input.difficulty,
    input.language,
    input.capability,
    input.prompt,
    JSON.stringify(input.expect),
    input.note,
    Date.now(),
    id,
  );
  return true;
}

/** 刪除一道自訂題目；`false`＝找不到那一列。 */
export async function deleteQuestion(store: PlatformStore, id: string): Promise<boolean> {
  const existing = await store.get<{ id: string }>("SELECT id FROM questions WHERE id = ?", id);
  if (!existing) return false;
  await store.run("DELETE FROM questions WHERE id = ?", id);
  return true;
}

/** 啟用／停用一道自訂題目；`false`＝找不到那一列。 */
export async function setQuestionEnabled(
  store: PlatformStore,
  id: string,
  enabled: boolean,
): Promise<boolean> {
  const existing = await store.get<{ id: string }>("SELECT id FROM questions WHERE id = ?", id);
  if (!existing) return false;
  await store.run(
    "UPDATE questions SET enabled = ?, updated_at = ? WHERE id = ?",
    enabled ? 1 : 0,
    Date.now(),
    id,
  );
  return true;
}

/** 新增一本自訂題庫；回傳新 id。 */
export async function createBank(
  store: PlatformStore,
  input: { name: string; description: string; kind: QuestionBankKind },
): Promise<string> {
  const id = newId("qb");
  const now = Date.now();
  await store.run(
    "INSERT INTO question_banks (id, name, description, kind, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
    id,
    input.name,
    input.description,
    input.kind,
    now,
    now,
  );
  return id;
}

/**
 * 刪除一本自訂題庫（連同它底下的題目）。
 *
 * 內建題庫不能刪；自訂題庫底下的題目一次刪掉 —— 留著孤兒題目只會被下一本同 id
 * 的題庫撿走，那比一起刪更難解釋。回傳刪掉的題目數；`null`＝找不到或不能刪。
 */
export async function deleteBank(store: PlatformStore, id: string): Promise<number | null> {
  if ((BUILTIN_BANK_KEYS as readonly string[]).includes(id)) return null;
  const row = await store.get<{ id: string }>("SELECT id FROM question_banks WHERE id = ?", id);
  if (!row) return null;
  const count = await store.get<{ n: number }>(
    "SELECT COUNT(*) AS n FROM questions WHERE bank_id = ?",
    id,
  );
  await store.transaction(async (tx) => {
    await tx.run("DELETE FROM questions WHERE bank_id = ?", id);
    await tx.run("DELETE FROM question_banks WHERE id = ?", id);
  });
  return count?.n ?? 0;
}

/** 新增自訂題庫表單的驗證。 */
export function parseBankInput(input: {
  name: string;
  description: string;
  kind: string;
}): { ok: true; value: { name: string; description: string; kind: QuestionBankKind } } | { ok: false; error: string } {
  const name = input.name.trim();
  if (name.length === 0) return { ok: false, error: "題庫名稱不能是空的" };
  if (name.length > 120) return { ok: false, error: "題庫名稱太長（上限 120 字）" };
  const description = input.description.trim();
  if (description.length > 500) return { ok: false, error: "題庫說明太長（上限 500 字）" };
  const kind = asKind(input.kind);
  if (input.kind && !QUESTION_BANK_KINDS.includes(input.kind as QuestionBankKind)) {
    return { ok: false, error: `不認識的題庫種類「${input.kind}」` };
  }
  return { ok: true, value: { name, description, kind } };
}

/** 題庫的數量統計（給畫面標「共 N 題／易 n 中 n 難 n」）。 */
export function bankCounts(bank: QuestionBankView): {
  total: number;
  easy: number;
  medium: number;
  hard: number;
  enabled: number;
} {
  const counts = { total: bank.questions.length, easy: 0, medium: 0, hard: 0, enabled: 0 };
  for (const question of bank.questions) {
    counts[question.difficulty] += 1;
    if (question.enabled) counts.enabled += 1;
  }
  return counts;
}

/** 空白出題表單：題庫預設選第一本（內建對話題庫）。 */
export function emptyQuestionForm(banks: QuestionBankView[]): QuestionFormValues {
  return {
    id: "",
    bankId: banks[0]?.id ?? "",
    difficulty: "medium",
    language: "zh-Hant",
    capability: "",
    prompt: "",
    expectJson: EXPECT_TYPE_SPECS.reference.example,
    note: "",
  };
}

/** 把一道自訂題目放回表單（編輯用）。內建題目不該走到這裡。 */
export function questionToForm(question: QuestionView): QuestionFormValues {
  return {
    id: question.id,
    bankId: question.bankId,
    difficulty: question.difficulty,
    language: question.language,
    capability: question.capability,
    prompt: question.prompt,
    expectJson: question.expectJson || EXPECT_TYPE_SPECS.reference.example,
    note: question.note,
  };
}
