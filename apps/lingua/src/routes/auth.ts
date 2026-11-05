import { db } from "../db.ts";
import { html, SafeHtml } from "../html.ts";
import { get, post, htmlResponse, redirect, type Route, type Ctx } from "../router.ts";
import {
  clearSessionCookie,
  createSession,
  destroySession,
  hashPassword,
  parseCookies,
  SESSION_COOKIE,
  sessionCookie,
  verifyPassword,
  type User,
} from "../auth.ts";
import { layout } from "../views/layout.ts";
import { levelFromXp, userAchievements, allAchievements } from "../gamify.ts";

const AVATARS = ["🦊", "🐰", "🐼", "🐨", "🐯", "🦁", "🐸", "🐙", "🦉", "🐢", "🦄", "🐧"];

function authCard(title: string, subtitle: string, form: SafeHtml): SafeHtml {
  return html`<div class="auth-wrap">
    <div class="card card-pad">
      <h1>${title}</h1>
      <p class="muted">${subtitle}</p>
      ${form}
    </div>
  </div>`;
}

export function authRoutes(): Route[] {
  return [
    get("/login", (ctx) => {
      if (ctx.user) return redirect("/dashboard");
      const err = ctx.query.get("err");
      return htmlResponse(
        layout({
          title: "登录",
          user: null,
          body: authCard(
            "欢迎回来 👋",
            "登录后继续你的多语种学习之旅。",
            html`
              ${err ? html`<div class="alert alert-err">${err}</div>` : null}
              <form method="post" action="/login">
                <div class="field">
                  <label>邮箱</label>
                  <input class="input" type="email" name="email" required placeholder="you@example.com" />
                </div>
                <div class="field">
                  <label>密码</label>
                  <input class="input" type="password" name="password" required placeholder="••••••••" />
                </div>
                <button class="btn btn-primary btn-block btn-lg" type="submit">登录</button>
              </form>
              <p class="muted small center" style="margin-top:14px">
                还没有账号？<a href="/register" style="color:var(--brand);font-weight:700">立即免费注册</a>
              </p>
              <p class="muted small center">体验账号：demo@lingua.app / demo1234</p>
            `,
          ),
        }),
      );
    }),

    post("/login", async (ctx) => {
      const form = ctx.form!;
      const email = String(form.get("email") || "").trim().toLowerCase();
      const password = String(form.get("password") || "");
      const user = db.query("SELECT * FROM users WHERE email = ?").get(email) as
        | (User & { password_hash: string })
        | undefined;
      if (!user || !verifyPassword(password, user.password_hash)) {
        return redirect("/login?err=" + encodeURIComponent("邮箱或密码不正确"));
      }
      const { token, expiresAt } = createSession(user.id);
      return redirect("/dashboard", [sessionCookie(token, expiresAt)]);
    }),

    get("/register", (ctx) => {
      if (ctx.user) return redirect("/dashboard");
      const err = ctx.query.get("err");
      return htmlResponse(
        layout({
          title: "注册",
          user: null,
          body: authCard(
            "创建账号 🚀",
            "注册即可解锁分级课程、智能学习路径与社区成就。",
            html`
              ${err ? html`<div class="alert alert-err">${err}</div>` : null}
              <form method="post" action="/register">
                <div class="field">
                  <label>昵称</label>
                  <input class="input" name="username" required minlength="2" maxlength="20" placeholder="给自己取个名字" />
                </div>
                <div class="field">
                  <label>邮箱</label>
                  <input class="input" type="email" name="email" required placeholder="you@example.com" />
                </div>
                <div class="field">
                  <label>密码</label>
                  <input class="input" type="password" name="password" required minlength="6" placeholder="至少 6 位" />
                  <div class="form-hint">密码至少 6 位，建议包含字母与数字。</div>
                </div>
                <button class="btn btn-primary btn-block btn-lg" type="submit">注册并开始学习</button>
              </form>
              <p class="muted small center" style="margin-top:14px">
                已有账号？<a href="/login" style="color:var(--brand);font-weight:700">去登录</a>
              </p>
            `,
          ),
        }),
      );
    }),

    post("/register", async (ctx) => {
      const form = ctx.form!;
      const username = String(form.get("username") || "").trim();
      const email = String(form.get("email") || "").trim().toLowerCase();
      const password = String(form.get("password") || "");

      if (username.length < 2 || username.length > 20) return redirect("/register?err=" + encodeURIComponent("昵称长度需为 2-20 个字符"));
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return redirect("/register?err=" + encodeURIComponent("请输入有效的邮箱地址"));
      if (password.length < 6) return redirect("/register?err=" + encodeURIComponent("密码至少需要 6 位"));

      const exists = db.query("SELECT id FROM users WHERE email = ? OR username = ?").get(email, username);
      if (exists) return redirect("/register?err=" + encodeURIComponent("该邮箱或昵称已被注册"));

      const row = db
        .query(
          "INSERT INTO users (email, username, password_hash, avatar, bio, created_at) VALUES (?,?,?,?,?,?) RETURNING id",
        )
        .get(email, username, hashPassword(password), AVATARS[Math.floor(Math.random() * AVATARS.length)]!, "", new Date().toISOString()) as { id: number };

      const { token, expiresAt } = createSession(row.id);
      return redirect("/dashboard?welcome=1", [sessionCookie(token, expiresAt)]);
    }),

    post("/logout", (ctx) => {
      const cookies = parseCookies(ctx.req);
      const token = cookies[SESSION_COOKIE];
      if (token) destroySession(token);
      return redirect("/", [clearSessionCookie()]);
    }),

    get("/me", (ctx) => {
      if (!ctx.user) return redirect("/login");
      const user = ctx.user;
      const lvl = levelFromXp(user.xp);
      const earned = userAchievements(user.id);
      const earnedCodes = new Set(earned.map((a) => a.code));
      const all = allAchievements();

      return htmlResponse(
        layout({
          title: "个人中心",
          user,
          active: "me",
          flash: { ok: ctx.query.get("ok") ?? undefined, err: ctx.query.get("err") ?? undefined },
          body: html`
            <div class="container">
              <div class="card card-pad" style="margin-bottom:22px">
                <div class="row wrap" style="gap:20px">
                  <div style="font-size:56px">${user.avatar || "🙂"}</div>
                  <div style="flex:1;min-width:200px">
                    <h1 style="margin-bottom:4px">${user.username}</h1>
                    <div class="muted">${user.email}</div>
                    <div class="row" style="margin-top:10px;gap:14px;flex-wrap:wrap">
                      <span class="badge">⭐ Lv.${lvl.level} · ${user.xp} XP</span>
                      <span class="badge">🔥 连续 ${user.streak} 天</span>
                      <span class="badge">🏅 ${earned.length} 枚成就</span>
                    </div>
                  </div>
                  <form method="post" action="/logout"><button class="btn btn-ghost">退出登录</button></form>
                </div>
              </div>

              <div class="grid grid-2">
                <div class="card card-pad">
                  <h2>编辑资料</h2>
                  <form method="post" action="/me">
                    <div class="field">
                      <label>头像</label>
                      <select class="input" name="avatar">
                        ${AVATARS.map((a) => html`<option value="${a}" ${a === user.avatar ? "selected" : null}>${a}</option>`)}
                      </select>
                    </div>
                    <div class="field">
                      <label>个性签名</label>
                      <textarea class="input" name="bio" maxlength="120" placeholder="介绍一下你自己……">${user.bio}</textarea>
                    </div>
                    <button class="btn btn-primary">保存</button>
                  </form>
                </div>

                <div class="card card-pad">
                  <h2>成就墙</h2>
                  <div class="achv-grid">
                    ${all.map(
                      (a) => html`<div class="achv ${earnedCodes.has(a.code) ? "" : "locked"}" data-tier="${a.tier}">
                        <div class="achv-icon">${earnedCodes.has(a.code) ? a.icon : "🔒"}</div>
                        <div class="achv-title">${a.title}</div>
                        <div class="achv-desc">${a.description}</div>
                      </div>`,
                    )}
                  </div>
                </div>
              </div>
            </div>
          `,
        }),
      );
    }),

    post("/me", async (ctx) => {
      if (!ctx.user) return redirect("/login");
      const form = ctx.form!;
      const avatar = String(form.get("avatar") || ctx.user.avatar).slice(0, 4);
      const bio = String(form.get("bio") || "").slice(0, 120);
      db.query("UPDATE users SET avatar = ?, bio = ? WHERE id = ?").run(avatar, bio, ctx.user.id);
      return redirect("/me?ok=" + encodeURIComponent("资料已更新"));
    }),
  ];
}
