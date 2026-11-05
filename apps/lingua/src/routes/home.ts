import { db } from "../db.ts";
import { html } from "../html.ts";
import { get, htmlResponse, redirect, type Route } from "../router.ts";
import { renderPage } from "../views/layout.ts";
import { LESSON_KIND_META, levelBadge, progressBar, langMeta } from "../views/ui.ts";
import { activeLanguages } from "../recommend.ts";

interface LangRow {
  code: string;
  name: string;
  native_name: string;
  flag: string;
  accent: string;
  description: string;
  speech_code: string;
  words: number;
  courses: number;
  lessons: number;
}

export function langStats(): LangRow[] {
  return db
    .query(
      `SELECT l.code, l.name, l.native_name, l.flag, l.accent, l.description, l.speech_code,
        (SELECT COUNT(*) FROM vocabulary v WHERE v.language_code = l.code) AS words,
        (SELECT COUNT(*) FROM courses c WHERE c.language_code = l.code) AS courses,
        (SELECT COUNT(*) FROM lessons le JOIN courses c ON c.id = le.course_id WHERE c.language_code = l.code) AS lessons
       FROM languages l ORDER BY l.sort`,
    )
    .all() as LangRow[];
}

const FEATURES = [
  { icon: "🪜", title: "分级课程体系", desc: "对标 CEFR / JLPT 等标准，从 A1 到 B1 逐级进阶，路径清晰不迷路。" },
  { icon: "🧩", title: "四大互动模块", desc: "单词记忆、语法练习、口语跟读、听力训练，多维度打磨语言能力。" },
  { icon: "📈", title: "学习进度追踪", desc: "XP、连击、热力图与技能雷达，量化每一次进步。" },
  { icon: "🧭", title: "个性化学习路径", desc: "基于你的薄弱项与记忆曲线，自动生成今日学习计划。" },
  { icon: "💬", title: "社区交流", desc: "发布学习打卡、交流心得，和同好一起坚持下去。" },
  { icon: "🏅", title: "成就激励系统", desc: "12 枚成就徽章与排行榜，把坚持变成看得见的奖励。" },
];

function courseProgressFor(userId: number, courseId: number): { done: number; total: number } {
  const total = (db.query("SELECT COUNT(*) AS n FROM lessons WHERE course_id = ?").get(courseId) as { n: number }).n;
  const done = (
    db
      .query(
        "SELECT COUNT(*) AS n FROM lesson_progress p JOIN lessons le ON le.id = p.lesson_id WHERE p.user_id = ? AND le.course_id = ?",
      )
      .get(userId, courseId) as { n: number }
  ).n;
  return { done, total };
}

