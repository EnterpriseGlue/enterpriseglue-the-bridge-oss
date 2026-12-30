FROM --platform=$BUILDPLATFORM node:24.13.1-alpine3.23@sha256:4f696fbf39f383c1e486030ba6b289a5d9af541642fc78ab197e584a113b9c03 AS build

WORKDIR /workspace

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY patches patches
COPY packages/plugin-sdk/package.json packages/plugin-sdk/package.json
COPY packages/plugin-runtime/package.json packages/plugin-runtime/package.json
COPY packages/plugin-installer/package.json packages/plugin-installer/package.json
COPY packages/plugin-manager/package.json packages/plugin-manager/package.json

RUN --mount=type=cache,id=enterpriseglue-pnpm,target=/root/.local/share/pnpm/store \
  corepack enable \
  && corepack prepare pnpm@11.0.8 --activate \
  && pnpm install --frozen-lockfile \
      --filter @enterpriseglue/plugin-manager... \
      --ignore-scripts

COPY packages/plugin-sdk packages/plugin-sdk
COPY packages/plugin-runtime packages/plugin-runtime
COPY packages/plugin-installer packages/plugin-installer
COPY packages/plugin-manager packages/plugin-manager

RUN pnpm --filter @enterpriseglue/plugin-sdk build \
  && pnpm --filter @enterpriseglue/plugin-runtime build \
  && pnpm --filter @enterpriseglue/plugin-installer build \
  && pnpm --filter @enterpriseglue/plugin-manager build \
  && mkdir -p /packs /output \
  && pnpm --filter @enterpriseglue/plugin-sdk pack --pack-destination /packs \
  && pnpm --filter @enterpriseglue/plugin-runtime pack --pack-destination /packs \
  && pnpm --filter @enterpriseglue/plugin-installer pack --pack-destination /packs \
  && pnpm --filter @enterpriseglue/plugin-manager pack --pack-destination /packs \
  && test "$(find /packs -maxdepth 1 -name 'enterpriseglue-plugin-sdk-*.tgz' | wc -l)" -eq 1 \
  && test "$(find /packs -maxdepth 1 -name 'enterpriseglue-plugin-runtime-*.tgz' | wc -l)" -eq 1 \
  && test "$(find /packs -maxdepth 1 -name 'enterpriseglue-plugin-installer-*.tgz' | wc -l)" -eq 1 \
  && test "$(find /packs -maxdepth 1 -name 'enterpriseglue-plugin-manager-*.tgz' | wc -l)" -eq 1 \
  && npm install --prefix /output --omit=dev --omit=peer --legacy-peer-deps \
      /packs/enterpriseglue-plugin-sdk-*.tgz \
      /packs/enterpriseglue-plugin-runtime-*.tgz \
      /packs/enterpriseglue-plugin-installer-*.tgz \
      /packs/enterpriseglue-plugin-manager-*.tgz \
  && test -z "$(find /output -type f -name '*.node' -print -quit)"

FROM --platform=$BUILDPLATFORM golang:1.27.5-alpine3.24@sha256:73ccbb50bd7aee45389a12248d61e76f144a841429551fd6208201b535b09868 AS oras

ARG TARGETOS
ARG TARGETARCH
ENV GOTOOLCHAIN=local
RUN --mount=type=cache,id=enterpriseglue-plugin-toolchain-go-modules,target=/go/pkg/mod,sharing=locked \
  --mount=type=cache,id=enterpriseglue-plugin-toolchain-go-build,target=/root/.cache/go-build,sharing=locked \
  retry() { \
    attempt=1; \
    while ! "$@"; do \
      if [ "$attempt" -ge 3 ]; then return 1; fi; \
      attempt=$((attempt + 1)); \
      sleep $((attempt * 2)); \
    done; \
  } \
  && mkdir -p /oras-build /out \
  && cd /oras-build \
  && go mod init enterpriseglue.local/oras-build \
  && retry go get oras.land/oras/cmd/oras@v1.3.4 \
      golang.org/x/crypto@v0.60.0 \
      golang.org/x/net@v0.64.0 \
  && CGO_ENABLED=0 GOOS="$TARGETOS" GOARCH="$TARGETARCH" \
      go build -buildvcs=false -trimpath -o /out/oras oras.land/oras/cmd/oras \
  && test -x /out/oras \
  && go version -m /out/oras | grep -E 'golang.org/x/crypto[[:space:]]+v0\.60\.0'
