import { db } from "./db.ts";
import type { User } from "./auth.ts";

const todayStr = () => new Date().toISOString().slice(0, 10);
function shiftDay(days: number): string {
  return new Date(Date.now() + days * 86400_000).toISOString().slice(0, 10);
}

/** 由 XP 计算等级（等级 n 的最小 XP 为 50·(n-1)²）。 */
export function levelFromXp(xp: number): { level: number; current: number; needed: number; progress: number } {
  let level = 1;
  while (xp >= 50 * level * level) level += 1;
  const base = 50 * (level - 1) * (level - 1);
  const next = 50 * level * level;
  const current = xp - base;
  const needed = next - base;
  return { level, current, needed, progress: Math.round((current / needed) * 100) };
}

export interface UserStats {
  level: number;
  current: number;
  needed: number;
  progress: number;
  rank: string;
}

export function statsFor(user: User): UserStats {
  const l = levelFromXp(user.xp);
  const ranks = ["初学者", "入门", "进阶", "熟练", "流利", "精通", "大师"];
  const rank = ranks[Math.min(ranks.length - 1, Math.floor((l.level - 1) / 1))]!;
  return { ...l, rank };
}

export function addXp(userId: number, amount: number): number {
  db.query("UPDATE users SET xp = xp + ? WHERE id = ?").run(amount, userId);
  const row = db.query("SELECT xp FROM users WHERE id = ?").get(userId) as { xp: number };
  return row.xp;
}

/** 更新连续打卡天数。 */
export function touchStreak(userId: number): void {
  const user = db.query("SELECT streak, longest_streak, last_active FROM users WHERE id = ?").get(userId) as {
    streak: number;
    longest_streak: number;
    last_active: string | null;
  };
  const today = todayStr();
  if (user.last_active === today) return;
  const streak = user.last_active === shiftDay(-1) ? user.streak + 1 : 1;
  const longest = Math.max(user.longest_streak, streak);
  db.query("UPDATE users SET streak = ?, longest_streak = ?, last_active = ? WHERE id = ?").run(
    streak,
    longest,
    today,
    userId,
  );
}

export interface ActivityDelta {
  minutes?: number;
  xp?: number;
  lessons?: number;
  reviews?: number;
}

/** 记录当天的学习行为，用于热力图与统计。 */
export function recordActivity(userId: number, delta: ActivityDelta): void {
  const day = todayStr();
  db.query(
    `INSERT INTO activity (user_id, day, minutes, xp, lessons, reviews) VALUES (?,?,?,?,?,?)
     ON CONFLICT(user_id, day) DO UPDATE SET
       minutes = minutes + excluded.minutes,
       xp = xp + excluded.xp,
       lessons = lessons + excluded.lessons,
       reviews = reviews + excluded.reviews`,
  ).run(userId, day, delta.minutes ?? 0, delta.xp ?? 0, delta.lessons ?? 0, delta.reviews ?? 0);
}

export type Skill = "vocab" | "grammar" | "listening" | "speaking";

export function addSkillStat(userId: number, languageCode: string, skill: Skill, correct: number, total: number): void {
  db.query(
    `INSERT INTO skill_stats (user_id, language_code, skill, correct, total) VALUES (?,?,?,?,?)
     ON CONFLICT(user_id, language_code, skill) DO UPDATE SET
       correct = correct + excluded.correct, total = total + excluded.total`,
  ).run(userId, languageCode, skill, correct, total);
}

export interface AchievementRow {
  code: string;
  title: string;
  description: string;
  icon: string;
  tier: string;
  earned_at?: string;
}

