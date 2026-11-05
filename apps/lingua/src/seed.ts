import { db, isSeeded } from "./db.ts";
import { ACHIEVEMENTS, COURSES, LANGUAGES, VOCABULARY } from "./content.ts";
import { hashPassword } from "./auth.ts";

const now = () => new Date().toISOString();

export function seedIfEmpty(): void {
  // 语言、课程、词汇、成就属于静态内容，独立于用户数据写入。
  const langCount = (db.query("SELECT COUNT(*) AS n FROM languages").get() as { n: number }).n;
  if (langCount === 0) {
    seedContent();
  }
  seedDemoUsers();
}

function seedContent(): void {
  const insertLang = db.prepare(
    "INSERT INTO languages (code, name, native_name, flag, speech_code, accent, description, sort) VALUES (?,?,?,?,?,?,?,?)",
  );
  const insertCourse = db.prepare(
    "INSERT INTO courses (language_code, level, title, subtitle, summary, emoji, seq) VALUES (?,?,?,?,?,?,?) RETURNING id",
  );
  const insertLesson = db.prepare(
    "INSERT INTO lessons (course_id, seq, title, kind, minutes, xp, payload) VALUES (?,?,?,?,?,?,?)",
  );
  const insertVocab = db.prepare(
    "INSERT INTO vocabulary (language_code, level, term, reading, meaning, pos, example, example_meaning) VALUES (?,?,?,?,?,?,?,?)",
  );
  const insertAch = db.prepare(
    "INSERT INTO achievements (code, title, description, icon, tier) VALUES (?,?,?,?,?)",
  );

  const tx = db.transaction(() => {
    LANGUAGES.forEach((lang, i) => {
      insertLang.run(
        lang.code,
        lang.name,
        lang.nativeName,
        lang.flag,
        lang.speechCode,
        lang.accent,
        lang.description,
        i,
      );

      const courses = COURSES[lang.code] ?? [];
      courses.forEach((course, ci) => {
        const row = insertCourse.get(
          lang.code,
          course.level,
          course.title,
          course.subtitle,
          course.summary,
          course.emoji,
          ci,
        ) as { id: number };
        course.lessons.forEach((lesson, li) => {
          insertLesson.run(
            row.id,
            li,
            lesson.title,
            lesson.kind,
            lesson.minutes,
            lesson.xp,
            JSON.stringify(lesson.payload),
          );
        });
      });

      const levels = VOCABULARY[lang.code] ?? {};
      for (const [level, words] of Object.entries(levels)) {
        for (const w of words) {
          insertVocab.run(
            lang.code,
            level,
            w.term,
            w.reading,
            w.meaning,
            w.pos,
            w.example,
            w.exampleMeaning,
          );
        }
      }
    });

    for (const a of ACHIEVEMENTS) {
      insertAch.run(a.code, a.title, a.description, a.icon, a.tier);
    }
  });

  tx();
}

function seedDemoUsers(): void {
  const count = (db.query("SELECT COUNT(*) AS n FROM users").get() as { n: number }).n;
  if (count > 0) return;

  const hash = hashPassword("demo1234");
  const insertUser = db.prepare(
    "INSERT INTO users (email, username, password_hash, avatar, bio, xp, streak, longest_streak, last_active, created_at) VALUES (?,?,?,?,?,?,?,?,?,?) RETURNING id",
  );

  const demo = [
    { email: "demo@lingua.app", username: "学习者小李", avatar: "🦊", bio: "正在同时挑战英语和日语，一起加油！", xp: 420, streak: 5 },
    { email: "hana@lingua.app", username: "花花", avatar: "🐰", bio: "日语 N3 备考中，喜欢看动漫学日语。", xp: 980, streak: 12 },
    { email: "kenji@lingua.app", username: "Kenji", avatar: "🐼", bio: "想用中文和韩语交朋友。", xp: 260, streak: 2 },
  ];

  const ids: number[] = [];
  for (const u of demo) {
    const row = insertUser.get(
      u.email,
      u.username,
      hash,
      u.avatar,
      u.bio,
      u.xp,
      u.streak,
      u.streak,
      new Date().toISOString().slice(0, 10),
      now(),
    ) as { id: number };
    ids.push(row.id);
  }

  const insertPost = db.prepare(
    "INSERT INTO posts (user_id, language_code, body, created_at) VALUES (?,?,?,?) RETURNING id",
  );
  const posts: Array<[number, string, string]> = [
    [ids[1]!, "ja", "今天把「て形」的用法彻底弄懂了！原来口语里这么常用，感觉日语突然顺了好多 🎉"],
    [ids[0]!, "en", "打卡第 5 天～ 现在完成时和一般过去时的区别总算搞清楚了。坚持真的有用！"],
    [ids[2]!, "ko", "有人一起练韩语口语吗？我的弱项是收音发音，想找人互相纠正。😅"],
  ];
  const postIds: number[] = [];
  for (const [uid, lang, body] of posts) {
    const row = insertPost.get(uid, lang, body, now()) as { id: number };
    postIds.push(row.id);
  }

  const insertComment = db.prepare(
    "INSERT INTO comments (post_id, user_id, body, created_at) VALUES (?,?,?,?)",
  );
  insertComment.run(postIds[0]!, ids[0]!, "同感！我当时也是卡在这里，多练几遍就顺了。", now());
  insertComment.run(postIds[0]!, ids[2]!, "学到了，谢谢分享～", now());
  insertComment.run(postIds[1]!, ids[1]!, "第 5 天就掌握这个，很厉害了！", now());

  const likePost = db.prepare("INSERT OR IGNORE INTO post_likes (post_id, user_id) VALUES (?,?)");
  likePost.run(postIds[0]!, ids[0]!);
  likePost.run(postIds[0]!, ids[2]!);
  likePost.run(postIds[1]!, ids[1]!);
}

export { isSeeded };
