# Ai-Cubes

[![CI](https://github.com/HectorTsai/ai-cubes/actions/workflows/ci.yml/badge.svg)](https://github.com/HectorTsai/ai-cubes/actions/workflows/ci.yml)

一台可以自己架設的 AI Agent 機器人：單一容器、單一 Bun 程序，只有擁有者能登入控制台，取得 API Key 後透過 API 呼叫。

> Self-hosted AI agent robot. One container, one Bun process, a single owner account and no public sign-up.
> Documentation is currently in Traditional Chinese; deployment steps are below and in [docs/部署.md](docs/部署.md).

**沒有公開註冊**：擁有者帳號在第一啟動的 `/setup` 建立，之後只有這組帳密能進控制台。

## 需求

- Docker 與 Docker Compose v2（`docker compose`）
- 主機埠 `7000`
- 用現成映像：連得到 `ghcr.io`（第一次會下載映像，約 700MB）
- 從原始碼建置：git，以及一次建置需要的網路（會下載基底映像與 Bun 依賴）

## 快速開始

### 用現成映像（推薦）

```bash
curl -fsSLO https://raw.githubusercontent.com/HectorTsai/ai-cubes/main/docker-compose.ghcr.yml
docker compose -f docker-compose.ghcr.yml up -d
```

映像 `ghcr.io/hectortsai/ai-cubes:0.1.1`（linux/amd64、linux/arm64）。要改對外網址或資料位置，在同一個資料夾放 `.env`（欄位見下方「設定」），再重跑最後一行。

### 從原始碼建置

```bash
git clone https://github.com/HectorTsai/ai-cubes.git
cd ai-cubes

cp .env.example .env
# 編輯 .env：至少把 AICUBES_PUBLIC_URL 改成你實際連線用的網址
#   本機試用可留 http://localhost:7000
#   透過網域／反向代理就填那個網址（例如 https://agent.example.com）

docker compose build
docker compose up -d
```

兩條路都一樣：打開 `http://localhost:7000`，依 `/setup` 建立擁有者帳號即可。

### 用主機資料夾存放資料（建議）

在 `.env` 設定：

```dotenv
AICUBES_DATA_DIR=/vol2/1000/aicubes   # 換成你的絕對路徑
AICUBES_UID=1000                      # 該資料夾的擁有者
AICUBES_GID=1001
```

不設 `AICUBES_DATA_DIR` 就使用 Docker named volume `ai-cubes-data`。用主機資料夾時一定要設 `AICUBES_UID`／`AICUBES_GID`，否則資料會是 root 擁有，主機上的使用者讀不到。

## 設定

| 變數 | 預設 | 說明 |
| --- | --- | --- |
| `AICUBES_VERSION` | `0.1.1` | 拉／建出來的映像 tag，也會傳進容器當首頁與頁尾顯示的版本；更新時往上加才有回滾點，並與 `package.json` 的 `version` 一致 |
| `AICUBES_PUBLIC_URL` | `http://localhost:7000` | 對外網址；cookie 的 secure 判斷與頁面連結會用到 |
| `AICUBES_DATA_DIR` | named volume `ai-cubes-data` | 資料位置：主機絕對路徑或 volume 名稱 |
| `AICUBES_UID`／`AICUBES_GID` | `0:0` | 容器執行身分 |

## 上線前注意

- **`/setup` 完成前不要對外**：任何人先連上就能建立管理員。
- **7000 只開給區網或反向代理**，對外請走 HTTPS，並把 `AICUBES_PUBLIC_URL` 設成那個 https 網址。
- **備份 `/app/data`**：`system.db`（WAL 模式）、`master.key`、`jwt-public.pem`、`cubes/`、`audit/`、`logs/`。遺失 `master.key` 會解不開已加密的設定。
- 備份、升級、回滾與插槽更新：見 [docs/部署.md](docs/部署.md)。

## 更新

### 用現成映像

```bash
docker compose -f docker-compose.ghcr.yml pull
docker compose -f docker-compose.ghcr.yml up -d
```

要釘住版本就在 `.env` 寫 `AICUBES_VERSION=0.1.1`；不寫就是 compose 檔裡的預設（發佈當下的版本）。

### 從原始碼建置

```bash
git pull
# 改 .env 的 AICUBES_VERSION（各 package.json 的 version 一起改，首頁顯示的就是它）
docker compose build
docker compose up -d
```

舊映像留著就能回滾；不可回退的 migration 升級前請先備份（步驟見 [docs/部署.md](docs/部署.md)）。

## 開發

需要 Bun。

```bash
bun install
bun run dev          # 開發模式
bun run test         # 測試（每個測試檔各自隔離模組狀態）
bun run typecheck    # 型別檢查
```

規格文件：[docs/規劃書.md](docs/規劃書.md)（平台契約）、[apps/ai-cubes/docs/規劃書.md](apps/ai-cubes/docs/規劃書.md)（應用層實作）。

## 狀態

- 目前版本 **v0.1.1**（GitHub tag `v0.1.1`）；首頁與頁尾會顯示正在跑的版本號。
- 預先建置的映像：`ghcr.io/hectortsai/ai-cubes:0.1.1`（另有 `0.1`、`latest`），linux/amd64＋linux/arm64；由 GitHub Actions 在推 `v*` tag 時建置並推上 GHCR。

## 授權

[GNU Affero General Public License v3.0](LICENSE)。你可以自用、修改、轉賣部署，但若修改後對外提供服務，必須依 AGPL 公開原始碼。
