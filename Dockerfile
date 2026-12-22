FROM --platform=$BUILDPLATFORM docker.io/library/node:24-alpine AS browser
WORKDIR /src/web
COPY web/package.json web/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY web/index.html web/tsconfig.json ./
COPY web/src ./src
ARG VITE_RELEASE_TAG
RUN npm run build

FROM --platform=$BUILDPLATFORM docker.io/library/rust:1.95-alpine AS plugins
RUN rustup target add wasm32-unknown-unknown
WORKDIR /src/plugins
COPY plugins ./
RUN cargo build --locked --workspace --release --target wasm32-unknown-unknown \
    && mkdir /out \
    && for name in github oidc; do cp "target/wasm32-unknown-unknown/release/auth_${name}.wasm" "/out/auth-${name}.wasm"; done

FROM --platform=$BUILDPLATFORM docker.io/library/golang:1.27-alpine AS core
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY cmd ./cmd
COPY internal ./internal
COPY config/sandbox ./config/sandbox
COPY web/embed.go web/install.sh web/install.ps1 web/install.md ./web/
COPY --from=browser /src/web/dist ./web/dist
ARG TARGETARCH
ARG BUILD_VERSION=dev
ARG BUILD_TIME
ARG BUILD_COMMIT
RUN export CGO_ENABLED=0 GOARCH="$TARGETARCH" \
    && pkg=github.com/MoYoez/openGameBox/internal/buildinfo \
    && built="${BUILD_TIME:-$(date -u +%Y-%m-%dT%H:%M:%SZ)}" \
    && flags="-X $pkg.version=$BUILD_VERSION -X $pkg.buildTime=$built -X $pkg.commit=$BUILD_COMMIT" \
    && go build -ldflags "$flags" -o /out/opengamebox ./cmd/studio \
    && go build -ldflags "$flags" -o /out/opengamebox-runner ./cmd/runner

FROM docker.io/library/node:24-bookworm-slim AS harness
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates git openssh-client && rm -rf /var/lib/apt/lists/*
COPY --from=core /out/opengamebox-runner /opengamebox-runner
ENTRYPOINT ["/opengamebox-runner"]

FROM docker.io/library/alpine:3.23 AS studio
RUN apk add --no-cache ca-certificates git git-daemon
ARG CLOUDFLARED_VERSION=2026.11.2
RUN case "$(apk --print-arch)" in x86_64) arch=amd64 ;; aarch64) arch=arm64 ;; *) exit 1 ;; esac \
    && wget -qO /usr/local/bin/cloudflared "https://github.com/cloudflare/cloudflared/releases/download/${CLOUDFLARED_VERSION}/cloudflared-linux-${arch}" \
    && chmod +x /usr/local/bin/cloudflared
WORKDIR /app
COPY config/container.yaml ./config/studio.yaml
COPY template ./template
COPY --from=plugins /out ./plugins
COPY --from=core /out/opengamebox /opengamebox
ENTRYPOINT ["/opengamebox"]
