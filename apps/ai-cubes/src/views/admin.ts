import type {
  AuditRow,
  BindingRow,
  CubeHealthRow,
  ErrorCodeRow,
  InstallationView,
  RecentRun,
  SkillRecord,
} from "@aicubes/kernel";
import type { CubeVersionRecord, MarketplaceCubeEntry, SessionUser } from "@aicubes/shared";
import type { SlotStatus } from "../services/bootstrap";
import { badge, esc, flashBlock, layout, pageHeader, statCard, table } from "./layout";

const typeNames: Record<string, string> = {
  "marketplace-cube": "Marketplace",
  "ai-cube": "AI",
  "agent-cube": "Agent",
  "policy-cube": "Policy",
  "db-cube": "Database",
  "store-cube": "Store",
  "auth-cube": "Auth",
  "tool-cube": "Tool",
};

const slotNames: Record<string, string> = {
  marketplace: "Marketplace Cube",
  ai: "AI Cube",
  agent: "Agent Cube",
  policy: "Policy Cube",
  db: "Database Cube",
  store: "Store Cube",
  auth: "App Auth Cube",
};

export function adminDashboard(input: {
  user: SessionUser;
  stats: { users: number; workspaces: number; cubes: number; runs: number };
  runs: RecentRun[];
  slots: SlotStatus[];
  ready: boolean;
  health: CubeHealthRow[];
  errors: ErrorCodeRow[];
}): string {
  const { user, stats, runs, slots, ready, health, errors } = input;
  const boundCount = slots.filter((slot) => slot.bound).length;
  return layout({
    title: "平台總覽",
    user,
    active: "/admin",
    content: `
      ${pageHeader("平台總覽", "Ai-Cubes 的即時狀態")}
      <div class="grid gap-4 md:grid-cols-4">
        ${statCard("平台使用者", stats.users)}
        ${statCard("工作區", stats.workspaces)}
        ${statCard("已發布 Cube", stats.cubes)}
        ${statCard("執行次數", stats.runs)}
      </div>
      <div class="mt-5 grid gap-5 lg:grid-cols-3">
        <div class="card border border-base-300 bg-base-100 lg:col-span-2">
          <div class="card-body">
            <h2 class="font-semibold">最近執行</h2>
            <div class="mt-3">
              ${table(
                ["Run", "工作區", "Model", "狀態", "時間"],
                runs.slice(0, 8).map(
                  (run) => `<tr>
                    <td class="font-mono text-xs">${esc(run.id)}</td>
                    <td class="font-mono text-xs">${esc(run.workspace_id)}</td>
                    <td>${esc(run.model || "—")}</td>
                    <td>${badge(run.status, run.status === "completed" ? "success" : "error")}</td>
                    <td class="text-xs text-base-content/60">${esc(new Date(run.started_at).toLocaleString("zh-TW"))}</td>
                  </tr>`,
                ),
                "還沒有執行紀錄。",
              )}
            </div>
          </div>
        </div>
        <div class="card border border-base-300 bg-base-100">
          <div class="card-body">
            <div class="flex items-center justify-between">
              <h2 class="font-semibold">平台插槽</h2>
              ${badge(ready ? "已就緒" : `${boundCount}/5`, ready ? "success" : "warning")}
            </div>
            <ul class="mt-3 space-y-2">
              ${slots
                .map(
                  (slot) => `<li class="flex items-center justify-between">
                    <span class="font-mono text-xs">${esc(slot.slot)}</span>
                    ${badge(slot.bound ? "已綁定" : "未綁定", slot.bound ? "success" : "neutral")}
                  </li>`,
                )
                .join("")}
            </ul>
            <p class="mt-3 text-xs text-base-content/50">七個插槽都綁定後，平台才算正式就緒。</p>
            ${
              ready
                ? ""
                : `<a class="btn btn-primary btn-sm mt-3" href="/admin/bindings">前往綁定</a>`
            }
          </div>
        </div>
      </div>
      <div class="card mt-5 border border-base-300 bg-base-100">
        <div class="card-body">
          <h2 class="font-semibold">系統健康度</h2>
          <p class="text-xs text-base-content/50">匿名統計：僅彙總各 Cube 的成功 / 錯誤次數，不含訊息內容。</p>
          <div class="mt-3 grid gap-5 lg:grid-cols-2">
            <div>
              ${table(
                ["Cube", "角色", "執行", "成功", "失敗", "成功率"],
                health.map(
                  (row) => `<tr>
                    <td class="font-mono text-xs">${esc(row.cube)}</td>
                    <td>${badge(row.role === "agent" ? "Agent" : "AI", "neutral")}</td>
                    <td>${row.total}</td>
                    <td class="text-success">${row.ok}</td>
                    <td class="${row.failed > 0 ? "text-error" : ""}">${row.failed}</td>
                    <td>${row.total > 0 ? Math.round((row.ok / row.total) * 100) : 0}%</td>
                  </tr>`,
                ),
                "還沒有執行紀錄。",
              )}
            </div>
            <div>
              <h3 class="text-sm font-medium">錯誤碼分布</h3>
              ${
                errors.length === 0
                  ? `<p class="mt-2 text-xs text-base-content/50">目前沒有錯誤。</p>`
                  : `<ul class="mt-2 space-y-2">
                      ${errors
                        .map(
                          (row) => `<li class="flex items-center justify-between">
                            <span class="font-mono text-xs">${esc(row.error_code)}</span>
                            <span class="text-sm">${row.n}</span>
                          </li>`,
                        )
                        .join("")}
                    </ul>`
              }
            </div>
          </div>
        </div>
      </div>
    `,
  });
}

