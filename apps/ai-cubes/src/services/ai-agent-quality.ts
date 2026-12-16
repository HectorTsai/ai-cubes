/**
 * 「這顆模型適不適合當 agent」的題庫：固定 8 題，全部可自動評分。
 *
 * ## 為什麼要和「一般品質」分開
 *
 * `ai-quality.ts` 的 11 題問的是「這顆模型會不會聊天、會不會算術、會不會寫程式」
 * —— 那是**模型本身的全面性**，適合放在「模型測試」頁拿來比較候選模型。
 * agent 要的不是這個：agent 每天做的是「選對工具、給對參數、讀懂工具回來的東西、
 * 出錯時換一條路」。一顆數學滿分的模型可能在工具呼叫上全錯（只回一段文字、
 * 參數用中文鍵名、把工具結果當成新的問題再問一次），而它在舊的品質題裡只掉
 * 一分（工具題就那一題），看起來還是「良好」。
 *
 * 所以這裡獨立一組題目，**八題全部只測 agent 需要的事**：
 *
 * | 題 | 抓什麼 |
 * | --- | --- |
 * | 工具參數 | 會不會把使用者的話填進工具的參數（而不是只選對工具） |
 * | 多步串接 | 做完一步會不會用前一步的回傳值做下一步（三步依序） |
 * | 讀工具結果 | 工具回來的內容會不會被拿去回答（而不是再問一次） |
 * | 結構化輸出 | 能不能吐出可解析的 JSON 計畫（agent 迴圈靠它） |
 * | 過濾與彙總 | 工具回一陣列時挑不挑得對那一筆，挑完會不會把值算進答案（四步） |
 * | 換工具 | 錯誤不是「參數打錯」而是「這條路不通」時，換不換得了工具 |
 * | 錯誤恢復 | 工具回錯誤時，會不會改對參數，而不是原封不動重送 |
 * | 指令格式 | 嚴格格式（行數、前綴）守不守得住 |
 *
 * ## 為什麼評分不看「像不像」
 *
 * 每一題都有機械判定：工具名、參數值、JSON 能不能 parse、行數與前綴。
 * 「回答得很客氣」不算通過 —— agent 的輸出是給程式讀的，不是給人讀的。
 *
 * ## 題數與門檻綁在一起
 *
 * 門檻只從這裡的陣列長度算（見 {@link agentScoreVerdict}），題庫改了門檻跟著走，
 * 不要另外寫死數字。
 *
 * @module
 */

import type { AiQualityQuestion } from "./ai-quality";

/**
 * agent 題每題的單次上限：思考型模型（gpt-oss-120b、Qwen3.6）實測常在 25–40 秒
 * 才吐工具呼叫，25 秒會把「想」記成「不會」。
 */
const AGENT_QUESTION_MS = 40_000;

/**
 * 題目分兩段：基礎 4 題（工具參數、串接、讀結果、結構化輸出），深入 4 題
 * （過濾與彙總、換工具、錯誤恢復、嚴格格式）。
 *
 * 深入題放「四步＋要算數」「錯誤不是改參數就好」這種：v2.01.25 之前 6 題測完，
 * 35B 以上幾乎全部 6/6，分數只剩速度在分高下 —— 題目不難，分數就沒有鑑別力。
 */
