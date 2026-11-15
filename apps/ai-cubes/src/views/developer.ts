import type { CubeVersionRecord, SessionUser } from "@aicubes/shared";
import type {
  ApiKeyView,
  InstallationView,
  RecentRun,
  SkillRecord,
  UsageSummary,
} from "@aicubes/kernel";
import { badge, esc, flashBlock, layout, pageHeader, statCard, table } from "./layout";

const slotNames: Record<string, string> = {
  ai: "AI Cube",
  agent: "Agent Cube",
  policy: "Policy Cube",
  db: "Database Cube",
  store: "Store Cube",
  auth: "App Auth Cube",
};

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

export function developerDashboard(input: {
  user: SessionUser;
  summary: UsageSummary;
  runs: RecentRun[];
  plan: { agent: InstallationView | null; ai: InstallationView | null };
  skills: SkillRecord[];
}): string {
  const { user, summary, runs, plan, skills } = input;
  const runRows = runs.slice(0, 6).map(
    (run) => `<tr>
      <td class="font-mono text-xs">${esc(run.id)}</td>
      <td>${esc(run.model || "—")}</td>
      <td>${badge(run.status, run.status === "completed" ? "success" : run.status === "failed" ? "error" : "warning")}</td>
      <td class="text-right">${esc(run.latency_ms ?? 0)} ms</td>
      <td class="text-right text-xs text-base-content/60">${esc(new Date(run.started_at).toLocaleString("zh-TW"))}</td>
    </tr>`,
  );
  return layout({
    title: "開發者總覽",
    user,
    active: "/app",
    content: `
      ${pageHeader("開發者總覽", `工作區 ${user.workspaceSlug ?? ""} 的即時狀態`, `<a class="btn btn-primary btn-sm" href="/app/keys">建立 API Key</a>`)}
      <div class="grid gap-4 md:grid-cols-4">
        ${statCard("近 30 天請求", summary.total_runs)}
        ${statCard("Prompt tokens", summary.total_prompt_tokens)}
        ${statCard("Completion tokens", summary.total_completion_tokens)}
        ${statCard("平均延遲", summary.total_runs ? `${Math.round(summary.total_latency_ms / summary.total_runs)} ms` : "—")}
      </div>

      <div class="mt-6 grid gap-5 lg:grid-cols-3">
        <div class="card border border-base-300 bg-base-100 lg:col-span-2">
          <div class="card-body">
            <div class="flex items-center justify-between">
              <h2 class="font-semibold">目前生效的 Cube</h2>
              <a class="link link-primary text-sm" href="/app/bindings">調整綁定</a>
            </div>
            <div class="mt-3 grid gap-3 sm:grid-cols-3">
              ${[
                {
                  label: "Agent",
                  value: plan.agent ? plan.agent.version.name : "未綁定",
                  note: plan.agent
                    ? `${plan.agent.version.cubeId}@${plan.agent.version.version}`
                    : "請設定綁定",
                },
                {
                  label: "AI",
                  value: plan.ai ? plan.ai.version.name : "未綁定",
                  note: plan.ai
                    ? `${plan.ai.version.cubeId}@${plan.ai.version.version}`
                    : "請設定綁定",
                },
                {
                  label: "Skills",
                  value: skills.length ? `${skills.length} 個啟用` : "未啟用",
                  note: skills.length ? skills.map((skill) => skill.name).join("、") : "由平台管理",
                },
              ]
                .map(
                  (item) => `<div class="rounded-xl border border-base-300 p-4">
                    <div class="text-xs text-base-content/50">${esc(item.label)}</div>
                    <div class="mt-1 font-medium">${esc(item.value)}</div>
                    <div class="mt-1 text-xs text-base-content/50">${esc(item.note)}</div>
                  </div>`,
                )
                .join("")}
            </div>
          </div>
        </div>
        <div class="card border border-base-300 bg-base-100">
          <div class="card-body">
            <h2 class="font-semibold">快速開始</h2>
            <p class="mt-1 text-sm text-base-content/60">用你的 API Key 呼叫平台。</p>
            <pre class="mt-3 overflow-x-auto rounded-lg bg-base-200 p-3 text-xs">curl -N http://localhost:7000/v1/runs \\
  -H "Authorization: Bearer sk_live_..." \\
  -H "Content-Type: application/json" \\
  -d '{"input":{"messages":[{"role":"user","content":"你好"}]}}'</pre>
            <a class="btn btn-outline btn-sm mt-3" href="/app/playground">打開 Playground</a>
          </div>
        </div>
      </div>

      <div class="mt-6">
        <h2 class="mb-3 font-semibold">最近執行</h2>
        ${table(["Run", "Model", "狀態", "延遲", "時間"], runRows, "還沒有執行紀錄，先到 Playground 試一次。")}
      </div>
    `,
  });
}