export function adminUsersPage(input: {
  user: SessionUser;
  users: {
    id: string;
    email: string;
    display_name: string;
    role: string;
    status: string;
    created_at: number;
    last_login_at: number | null;
    workspace_slug: string | null;
  }[];
}): string {
  const rows = input.users.map(
    (user) => `<tr>
      <td>
        <div class="font-medium">${esc(user.display_name)}</div>
        <div class="text-xs text-base-content/50">${esc(user.email)}</div>
      </td>
      <td>${badge(
        user.role === "system_admin" ? "系統管理員" : user.role === "developer" ? "開發者" : "訪客",
        user.role === "system_admin" ? "primary" : "neutral",
      )}</td>
      <td>${badge(user.status === "active" ? "啟用" : "停權", user.status === "active" ? "success" : "error")}</td>
      <td class="text-xs">${esc(user.workspace_slug ?? "—")}</td>
      <td class="text-xs text-base-content/60">${esc(new Date(user.created_at).toLocaleString("zh-TW"))}</td>
      <td class="text-right">
        ${
          user.role === "system_admin"
            ? ""
            : `<form method="post" action="/admin/users/${esc(user.id)}/status">
                 <input type="hidden" name="status" value="${user.status === "active" ? "suspended" : "active"}" />
                 <button class="btn btn-ghost btn-xs ${user.status === "active" ? "text-error" : "text-success"}" type="submit">
                   ${user.status === "active" ? "停權" : "恢復"}
                 </button>
               </form>`
        }
      </td>
    </tr>`,
  );
  return layout({
    title: "使用者管理",
    user: input.user,
    active: "/admin/users",
    content: `
      ${pageHeader("使用者管理", "開發者採開放註冊；管理員可停權或恢復帳號。")}
      ${table(["使用者", "角色", "狀態", "工作區", "註冊時間", ""], rows, "目前沒有使用者。")}
    `,
  });
}

