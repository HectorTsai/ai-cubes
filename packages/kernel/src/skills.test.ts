/**
 * Skill 的來源版本（`source` / `source_version` / `source_hash`）與安裝流程。
 *
 * 這一組守的是「更新內容」跟「重設管理員設定」的界線：
 * - 市集更新只換內容欄位，**不動 `enabled`**（管理員停用的 skill 不會自己亮起來）；
 * - `source_hash` 要能分辨「內容被本機改過」，更新流程才有辦法先問一句。
 */

import { describe, expect, test } from "bun:test";
import { openStore } from "./db";
import {
  createSkill,
  getSkill,
  getSkillBySlug,
  hashSkillContent,
  installSkill,
  skillIsLocallyModified,
  stampSkillSource,
  updateSkill,
} from "./skills";
import type { SkillInput } from "./skills";

function input(overrides: Partial<SkillInput> = {}): SkillInput {
  return {
    slug: "tone-formal",
    name: "正式語氣",
    description: "以正式、專業的繁體中文回覆。",
    content: "回覆時使用正式語氣。",
    enabled: true,
    ...overrides,
  };
}

const SOURCE = (version: string, hash: string) => ({
  id: "skill.tone-formal",
  version,
  hash,
});

describe("installSkill", () => {
  test("第一次安裝：寫入來源、版本與雜湊，created 為 true", async () => {
    const store = await openStore(":memory:");
    const payload = input();
    const installed = await installSkill(store, payload, {
      ...SOURCE("1.1.0", hashSkillContent(payload)),
    });

    expect(installed.created).toBe(true);
    expect(installed.previousVersion).toBeNull();
    expect(installed.skill.source).toBe("skill.tone-formal");
    expect(installed.skill.sourceVersion).toBe("1.1.0");
    expect(installed.skill.sourceHash).toBe(hashSkillContent(payload));
    expect(skillIsLocallyModified(installed.skill)).toBe(false);
    await store.close();
  });

  test("更新：換內容與版本，但保留管理員停用的狀態", async () => {
    const store = await openStore(":memory:");
    const first = input();
    await installSkill(store, first, SOURCE("1.0.0", hashSkillContent(first)));
    const created = await getSkillBySlug(store, "tone-formal");
    // 管理員刻意停用（市集 payload 一律是 enabled: true）。
    await store.run("UPDATE sys_skills SET enabled = 0 WHERE id = ?", created!.id);

    const next = input({ content: "回覆時使用正式語氣，並先給結論。" });
    const installed = await installSkill(store, next, SOURCE("1.1.0", hashSkillContent(next)));

    expect(installed.created).toBe(false);
    expect(installed.previousVersion).toBe("1.0.0");
    expect(installed.skill.enabled).toBe(false);
    expect(installed.skill.content).toContain("先給結論");
    expect(installed.skill.sourceVersion).toBe("1.1.0");
    await store.close();
  });

  test("管理員改過內容：雜湊對不上＝有本機修改", async () => {
    const store = await openStore(":memory:");
    const payload = input();
    const { skill } = await installSkill(store, payload, SOURCE("1.0.0", hashSkillContent(payload)));
    await updateSkill(store, skill.id, { ...payload, content: "我自己的版本。" });

    const after = (await getSkill(store, skill.id))!;
    expect(skillIsLocallyModified(after)).toBe(true);
    // 管理員編輯不該把來源標記清掉：那會讓卡片以為它是本機建立的資源。
    expect(after.source).toBe("skill.tone-formal");
    expect(after.sourceVersion).toBe("1.0.0");
    await store.close();
  });

  test("本機建立的 skill 沒有來源，也不被判定為「被改過」", async () => {
    const store = await openStore(":memory:");
    const created = await createSkill(store, input(), null);
    expect(created.source).toBeNull();
    expect(created.sourceVersion).toBeNull();
    expect(skillIsLocallyModified(created)).toBe(false);
    await store.close();
  });
});

describe("stampSkillSource（舊資料回收）", () => {
  test("內容是官方那一份：補上版本與雜湊", async () => {
    const store = await openStore(":memory:");
    const created = await createSkill(store, input(), null);
    const hash = hashSkillContent(input());
    await stampSkillSource(store, created.id, { id: "skill.tone-formal", version: "1.1.0" }, hash);

    const after = (await getSkill(store, created.id))!;
    expect(after.source).toBe("skill.tone-formal");
    expect(after.sourceVersion).toBe("1.1.0");
    expect(after.sourceHash).toBe(hash);
    expect(skillIsLocallyModified(after)).toBe(false);
    await store.close();
  });

  test("內容對不上：只補來源，版本留 NULL（不假裝知道是哪一版）", async () => {
    const store = await openStore(":memory:");
    const created = await createSkill(store, input({ content: "改過的內容。" }), null);
    await stampSkillSource(store, created.id, { id: "skill.tone-formal", version: "1.1.0" }, null);

    const after = (await getSkill(store, created.id))!;
    expect(after.source).toBe("skill.tone-formal");
    expect(after.sourceVersion).toBeNull();
    expect(after.sourceHash).toBeNull();
    await store.close();
  });
});