export function homeRoutes(): Route[] {
  return [
    get("/", (ctx) => {
      const langs = langStats();
      const user = ctx.user;
      const active = user ? activeLanguages(user.id) : [];

      return htmlResponse(
        renderPage(ctx, {
          title: "首页",
          active: "home",
          body: html`
            <div class="container">
              <section class="hero">
                <span class="hero-emoji">🌍</span>
                <h1>沉浸式多语种学习，<br />从今天开始说世界。</h1>
                <p>英语、日语、韩语、西班牙语、法语一站式学习。分级课程 + 互动练习 + 智能推荐，让坚持变得轻松有趣。</p>
                <div class="row wrap">
                  ${user
                    ? html`<a class="btn btn-lg btn-ghost" href="/learn" style="background:#fff;color:#4f5dff">🎯 进入学习中心</a>`
                    : html`<a class="btn btn-lg btn-ghost" href="/register" style="background:#fff;color:#4f5dff">🚀 免费开始学习</a>`}
                  <a class="btn btn-lg btn-ghost" href="/courses">浏览全部课程</a>
                </div>
                <div class="hero-badges">
                  ${langs.map((l) => html`<span>${l.flag} ${l.name}</span>`)}
                </div>
              </section>

              <section class="section" style="margin-top:30px">
                <div class="section-head">
                  <div>
                    <div class="section-title">🌐 选择你想学的语言</div>
                    <p class="muted small" style="margin:0">每个语种都已准备好分级课程与互动练习。</p>
                  </div>
                </div>
                <div class="grid grid-3">
                  ${langs.map(
                    (l) => html`<a class="card card-hover lang-card" href="/courses/${l.code}" style="--accent:${l.accent}">
                      <div class="lang-head">
                        <span class="lang-flag">${l.flag}</span>
                        <div>
                          <div class="lang-name">${l.name}</div>
                          <div class="lang-native">${l.native_name}</div>
                        </div>
                        ${active.includes(l.code) ? html`<span class="badge" style="margin-left:auto">学习中</span>` : null}
                      </div>
                      <div class="lang-desc">${l.description}</div>
                      <div class="lang-stats">
                        <span><b>${l.courses}</b> 门课程</span>
                        <span><b>${l.lessons}</b> 个课时</span>
                        <span><b>${l.words}</b> 词汇</span>
                      </div>
                    </a>`,
                  )}
                </div>
              </section>

              <section class="section">
                <div class="section-title" style="margin-bottom:16px">✨ 平台核心能力</div>
                <div class="grid grid-3">
                  ${FEATURES.map(
                    (f) => html`<div class="card card-pad">
                      <div style="font-size:28px">${f.icon}</div>
                      <h3 style="margin-top:8px">${f.title}</h3>
                      <p class="muted small" style="margin:0">${f.desc}</p>
                    </div>`,
                  )}
                </div>
              </section>

              <section class="section">
                <div class="card card-pad" style="background:linear-gradient(120deg,#f5f6ff,#eef7ff)">
                  <div class="row-between wrap">
                    <div>
                      <h2 style="margin-bottom:6px">准备好开始了吗？</h2>
                      <p class="muted" style="margin:0">注册只需 10 秒，立刻获得专属学习计划与成就系统。</p>
                    </div>
                    <a class="btn btn-primary btn-lg" href="${user ? "/learn" : "/register"}">${user ? "继续学习 →" : "免费注册 →"}</a>
                  </div>
                </div>
              </section>
            </div>
          `,
        }),
      );
    }),

    get("/courses", (ctx) => {
      const langs = langStats();
      const user = ctx.user;
      const filter = ctx.query.get("lang");

      return htmlResponse(
        renderPage(ctx, {
          title: "课程中心",
          active: "courses",
          body: html`
            <div class="container">
              <h1>📚 分级课程中心</h1>
              <p class="muted">按 CEFR / JLPT 标准分级，从入门到进阶循序渐进。</p>

              <div class="pill-tabs" style="margin:16px 0 24px">
                <a href="/courses" class="${!filter ? "active" : ""}">全部语言</a>
                ${langs.map((l) => html`<a href="/courses?lang=${l.code}" class="${filter === l.code ? "active" : ""}">${l.flag} ${l.name}</a>`)}
              </div>

              ${langs
                .filter((l) => !filter || l.code === filter)
                .map((l) => {
                  const courses = db
                    .query("SELECT id, level, title, subtitle, summary, emoji FROM courses WHERE language_code = ? ORDER BY seq")
                    .all(l.code) as { id: number; level: string; title: string; subtitle: string; summary: string; emoji: string }[];
                  return html`<section class="section">
                    <div class="section-head">
                      <div class="section-title">${l.flag} ${l.name} <span class="muted small">${l.native_name}</span></div>
                      <a class="btn btn-sm btn-ghost" href="/courses/${l.code}">查看路径 →</a>
                    </div>
                    <div class="grid grid-3">
                      ${courses.map((c) => {
                        const prog = user ? courseProgressFor(user.id, c.id) : { done: 0, total: 0 };
                        return html`<a class="card card-hover course-card" href="/courses/${l.code}">
                          <div class="row-between">
                            <span class="course-emoji">${c.emoji}</span>
                            ${levelBadge(c.level)}
                          </div>
                          <div>
                            <h3 style="margin-bottom:2px">${c.title}</h3>
                            <div class="muted small">${c.subtitle}</div>
                          </div>
                          <p class="muted small" style="margin:0">${c.summary}</p>
                          ${user
                            ? html`<div>
                                <div class="row-between small muted" style="margin-bottom:4px"><span>进度</span><span>${prog.done}/${prog.total}</span></div>
                                ${progressBar(prog.total ? (prog.done / prog.total) * 100 : 0, l.accent)}
                              </div>`
                            : null}
                        </a>`;
                      })}
                    </div>
                  </section>`;
                })}
            </div>
          `,
        }),
      );
    }),

    get("/courses/:code", (ctx) => {
      const code = ctx.params.code!;
      const lang = db.query("SELECT * FROM languages WHERE code = ?").get(code) as LangRow | undefined;
      if (!lang) return redirect("/courses");
      const user = ctx.user;

      const courses = db
        .query("SELECT id, level, title, subtitle, summary, emoji FROM courses WHERE language_code = ? ORDER BY seq")
        .all(code) as { id: number; level: string; title: string; subtitle: string; summary: string; emoji: string }[];

      const totalLessons = (db.query("SELECT COUNT(*) AS n FROM lessons le JOIN courses c ON c.id = le.course_id WHERE c.language_code = ?").get(code) as { n: number }).n;
      const doneLessons = user
        ? (db.query("SELECT COUNT(*) AS n FROM lesson_progress p JOIN lessons le ON le.id=p.lesson_id JOIN courses c ON c.id=le.course_id WHERE p.user_id=? AND c.language_code=?").get(user.id, code) as { n: number }).n
        : 0;

      const words = db.query("SELECT COUNT(*) AS n FROM vocabulary WHERE language_code = ?").get(code) as { n: number };
      const meta = langMeta(code);

      return htmlResponse(
        renderPage(ctx, {
          title: `${lang.name}课程`,
          active: "courses",
          body: html`
            <div class="container">
              <div class="card card-pad" style="margin-bottom:24px;border-left:6px solid ${lang.accent}">
                <div class="row wrap" style="gap:18px">
                  <span style="font-size:52px">${lang.flag}</span>
                  <div style="flex:1;min-width:220px">
                    <h1 style="margin-bottom:2px">${lang.name} <span class="muted" style="font-size:18px">${lang.native_name}</span></h1>
                    <p class="muted" style="margin:0">${lang.description}</p>
                  </div>
                  <div style="min-width:180px">
                    <div class="row-between small muted"><span>整体进度</span><span>${doneLessons}/${totalLessons}</span></div>
                    ${progressBar(totalLessons ? (doneLessons / totalLessons) * 100 : 0, lang.accent)}
                    <div class="row small muted" style="margin-top:8px;gap:14px">
                      <span>${courses.length} 门课程</span><span>${words.n} 词汇</span>
                    </div>
                  </div>
                </div>
              </div>

              ${courses.map((c) => {
                const lessons = db
                  .query("SELECT id, title, kind, minutes, xp FROM lessons WHERE course_id = ? ORDER BY seq")
                  .all(c.id) as { id: number; title: string; kind: string; minutes: number; xp: number }[];
                const doneSet = new Set<number>(
                  user
                    ? (db.query("SELECT lesson_id FROM lesson_progress WHERE user_id = ?").all(user.id) as { lesson_id: number }[]).map((r) => r.lesson_id)
                    : [],
                );
                const prog = user ? courseProgressFor(user.id, c.id) : { done: 0, total: 0 };
                return html`<section class="section">
                  <div class="card">
                    <div class="card-pad" style="border-bottom:1px solid var(--border)">
                      <div class="row-between wrap">
                        <div class="row" style="gap:12px">
                          <span style="font-size:26px">${c.emoji}</span>
                          <div>
                            <div class="row" style="gap:8px">${levelBadge(c.level)}<h3 style="margin:0">${c.title}</h3></div>
                            <div class="muted small">${c.summary}</div>
                          </div>
                        </div>
                        ${user ? html`<div class="small muted">已完成 ${prog.done}/${prog.total}</div>` : null}
                      </div>
                    </div>
                    <div class="card-pad lesson-list">
                      ${lessons.map((le) => {
                        const k = LESSON_KIND_META[le.kind] ?? { label: le.kind, icon: "📘", accent: "#666" };
                        const done = doneSet.has(le.id);
                        return html`<a class="lesson-item ${done ? "done" : ""}" href="/lesson/${le.id}">
                          <span class="lesson-kind-icon" style="background:${k.accent}22;color:${k.accent}">${k.icon}</span>
                          <span class="lesson-item-main">
                            <span class="lesson-item-title">${le.title}</span>
                            <span class="lesson-item-sub">${k.label} · ${le.minutes} 分钟 · +${le.xp} XP</span>
                          </span>
                          ${done ? html`<span class="lesson-check">✓</span>` : html`<span class="btn btn-sm btn-ghost">开始</span>`}
                        </a>`;
                      })}
                    </div>
                  </div>
                </section>`;
              })}
            </div>
          `,
        }),
      );
    }),
  ];
}
