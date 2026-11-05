import { db } from "./db.ts";

export type Grade = 0 | 1 | 2 | 3; // 0=重来 1=困难 2=良好 3=简单

const DAY = 86400_000;
const nowIso = () => new Date().toISOString();

/** 确保某语种某等级的词汇都已加入该用户的复习卡组。 */
export function ensureCards(userId: number, languageCode: string, level: string): void {
  db.query(
    `INSERT OR IGNORE INTO srs_cards (user_id, vocab_id, ease, interval, reps, lapses, due_at)
     SELECT ?, id, 2.5, 0, 0, 0, ? FROM vocabulary WHERE language_code = ? AND level = ?`,
  ).run(userId, nowIso(), languageCode, level);
}

interface Card {
  vocab_id: number;
  ease: number;
  interval: number;
  reps: number;
  lapses: number;
}

/** 应用一次复习评分，更新记忆曲线。 */
export function reviewCard(userId: number, vocabId: number, grade: Grade): void {
  const card = db
    .query("SELECT vocab_id, ease, interval, reps, lapses FROM srs_cards WHERE user_id = ? AND vocab_id = ?")
    .get(userId, vocabId) as Card | undefined;

  let { ease, interval, reps, lapses } = card ?? {
    vocab_id: vocabId,
    ease: 2.5,
    interval: 0,
    reps: 0,
    lapses: 0,
  };

  if (grade === 0) {
    reps = 0;
    lapses += 1;
    ease = Math.max(1.3, ease - 0.2);
    interval = 0; // 当天再练
  } else if (grade === 1) {
    ease = Math.max(1.3, ease - 0.15);
    interval = interval === 0 ? 1 : Math.max(1, Math.round(interval * 1.2));
    reps += 1;
  } else if (grade === 2) {
    interval = reps === 0 ? 1 : reps === 1 ? 3 : Math.round(interval * ease);
    reps += 1;
  } else {
    ease = Math.min(3.0, ease + 0.15);
    interval = reps === 0 ? 2 : reps === 1 ? 5 : Math.round(interval * ease * 1.3);
    reps += 1;
  }

  const dueAt = new Date(Date.now() + (interval === 0 ? 10 * 60_000 : interval * DAY)).toISOString();

  db.query(
    `INSERT INTO srs_cards (user_id, vocab_id, ease, interval, reps, lapses, due_at)
     VALUES (?,?,?,?,?,?,?)
     ON CONFLICT(user_id, vocab_id) DO UPDATE SET
       ease = excluded.ease, interval = excluded.interval, reps = excluded.reps,
       lapses = excluded.lapses, due_at = excluded.due_at`,
  ).run(userId, vocabId, ease, interval, reps, lapses, dueAt);
}

export interface DueWord {
  vocab_id: number;
  term: string;
  reading: string;
  meaning: string;
  pos: string;
  example: string;
  exampleMeaning: string;
  language_code: string;
  level: string;
}

/** 取得到期的复习卡（可按语种过滤）。 */
export function dueWords(userId: number, languageCode?: string, limit = 20): DueWord[] {
  const params: unknown[] = [userId, nowIso()];
  let sql = `SELECT v.id AS vocab_id, v.term, v.reading, v.meaning, v.pos, v.example,
                    v.example_meaning AS exampleMeaning, v.language_code, v.level
             FROM srs_cards c JOIN vocabulary v ON v.id = c.vocab_id
             WHERE c.user_id = ? AND c.due_at <= ?`;
  if (languageCode) {
    sql += " AND v.language_code = ?";
    params.push(languageCode);
  }
  sql += " ORDER BY c.due_at ASC LIMIT ?";
  params.push(limit);
  return db.query(sql).all(...(params as never[])) as DueWord[];
}

export function countDue(userId: number, languageCode?: string): number {
  const params: unknown[] = [userId, nowIso()];
  let sql = `SELECT COUNT(*) AS n FROM srs_cards c JOIN vocabulary v ON v.id = c.vocab_id
             WHERE c.user_id = ? AND c.due_at <= ?`;
  if (languageCode) {
    sql += " AND v.language_code = ?";
    params.push(languageCode);
  }
  return (db.query(sql).get(...(params as never[])) as { n: number }).n;
}

export function learnedWordCount(userId: number, languageCode?: string): number {
  const params: unknown[] = [userId, 1];
  let sql = `SELECT COUNT(*) AS n FROM srs_cards c JOIN vocabulary v ON v.id = c.vocab_id
             WHERE c.user_id = ? AND c.reps >= ?`;
  if (languageCode) {
    sql += " AND v.language_code = ?";
    params.push(languageCode);
  }
  return (db.query(sql).get(...(params as never[])) as { n: number }).n;
}
