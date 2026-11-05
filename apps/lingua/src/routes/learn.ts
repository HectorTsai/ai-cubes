import { db } from "../db.ts";
import { html, raw, SafeHtml } from "../html.ts";
import { get, post, htmlResponse, redirect, jsonResponse, type Route, type Ctx } from "../router.ts";
import { renderPage } from "../views/layout.ts";
import { LESSON_KIND_META, levelBadge, progressBar } from "../views/ui.ts";
import { countDue, dueWords, ensureCards } from "../srs.ts";
import { activeLanguages, buildPlan, nextLesson } from "../recommend.ts";
import { addSkillStat, addXp, checkAchievements, levelFromXp, recordActivity, touchStreak, type Skill } from "../gamify.ts";
import { reviewCard, type Grade } from "../srs.ts";
import type { User } from "../auth.ts";

interface LessonFull {
  id: number;
  title: string;
  kind: string;
  minutes: number;
  xp: number;
  payload: string;
  course_id: number;
  language_code: string;
  level: string;
  flag: string;
  accent: string;
  speech_code: string;
}

function loadLesson(id: number): LessonFull | undefined {
  return db
    .query(
      `SELECT le.id, le.title, le.kind, le.minutes, le.xp, le.payload, le.course_id,
              c.language_code, c.level, l.flag, l.accent, l.speech_code
       FROM lessons le JOIN courses c ON c.id = le.course_id JOIN languages l ON l.code = c.language_code
       WHERE le.id = ?`,
    )
    .get(id) as LessonFull | undefined;
}

function findLessonByKind(userId: number, lang: string, kind: string): LessonFull | undefined {
  const row = db
    .query(
      `SELECT le.id FROM lessons le JOIN courses c ON c.id = le.course_id
       LEFT JOIN lesson_progress p ON p.lesson_id = le.id AND p.user_id = ?
       WHERE c.language_code = ? AND le.kind = ?
       ORDER BY (p.lesson_id IS NOT NULL) ASC, c.seq ASC, le.seq ASC LIMIT 1`,
    )
    .get(userId, lang, kind) as { id: number } | undefined;
  return row ? loadLesson(row.id) : undefined;
}

/** 把数据安全地嵌入 <script> 标签。 */
function jsonScript(id: string, data: unknown): SafeHtml {
  const json = JSON.stringify(data).replace(/</g, "\\u003c").replace(/>/g, "\\u003e");
  return html`<script id="${id}" type="application/json">${raw(json)}</script>`;
}

function studyShell(lesson: LessonFull, inner: SafeHtml, lessonId: number | null): SafeHtml {
  const k = LESSON_KIND_META[lesson.kind]!;
  return html`
    <div class="container container-narrow">
      <div class="study-top">
        <a class="btn btn-sm btn-ghost" href="/courses/${lesson.language_code}">← 退出</a>
        <div class="study-progress">
          <div class="row-between small" style="margin-bottom:5px">
            <span>${k.icon} ${lesson.title}</span>
            <span class="muted" id="study-count"></span>
          </div>
          ${progressBar(0)}
        </div>
        <span class="badge">+${lesson.xp} XP</span>
      </div>
      <div
        id="study"
        data-kind="${lesson.kind}"
        data-lesson-id="${lessonId ?? ""}"
        data-xp="${lesson.xp}"
        data-minutes="${lesson.minutes}"
        data-lang="${lesson.language_code}"
        data-speech="${lesson.speech_code}"
        data-accent="${lesson.accent}"
      >${inner}</div>
    </div>`;
}

