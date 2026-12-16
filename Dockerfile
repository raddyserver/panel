FROM node:22-bookworm-slim AS web-builder
WORKDIR /web
COPY web/package.json web/package-lock.json* ./
RUN npm ci || npm install
COPY web ./
RUN npm run build

FROM rust:1.94.0-bookworm AS rust-builder
WORKDIR /build
COPY Cargo.toml Cargo.lock* ./
COPY migrations ./migrations
COPY src ./src
COPY --from=web-builder /web/dist ./web/dist
RUN cargo build --release

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/*
COPY --from=rust-builder /build/target/release/raddy-panel /usr/local/bin/raddy-panel
EXPOSE 3000
ENTRYPOINT ["/usr/local/bin/raddy-panel"]