export function adminCubesPage(input: {
  user: SessionUser;
  versions: CubeVersionRecord[];
  installed: InstallationView[];
  boundVersionIds?: string[];
  error?: string | null;
  ok?: string | null;
}): string {
  const { user, versions, installed, boundVersionIds = [], error, ok } = input;
  const rows = versions.map((version) => {
    const active = installed.some((inst) => inst.cubeVersionId === version.id);
    const bound = boundVersionIds.includes(version.id);
    return `<tr>
      <td>
        <div class="font-medium">${esc(version.name)}</div>
        <div class="font-mono text-xs text-base-content/50">${esc(version.cubeId)}</div>
      </td>
      <td>${badge(typeNames[version.type] ?? version.type, "neutral")}</td>
      <td class="font-mono text-xs">${esc(version.version)}</td>
      <td>${badge(version.status, version.status === "published" ? "success" : "warning")}</td>
      <td class="font-mono text-[10px] text-base-content/50">${esc(version.checksum.slice(0, 12))}…</td>
      <td class="text-xs text-base-content/60">${esc((version.sizeBytes / 1024).toFixed(1))} KB</td>
      <td class="text-right">
        <form method="post" action="/admin/cubes/${esc(version.id)}/status" class="inline">
          <input type="hidden" name="status" value="${version.status === "published" ? "security_hold" : "published"}" />
          <button class="btn btn-ghost btn-xs ${version.status === "published" ? "text-warning" : "text-success"}" type="submit">
            ${version.status === "published" ? "安全下架" : "重新發布"}
          </button>
        </form>
        ${
          bound
            ? `<button class="btn btn-ghost btn-xs text-base-content/40" type="button" disabled title="正被綁定使用，請先解除綁定">刪除</button>`
            : `<form method="post" action="/admin/cubes/${esc(version.id)}/delete" class="inline"
                 onsubmit="return confirm('刪除 ${esc(version.cubeId)}@${esc(version.version)}？此動作無法復原。')">
                 <button class="btn btn-ghost btn-xs text-error" type="submit">刪除</button>
               </form>`
        }
      </td>
    </tr>`;
  });
  return layout({
    title: "Cube 資源庫",
    user,
    active: "/admin/cubes",
    content: `
      ${pageHeader("Cube 資源庫", "初期僅匯入平台自製的第一方 Cube。")}
      ${flashBlock({ ok: ok ?? undefined, error: error ?? undefined })}
      <div class="grid gap-5 lg:grid-cols-3">
        <form method="post" action="/admin/cubes/upload" enctype="multipart/form-data" class="card h-fit border border-base-300 bg-base-100">
          <div class="card-body gap-3">
            <h2 class="font-semibold">匯入官方 Cube</h2>
            <p class="text-xs text-base-content/60">上傳 zip，系統會檢查 manifest、entry、路徑與壓縮比，通過後立即發布。</p>
            <input class="file-input file-input-bordered file-input-sm" type="file" name="package" accept=".zip" required />
            <button class="btn btn-primary btn-sm" type="submit">驗證並發布</button>
            <p class="text-xs text-base-content/50">格式：cube.json + config.schema.json + dist/index.js</p>
          </div>
        </form>
        <div class="lg:col-span-2">
          ${table(["Cube", "類型", "版本", "狀態", "Checksum", "大小", ""], rows, "尚未匯入任何 Cube。")}
        </div>
      </div>
    `,
  });
}

export function adminMarketplacePage(input: {
  user: SessionUser;
  available: boolean;
  entries: MarketplaceCubeEntry[];
  installedRefs: string[];
  ok?: string | null;
  error?: string | null;
}): string {
  const { user, available, entries, installedRefs, ok, error } = input;
  const rows = entries.map((entry) => {
    const ref = `${entry.id}@${entry.version}`;
    const installed = installedRefs.includes(ref);
    return `<tr>
      <td>
        <div class="font-medium">${esc(entry.name)}</div>
        <div class="font-mono text-xs text-base-content/50">${esc(entry.id)}</div>
      </td>
      <td>${badge(typeNames[entry.type] ?? entry.type, "neutral")}</td>
      <td class="font-mono text-xs">${esc(entry.version)}</td>
      <td class="text-xs text-base-content/60">${esc(entry.description ?? "—")}</td>
      <td class="text-right">
        ${
          installed
            ? badge("已安裝", "success")
            : `<form method="post" action="/admin/marketplace/${encodeURIComponent(entry.id)}/download" class="inline">
                 <input type="hidden" name="version" value="${esc(entry.version)}" />
                 <button class="btn btn-primary btn-xs" type="submit">下載並安裝</button>
               </form>`
        }
      </td>
    </tr>`;
  });
  return layout({
    title: "市集",
    user,
    active: "/admin/marketplace",
    content: `
      ${pageHeader("市集", "由 marketplace 插槽的 Cube 提供列表與下載；Kernel 負責解壓、驗證與寫入。")}
      ${flashBlock({ ok: ok ?? undefined, error: error ?? undefined })}
      ${
        available
          ? ""
          : `<div class="mb-4 rounded-xl border border-dashed border-base-300 bg-base-100 p-6 text-sm text-base-content/60">
               尚未綁定可用的 marketplace Cube。請先到「平台綁定」設定 marketplace 插槽。
             </div>`
      }
      <div class="mb-4 alert alert-warning">
        <span>⚠️ 此 Cube 尚未經過沙盒測試，請確認來源安全</span>
      </div>
      ${table(["Cube", "類型", "版本", "說明", ""], rows, "市集目前沒有可下載的 Cube。")}
    `,
  });
}

