#!/usr/bin/env bash
# Copy the actual reusable charts before building images. The GHCR side is
# read-only. Only a disposable, loopback-bound registry can receive writes.
set -euo pipefail
directory="${1:?Provide the chart plan directory}"
plan="$directory/plugin-toolchain-chart-plan.json"
jq -e --arg head "$(git rev-parse HEAD)" '
  .sourceRevision == $head and (.charts | length == 3) and
  ([.charts[].name] | sort) == ["enterpriseglue-plugin-installer-rbac","enterpriseglue-plugin-manager","enterpriseglue-plugin-runtime"]
' "$plan" >/dev/null

work="$(mktemp -d)"
export RUNNER_TEMP="$work"
container=''
cleanup() {
  if [[ -n "$container" ]]; then docker rm -f "$container" >/dev/null; fi
  rm -rf "$work"
}
trap cleanup EXIT
container="$(docker run --detach --publish 127.0.0.1::5000 \
  ghcr.io/project-zot/zot-minimal@sha256:892f2a5a63dd99bdf85320fee5448506119328a6d5e1a2d14d4db876be595236)"
registry="$(docker port "$container" 5000/tcp)"
[[ "$registry" =~ ^127\.0\.0\.1:[0-9]+$ ]]
for _ in {1..30}; do
  if curl -fs "http://$registry/v2/" >/dev/null; then break; fi
  sleep 1
done
curl -fsS "http://$registry/v2/" >/dev/null
source scripts/release-candidate-artifacts.sh

# Exercise the tag-based referrer lookup used by GHCR even when the local
# registry also supports the native referrers API.
oras() {
  case "$1 $2" in
    "cp "*)
      [[ "${!#}" == "$registry/"* ]] || return 1
      command oras "$@" --to-plain-http ;;
    "manifest push"|"tag "*)
      [[ "$*" == *" $registry/"* && "$*" != *"ghcr.io/"* ]] || return 1
      command oras "$@" --plain-http ;;
    "resolve "*|"manifest fetch"|"blob fetch"|"discover "*)
      if [[ "${!#}" == "$registry/"* ]]; then
        if [[ "$1" == discover ]]; then
          command oras "$@" --plain-http --distribution-spec v1.1-referrers-tag
        else
          command oras "$@" --plain-http
        fi
      else
        command oras "$@"
      fi ;;
    *) return 1 ;;
  esac
}

for chart in enterpriseglue-plugin-runtime enterpriseglue-plugin-installer-rbac enterpriseglue-plugin-manager; do
  row="$(jq -ec --arg chart "$chart" '.charts[] | select(.name == $chart)' "$plan")"
  version="$(jq -er .version <<<"$row")"
  [[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
  if [[ "$(jq -r .status <<<"$row")" == publish-new-version ]]; then
    echo "$chart $version is new. No published chart to transfer."
    continue
  fi
  digest="$(jq -er .publishedDigest <<<"$row")"
  [[ "$digest" =~ ^sha256:[0-9a-f]{64}$ ]]
  origin="ghcr.io/enterpriseglue/charts/$chart@$digest"
  target="$registry/preflight/$chart"
  copy_chart_by_digest "$origin" "$target" "$version" "$directory/published/$chart-$version.tgz"
  before="$(chart_manifest_digests "$origin")"
  after="$(chart_manifest_digests "$target@$digest")"
  [[ "$before" == "$after" ]]
  echo "$chart $version verified $(jq 'length - 1' <<<"$after") attachment(s) and the original chart digest."
done