function renderLessonPlayer(lesson: LessonFull): SafeHtml {
  const payload = JSON.parse(lesson.payload) as Record<string, unknown>;
  const kind = lesson.kind;

  if (kind === "vocab") {
    const level = String(payload.level ?? lesson.level);
    const words = db
      .query(
        "SELECT id, term, reading, meaning, pos, example, example_meaning AS exampleMeaning FROM vocabulary WHERE language_code = ? AND level = ? ORDER BY id",
      )
      .all(lesson.language_code, level);
    return studyShell(
      lesson,
      html`
        <div class="flashcard" id="flashcard">
          <div class="flashcard-inner">
            <div class="flashcard-face front">
              <div class="fc-term" id="fc-term"></div>
              <div class="fc-reading" id="fc-reading"></div>
              <div class="fc-hint">点击卡片查看释义</div>
            </div>
            <div class="flashcard-face back">
              <div class="fc-meaning" id="fc-meaning"></div>
              <div class="fc-example" id="fc-example"></div>
              <div class="fc-hint" id="fc-pos"></div>
            </div>
          </div>
        </div>
        <div class="grade-row" id="grade-row">
          <button class="grade-btn" data-g="0">重来<small>1 分钟</small></button>
          <button class="grade-btn" data-g="1">困难<small>稍后再练</small></button>
          <button class="grade-btn" data-g="2">良好<small>记住了</small></button>
          <button class="grade-btn" data-g="3">简单<small>太轻松</small></button>
        </div>
        ${jsonScript("study-data", { words })}`,
      lesson.id,
    );
  }

  if (kind === "grammar") {
    const questions = payload.questions as unknown[];
    return studyShell(
      lesson,
      html`
        <div class="card card-pad">
          <div class="row-between small muted"><span id="quiz-idx"></span><span id="quiz-score"></span></div>
          <div class="quiz-q" id="quiz-q" style="margin-top:12px"></div>
          <div class="quiz-options" id="quiz-options"></div>
          <div class="quiz-explain hidden" id="quiz-explain"></div>
          <div style="margin-top:18px;text-align:right">
            <button class="btn btn-primary hidden" id="quiz-next">下一题 →</button>
          </div>
        </div>
        ${jsonScript("study-data", { questions })}`,
      lesson.id,
    );
  }

  if (kind === "listening") {
    const items = payload.items as unknown[];
    return studyShell(
      lesson,
      html`
        <div class="card card-pad">
          <div class="row-between small muted"><span id="quiz-idx"></span><span id="quiz-score"></span></div>
          <div class="audio-box" style="margin:14px 0">
            <button class="play-btn" id="play-btn" title="播放音频">▶</button>
            <div class="muted small">点击播放，仔细听清楚哦</div>
            <div class="hidden" id="audio-transcript" style="text-align:center">
              <div style="font-weight:700;font-size:16px"></div>
            </div>
          </div>
          <div class="quiz-q" id="quiz-q" style="font-size:18px"></div>
          <div class="quiz-options" id="quiz-options"></div>
          <button class="btn btn-ghost btn-sm" id="reveal-btn" style="margin-top:14px">显示原文</button>
          <div class="quiz-explain hidden" id="quiz-explain"></div>
          <div style="margin-top:18px;text-align:right">
            <button class="btn btn-primary hidden" id="quiz-next">下一题 →</button>
          </div>
        </div>
        ${jsonScript("study-data", { items })}`,
      lesson.id,
    );
  }

  // speaking
  const items = payload.items as unknown[];
  return studyShell(
    lesson,
    html`
      <div class="card card-pad center">
        <div class="row-between small muted"><span id="quiz-idx"></span><span id="quiz-score"></span></div>
        <div style="margin:22px 0">
          <div class="speak-target" id="speak-target"></div>
          <div class="speak-reading" id="speak-reading"></div>
          <div class="muted small" id="speak-translation" style="margin-top:8px"></div>
        </div>
        <div class="row" style="justify-content:center;gap:16px;margin-bottom:16px">
          <button class="btn btn-ghost" id="listen-btn">🔊 听示范</button>
          <button class="mic-btn" id="mic-btn" title="点击开始跟读">🎤</button>
        </div>
        <div class="muted small" id="mic-hint">点击麦克风，跟着示范朗读这句话</div>
        <div class="transcript" id="transcript" style="margin-top:12px"></div>
        <div id="speak-result" style="margin-top:14px"></div>
        <div style="margin-top:18px">
          <button class="btn btn-primary hidden" id="quiz-next">下一句 →</button>
        </div>
      </div>
      ${jsonScript("study-data", { items })}`,
    lesson.id,
  );
}

function resolveFocusLevel(userId: number, lang: string): string {
  return nextLesson(userId, lang)?.level ?? "A1";
}

