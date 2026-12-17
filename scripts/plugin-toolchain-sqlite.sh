#!/bin/sh
set -eu

# Prefer the patched Alpine 3.24 package. While aarch64 lags, allow only
# this signed, checksum-pinned SQLite library. Never enable the edge repository.
floor='sqlite-libs>=3.54.1-r1'
if [ "$(apk --print-arch)" = aarch64 ] && ! apk add --no-cache --simulate "$floor" >/dev/null 2>&1; then
  file=sqlite-libs-3.55.0-r0.apk
  digest=47956ca05a5c48405bfc65f12f7354ccc13e2eebc0410c350cc92ffc10fd1ba1
  dir=$(mktemp -d)
  trap 'rm -f "$dir/$file"; rmdir "$dir"' EXIT
  wget -q -O "$dir/$file" "https://dl-cdn.alpinelinux.org/alpine/edge/main/aarch64/$file"
  echo "$digest  $dir/$file" | sha256sum -c -
  apk verify "$dir/$file"
  apk add --no-cache "$dir/$file"
fi
