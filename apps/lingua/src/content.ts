/**
 * 多语种课程内容：语言、分级课程、词汇库与互动课时数据。
 * 全部为静态种子数据，首次启动时写入 SQLite。
 */

export interface LangDef {
  code: string;
  name: string;
  nativeName: string;
  flag: string;
  speechCode: string;
  accent: string;
  description: string;
}

export interface VocabDef {
  term: string;
  reading: string;
  meaning: string;
  pos: string;
  example: string;
  exampleMeaning: string;
}

export type GrammarQuestion = { q: string; options: string[]; answer: number; explain: string };
export type ListeningItem = {
  text: string;
  translation: string;
  hint: string;
  q: string;
  options: string[];
  answer: number;
};
export type SpeakingItem = { text: string; reading: string; translation: string };

export type LessonKind = "vocab" | "grammar" | "listening" | "speaking";

export interface LessonDef {
  title: string;
  kind: LessonKind;
  minutes: number;
  xp: number;
  payload: Record<string, unknown>;
}

export interface CourseDef {
  level: string;
  title: string;
  subtitle: string;
  summary: string;
  emoji: string;
  lessons: LessonDef[];
}

export const LANGUAGES: LangDef[] = [
  {
    code: "en",
    name: "英语",
    nativeName: "English",
    flag: "🇬🇧",
    speechCode: "en-US",
    accent: "#3b82f6",
    description: "全球通用语言，覆盖商务、学术与日常交流，从零基础到流利表达。",
  },
  {
    code: "ja",
    name: "日语",
    nativeName: "日本語",
    flag: "🇯🇵",
    speechCode: "ja-JP",
    accent: "#ef4444",
    description: "从五十音、寒暄语到敬体表达，循序掌握生活与旅行场景的日语。",
  },
  {
    code: "ko",
    name: "韩语",
    nativeName: "한국어",
    flag: "🇰🇷",
    speechCode: "ko-KR",
    accent: "#8b5cf6",
    description: "掌握韩文字母与敬语体系，轻松应对日常对话与追剧旅行。",
  },
  {
    code: "es",
    name: "西班牙语",
    nativeName: "Español",
    flag: "🇪🇸",
    speechCode: "es-ES",
    accent: "#f59e0b",
    description: "世界第二大母语，拼读规则简单，入门快、实用性强。",
  },
  {
    code: "fr",
    name: "法语",
    nativeName: "Français",
    flag: "🇫🇷",
    speechCode: "fr-FR",
    accent: "#06b6d4",
    description: "优雅精致的国际语言，打开艺术、时尚与外交世界的大门。",
  },
];

