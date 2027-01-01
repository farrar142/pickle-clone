# api·worker·launcher·vault-gate·live·fetcher 공용 이미지(마지막 단계). 빌드 컨텍스트는 저장소 뿌리: docker build -f server/Dockerfile .
# 음성 에이전트(`voice`)만 따로 짓는다: docker build -f server/Dockerfile --target voice .
FROM mirror.gcr.io/library/node:22-alpine AS build
WORKDIR /app
RUN corepack enable
# 받기는 잠금 파일만 보는 층이다. 코드를 고쳐도 의존성을 다시 받지 않는다.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm fetch
COPY . .
RUN pnpm install --offline --frozen-lockfile \
 && pnpm build \
 && rm -rf node_modules server/*/*/node_modules \
 && pnpm install --offline --frozen-lockfile --prod \
 && rm -rf node_modules/.pnpm/onnxruntime-node@*

# LiveKit·onnxruntime 의 네이티브 모듈은 glibc 에만 있다. 빌드 산출물은 그대로 쓰고 의존성만 voice 것을 다시 깐다.
FROM mirror.gcr.io/library/node:22-bookworm-slim AS voice-deps
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm fetch --prod
COPY --from=build /app /app
RUN rm -rf node_modules server/*/*/node_modules \
 && pnpm install --prefer-offline --frozen-lockfile --prod --filter '@pickle/voice-agent...' \
 && cd node_modules/.pnpm/onnxruntime-node@*/node_modules/onnxruntime-node/bin \
 && rm -rf napi-v*/darwin napi-v*/win32

FROM mirror.gcr.io/library/node:22-bookworm-slim AS voice
ENV NODE_ENV=production
WORKDIR /app
COPY --from=voice-deps /app /app
RUN install -d -o node -g node /var/lib/pickle-keys
USER node
ENTRYPOINT ["sh", "/app/server/entrypoint.sh"]
CMD ["voice"]

# 풀이기(`extractor`): 첨부 PDF·사진·문서를 열고 문서를 만든다(PDF 글꼴은 fonts-noto-cjk). 바깥 망이 없는 컨테이너로 따로 뜨고, 공용 이미지에는 poppler·ImageMagick 을 넣지 않는다.
FROM build AS extractor-deps
RUN rm -rf node_modules server/*/*/node_modules \
 && pnpm install --offline --frozen-lockfile --prod --filter '@pickle/extractor...'

FROM mirror.gcr.io/library/node:22-bookworm-slim AS extractor
ENV NODE_ENV=production
RUN apt-get update \
 && apt-get install -y --no-install-recommends poppler-utils poppler-data imagemagick libheif1 fonts-noto-cjk \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=extractor-deps /app/node_modules /app/node_modules
COPY --from=extractor-deps /app/server/apps/extractor /app/server/apps/extractor
USER node
CMD ["node", "/app/server/apps/extractor/dist/main.js"]

FROM mirror.gcr.io/library/node:22-alpine
ENV NODE_ENV=production \
    API_HOST=0.0.0.0 \
    API_PORT=8080
WORKDIR /app
COPY --from=build /app /app
# 이름 붙인 볼륨은 이 디렉터리의 주인을 물려받는다.
RUN install -d -o node -g node /var/lib/pickle-keys
USER node
EXPOSE 8080
ENTRYPOINT ["sh", "/app/server/entrypoint.sh"]
CMD ["api"]
