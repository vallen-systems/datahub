FROM ghcr.io/amacneil/dbmate:2.39.0 AS dbmate

# Production deps are pure JS, so install them natively instead of under emulation
FROM --platform=$BUILDPLATFORM ghcr.io/pnpm/pnpm:12-alpine AS pnpm

FROM --platform=$BUILDPLATFORM node:26.14.0-alpine3.24 AS deps
COPY --from=pnpm /opt/pnpm /opt/pnpm
ENV PATH=/opt/pnpm:$PATH
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN --mount=type=cache,id=pnpm,target=/var/cache/pnpm \
    pnpm install --frozen-lockfile --prod --store-dir /var/cache/pnpm

FROM node:26.14.0-alpine3.24

ENV NODE_ENV=production
ENV DBMATE_NO_DUMP_SCHEMA=true

WORKDIR /app

COPY --from=dbmate /usr/local/bin/dbmate /usr/local/bin/dbmate
COPY --from=deps /app/node_modules node_modules/
COPY package.json ./
COPY db/ db/

# Node strips the types at load time, so the source is the deployed artifact
COPY src/ src/

# Run as the built-in non-root user
# /app stays root-owned so the process can read but never modify its own code
USER node

EXPOSE 8000

CMD ["node", "src/index.ts"]
