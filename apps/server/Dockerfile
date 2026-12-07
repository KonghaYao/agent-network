# WeBots V2 app image: Bun serves the BFF, API and built Web assets.
FROM oven/bun:1.4.2-alpine AS build
WORKDIR /app

COPY package.json bun.lock tsconfig.base.json tsconfig.json ./
COPY apps/server/package.json apps/server/package.json
COPY apps/worker/package.json apps/worker/package.json
COPY apps/web/package.json apps/web/package.json
COPY apps/web-next/package.json apps/web-next/package.json
COPY packages/contracts/package.json packages/contracts/package.json
COPY packages/agents/package.json packages/agents/package.json
COPY packages/coordinator/package.json packages/coordinator/package.json
COPY packages/db/package.json packages/db/package.json
COPY packages/files/package.json packages/files/package.json
COPY packages/identity/package.json packages/identity/package.json
COPY packages/kernel/package.json packages/kernel/package.json
COPY packages/network/package.json packages/network/package.json
COPY packages/project/package.json packages/project/package.json
COPY packages/board/package.json packages/board/package.json
COPY packages/sdk/package.json packages/sdk/package.json
COPY adapters/acd/package.json adapters/acd/package.json
COPY adapters/peri-swarm/package.json adapters/peri-swarm/package.json
RUN bun install --frozen-lockfile

COPY apps ./apps
COPY packages ./packages
COPY adapters ./adapters
# The V2 web app is served from its own dist directory (see WEB_DIST_DIR in
# the runtime stage). The legacy apps/web sources stay in the repo, and the
# previous app image remains the rollback target.
RUN bun run --cwd apps/web-next build

FROM oven/bun:1.4.2-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=18090
ENV WEB_DIST_DIR=/app/apps/web-next/dist

COPY --from=build /app /app
USER bun
EXPOSE 18090

CMD ["bun", "apps/server/src/main.ts"]