/** 每个语种的分级课程。 */
export const COURSES: Record<string, CourseDef[]> = {
  en: [
    {
      level: "A1",
      title: "英语入门 · 日常问候",
      subtitle: "Greetings & Self-introduction",
      summary: "掌握最基础的问候、介绍与 be 动词，迈出英语第一步。",
      emoji: "👋",
      lessons: [
        { title: "单词记忆：基础问候", kind: "vocab", minutes: 8, xp: 20, payload: { level: "A1" } },
        {
          title: "语法练习：be 动词",
          kind: "grammar",
          minutes: 10,
          xp: 25,
          payload: {
            questions: [
              { q: "She ___ a doctor.", options: ["is", "am", "are", "be"], answer: 0, explain: "第三人称单数用 is。" },
              { q: "I ___ from China.", options: ["is", "am", "are", "be"], answer: 1, explain: "第一人称 I 搭配 am。" },
              { q: "They ___ my classmates.", options: ["is", "am", "are", "be"], answer: 2, explain: "复数主语搭配 are。" },
              { q: "Hello, ___ your name?", options: ["what", "what's", "how", "who"], answer: 1, explain: "询问姓名常用 What's your name?" },
            ],
          },
        },
        {
          title: "听力训练：初次见面",
          kind: "listening",
          minutes: 8,
          xp: 25,
          payload: {
            items: [
              {
                text: "Hello, my name is Emma. I am a student.",
                translation: "你好，我叫艾玛。我是一名学生。",
                hint: "student 学生",
                q: "说话者叫什么名字？",
                options: ["Emma", "Anna", "Ella", "Sara"],
                answer: 0,
              },
            ],
          },
        },
        {
          title: "口语跟读：自我介绍",
          kind: "speaking",
          minutes: 6,
          xp: 30,
          payload: {
            items: [
              { text: "Hello, my name is Li.", reading: "", translation: "你好，我叫李。" },
              { text: "Nice to meet you.", reading: "", translation: "很高兴认识你。" },
            ],
          },
        },
      ],
    },
    {
      level: "A2",
      title: "日常生活英语",
      subtitle: "Everyday Life",
      summary: "用一般过去时讲述昨天发生的事，应对购物等日常场景。",
      emoji: "🛒",
      lessons: [
        { title: "单词记忆：购物与出行", kind: "vocab", minutes: 8, xp: 20, payload: { level: "A2" } },
        {
          title: "语法练习：一般过去时",
          kind: "grammar",
          minutes: 10,
          xp: 25,
          payload: {
            questions: [
              { q: "I ___ to the market yesterday.", options: ["go", "went", "gone", "going"], answer: 1, explain: "yesterday 表示过去，用 went。" },
              { q: "She ___ her homework last night.", options: ["do", "did", "does", "done"], answer: 1, explain: "last night 为过去时间，用 did。" },
              { q: "We ___ not see the film.", options: ["do", "did", "does", "was"], answer: 1, explain: "一般过去时否定用 did not。" },
              { q: "Where ___ you born?", options: ["was", "were", "are", "did"], answer: 1, explain: "you 搭配 were。" },
            ],
          },
        },
        {
          title: "听力训练：购物对话",
          kind: "listening",
          minutes: 8,
          xp: 25,
          payload: {
            items: [
              {
                text: "Good morning! How much is this ticket to the station?",
                translation: "早上好！到车站的票多少钱？",
                hint: "ticket 票 · station 车站",
                q: "说话者在询问什么？",
                options: ["票价", "早餐", "行李", "时间"],
                answer: 0,
              },
            ],
          },
        },
        {
          title: "口语跟读：购物用语",
          kind: "speaking",
          minutes: 6,
          xp: 30,
          payload: {
            items: [
              { text: "Excuse me, how much is this ticket?", reading: "", translation: "打扰一下，这张票多少钱？" },
              { text: "It is a bit expensive.", reading: "", translation: "有点贵。" },
            ],
          },
        },
      ],
    },
    {
      level: "B1",
      title: "英语进阶 · 旅行与观点",
      subtitle: "Travel & Opinions",
      summary: "运用现在完成时与观点表达，应对旅行中的真实沟通。",
      emoji: "✈️",
      lessons: [
        { title: "单词记忆：旅行与表达", kind: "vocab", minutes: 8, xp: 20, payload: { level: "B1" } },
        {
          title: "语法练习：现在完成时",
          kind: "grammar",
          minutes: 10,
          xp: 25,
          payload: {
            questions: [
              { q: "I ___ never been to Japan.", options: ["have", "has", "had", "am"], answer: 0, explain: "主语 I 搭配 have。" },
              { q: "She ___ just finished her work.", options: ["have", "has", "had", "is"], answer: 1, explain: "she 为第三人称单数，用 has。" },
              { q: "They ___ lived here since 2010.", options: ["have", "has", "are", "were"], answer: 0, explain: "since 常与现在完成时连用。" },
              { q: "___ you ever tried sushi?", options: ["Have", "Has", "Did", "Do"], answer: 0, explain: "询问经历用现在完成时 Have you ever...?" },
            ],
          },
        },
        {
          title: "听力训练：机场广播",
          kind: "listening",
          minutes: 8,
          xp: 25,
          payload: {
            items: [
              {
                text: "We are sorry to announce that flight CA123 is delayed by two hours.",
                translation: "很抱歉通知您，CA123 航班延误两小时。",
                hint: "delay 延误 · flight 航班",
                q: "CA123 航班发生了什么？",
                options: ["延误", "取消", "提前", "满员"],
                answer: 0,
              },
            ],
          },
        },
        {
          title: "口语跟读：给出建议",
          kind: "speaking",
          minutes: 6,
          xp: 30,
          payload: {
            items: [
              { text: "I'd like to recommend this restaurant to you.", reading: "", translation: "我想向你推荐这家餐厅。" },
              { text: "In my opinion, travelling is a great experience.", reading: "", translation: "在我看来，旅行是很棒的经历。" },
            ],
          },
        },
      ],
    },
  ],
  ja: [
    {
      level: "A1",
      title: "日语入门 · 寒暄与自我介绍",
      subtitle: "あいさつと自己紹介",
      summary: "从寒暄语与「です・ます」体开始，学会自我介绍。",
      emoji: "🌸",
      lessons: [
        { title: "单词记忆：寒暄用语", kind: "vocab", minutes: 8, xp: 20, payload: { level: "A1" } },
        {
          title: "语法练习：です・ます体",
          kind: "grammar",
          minutes: 10,
          xp: 25,
          payload: {
            questions: [
              { q: "私は学生___。", options: ["です", "ます", "だ", "いる"], answer: 0, explain: "名词谓语用「です」表示礼貌的断定。" },
              { q: "これは本___。", options: ["です", "ます", "だ", "ある"], answer: 0, explain: "「これは本です」是标准的礼貌表达。" },
              { q: "私は毎日ご飯を___。", options: ["食べます", "食べる", "食べた", "食べて"], answer: 0, explain: "礼貌体的动词「ます形」为「食べます」。" },
              { q: "あなたは先生___か。", options: ["です", "ます", "だ", "の"], answer: 0, explain: "「名词 + ですか」构成礼貌疑问句。" },
            ],
          },
        },
        {
          title: "听力训练：初次见面",
          kind: "listening",
          minutes: 8,
          xp: 25,
          payload: {
            items: [
              {
                text: "こんにちは。私は田中です。学生です。",
                translation: "你好。我是田中。是一名学生。",
                hint: "学生（がくせい）学生",
                q: "田中さんは何ですか。",
                options: ["学生", "先生", "医者", "会社員"],
                answer: 0,
              },
            ],
          },
        },
        {
          title: "口语跟读：自我介绍",
          kind: "speaking",
          minutes: 6,
          xp: 30,
          payload: {
            items: [
              { text: "こんにちは、私は李です。", reading: "konnichiwa, watashi wa ri desu.", translation: "你好，我是李。" },
              { text: "よろしくお願いします。", reading: "yoroshiku onegaishimasu.", translation: "请多关照。" },
            ],
          },
        },
      ],
    },
    {
      level: "A2",
      title: "生活日语",
      subtitle: "毎日の日本語",
      summary: "掌握动词过去式与「て形」，应对购物、点餐等日常场景。",
      emoji: "🍱",
      lessons: [
        { title: "单词记忆：饮食词汇", kind: "vocab", minutes: 8, xp: 20, payload: { level: "A2" } },
        {
          title: "语法练习：过去式与て形",
          kind: "grammar",
          minutes: 10,
          xp: 25,
          payload: {
            questions: [
              { q: "昨日、映画を___。", options: ["見ました", "見ます", "見る", "見て"], answer: 0, explain: "「昨日」提示过去时，用「見ました」。" },
              { q: "朝ご飯を___から、学校へ行きます。", options: ["食べて", "食べる", "食べた", "食べます"], answer: 0, explain: "「て形 + から」表示先后顺序。" },
              { q: "水を___ください。", options: ["飲んで", "飲む", "飲み", "飲んだ"], answer: 0, explain: "「飲む」的て形是「飲んで」。" },
              { q: "毎朝、電車で会社へ___。", options: ["行きます", "行く", "行った", "行って"], answer: 0, explain: "描述习惯用礼貌体现在时「行きます」。" },
            ],
          },
        },
        {
          title: "听力训练：乘车问路",
          kind: "listening",
          minutes: 8,
          xp: 25,
          payload: {
            items: [
              {
                text: "すみません、この電車は駅に行きますか。",
                translation: "不好意思，这趟电车到车站吗？",
                hint: "電車（でんしゃ）电车 · 駅（えき）车站",
                q: "何を聞いていますか。",
                options: ["电车是否到车站", "票价多少", "几点出发", "座位在哪里"],
                answer: 0,
              },
            ],
          },
        },
        {
          title: "口语跟读：购物与乘车",
          kind: "speaking",
          minutes: 6,
          xp: 30,
          payload: {
            items: [
              { text: "すみません、この電車は駅に行きますか。", reading: "sumimasen, kono densha wa eki ni ikimasu ka.", translation: "不好意思，这趟电车到车站吗？" },
              { text: "これはいくらですか。", reading: "kore wa ikura desu ka.", translation: "这个多少钱？" },
            ],
          },
        },
      ],
    },
    {
      level: "B1",
      title: "日语进阶 · 旅行与经验",
      subtitle: "旅行と経験",
      summary: "学习经验表达与句子连接，读懂车站广播、表达推荐。",
      emoji: "🚄",
      lessons: [
        { title: "单词记忆：旅行与经验", kind: "vocab", minutes: 8, xp: 20, payload: { level: "B1" } },
        {
          title: "语法练习：经验与连接",
          kind: "grammar",
          minutes: 10,
          xp: 25,
          payload: {
            questions: [
              { q: "日本へ___ことがあります。", options: ["行った", "行く", "行って", "行きます"], answer: 0, explain: "「た形 + ことがある」表示经验。" },
              { q: "ご飯を食べて___、散歩します。", options: ["から", "まで", "ので", "けど"], answer: 0, explain: "「てから」表示动作的先后。" },
              { q: "この店は___有名です。", options: ["とても", "とてもな", "とてもに", "とてもだ"], answer: 0, explain: "「とても」是副词，直接修饰形容词。" },
              { q: "明日の予定を___ください。", options: ["教えて", "教える", "教えた", "教えます"], answer: 0, explain: "「て形 + ください」表示请求。" },
            ],
          },
        },
        {
          title: "听力训练：车站广播",
          kind: "listening",
          minutes: 8,
          xp: 25,
          payload: {
            items: [
              {
                text: "まもなく、2番線に東京行きの電車が参ります。",
                translation: "即将在 2 号站台进站开往东京的电车。",
                hint: "東京行き（とうきょうゆき）开往东京",
                q: "電車はどこへ行きますか。",
                options: ["东京", "大阪", "京都", "名古屋"],
                answer: 0,
              },
            ],
          },
        },
        {
          title: "口语跟读：表达建议",
          kind: "speaking",
          minutes: 6,
          xp: 30,
          payload: {
            items: [
              { text: "このレストランをおすすめします。", reading: "kono resutoran wo osusume shimasu.", translation: "我推荐这家餐厅。" },
              { text: "旅行はとてもいい経験です。", reading: "ryokou wa totemo ii keiken desu.", translation: "旅行是非常好的经历。" },
            ],
          },
        },
      ],
    },
  ],
  ko: [
    {
      level: "A1",
      title: "韩语入门 · 问候与自我介绍",
      subtitle: "인사와 자기소개",
      summary: "掌握韩文字母与「입니다/이에요」句型，完成自我介绍。",
      emoji: "🇰🇷",
      lessons: [
        { title: "单词记忆：基础问候", kind: "vocab", minutes: 8, xp: 20, payload: { level: "A1" } },
        {
          title: "语法练习：입니다 / 이에요",
          kind: "grammar",
          minutes: 10,
          xp: 25,
          payload: {
            questions: [
              { q: "저는 학생___。", options: ["입니다", "입니까", "습니다", "예요"], answer: 0, explain: "正式陈述句用「名词 + 입니다」。" },
              { q: "이름이 뭐___?", options: ["예요", "이에요", "입니다", "입니까"], answer: 0, explain: "「뭐」是无收音词，后接「예요」。" },
              { q: "저는 중국___ 왔습니다.", options: ["에서", "에", "의", "을"], answer: 0, explain: "表示来源场所用「에서」。" },
              { q: "물___ 마십니다.", options: ["을", "를", "이", "가"], answer: 0, explain: "「물」有收音，宾格助词用「을」。" },
            ],
          },
        },
        {
          title: "听力训练：初次见面",
          kind: "listening",
          minutes: 8,
          xp: 25,
          payload: {
            items: [
              {
                text: "안녕하세요. 저는 김민수입니다. 학생입니다.",
                translation: "你好。我是金敏秀。是一名学生。",
                hint: "학생（haksaeng）学生",
                q: "민수 씨는 무엇입니까?",
                options: ["学生", "老师", "医生", "职员"],
                answer: 0,
              },
            ],
          },
        },
        {
          title: "口语跟读：自我介绍",
          kind: "speaking",
          minutes: 6,
          xp: 30,
          payload: {
            items: [
              { text: "안녕하세요, 저는 왕리입니다.", reading: "annyeonghaseyo, jeoneun wangriimnida.", translation: "你好，我是王丽。" },
              { text: "만나서 반갑습니다.", reading: "mannaseo bangapseumnida.", translation: "很高兴见到你。" },
            ],
          },
        },
      ],
    },
    {
      level: "A2",
      title: "生活韩语",
      subtitle: "일상 한국어",
      summary: "掌握过去式与常用表达，应对购物、出行等生活场景。",
      emoji: "🍜",
      lessons: [
        { title: "单词记忆：饮食与购物", kind: "vocab", minutes: 8, xp: 20, payload: { level: "A2" } },
        {
          title: "语法练习：过去式",
          kind: "grammar",
          minutes: 10,
          xp: 25,
          payload: {
            questions: [
              { q: "어제 영화를 ___。", options: ["봤어요", "봐요", "볼게요", "보세요"], answer: 0, explain: "过去时用「봤어요」。" },
              { q: "밥을 ___。", options: ["먹었어요", "먹어요", "먹을게요", "먹습니다"], answer: 0, explain: "「먹다」的过去式为「먹었어요」。" },
              { q: "지하철___ 갔어요.", options: ["로", "를", "가", "는"], answer: 0, explain: "表示交通手段用助词「로」。" },
              { q: "어제 어디___ 갔어요?", options: ["에", "에서", "를", "로"], answer: 0, explain: "表示目的地用助词「에」。" },
            ],
          },
        },
        {
          title: "听力训练：日常对话",
          kind: "listening",
          minutes: 8,
          xp: 25,
          payload: {
            items: [
              {
                text: "어제 친구하고 시장에 갔어요.",
                translation: "昨天和朋友去了市场。",
                hint: "시장（sijang）市场",
                q: "언제 시장에 갔어요?",
                options: ["昨天", "今天", "明天", "周末"],
                answer: 0,
              },
            ],
          },
        },
        {
          title: "口语跟读：日常生活",
          kind: "speaking",
          minutes: 6,
          xp: 30,
          payload: {
            items: [
              { text: "어제 친구와 시장에 갔어요.", reading: "eoje chinguwa sijange gasseoyo.", translation: "昨天和朋友去了市场。" },
              { text: "이거 얼마예요?", reading: "igeo eolmayeyo?", translation: "这个多少钱？" },
            ],
          },
        },
      ],
    },
    {
      level: "B1",
      title: "韩语进阶 · 旅行篇",
      subtitle: "여행 한국어",
      summary: "学习经验表达与句子连接，听懂车站广播、表达推荐。",
      emoji: "🚇",
      lessons: [
        { title: "单词记忆：旅行与经验", kind: "vocab", minutes: 8, xp: 20, payload: { level: "B1" } },
        {
          title: "语法练习：经验与连接",
          kind: "grammar",
          minutes: 10,
          xp: 25,
          payload: {
            questions: [
              { q: "한국에 ___ 적이 있어요.", options: ["간", "가는", "가고", "가서"], answer: 0, explain: "「-(으)ㄴ 적이 있다」表示经验。" },
              { q: "밥을 먹___ 산책해요.", options: ["고", "서", "니", "면"], answer: 0, explain: "「-고」连接两个并列动作。" },
              { q: "이 식당은 ___ 유명해요.", options: ["아주", "아주가", "아주를", "아주는"], answer: 0, explain: "「아주」是副词，直接修饰形容词。" },
              { q: "여행 ___을 짜요.", options: ["계획", "계획이", "계획은", "계획에"], answer: 0, explain: "「여행 계획을 짜요」表示制定旅行计划。" },
            ],
          },
        },
        {
          title: "听力训练：地铁广播",
          kind: "listening",
          minutes: 8,
          xp: 25,
          payload: {
            items: [
              {
                text: "잠시 후, 3번 승강장에서 서울행 열차가 도착합니다.",
                translation: "稍后，开往首尔的列车将在 3 号站台到达。",
                hint: "서울행（seoulhaeng）开往首尔",
                q: "열차가 어디로 갑니까?",
                options: ["首尔", "釜山", "仁川", "大邱"],
                answer: 0,
              },
            ],
          },
        },
        {
          title: "口语跟读：表达推荐",
          kind: "speaking",
          minutes: 6,
          xp: 30,
          payload: {
            items: [
              { text: "이 식당을 추천합니다.", reading: "i sikdangeul chucheonhamnida.", translation: "我推荐这家餐厅。" },
              { text: "여행은 정말 좋은 경험이에요.", reading: "yeohaengeun jeongmal joeun gyeongheomieyo.", translation: "旅行真的是很好的经历。" },
            ],
          },
        },
      ],
    },
  ],
  es: [
    {
      level: "A1",
      title: "西班牙语入门 · 问候",
      subtitle: "Saludos básicos",
      summary: "从问候语与 ser/estar 开始，快速开口说西语。",
      emoji: "☀️",
      lessons: [
        { title: "单词记忆：基础问候", kind: "vocab", minutes: 8, xp: 20, payload: { level: "A1" } },
        {
          title: "语法练习：ser 与 estar",
          kind: "grammar",
          minutes: 10,
          xp: 25,
          payload: {
            questions: [
              { q: "Yo ___ estudiante.", options: ["soy", "estoy", "es", "eres"], answer: 0, explain: "表示身份用 ser，yo 对应 soy。" },
              { q: "¿Cómo ___ tú?", options: ["estás", "eres", "es", "soy"], answer: 0, explain: "询问状态用 estar，tú 对应 estás。" },
              { q: "Ella ___ mi amiga.", options: ["es", "está", "soy", "eres"], answer: 0, explain: "表示关系用 ser，ella 对应 es。" },
              { q: "Nosotros ___ de China.", options: ["somos", "estamos", "son", "es"], answer: 0, explain: "表示来源用 ser，nosotros 对应 somos。" },
            ],
          },
        },
        {
          title: "听力训练：初次见面",
          kind: "listening",
          minutes: 8,
          xp: 25,
          payload: {
            items: [
              {
                text: "Hola, me llamo Ana. Soy estudiante.",
                translation: "你好，我叫安娜。我是学生。",
                hint: "estudiante 学生",
                q: "¿Cómo se llama?",
                options: ["Ana", "Emma", "Inés", "Laura"],
                answer: 0,
              },
            ],
          },
        },
        {
          title: "口语跟读：自我介绍",
          kind: "speaking",
          minutes: 6,
          xp: 30,
          payload: {
            items: [
              { text: "Hola, me llamo Li.", reading: "", translation: "你好，我叫李。" },
              { text: "Encantado de conocerte.", reading: "", translation: "很高兴认识你。" },
            ],
          },
        },
      ],
    },
    {
      level: "A2",
      title: "日常西语",
      subtitle: "Vida diaria",
      summary: "用简单过去时讲述经历，掌握购物与出行表达。",
      emoji: "🛍️",
      lessons: [
        { title: "单词记忆：购物与出行", kind: "vocab", minutes: 8, xp: 20, payload: { level: "A2" } },
        {
          title: "语法练习：简单过去时",
          kind: "grammar",
          minutes: 10,
          xp: 25,
          payload: {
            questions: [
              { q: "Ayer ___ al mercado.", options: ["fui", "voy", "iré", "iba"], answer: 0, explain: "Ayer 表示过去，ir 的简单过去式第一人称为 fui。" },
              { q: "Ella ___ una película ayer.", options: ["vio", "ve", "verá", "veía"], answer: 0, explain: "ver 的第三人称过去式为 vio。" },
              { q: "¿___ tú el billete?", options: ["Compraste", "Compras", "Comprarás", "Compra"], answer: 0, explain: "comprar 的 tú 过去式为 compraste。" },
              { q: "El año pasado ___ a España.", options: ["viajamos", "viajamos hoy", "viajaremos", "viajan"], answer: 0, explain: "过去时间提示语搭配简单过去式 viajamos。" },
            ],
          },
        },
        {
          title: "听力训练：市场购物",
          kind: "listening",
          minutes: 8,
          xp: 25,
          payload: {
            items: [
              {
                text: "Ayer fui al mercado y compré fruta.",
                translation: "昨天我去了市场，买了水果。",
                hint: "fruta 水果",
                q: "¿Qué compró?",
                options: ["水果", "票", "书", "衣服"],
                answer: 0,
              },
            ],
          },
        },
        {
          title: "口语跟读：日常表达",
          kind: "speaking",
          minutes: 6,
          xp: 30,
          payload: {
            items: [
              { text: "Ayer fui al mercado con un amigo.", reading: "", translation: "昨天我和一个朋友去了市场。" },
              { text: "¿Cuánto cuesta esto?", reading: "", translation: "这个多少钱？" },
            ],
          },
        },
      ],
    },
  ],
  fr: [
    {
      level: "A1",
      title: "法语入门 · 问候",
      subtitle: "Salutations de base",
      summary: "从问候语与 être/avoir 开始，说出第一句法语。",
      emoji: "🥐",
      lessons: [
        { title: "单词记忆：基础问候", kind: "vocab", minutes: 8, xp: 20, payload: { level: "A1" } },
        {
          title: "语法练习：être 与 avoir",
          kind: "grammar",
          minutes: 10,
          xp: 25,
          payload: {
            questions: [
              { q: "Je ___ étudiant.", options: ["suis", "es", "est", "sommes"], answer: 0, explain: "je 搭配 suis。" },
              { q: "Tu ___ un ami.", options: ["es", "est", "suis", "êtes"], answer: 0, explain: "tu 搭配 es。" },
              { q: "Nous ___ de Chine.", options: ["sommes", "êtes", "sont", "est"], answer: 0, explain: "nous 搭配 sommes。" },
              { q: "Elle ___ vingt ans.", options: ["a", "as", "ai", "ont"], answer: 0, explain: "年龄用 avoir，elle 搭配 a。" },
            ],
          },
        },
        {
          title: "听力训练：初次见面",
          kind: "listening",
          minutes: 8,
          xp: 25,
          payload: {
            items: [
              {
                text: "Bonjour, je m'appelle Léa. Je suis étudiante.",
                translation: "你好，我叫蕾娅。我是学生。",
                hint: "étudiante 女学生",
                q: "Comment s'appelle-t-elle ?",
                options: ["Léa", "Emma", "Ana", "Marie"],
                answer: 0,
              },
            ],
          },
        },
        {
          title: "口语跟读：自我介绍",
          kind: "speaking",
          minutes: 6,
          xp: 30,
          payload: {
            items: [
              { text: "Bonjour, je m'appelle Li.", reading: "", translation: "你好，我叫李。" },
              { text: "Enchanté de vous connaître.", reading: "", translation: "很高兴认识您。" },
            ],
          },
        },
      ],
    },
    {
      level: "A2",
      title: "日常法语",
      subtitle: "Vie quotidienne",
      summary: "用复合过去时讲述经历，掌握购物与出行表达。",
      emoji: "☕",
      lessons: [
        { title: "单词记忆：购物与出行", kind: "vocab", minutes: 8, xp: 20, payload: { level: "A2" } },
        {
          title: "语法练习：复合过去时",
          kind: "grammar",
          minutes: 10,
          xp: 25,
          payload: {
            questions: [
              { q: "Hier, j'___ au marché.", options: ["suis allé", "ai allé", "allé", "vais"], answer: 0, explain: "aller 用 être 作助动词：je suis allé。" },
              { q: "Elle ___ un café.", options: ["a pris", "a prendre", "est pris", "prend"], answer: 0, explain: "prendre 用 avoir：elle a pris。" },
              { q: "Nous ___ le train.", options: ["avons pris", "sommes pris", "prenons", "pris"], answer: 0, explain: "nous avons pris 是标准复合过去时。" },
              { q: "Hier, il ___ au cinéma.", options: ["est allé", "a allé", "va", "allait"], answer: 0, explain: "aller 用 être：il est allé。" },
            ],
          },
        },
        {
          title: "听力训练：车站购票",
          kind: "listening",
          minutes: 8,
          xp: 25,
          payload: {
            items: [
              {
                text: "Hier, j'ai acheté un billet à la gare.",
                translation: "昨天，我在车站买了一张票。",
                hint: "billet 票 · gare 车站",
                q: "Qu'est-ce qu'elle a acheté ?",
                options: ["票", "早餐", "行李", "水"],
                answer: 0,
              },
            ],
          },
        },
        {
          title: "口语跟读：日常表达",
          kind: "speaking",
          minutes: 6,
          xp: 30,
          payload: {
            items: [
              { text: "Hier, j'ai acheté un billet à la gare.", reading: "", translation: "昨天，我在车站买了一张票。" },
              { text: "Combien ça coûte ?", reading: "", translation: "这个多少钱？" },
            ],
          },
        },
      ],
    },
  ],
};

