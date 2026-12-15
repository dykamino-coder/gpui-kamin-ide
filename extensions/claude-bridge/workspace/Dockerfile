# Build from the repository root, using workspace/containerignore (see README).
# Only crates/search is present. Cargo prunes unrelated IDE packages from
# the workspace lock. Refuse any new registry checksum before compilation.
FROM docker.io/library/rust:1.100.0-bookworm@sha256:75d26c23c24cc6ea1cdabf0714a6bff8fd7bf3248716043fd7ae86dac7f41b94 AS search
WORKDIR /build
COPY Cargo.toml Cargo.lock ./
COPY crates/search/Cargo.toml crates/search/
COPY crates/search/src/ crates/search/src/
RUN sed -i '/^\[workspace.dependencies\]/,$d' Cargo.toml \
    && cp Cargo.lock original.lock \
    && cargo fetch \
    && awk '/^checksum = / { if (NR == FNR) seen[$3]=1; else if (!($3 in seen)) exit 1 }' original.lock Cargo.lock \
    && cargo build --frozen --release -p kamin-search \
    && strip target/release/kamin-search

FROM node:26.15.0-bookworm-slim@sha256:4a5807762790d6e489c993634938788d597859e636be4c5219f4f3690119ba2f AS build
WORKDIR /opt/bridge
COPY package.json package-lock.json ./
COPY builtin-extensions/claude-bridge/package.json builtin-extensions/claude-bridge/package.json
COPY extensions/claude-bridge/extension/package*.json extensions/claude-bridge/extension/
COPY extensions/claude-bridge/workspace/package*.json extensions/claude-bridge/workspace/
COPY extensions/claude-bridge/webview/package*.json extensions/claude-bridge/webview/
# extension, workspace and webview link the shared packages (file:../packages/<name>).
COPY extensions/claude-bridge/packages/submission-contract/package.json extensions/claude-bridge/packages/submission-contract/package.json
RUN npm ci --omit=dev --no-audit --no-fund \
    && npm --prefix extensions/claude-bridge/extension ci --no-audit --no-fund \
    && npm --prefix extensions/claude-bridge/workspace ci --no-audit --no-fund \
    && npm --prefix extensions/claude-bridge/webview ci --no-audit --no-fund
COPY src/ src/
COPY extensions/claude-bridge/extension/ extensions/claude-bridge/extension/
COPY extensions/claude-bridge/workspace/ extensions/claude-bridge/workspace/
COPY extensions/claude-bridge/webview/ extensions/claude-bridge/webview/
COPY extensions/claude-bridge/browser-client/src/ extensions/claude-bridge/browser-client/src/
COPY extensions/claude-bridge/server/src/shared/ extensions/claude-bridge/server/src/shared/
COPY extensions/claude-bridge/packages/ extensions/claude-bridge/packages/
COPY extensions/claude-bridge/server/src/ui/src/lib/escape-router.ts extensions/claude-bridge/server/src/ui/src/lib/escape-router.ts
COPY extensions/claude-bridge/server/src/ui/src/lib/terminal-console/ extensions/claude-bridge/server/src/ui/src/lib/terminal-console/
RUN npm --prefix extensions/claude-bridge/workspace run build \
    && npm --prefix extensions/claude-bridge/webview run build:browser \
    && npm --prefix extensions/claude-bridge/workspace prune --omit=dev --no-audit --no-fund

FROM node:26.15.0-bookworm-slim@sha256:4a5807762790d6e489c993634938788d597859e636be4c5219f4f3690119ba2f AS runtime
RUN apt-get update && apt-get install -y --no-install-recommends \
      bash ca-certificates curl git jq python3 tini \
    && curl --fail --silent --show-error --location \
      https://packages.microsoft.com/config/debian/12/packages-microsoft-prod.deb -o /tmp/microsoft.deb \
    && dpkg -i /tmp/microsoft.deb && rm /tmp/microsoft.deb \
    && apt-get update && apt-get install -y --no-install-recommends powershell \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --gid 10001 workspace \
    && useradd --uid 10001 --gid workspace --create-home --shell /bin/bash workspace \
    && mkdir -p /workspace /home/workspace/.local/state/bridge \
    && chown workspace:workspace /workspace /home/workspace/.local/state/bridge
COPY --from=search /build/target/release/kamin-search /usr/local/bin/kamin-search
ENV KAMIN_SEARCH_PATH=/usr/local/bin/kamin-search
COPY extensions/claude-bridge/workspace/install-ripgrep.sh /tmp/install-ripgrep.sh
RUN sh /tmp/install-ripgrep.sh && rm /tmp/install-ripgrep.sh
WORKDIR /opt/bridge/extensions/claude-bridge/workspace
COPY --from=build /opt/bridge/node_modules /opt/bridge/node_modules
COPY --from=build /opt/bridge/extensions/claude-bridge/workspace/node_modules ./node_modules
COPY --from=build /opt/bridge/extensions/claude-bridge/workspace/dist ./dist
COPY --from=build /opt/bridge/extensions/claude-bridge/workspace/package.json ./package.json
COPY --from=build /opt/bridge/extensions/claude-bridge/webview/dist/browser ../webview/dist/browser
COPY --chmod=755 extensions/claude-bridge/workspace/container-entrypoint.sh ./container-entrypoint.sh
COPY extensions/claude-bridge/workspace/container-healthcheck.mjs ./container-healthcheck.mjs
ARG SOURCE_REVISION=unspecified
# Podman can reuse a cached LABEL when only its build argument changed.
# Include the revision in a cheap RUN cache key after the expensive layers.
RUN test -n "$SOURCE_REVISION"
LABEL org.opencontainers.image.revision=$SOURCE_REVISION
USER workspace
ENV NODE_ENV=production HOME=/home/workspace WORKSPACE_ROOT=/workspace \
    WORKSPACE_STORAGE=/home/workspace/.local/state/bridge WORKSPACE_BIND=0.0.0.0 WORKSPACE_PORT=3460
VOLUME ["/workspace", "/home/workspace"]
EXPOSE 3460
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=3 \
    CMD ["node", "container-healthcheck.mjs"]
ENTRYPOINT ["/usr/bin/tini", "--", "./container-entrypoint.sh"]