export function adminBindingsPage(input: {
  user: SessionUser;
  versions: CubeVersionRecord[];
  installations: InstallationView[];
  bindings: BindingRow[];
  platform: { slot: string; installation: InstallationView | null; allowInherit: boolean }[];
  ok?: string | null;
  error?: string | null;
}): string {
  const { user, versions, installations, platform, ok, error } = input;
  const slots = ["marketplace", "ai", "agent", "policy", "db", "store", "auth"];
  const typeForSlot: Record<string, string> = {
    marketplace: "marketplace-cube",
    ai: "ai-cube",
    agent: "agent-cube",
    policy: "policy-cube",
    db: "db-cube",
    store: "store-cube",
    auth: "auth-cube",
  };
  const inheritable = ["marketplace", "ai", "agent", "policy"];
  const cards = slots
    .map((slot) => {
      const current = platform.find((item) => item.slot === slot);
      const filtered = versions.filter((version) => version.type === typeForSlot[slot] && version.status === "published");
      const options = filtered
        .map(
          (version) =>
            `<option value="${esc(version.id)}" ${current?.installation?.cubeVersionId === version.id ? "selected" : ""}>${esc(version.name)} · ${esc(version.version)}</option>`,
        )
        .join("");
      const statusBadge = current?.installation
        ? current.installation.status === "active"
          ? badge("已驗證", "success")
          : badge("未驗證", "warning")
        : badge("未綁定", "neutral");
      return `<form method="post" action="/admin/bindings/${esc(slot)}" class="card border border-base-300 bg-base-100">
        <div class="card-body gap-3">
          <div class="flex items-center justify-between">
            <h3 class="font-semibold">${esc(slotNames[slot])}</h3>
            ${statusBadge}
          </div>
          <select class="select select-bordered select-sm" name="versionId">
            <option value="">— 未綁定 —</option>
            ${options}
          </select>
          <textarea class="textarea textarea-bordered textarea-sm font-mono text-xs" name="config" rows="4">${esc(
            JSON.stringify(current?.installation?.config ?? {}, null, 2),
          )}</textarea>
          ${
            inheritable.includes(slot)
              ? `<label class="label cursor-pointer justify-start gap-2">
            <input class="checkbox checkbox-sm" type="checkbox" name="allowInherit" value="1" ${current?.allowInherit ? "checked" : ""} />
            <span class="label-text text-xs">允許工作區繼承此插槽</span>
          </label>`
              : ""
          }
          <button class="btn btn-sm btn-primary" type="submit">套用並驗證契約</button>
        </div>
      </form>`;
    })
    .join("");
  return layout({
    title: "平台綁定",
    user,
    active: "/admin/bindings",
    content: `
      ${pageHeader("平台綁定", "決定全平台預設要使用哪個 Cube；工作區可覆寫可繼承的插槽。")}
      ${flashBlock({ ok: ok ?? undefined, error: error ?? undefined })}
      <div class="grid gap-4 md:grid-cols-2 lg:grid-cols-3">${cards}</div>
      <div class="mt-6">
        ${table(
          ["已建立的平台安裝", "Cube", "版本", "狀態"],
          installations.map(
            (inst) => `<tr>
              <td class="font-mono text-xs">${esc(inst.id)}</td>
              <td>${esc(inst.version.name)}</td>
              <td class="font-mono text-xs">${esc(inst.version.version)}</td>
              <td>${badge(inst.status, inst.status === "active" ? "success" : "warning")}</td>
            </tr>`,
          ),
          "尚未建立平台安裝。",
        )}
      </div>
    `,
  });
}

