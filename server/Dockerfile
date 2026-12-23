# api·worker·launcher·vault-gate·live 공용 이미지. 빌드 컨텍스트는 저장소 뿌리: docker build -f server/Dockerfile .
FROM mirror.gcr.io/library/node:22-alpine AS build
WORKDIR /app
RUN corepack enable
COPY . .
RUN pnpm install --frozen-lockfile \
 && pnpm build \
 && rm -rf node_modules server/*/*/node_modules \
 && pnpm install --frozen-lockfile --prod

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
