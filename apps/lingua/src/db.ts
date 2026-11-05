import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

const DB_PATH = process.env.LINGUA_DB || join(import.meta.dir, "..", "data", "lingua.db");

mkdirSync(dirname(DB_PATH), { recursive: true });

export const db = new Database(DB_PATH, { create: true });
db.exec("PRAGMA journal_mode = WAL;");
db.exec("PRAGMA foreign_keys = ON;");
db.exec("PRAGMA busy_timeout = 5000;");

export function migrate(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      email         TEXT NOT NULL UNIQUE,
      username      TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      avatar        TEXT NOT NULL DEFAULT '',
      bio           TEXT NOT NULL DEFAULT '',
      native_lang   TEXT NOT NULL DEFAULT 'zh',
      xp            INTEGER NOT NULL DEFAULT 0,
      streak        INTEGER NOT NULL DEFAULT 0,
      longest_streak INTEGER NOT NULL DEFAULT 0,
      last_active   TEXT,
      created_at    TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS languages (
      code        TEXT PRIMARY KEY,
      name        TEXT NOT NULL,
      native_name TEXT NOT NULL,
      flag        TEXT NOT NULL,
      speech_code TEXT NOT NULL,
      accent      TEXT NOT NULL DEFAULT '#5b6cff',
      description TEXT NOT NULL DEFAULT '',
      sort        INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS courses (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      language_code TEXT NOT NULL REFERENCES languages(code),
      level         TEXT NOT NULL,
      title         TEXT NOT NULL,
      subtitle      TEXT NOT NULL DEFAULT '',
      summary       TEXT NOT NULL DEFAULT '',
      emoji         TEXT NOT NULL DEFAULT '📘',
      seq           INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS lessons (
      id        INTEGER PRIMARY KEY AUTOINCREMENT,
      course_id INTEGER NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
      seq       INTEGER NOT NULL DEFAULT 0,
      title     TEXT NOT NULL,
      kind      TEXT NOT NULL,
      minutes   INTEGER NOT NULL DEFAULT 10,
      xp        INTEGER NOT NULL DEFAULT 20,
      payload   TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS vocabulary (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      language_code   TEXT NOT NULL,
      level           TEXT NOT NULL,
      term            TEXT NOT NULL,
      reading         TEXT NOT NULL DEFAULT '',
      meaning         TEXT NOT NULL,
      pos             TEXT NOT NULL DEFAULT '',
      example         TEXT NOT NULL DEFAULT '',
      example_meaning TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS srs_cards (
      user_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      vocab_id INTEGER NOT NULL REFERENCES vocabulary(id) ON DELETE CASCADE,
      ease     REAL NOT NULL DEFAULT 2.5,
      interval INTEGER NOT NULL DEFAULT 0,
      reps     INTEGER NOT NULL DEFAULT 0,
      lapses   INTEGER NOT NULL DEFAULT 0,
      due_at   TEXT NOT NULL,
      PRIMARY KEY (user_id, vocab_id)
    );

    CREATE TABLE IF NOT EXISTS lesson_progress (
      user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      lesson_id    INTEGER NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
      status       TEXT NOT NULL DEFAULT 'completed',
      best_score   INTEGER NOT NULL DEFAULT 0,
      attempts     INTEGER NOT NULL DEFAULT 0,
      completed_at TEXT NOT NULL,
      PRIMARY KEY (user_id, lesson_id)
    );

    CREATE TABLE IF NOT EXISTS skill_stats (
      user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      language_code TEXT NOT NULL,
      skill         TEXT NOT NULL,
      correct       INTEGER NOT NULL DEFAULT 0,
      total         INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (user_id, language_code, skill)
    );

    CREATE TABLE IF NOT EXISTS activity (
      user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      day        TEXT NOT NULL,
      minutes    INTEGER NOT NULL DEFAULT 0,
      xp         INTEGER NOT NULL DEFAULT 0,
      lessons    INTEGER NOT NULL DEFAULT 0,
      reviews    INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (user_id, day)
    );

    CREATE TABLE IF NOT EXISTS achievements (
      code        TEXT PRIMARY KEY,
      title       TEXT NOT NULL,
      description TEXT NOT NULL,
      icon        TEXT NOT NULL,
      tier        TEXT NOT NULL DEFAULT 'bronze'
    );

    CREATE TABLE IF NOT EXISTS user_achievements (
      user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      code      TEXT NOT NULL REFERENCES achievements(code),
      earned_at TEXT NOT NULL,
      PRIMARY KEY (user_id, code)
    );

    CREATE TABLE IF NOT EXISTS posts (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      language_code TEXT NOT NULL DEFAULT '',
      body          TEXT NOT NULL,
      created_at    TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS post_likes (
      post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      PRIMARY KEY (post_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS comments (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      post_id    INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
      user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      body       TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_lessons_course ON lessons(course_id);
    CREATE INDEX IF NOT EXISTS idx_courses_lang ON courses(language_code, seq);
    CREATE INDEX IF NOT EXISTS idx_vocab_lang ON vocabulary(language_code, level);
    CREATE INDEX IF NOT EXISTS idx_srs_due ON srs_cards(user_id, due_at);
    CREATE INDEX IF NOT EXISTS idx_activity_user ON activity(user_id, day);
    CREATE INDEX IF NOT EXISTS idx_posts_created ON posts(created_at);
  `);
}

export function isSeeded(): boolean {
  const row = db.query("SELECT COUNT(*) AS n FROM languages").get() as { n: number };
  return row.n > 0;
}
