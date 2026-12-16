/**
 * 依插槽的綁定，把那個 cube 載進來、交給呼叫端用、用完關掉。
 *
 * 這是「平台呼叫插槽動作」的通用入口：稽核與排程各有專屬的 loader（它們要長期
 * 持有 sink／時間表），**排程工作**要的是另一種用法 —— 時間到、呼叫一次、
 * 立刻放掉。所以這支是短命的：`loadSlotCube()` → 呼叫 → `handle.close()`。
 *
 * ## 為什麼要通用，而不是為每個插槽寫一段
 *
 * 排程的工作會越來越多（定期安全排查、離峰時段的 AI 沙盒檢查、匯出、報表⋯⋯），
 * 每加一種工作就改一次 `schedule-jobs.ts` 的白名單等於把排程焊回平台。這支讓
 * 「工作」變成 `<slot>.<action>` 兩個字串：插槽決定誰做、action 決定做什麼，
 * 平台只負責解析與呼叫。
 *
 * ## 契約（給插槽 cube 的作者）
 *
 * cube 可選匯出 `run(action, payload)`：
 *
 * ```js
 * export default {
 *   async create(ctx) {
 *     return {
 *       async run(action, payload) { ... },   // 排程叫用；不支援的 action 就 throw
 *       async close() { ... },
 *     };
 *   },
 * };
 * ```
 *
 * 排程佇列執行時，payload 是 `ScheduleRunPayload`（`@aicubes/cube-sdk`）：
 * `{ jobId, scheduledFor, signal, timeoutMs, deadlineAt }`。`signal` 會在期限到時
 * abort；cube 應把它傳給 fetch／可取消的 I/O 並盡快停止。逾時後平台會標 failed、
 * 釋放佇列名額，不再等待晚到的結果（平台規劃書 §4.16）。
 *
 * 沒有 `run()` 的插槽不是錯誤 —— 它只是不能被排程呼叫。呼叫端會拿到
 * `unsupported: true`，記一行警告、不影響其他工作。
 *
 * ## `ctx.paths`：cube 不要猜「現在在哪個目錄」
 *
 * 平台的資料目錄由 `AICUBES_ROOT` 決定，**不一定是 `process.cwd()`**（Docker 掛載、
 * 測試用暫存 root 都是這樣）。所以 loader 把實際的路徑交給 cube：
 * `ctx.paths = { root, dataDir, shelfDir, cubesDir }`。cube 的設定值若寫成相對路徑
 * （例如 `shelfDir: "data/shelf"`），要**接在 `ctx.paths.root` 後面**，不要接
 * `process.cwd()` —— 接 cwd 的版本在「資料目錄搬家」之後會安靜地讀到另一個目錄
 * （`official.marketplace.local` 2.0.0 就是這樣：對外端點一直回空清單）。
 *
 * ## 沒有綁定時
 *
 * 回 `null`。工作註記「插槽未綁定，略過」，不是失敗：選配插槽本來就可能沒綁，
 * 而排程不該因為一個沒裝的東西整天報錯。
 */
import {
  getInstallation,
  getBinding,
  getSlot,
  verifySlotCapability,
} from "@aicubes/kernel";
import type { CubeManifest } from "@aicubes/shared";
import type { InstallationView } from "@aicubes/kernel";
import type { Deps } from "../config";
import { resolveCubeDir } from "./cube-files";
import { resolveCubeRuntime } from "./cube-runtime";
import { buildSlotHandles } from "./slot-handles";

/** cube 的執行期物件。只有排程相關的欄位有型別，其餘照原樣保存。 */
export interface SlotCubeInstance {
  /** 排程叫用（可選）。不支援的 action 應該 throw，訊息要說清楚。 */
  run?(action: string, payload?: unknown): Promise<unknown>;
  describe?(): Promise<Record<string, unknown>>;
  close?(): Promise<void>;
  [key: string]: unknown;
}