/** 评估并发放新成就，返回本次新获得的成就。 */
export function checkAchievements(user: User): AchievementRow[] {
  const uid = user.id;
  const num = (sql: string, ...p: number[]) => (db.query(sql).get(...(p as never[])) as { n: number }).n;

  const lessonsDone = num("SELECT COUNT(*) AS n FROM lesson_progress WHERE user_id = ?", uid);
  const reviewsTotal = num("SELECT COALESCE(SUM(reviews),0) AS n FROM activity WHERE user_id = ?", uid);
  const postsCount = num("SELECT COUNT(*) AS n FROM posts WHERE user_id = ?", uid);
  const commentsCount = num("SELECT COUNT(*) AS n FROM comments WHERE user_id = ?", uid);
  const langCount = num(
    "SELECT COUNT(DISTINCT l.language_code) AS n FROM lesson_progress p JOIN lessons le ON le.id = p.lesson_id JOIN courses l ON l.id = le.course_id WHERE p.user_id = ?",
    uid,
  );
  const grammar = db
    .query("SELECT COALESCE(SUM(correct),0) AS c, COALESCE(SUM(total),0) AS t FROM skill_stats WHERE user_id = ? AND skill = 'grammar'")
    .get(uid) as { c: number; t: number };
  const listeningCorrect = num(
    "SELECT COALESCE(SUM(correct),0) AS n FROM skill_stats WHERE user_id = ? AND skill = 'listening'",
    uid,
  );
  const speakingTotal = num(
    "SELECT COALESCE(SUM(total),0) AS n FROM skill_stats WHERE user_id = ? AND skill = 'speaking'",
    uid,
  );
  const level = levelFromXp(user.xp).level;

  const earned: Record<string, boolean> = {
    first_step: lessonsDone >= 1,
    word_collector: reviewsTotal >= 50,
    word_master: reviewsTotal >= 200,
    grammar_whiz: grammar.t >= 3 && grammar.c / grammar.t >= 0.9,
    sharp_ear: listeningCorrect >= 20,
    brave_speaker: speakingTotal >= 10,
    streak_3: user.streak >= 3,
    streak_7: user.streak >= 7,
    polyglot: langCount >= 2,
    level_5: level >= 5,
    social: postsCount >= 1,
    helper: commentsCount >= 5,
  };

  const existing = new Set(
    (db.query("SELECT code FROM user_achievements WHERE user_id = ?").all(uid) as { code: string }[]).map(
      (r) => r.code,
    ),
  );

  const newlyEarned: AchievementRow[] = [];
  const all = db.query("SELECT code, title, description, icon, tier FROM achievements").all() as AchievementRow[];
  const insert = db.prepare("INSERT OR IGNORE INTO user_achievements (user_id, code, earned_at) VALUES (?,?,?)");
  for (const a of all) {
    if (earned[a.code] && !existing.has(a.code)) {
      insert.run(uid, a.code, new Date().toISOString());
      newlyEarned.push(a);
    }
  }
  return newlyEarned;
}

export function userAchievements(userId: number): AchievementRow[] {
  return db
    .query(
      `SELECT a.code, a.title, a.description, a.icon, a.tier, ua.earned_at
       FROM user_achievements ua JOIN achievements a ON a.code = ua.code
       WHERE ua.user_id = ? ORDER BY ua.earned_at DESC`,
    )
    .all(userId) as AchievementRow[];
}

export function allAchievements(): AchievementRow[] {
  return db.query("SELECT code, title, description, icon, tier FROM achievements ORDER BY rowid").all() as AchievementRow[];
}

export interface DayActivity {
  day: string;
  minutes: number;
  xp: number;
  lessons: number;
  reviews: number;
}

export function activityRange(userId: number, days: number): DayActivity[] {
  const rows = db
    .query("SELECT day, minutes, xp, lessons, reviews FROM activity WHERE user_id = ? AND day >= ?")
    .all(userId, shiftDay(-days + 1)) as DayActivity[];
  const map = new Map(rows.map((r) => [r.day, r]));
  const out: DayActivity[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const day = shiftDay(-i);
    out.push(map.get(day) ?? { day, minutes: 0, xp: 0, lessons: 0, reviews: 0 });
  }
  return out;
}

export function totals(userId: number): { minutes: number; xp: number; lessons: number; reviews: number; activeDays: number } {
  const row = db
    .query(
      `SELECT COALESCE(SUM(minutes),0) AS minutes, COALESCE(SUM(xp),0) AS xp,
              COALESCE(SUM(lessons),0) AS lessons, COALESCE(SUM(reviews),0) AS reviews,
              COUNT(*) AS activeDays
       FROM activity WHERE user_id = ?`,
    )
    .get(userId) as { minutes: number; xp: number; lessons: number; reviews: number; activeDays: number };
  return row;
}

export function skillBreakdown(userId: number): { language_code: string; skill: string; correct: number; total: number }[] {
  return db
    .query("SELECT language_code, skill, correct, total FROM skill_stats WHERE user_id = ?")
    .all(userId) as { language_code: string; skill: string; correct: number; total: number }[];
}

export function recentlyCompletedLessons(userId: number, limit = 5) {
  return db
    .query(
      `SELECT p.completed_at, p.best_score, le.title, le.kind, c.language_code, c.level
       FROM lesson_progress p
       JOIN lessons le ON le.id = p.lesson_id
       JOIN courses c ON c.id = le.course_id
       WHERE p.user_id = ? ORDER BY p.completed_at DESC LIMIT ?`,
    )
    .all(userId, limit) as {
    completed_at: string;
    best_score: number;
    title: string;
    kind: string;
    language_code: string;
    level: string;
  }[];
}

export function leaderboard(limit = 10) {
  return db
    .query("SELECT id, username, avatar, xp, streak FROM users ORDER BY xp DESC LIMIT ?")
    .all(limit) as { id: number; username: string; avatar: string; xp: number; streak: number }[];
}
