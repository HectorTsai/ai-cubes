/**
 * 從市集下載 Skill / Assistant：來源版本、就地更新與「覆蓋前先問」。
 *
 * 這裡用真的 store（sqlite）＋假的市集 Cube（只回一份封套 JSON），因為要驗的
 * 是「寫進資料庫之後長什麼樣」：版本、雜湊、`enabled` 有沒有被一起改掉。
 * 市集本身的實作（讀目錄、解 zip）不在這支的範圍。
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  createSkill,
  ensureDirs,
  getAssistantBySlug,
  getSkillBySlug,
  listPageAssistants,
  openStore,
  resolvePaths,
  setAssistantEnabled,
  setPageAssistant,
  setSkillEnabled,
  updateSkill,
} from "@aicubes/kernel";
import type { AssistantRecord, PlatformStore, SkillRecord } from "@aicubes/kernel";
import type { MarketplaceCubeEntry } from "@aicubes/shared";
import type { AppConfig, Deps } from "../config";
import { testDeps } from "./test-support";
import {
  downloadMarketplaceEntry,
  loadOfficialResourceStates,
  officialResourceStatesFrom,
  restoreResourceFromMarketplace,
} from "./marketplace";
import type { LoadedMarketplace } from "./marketplace";

/** 市集封套（只有 `kind` 與 `payload` 是下載流程會看的欄位）。 */
function envelope(kind: "skill" | "assistant", payload: Record<string, unknown>): Uint8Array {
  return new TextEncoder().encode(JSON.stringify({ schemaVersion: "1.0", kind, payload }));
}

function entry(
  id: string,
  version: string,
  kind: "skill" | "assistant",
  name = id,
): MarketplaceCubeEntry {
  return { id, name, version, type: kind, kind } as MarketplaceCubeEntry;
}

const skillEntry = (version: string): MarketplaceCubeEntry =>
  ({ id: "skill.tone-formal", name: "正式語氣", version, type: "skill", kind: "skill" }) as MarketplaceCubeEntry;

const assistantEntry = (version: string): MarketplaceCubeEntry =>
  ({
    id: "assistant.page-helper",
    name: "頁面助手",
    version,
    type: "assistant",
    kind: "assistant",
  }) as MarketplaceCubeEntry;

function fakeMarketplace(
  entries: MarketplaceCubeEntry[],
  files: Record<string, Uint8Array>,
  /** 指定版本（鍵＝`<id>@<version>`）；沒給＝這個市集不保留舊版。 */
  versionFiles?: Record<string, Uint8Array>,
): LoadedMarketplace {
  return {
    installation: null,
    source: "upline",
    key: "test-marketplace",
    cube: {
      listCubes: async () => entries,
      fetchCube: async (id: string) => {
        const file = files[id];
        if (!file) throw new Error(`市集沒有 ${id}`);
        return file;
      },
      ...(versionFiles
        ? {
            fetchCubeVersion: async (id: string, version: string) => {
              const file = versionFiles[`${id}@${version}`];
              if (!file) throw new Error(`市集沒有 ${id}@${version}`);
              return file;
            },
          }
        : {}),
    },
  };
}

const SKILL = (content: string) => ({
  slug: "tone-formal",
  name: "正式語氣",
  description: "以正式、專業的繁體中文回覆。",
  content,
  enabled: true,
});

const ASSISTANT = (systemPrompt: string) => ({
  slug: "page-helper",
  name: "頁面助手",
  description: "頁面右側的說明助手。",
  systemPrompt,
  scopeDescription: "只回答目前頁面的問題。",
  outOfScopeReply: "我只協助說明這個頁面。",
  skillSlugs: [],
  useTools: false,
  toolNames: [],
  allowedModalities: ["text"],
  maxInputBytes: 16384,
  maxMessages: 24,
  enabled: true,
});

