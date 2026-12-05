# WeBots V2 app image: Bun serves the BFF, API and built Web assets.
FROM oven/bun:1.4.2-alpine AS build
WORKDIR /app

COPY package.json bun.lock tsconfig.base.json tsconfig.json ./
COPY apps/server/package.json apps/server/package.json
COPY apps/worker/package.json apps/worker/package.json
COPY apps/web/package.json apps/web/package.json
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
# Accepted build identities make the PWA cache generation explicit and let
# multi-build update tests force a new service worker version.
ARG WEB_BUILD_ID=
ENV WEB_BUILD_ID=${WEB_BUILD_ID}
RUN bun run build:web

FROM oven/bun:1.4.2-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=18090

COPY --from=build /app /app
USER bun
EXPOSE 18090

CMD ["bun", "apps/server/src/main.ts"]