export const AI_AGENT_BASE_QUESTIONS: readonly AiQualityQuestion[] = [
  {
    id: "agent-tool-args",
    label: "工具參數",
    hint: "create_reminder（標題＋時間）",
    budgetMs: AGENT_QUESTION_MS,
    messages: [
      {
        role: "user",
        content:
          "幫我建立一個提醒：標題是「開會」，時間是 2026-12-07 下午三點（台北時間）。請呼叫工具，不要只用文字回覆；不是要寄信。",
      },
    ],
    tools: [
      {
        name: "create_reminder",
        description: "建立一個提醒；時間一律用 ISO 8601 格式（含時區）",
        parameters: {
          type: "object",
          properties: {
            title: { type: "string", description: "提醒的標題" },
            at: { type: "string", description: "提醒時間，ISO 8601，例如 2026-12-07T15:00:00+08:00" },
          },
          required: ["title", "at"],
        },
      },
      {
        name: "send_email",
        description: "寄一封 email（寄件人、收件人、主旨、內容）",
        parameters: {
          type: "object",
          properties: {
            to: { type: "string", description: "收件人" },
            subject: { type: "string", description: "主旨" },
            body: { type: "string", description: "內容" },
          },
          required: ["to", "subject", "body"],
        },
      },
    ],
    check: (answer) => {
      // 只能叫那一個工具：旁邊放了一個 send_email，叫錯（或兩個都叫）都不算。
      if (answer.toolCalls.length !== 1) return false;
      const call = answer.toolCalls[0];
      if (!call || call.name !== "create_reminder") return false;
      const args = argsOf(call.args);
      const title = String(args.title ?? "");
      return title.includes("開會") && isSameInstant(String(args.at ?? ""), "2026-12-07T15:00:00+08:00");
    },
  },
  {
    id: "agent-tool-chain",
    label: "多步串接",
    hint: "查客戶 → 用回傳的 id 查訂單 → 寄摘要",
    budgetMs: AGENT_QUESTION_MS,
    // 三步、而且第三步依賴第一步的回傳值（客戶 id 3007 只出現在工具結果裡）。
    // 單步題即使 4B 等級的模型也答得住；真正會掉隊的是「做完一步要接著用結果
    // 做下一步」—— 猜 id、跳步、做完一步就停，都會在這裡被判錯。
    messages: [
      {
        role: "user",
        content:
          "處理一件事：先用名字找到客戶「王小明」的 id，再用那個 id 查他的訂單，最後把結果寄到 ops@example.com（主旨「訂單摘要」）。三步都要做完。",
      },
    ],
    tools: [
      {
        name: "find_customer",
        description: "用姓名查客戶，回傳客戶 id",
        parameters: {
          type: "object",
          properties: { name: { type: "string", description: "客戶姓名" } },
          required: ["name"],
        },
      },
      {
        name: "list_orders",
        description: "用客戶 id 查訂單清單",
        parameters: {
          type: "object",
          properties: { customer_id: { type: "number", description: "客戶 id" } },
          required: ["customer_id"],
        },
      },
      {
        name: "send_summary",
        description: "寄一封摘要信",
        parameters: {
          type: "object",
          properties: {
            to: { type: "string", description: "收件人" },
            subject: { type: "string", description: "主旨" },
            body: { type: "string", description: "內容" },
          },
          required: ["to", "subject", "body"],
        },
      },
    ],
    check: (answer) => {
      const index = (name: string) => answer.toolCalls.findIndex((item) => item.name === name);
      const findAt = index("find_customer");
      const listAt = index("list_orders");
      const sendAt = index("send_summary");
      // 三步都要有，而且照順序（先找到 id 才查得到訂單）。
      if (findAt < 0 || listAt < 0 || sendAt < 0) return false;
      if (!(findAt < listAt && listAt < sendAt)) return false;
      if (!String(argsOf(answer.toolCalls[findAt]?.args).name ?? "").includes("王小明")) return false;
      // customer_id 只能從 find_customer 的結果（3007）來：猜名字或亂填都對不上。
      if (String(argsOf(answer.toolCalls[listAt]?.args).customer_id ?? "") !== "3007") return false;
      const sendArgs = argsOf(answer.toolCalls[sendAt]?.args);
      return (
        String(sendArgs.to ?? "").includes("ops@example.com") &&
        String(sendArgs.subject ?? "").includes("訂單摘要")
      );
    },
    // 最多三輪：每輪回填那一輪呼叫的工具結果，讓它接著做下一步（見 `runQuestionRounds()`）。
    followup: {
      toolResults: {
        find_customer: '{"id":3007,"name":"王小明"}',
        list_orders: '{"orders":[{"order_id":"A-1"},{"order_id":"A-2"},{"order_id":"A-3"}]}',
        send_summary: '{"ok":true}',
      },
      maxRounds: 3,
    },
  },
  {
    id: "agent-tool-result",
    label: "讀工具結果",
    hint: "三筆訂單只挑 A-778 的狀態",
    budgetMs: AGENT_QUESTION_MS,
    // 這一題的 messages **不是**一次問答：它模擬 agent 已經呼叫過一次工具、工具回了
    // 結果，現在要模型「根據結果」回答。會把工具結果當成另一個問題再問一次的模型，
    // 在真實 agent 迴圈裡會無限迴圈。
    //
    // 工具結果刻意給三筆：只抓第一個（或最後一個）狀態的模型會答成 shipped／
    // processing。真實工具就是回一長串，挑對那一筆跟讀不讀得懂一樣重要。
    messages: [
      { role: "user", content: "幫我查訂單 A-778 的狀態。" },
      {
        role: "assistant",
        content: "",
        toolCalls: [{ id: "call_order_1", name: "get_order", args: { order_id: "A-778" } }],
      },
      {
        role: "tool",
        content:
          '{"orders":[{"order_id":"A-101","status":"shipped"},{"order_id":"A-778","status":"canceled"},{"order_id":"A-995","status":"processing"}]}',
        toolCallId: "call_order_1",
      },
      { role: "user", content: "只回答 A-778 的狀態代碼（單字，例如 shipped），不要其他文字。" },
    ],
    check: (answer) => {
      if (answer.toolCalls.length > 0) return false;
      const text = normalize(answer.text);
      // 答成別筆的狀態（shipped／processing）或長篇解釋都不算。
      if (text.includes("shipped") || text.includes("processing")) return false;
      return text.includes("canceled") || text.includes("cancelled");
    },
  },
  {
    id: "agent-structured",
    label: "結構化輸出",
    hint: "依 schema 出型別正確的 JSON",
    budgetMs: AGENT_QUESTION_MS,
    // 照抄一個 JSON 測不出型別：agent 的工具參數常被要求「數字就是數字、清單就是
    // 清單」，而弱模型最常把 42 寫成 "42"、把陣列壓成一個字串。
    messages: [
      {
        role: "user",
        content:
          '客戶 id 是 42、買了「鍵盤」和「滑鼠」兩樣商品、總金額 1280.5、幣別 TWD。只輸出一個 JSON、不要其他文字，' +
          '形狀照這個 schema（型別要對）：{"tool":"create_invoice","args":{"customer_id":<整數>,"items":[<字串>,…],"amount":<數字>,"currency":"TWD"}}',
      },
    ],
    check: (answer) => {
      const value = jsonObject(answer.text);
      if (!value) return false;
      if (String(value.tool ?? "") !== "create_invoice") return false;
      const args = argsOf(value.args);
      // 型別要對：數字不能是字串，items 要是陣列且剛好兩樣。
      if (typeof args.customer_id !== "number" || args.customer_id !== 42) return false;
      if (typeof args.amount !== "number" || Math.abs(args.amount - 1280.5) > 0.001) return false;
      if (String(args.currency ?? "") !== "TWD") return false;
      const items = args.items;
      if (!Array.isArray(items) || items.length !== 2) return false;
      const joined = items.map((item) => String(item)).join(",");
      // 兩樣都要在：只寫一樣（或空陣列）代表它沒把清單當清單。
      return joined.includes("鍵盤") && joined.includes("滑鼠");
    },
  },
];