/** 每个语种的词汇库（按等级）。 */
export const VOCABULARY: Record<string, Record<string, VocabDef[]>> = {
  en: {
    A1: [
      { term: "hello", reading: "", meaning: "你好", pos: "感叹词", example: "Hello, nice to meet you.", exampleMeaning: "你好，很高兴认识你。" },
      { term: "good morning", reading: "", meaning: "早上好", pos: "短语", example: "Good morning, teacher!", exampleMeaning: "老师早上好！" },
      { term: "thank you", reading: "", meaning: "谢谢", pos: "短语", example: "Thank you for your help.", exampleMeaning: "谢谢你的帮助。" },
      { term: "please", reading: "", meaning: "请", pos: "副词", example: "Please come in.", exampleMeaning: "请进。" },
      { term: "sorry", reading: "", meaning: "对不起", pos: "形容词", example: "I am sorry about that.", exampleMeaning: "对此我很抱歉。" },
      { term: "yes", reading: "", meaning: "是的", pos: "副词", example: "Yes, I agree.", exampleMeaning: "是的，我同意。" },
      { term: "no", reading: "", meaning: "不", pos: "副词", example: "No, thank you.", exampleMeaning: "不用了，谢谢。" },
      { term: "friend", reading: "", meaning: "朋友", pos: "名词", example: "She is my best friend.", exampleMeaning: "她是我最好的朋友。" },
      { term: "name", reading: "", meaning: "名字", pos: "名词", example: "My name is Tom.", exampleMeaning: "我叫汤姆。" },
      { term: "water", reading: "", meaning: "水", pos: "名词", example: "I would like some water.", exampleMeaning: "我想要一些水。" },
      { term: "teacher", reading: "", meaning: "老师", pos: "名词", example: "He is our English teacher.", exampleMeaning: "他是我们的英语老师。" },
      { term: "student", reading: "", meaning: "学生", pos: "名词", example: "I am a student.", exampleMeaning: "我是一名学生。" },
    ],
    A2: [
      { term: "breakfast", reading: "", meaning: "早餐", pos: "名词", example: "I have breakfast at seven.", exampleMeaning: "我七点吃早餐。" },
      { term: "market", reading: "", meaning: "市场", pos: "名词", example: "We went to the market.", exampleMeaning: "我们去了市场。" },
      { term: "money", reading: "", meaning: "钱", pos: "名词", example: "I don't have enough money.", exampleMeaning: "我的钱不够。" },
      { term: "cheap", reading: "", meaning: "便宜的", pos: "形容词", example: "This bag is very cheap.", exampleMeaning: "这个包很便宜。" },
      { term: "expensive", reading: "", meaning: "昂贵的", pos: "形容词", example: "The hotel is expensive.", exampleMeaning: "这家酒店很贵。" },
      { term: "help", reading: "", meaning: "帮助", pos: "动词", example: "Can you help me?", exampleMeaning: "你能帮我吗？" },
      { term: "buy", reading: "", meaning: "买", pos: "动词", example: "I want to buy a ticket.", exampleMeaning: "我想买一张票。" },
      { term: "yesterday", reading: "", meaning: "昨天", pos: "副词", example: "Yesterday was Sunday.", exampleMeaning: "昨天是星期天。" },
      { term: "travel", reading: "", meaning: "旅行", pos: "动词", example: "They travel every summer.", exampleMeaning: "他们每年夏天都旅行。" },
      { term: "ticket", reading: "", meaning: "票", pos: "名词", example: "I bought two tickets.", exampleMeaning: "我买了两张票。" },
      { term: "station", reading: "", meaning: "车站", pos: "名词", example: "The station is nearby.", exampleMeaning: "车站在附近。" },
      { term: "luggage", reading: "", meaning: "行李", pos: "名词", example: "Where can I leave my luggage?", exampleMeaning: "我可以在哪里放行李？" },
    ],
    B1: [
      { term: "opinion", reading: "", meaning: "观点", pos: "名词", example: "In my opinion, it is right.", exampleMeaning: "在我看来这是对的。" },
      { term: "agree", reading: "", meaning: "同意", pos: "动词", example: "I agree with you.", exampleMeaning: "我同意你的看法。" },
      { term: "environment", reading: "", meaning: "环境", pos: "名词", example: "We should protect the environment.", exampleMeaning: "我们应该保护环境。" },
      { term: "culture", reading: "", meaning: "文化", pos: "名词", example: "Japanese culture is fascinating.", exampleMeaning: "日本文化很迷人。" },
      { term: "experience", reading: "", meaning: "经验", pos: "名词", example: "It was a great experience.", exampleMeaning: "这是一次很棒的经历。" },
      { term: "recommend", reading: "", meaning: "推荐", pos: "动词", example: "I recommend this book.", exampleMeaning: "我推荐这本书。" },
      { term: "schedule", reading: "", meaning: "日程", pos: "名词", example: "The schedule is tight.", exampleMeaning: "日程很紧。" },
      { term: "delay", reading: "", meaning: "延误", pos: "名词/动词", example: "The flight has a delay.", exampleMeaning: "航班延误了。" },
      { term: "destination", reading: "", meaning: "目的地", pos: "名词", example: "Our destination is Paris.", exampleMeaning: "我们的目的地是巴黎。" },
      { term: "accommodation", reading: "", meaning: "住宿", pos: "名词", example: "We booked accommodation online.", exampleMeaning: "我们在网上订了住宿。" },
      { term: "souvenir", reading: "", meaning: "纪念品", pos: "名词", example: "I bought a souvenir.", exampleMeaning: "我买了一件纪念品。" },
      { term: "fluent", reading: "", meaning: "流利的", pos: "形容词", example: "She is fluent in English.", exampleMeaning: "她的英语很流利。" },
    ],
  },
  ja: {
    A1: [
      { term: "こんにちは", reading: "konnichiwa", meaning: "你好", pos: "寒暄语", example: "こんにちは、田中さん。", exampleMeaning: "你好，田中先生。" },
      { term: "おはよう", reading: "ohayou", meaning: "早上好", pos: "寒暄语", example: "おはよう、みなさん。", exampleMeaning: "大家早上好。" },
      { term: "ありがとう", reading: "arigatou", meaning: "谢谢", pos: "寒暄语", example: "ありがとうございます。", exampleMeaning: "非常感谢。" },
      { term: "すみません", reading: "sumimasen", meaning: "对不起/打扰一下", pos: "寒暄语", example: "すみません、これは何ですか。", exampleMeaning: "不好意思，这是什么？" },
      { term: "はい", reading: "hai", meaning: "是的", pos: "感叹词", example: "はい、わかりました。", exampleMeaning: "好的，我明白了。" },
      { term: "いいえ", reading: "iie", meaning: "不", pos: "感叹词", example: "いいえ、違います。", exampleMeaning: "不，不是的。" },
      { term: "私", reading: "watashi", meaning: "我", pos: "代词", example: "私は李です。", exampleMeaning: "我是李。" },
      { term: "友達", reading: "tomodachi", meaning: "朋友", pos: "名词", example: "友達と行きます。", exampleMeaning: "和朋友一起去。" },
      { term: "名前", reading: "namae", meaning: "名字", pos: "名词", example: "お名前は何ですか。", exampleMeaning: "您叫什么名字？" },
      { term: "先生", reading: "sensei", meaning: "老师", pos: "名词", example: "田中先生は先生です。", exampleMeaning: "田中老师是老师。" },
      { term: "学生", reading: "gakusei", meaning: "学生", pos: "名词", example: "私は学生です。", exampleMeaning: "我是学生。" },
      { term: "水", reading: "mizu", meaning: "水", pos: "名词", example: "水をください。", exampleMeaning: "请给我水。" },
    ],
    A2: [
      { term: "朝ご飯", reading: "asagohan", meaning: "早饭", pos: "名词", example: "朝ご飯を食べます。", exampleMeaning: "吃早饭。" },
      { term: "水曜日", reading: "suiyoubi", meaning: "星期三", pos: "名词", example: "今日は水曜日です。", exampleMeaning: "今天是星期三。" },
      { term: "買う", reading: "kau", meaning: "买", pos: "动词", example: "切符を買います。", exampleMeaning: "买票。" },
      { term: "食べる", reading: "taberu", meaning: "吃", pos: "动词", example: "ご飯を食べます。", exampleMeaning: "吃饭。" },
      { term: "飲む", reading: "nomu", meaning: "喝", pos: "动词", example: "水を飲みます。", exampleMeaning: "喝水。" },
      { term: "高い", reading: "takai", meaning: "贵的/高的", pos: "形容词", example: "この店は高いです。", exampleMeaning: "这家店很贵。" },
      { term: "安い", reading: "yasui", meaning: "便宜的", pos: "形容词", example: "これは安いです。", exampleMeaning: "这个很便宜。" },
      { term: "店", reading: "mise", meaning: "商店", pos: "名词", example: "あの店に行きます。", exampleMeaning: "去那家店。" },
      { term: "昨日", reading: "kinou", meaning: "昨天", pos: "名词", example: "昨日、映画を見ました。", exampleMeaning: "昨天看了电影。" },
      { term: "行く", reading: "iku", meaning: "去", pos: "动词", example: "学校へ行きます。", exampleMeaning: "去学校。" },
      { term: "見る", reading: "miru", meaning: "看", pos: "动词", example: "テレビを見ます。", exampleMeaning: "看电视。" },
      { term: "電車", reading: "densha", meaning: "电车", pos: "名词", example: "電車で行きます。", exampleMeaning: "坐电车去。" },
    ],
    B1: [
      { term: "経験", reading: "keiken", meaning: "经验", pos: "名词", example: "いい経験になりました。", exampleMeaning: "成了很好的经验。" },
      { term: "文化", reading: "bunka", meaning: "文化", pos: "名词", example: "日本の文化が好きです。", exampleMeaning: "我喜欢日本文化。" },
      { term: "環境", reading: "kankyou", meaning: "环境", pos: "名词", example: "環境を守りましょう。", exampleMeaning: "让我们保护环境。" },
      { term: "意見", reading: "iken", meaning: "意见", pos: "名词", example: "あなたの意見を聞かせてください。", exampleMeaning: "请告诉我你的意见。" },
      { term: "旅行", reading: "ryokou", meaning: "旅行", pos: "名词", example: "夏に旅行します。", exampleMeaning: "夏天去旅行。" },
      { term: "目的地", reading: "mokutekichi", meaning: "目的地", pos: "名词", example: "目的地は東京です。", exampleMeaning: "目的地是东京。" },
      { term: "荷物", reading: "nimotsu", meaning: "行李", pos: "名词", example: "荷物を預けます。", exampleMeaning: "寄存行李。" },
      { term: "遅れる", reading: "okureru", meaning: "迟到/延误", pos: "动词", example: "電車が遅れています。", exampleMeaning: "电车晚点了。" },
      { term: "案内", reading: "annai", meaning: "引导/介绍", pos: "名词", example: "駅を案内します。", exampleMeaning: "带你参观车站。" },
      { term: "紹介", reading: "shoukai", meaning: "介绍", pos: "名词", example: "友達を紹介します。", exampleMeaning: "介绍朋友给你。" },
      { term: "予定", reading: "yotei", meaning: "计划", pos: "名词", example: "明日の予定はありますか。", exampleMeaning: "明天有计划吗？" },
      { term: "有名", reading: "yuumei", meaning: "有名的", pos: "形容动词", example: "この店は有名です。", exampleMeaning: "这家店很有名。" },
    ],
  },
  ko: {
    A1: [
      { term: "안녕하세요", reading: "annyeonghaseyo", meaning: "你好", pos: "问候语", example: "안녕하세요, 선생님.", exampleMeaning: "老师您好。" },
      { term: "감사합니다", reading: "gamsahamnida", meaning: "谢谢", pos: "问候语", example: "도와주셔서 감사합니다.", exampleMeaning: "谢谢您的帮助。" },
      { term: "죄송합니다", reading: "joesonghamnida", meaning: "对不起", pos: "问候语", example: "늦어서 죄송합니다.", exampleMeaning: "迟到了，很抱歉。" },
      { term: "네", reading: "ne", meaning: "是的", pos: "感叹词", example: "네, 맞아요.", exampleMeaning: "是的，没错。" },
      { term: "아니요", reading: "aniyo", meaning: "不", pos: "感叹词", example: "아니요, 괜찮아요.", exampleMeaning: "不，没关系。" },
      { term: "저", reading: "jeo", meaning: "我", pos: "代词", example: "저는 학생입니다.", exampleMeaning: "我是学生。" },
      { term: "친구", reading: "chingu", meaning: "朋友", pos: "名词", example: "친구를 만나요.", exampleMeaning: "见朋友。" },
      { term: "이름", reading: "ireum", meaning: "名字", pos: "名词", example: "이름이 뭐예요?", exampleMeaning: "你叫什么名字？" },
      { term: "선생님", reading: "seonsaengnim", meaning: "老师", pos: "名词", example: "선생님께 물어봐요.", exampleMeaning: "问老师。" },
      { term: "학생", reading: "haksaeng", meaning: "学生", pos: "名词", example: "저는 학생입니다.", exampleMeaning: "我是学生。" },
      { term: "물", reading: "mul", meaning: "水", pos: "名词", example: "물을 주세요.", exampleMeaning: "请给我水。" },
      { term: "아침", reading: "achim", meaning: "早上", pos: "名词", example: "아침에 운동해요.", exampleMeaning: "早上运动。" },
    ],
    A2: [
      { term: "음식", reading: "eumsik", meaning: "食物", pos: "名词", example: "한국 음식을 좋아해요.", exampleMeaning: "喜欢韩国食物。" },
      { term: "밥", reading: "bap", meaning: "饭", pos: "名词", example: "밥을 먹어요.", exampleMeaning: "吃饭。" },
      { term: "먹다", reading: "meokda", meaning: "吃", pos: "动词", example: "아침을 먹어요.", exampleMeaning: "吃早饭。" },
      { term: "마시다", reading: "masida", meaning: "喝", pos: "动词", example: "커피를 마셔요.", exampleMeaning: "喝咖啡。" },
      { term: "사다", reading: "sada", meaning: "买", pos: "动词", example: "표를 사요.", exampleMeaning: "买票。" },
      { term: "싸다", reading: "ssada", meaning: "便宜", pos: "形容词", example: "이거 싸요.", exampleMeaning: "这个很便宜。" },
      { term: "비싸다", reading: "bissada", meaning: "贵", pos: "形容词", example: "너무 비싸요.", exampleMeaning: "太贵了。" },
      { term: "가게", reading: "gage", meaning: "商店", pos: "名词", example: "가게에 가요.", exampleMeaning: "去商店。" },
      { term: "어제", reading: "eoje", meaning: "昨天", pos: "名词", example: "어제 영화를 봤어요.", exampleMeaning: "昨天看了电影。" },
      { term: "가다", reading: "gada", meaning: "去", pos: "动词", example: "학교에 가요.", exampleMeaning: "去学校。" },
      { term: "보다", reading: "boda", meaning: "看", pos: "动词", example: "텔레비전을 봐요.", exampleMeaning: "看电视。" },
      { term: "지하철", reading: "jihacheol", meaning: "地铁", pos: "名词", example: "지하철로 가요.", exampleMeaning: "坐地铁去。" },
    ],
    B1: [
      { term: "경험", reading: "gyeongheom", meaning: "经验", pos: "名词", example: "좋은 경험이었어요.", exampleMeaning: "是很好的经验。" },
      { term: "문화", reading: "munhwa", meaning: "文化", pos: "名词", example: "한국 문화를 좋아해요.", exampleMeaning: "喜欢韩国文化。" },
      { term: "환경", reading: "hwangyeong", meaning: "环境", pos: "名词", example: "환경을 보호해요.", exampleMeaning: "保护环境。" },
      { term: "의견", reading: "uigyeon", meaning: "意见", pos: "名词", example: "의견을 말해 주세요.", exampleMeaning: "请说说你的意见。" },
      { term: "여행", reading: "yeohaeng", meaning: "旅行", pos: "名词", example: "여행을 좋아해요.", exampleMeaning: "喜欢旅行。" },
      { term: "목적지", reading: "mokjeokji", meaning: "目的地", pos: "名词", example: "목적지는 서울이에요.", exampleMeaning: "目的地是首尔。" },
      { term: "짐", reading: "jim", meaning: "行李", pos: "名词", example: "짐을 맡겨요.", exampleMeaning: "寄存行李。" },
      { term: "늦다", reading: "neutda", meaning: "晚/迟到", pos: "形容词", example: "열차가 늦어요.", exampleMeaning: "列车晚点了。" },
      { term: "안내", reading: "annae", meaning: "引导", pos: "名词", example: "안내를 따라가세요.", exampleMeaning: "请跟着指引走。" },
      { term: "소개", reading: "sogae", meaning: "介绍", pos: "名词", example: "친구를 소개할게요.", exampleMeaning: "给你介绍朋友。" },
      { term: "예정", reading: "yejeong", meaning: "计划", pos: "名词", example: "내일 예정이 있어요.", exampleMeaning: "明天有计划。" },
      { term: "유명하다", reading: "yumyeonghada", meaning: "有名", pos: "形容词", example: "여기가 유명해요.", exampleMeaning: "这里很有名。" },
    ],
  },
  es: {
    A1: [
      { term: "hola", reading: "", meaning: "你好", pos: "感叹词", example: "¡Hola! ¿Qué tal?", exampleMeaning: "你好！怎么样？" },
      { term: "buenos días", reading: "", meaning: "早上好", pos: "短语", example: "Buenos días, señora.", exampleMeaning: "早上好，女士。" },
      { term: "gracias", reading: "", meaning: "谢谢", pos: "感叹词", example: "Muchas gracias.", exampleMeaning: "非常感谢。" },
      { term: "por favor", reading: "", meaning: "请", pos: "短语", example: "Un café, por favor.", exampleMeaning: "请来一杯咖啡。" },
      { term: "lo siento", reading: "", meaning: "对不起", pos: "短语", example: "Lo siento mucho.", exampleMeaning: "非常抱歉。" },
      { term: "sí", reading: "", meaning: "是的", pos: "副词", example: "Sí, claro.", exampleMeaning: "是的，当然。" },
      { term: "no", reading: "", meaning: "不", pos: "副词", example: "No, gracias.", exampleMeaning: "不，谢谢。" },
      { term: "amigo", reading: "", meaning: "朋友", pos: "名词", example: "Es mi amigo.", exampleMeaning: "他是我的朋友。" },
      { term: "nombre", reading: "", meaning: "名字", pos: "名词", example: "Mi nombre es Ana.", exampleMeaning: "我的名字是安娜。" },
      { term: "agua", reading: "", meaning: "水", pos: "名词", example: "Quiero agua.", exampleMeaning: "我想要水。" },
    ],
    A2: [
      { term: "desayuno", reading: "", meaning: "早餐", pos: "名词", example: "El desayuno es a las ocho.", exampleMeaning: "早餐在八点。" },
      { term: "mercado", reading: "", meaning: "市场", pos: "名词", example: "Fui al mercado.", exampleMeaning: "我去了市场。" },
      { term: "dinero", reading: "", meaning: "钱", pos: "名词", example: "No tengo dinero.", exampleMeaning: "我没有钱。" },
      { term: "barato", reading: "", meaning: "便宜的", pos: "形容词", example: "Es muy barato.", exampleMeaning: "这很便宜。" },
      { term: "caro", reading: "", meaning: "贵的", pos: "形容词", example: "El hotel es caro.", exampleMeaning: "这家酒店很贵。" },
      { term: "comprar", reading: "", meaning: "买", pos: "动词", example: "Quiero comprar fruta.", exampleMeaning: "我想买水果。" },
      { term: "ayer", reading: "", meaning: "昨天", pos: "副词", example: "Ayer fue domingo.", exampleMeaning: "昨天是星期天。" },
      { term: "tren", reading: "", meaning: "火车", pos: "名词", example: "Viajamos en tren.", exampleMeaning: "我们坐火车旅行。" },
      { term: "billete", reading: "", meaning: "票", pos: "名词", example: "Compré un billete.", exampleMeaning: "我买了一张票。" },
      { term: "estación", reading: "", meaning: "车站", pos: "名词", example: "La estación está cerca.", exampleMeaning: "车站在附近。" },
    ],
    B1: [
      { term: "opinión", reading: "", meaning: "观点", pos: "名词", example: "En mi opinión, es correcto.", exampleMeaning: "在我看来这是对的。" },
      { term: "cultura", reading: "", meaning: "文化", pos: "名词", example: "Me gusta la cultura española.", exampleMeaning: "我喜欢西班牙文化。" },
      { term: "viaje", reading: "", meaning: "旅行", pos: "名词", example: "El viaje fue genial.", exampleMeaning: "这次旅行很棒。" },
      { term: "equipaje", reading: "", meaning: "行李", pos: "名词", example: "¿Dónde dejo el equipaje?", exampleMeaning: "行李放哪里？" },
      { term: "recomendar", reading: "", meaning: "推荐", pos: "动词", example: "Te recomiendo este libro.", exampleMeaning: "我推荐你这本书。" },
      { term: "destino", reading: "", meaning: "目的地", pos: "名词", example: "Nuestro destino es Sevilla.", exampleMeaning: "我们的目的地是塞维利亚。" },
      { term: "retraso", reading: "", meaning: "延误", pos: "名词", example: "El tren lleva retraso.", exampleMeaning: "火车晚点了。" },
      { term: "fluido", reading: "", meaning: "流利的", pos: "形容词", example: "Habla español fluido.", exampleMeaning: "他西班牙语说得很流利。" },
    ],
  },
  fr: {
    A1: [
      { term: "bonjour", reading: "", meaning: "你好", pos: "感叹词", example: "Bonjour, comment allez-vous ?", exampleMeaning: "你好，您好吗？" },
      { term: "merci", reading: "", meaning: "谢谢", pos: "感叹词", example: "Merci beaucoup.", exampleMeaning: "非常感谢。" },
      { term: "s'il vous plaît", reading: "", meaning: "请", pos: "短语", example: "Un café, s'il vous plaît.", exampleMeaning: "请来一杯咖啡。" },
      { term: "pardon", reading: "", meaning: "对不起/抱歉", pos: "感叹词", example: "Pardon, je suis en retard.", exampleMeaning: "抱歉，我迟到了。" },
      { term: "oui", reading: "", meaning: "是的", pos: "副词", example: "Oui, bien sûr.", exampleMeaning: "是的，当然。" },
      { term: "non", reading: "", meaning: "不", pos: "副词", example: "Non, merci.", exampleMeaning: "不，谢谢。" },
      { term: "ami", reading: "", meaning: "朋友", pos: "名词", example: "C'est mon ami.", exampleMeaning: "这是我的朋友。" },
      { term: "nom", reading: "", meaning: "名字", pos: "名词", example: "Mon nom est Li.", exampleMeaning: "我的名字是李。" },
      { term: "eau", reading: "", meaning: "水", pos: "名词", example: "Je voudrais de l'eau.", exampleMeaning: "我想要水。" },
      { term: "au revoir", reading: "", meaning: "再见", pos: "短语", example: "Au revoir, à demain !", exampleMeaning: "再见，明天见！" },
    ],
    A2: [
      { term: "petit-déjeuner", reading: "", meaning: "早餐", pos: "名词", example: "Le petit-déjeuner est à huit heures.", exampleMeaning: "早餐在八点。" },
      { term: "marché", reading: "", meaning: "市场", pos: "名词", example: "Je suis allé au marché.", exampleMeaning: "我去了市场。" },
      { term: "argent", reading: "", meaning: "钱", pos: "名词", example: "Je n'ai pas d'argent.", exampleMeaning: "我没有钱。" },
      { term: "acheter", reading: "", meaning: "买", pos: "动词", example: "Je veux acheter un billet.", exampleMeaning: "我想买一张票。" },
      { term: "hier", reading: "", meaning: "昨天", pos: "副词", example: "Hier, il a plu.", exampleMeaning: "昨天下雨了。" },
      { term: "train", reading: "", meaning: "火车", pos: "名词", example: "Nous prenons le train.", exampleMeaning: "我们坐火车。" },
      { term: "billet", reading: "", meaning: "票", pos: "名词", example: "J'ai acheté un billet.", exampleMeaning: "我买了一张票。" },
      { term: "gare", reading: "", meaning: "车站", pos: "名词", example: "La gare est près d'ici.", exampleMeaning: "车站在附近。" },
      { term: "bagage", reading: "", meaning: "行李", pos: "名词", example: "Où laisser mon bagage ?", exampleMeaning: "我的行李放哪里？" },
      { term: "cher", reading: "", meaning: "贵的", pos: "形容词", example: "C'est trop cher.", exampleMeaning: "这太贵了。" },
    ],
    B1: [
      { term: "opinion", reading: "", meaning: "观点", pos: "名词", example: "À mon opinion, c'est juste.", exampleMeaning: "在我看来这是对的。" },
      { term: "culture", reading: "", meaning: "文化", pos: "名词", example: "J'aime la culture française.", exampleMeaning: "我喜欢法国文化。" },
      { term: "voyage", reading: "", meaning: "旅行", pos: "名词", example: "Bon voyage !", exampleMeaning: "旅途愉快！" },
      { term: "recommander", reading: "", meaning: "推荐", pos: "动词", example: "Je te recommande ce livre.", exampleMeaning: "我推荐你这本书。" },
      { term: "destination", reading: "", meaning: "目的地", pos: "名词", example: "La destination est Lyon.", exampleMeaning: "目的地是里昂。" },
      { term: "retard", reading: "", meaning: "延误", pos: "名词", example: "Le train a du retard.", exampleMeaning: "火车晚点了。" },
      { term: "courant", reading: "", meaning: "流利的", pos: "形容词", example: "Elle parle un français courant.", exampleMeaning: "她的法语很流利。" },
      { term: "environnement", reading: "", meaning: "环境", pos: "名词", example: "Protégeons l'environnement.", exampleMeaning: "让我们保护环境。" },
    ],
  },
};