describe("下載 Skill：版本與就地更新", () => {
  let root: string;
  let store: PlatformStore;
  let deps: Deps;

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), "aicubes-marketplace-"));
    const paths = resolvePaths(root);
    ensureDirs(paths);
    store = await openStore(paths.systemDb);
    deps = testDeps(store, { paths } as unknown as AppConfig);
  });

  afterEach(async () => {
    await store.close();
    rmSync(root, { recursive: true, force: true });
  });

  test("第一次下載：記下來源版本，之後比得出有新版", async () => {
    const market = fakeMarketplace(
      [entry("skill.tone-formal", "1.0.0", "skill")],
      { "skill.tone-formal": envelope("skill", SKILL("第一版")) },
    );
    const result = await downloadMarketplaceEntry(deps, market, skillEntry("1.0.0"));

    expect(result.created).toBe(true);
    expect(result.kind).toBe("skill");
    const skill = (await getSkillBySlug(store, "tone-formal"))!;
    expect(skill.source).toBe("skill.tone-formal");
    expect(skill.sourceVersion).toBe("1.0.0");
    expect(skill.sourceHash).not.toBeNull();
    expect(skill.content).toBe("第一版");
  });

  test("更新：內容換成新版，但管理員停用的狀態留著", async () => {
    const first = fakeMarketplace([entry("skill.tone-formal", "1.0.0", "skill")], {
      "skill.tone-formal": envelope("skill", SKILL("第一版")),
    });
    await downloadMarketplaceEntry(deps, first, {
      id: "skill.tone-formal",
      name: "正式語氣",
      version: "1.0.0",
      type: "skill",
      kind: "skill",
    });
    const installed = (await getSkillBySlug(store, "tone-formal"))!;
    await setSkillEnabled(store, installed.id, false);

    const next = fakeMarketplace([entry("skill.tone-formal", "1.1.0", "skill")], {
      "skill.tone-formal": envelope("skill", SKILL("第二版")),
    });
    const result = await downloadMarketplaceEntry(deps, next, {
      id: "skill.tone-formal",
      name: "正式語氣",
      version: "1.1.0",
      type: "skill",
      kind: "skill",
    });

    expect(result.created).toBe(false);
    expect(result.previousVersion).toBe("1.0.0");
    const updated = (await getSkillBySlug(store, "tone-formal"))!;
    expect(updated.sourceVersion).toBe("1.1.0");
    expect(updated.content).toBe("第二版");
    expect(updated.enabled).toBe(false);
  });

  test("本機改過＝分叉：市集不覆寫，還原會回到分叉當時那一版", async () => {
    const versioned = {
      "skill.tone-formal@1.0.0": envelope("skill", SKILL("第一版")),
      "skill.tone-formal@1.1.0": envelope("skill", SKILL("第二版")),
    };
    const entries: MarketplaceCubeEntry[] = [
      {
        id: "skill.tone-formal",
        name: "正式語氣",
        version: "1.1.0",
        type: "skill",
        kind: "skill",
        versions: [{ version: "1.0.0" }, { version: "1.1.0" }],
      } as MarketplaceCubeEntry,
    ];
    const market = fakeMarketplace(entries, { "skill.tone-formal": versioned["skill.tone-formal@1.1.0"] }, versioned);

    // 先裝 1.0.0（指定版本），管理員再自己改內容 → 分叉。
    await downloadMarketplaceEntry(deps, market, entries[0]!, undefined, { version: "1.0.0" });
    const installed = (await getSkillBySlug(store, "tone-formal"))!;
    await updateSkill(store, installed.id, {
      slug: installed.slug,
      name: installed.name,
      description: installed.description,
      place: installed.place,
      content: "管理員自己改的內容",
      enabled: true,
    });

    // 市集更新不能硬蓋分叉（連「確認後覆蓋」都沒有）。
    let thrown: { code?: string; message?: string } | null = null;
    try {
      await downloadMarketplaceEntry(deps, market, entries[0]!);
    } catch (error) {
      thrown = error as { code?: string; message?: string };
    }
    expect(thrown?.code).toBe("resource.forked");
    expect((await getSkillBySlug(store, "tone-formal"))!.content).toBe("管理員自己改的內容");

    // 還原：回到分叉當時的版本（1.0.0），不是市集最新的 1.1.0。
    const restored = await restoreResourceFromMarketplace(deps, "skill", installed.id, market);
    expect(restored.exact).toBe(true);
    expect(restored.version).toBe("1.0.0");
    const back = (await getSkillBySlug(store, "tone-formal"))!;
    expect(back.content).toBe("第一版");
    expect(back.sourceVersion).toBe("1.0.0");

    // 還原完 source_hash 又對上了，市集更新恢復可用。
    const updated = await downloadMarketplaceEntry(deps, market, entries[0]!);
    expect(updated.previousVersion).toBe("1.0.0");
    expect((await getSkillBySlug(store, "tone-formal"))!.content).toBe("第二版");
  });

  test("分叉當時那一版已經不在市集：還原改裝目前版本，並標記不是回到原點", async () => {
    const first = fakeMarketplace([entry("skill.tone-formal", "1.0.0", "skill")], {
      "skill.tone-formal": envelope("skill", SKILL("第一版")),
    });
    await downloadMarketplaceEntry(deps, first, skillEntry("1.0.0"));
    const installed = (await getSkillBySlug(store, "tone-formal"))!;
    await updateSkill(store, installed.id, {
      slug: installed.slug,
      name: installed.name,
      description: installed.description,
      place: installed.place,
      content: "分叉內容",
      enabled: true,
    });

    // 市集只剩 1.1.0，也只剩最新版的檔案（沒有 fetchCubeVersion）。
    const next = fakeMarketplace([entry("skill.tone-formal", "1.1.0", "skill")], {
      "skill.tone-formal": envelope("skill", SKILL("第二版")),
    });
    const restored = await restoreResourceFromMarketplace(deps, "skill", installed.id, next);
    expect(restored.exact).toBe(false);
    expect(restored.version).toBe("1.1.0");
    expect((await getSkillBySlug(store, "tone-formal"))!.content).toBe("第二版");
  });

  test("指定舊版安裝：來源版本記的是那一版，不是市集最新版", async () => {
    const files = {
      "skill.tone-formal@1.0.0": envelope("skill", SKILL("舊版")),
      "skill.tone-formal@1.1.0": envelope("skill", SKILL("新版")),
    };
    const at = (version: string): MarketplaceCubeEntry =>
      ({
        id: "skill.tone-formal",
        name: "正式語氣",
        version,
        type: "skill",
        kind: "skill",
        versions: [{ version: "1.0.0" }, { version: "1.1.0" }],
      }) as MarketplaceCubeEntry;
    const market = fakeMarketplace([at("1.1.0")], { "skill.tone-formal": files["skill.tone-formal@1.1.0"] }, files);

    await downloadMarketplaceEntry(deps, market, at("1.1.0"), undefined, { version: "1.0.0" });
    const installed = (await getSkillBySlug(store, "tone-formal"))!;
    expect(installed.sourceVersion).toBe("1.0.0");
    expect(installed.content).toBe("舊版");
  });

  test("本機建立的同名 skill 不會被默默覆蓋", async () => {
    await createSkill(
      store,
      {
        slug: "tone-formal",
        name: "我的正式語氣",
        description: "",
        place: "platform",
        content: "自己寫的",
        enabled: true,
      },
      null,
    );
    const market = fakeMarketplace([entry("skill.tone-formal", "1.0.0", "skill")], {
      "skill.tone-formal": envelope("skill", SKILL("市集版")),
    });

    let thrown: { code?: string } | null = null;
    try {
      await downloadMarketplaceEntry(deps, market, {
        id: "skill.tone-formal",
        name: "正式語氣",
        version: "1.0.0",
        type: "skill",
        kind: "skill",
      });
    } catch (error) {
      thrown = error as { code?: string };
    }
    expect(thrown?.code).toBe("resource.local_conflict");
    expect((await getSkillBySlug(store, "tone-formal"))!.content).toBe("自己寫的");
  });
});

