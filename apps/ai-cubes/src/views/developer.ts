import type { CubeVersionRecord, PageModel, SessionUser } from "@aicubes/shared";
import type {
  AuditRow,
  InstallationView,
  RecentRun,
  SkillRecord,
  UsageSummary,
} from "@aicubes/kernel";
import type { AuditFilterForm } from "../services/audit-query";
import { badge, esc, flashBlock, layout, pageHeader, pager, statCard, table } from "./layout";
import { auditFilterBar } from "./audit-bar";
import { extensionRack, eyeState, robotSVG, slotState } from "./robot";
import type { SlotStatus } from "../services/bootstrap";
import type { OverviewStats } from "./overview";
import { t } from "../i18n";

const typeNames: Record<string, string> = {
  "marketplace-cube": "Marketplace",
  "ai-cube": "AI",
  "agent-cube": "Agent",
  "policy-cube": "Policy",
  "db-cube": "Database",
  "store-cube": "Store",
  "auth-cube": "Auth",
  "audit-cube": "Audit",
  "coder-cube": "Coder",
  "downstream-cube": "Downstream",
  "embedding-cube": "Embedding",
  "systemone-cube": "System One",
  "schedule-cube": "Schedule",
  "tool-cube": "Tool",
  skill: "Skill",
  assistant: "Assistant",
};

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
          ${badge(version.status === "published" ? t("已發布") : version.status, version.status === "published" ? "success" : "warning")}
        </div>
        <p class="text-sm text-base-content/60">${esc(version.manifest.description ?? "")}</p>
        <div class="mt-1 font-mono text-xs text-base-content/50">${esc(version.cubeId)}@${esc(version.version)}</div>
        <div class="mt-2 flex items-center justify-between">
          <span class="text-xs text-base-content/50">${esc((version.sizeBytes / 1024).toFixed(1))} KB</span>
          ${
            isInstalled
              ? badge(t("已安裝到工作區"), "success")
              : `<form method="post" action="/app/catalog/${esc(version.id)}/install">
                   <button class="btn btn-sm btn-outline" type="submit">${esc(t("安裝到工作區"))}</button>
                 </form>`
          }
        </div>
      </div>
    </div>`;
  });
  /*
   * 這一頁的資料（給右側助手）：卡片上有什麼、安裝按下去發生什麼事、
   * 「已安裝」怎麼判定，以及目前目錄幾個版本、這個工作區裝了幾個。
   */
  const pageModel: PageModel = {
    path: "/app/catalog",
    title: t("Cube 目錄"),
    summary:
      t("平台已發布的第一方 Cube 清單；可以把版本安裝到目前的工作區，之後到綁定頁啟用。"),
    facts: [
      t("標題說明「平台已發布的第一方 Cube；安裝後可在綁定頁啟用」——這裡只列狀態為 published 的版本。"),
      t("每個 Cube 一張卡片：類型（AI／Agent／Database／Store／Auth…）、名稱、狀態徽章（published 是綠色「已發布」、其他橘色）、manifest 的描述、cubeId@version，以及檔案大小（KB）。"),
      t("還沒裝到這個工作區的 Cube，卡片右下角是「安裝到工作區」按鈕（POST /app/catalog/\u003cversionId>/install）；按下去會建立這個工作區的 installation，然後把頁面導到總覽（/overview）。"),
      t("裝過的卡片右下角換成綠色徽章「已安裝到工作區」，沒有按鈕；判定看的是這個工作區自己的 installation，不是平台綁定 —— 繼承平台預設不算已安裝。"),
      t("下方「已安裝 Cube」表格：已安裝 Cube、類型、版本、狀態（active 綠色、其他橘色）。"),
      t("平台一個都沒發布時顯示「平台尚未發布任何 Cube。請管理員先到 Cube 資源庫匯入。」；工作區還沒安裝任何 Cube 時顯示「尚未安裝任何 Cube。」"),
      `${t("目前目錄有")} ${versions.length} ${t("個已發布版本、這個工作區已安裝")} ${installed.length} ${t("個；安裝只是把 Cube 放進工作區，還要到總覽（/overview）把插槽綁起來才會生效。")}`,
    ],
  };
  return layout({
    title: t("Cube 目錄"),
    user,
    active: "/app/catalog",
    pageModel,
    content: `
      ${pageHeader(t("Cube 目錄"), t("平台已發布的第一方 Cube；安裝後可在綁定頁啟用。"))}
      ${
        cards.length
          ? `<div class="grid gap-4 md:grid-cols-3">${cards.join("")}</div>`
          : `<div class="rounded-xl border border-dashed border-base-300 bg-base-100 p-10 text-center text-sm text-base-content/50">${esc(t("平台尚未發布任何 Cube。請管理員先到 Cube 資源庫匯入。"))}</div>`
      }
      <div class="mt-6">
        ${table(
          [t("已安裝 Cube"), t("類型"), t("版本"), t("狀態")],
          installed.map(
            (inst) => `<tr>
              <td class="font-medium">${esc(inst.version.name)}</td>
              <td>${esc(typeNames[inst.version.type] ?? inst.version.type)}</td>
              <td class="font-mono text-xs">${esc(inst.version.version)}</td>
              <td>${badge(inst.status, inst.status === "active" ? "success" : "warning")}</td>
            </tr>`,
          ),
          t("尚未安裝任何 Cube。"),
        )}
      </div>
    `,
  });
}

/**
 * 「快速開始」卡片：從舊的 `/app` 開發者總覽搬過來。
 *
 * 那一頁併進總覽時，四張用量卡與最近執行已經在總覽／用量頁，只有這段 curl 沒有
 * 別的地方可去 —— 但它正是「第一次拿到 API Key 之後要做什麼」的答案。
 */
function quickStartCard(): string {
  return `<div class="card mt-6 border border-base-300 bg-base-100">
    <div class="card-body">
      <h2 class="font-semibold">${esc(t("快速開始"))}</h2>
      <p class="mt-1 text-sm text-base-content/60">${esc(t("用你的 API Key 呼叫平台。"))}</p>
      <pre class="mt-3 overflow-x-auto rounded-lg bg-base-200 p-3 text-xs">curl -N http://localhost:7000/v1/runs \\
  -H "Authorization: Bearer sk_live_..." \\
  -H "Content-Type: application/json" \\
  -d '{"input":{"messages":[{"role":"user","content":"你好"}]}}'</pre>
      <a class="btn btn-outline btn-sm mt-3" href="/app/playground">${esc(t("打開 Playground"))}</a>
    </div>
  </div>`;
}

export function playgroundPage(user: SessionUser, current: { agent: InstallationView | null; ai: InstallationView | null }): string {
  /*
   * 這一頁的資料（給右側助手）：這場試跑用的是哪個 Agent／AI／model、
   * 送出後怎麼串流、錯誤長什麼樣子。
   */
  const pageModel: PageModel = {
    path: "/app/playground",
    title: "Playground",
    summary:
      t("用目前工作區的綁定直接跑一次 Agent（會即時串流輸出），不需要 API Key；用來確認綁定與模型能不能正常回答。"),
    facts: [
      t("標題「Playground」＋說明「用目前工作區的綁定直接測試 Agent」；用的是你登入的 session，不需要貼 API Key。"),
      `${t("表單上方三個徽章先告訴你這次用什麼：Agent 名稱、AI 名稱（沒綁定顯示「未綁定」）、AI 設定的 model（沒設定顯示「—」）；這一輪 Agent＝")}${current.agent?.version.name ?? t("未綁定")}${t("、AI＝")}${current.ai?.version.name ?? t("未綁定")}${t("、Model＝")}${String(current.ai?.config.model ?? "—")}${t("。")}`,
      t("「你的訊息」是多行輸入框，已預填一段範例（用 TypeScript 寫一個 LRU cache，並解釋時間複雜度）；表單下方寫「會經過第一道稽核、JWT 信封與 Worker 執行」。"),
      t("按「送出」會 POST /app/playground/run 並即時串流回覆；右邊「輸出」區邊跑邊長出文字，下方 meta 先顯示「連線中…」，收到 usage 後變成「tokens：prompt / completion」，跑完追加「· 完成」。"),
      t("輸入框是空的就不會送出；請求本身失敗時輸出區寫「錯誤：…」，串流中途失敗則追加一行「[錯誤] …」並在 meta 顯示錯誤代碼。"),
      t("送出跟正式呼叫走同一條路（第一道稽核、JWT 信封、Worker 執行），所以會計入用量與稽核；這一頁不選 Assistant、不留對話歷史，也不會改任何綁定。"),
    ],
  };
  return layout({
    title: "Playground",
    user,
    active: "/app/playground",
    pageModel,
    content: `
      ${pageHeader("Playground", t("用目前工作區的綁定直接測試 Agent。"))}
      <div class="grid gap-5 lg:grid-cols-3">
        <form class="card border border-base-300 bg-base-100 lg:col-span-2" id="playground-form">
          <div class="card-body gap-3">
            <div class="flex flex-wrap gap-2 text-xs">
              <span class="badge badge-ghost">${esc(t("Agent："))}${esc(current.agent?.version.name ?? t("未綁定"))}</span>
              <span class="badge badge-ghost">${esc(t("AI："))}${esc(current.ai?.version.name ?? t("未綁定"))}</span>
              <span class="badge badge-ghost">${esc(t("Model："))}${esc(String(current.ai?.config.model ?? "—"))}</span>
            </div>
            <label class="form-control"><span class="label-text">${esc(t("你的訊息"))}</span>
              <textarea id="prompt" class="textarea textarea-bordered h-32" placeholder="${esc(t("例如：用 TypeScript 寫一個 LRU cache，並解釋時間複雜度。"))}">用 TypeScript 寫一個 LRU cache，並解釋時間複雜度。</textarea>
            </label>
            <div class="flex items-center justify-between">
              <span class="text-xs text-base-content/50">${esc(t("會經過第一道稽核、JWT 信封與 Worker 執行。"))}</span>
              <button class="btn btn-primary btn-sm" type="submit">${esc(t("送出"))}</button>
            </div>
          </div>
        </form>
        <div class="card border border-base-300 bg-base-100">
          <div class="card-body">
            <h3 class="font-semibold">${esc(t("輸出"))}</h3>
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
          meta.textContent = __t("連線中…");
          const prompt = document.getElementById('prompt').value.trim();
          if (!prompt) return;
          const res = await fetch('/app/playground/run', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ input: { messages: [{ role: 'user', content: prompt }] } })
          });
          if (!res.ok) {
            const text = await res.text();
            output.textContent = __t("錯誤：") + text;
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
              else if (type === 'usage') { usage = data; meta.textContent = __t("tokens：") + data.promptTokens + ' / ' + data.completionTokens; }
              else if (type === 'run.failed') { output.textContent += __t("\\n[錯誤] ") + data.message; meta.textContent = data.code; }
              else if (type === 'run.completed') { meta.textContent = (meta.textContent || '') + __t(" · 完成"); }
            }
          }
        });
      </script>
    `,
  });
}

export function usagePage(user: SessionUser, summary: UsageSummary, runs: RecentRun[]): string {
  // 跨工作區的彙總要逐一連線到每個工作區的庫（`usageSummaryAll`／`usageByWorkspace`
  // 已移除），所以這一頁只講**這一個工作區**。全平台的數字跟著總覽頁走。
  const platformBlock = "";
  const avgLatency = summary.total_runs
    ? `${Math.round(summary.total_latency_ms / summary.total_runs)} ms`
    : "—";
  /*
   * 這一頁的資料（給右側助手）：四張卡片各是什麼、表格欄位、管理員才有的
   * 全平台彙總、以及「這裡什麼都不能改」。
   */
  const pageModel: PageModel = {
    path: "/app/usage",
    title: t("用量"),
    summary:
      t("近 30 天的請求與 token 統計（資料來自這個工作區的資料庫），下方逐筆列出最近的執行。"),
    facts: [
      `${t("四張數字卡是近 30 天統計：請求數")} ${summary.total_runs}${t("、Prompt")} ${summary.total_prompt_tokens} ${t("tokens、Completion")} ${summary.total_completion_tokens} ${t("tokens、平均延遲")} ${avgLatency}${t("（沒有任何請求時平均延遲顯示「—」）。")}`,
      t("下方「用量」表格逐筆列最近的執行，欄位是 Run、Model、狀態、Prompt、Completion、延遲、時間；狀態 completed 顯示綠色「完成」、其他橘色並原樣顯示狀態字串；沒有紀錄時顯示「還沒有用量紀錄。」"),
      t("這一頁只有這一個工作區的數字：全平台彙總要逐一連線到每個工作區的庫，改成在總覽頁呈現。"),
      t("這一頁唯讀：沒有任何按鈕能修改數字，也沒有日期範圍、匯出或搜尋。"),
      `${t("表格沒有篩選與分頁，只列最近的執行（這一輪")} ${runs.length} ${t("列）；更細的稽核紀錄在 /app/audit。")}`,
      t("用量不分角色：管理員與開發者共用同一頁，看到的都是自己工作區的數字。"),
    ],
  };
  return layout({
    title: t("用量"),
    user,
    active: "/app/usage",
    pageModel,
    content: `
      ${pageHeader(t("用量"), t("近 30 天統計，資料來自這個工作區的資料庫。"))}
      <div class="grid gap-4 md:grid-cols-4">
        ${statCard(t("請求數"), summary.total_runs)}
        ${statCard("Prompt tokens", summary.total_prompt_tokens)}
        ${statCard("Completion tokens", summary.total_completion_tokens)}
        ${statCard(t("平均延遲"), summary.total_runs ? `${Math.round(summary.total_latency_ms / summary.total_runs)} ms` : "—")}
      </div>
      ${platformBlock}
      <div class="mt-6">
        ${table(
          ["Run", "Model", t("狀態"), "Prompt", "Completion", t("延遲"), t("時間")],
          runs.map(
            (run) => `<tr>
              <td class="font-mono text-xs">${esc(run.id)}</td>
              <td>${esc(run.model || "—")}</td>
              <td>${badge(run.status === "completed" ? t("完成") : run.status, run.status === "completed" ? "success" : "warning")}</td>
              <td class="text-right">${esc(run.prompt_tokens)}</td>
              <td class="text-right">${esc(run.completion_tokens)}</td>
              <td class="text-right">${esc(run.latency_ms ?? 0)} ms</td>
              <td class="text-xs text-base-content/60">${esc(new Date(run.started_at).toLocaleString("zh-TW"))}</td>
            </tr>`,
          ),
          t("還沒有用量紀錄。"),
        )}
      </div>
    `,
  });
}

export function developerAuditPage(input: {
  user: SessionUser;
  logs: AuditRow[];
  total: number;
  page: number;
  pageCount: number;
  perPage: number;
  form: AuditFilterForm;
  params: Record<string, string>;
  actions: string[];
}): string {
  const { user, logs, total, page, pageCount, perPage, form, params, actions } = input;
  // 篩選條件留在網址上（純 GET），所以路徑要把目前的查詢字串一起寫進去。
  const query = new URLSearchParams(params).toString();
  /*
   * 這一頁的資料（給右側助手）：範圍（只有這個工作區）、篩選欄位與前綴比對的規則、
   * 表格欄位與狀態色、空狀態、分頁，以及這一輪的實際筆數。
   */
  const pageModel: PageModel = {
    path: query ? `/app/audit?${query}` : "/app/audit",
    title: t("稽核日誌"),
    summary:
      t("這個工作區的操作紀錄，可以依動作、結果與日期區間篩選；只顯示此工作區，不含訊息內容。"),
    facts: [
      t("標題說明「只顯示此工作區的操作紀錄；不含訊息內容」——平台級（不屬於任何工作區）的紀錄不會出現在這一頁。"),
      t("上方篩選列是 GET 表單，條件留在網址上（重新整理、分享連結都不會掉）：動作（前綴比對，填 run 會同時找到 run.request 與 run.execute，輸入框有 datalist 提示目前出現過的動作）、結果（全部／允許 allow／完成 ok／拒絕 deny／錯誤 error）、從（含當天）、到（含當天）。"),
      t("篩選列有兩顆按鈕：「套用」送出條件、「清除」連回 /app/audit 不帶任何條件；說明也寫著每頁筆數在「系統設定」調整（這一頁沒有改筆數的欄位）。"),
      t("表格欄位：時間、動作、角色 / 對象（actor_type · actor_id）、結果、Hash；結果是 deny 或 error 時顯示紅色「失敗」，其餘顯示綠色「成功」；Hash 只顯示前 10 碼再加刪節號。"),
      t("沒有符合條件的紀錄時表格位置顯示「沒有符合條件的稽核紀錄。」，不是一片空白。"),
      t("下方分頁列寫「共 N 筆 · 第 x / y 頁（每頁 P 筆）」；只有一頁時不畫導覽按鈕，多頁才有 第一頁／上一頁／下一頁／最後一頁，到邊界時那一顆變灰不給點。"),
      `${t("這一輪：共")} ${total} ${t("筆符合條件、第")} ${page} / ${pageCount} ${t("頁、每頁")} ${perPage} ${t("筆，表格顯示")} ${logs.length} ${t("列；目前出現過的動作名稱有")} ${actions.length} ${t("個。")}`,
    ],
  };
  return layout({
    title: t("稽核日誌"),
    user,
    active: "/app/audit",
    pageModel,
    content: `
      ${pageHeader(t("稽核日誌"), t("只顯示此工作區的操作紀錄；不含訊息內容。"))}
      ${auditFilterBar({ basePath: "/app/audit", form, actions })}
      <div class="mt-4">
        ${table(
          [t("時間"), t("動作"), t("角色 / 對象"), t("結果"), "Hash"],
          logs.map(
            (log) => `<tr>
              <td class="whitespace-nowrap text-xs text-base-content/60">${esc(new Date(log.ts).toLocaleString("zh-TW"))}</td>
              <td class="font-medium">${esc(log.action)}</td>
              <td class="text-xs">${esc(log.actor_type)}${log.actor_id ? ` · ${esc(log.actor_id)}` : ""}</td>
              <td>${badge(
                log.result === "deny" || log.result === "error" ? t("失敗") : t("成功"),
                log.result === "deny" || log.result === "error" ? "error" : "success",
              )}</td>
              <td class="font-mono text-[10px] text-base-content/50">${esc(log.hash.slice(0, 10))}…</td>
            </tr>`,
          ),
          t("沒有符合條件的稽核紀錄。"),
        )}
      </div>
      ${pager({ basePath: "/app/audit", page, pageCount, total, perPage, params })}
    `,
  });
}
