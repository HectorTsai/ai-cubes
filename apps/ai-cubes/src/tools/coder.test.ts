/**
 * `ask_coder` 工具（把「寫程式」交給程式碼插槽）。
 *
 * 這支的價值全在**邊界情況**上：插槽沒綁、綁了但 cube 沒有 `run()`、cube 回了空
 * 內容、產出超過結果上限。正常情況（叫得動、回得出程式碼）反而是最短的一條。
 *
 * 特別驗兩句話：
 * 1. **沒綁定不算錯誤**：工具在執行前就從清單裡篩掉（`requiresSlot`），模型會自己
 *    做完；就算還是被叫到，也只回一句「你自己完成」（`ok: true`），不是紅字。
 * 2. 綁了卻壞掉（沒有 `run()`、回空、端點 401）才是真的失敗，要說得出原因。
 */
import { describe, expect, test } from "bun:test";
import type { PlatformStore } from "@aicubes/kernel";
import type { InstallationView } from "@aicubes/kernel";
import type { CubeManifest } from "@aicubes/shared";
import type { SlotCubeHandle } from "../services/slot-cube";
import { listRunnableToolSpecs, listToolSpecs, runToolCall, slotRequirementOf } from ".";
import { coderTool } from "./coder";
import type { ToolContext } from "./types";

/** 假 store：`ask_coder` 不讀資料庫，這顆只是為了湊出 `ToolContext`。 */
const STORE = {} as PlatformStore;

type RunFn = (action: string, payload?: unknown) => Promise<unknown>;

/** 一個「綁好了」的插槽把手；只填這支工具真的會碰的欄位。 */
function handle(instance: Record<string, unknown>, onClose?: () => void): SlotCubeHandle {
  return {
    slot: "coder",
    cubeId: "official.coder.openai-compatible",
    version: "1.0.0",
    installationId: "inst-1",
    installation: {} as unknown as InstallationView,
    manifest: {} as unknown as CubeManifest,
    instance,
    close: async () => {
      onClose?.();
    },
  };
}

/** 把 `loadSlot` 包成 `ToolContext`；`value` 就是「載入的結果」。 */
function ctxOf(loadSlot?: (slot: string) => Promise<SlotCubeHandle | null>): ToolContext {
  return { store: STORE, runId: "run-1", ...(loadSlot ? { loadSlot } : {}) };
}

describe("ask_coder：叫得動插槽時", () => {
  test("把 prompt／task／constraints 原樣交給 generate，回傳程式碼本體", async () => {
    let received: unknown = null;
    let closed = false;
    const run: RunFn = async (action, payload) => {
      received = { action, payload };
      return { text: "<svg><polyline points='0,190 66.67,110 133.33,170 200,130'/></svg>" };
    };
    const result = await coderTool.run(
      ctxOf(async () => handle({ run }, () => (closed = true))),
      {
        prompt: "4 個資料點 10、90、30、70，只輸出 <svg>",
        task: "折線圖",
        constraints: ["viewBox 固定 0 0 200 200", "  "],
      },
    );

    expect(result.ok).toBe(true);
    expect(result.content.startsWith("<svg>")).toBe(true);
    expect(received).toEqual({
      action: "generate",
      payload: {
        prompt: "4 個資料點 10、90、30、70，只輸出 <svg>",
        task: "折線圖",
        // 空白那條被丟掉：不要送一行什麼都沒說的限制給模型。
        constraints: ["viewBox 固定 0 0 200 200"],
      },
    });
    expect(closed).toBe(true);
  });

  test("沒給 task／constraints 時就不送（不要塞空字串）", async () => {
    let received: unknown = null;
    const run: RunFn = async (_action, payload) => {
      received = payload;
      return { text: "ok" };
    };
    await coderTool.run(ctxOf(async () => handle({ run })), { prompt: "寫一個 reverseWords" });
    expect(received).toEqual({ prompt: "寫一個 reverseWords" });
  });

  test("cube 回了空內容時不要假裝成功", async () => {
    const result = await coderTool.run(ctxOf(async () => handle({ run: async () => ({ text: "  " }) })), {
      prompt: "x",
    });
    expect(result.ok).toBe(false);
    expect(result.content).toContain("空的內容");
  });

  test("關閉 cube 失敗不會蓋掉產出的程式碼", async () => {
    const run: RunFn = async () => ({ text: "<svg/>" });
    const broken = handle({ run });
    broken.close = async () => {
      throw new Error("worker 已經結束");
    };
    const result = await coderTool.run(ctxOf(async () => broken), { prompt: "x" });
    expect(result.ok).toBe(true);
    expect(result.content).toBe("<svg/>");
  });

  test("換過模型時在程式碼後面附一行註記（使用者才知道剛才失敗過）", async () => {
    const run: RunFn = async () => ({
      text: "<svg/>",
      model: "deepseek-v3",
      attempts: [
        { model: "fast-model", ok: false, reason: "請求逾時（30 秒）" },
        { model: "deepseek-v3", ok: true },
      ],
    });
    const result = await coderTool.run(ctxOf(async () => handle({ run })), { prompt: "x" });

    expect(result.ok).toBe(true);
    // 程式碼本身要在最前面：註記不能插進程式碼裡（那會讓貼上去的 SVG 壞掉）。
    expect(result.content.startsWith("<svg/>")).toBe(true);
    expect(result.content).toContain("換過模型");
    expect(result.content).toContain("fast-model（請求逾時（30 秒））");
    expect(result.content).toContain("deepseek-v3");
  });

  test("一次就成功（或舊版 cube 沒回 attempts）時不加註記", async () => {
    const result = await coderTool.run(
      ctxOf(async () =>
        handle({ run: async () => ({ text: "<svg/>", attempts: [{ model: "qwen3-coder", ok: true }] }) }),
      ),
      { prompt: "x" },
    );
    expect(result.content).toBe("<svg/>");
  });
});

