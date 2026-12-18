FROM node:22.20.0-bookworm-slim AS frontend
WORKDIR /build
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig*.json vite.config.* index.html ./
COPY src ./src
COPY public ./public
COPY contracts ./contracts
COPY scripts/prepare-assets.mjs ./scripts/prepare-assets.mjs
RUN npm run build

FROM caddy:2.10.2-alpine AS shared-frontend
COPY --from=frontend /build/dist /srv/canvas
COPY deploy/shared-frontend.Caddyfile /etc/caddy/Caddyfile
COPY deploy/routes/accounts.caddy /etc/caddy/accounts.caddy

FROM node:24.21.0-bookworm-slim AS accounts
WORKDIR /app
RUN install -d -m 0700 -o node -g node /state
COPY scripts/control-plane.mjs ./control-plane.mjs
USER node
ENV CANVAS_CONTROL_DB=/state/accounts.sqlite CANVAS_CONTROL_BIND=0.0.0.0
ENTRYPOINT ["node", "/app/control-plane.mjs"]
CMD ["serve"]

FROM node:24.21.0-bookworm-slim AS organization-auth
WORKDIR /app
RUN install -d -m 0700 -o node -g node /state
COPY scripts/organization-auth.mjs ./organization-auth.mjs
USER node
ENTRYPOINT ["node", "/app/organization-auth.mjs"]
CMD ["serve"]

FROM rust:1.99.1-bookworm AS companion-build
WORKDIR /build
COPY companion ./
RUN cargo build --release --locked

FROM rust:1.99.1-bookworm AS module-build
RUN rustup target add wasm32-unknown-unknown
WORKDIR /build
ENV CARGO_TARGET_DIR=/build/target
COPY spacetimedb ./spacetimedb
COPY crates ./crates
COPY contracts ./contracts
RUN cargo build --manifest-path spacetimedb/Cargo.toml --release --target wasm32-unknown-unknown --locked

FROM clockworklabs/spacetime:v2.12.0 AS spacetime-runtime

FROM debian:bookworm-slim AS database
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl jq libstdc++6 openssl zlib1g \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --uid 1000 --create-home spacetime \
    && install -d -o spacetime -g spacetime /state /worker-credentials
COPY --from=spacetime-runtime /opt/spacetime /opt/spacetime
RUN ln -s /opt/spacetime/spacetimedb-cli /usr/local/bin/spacetime
COPY --from=module-build /build/target/wasm32-unknown-unknown/release/canvas_module.wasm /app/canvas.wasm
COPY deploy/database-start.sh deploy/publish.sh deploy/admin-account.sh deploy/admin-claim.sh /app/
RUN chmod +x /app/database-start.sh /app/publish.sh /app/admin-account.sh /app/admin-claim.sh
USER spacetime
ENTRYPOINT ["/app/database-start.sh"]

FROM debian:bookworm-slim AS web
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl && rm -rf /var/lib/apt/lists/* && useradd --uid 10001 --create-home canvas && mkdir /assets /archives && mkdir -m 0700 /security-reports && chown canvas:canvas /assets /archives /security-reports
COPY --from=companion-build /build/target/release/canvas-companion /usr/local/bin/canvas-companion
COPY --from=frontend /build/dist /app/dist
USER canvas
ENV CANVAS_LISTEN=0.0.0.0:8081 CANVAS_STATIC_DIR=/app/dist CANVAS_ASSET_DIR=/assets CANVAS_SECURITY_REPORTS_DIR=/security-reports RUST_LOG=info
EXPOSE 8081
ENTRYPOINT ["canvas-companion"]
