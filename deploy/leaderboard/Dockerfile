FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --include=dev --no-audit --no-fund
COPY vite.leaderboard.config.ts tsconfig.json ./
COPY src ./src
RUN npm run build:leaderboard

FROM node:24-bookworm-slim
ARG SOURCE_REVISION
LABEL org.opencontainers.image.source="https://github.com/luminari-gurus/tactics-guru-v2" \
      org.opencontainers.image.revision="${SOURCE_REVISION}"
WORKDIR /app
ENV NODE_ENV=production LEADERBOARD_DB_PATH=/var/lib/tactics-leaderboard/leaderboard.sqlite
RUN mkdir /var/lib/tactics-leaderboard && chown node:node /var/lib/tactics-leaderboard
COPY --from=build /app/dist-leaderboard/ ./
USER node
ENTRYPOINT ["node", "/app/leaderboard.mjs"]
CMD ["api"]