RUN --mount=type=cache,id=enterpriseglue-plugin-toolchain-go-modules,target=/go/pkg/mod,sharing=locked \
  --mount=type=cache,id=enterpriseglue-plugin-toolchain-go-build,target=/root/.cache/go-build,sharing=locked \
  retry() { \
    attempt=1; \
    while ! "$@"; do \
      if [ "$attempt" -ge 3 ]; then return 1; fi; \
      attempt=$((attempt + 1)); \
      sleep $((attempt * 2)); \
    done; \
  } \
  && mkdir -p /cosign-build \
  && cd /cosign-build \
  && go mod init enterpriseglue.local/cosign-build \
  && retry go get github.com/sigstore/cosign/v3/cmd/cosign@v3.1.7 \
      github.com/go-chi/chi/v5@v5.5.0 \
      go.opentelemetry.io/otel/trace@v1.48.0 \
      github.com/go-jose/go-jose/v4@v4.1.9 \
      github.com/go-openapi/swag/yamlutils@v0.29.2 \
      github.com/klauspost/compress@v1.20.3 \
      golang.org/x/crypto@v0.61.0 \
      golang.org/x/net@v0.64.0 \
      google.golang.org/grpc@v1.85.0 \
      golang.org/x/mod@v0.44.0 \
      golang.org/x/text@v0.45.0 \
  && CGO_ENABLED=0 GOOS="$TARGETOS" GOARCH="$TARGETARCH" \
      go build -buildvcs=false -trimpath \
        -ldflags='-buildid= -X sigs.k8s.io/release-utils/version.gitVersion=v3.1.7-enterpriseglue.1 -X sigs.k8s.io/release-utils/version.gitCommit=b885999ed48e497e2d8992e9bb89a3b69eedf687 -X sigs.k8s.io/release-utils/version.gitTreeState=clean -X sigs.k8s.io/release-utils/version.buildDate=2026-12-17T14:05:43Z' \
        -o /out/cosign github.com/sigstore/cosign/v3/cmd/cosign \
  && go version -m /out/cosign > /tmp/cosign.modules \
  && grep -E 'github.com/go-chi/chi/v5[[:space:]]+v5\.5\.0([[:space:]]|$)' /tmp/cosign.modules \
  && grep -E 'go.opentelemetry.io/otel/trace[[:space:]]+v1\.48\.0([[:space:]]|$)' /tmp/cosign.modules \
  && ! grep -F 'golang.org/x/crypto/openpgp' /tmp/cosign.modules \
  && go version -m /out/cosign | grep -E 'github.com/go-jose/go-jose/v4[[:space:]]+v4\.1\.9([[:space:]]|$)' \
  && go version -m /out/cosign | grep -E 'golang.org/x/crypto[[:space:]]+v0\.61\.0' \
  && go version -m /out/cosign | grep -E 'golang.org/x/net[[:space:]]+v0\.64\.0' \
  && go version -m /out/cosign | grep -E 'golang.org/x/mod[[:space:]]+v0\.44\.0' \
  && go version -m /out/cosign | grep -E 'golang.org/x/text[[:space:]]+v0\.45\.0' \
  && go version -m /out/cosign | grep -E 'google.golang.org/grpc[[:space:]]+v1\.85\.0'
RUN go version -m /out/cosign | grep -E 'github.com/klauspost/compress[[:space:]]+v1\.20\.3([[:space:]]|$)' \
  && go version -m /out/cosign | grep -E 'github.com/go-openapi/swag/yamlutils[[:space:]]+v0\.29\.2([[:space:]]|$)'
RUN go version -m /out/oras | grep -E '^/out/oras: go1\.27\.5$' \
  && go version -m /out/cosign | grep -E '^/out/cosign: go1\.27\.5$'

FROM alpine:3.24@sha256:be2656061b536c1883c4034790e21d0a09c5aaaf51968b89368a3c0371ea2c9a

RUN --mount=type=bind,source=scripts/plugin-toolchain-sqlite.sh,target=/tmp/sqlite.sh \
    --mount=type=bind,source=scripts/plugin-toolchain-busybox.sh,target=/tmp/busybox.sh \
  apk upgrade --no-cache \
  && sh /tmp/busybox.sh \
  && sh /tmp/sqlite.sh \
  && apk add --no-cache 'busybox>=1.37.0-r33' 'busybox-binsh>=1.37.0-r33' 'ssl_client>=1.37.0-r33' \
    'brotli-libs>=1.2.1-r0' 'nodejs>=24.24.0-r0' 'sqlite-libs>=3.54.1-r1' ca-certificates docker-cli docker-cli-compose helm kubectl tini \
  && node -e "if (process.versions.node.split('.')[0] !== '24') process.exit(1)" \
  && addgroup -S -g 65532 pluginmanager \
  && adduser -S -D -H -u 65532 -G pluginmanager pluginmanager \
  && mkdir -p /usr/share/licenses/enterpriseglue-plugin-manager \
  && mkdir -p /var/lib/enterpriseglue/plugin-manager \
  && chown -R 65532:65532 /var/lib/enterpriseglue/plugin-manager

WORKDIR /opt/enterpriseglue/plugin-manager
COPY --from=build --chown=65532:65532 /output ./
COPY --from=oras /out/oras /usr/local/bin/oras
COPY --from=oras /out/cosign /usr/local/bin/cosign
COPY LICENSE /usr/share/licenses/enterpriseglue-plugin-manager/Apache-2.0.txt
COPY --from=oras /usr/local/go/LICENSE /usr/share/licenses/enterpriseglue-plugin-manager/Go-BSD-3-Clause.txt
COPY packages/plugin-manager/CONTAINER_THIRD_PARTY_NOTICES.md /usr/share/licenses/enterpriseglue-plugin-manager/CONTAINER_THIRD_PARTY_NOTICES.md

ENV NODE_ENV=production
USER 65532:65532
EXPOSE 8788
ENTRYPOINT ["/sbin/tini", "--", "node", "/opt/enterpriseglue/plugin-manager/node_modules/@enterpriseglue/plugin-manager/dist/cli.js", "serve"]