export function keysPage(input: {
  user: SessionUser;
  keys: ApiKeyView[];
  newPlain?: string | null;
  error?: string | null;
}): string {
  const { user, keys, newPlain, error } = input;
  const rows = keys.map(
    (key) => `<tr>
      <td class="font-medium">${esc(key.name)}</td>
      <td class="font-mono text-xs">${esc(key.prefix)}…</td>
      <td class="text-xs">${esc(key.scopes)}</td>
      <td>${key.revoked_at ? badge("已撤銷", "error") : key.expires_at ? badge("有期限", "warning") : badge("啟用中", "success")}</td>
      <td class="text-xs text-base-content/60">${esc(new Date(key.created_at).toLocaleString("zh-TW"))}</td>
      <td class="text-right">
        ${
          key.revoked_at
            ? ""
            : `<form method="post" action="/app/keys/${esc(key.id)}/revoke" onsubmit="return confirm('確定撤銷這個 Key？')">
                 <button class="btn btn-ghost btn-xs text-error" type="submit">撤銷</button>
               </form>`
        }
      </td>
    </tr>`,
  );
  return layout({
    title: "API Keys",
    user,
    active: "/app/keys",
    content: `
      ${pageHeader("API Keys", "Key 只在建立時顯示一次，平台只儲存 hash。")}
      ${
        newPlain
          ? `<div class="alert alert-success mb-5 items-start">
               <div>
                 <div class="font-semibold">新的 API Key 已建立</div>
                 <p class="mt-1 text-sm">請立即複製，關閉後不會再顯示。</p>
                 <code class="mt-2 block overflow-x-auto rounded-lg bg-base-100 p-3 text-xs">${esc(newPlain)}</code>
               </div>
             </div>`
          : ""
      }
      ${error ? `<div class="alert alert-error mb-4"><span>${esc(error)}</span></div>` : ""}
      <div class="grid gap-5 lg:grid-cols-3">
        <form method="post" action="/app/keys" class="card h-fit border border-base-300 bg-base-100">
          <div class="card-body gap-3">
            <h2 class="font-semibold">建立 Key</h2>
            <label class="form-control"><span class="label-text">名稱</span>
              <input class="input input-bordered input-sm" name="name" required maxlength="60" placeholder="production" />
            </label>
            <label class="form-control"><span class="label-text">Scopes</span>
              <label class="label cursor-pointer justify-start gap-2"><input class="checkbox checkbox-sm checkbox-primary" type="checkbox" name="scopes" value="runs:create" checked /> <span class="label-text">runs:create</span></label>
              <label class="label cursor-pointer justify-start gap-2"><input class="checkbox checkbox-sm checkbox-primary" type="checkbox" name="scopes" value="runs:read" checked /> <span class="label-text">runs:read</span></label>
              <label class="label cursor-pointer justify-start gap-2"><input class="checkbox checkbox-sm checkbox-primary" type="checkbox" name="scopes" value="models:list" /> <span class="label-text">models:list</span></label>
            </label>
            <label class="form-control"><span class="label-text">有效天數（0 = 永久）</span>
              <input class="input input-bordered input-sm" type="number" name="expiresInDays" min="0" max="3650" value="0" />
            </label>
            <button class="btn btn-primary btn-sm" type="submit">建立</button>
          </div>
        </form>
        <div class="lg:col-span-2">
          ${table(["名稱", "前綴", "Scopes", "狀態", "建立時間", ""], rows, "還沒有 API Key。")}
        </div>
      </div>
    `,
  });
}

