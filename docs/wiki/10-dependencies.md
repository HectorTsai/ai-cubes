# 10 · 依賴關係

## 1. 套件依賴圖（Bun workspaces）

```mermaid
flowchart TD
  app["@cubeforge/ai-cubes<br/>(apps/ai-cubes)"]
  loader["@cubeforge/cube-loader"]
  kernel["@cubeforge/kernel"]
  shared["@cubeforge/shared"]
  sdk["@cubeforge/cube-sdk<br/>(空殼)"]
  ui["@cubeforge/ui<br/>(僅 CSS)"]

  app --> loader
  app --> kernel
  app --> shared
  app --> hono
  loader --> kernel
  loader --> shared
  loader --> fflate
  kernel --> shared
  kernel --> jose
  shared --> zod
  sdk -. "尚未接線" .-> shared
```

依 `package.json` 宣告：

| 套件 | dependencies |
|------|--------------|
| `@cubeforge/ai-cubes` | `@cubeforge/cube-loader`、`@cubeforge/kernel`、`@cubeforge/shared`、`hono` |
| `@cubeforge/cube-loader` | `@cubeforge/kernel`、`@cubeforge/shared`、`fflate` |
| `@cubeforge/kernel` | `@cubeforge/shared`、`jose` |
| `@cubeforge/shared` | （執行期依賴 `zod`，於根宣告） |
| `@cubeforge/cube-sdk` | 無（空殼） |
| `@cubeforge/ui` | 無（僅 Tailwind 入口） |

> **依賴方向為單向**：`shared` ← `kernel` ← `cube-loader` ← `app`。
> `cube-sdk` 尚未被任何套件依賴；`ui` 只在建置期被 Tailwind CLI 讀取。

## 2. 執行期第三方依賴

| 依賴 | 版本 | 用途 | 使用位置 |
|------|------|------|----------|
| `hono` | ^4.6.14 | HTTP 路由與中介層 | `apps/ai-cubes` |
| `jose` | ^5.9.6 | Ed25519 金鑰產生與 JWT 簽發／驗證 | `kernel/jwt.ts` |
| `zod` | ^3.24.1 | manifest / API / 表單 schema | `shared/schemas.ts` |
| `fflate` | ^0.8.2 | zip 解壓／壓縮 | `cube-loader` |

開發期依賴：`@tailwindcss/cli`、`daisyui`、`tailwindcss`、`typescript`、`@types/bun`。

Bun 內建能力（無需依賴）：`bun:sqlite`、`Bun.password`、`Bun.serve`、`Bun.spawn`、`Worker`、`bun test`。

## 3. 模組耦合關係（apps/ai-cubes）

```mermaid
flowchart LR
  subgraph routes
    website
    console
    admin
    publicApi
    internalApi
  end
  subgraph gateway
    execute
    policy
  end
  subgraph services
    bootstrap
    platformAuth
  end
  middleware[session middleware]
  views
  kernelPack[(@cubeforge/kernel)]
  loaderPack[(@cubeforge/cube-loader)]
  worker[worker-host.ts]

  console --> execute
  publicApi --> execute
  execute --> policy
  execute --> internalApi
  execute --> loaderPack
  admin --> loaderPack
  admin --> bootstrap
  console --> kernelPack
  admin --> kernelPack
  website --> platformAuth
  website --> bootstrap
  internalApi --> worker
  execute --> views
  console --> views
  admin --> views
  all[routes.*] --> middleware
```

關鍵耦合點：

- [gateway/execute.ts](../../apps/ai-cubes/src/gateway/execute.ts) **直接 import** `handleInternalRun`
  （[routes/internal-api.ts](../../apps/ai-cubes/src/routes/internal-api.ts)），構成「公開區 → 內部區」的
  程序內呼叫；同時 `internal-api.ts` 反向 import `config` 型別（`Deps`），形成輕微的循環依賴（型別層無害）。
- [gateway/policy.ts](../../apps/ai-cubes/src/gateway/policy.ts) 與
  [services/platform-auth.ts](../../apps/ai-cubes/src/services/platform-auth.ts) 皆使用
  `cubeDirFor` 取得 entry、再 `await import()` 載入 cube，並以模組級 `Map` 快取。
- [routes/internal-api.ts](../../apps/ai-cubes/src/routes/internal-api.ts) 以相對 URL
  `../../../../packages/kernel/src/worker-host.ts` 載入 Worker 腳本（執行期檔案路徑耦合）。

## 4. 共享模組級狀態（單程序注意事項）

由於公開區與內部區是同一支程序，以下模組級狀態**在整個程序內共用**：

| 狀態 | 位置 | 影響 |
|------|------|------|
| `stores: Map<path, Store>` | [db.ts](../../packages/kernel/src/db.ts) | 同路徑共用同一 SQLite 連線 |
| `cache: Map<key, cube>` | [policy.ts](../../apps/ai-cubes/src/gateway/policy.ts)、[platform-auth.ts](../../apps/ai-cubes/src/services/platform-auth.ts) | cube 實例依 `instId@version` 快取 |
| `usedJti: Map` / `verifiedCubes: Map` / `activeRuns` | [internal-api.ts](../../apps/ai-cubes/src/routes/internal-api.ts) | 重放防護與併發計數 |

> 這些狀態都是**記憶體層級**：多節點部署或程序重啟後會清空（`jti` 重放防護需改為持久化才適合多節點）。

## 5. 資料與檔案依賴

```text
設定 ──┬─> data/master.key（或 CUBEFORGE_MASTER_KEY）
       ├─> data/system.db（System SQLite）
       └─> data/jwt-public.pem（JWT 公鑰）

上傳 ──┬─> data/cubes/<id>/<ver>/（解壓）
       └─> data/cubes/packages/<id>@<ver>.zip（checksum）

執行 ──┬─> 讀 jwt-public.pem 驗簽
       ├─> 讀 data/cubes/**/entry 載入 cube
       └─> 讀 sys_secrets 解密 AI 金鑰
```

## 6. 目前未被任何模組引用的匯出（死碼／預留）

| 匯出 | 位置 | 狀態 |
|------|------|------|
| `seedOfficialCubes` | [cube-loader/src/index.ts](../../packages/cube-loader/src/index.ts) | 已實作，未被呼叫 |
| `seedDefaultSkill` | [kernel/src/skills.ts](../../packages/kernel/src/skills.ts) | 已實作，未被呼叫 |
| `provisionSharedDb` / `seedSharedData` | [kernel/src/workspaces.ts](../../packages/kernel/src/workspaces.ts) | 已實作，未被呼叫 |
| `isBootstrapComplete` / `markBootstrapComplete` | [kernel/src/settings.ts](../../packages/kernel/src/settings.ts) | 已實作，未被呼叫 |
| `getCubeVersion`／`listInstallations` 等 | kernel | 部分被路由使用（非死碼） |
| `scripts/build-cubes.ts` | 根 `package.json` 的 `build:cubes` | **檔案不存在**（指令會失敗） |
| `packages/cube-sdk/src/index.ts` | tsconfig `paths` | **檔案不存在** |

這些是後續實作（首次啟動種子、cube 建置流程、SDK）的起點。

## 7. 循環依賴檢查

- `shared` 無內部依賴 → 無循環。
- `kernel` → `shared`（單向）。
- `cube-loader` → `kernel`、`shared`（單向）。
- `app` → 三者（單向）。
- 唯一近似循環：`execute.ts` ↔ `internal-api.ts`（前者 import 後者的函式；後者 import 前者的 `Deps` 型別）。
  型別 import 於 TS 編譯後會被抹除，執行期不構成循環，但重構時值得留意。
