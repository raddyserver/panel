# syntax=docker/dockerfile:1
ARG RADDY_IMAGE=ghcr.io/raddyserver/raddy:v0.6.0-rc.14

FROM ${RADDY_IMAGE} AS raddy_bin

FROM --platform=$BUILDPLATFORM node:22-bookworm-slim AS web-builder
WORKDIR /web
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY web/index.html web/tsconfig.json web/vite.config.ts ./
COPY web/public ./public
COPY web/src ./src
RUN npm run build

FROM --platform=$BUILDPLATFORM rust:1.94.0-bookworm AS rust-builder
ARG BUILDARCH
ARG TARGETARCH
ARG CARGO_BUILD_JOBS
ARG GIT_COMMIT=unknown
ENV GIT_COMMIT=${GIT_COMMIT}
WORKDIR /build
COPY Cargo.toml Cargo.lock build.rs ./
COPY migrations ./migrations
COPY src ./src
COPY --from=web-builder /web/dist ./web/dist
RUN set -eux; \
    if [ -z "${CARGO_BUILD_JOBS:-}" ]; then unset CARGO_BUILD_JOBS; fi; \
    jobs_arg="${CARGO_BUILD_JOBS:+-j${CARGO_BUILD_JOBS}}"; \
    case "${TARGETARCH:-}" in \
      arm64) \
        rust_target="aarch64-unknown-linux-gnu"; \
        gcc_pkgs="gcc-aarch64-linux-gnu libc6-dev-arm64-cross"; \
        linker="aarch64-linux-gnu-gcc"; \
        cargo_linker_var="CARGO_TARGET_AARCH64_UNKNOWN_LINUX_GNU_LINKER"; \
        cc_var="CC_aarch64_unknown_linux_gnu" \
        ;; \
      amd64|"") \
        rust_target="x86_64-unknown-linux-gnu"; \
        gcc_pkgs="gcc-x86-64-linux-gnu libc6-dev-amd64-cross"; \
        linker="x86_64-linux-gnu-gcc"; \
        cargo_linker_var="CARGO_TARGET_X86_64_UNKNOWN_LINUX_GNU_LINKER"; \
        cc_var="CC_x86_64_unknown_linux_gnu" \
        ;; \
      *) \
        echo "Unsupported TARGETARCH: ${TARGETARCH}" >&2; \
        exit 1 \
        ;; \
    esac; \
    if [ -n "${TARGETARCH:-}" ] && [ -n "${BUILDARCH:-}" ] && [ "$TARGETARCH" != "$BUILDARCH" ]; then \
      apt-get update && apt-get install -y --no-install-recommends $gcc_pkgs && rm -rf /var/lib/apt/lists/*; \
      rustup target add "$rust_target"; \
      env "$cargo_linker_var=$linker" "$cc_var=$linker" \
        cargo build $jobs_arg --locked --release --target "$rust_target"; \
      cp "target/$rust_target/release/raddy-panel" /tmp/raddy-panel; \
    else \
      cargo build $jobs_arg --locked --release; \
      cp target/release/raddy-panel /tmp/raddy-panel; \
    fi

FROM debian:bookworm-slim
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --system raddy \
    && useradd --system --gid raddy --home-dir /nonexistent --shell /usr/sbin/nologin raddy
COPY --from=rust-builder /tmp/raddy-panel /usr/local/bin/raddy-panel
COPY --from=raddy_bin /usr/local/bin/raddy /usr/local/bin/raddy
USER raddy
EXPOSE 8480
HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=3 \
  CMD ["/usr/local/bin/raddy-panel", "--healthcheck"]
ENTRYPOINT ["/usr/local/bin/raddy-panel"]