export interface SlotCubeHandle {
  slot: string;
  cubeId: string;
  version: string;
  /** 綁定的那一份安裝（金鑰與設定都掛在它身上）。 */
  installationId: string;
  /** 插槽綁定的安裝（呼叫端要拿 `iv.version` 之類的欄位時用）。 */
  installation: InstallationView;
  manifest: CubeManifest;
  instance: SlotCubeInstance;
  /** 關掉 cube（呼叫它的 `close()`）。重複呼叫是安全的。 */
  close(): Promise<void>;
}

/**
 * 載入一個插槽目前綁定的 cube。
 *
 * **不把呼叫端的憑證交給 cube**：一台機器人一個 App，資料屬於這台機器人，
 * 跟「哪一把金鑰打的」無關。金鑰只在平台這一層驗，cube 拿到的是設定、密鑰與
 * 資料目錄。
 *
 * 回 `null` 的分三種，訊息都寫在 log 裡：
 * - 插槽沒有平台綁定；
 * - 綁定指向的安裝不存在；
 * - 插槽定義與 cube 的能力對不上（`verifySlotCapability`）。
 */
export async function loadSlotCube(deps: Deps, slot: string): Promise<SlotCubeHandle | null> {
  const binding = await getBinding(deps.store, slot);
  if (!binding?.installation_id) return null;

  const installation = await getInstallation(deps.store, binding.installation_id);
  if (!installation) {
    console.warn(`[slot:${slot}] 綁定指向的安裝不存在`);
    return null;
  }

  const version = installation.version;
  const resolved = resolveCubeDir(deps, version.cubeId, version.version);
  if (!resolved) {
    console.warn(`[slot:${slot}] 找不到 ${version.cubeId}@${version.version} 的檔案`);
    return null;
  }

  // 插槽定義可能換版、cube 可能不滿足新需求。載進來之前先驗一次，跟綁定時
  // 同一支判斷（契約只有一份，不會出現「綁定說可以、執行說不行」）。
  const definition = await getSlot(deps.store, slot);
  const api = verifySlotCapability(resolved.manifest, definition);
  if (!api.ok) {
    console.warn(
      `[slot:${slot}] ${version.cubeId}@${version.version} 不滿足插槽定義：${api.reasons.join("；")}`,
    );
    return null;
  }

  try {
    // 入口載入與設定解讀都走共用那兩支：以前這裡自己驗路徑、自己合併
    // defaultConfig、自己解密金鑰，跟其他五個地方各寫一套。
    const runtime = await resolveCubeRuntime(deps, installation);
    if (!runtime.module || typeof runtime.module.create !== "function") {
      throw new Error(`${version.cubeId} 沒有匯出 create(ctx)${runtime.error ? `（${runtime.error}）` : ""}`);
    }
    const instance = (await runtime.module.create({
      id: version.cubeId,
      version: version.version,
      config: runtime.config,
      secrets: runtime.secrets,
      // 實際的資料目錄（cube 的相對路徑設定要接在 `root` 後面，不是 `process.cwd()`）。
      paths: {
        root: deps.config.paths.root,
        dataDir: deps.config.paths.dataDir,
        shelfDir: deps.config.paths.shelfDir,
        cubesDir: deps.config.paths.cubesDir,
      },
      slots: buildSlotHandles(deps, resolved.manifest, { skip: slot }),
      log: (...args: unknown[]) => console.log(`[${slot}:${version.cubeId}]`, ...args),
    })) as SlotCubeInstance;

    let closed = false;
    return {
      slot,
      cubeId: version.cubeId,
      version: version.version,
      installationId: installation.id,
      installation,
      manifest: resolved.manifest,
      instance,
      async close() {
        if (closed) return;
        closed = true;
        if (typeof instance.close === "function") await instance.close();
      },
    };
  } catch (error) {
    console.error(`[slot:${slot}] cube 載入失敗：`, (error as Error).message);
    return null;
  }
}

/** 這個插槽的 cube 能不能被排程叫用（有 `run`）。 */
export function supportsScheduledActions(handle: SlotCubeHandle): boolean {
  return typeof handle.instance.run === "function";
}


