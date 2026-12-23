# claude-bridge 전용 이미지. 빌드 컨텍스트는 저장소 뿌리: docker build -f server/apps/claude-bridge/Dockerfile .
# 앱 이미지 위에 얹지 않는다 — 커밋마다 `claude` 를 다시 설치하게 된다. 다리 코드와 버전이 그대로면 모든 층이 캐시에서 나온다.
FROM mirror.gcr.io/library/node:22-alpine AS build
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY server/apps/claude-bridge server/apps/claude-bridge
RUN pnpm install --frozen-lockfile --filter . --filter @pickle/claude-bridge \
 && pnpm --filter @pickle/claude-bridge build

# 다리는 실행 의존성이 없다: 공식 `claude` 와 컴파일한 파일만 둔다.
FROM mirror.gcr.io/library/node:22-alpine
ARG CLAUDE_CODE_VERSION=2.1.347
RUN apk add --no-cache libgcc libstdc++ \
 && npm install -g --no-fund --no-audit "@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}" \
 && npm cache clean --force
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /app/server/apps/claude-bridge/package.json ./
COPY --from=build /app/server/apps/claude-bridge/dist dist
USER node
ENTRYPOINT ["node", "/app/dist/main.js"]
