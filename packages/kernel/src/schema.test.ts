import { describe, expect, test } from "bun:test";
import { openRawStore } from "./db";
import type { PlatformStore } from "./platform-store";
import {
  SYSTEM_SCHEMA_STATEMENTS,
  SYSTEM_SCHEMA_VERSION,
  ensureSystemSchema,
  readSystemSchemaVersion,
} from "./schema";

async function tableNames(store: PlatformStore): Promise<string[]> {
  const rows = await store.all<{ name: string }>(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
  );
  return rows.map((row) => row.name);
}

/**
 * 單節點之後**只有一個資料庫**：平台自身與機器人資源在同一張 schema 裡。
 * 這一組釘住「25 張表一次建好」與
 * 「工作區那一層真的不見了」。
 */
describe("單一資料庫的 schema", () => {
  test("27 張表一次建好，版本寫進 meta", async () => {
    const store = openRawStore(":memory:");
    await ensureSystemSchema(store);

    expect(await tableNames(store)).toEqual([
      "api_keys",
      "assistants",
      "bindings",
      "cube_installations",
      "cube_versions",
      "devices",
      "downline_applications",
      "downlines",
      "immutable_settings",
      "jwt_keys",
      "meta",
      "model_tests",
      "page_assistants",
      "question_banks",
      "questions",
      "runs",
      "schedule_queue",
      "secrets",
      "sessions",
      "settings",
      "skills",
      "slots",
      "translations",
      "upline_applications",
      "usage_records",
      "users",
      "vectors",
    ]);
    expect(await readSystemSchemaVersion(store)).toBe(SYSTEM_SCHEMA_VERSION);
    await store.close();
  });

  test("沒有 workspaces，也沒有 workspace_id 這種欄位", async () => {
    const store = openRawStore(":memory:");
    await ensureSystemSchema(store);

    expect(await tableNames(store)).not.toContain("workspaces");
    for (const statement of SYSTEM_SCHEMA_STATEMENTS) {
      expect(statement.toLowerCase()).not.toContain("workspace_id");
    }
    // 擁有者只有一列、角色只有 owner。
    const usersDdl = SYSTEM_SCHEMA_STATEMENTS.find((statement) =>
      statement.includes("CREATE TABLE IF NOT EXISTS users"),
    );
    expect(usersDdl).toContain("CHECK (role IN ('owner'))");
    await store.close();
  });

  test("重跑 ensureSystemSchema 不會炸（開機每次都會跑）", async () => {
    const store = openRawStore(":memory:");
    await ensureSystemSchema(store);
    await ensureSystemSchema(store);
    expect(await readSystemSchemaVersion(store)).toBe(SYSTEM_SCHEMA_VERSION);
    await store.close();
  });

  test("DDL 的預設值沒有被移除掉的舊值（`reasoning` 只能是四級之一）", () => {
    const assistantsDdl = SYSTEM_SCHEMA_STATEMENTS.find((statement) =>
      statement.includes("CREATE TABLE IF NOT EXISTS assistants"),
    );
    expect(assistantsDdl).toContain("reasoning VARCHAR(16) NOT NULL DEFAULT 'medium'");
    // v1.95 的 `auto`／`off` 已經不是合法值：留著舊預設等於讓新資料多一種形狀。
    for (const statement of SYSTEM_SCHEMA_STATEMENTS) {
      expect(statement).not.toContain("DEFAULT 'auto'");
    }
  });

  test("model_tests 記得了看圖結果：三種狀態一欄，空字串＝沒量到", () => {
    const ddl = SYSTEM_SCHEMA_STATEMENTS.find((statement) =>
      statement.includes("CREATE TABLE IF NOT EXISTS model_tests"),
    );
    expect(ddl).toContain("vision VARCHAR(16) NOT NULL DEFAULT ''");
    // 看圖不是「適不適合」：不跟 fit_* 混在一起，否則「沒量到」會被當成不適合。
    expect(ddl).not.toContain("fit_vision");
  });

  test("model_tests 記得了程式測試的結論：fit_code 與其他 fit_* 同一套（NULL＝沒判）", () => {
    const ddl = SYSTEM_SCHEMA_STATEMENTS.find((statement) =>
      statement.includes("CREATE TABLE IF NOT EXISTS model_tests"),
    );
    expect(ddl).toContain("fit_code INTEGER");
  });

  test("DDL 不含 sqlite 專屬語法（沒有 migration 鏈，全靠 IF NOT EXISTS）", () => {
    for (const statement of SYSTEM_SCHEMA_STATEMENTS) {
      expect(statement).not.toContain("AUTOINCREMENT");
      expect(statement).not.toContain("WITHOUT ROWID");
      expect(statement).not.toContain("PRAGMA");
      expect(statement).toContain("IF NOT EXISTS");
    }
  });

  test("重跑會補上缺的表，不會清掉既有資料", async () => {
    const store = openRawStore(":memory:");
    await ensureSystemSchema(store);
    await store.run(
      `INSERT INTO meta (\`key\`, \`value\`) VALUES ('keep_me', '1')`,
    );
    await store.exec("DROP TABLE vectors");
    await ensureSystemSchema(store);

    expect(await tableNames(store)).toContain("vectors");
    expect(
      (await store.get<{ value: string }>("SELECT `value` FROM meta WHERE `key` = 'keep_me'"))
        ?.value,
    ).toBe("1");
    expect(await readSystemSchemaVersion(store)).toBe(SYSTEM_SCHEMA_VERSION);
    await store.close();
  });
});
