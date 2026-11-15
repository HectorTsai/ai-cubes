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
RUN bun run build:css

ENV NODE_ENV=production \
    AICUBES_HOST=0.0.0.0 \
    AICUBES_PORT=7000 \
    AICUBES_INTERNAL_PORT=8788

VOLUME ["/app/data"]
EXPOSE 7000

CMD ["bun", "run", "start"]