describe("下載 Assistant：不動頁面對應與啟用狀態", () => {
  let root: string;
  let store: PlatformStore;
  let deps: Deps;

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), "aicubes-marketplace-"));
    const paths = resolvePaths(root);
    ensureDirs(paths);
    store = await openStore(paths.systemDb);
    deps = testDeps(store, { paths } as unknown as AppConfig);
  });

  afterEach(async () => {
    await store.close();
    rmSync(root, { recursive: true, force: true });
  });

  test("更新 assistant：內容與版本換新，頁面對應與停用狀態不動", async () => {
    const market = fakeMarketplace([entry("assistant.page-helper", "1.0.0", "assistant")], {
      "assistant.page-helper": envelope("assistant", ASSISTANT("第一版 prompt")),
    });
    const first = await downloadMarketplaceEntry(deps, market, {
      id: "assistant.page-helper",
      name: "頁面助手",
      version: "1.0.0",
      type: "assistant",
      kind: "assistant",
    });
    expect(first.created).toBe(true);

    const installed = (await getAssistantBySlug(store, "page-helper"))!;
    expect(installed.source).toBe("assistant.page-helper");
    expect(installed.sourceVersion).toBe("1.0.0");
    await setAssistantEnabled(store, installed.id, false);
    await setPageAssistant(store, "/marketplace", installed.id);

    const next = fakeMarketplace([entry("assistant.page-helper", "1.3.0", "assistant")], {
      "assistant.page-helper": envelope("assistant", ASSISTANT("第三版 prompt")),
    });
    const result = await downloadMarketplaceEntry(deps, next, {
      id: "assistant.page-helper",
      name: "頁面助手",
      version: "1.3.0",
      type: "assistant",
      kind: "assistant",
    });

    expect(result.created).toBe(false);
    expect(result.previousVersion).toBe("1.0.0");
    const updated = (await getAssistantBySlug(store, "page-helper"))!;
    expect(updated.systemPrompt).toBe("第三版 prompt");
    expect(updated.sourceVersion).toBe("1.3.0");
    expect(updated.enabled).toBe(false);
    expect((await listPageAssistants(store)).some((page) => page.pageKey === "/marketplace")).toBe(
      true,
    );
  });
});