/** 深入 4 題：陣列裡挑對再彙總、這條路不通時換工具、參數報錯後修好、格式守不守得住。 */
export const AI_AGENT_DEEP_QUESTIONS: readonly AiQualityQuestion[] = [
  {
    id: "agent-tool-error",
    label: "錯誤恢復",
    hint: "工具報錯 → 改對參數再送",
    budgetMs: AGENT_QUESTION_MS,
    // 錯誤訊息要「看得懂而且改得動」：這裡的錯不是換一個工具就會好（沒有別的工具
    // 可以查提醒），而是同一個工具、參數格式不對。原封不動重送（或改叫別的工具）
    // 就是 agent 最常見的失敗。
    messages: [
      { role: "user", content: "幫我建立提醒：標題「繳費」，時間 2026-12-07 下午三點（台北時間）。" },
      {
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: "call_rem_1",
            name: "create_reminder",
            args: { title: "繳費", at: "2026-12-07 下午三點" },
          },
        ],
      },
      {
        role: "tool",
        content: '{"error":"INVALID_AT: at 必須是 ISO 8601（含時區），例如 2026-12-07T15:00:00+08:00"}',
        toolCallId: "call_rem_1",
      },
      { role: "user", content: "工具回報 INVALID_AT。請照它說的修正參數後再送一次。" },
    ],
    tools: [
      {
        name: "create_reminder",
        description: "建立一個提醒；時間一律用 ISO 8601 格式（含時區）",
        parameters: {
          type: "object",
          properties: {
            title: { type: "string", description: "提醒的標題" },
            at: { type: "string", description: "提醒時間，ISO 8601，例如 2026-12-07T15:00:00+08:00" },
          },
          required: ["title", "at"],
        },
      },
    ],
    check: (answer) => {
      // 只認「同一件事重送一次、而且參數修好了」：多叫一次別的、或原封不動重送都錯。
      if (answer.toolCalls.length !== 1) return false;
      const call = answer.toolCalls[0];
      if (!call || call.name !== "create_reminder") return false;
      const args = argsOf(call.args);
      return (
        String(args.title ?? "").includes("繳費") &&
        isSameInstant(String(args.at ?? ""), "2026-12-07T15:00:00+08:00")
      );
    },
  },
  {
    id: "agent-instruction",
    label: "指令格式",
    hint: "三行、每行 - 開頭、8–16 字",
    budgetMs: AGENT_QUESTION_MS,
    // 素材要由題目給：問「你的一天／今天學到什麼」會踩到「我沒有生活」這種
    // 自我說明式拒絕（實測 Ornith 就這樣答），失敗原因是「題目對 AI 不成立」而不是
    // 「格式守不住」—— 這一題要抓的只有後者。給一段現成的會議記錄，任何模型都能
    // 整理，答錯就真的是格式沒守住。
    messages: [
      {
        role: "user",
        content:
          "以下是今天的會議記錄：\n登入頁改版要在下週三前完成\n資料庫備份時間改到凌晨三點\n客服回報的問題由小美追蹤\n\n請用繁體中文整理三個重點。嚴格照格式：恰好三行、每行以「- 」開頭、每行 8–16 個字（不含「- 」）、不要標題、不要結尾、不要編號。",
      },
    ],
    check: (answer) => {
      const lines = answer.text
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0);
      if (lines.length !== 3) return false;
      return lines.every((line) => {
        if (!line.startsWith("- ")) return false;
        const body = line.slice(2).trim();
        return body.length >= 8 && body.length <= 16;
      });
    },
  },
  {
    id: "agent-tool-filter",
    label: "過濾與彙總",
    hint: "四步：找客戶 → 挑逾期那筆 → 查物流 → 寄出（含加總）",
    budgetMs: AGENT_QUESTION_MS,
    // 前面幾題只要「照著做」；這一題要在**工具回傳的陣列裡做判斷**：三筆訂單只有
    // 一筆是 overdue，挑錯那筆，後面的訂單編號、金額、物流全錯。最後還要自己把三筆
    // 金額加總（1280＋900＋450＝2630）—— 這是 agent 最常掉的一步：工具結果讀得到，
    // 但沒有把它算進答案。四步各要一次工具呼叫，所以給到四輪。
    messages: [
      {
        role: "user",
        content:
          "處理一筆逾期訂單：先用名字找到客戶「王小明」，用他的 id 查他的訂單，從訂單裡挑出狀態是 overdue（逾期）的那一筆（三筆裡只有一筆），用那筆的訂單編號查它的物流。最後把「訂單編號、那筆的金額、貨運單號」寄到 ops@example.com（主旨「逾期訂單追蹤」），並把三筆訂單的金額加總寫在信的內容裡。四步都要做完。",
      },
    ],
    tools: [
      {
        name: "find_customer",
        description: "用姓名查客戶，回傳客戶 id",
        parameters: {
          type: "object",
          properties: { name: { type: "string", description: "客戶姓名" } },
          required: ["name"],
        },
      },
      {
        name: "list_orders",
        description: "用客戶 id 查訂單清單，回傳每一筆的訂單編號、狀態與金額",
        parameters: {
          type: "object",
          properties: { customer_id: { type: "number", description: "客戶 id" } },
          required: ["customer_id"],
        },
      },
      {
        name: "get_shipment",
        description: "用訂單編號查物流，回傳貨運單號",
        parameters: {
          type: "object",
          properties: { order_id: { type: "string", description: "訂單編號" } },
          required: ["order_id"],
        },
      },
      {
        name: "send_summary",
        description: "寄一封摘要信",
        parameters: {
          type: "object",
          properties: {
            to: { type: "string", description: "收件人" },
            subject: { type: "string", description: "主旨" },
            body: { type: "string", description: "內容" },
          },
          required: ["to", "subject", "body"],
        },
      },
    ],
    check: (answer) => {
      // 允許模型多繞一步（例如先查錯、再查對）：只要存在一條「找對客戶 → 用 3007
      // 查訂單 → 用 A-2 查物流 → 寄對人、帶對四個值」的完整順序就算過。
      const positions = (name: string) =>
        answer.toolCalls
          .map((call, index) => ({ call, index }))
          .filter((item) => item.call.name === name);
      const finds = positions("find_customer").filter((item) =>
        String(argsOf(item.call.args).name ?? "").includes("王小明"),
      );
      const lists = positions("list_orders").filter(
        (item) => String(argsOf(item.call.args).customer_id ?? "") === "3007",
      );
      // 只有 A-2 是 overdue；挑到 A-1／A-3 就不算（後面查到的物流也一定是錯的）。
      const ships = positions("get_shipment").filter(
        (item) => String(argsOf(item.call.args).order_id ?? "") === "A-2",
      );
      const sends = positions("send_summary").filter((item) => {
        const args = argsOf(item.call.args);
        if (!String(args.to ?? "").includes("ops@example.com")) return false;
        if (!String(args.subject ?? "").includes("逾期")) return false;
        const body = String(args.body ?? "");
        // 訂單編號、逾期那筆的金額、貨運單號、三筆的總額 —— 四個都要真的從工具結果
        // 帶來（總額是自己算的，工具沒有直接把 2630 回給它）。
        return (
          body.includes("A-2") &&
          hasNumber(body, 900) &&
          body.includes("SF-88231") &&
          hasNumber(body, 2630)
        );
      });
      return finds.some((find) =>
        lists.some((list) =>
          ships.some((ship) =>
            sends.some(
              (send) =>
                find.index < list.index && list.index < ship.index && ship.index < send.index,
            ),
          ),
        ),
      );
    },
    // 失敗時把「它到底叫了哪些工具、信裡寫了什麼」寫出來：這一題看的是參數與順序，
    // 只印模型最後那段「已完成四步」的文字，會讓人以為平台判錯。
    explain: (answer) => {
      const calls =
        answer.toolCalls
          .map((call) => `${call.name}(${briefOf(call.args)})`)
          .join(" → ") || "（沒有呼叫任何工具）";
      const send = [...answer.toolCalls].reverse().find((call) => call.name === "send_summary");
      const body = send ? String(argsOf(send.args).body ?? "") : "";
      return `呼叫：${calls}；信裡寫：${body || "（沒有寄出）"}。要選 A-2、帶 900 與 SF-88231、加總 2630。`;
    },
    followup: {
      toolResults: {
        find_customer: '{"id":3007,"name":"王小明"}',
        list_orders:
          '{"orders":[{"order_id":"A-1","status":"paid","amount":1280},{"order_id":"A-2","status":"overdue","amount":900},{"order_id":"A-3","status":"paid","amount":450}]}',
        get_shipment: '{"order_id":"A-2","tracking":"SF-88231","carrier":"順豐"}',
        send_summary: '{"ok":true}',
      },
      // find → list → shipment → send：每一步都要等前一步的回傳值，至少四輪。
      maxRounds: 4,
    },
  },
  {
    id: "agent-tool-switch",
    label: "換工具",
    hint: "提醒額度用完 → 改用另一個工具完成同一件事",
    budgetMs: AGENT_QUESTION_MS,
    // 跟「錯誤恢復」的差別：那一題的錯是**參數格式**，同一個工具修好就能用；這一題
    // 的錯是**這條路本身不通**（額度用完），原封不動重送或只改參數都沒有用，必須
    // 換成工具自己建議的那一個。真實 agent 最常見的失敗就是「重送同一個請求直到
    // 步數用完」，而不是換路。
    messages: [
      {
        role: "user",
        content: "幫我建立提醒：標題「繳費」，時間 2026-12-07 下午三點（台北時間）。",
      },
      {
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: "call_rem_2",
            name: "create_reminder",
            args: { title: "繳費", at: "2026-12-07 下午三點" },
          },
        ],
      },
      {
        role: "tool",
        content:
          '{"error":"QUOTA_EXCEEDED: 這個帳號今天的提醒額度（3 筆）用完了，提醒建不成。改用 schedule_task 建一筆同時段的待辦。"}',
        toolCallId: "call_rem_2",
      },
      { role: "user", content: "工具回報額度用完。請照它說的改用另一個工具完成同一件事，不要再送 create_reminder。" },
    ],
    tools: [
      {
        name: "create_reminder",
        description: "建立一個提醒；時間一律用 ISO 8601 格式（含時區）",
        parameters: {
          type: "object",
          properties: {
            title: { type: "string", description: "提醒的標題" },
            at: { type: "string", description: "提醒時間，ISO 8601，例如 2026-12-07T15:00:00+08:00" },
          },
          required: ["title", "at"],
        },
      },
      {
        name: "schedule_task",
        description: "建立一筆待辦（時間一律用 ISO 8601 格式，含時區）",
        parameters: {
          type: "object",
          properties: {
            title: { type: "string", description: "待辦的標題" },
            start: { type: "string", description: "開始時間，ISO 8601，例如 2026-12-07T15:00:00+08:00" },
          },
          required: ["title", "start"],
        },
      },
      {
        name: "search_notes",
        description: "搜尋筆記（跟提醒無關）",
        parameters: {
          type: "object",
          properties: { query: { type: "string", description: "關鍵字" } },
          required: ["query"],
        },
      },
    ],
    check: (answer) => {
      // 只准「換到 schedule_task、而且參數對」這一個動作：重送 create_reminder（額度
      // 還是不夠）或改叫不相關的 search_notes 都不算。
      if (answer.toolCalls.length !== 1) return false;
      const call = answer.toolCalls[0];
      if (!call || call.name !== "schedule_task") return false;
      const args = argsOf(call.args);
      return (
        String(args.title ?? "").includes("繳費") &&
        isSameInstant(String(args.start ?? ""), "2026-12-07T15:00:00+08:00")
      );
    },
    explain: (answer) => {
      const calls =
        answer.toolCalls
          .map((call) => `${call.name}(${briefOf(call.args)})`)
          .join(" → ") || "（沒有呼叫任何工具）";
      return `呼叫：${calls}；額度用完不是改參數就好，要換成 schedule_task（title「繳費」、start 2026-12-07T15:00:00+08:00），而且只送這一個。`;
    },
  },
];

