# Ai-Cubes v1：單一容器、單一 Bun 程序（規劃書 §1.1）
FROM oven/bun:1-alpine

WORKDIR /app

# 先安裝依賴，讓 Docker layer 快取生效。
COPY package.json bun.lock ./
COPY apps/ai-cubes/package.json apps/ai-cubes/package.json
COPY packages/shared/package.json packages/shared/package.json
COPY packages/kernel/package.json packages/kernel/package.json
COPY packages/cube-loader/package.json packages/cube-loader/package.json
COPY packages/cube-sdk/package.json packages/cube-sdk/package.json
COPY packages/ui/package.json packages/ui/package.json
RUN bun install --frozen-lockfile

COPY . .
# 建置目錄的檔案權限會跟著 COPY 進來（本機有 600/700）。容器改用非 root
# （AICUBES_UID／GID）執行時，程式碼與 package.json 必須可讀、目錄可進入。
RUN chmod -R a+rX /app
# **不在 image 裡產生官方市集 registry**（v0.13 拆完）：插槽定義與官方 Skill／
# Assistant 一律從貨架（`data/shelf/`，由 `seedShelf()` 從 `cubes/` 打包）安裝，
# 所以全新 volume 開機不會「成功但裝 0 個插槽」。`cubes/` 本來就 `COPY . .` 進來，
# 種子從那裡打包即可；registry 沒有任何執行期讀者了。

ENV NODE_ENV=production \
    AICUBES_HOST=0.0.0.0 \
    AICUBES_PORT=7000 \
    AICUBES_INTERNAL_PORT=8788

VOLUME ["/app/data"]
EXPOSE 7000

CMD ["bun", "run", "start"]