export function catalogPage(input: {
  user: SessionUser;
  versions: CubeVersionRecord[];
  installed: InstallationView[];
}): string {
  const { user, versions, installed } = input;
  const cards = versions.map((version) => {
    const isInstalled = installed.some((inst) => inst.cubeVersionId === version.id);
    return `<div class="card border border-base-300 bg-base-100">
      <div class="card-body gap-2 p-5">
        <div class="flex items-start justify-between gap-2">
          <div>
            <div class="text-xs text-base-content/50">${esc(typeNames[version.type] ?? version.type)}</div>
            <h3 class="font-semibold">${esc(version.name)}</h3>
          </div>
          ${badge(version.status === "published" ? "已發布" : version.status, version.status === "published" ? "success" : "warning")}
        </div>
        <p class="text-sm text-base-content/60">${esc(version.manifest.description ?? "")}</p>
        <div class="mt-1 font-mono text-xs text-base-content/50">${esc(version.cubeId)}@${esc(version.version)}</div>
        <div class="mt-2 flex items-center justify-between">
          <span class="text-xs text-base-content/50">${esc((version.sizeBytes / 1024).toFixed(1))} KB</span>
          ${
            isInstalled
              ? badge("已安裝到工作區", "success")
              : `<form method="post" action="/app/catalog/${esc(version.id)}/install">
                   <button class="btn btn-sm btn-outline" type="submit">安裝到工作區</button>
                 </form>`
          }
        </div>
      </div>
    </div>`;
  });
  return layout({
    title: "Cube 目錄",
    user,
    active: "/app/catalog",
    content: `
      ${pageHeader("Cube 目錄", "平台已發布的第一方 Cube；安裝後可在綁定頁啟用。")}
      ${
        cards.length
          ? `<div class="grid gap-4 md:grid-cols-3">${cards.join("")}</div>`
          : `<div class="rounded-xl border border-dashed border-base-300 bg-base-100 p-10 text-center text-sm text-base-content/50">平台尚未發布任何 Cube。請管理員先到 Cube 資源庫匯入。</div>`
      }
      <div class="mt-6">
        ${table(
          ["已安裝 Cube", "類型", "版本", "狀態"],
          installed.map(
            (inst) => `<tr>
              <td class="font-medium">${esc(inst.version.name)}</td>
              <td>${esc(typeNames[inst.version.type] ?? inst.version.type)}</td>
              <td class="font-mono text-xs">${esc(inst.version.version)}</td>
              <td>${badge(inst.status, inst.status === "active" ? "success" : "warning")}</td>
            </tr>`,
          ),
          "尚未安裝任何 Cube。",
        )}
      </div>
    `,
  });
}

export function bindingsPage(input: {
  user: SessionUser;
  slots: {
    slot: string;
    current: InstallationView | null;
    versions: CubeVersionRecord[];
  }[];
  ok?: string | null;
  error?: string | null;
}): string {
  const { user, slots, ok, error } = input;
  const cards = slots
    .map(({ slot, current, versions }) => {
      const options = versions
        .map(
          (version) =>
            `<option value="${esc(version.id)}" ${current?.cubeVersionId === version.id ? "selected" : ""}>${esc(version.name)} · ${esc(version.version)}</option>`,
        )
        .join("");
      const statusBadge = current
        ? current.status === "active"
          ? badge("已驗證", "success")
          : badge("未驗證", "warning")
        : badge("繼承平台", "neutral");
      return `<form method="post" action="/app/bindings/${esc(slot)}" class="card border border-base-300 bg-base-100">
        <div class="card-body gap-3">
          <div class="flex items-center justify-between">
            <h3 class="font-semibold">${esc(slotNames[slot] ?? slot)}</h3>
            ${statusBadge}
          </div>
          <div class="text-xs text-base-content/50">
            目前：${current ? `${esc(current.version.name)} ${esc(current.version.version)}` : "未綁定"}
          </div>
          <select class="select select-bordered select-sm" name="versionId" ${versions.length === 0 ? "disabled" : ""}>
            <option value="">— 使用平台預設 —</option>
            ${options}
          </select>
          <textarea class="textarea textarea-bordered textarea-sm font-mono text-xs" name="config" rows="4">${esc(JSON.stringify(current?.config ?? {}, null, 2))}</textarea>
          <button class="btn btn-sm btn-primary" type="submit" ${versions.length === 0 ? "disabled" : ""}>儲存綁定</button>
        </div>
      </form>`;
    })
    .join("");
  return layout({
    title: "我的綁定",
    user,
    active: "/app/bindings",
    content: `
      ${pageHeader("工作區綁定", "未設定的插槽會繼承平台預設。")}
      ${flashBlock({ ok: ok ?? undefined, error: error ?? undefined })}
      <div class="grid gap-4 md:grid-cols-2">${cards}</div>
    `,
  });
}

