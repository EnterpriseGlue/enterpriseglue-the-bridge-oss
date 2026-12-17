#!/bin/sh
set -eu

# Prefer Alpine 3.24. If ARM64 lags, verify the three matching subpackages
# together before replacing the shell. Do not enable the edge repository.
[ "$(apk --print-arch)" = aarch64 ] || exit 0
if apk add --no-cache --simulate 'busybox>=1.37.0-r33' 'busybox-binsh>=1.37.0-r33' 'ssl_client>=1.37.0-r33' >/dev/null 2>&1; then
  exit 0
fi

dir=$(mktemp -d)
trap 'rm -f "$dir"/*.apk; rmdir "$dir"' EXIT
cd "$dir"
for package in busybox busybox-binsh ssl_client; do
  wget -q "https://dl-cdn.alpinelinux.org/alpine/edge/main/aarch64/$package-1.38.0-r9.apk"
done
sha256sum -c - <<'CHECKSUMS'
0cc012e62cdac73662d08eb6d8e5ef57cfb473266923ae0887dbc4346972408c  busybox-1.38.0-r9.apk
c2305cf84f26beaf9a7d75964a63ef8adfd5559646b611107fed6e52719107e8  busybox-binsh-1.38.0-r9.apk
ab436db5444e52f56f13c2349825a8a129403594ff819f6b772a07c31d02ffa5  ssl_client-1.38.0-r9.apk
CHECKSUMS
apk verify ./*.apk
apk add --no-cache ./*.apk
