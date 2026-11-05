import { db } from "../db.ts";
import { html } from "../html.ts";
import { get, post, htmlResponse, redirect, type Route } from "../router.ts";
import { renderPage } from "../views/layout.ts";
import { allAchievements, leaderboard, levelFromXp, userAchievements } from "../gamify.ts";

function timeAgo(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const m = Math.floor(diff / 60000);
  if (m < 1) return "刚刚";
  if (m < 60) return `${m} 分钟前`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} 小时前`;
  return `${Math.floor(h / 24)} 天前`;
}

interface PostRow {
  id: number;
  user_id: number;
  language_code: string;
  body: string;
  created_at: string;
  username: string;
  avatar: string;
  likes: number;
  comments: number;
}

export function communityRoutes(): Route[] {
  return [
    get("/community", (ctx) => {
      const user = ctx.user;
      const posts = db
        .query(
          `SELECT p.id, p.user_id, p.language_code, p.body, p.created_at, u.username, u.avatar,
             (SELECT COUNT(*) FROM post_likes l WHERE l.post_id = p.id) AS likes,
             (SELECT COUNT(*) FROM comments c WHERE c.post_id = p.id) AS comments
           FROM posts p JOIN users u ON u.id = p.user_id
           ORDER BY p.created_at DESC LIMIT 30`,
        )
        .all() as PostRow[];

      const postIds = posts.map((p) => p.id);
      const likedSet = new Set<number>();
      if (user && postIds.length) {
        const rows = db
          .query(`SELECT post_id FROM post_likes WHERE user_id = ? AND post_id IN (${postIds.map(() => "?").join(",")})`)
          .all(user.id, ...(postIds as never[])) as { post_id: number }[];
        rows.forEach((r) => likedSet.add(r.post_id));
      }

      const commentsByPost = new Map<number, { id: number; body: string; username: string; created_at: string }[]>();
      if (postIds.length) {
        const rows = db
          .query(
            `SELECT c.id, c.post_id, c.body, c.created_at, u.username
             FROM comments c JOIN users u ON u.id = c.user_id
             WHERE c.post_id IN (${postIds.map(() => "?").join(",")}) ORDER BY c.created_at ASC`,
          )
          .all(...(postIds as never[])) as { id: number; post_id: number; body: string; username: string; created_at: string }[];
        for (const r of rows) {
          const arr = commentsByPost.get(r.post_id) ?? [];
          arr.push(r);
          commentsByPost.set(r.post_id, arr);
        }
      }

      const langs = db.query("SELECT code, name, flag FROM languages ORDER BY sort").all() as { code: string; name: string; flag: string }[];
      const langMap = new Map(langs.map((l) => [l.code, l]));
      const board = leaderboard(8);
      const achievements = allAchievements();
      const myEarned = user ? new Set(userAchievements(user.id).map((a) => a.code)) : new Set<string>();

      return htmlResponse(
        renderPage(ctx, {
          title: "社区",
          active: "community",
          body: html`
            <div class="container">
              <div class="row-between wrap" style="margin-bottom:20px">
                <div>
                  <h1>💬 学习社区</h1>
                  <p class="muted" style="margin:0">分享学习打卡、交流心得，和同好一起进步。</p>
                </div>
              </div>

              <div class="grid" style="grid-template-columns:minmax(0,1fr) 320px;align-items:start">
                <div>
                  ${user
                    ? html`<div class="card card-pad" style="margin-bottom:16px">
                        <form method="post" action="/community/posts">
                          <div class="field" style="margin-bottom:10px">
                            <textarea class="input" name="body" maxlength="500" required placeholder="今天学了什么？和大家分享一下吧……"></textarea>
                          </div>
                          <div class="row-between">
                            <select class="input" name="language_code" style="width:auto">
                              <option value="">🌐 不指定语种</option>
                              ${langs.map((l) => html`<option value="${l.code}">${l.flag} ${l.name}</option>`)}
                            </select>
                            <button class="btn btn-primary" type="submit">发布</button>
                          </div>
                        </form>
                      </div>`
                    : html`<div class="card card-pad" style="margin-bottom:16px">
                        <div class="row-between wrap">
                          <span class="muted">登录后即可发布动态、点赞与评论。</span>
                          <a class="btn btn-primary" href="/login">登录 / 注册</a>
                        </div>
                      </div>`}

                  <div class="feed">
                    ${posts.map(
                      (p) => html`<div class="card post" id="post-${p.id}">
                        <div class="post-head">
                          <div class="post-avatar">${p.avatar || "🙂"}</div>
                          <div style="flex:1">
                            <div class="post-author">${p.username}</div>
                            <div class="post-time">${timeAgo(p.created_at)}${p.language_code && langMap.get(p.language_code) ? html` · 学习 ${langMap.get(p.language_code)!.name}` : null}</div>
                          </div>
                          ${p.language_code && langMap.get(p.language_code) ? html`<span class="badge">${langMap.get(p.language_code)!.flag} ${langMap.get(p.language_code)!.name}</span>` : null}
                        </div>
                        <div class="post-body">${p.body}</div>
                        <div class="post-actions">
                          ${user
                            ? html`<form method="post" action="/community/posts/${p.id}/like" style="display:inline">
                                <button class="action-btn ${likedSet.has(p.id) ? "liked" : ""}" type="submit">♥ ${p.likes}</button>
                              </form>`
                            : html`<span class="action-btn">♥ ${p.likes}</span>`}
                          <span class="action-btn">💬 ${p.comments}</span>
                        </div>
                        ${(commentsByPost.get(p.id)?.length ?? 0) > 0
                          ? html`<div class="comments">
                              ${(commentsByPost.get(p.id) ?? []).map(
                                (c) => html`<div class="comment"><b>${c.username}</b> ${c.body} <span class="muted small">· ${timeAgo(c.created_at)}</span></div>`,
                              )}
                            </div>`
                          : null}
                        ${user
                          ? html`<form class="comment-form" method="post" action="/community/posts/${p.id}/comments">
                              <input class="input" name="body" maxlength="300" required placeholder="友善地评论一句……" />
                              <button class="btn btn-sm btn-ghost" type="submit">发送</button>
                            </form>`
                          : null}
                      </div>`,
                    )}
                  </div>
                </div>

                <aside class="stack">
                  <div class="card card-pad">
                    <h2>🏆 学习排行榜</h2>
                    <div style="margin-top:10px">
                      ${board.map(
                        (u, i) => html`<div class="rank-row ${user && u.id === user.id ? "me" : ""}">
                          <span class="rank-no ${i < 3 ? "top" : ""}">${i + 1}</span>
                          <span style="font-size:20px">${u.avatar || "🙂"}</span>
                          <span style="flex:1;font-weight:700;font-size:14px">${u.username}</span>
                          <span class="badge">Lv.${levelFromXp(u.xp).level}</span>
                          <span class="muted small">${u.xp} XP</span>
                        </div>`,
                      )}
                    </div>
                  </div>

                  <div class="card card-pad">
                    <h2>🏅 成就激励</h2>
                    <p class="muted small">学习即可解锁，${user ? `你已获得 ${myEarned.size} 枚` : "登录后开始收集"}。</p>
                    <div class="achv-grid" style="grid-template-columns:repeat(3,1fr);gap:8px;margin-top:10px">
                      ${achievements.slice(0, 9).map(
                        (a) => html`<div class="achv ${myEarned.has(a.code) ? "" : "locked"}" data-tier="${a.tier}" style="padding:10px">
                          <div class="achv-icon" style="font-size:24px">${myEarned.has(a.code) ? a.icon : "🔒"}</div>
                        </div>`,
                      )}
                    </div>
                  </div>
                </aside>
              </div>
            </div>
          `,
        }),
      );
    }),

    post("/community/posts", async (ctx) => {
      if (!ctx.user) return redirect("/login");
      const form = ctx.form!;
      const body = String(form.get("body") || "").trim().slice(0, 500);
      const languageCode = String(form.get("language_code") || "").slice(0, 8);
      if (!body) return redirect("/community?err=" + encodeURIComponent("内容不能为空"));
      db.query("INSERT INTO posts (user_id, language_code, body, created_at) VALUES (?,?,?,?)").run(
        ctx.user.id,
        languageCode,
        body,
        new Date().toISOString(),
      );
      // 发布动态后立即评估「社区之声」等成就
      const fresh = db.query("SELECT * FROM users WHERE id = ?").get(ctx.user.id) as never;
      const { checkAchievements } = await import("../gamify.ts");
      checkAchievements(fresh);
      return redirect("/community?ok=" + encodeURIComponent("发布成功！"));
    }),

    post("/community/posts/:id/like", (ctx) => {
      if (!ctx.user) return redirect("/login");
      const postId = Number(ctx.params.id);
      const existing = db.query("SELECT 1 FROM post_likes WHERE post_id = ? AND user_id = ?").get(postId, ctx.user.id);
      if (existing) {
        db.query("DELETE FROM post_likes WHERE post_id = ? AND user_id = ?").run(postId, ctx.user.id);
      } else {
        db.query("INSERT INTO post_likes (post_id, user_id) VALUES (?,?)").run(postId, ctx.user.id);
      }
      return redirect(`/community#post-${postId}`);
    }),

    post("/community/posts/:id/comments", (ctx) => {
      if (!ctx.user) return redirect("/login");
      const postId = Number(ctx.params.id);
      const body = String(ctx.form!.get("body") || "").trim().slice(0, 300);
      if (body) {
        db.query("INSERT INTO comments (post_id, user_id, body, created_at) VALUES (?,?,?,?)").run(
          postId,
          ctx.user.id,
          body,
          new Date().toISOString(),
        );
      }
      return redirect(`/community#post-${postId}`);
    }),
  ];
}
