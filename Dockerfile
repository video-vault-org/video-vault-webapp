FROM node:26.15.1-bookworm@sha256:46b1474ea201f33d5e7e48161021d9951de265d886ec0e638ebfb430ac3e84be AS build-base

FROM build-base AS build
WORKDIR /build
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --ignore-scripts --no-audit --no-fund && npm rebuild argon2 esbuild
COPY frontend/package.json frontend/package-lock.json ./frontend/
RUN --mount=type=cache,target=/root/.npm npm --prefix frontend ci --ignore-scripts --no-audit --no-fund && npm --prefix frontend rebuild esbuild
COPY tsconfig.json tsconfig.build.json ./
COPY lib ./lib
COPY frontend ./frontend
COPY scripts/build-frontend.mjs ./scripts/build-frontend.mjs
COPY img/default.* ./img/
RUN npm run build

# Native modules are installed for the target CPU and the same Debian/glibc as the runtime.
FROM build-base AS dependencies
WORKDIR /dependencies
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --omit=dev --ignore-scripts --no-audit --no-fund && npm rebuild argon2

FROM node:26.15.1-bookworm-slim@sha256:91800df00693b328158b9ed5ed77eb28d63afdba500fed37789eed57dc17e214 AS runtime
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    VIDEO_VAULT_PORT=3210 \
    STATIC_DIRECTORY=/opt/video-vault/public
WORKDIR /opt/video-vault
COPY package.json package-lock.json ./
COPY --from=dependencies /dependencies/node_modules ./node_modules
COPY --from=build /build/built ./built
COPY --from=build /build/public ./public
COPY img/default.* ./default-images/
COPY docker/entrypoint.sh /usr/local/bin/video-vault
COPY docker/healthcheck.mjs ./docker-healthcheck.mjs
RUN chmod 755 /usr/local/bin/video-vault && mkdir /data && chown node:node /data \
    && chmod -R a-w public \
    && node --input-type=module -e "await import('argon2'); await import('node:sqlite');"
USER node
WORKDIR /data
VOLUME ["/data"]
EXPOSE 3210
STOPSIGNAL SIGTERM
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 CMD ["node", "/opt/video-vault/docker-healthcheck.mjs"]
ENTRYPOINT ["/usr/local/bin/video-vault"]
CMD ["start"]
