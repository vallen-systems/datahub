# Targets (always pass --target):
#   plugin      image that copies the plugin into the volume at /out (compose)
#               docker build --target plugin grafana
#   plugin-zip  zip with backends for all platforms, for your own Grafana
#               docker build --target plugin-zip --output type=local,dest=out grafana
#               Don't pass --platform: a multi-platform local export nests out/<platform>/.

# COPY --from=<image> would pull the target platform's pnpm
FROM --platform=$BUILDPLATFORM ghcr.io/pnpm/pnpm:12-alpine AS pnpm

# Build stage: frontend (TypeScript/webpack)
FROM --platform=$BUILDPLATFORM node:26.13.1-alpine3.24 AS plugin-frontend-builder
COPY --from=pnpm /opt/pnpm /opt/pnpm
ENV PATH=/opt/pnpm:$PATH
WORKDIR /plugin
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN --mount=type=cache,id=pnpm,target=/var/cache/pnpm \
    pnpm install --frozen-lockfile --store-dir /var/cache/pnpm
COPY .config ./.config
COPY src ./src
COPY CHANGELOG.md ./
COPY LICENSE ./
COPY tsconfig.json ./
COPY webpack.config.ts ./
RUN pnpm run build

# Build stage: backend (Go via mage) for the target arch
# Pinned version should match go.mod's `go` directive.
FROM --platform=$BUILDPLATFORM golang:1.27-alpine AS plugin-backend-builder
WORKDIR /plugin
COPY go.mod go.sum ./
RUN --mount=type=cache,target=/go/pkg/mod go mod download
COPY Magefile.go ./
COPY pkg ./pkg
# Magefile.go sets cfg.PluginJSONPath = "src/datasource", so mage reads
# the nested plugin.json to derive the executable name.
COPY src/datasource/plugin.json ./src/datasource/plugin.json
# No @version: mage is in go.mod (indirect via the Grafana SDK), so
# `go run` picks up the pinned version from the module's build list.
ARG TARGETARCH
RUN --mount=type=cache,target=/go/pkg/mod \
    --mount=type=cache,target=/root/.cache/go-build \
    go run github.com/magefile/mage -v build:custom linux "$TARGETARCH"

# All platforms, for the zip
FROM plugin-backend-builder AS plugin-backend-all
RUN --mount=type=cache,target=/go/pkg/mod \
    --mount=type=cache,target=/root/.cache/go-build \
    go run github.com/magefile/mage -v

FROM alpine:3.24 AS plugin
COPY --from=plugin-frontend-builder /plugin/dist /plugin
COPY --chmod=0755 --from=plugin-backend-builder /plugin/dist/datasource/gpx_*_linux_* /plugin/datasource/
CMD ["sh", "-ec", "rm -rf /out/*; cp -r /plugin/. /out/"]

FROM plugin-frontend-builder AS plugin-zip-builder
RUN apk add --no-cache zip
COPY --chmod=0755 --from=plugin-backend-all /plugin/dist/datasource/gpx_* dist/datasource/
RUN mv dist vallen-datahub-app && \
    zip -qr "/vallen-datahub-app-$(node -p 'require("./package.json").version').zip" vallen-datahub-app

FROM scratch AS plugin-zip
COPY --from=plugin-zip-builder /*.zip /