export function playgroundPage(user: SessionUser, current: { agent: InstallationView | null; ai: InstallationView | null }): string {
  return layout({
    title: "Playground",
    user,
    active: "/app/playground",
    content: `
      ${pageHeader("Playground", "用目前工作區的綁定直接測試 Agent。")}
      <div class="grid gap-5 lg:grid-cols-3">
        <form class="card border border-base-300 bg-base-100 lg:col-span-2" id="playground-form">
          <div class="card-body gap-3">
            <div class="flex flex-wrap gap-2 text-xs">
              <span class="badge badge-ghost">Agent：${esc(current.agent?.version.name ?? "未綁定")}</span>
              <span class="badge badge-ghost">AI：${esc(current.ai?.version.name ?? "未綁定")}</span>
              <span class="badge badge-ghost">Model：${esc(String(current.ai?.config.model ?? "—"))}</span>
            </div>
            <label class="form-control"><span class="label-text">你的訊息</span>
              <textarea id="prompt" class="textarea textarea-bordered h-32" placeholder="例如：用 TypeScript 寫一個 LRU cache，並解釋時間複雜度。">用 TypeScript 寫一個 LRU cache，並解釋時間複雜度。</textarea>
            </label>
            <div class="flex items-center justify-between">
              <span class="text-xs text-base-content/50">會經過第一道稽核、JWT 信封與 Worker 執行。</span>
              <button class="btn btn-primary btn-sm" type="submit">送出</button>
            </div>
          </div>
        </form>
        <div class="card border border-base-300 bg-base-100">
          <div class="card-body">
            <h3 class="font-semibold">輸出</h3>
            <pre id="output" class="mt-2 min-h-40 whitespace-pre-wrap rounded-lg bg-base-200 p-3 text-sm"></pre>
            <div id="meta" class="mt-2 text-xs text-base-content/50"></div>
          </div>
        </div>
      </div>
      <script>
        const form = document.getElementById('playground-form');
        const output = document.getElementById('output');
        const meta = document.getElementById('meta');
        form.addEventListener('submit', async (event) => {
          event.preventDefault();
          output.textContent = '';
          meta.textContent = '連線中…';
          const prompt = document.getElementById('prompt').value.trim();
          if (!prompt) return;
          const res = await fetch('/app/playground/run', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ input: { messages: [{ role: 'user', content: prompt }] } })
          });
          if (!res.ok) {
            const text = await res.text();
            output.textContent = '錯誤：' + text;
            meta.textContent = '';
            return;
          }
          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';
          let usage = null;
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const parts = buffer.split('\\n\\n');
            buffer = parts.pop();
            for (const part of parts) {
              const lines = part.split('\\n');
              const typeLine = lines.find((line) => line.startsWith('event:'));
              const dataLine = lines.find((line) => line.startsWith('data:'));
              if (!dataLine) continue;
              const type = typeLine ? typeLine.slice(6).trim() : 'message';
              let data;
              try { data = JSON.parse(dataLine.slice(5).trim()); } catch { continue; }
              if (type === 'message.delta') output.textContent += data.delta;
              else if (type === 'usage') { usage = data; meta.textContent = 'tokens：' + data.promptTokens + ' / ' + data.completionTokens; }
              else if (type === 'run.failed') { output.textContent += '\\n[錯誤] ' + data.message; meta.textContent = data.code; }
              else if (type === 'run.completed') { meta.textContent = (meta.textContent || '') + ' · 完成'; }
            }
          }
        });
      </script>
    `,
  });
}

export function usagePage(user: SessionUser, summary: UsageSummary, runs: RecentRun[]): string {
  return layout({
    title: "用量",
    user,
    active: "/app/usage",
    content: `
      ${pageHeader("用量", "近 30 天統計，資料來自 System SQLite。")}
      <div class="grid gap-4 md:grid-cols-4">
        ${statCard("請求數", summary.total_runs)}
        ${statCard("Prompt tokens", summary.total_prompt_tokens)}
        ${statCard("Completion tokens", summary.total_completion_tokens)}
        ${statCard("平均延遲", summary.total_runs ? `${Math.round(summary.total_latency_ms / summary.total_runs)} ms` : "—")}
      </div>
      <div class="mt-6">
        ${table(
          ["Run", "Model", "狀態", "Prompt", "Completion", "延遲", "時間"],
          runs.map(
            (run) => `<tr>
              <td class="font-mono text-xs">${esc(run.id)}</td>
              <td>${esc(run.model || "—")}</td>
              <td>${badge(run.status === "completed" ? "完成" : run.status, run.status === "completed" ? "success" : "warning")}</td>
              <td class="text-right">${esc(run.prompt_tokens)}</td>
              <td class="text-right">${esc(run.completion_tokens)}</td>
              <td class="text-right">${esc(run.latency_ms ?? 0)} ms</td>
              <td class="text-xs text-base-content/60">${esc(new Date(run.started_at).toLocaleString("zh-TW"))}</td>
            </tr>`,
          ),
          "還沒有用量紀錄。",
        )}
      </div>
    `,
  });
}