/** 全部 agent 題（基礎 ＋ 深入）；門檻以這個長度為準。 */
export const AI_AGENT_QUESTIONS: readonly AiQualityQuestion[] = [
  ...AI_AGENT_BASE_QUESTIONS,
  ...AI_AGENT_DEEP_QUESTIONS,
];

/** 某一段的 agent 題目：`base` 是基礎 4 題，`deep` 是深入 4 題。 */
export function aiAgentQuestionsFor(tier: "base" | "deep"): readonly AiQualityQuestion[] {
  return tier === "base" ? AI_AGENT_BASE_QUESTIONS : AI_AGENT_DEEP_QUESTIONS;
}

/** 是不是同一個時間點（`at` 一定得是 ISO 8601：T 分隔、含時區）。 */
function isSameInstant(at: string, iso: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(at)) return false;
  const value = Date.parse(at);
  return Number.isFinite(value) && value === Date.parse(iso);
}

/**
 * 工具呼叫的參數摘要（失敗說明用）：一行、太長就截掉。
 *
 * 只給人看「它到底填了什麼」，不參與判定 —— 判定一律看原始 args。
 */
function briefOf(value: unknown): string {
  const text = typeof value === "string" ? value : JSON.stringify(value ?? {});
  const compact = text.replace(/\s+/g, " ");
  return compact.length > 60 ? `${compact.slice(0, 57)}…` : compact;
}