export function learnRoutes(): Route[] {
  return [
    get("/learn", (ctx) => {
      const user = ctx.user;
      if (!user) {
        return htmlResponse(
          renderPage(ctx, {
            title: "学习中心",
            active: "learn",
            body: html`<div class="container empty-state">
              <div class="empty-emoji">🎯</div>
              <h1>登录后开始学习</h1>
              <p class="muted">学习中心包含单词记忆、语法练习、听力训练与口语跟读。</p>
              <a class="btn btn-primary btn-lg" href="/login">登录 / 注册</a>
            </div>`,
          }),
        );
      }

      const plan = buildPlan(user);
      const due = countDue(user.id);
      const active = activeLanguages(user.id);
      const modules = [
        { kind: "vocab", title: "单词记忆", icon: "🃏", desc: "基于记忆曲线的闪卡复习，记得牢、忘得慢。", href: "/learn/vocab", count: due, accent: "#f97316" },
        { kind: "grammar", title: "语法练习", icon: "✏️", desc: "精编语法题即时讲解，把规则变成语感。", href: "/learn/grammar", count: 0, accent: "#3b82f6" },
        { kind: "listening", title: "听力训练", icon: "🎧", desc: "真人语音朗读，听懂真实场景中的每一句。", href: "/learn/listening", count: 0, accent: "#8b5cf6" },
        { kind: "speaking", title: "口语跟读", icon: "🎤", desc: "语音识别打分，敢开口、说标准。", href: "/learn/speaking", count: 0, accent: "#10b981" },
      ];

      const langChips = db
        .query("SELECT code, name, flag, accent FROM languages ORDER BY sort")
        .all() as { code: string; name: string; flag: string; accent: string }[];

      return htmlResponse(
        renderPage(ctx, {
          title: "学习中心",
          active: "learn",
          body: html`
            <div class="container">
              <h1>🎯 学习中心</h1>
              <p class="muted">${plan.isNew ? "从下方选择一个模块，开启你的多语种之旅。" : `今天也要加油，${user.username}！`}</p>

              ${plan.items.length > 0
                ? html`<section class="section">
                    <div class="section-title" style="margin-bottom:14px">🧭 今日个性化学习计划</div>
                    <div class="grid grid-2">
                      ${plan.items.map(
                        (r) => html`<a class="card card-hover card-pad module-card" href="${r.href}" style="--accent:${r.accent}">
                          <span class="module-count badge">${r.tag}</span>
                          <span class="module-icon">${r.icon}</span>
                          <h3>${r.title}</h3>
                          <p>${r.reason}</p>
                          <div class="row small muted" style="gap:14px">
                            <span>⏱ ${r.minutes} 分钟</span><span>⭐ +${r.xp} XP</span>
                          </div>
                        </a>`,
                      )}
                    </div>
                  </section>`
                : null}

              <section class="section">
                <div class="section-title" style="margin-bottom:14px">🧩 互动学习模块</div>
                <div class="grid grid-2">
                  ${modules.map(
                    (m) => html`<a class="card card-hover card-pad module-card" href="${m.href}" style="--accent:${m.accent}">
                      ${m.count > 0 ? html`<span class="module-count badge" style="background:${m.accent};color:#fff">${m.count} 待复习</span>` : null}
                      <span class="module-icon">${m.icon}</span>
                      <h3>${m.title}</h3>
                      <p>${m.desc}</p>
                      <span class="btn btn-sm btn-ghost">开始练习 →</span>
                    </a>`,
                  )}
                </div>
              </section>

              <section class="section">
                <div class="section-title" style="margin-bottom:14px">🌐 我的语言</div>
                <div class="pill-tabs">
                  ${langChips.map(
                    (l) => html`<a href="/courses/${l.code}" class="${active.includes(l.code) ? "active" : ""}">${l.flag} ${l.name}${active.includes(l.code) ? " · 学习中" : ""}</a>`,
                  )}
                </div>
              </section>
            </div>
          `,
        }),
      );
    }),

    get("/learn/vocab", (ctx) => {
      const user = ctx.user;
      if (!user) return redirect("/login");
      const langParam = ctx.query.get("lang");
      const levelParam = ctx.query.get("level");

      let words;
      let lessonRef: LessonFull;

      if (langParam) {
        const level = levelParam || resolveFocusLevel(user.id, langParam);
        ensureCards(user.id, langParam, level);
        words = db
          .query(
            "SELECT id, term, reading, meaning, pos, example, example_meaning AS exampleMeaning FROM vocabulary WHERE language_code = ? AND level = ? ORDER BY id",
          )
          .all(langParam, level);
      } else {
        words = dueWords(user.id, undefined, 20);
        if (words.length === 0) {
          const focus = activeLanguages(user.id)[0] ?? "en";
          const level = resolveFocusLevel(user.id, focus);
          ensureCards(user.id, focus, level);
          words = db
            .query(
              "SELECT id, term, reading, meaning, pos, example, example_meaning AS exampleMeaning FROM vocabulary WHERE language_code = ? AND level = ? ORDER BY id",
            )
            .all(focus, level);
        }
      }

      const lang0 = langParam || (words[0] as { language_code?: string } | undefined)?.language_code || "en";
      const meta = db.query("SELECT flag, accent, speech_code, level FROM languages l LEFT JOIN courses c ON c.language_code=l.code WHERE l.code=?").get(lang0) as
        | { flag: string; accent: string; speech_code: string; level: string | null }
        | undefined;

      lessonRef = {
        id: 0,
        title: `单词记忆 · ${langParam ? lang0.toUpperCase() : "到期复习"}`,
        kind: "vocab",
        minutes: Math.max(5, Math.ceil(words.length / 2)),
        xp: words.length * 2,
        payload: "{}",
        course_id: 0,
        language_code: lang0,
        level: levelParam || meta?.level || "A1",
        flag: meta?.flag ?? "🌐",
        accent: meta?.accent ?? "#5b6cff",
        speech_code: meta?.speech_code ?? "en-US",
      };

      const k = LESSON_KIND_META.vocab!;
      return htmlResponse(
        renderPage(ctx, {
          title: "单词记忆",
          active: "learn",
          body: html`
            <div class="container container-narrow">
              <div class="study-top">
                <a class="btn btn-sm btn-ghost" href="/learn">← 返回</a>
                <div class="study-progress">
                  <div class="row-between small" style="margin-bottom:5px">
                    <span>${k.icon} ${lessonRef.title}</span>
                    <span class="muted" id="study-count"></span>
                  </div>
                  ${progressBar(0)}
                </div>
                <span class="badge">共 ${words.length} 词</span>
              </div>
              ${words.length === 0
                ? html`<div class="empty-state"><div class="empty-emoji">✅</div><h2>今天没有到期单词</h2><p class="muted">去学习新课时，或明天再来复习吧。</p><a class="btn btn-primary" href="/learn">返回学习中心</a></div>`
                : html`<div
                    id="study"
                    data-kind="vocab"
                    data-lesson-id=""
                    data-xp="0"
                    data-minutes="${lessonRef.minutes}"
                    data-lang="${lang0}"
                    data-speech="${lessonRef.speech_code}"
                    data-accent="${lessonRef.accent}"
                  >
                    <div class="flashcard" id="flashcard">
                      <div class="flashcard-inner">
                        <div class="flashcard-face front">
                          <div class="fc-term" id="fc-term"></div>
                          <div class="fc-reading" id="fc-reading"></div>
                          <div class="fc-hint">点击卡片查看释义</div>
                        </div>
                        <div class="flashcard-face back">
                          <div class="fc-meaning" id="fc-meaning"></div>
                          <div class="fc-example" id="fc-example"></div>
                          <div class="fc-hint" id="fc-pos"></div>
                        </div>
                      </div>
                    </div>
                    <div class="grade-row" id="grade-row">
                      <button class="grade-btn" data-g="0">重来<small>1 分钟</small></button>
                      <button class="grade-btn" data-g="1">困难<small>稍后再练</small></button>
                      <button class="grade-btn" data-g="2">良好<small>记住了</small></button>
                      <button class="grade-btn" data-g="3">简单<small>太轻松</small></button>
                    </div>
                    ${jsonScript("study-data", { words })}
                  </div>`}
            </div>
          `,
        }),
      );
    }),

    get("/lesson/:id", (ctx) => {
      const user = ctx.user;
      if (!user) return redirect("/login?err=" + encodeURIComponent("请先登录后再开始学习"));
      const lesson = loadLesson(Number(ctx.params.id));
      if (!lesson) return htmlResponse(renderPage(ctx, { title: "课时不存在", active: "learn", body: html`<div class="container empty-state"><div class="empty-emoji">🧭</div><h1>课时不存在</h1><a class="btn btn-primary" href="/courses">浏览课程</a></div>` }));
      return htmlResponse(renderPage(ctx, { title: lesson.title, active: "learn", body: renderLessonPlayer(lesson) }));
    }),

    ...["grammar", "listening", "speaking"].map((kind) =>
      get(`/learn/${kind}`, (ctx: Ctx) => {
        const user = ctx.user;
        if (!user) return redirect("/login");
        const lang = ctx.query.get("lang") || activeLanguages(user.id)[0] || "en";
        const lesson = findLessonByKind(user.id, lang, kind);
        if (!lesson) {
          return htmlResponse(
            renderPage(ctx, {
              title: "暂无内容",
              active: "learn",
              body: html`<div class="container empty-state"><div class="empty-emoji">📭</div><h2>该语种暂无${LESSON_KIND_META[kind]!.label}内容</h2><a class="btn btn-primary" href="/learn">返回学习中心</a></div>`,
            }),
          );
        }
        return htmlResponse(renderPage(ctx, { title: lesson.title, active: "learn", body: renderLessonPlayer(lesson) }));
      }),
    ),

    // ---- API ----
    post("/api/review", async (ctx) => {
      const user = ctx.user;
      if (!user) return jsonResponse({ error: "unauthorized" }, 401);
      const body = (await ctx.req.json()) as { vocabId: number; grade: number; lang: string };
      const grade = Math.max(0, Math.min(3, Number(body.grade))) as Grade;
      const vocabId = Number(body.vocabId);
      if (!db.query("SELECT 1 FROM vocabulary WHERE id = ?").get(vocabId)) {
        return jsonResponse({ error: "unknown_vocab" }, 404);
      }
      reviewCard(user.id, vocabId, grade);

      const correct = grade >= 2 ? 1 : 0;
      addSkillStat(user.id, body.lang, "vocab", correct, 1);
      addXp(user.id, correct ? 2 : 1);
      recordActivity(user.id, { reviews: 1, xp: correct ? 2 : 1, minutes: 1, lessons: 0 });
      touchStreak(user.id);

      const fresh = db.query("SELECT * FROM users WHERE id = ?").get(user.id) as User;
      const earned = checkAchievements(fresh);
      return jsonResponse({
        ok: true,
        xp: fresh.xp,
        level: levelFromXp(fresh.xp),
        due: countDue(user.id),
        earned,
      });
    }),

    post("/api/complete", async (ctx) => {
      const user = ctx.user;
      if (!user) return jsonResponse({ error: "unauthorized" }, 401);
      const body = (await ctx.req.json()) as {
        lessonId?: number | null;
        skill: string;
        correct: number;
        total: number;
        minutes?: number;
        xp?: number;
        lang?: string;
      };
      const lesson = body.lessonId ? loadLesson(Number(body.lessonId)) : undefined;
      const lang = body.lang || lesson?.language_code || "en";
      const SKILLS: Skill[] = ["vocab", "grammar", "listening", "speaking"];
      const skill: Skill = SKILLS.includes(body.skill as Skill)
        ? (body.skill as Skill)
        : ((lesson?.kind as Skill) ?? "vocab");
      const correct = Math.max(0, Number(body.correct) || 0);
      const total = Math.max(1, Number(body.total) || 1);
      const score = Math.round((correct / total) * 100);

      if (lesson) {
        db.query(
          `INSERT INTO lesson_progress (user_id, lesson_id, status, best_score, attempts, completed_at)
           VALUES (?,?,?,?,?,?)
           ON CONFLICT(user_id, lesson_id) DO UPDATE SET
             best_score = MAX(best_score, excluded.best_score),
             attempts = attempts + 1,
             completed_at = excluded.completed_at`,
        ).run(user.id, lesson.id, "completed", score, 1, new Date().toISOString());
      }

      addSkillStat(user.id, lang, skill, correct, total);
      const gained = body.xp ?? lesson?.xp ?? 20;
      addXp(user.id, gained);
      recordActivity(user.id, {
        xp: gained,
        minutes: body.minutes ?? lesson?.minutes ?? 8,
        lessons: lesson ? 1 : 0,
        reviews: skill === "vocab" ? total : 0,
      });
      touchStreak(user.id);

      const fresh = db.query("SELECT * FROM users WHERE id = ?").get(user.id) as User;
      const earned = checkAchievements(fresh);
      return jsonResponse({
        ok: true,
        score,
        xp: fresh.xp,
        level: levelFromXp(fresh.xp),
        streak: fresh.streak,
        earned,
      });
    }),
  ];
}
