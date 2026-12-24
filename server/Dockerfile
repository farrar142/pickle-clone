# api·worker·launcher·vault-gate·live 공용 이미지(마지막 단계). 빌드 컨텍스트는 저장소 뿌리: docker build -f server/Dockerfile .
# 음성 에이전트(`voice`)만 따로 짓는다: docker build -f server/Dockerfile --target voice .
FROM mirror.gcr.io/library/node:22-alpine AS build
WORKDIR /app
RUN corepack enable
COPY . .
RUN pnpm install --frozen-lockfile \
 && pnpm build \
 && rm -rf node_modules server/*/*/node_modules \
 && pnpm install --frozen-lockfile --prod \
 && rm -rf node_modules/.pnpm/onnxruntime-node@*

# 셀프 서버(compose.self.yaml)의 첫 준비 단계. 인증서를 만들 openssl 이 있다.
FROM mirror.gcr.io/library/node:22-alpine AS self-setup
RUN apk add --no-cache openssl
WORKDIR /app
COPY --from=build /app /app
ENTRYPOINT ["sh", "/app/server/self-setup.sh"]

# LiveKit·onnxruntime 의 네이티브 모듈은 glibc 에만 있다. 빌드 산출물은 그대로 쓰고 의존성만 worker 것을 다시 깐다.
FROM mirror.gcr.io/library/node:22-bookworm-slim AS voice-deps
WORKDIR /app
RUN corepack enable
COPY --from=build /app /app
RUN rm -rf node_modules server/*/*/node_modules \
 && pnpm install --frozen-lockfile --prod --filter '@pickle/worker...' \
 && cd node_modules/.pnpm/onnxruntime-node@*/node_modules/onnxruntime-node/bin \
 && rm -rf napi-v*/darwin napi-v*/win32

FROM mirror.gcr.io/library/node:22-bookworm-slim AS voice
ENV NODE_ENV=production
WORKDIR /app
COPY --from=voice-deps /app /app
USER node
ENTRYPOINT ["sh", "/app/server/entrypoint.sh"]
CMD ["voice"]

FROM mirror.gcr.io/library/node:22-alpine
ENV NODE_ENV=production \
    API_HOST=0.0.0.0 \
    API_PORT=8080
WORKDIR /app
COPY --from=build /app /app
USER node
EXPOSE 8080
ENTRYPOINT ["sh", "/app/server/entrypoint.sh"]
CMD ["api"]