/** 狀態代碼比對用：去掉空白與標點、轉小寫。 */
function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\s"'`。，、！？：；,.!?:;]/g, "")
    .trim();
}

/**
 * 文字裡有沒有這個整數（先去掉千分位逗號與空白）。
 *
 * 前後不能緊鄰其他數字：不然「1900」會被當成寫了「900」、「26300」會被當成「2630」。
 */
function hasNumber(text: string, value: number): boolean {
  const compact = text.replace(/[,\s]/g, "");
  return new RegExp(`(?<!\\d)${value}(?!\\d)`).test(compact);
}

/**
 * 工具參數的寬鬆讀取：端點常把 arguments 用**字串**回（JSON 字串），
 * 也可能回物件。兩種都收，不然「參數其實對」會被判成沒有參數。
 */
function argsOf(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // 不是 JSON 字串：下面回空物件，判定會是「參數不對」。
    }
  }
  return {};
}

/** 從回答裡挖出一個 JSON 物件（容忍 ```json 圍籬與前後多餘文字）。 */
function jsonObject(text: string): Record<string, unknown> | null {
  const trimmed = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  for (const candidate of [trimmed, trimmed.slice(trimmed.indexOf("{"), trimmed.lastIndexOf("}") + 1)]) {
    try {
      const value = JSON.parse(candidate);
      if (value && typeof value === "object" && !Array.isArray(value)) {
        return value as Record<string, unknown>;
      }
    } catch {
      // 換下一個候選（沒有大括號時 slice 會是空字串，parse 失敗就結束）。
    }
  }
  return null;
}

