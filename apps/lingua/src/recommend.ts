import { db } from "./db.ts";
import type { User } from "./auth.ts";
import { countDue } from "./srs.ts";
import type { Skill } from "./gamify.ts";

export interface Recommendation {
  tag: string;
  title: string;
  reason: string;
  href: string;
  minutes: number;
  xp: number;
  accent: string;
  icon: string;
}

const SKILL_META: Record<Skill, { label: string; icon: string; href: (lang: string) => string }> = {
  vocab: { label: "单词记忆", icon: "🃏", href: (l) => `/learn/vocab?lang=${l}` },
  grammar: { label: "语法练习", icon: "✏️", href: (l) => `/learn/grammar?lang=${l}` },
  listening: { label: "听力训练", icon: "🎧", href: (l) => `/learn/listening?lang=${l}` },
  speaking: { label: "口语跟读", icon: "🎤", href: (l) => `/learn/speaking?lang=${l}` },
};

/** 用户已投入学习的语种（按完成的课时数排序）。 */
export function activeLanguages(userId: number): string[] {
  const rows = db
    .query(
      `SELECT c.language_code AS code, COUNT(*) AS n
       FROM lesson_progress p
       JOIN lessons le ON le.id = p.lesson_id
       JOIN courses c ON c.id = le.course_id
       WHERE p.user_id = ? GROUP BY c.language_code ORDER BY n DESC`,
    )
    .all(userId) as { code: string; n: number }[];
  return rows.map((r) => r.code);
}

/** 各技能的历史正确率（跨语种汇总）。 */
export function skillMastery(userId: number): { skill: Skill; ratio: number; total: number }[] {
  const rows = db
    .query(
      "SELECT skill, COALESCE(SUM(correct),0) AS c, COALESCE(SUM(total),0) AS t FROM skill_stats WHERE user_id = ? GROUP BY skill",
    )
    .all(userId) as { skill: Skill; c: number; t: number }[];
  const map = new Map(rows.map((r) => [r.skill, r]));
  return (["vocab", "grammar", "listening", "speaking"] as Skill[]).map((skill) => {
    const r = map.get(skill);
    return { skill, ratio: r && r.t > 0 ? r.c / r.t : 0, total: r?.t ?? 0 };
  });
}

/** 找出最弱的技能：练习量足够时取正确率最低者，否则取练习最少者。 */
export function weakestSkill(userId: number): Skill {
  const mastery = skillMastery(userId);
  const practiced = mastery.filter((m) => m.total >= 3);
  if (practiced.length > 0) {
    return practiced.sort((a, b) => a.ratio - b.ratio)[0]!.skill;
  }
  return mastery.sort((a, b) => a.total - b.total)[0]!.skill;
}

interface LessonRow {
  id: number;
  title: string;
  kind: string;
  minutes: number;
  xp: number;
  language_code: string;
  level: string;
}

/** 某语种下按顺序的第一个未完成课时。 */
export function nextLesson(userId: number, languageCode: string): LessonRow | undefined {
  return db
    .query(
      `SELECT le.id, le.title, le.kind, le.minutes, le.xp, c.language_code, c.level
       FROM lessons le
       JOIN courses c ON c.id = le.course_id
       LEFT JOIN lesson_progress p ON p.lesson_id = le.id AND p.user_id = ?
       WHERE c.language_code = ? AND p.lesson_id IS NULL
       ORDER BY c.seq ASC, le.seq ASC LIMIT 1`,
    )
    .get(userId, languageCode) as LessonRow | undefined;
}

/** 某语种下指定类型的课时（优先未完成的）。 */
function lessonOfKind(userId: number, languageCode: string, kind: string): LessonRow | undefined {
  return db
    .query(
      `SELECT le.id, le.title, le.kind, le.minutes, le.xp, c.language_code, c.level
       FROM lessons le
       JOIN courses c ON c.id = le.course_id
       LEFT JOIN lesson_progress p ON p.lesson_id = le.id AND p.user_id = ?
       WHERE c.language_code = ? AND le.kind = ?
       ORDER BY (p.lesson_id IS NOT NULL) ASC, c.seq ASC, le.seq ASC LIMIT 1`,
    )
    .get(userId, languageCode, kind) as LessonRow | undefined;
}

/** 生成个性化今日学习计划。 */
export function buildPlan(user: User): { items: Recommendation[]; focusLanguage: string; isNew: boolean } {
  const active = activeLanguages(user.id);
  const isNew = active.length === 0;
  const focusLanguage = active[0] ?? "en";

  const lang = db
    .query("SELECT name, flag, accent FROM languages WHERE code = ?")
    .get(focusLanguage) as { name: string; flag: string; accent: string } | undefined;
  const accent = lang?.accent ?? "#5b6cff";
  const items: Recommendation[] = [];

  // 1. 到期复习
  const due = countDue(user.id);
  if (due > 0) {
    items.push({
      tag: "复习",
      title: `复习 ${due} 个到期单词`,
      reason: `记忆曲线提示这 ${due} 个单词该复习了，趁热打铁效果最好。`,
      href: "/learn/vocab",
      minutes: Math.max(5, Math.ceil(due / 2)),
      xp: due * 2,
      accent: "#f97316",
      icon: "🔁",
    });
  }

  // 2. 推荐的新课时
  const next = nextLesson(user.id, focusLanguage);
  if (next) {
    items.push({
      tag: isNew ? "开始" : "继续",
      title: next.title,
      reason: isNew
        ? `从 ${lang?.name ?? ""} ${next.level} 开始你的第一课，打好基础最重要。`
        : `这是 ${lang?.name ?? ""} 学习路径中的下一个课时，保持连贯的学习节奏。`,
      href: `/lesson/${next.id}`,
      minutes: next.minutes,
      xp: next.xp,
      accent,
      icon: "📖",
    });
  }

  // 3. 针对最弱技能
  const weak = weakestSkill(user.id);
  if (!(isNew && weak === "vocab")) {
    const wl = lessonOfKind(user.id, focusLanguage, weak) ?? lessonOfKind(user.id, "en", weak);
    if (wl) {
      items.push({
        tag: "薄弱项",
        title: `${SKILL_META[weak].label}：${wl.title.split("：").slice(1).join("：") || wl.title}`,
        reason: `系统分析发现你的「${SKILL_META[weak].label}」相对薄弱，优先强化收益最高。`,
        href: SKILL_META[weak].href(wl.language_code),
        minutes: wl.minutes,
        xp: wl.xp,
        accent: "#10b981",
        icon: SKILL_META[weak].icon,
      });
    }
  }

  // 4. 多语种拓展
  if (active.length === 1) {
    const others = db
      .query("SELECT code, name, flag, accent FROM languages WHERE code != ? ORDER BY sort LIMIT 3")
      .all(focusLanguage) as { code: string; name: string; flag: string; accent: string }[];
    const pick = others[Math.floor(Math.random() * others.length)] ?? others[0];
    if (pick) {
      items.push({
        tag: "拓展",
        title: `尝试新语种：${pick.name}`,
        reason: "多学一门语言能激活不同的语言网络，让大脑更灵活。",
        href: `/courses/${pick.code}`,
        minutes: 8,
        xp: 20,
        accent: pick.accent,
        icon: pick.flag,
      });
    }
  }

  return { items: items.slice(0, 4), focusLanguage, isNew };
}
