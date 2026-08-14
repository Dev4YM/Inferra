FROM node:26-bookworm-slim AS ui
WORKDIR /build/src/web/frontend
COPY src/web/frontend/package.json src/web/frontend/package-lock.json ./
RUN npm ci
COPY src/web/frontend/ .
RUN npm run build

FROM rust:1.88-bookworm AS rust-builder

WORKDIR /build
# Prime a cached dependency layer: manifests plus stub sources compile every
# third-party dependency once, so later source-only edits reuse this layer.
COPY src/Cargo.toml src/Cargo.lock ./src/
COPY src/crates/inferra-contracts/Cargo.toml ./src/crates/inferra-contracts/
COPY src/crates/inferra-config/Cargo.toml ./src/crates/inferra-config/
COPY src/crates/inferra-storage/Cargo.toml ./src/crates/inferra-storage/
COPY src/crates/inferra-collectors/Cargo.toml ./src/crates/inferra-collectors/
COPY src/crates/inferra-core/Cargo.toml ./src/crates/inferra-core/
COPY src/crates/inferra-api/Cargo.toml ./src/crates/inferra-api/
COPY src/crates/inferra-cli/Cargo.toml ./src/crates/inferra-cli/
COPY src/crates/inferra-windows-service/Cargo.toml ./src/crates/inferra-windows-service/
RUN set -eux; \
    for crate in contracts config storage collectors core api windows-service; do \
        mkdir -p "src/crates/inferra-${crate}/src"; \
        touch "src/crates/inferra-${crate}/src/lib.rs"; \
    done; \
    mkdir -p src/crates/inferra-cli/src; \
    printf 'fn main() {}\n' > src/crates/inferra-cli/src/main.rs; \
    cargo build --manifest-path src/Cargo.toml -p inferra-cli --release; \
    rm -rf src/crates/*/src

# Real sources: drop the stub fingerprints so workspace crates rebuild, while
# the dependency artifacts above stay cached.
COPY src/crates ./src/crates/
COPY src/config ./src/config/
RUN rm -rf src/target/release/.fingerprint/inferra-* \
    && cargo build --manifest-path src/Cargo.toml -p inferra-cli --release

FROM debian:bookworm-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl \
    && rm -rf /var/lib/apt/lists/*
RUN useradd --system --uid 1000 --create-home inferra
RUN mkdir -p /data && chown inferra:inferra /data

WORKDIR /app
COPY --from=rust-builder /build/src/target/release/inferra /app/inferra
COPY --from=ui /build/src/web/ui_dist /app/runtime-assets/ui_dist
COPY deploy/docker-entrypoint.sh /app/docker-entrypoint.sh
RUN chmod +x /app/inferra /app/docker-entrypoint.sh && ln -sf /app/inferra /usr/local/bin/inferra

USER inferra
WORKDIR /home/inferra

EXPOSE 7433

ENV INFERRA_CONFIG=/etc/inferra/inferra.toml

HEALTHCHECK --interval=30s --timeout=3s --start-period=20s --retries=3 CMD curl -fsS http://127.0.0.1:7433/healthz || exit 1

CMD ["/app/docker-entrypoint.sh"]