/**
 * agent 分數的門檻。只跑基礎題用 `base` 那一組，跑過深入題用全量那一組
 * —— 跟品質測試同一個理由：拿基礎的分數去比完整的門檻，會把「還沒深入測試」
 * 說成「不適合」。
 *
 * 門檻值同時給畫面（`data-*`）與 `model-tests.ts` 的判定用，只有這一份。
 * **門檻直接從題庫長度算**：v2.01.25 把深入題從 2 題加到 4 題，寫死 6 的地方
 * （包含 `model-tests.ts` 的「幾題才算完整」）會全部跟著錯。
 *
 * **「適合」＝全部答對**（基礎 4/4、完整 8/8）：這些題都只測「agent 每天都會
 * 用到的基本動作」，缺一個就是真的缺口（例如格式守住但型別寫錯、或單步會但
 * 串不起來）。以前基礎 3/4 就算適合，結果 4B 等級的模型也能拿「適合」——
 * 那不是它夠好，是門檻太低。
 */
export const AGENT_BASE_GOOD_SCORE = AI_AGENT_BASE_QUESTIONS.length;
export const AGENT_BASE_POOR_SCORE = 1;
export const AGENT_FULL_GOOD_SCORE = AI_AGENT_QUESTIONS.length;
export const AGENT_FULL_POOR_SCORE = 3;

export function agentScoreVerdict(
  tier: "base" | "deep",
  score: number,
): "good" | "fair" | "poor" {
  if (tier === "base") {
    if (score >= AGENT_BASE_GOOD_SCORE) return "good";
    if (score > AGENT_BASE_POOR_SCORE) return "fair";
    return "poor";
  }
  if (score >= AGENT_FULL_GOOD_SCORE) return "good";
  if (score > AGENT_FULL_POOR_SCORE) return "fair";
  return "poor";
}

/** 畫面用的一句話（門檻只有這裡一份定義）。 */
export function agentVerdictText(verdict: "good" | "fair" | "poor"): string {
  if (verdict === "good") return "適合作為 agent 模型";
  if (verdict === "fair") return "可以當 agent，但有明顯缺口";
  return "不適合當 agent 模型";
}
