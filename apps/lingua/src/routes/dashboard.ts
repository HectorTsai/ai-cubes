import { db } from "../db.ts";
import { html } from "../html.ts";
import { get, htmlResponse, type Route } from "../router.ts";
import { renderPage } from "../views/layout.ts";
import { progressBar, statCard, ring, langMeta, SKILL_LABEL } from "../views/ui.ts";
import {
  activityRange,
  allAchievements,
  levelFromXp,
  recentlyCompletedLessons,
  skillBreakdown,
  statsFor,
  totals,
  userAchievements,
} from "../gamify.ts";

function heatLevel(minutes: number): number {
  if (minutes <= 0) return 0;
  if (minutes < 5) return 1;
  if (minutes < 15) return 2;
  if (minutes < 30) return 3;
  return 4;
}

export function dashboardRoutes(): Route[] {
  return [
    get("/dashboard", (ctx) => {
      const user = ctx.user;
      if (!user) {
        return htmlResponse(
          renderPage(ctx, {
            title: "学习进度",
            active: "dashboard",
            body: html`<div class="container">
              <div class="empty-state">
                <div class="empty-emoji">📈</div>
                <h1>登录后查看你的学习进度</h1>
                <p class="muted">XP、连续打卡、技能雷达与学习热力图，记录每一步成长。</p>
                <div class="row" style="justify-content:center;gap:10px">
                  <a class="btn btn-primary btn-lg" href="/login">登录</a>
                  <a class="btn btn-ghost btn-lg" href="/register">注册</a>
                </div>
              </div>
            </div>`,
          }),
        );
      }

      const lvl = levelFromXp(user.xp);
      const st = statsFor(user);
      const t = totals(user.id);
      const days = activityRange(user.id, 56);
      const week = activityRange(user.id, 7);
      const skills = skillBreakdown(user.id);
      const recent = recentlyCompletedLessons(user.id, 5);
      const earned = userAchievements(user.id);
      const earnedCodes = new Set(earned.map((a) => a.code));
      const all = allAchievements();

      const learnedWords = (db.query("SELECT COUNT(*) AS n FROM srs_cards WHERE user_id = ? AND reps >= 1").get(user.id) as { n: number }).n;

      // 技能掌握度（跨语种）
      const skillMap: Record<string, { c: number; t: number }> = {};
      for (const s of skills) {
        const m = (skillMap[s.skill] ??= { c: 0, t: 0 });
        m.c += s.correct;
        m.t += s.total;
      }
      const skillRings = (["vocab", "grammar", "listening", "speaking"] as const).map((sk) => {
        const m = skillMap[sk] ?? { c: 0, t: 0 };
        const colors: Record<string, string> = { vocab: "#f97316", grammar: "#3b82f6", listening: "#8b5cf6", speaking: "#10b981" };
        return { sk, pct: m.t ? (m.c / m.t) * 100 : 0, accent: colors[sk]!, total: m.t };
      });

      // 各语言课程进度
      const langs = db
        .query(
          `SELECT DISTINCT l.code, l.name, l.flag, l.accent,
             (SELECT COUNT(*) FROM lessons le2 JOIN courses c2 ON c2.id=le2.course_id WHERE c2.language_code=l.code) AS total
           FROM languages l
           WHERE EXISTS (SELECT 1 FROM lesson_progress p JOIN lessons le ON le.id=p.lesson_id JOIN courses c ON c.id=le.course_id WHERE p.user_id=? AND c.language_code=l.code)
           ORDER BY l.sort`,
        )
        .all(user.id) as { code: string; name: string; flag: string; accent: string; total: number }[];

      const langProgress = langs.map((l) => {
        const done = (
          db
            .query(
              "SELECT COUNT(*) AS n FROM lesson_progress p JOIN lessons le ON le.id=p.lesson_id JOIN courses c ON c.id=le.course_id WHERE p.user_id=? AND c.language_code=?",
            )
            .get(user.id, l.code) as { n: number }
        ).n;
        return { ...l, done };
      });

      const maxXp = Math.max(10, ...week.map((d) => d.xp));

      return htmlResponse(
        renderPage(ctx, {
          title: "学习进度",
          active: "dashboard",
          body: html`
            <div class="container">
              <div class="row-between wrap" style="margin-bottom:20px">
                <div>
                  <h1>📈 学习进度</h1>
                  <p class="muted" style="margin:0">${user.avatar} ${user.username}，你已经是「${st.rank}」啦！</p>
                </div>
                <a class="btn btn-primary" href="/learn">继续学习 →</a>
              </div>

              <section class="grid grid-4" style="margin-bottom:26px">
                ${statCard("⭐", `${user.xp}`, "累计经验值", `Lv.${lvl.level} · ${lvl.progress}% 进度`, "#5b6cff")}
                ${statCard("🔥", `${user.streak}`, "连续学习天数", `最长 ${user.longest_streak} 天`, "#f97316")}
                ${statCard("⏱", `${t.minutes}`, "累计学习分钟", `活跃 ${t.activeDays} 天`, "#10b981")}
                ${statCard("📖", `${learnedWords}`, "已掌握词汇", `完成 ${t.lessons} 课时`, "#8b5cf6")}
              </section>

              <section class="grid grid-2" style="margin-bottom:26px">
                <div class="card card-pad">
                  <h2>🎯 技能掌握度</h2>
                  <p class="muted small">基于你的练习正确率统计，找出需要加强的方向。</p>
                  <div class="row" style="justify-content:space-around;flex-wrap:wrap;gap:16px;margin-top:10px">
                    ${skillRings.map((r) => ring(r.pct, SKILL_LABEL[r.sk]!, r.accent))}
                  </div>
                </div>

                <div class="card card-pad">
                  <h2>🔥 近 7 天学习强度</h2>
                  <p class="muted small">每天获得的 XP，坚持就是胜利。</p>
                  <div class="row" style="align-items:flex-end;gap:10px;height:140px;margin-top:18px">
                    ${week.map(
                      (d) => html`<div style="flex:1;display:flex;flex-direction:column;align-items:center;gap:6px;height:100%;justify-content:flex-end">
                        <div class="small muted">${d.xp || ""}</div>
                        <div style="width:100%;max-width:34px;border-radius:8px 8px 4px 4px;background:linear-gradient(180deg,#8b5cf6,#5b6cff);height:${Math.round((d.xp / maxXp) * 100)}%;min-height:4px"></div>
                        <div class="small muted">${d.day.slice(5)}</div>
                      </div>`,
                    )}
                  </div>
                </div>
              </section>

              <section class="card card-pad" style="margin-bottom:26px">
                <div class="row-between">
                  <h2>🗓 学习热力图</h2>
                  <div class="heat-legend">少 <span class="heat-cell" data-l="0"></span><span class="heat-cell" data-l="1"></span><span class="heat-cell" data-l="2"></span><span class="heat-cell" data-l="3"></span><span class="heat-cell" data-l="4"></span> 多</div>
                </div>
                <div class="heatmap" style="margin-top:14px">
                  ${days.map((d) => html`<span class="heat-cell" data-l="${heatLevel(d.minutes)}" title="${d.day} · ${d.minutes} 分钟 · ${d.xp} XP"></span>`)}
                </div>
                <p class="muted small" style="margin-top:10px">过去 8 周共学习 ${days.reduce((a, b) => a + b.minutes, 0)} 分钟。</p>
              </section>

              <section class="grid grid-2" style="margin-bottom:26px">
                <div class="card card-pad">
                  <h2>🌐 各语言进度</h2>
                  ${langProgress.length === 0
                    ? html`<p class="muted small">还没有学习记录，<a href="/courses" style="color:var(--brand)">去挑一门语言开始吧</a>。</p>`
                    : html`<div class="stack" style="margin-top:12px">
                        ${langProgress.map(
                          (l) => html`<div>
                            <div class="row-between small" style="margin-bottom:5px">
                              <span>${l.flag} ${l.name}</span>
                              <span class="muted">${l.done}/${l.total} 课时</span>
                            </div>
                            ${progressBar(l.total ? (l.done / l.total) * 100 : 0, l.accent)}
                          </div>`,
                        )}
                      </div>`}
                </div>

                <div class="card card-pad">
                  <h2>🕘 最近完成</h2>
                  ${recent.length === 0
                    ? html`<p class="muted small">还没有完成的课时。</p>`
                    : html`<div class="stack" style="margin-top:12px">
                        ${recent.map((r) => {
                          const meta = langMeta(r.language_code);
                          return html`<div class="row-between">
                            <div class="row" style="gap:10px">
                              <span style="font-size:20px">${meta?.flag ?? "🌐"}</span>
                              <div>
                                <div style="font-weight:700;font-size:14px">${r.title}</div>
                                <div class="muted small">${SKILL_LABEL[r.kind] ?? r.kind} · ${r.completed_at.slice(0, 10)}</div>
                              </div>
                            </div>
                            <span class="badge">${r.best_score} 分</span>
                          </div>`;
                        })}
                      </div>`}
                </div>
              </section>

              <section class="card card-pad">
                <div class="row-between">
                  <h2>🏅 成就（${earned.length}/${all.length}）</h2>
                  <a class="btn btn-sm btn-ghost" href="/me">查看全部</a>
                </div>
                <div class="achv-grid" style="margin-top:14px">
                  ${all.slice(0, 6).map(
                    (a) => html`<div class="achv ${earnedCodes.has(a.code) ? "" : "locked"}" data-tier="${a.tier}">
                      <div class="achv-icon">${earnedCodes.has(a.code) ? a.icon : "🔒"}</div>
                      <div class="achv-title">${a.title}</div>
                      <div class="achv-desc">${a.description}</div>
                    </div>`,
                  )}
                </div>
              </section>
            </div>
          `,
        }),
      );
    }),
  ];
}