export function adminAiPage(input: {
  user: SessionUser;
  installation: InstallationView | null;
  hasSecret: boolean;
  error?: string | null;
  ok?: string | null;
}): string {
  const { user, installation, hasSecret, error, ok } = input;
  const cfg = installation?.config ?? {};
  return layout({
    title: "AI 設定",
    user,
    active: "/admin/ai",
    content: `
      ${pageHeader("AI 設定", "更新平台預設 AI Cube 的端點、模型與金鑰；不需重啟服務。")}
      ${error ? `<div class="alert alert-error mb-4"><span>${esc(error)}</span></div>` : ""}
      ${ok ? `<div class="alert alert-success mb-4"><span>${esc(ok)}</span></div>` : ""}
      ${
        installation
          ? `<form method="post" action="/admin/ai" class="card max-w-2xl border border-base-300 bg-base-100">
              <div class="card-body gap-3">
                <div class="flex items-center justify-between">
                  <h2 class="font-semibold">${esc(installation.version.name)}</h2>
                  ${badge(hasSecret ? "金鑰已設定" : "金鑰未設定", hasSecret ? "success" : "warning")}
                </div>
                <label class="form-control"><span class="label-text">Base URL</span>
                  <input class="input input-bordered" name="baseUrl" required value="${esc(String(cfg.baseUrl ?? ""))}" />
                </label>
                <label class="form-control"><span class="label-text">Model</span>
                  <input class="input input-bordered" name="model" required value="${esc(String(cfg.model ?? ""))}" />
                </label>
                <div class="grid grid-cols-2 gap-3">
                  <label class="form-control"><span class="label-text">Temperature</span>
                    <input class="input input-bordered" type="number" step="0.1" min="0" max="2" name="temperature" value="${esc(String(cfg.temperature ?? 0.7))}" />
                  </label>
                  <label class="form-control"><span class="label-text">Max tokens</span>
                    <input class="input input-bordered" type="number" min="1" max="32768" name="maxTokens" value="${esc(String(cfg.maxTokens ?? 4096))}" />
                  </label>
                </div>
                <label class="form-control"><span class="label-text">OpenAI API Key（留空表示不變）</span>
                  <input class="input input-bordered" type="password" name="apiKey" placeholder="sk-..." />
                </label>
                <button class="btn btn-primary btn-sm" type="submit">儲存 AI 設定</button>
              </div>
            </form>`
          : `<div class="alert alert-warning"><span>平台尚未綁定 AI Cube，請先到平台綁定頁設定。</span></div>`
      }
    `,
  });
}

export function adminAuditPage(input: { user: SessionUser; logs: AuditRow[] }): string {
  const { user, logs } = input;
  return layout({
    title: "稽核日誌",
    user,
    active: "/admin/audit",
    content: `
      ${pageHeader("稽核日誌", "登入、API Key、綁定、Cube 與每次執行的決策；以 hash chain 串接。")}
      ${table(
        ["時間", "動作", "角色 / 對象", "工作區", "結果", "Hash"],
        logs.map(
          (log) => `<tr>
            <td class="whitespace-nowrap text-xs text-base-content/60">${esc(new Date(log.ts).toLocaleString("zh-TW"))}</td>
            <td class="font-medium">${esc(log.action)}</td>
            <td class="text-xs">${esc(log.actor_type)}${log.actor_id ? ` · ${esc(log.actor_id)}` : ""}</td>
            <td class="font-mono text-xs">${esc(log.workspace_id ?? "—")}</td>
            <td>${badge(
              log.result === "deny" || log.result === "error" ? "失敗" : "成功",
              log.result === "deny" || log.result === "error" ? "error" : "success",
            )}</td>
            <td class="font-mono text-[10px] text-base-content/50">${esc(log.hash.slice(0, 10))}…</td>
          </tr>`,
        ),
        "目前沒有稽核紀錄。",
      )}
    `,
  });
}