describe("ask_coder：叫不動時要講得出下一步", () => {
  test("沒有綁程式碼插槽：不是錯誤，叫模型自己做完（ok: true）", async () => {
    const result = await coderTool.run(ctxOf(async () => null), { prompt: "x" });
    expect(result.ok).toBe(true);
    expect(result.content).toContain("叫不到");
    expect(result.content).toContain("請你自己完成");
  });

  test("綁了但 cube 沒有 run()：換一顆 cube，不是插槽壞了", async () => {
    const result = await coderTool.run(ctxOf(async () => handle({})), { prompt: "x" });
    expect(result.ok).toBe(false);
    expect(result.content).toContain("沒有實作插槽動作");
  });

  test("執行環境沒有 loadSlot：講成環境問題，不要怪插槽", async () => {
    const result = await coderTool.run(ctxOf(), { prompt: "x" });
    expect(result.ok).toBe(false);
    expect(result.content).toContain("插槽載入器");
  });

  test("缺 prompt 時直接說要什麼", async () => {
    const result = await coderTool.run(ctxOf(async () => handle({ run: async () => ({}) })), {});
    expect(result.ok).toBe(false);
    expect(result.content).toContain("需要 prompt");
  });
});

describe("ask_coder 走宿主那一關（runToolCall）", () => {
  test("沒簽進 allow.tools 就叫不動", async () => {
    const outcome = await runToolCall(ctxOf(async () => handle({ run: async () => ({ text: "x" }) })), {
      name: "ask_coder",
      args: { prompt: "x" },
      allowed: ["platform_status"],
    });
    expect(outcome.ok).toBe(false);
    expect(outcome.errorCode).toBe("tool.not_allowed");
  });

  test("程式碼超過這顆工具的上限才截斷（8KB 會把長 SVG 切壞）", async () => {
    const long = "x".repeat(40 * 1024);
    const outcome = await runToolCall(ctxOf(async () => handle({ run: async () => ({ text: long }) })), {
      name: "ask_coder",
      args: { prompt: "x" },
      allowed: ["ask_coder"],
    });
    expect(outcome.ok).toBe(true);
    expect(outcome.sizeBytes).toBeLessThanOrEqual(32 * 1024);
    expect(outcome.content).toContain("已截斷");
  });

  test("cube 拋錯時回 tool.error，並把原因帶出來", async () => {
    const run: RunFn = async () => {
      throw new Error("程式碼端點回應 401：invalid api key");
    };
    const outcome = await runToolCall(ctxOf(async () => handle({ run })), {
      name: "ask_coder",
      args: { prompt: "x" },
      allowed: ["ask_coder"],
    });
    expect(outcome.ok).toBe(false);
    expect(outcome.errorCode).toBe("tool.error");
    expect(outcome.content).toContain("401");
  });

  test("插槽在中途被解綁：也回 ok，不讓模型以為工具壞了", async () => {
    const outcome = await runToolCall(ctxOf(async () => null), {
      name: "ask_coder",
      args: { prompt: "x" },
      allowed: ["ask_coder"],
    });
    expect(outcome.ok).toBe(true);
    expect(outcome.content).toContain("請你自己完成");
  });
});

describe("插槽沒綁定就不列給模型（listRunnableToolSpecs）", () => {
  const names = (specs: { name: string }[]) => specs.map((spec) => spec.name);

  test("沒綁 coder：清單裡沒有 ask_coder，其他工具照舊", async () => {
    const specs = await listRunnableToolSpecs(async (slot) => slot !== "coder");
    expect(names(specs)).toContain("platform_status");
    expect(names(specs)).not.toContain("ask_coder");
  });

  test("綁了 coder：ask_coder 才出現", async () => {
    const specs = await listRunnableToolSpecs(async () => true);
    expect(names(specs)).toContain("ask_coder");
  });

  test("不問可用性時列出全部（設定頁要能先勾，等綁好插槽才生效）", async () => {
    const specs = await listRunnableToolSpecs();
    expect(names(specs)).toEqual(names(listToolSpecs()));
    expect(names(specs)).toContain("ask_coder");
  });

  test("設定頁要知道這顆工具要哪個插槽", () => {
    expect(slotRequirementOf("ask_coder")).toBe("coder");
    expect(slotRequirementOf("platform_status")).toBeNull();
    expect(slotRequirementOf("no_such_tool")).toBeNull();
  });
});