/** 成就定义。 */
export const ACHIEVEMENTS: { code: string; title: string; description: string; icon: string; tier: string }[] = [
  { code: "first_step", title: "启程", description: "完成第一个课时", icon: "🚩", tier: "bronze" },
  { code: "word_collector", title: "词汇采集者", description: "累计复习 50 个单词", icon: "📚", tier: "bronze" },
  { code: "word_master", title: "词汇大师", description: "累计复习 200 个单词", icon: "🧠", tier: "gold" },
  { code: "grammar_whiz", title: "语法达人", description: "语法练习正确率累计达 90%", icon: "✏️", tier: "silver" },
  { code: "sharp_ear", title: "顺风耳", description: "听力训练累计答对 20 题", icon: "🎧", tier: "silver" },
  { code: "brave_speaker", title: "开口勇者", description: "完成 10 次口语跟读", icon: "🎤", tier: "silver" },
  { code: "streak_3", title: "小有坚持", description: "连续学习 3 天", icon: "🔥", tier: "bronze" },
  { code: "streak_7", title: "七日不断", description: "连续学习 7 天", icon: "🔥", tier: "gold" },
  { code: "polyglot", title: "多语探索者", description: "在 2 种以上语言中完成课时", icon: "🌍", tier: "silver" },
  { code: "level_5", title: "五级学者", description: "达到 5 级", icon: "⭐", tier: "silver" },
  { code: "social", title: "社区之声", description: "发布第一条社区动态", icon: "💬", tier: "bronze" },
  { code: "helper", title: "热心助人", description: "在社区发表 5 条评论", icon: "🤝", tier: "silver" },
];