describe("officialResourceStatesFrom", () => {
  const skillRecord = (overrides: Record<string, unknown>) =>
    ({
      id: "skill_1",
      slug: "tone-formal",
      name: "正式語氣",
      description: "",
      content: "內容",
      enabled: true,
      source: "skill.tone-formal",
      sourceVersion: "1.0.0",
      sourceHash: "hash",
      createdBy: null,
      createdAt: 0,
      updatedAt: 0,
      ...overrides,
    }) as never;
  const assistantRecord = (overrides: Record<string, unknown>) =>
    ({
      id: "ast_1",
      slug: "page-helper",
      name: "頁面助手",
      description: "",
      systemPrompt: "你是頁面助手。",
      scopeDescription: "",
      outOfScopeReply: "",
      skillSlugs: [],
      useTools: false,
      allowedModalities: ["text"],
      maxInputBytes: 1024,
      maxMessages: 8,
      history: { mode: "none", maxMessages: 20, scope: "page" },
      enabled: true,
      source: "assistant.page-helper",
      sourceVersion: null,
      sourceHash: null,
      createdBy: null,
      createdAt: 0,
      updatedAt: 0,
      ...overrides,
    }) as never;

  test("鍵是市集條目 id，帶版本、是否本機修改，以及市集最新版", () => {
    const states = officialResourceStatesFrom(
      [skillRecord({})],
      [assistantRecord({})],
      [
        {
          id: "skill.tone-formal",
          name: "正式語氣",
          version: "1.2.0",
          type: "skill",
          kind: "skill",
        } as MarketplaceCubeEntry,
        {
          id: "assistant.page-helper",
          name: "頁面助手",
          version: "1.3.0",
          type: "assistant",
          kind: "assistant",
        } as MarketplaceCubeEntry,
      ],
    );
    expect(states.installed["skill.tone-formal"]).toEqual({
      id: "skill_1",
      version: "1.0.0",
      modified: true,
    });
    expect(states.installed["assistant.page-helper"]).toEqual({
      id: "ast_1",
      version: null,
      modified: false,
    });
    expect(states.latest["skill.tone-formal"]).toBe("1.2.0");
  });

  test("沒有來源的資源不會出現在 installed（本機建立的不會被當成官方）", () => {
    const states = officialResourceStatesFrom([skillRecord({ source: null })], [], []);
    expect(Object.keys(states.installed)).toEqual([]);
  });

  test("貨架上沒有對應條目時，已安裝狀態照樣算出來（只是沒有「有新版」可講）", async () => {
    // 空的貨架是合法狀態：來源不是「壞掉」，就是沒有貨。
    const root = mkdtempSync(join(tmpdir(), "aicubes-marketplace-"));
    const paths = resolvePaths(root);
    ensureDirs(paths);
    const store = await openStore(paths.systemDb);
    try {
      await store.run(
        `INSERT INTO skills
          (id, slug, name, description, content, enabled, source, source_version, source_hash,
           created_by, created_at, updated_at)
         VALUES (?, ?, ?, '', ?, 1, ?, ?, NULL, NULL, 0, 0)`,
        "skill_1",
        "tone-formal",
        "正式語氣",
        "內容",
        "skill.tone-formal",
        "1.0.0",
      );
      const states = await loadOfficialResourceStates(
        testDeps(store, { paths } as unknown as AppConfig),
      );
      expect(states.installed["skill.tone-formal"]).toEqual({
        id: "skill_1",
        version: "1.0.0",
        modified: false,
      });
      expect(states.error).toBeNull();
      expect(states.latest).toEqual({});
    } finally {
      await store.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