export function adminSkillsPage(input: {
  user: SessionUser;
  skills: SkillRecord[];
  error?: string | null;
  ok?: string | null;
}): string {
  const { user, skills, error, ok } = input;
  const rows = skills.map(
    (skill) => `<tr>
      <td>
        <div class="font-medium">${esc(skill.name)}</div>
        <div class="font-mono text-xs text-base-content/50">${esc(skill.slug)}</div>
      </td>
      <td class="max-w-xs text-xs text-base-content/60">${esc(skill.description || "—")}</td>
      <td>${badge(skill.enabled ? "啟用" : "停用", skill.enabled ? "success" : "neutral")}</td>
      <td class="whitespace-nowrap text-xs text-base-content/60">${esc(new Date(skill.updatedAt).toLocaleString("zh-TW"))}</td>
      <td class="text-right">
        <div class="flex justify-end gap-2">
          <a class="btn btn-ghost btn-xs" href="/admin/skills/${esc(skill.id)}">編輯</a>
          <form method="post" action="/admin/skills/${esc(skill.id)}/toggle">
            <button class="btn btn-ghost btn-xs" type="submit">${skill.enabled ? "停用" : "啟用"}</button>
          </form>
        </div>
      </td>
    </tr>`,
  );
  return layout({
    title: "Skills",
    user,
    active: "/admin/skills",
    content: `
      ${pageHeader("Skills", "Skill 是存在系統資料庫的紀錄，不是 Cube；平台會把啟用中的 skill 內容放入執行計畫。")}
      ${error ? `<div class="alert alert-error mb-4"><span>${esc(error)}</span></div>` : ""}
      ${ok ? `<div class="alert alert-success mb-4"><span>${esc(ok)}</span></div>` : ""}
      <div class="grid gap-5 lg:grid-cols-3">
        <form method="post" action="/admin/skills" class="card h-fit border border-base-300 bg-base-100">
          <div class="card-body gap-3">
            <h2 class="font-semibold">新增 Skill</h2>
            <label class="form-control"><span class="label-text">名稱</span>
              <input class="input input-bordered input-sm" name="name" required maxlength="80" />
            </label>
            <label class="form-control"><span class="label-text">Slug</span>
              <input class="input input-bordered input-sm font-mono" name="slug" required pattern="[a-z0-9][a-z0-9-]{1,40}" placeholder="general" />
            </label>
            <label class="form-control"><span class="label-text">說明</span>
              <input class="input input-bordered input-sm" name="description" maxlength="500" />
            </label>
            <label class="form-control"><span class="label-text">Skill 內容（Markdown）</span>
              <textarea class="textarea textarea-bordered font-mono text-xs" name="content" rows="10" required maxlength="40000"></textarea>
            </label>
            <label class="label cursor-pointer justify-start gap-2">
              <input class="checkbox checkbox-sm" type="checkbox" name="enabled" value="1" checked />
              <span class="label-text text-xs">建立後立即啟用</span>
            </label>
            <button class="btn btn-primary btn-sm" type="submit">新增</button>
          </div>
        </form>
        <div class="lg:col-span-2">
          ${table(["Skill", "說明", "狀態", "更新時間", ""], rows, "尚未建立任何 skill。")}
        </div>
      </div>
    `,
  });
}

export function adminSkillEditPage(input: {
  user: SessionUser;
  skill: SkillRecord;
  error?: string | null;
}): string {
  const { user, skill, error } = input;
  return layout({
    title: `編輯 ${skill.name}`,
    user,
    active: "/admin/skills",
    content: `
      ${pageHeader("編輯 Skill", "修改後會立即影響下一次執行。")}
      ${error ? `<div class="alert alert-error mb-4"><span>${esc(error)}</span></div>` : ""}
      <form method="post" action="/admin/skills/${esc(skill.id)}" class="card max-w-3xl border border-base-300 bg-base-100">
        <div class="card-body gap-3">
          <div class="grid gap-3 md:grid-cols-2">
            <label class="form-control"><span class="label-text">名稱</span>
              <input class="input input-bordered" name="name" required maxlength="80" value="${esc(skill.name)}" />
            </label>
            <label class="form-control"><span class="label-text">Slug</span>
              <input class="input input-bordered font-mono" name="slug" required pattern="[a-z0-9][a-z0-9-]{1,40}" value="${esc(skill.slug)}" />
            </label>
          </div>
          <label class="form-control"><span class="label-text">說明</span>
            <input class="input input-bordered" name="description" maxlength="500" value="${esc(skill.description)}" />
          </label>
          <label class="form-control"><span class="label-text">Skill 內容（Markdown）</span>
            <textarea class="textarea textarea-bordered font-mono text-sm" name="content" rows="16" required maxlength="40000">${esc(skill.content)}</textarea>
          </label>
          <label class="label cursor-pointer justify-start gap-2">
            <input class="checkbox checkbox-sm" type="checkbox" name="enabled" value="1" ${skill.enabled ? "checked" : ""} />
            <span class="label-text text-xs">啟用</span>
          </label>
          <div class="flex gap-2">
            <button class="btn btn-primary btn-sm" type="submit">儲存</button>
            <a class="btn btn-ghost btn-sm" href="/admin/skills">返回</a>
          </div>
        </div>
      </form>
    `,
  });
}

