#!/usr/bin/env bash
# Sourced by protected staging/promotion jobs. Explicit returns are intentional:
# Bash does not reliably inherit errexit inside command substitutions/functions.

candidate_source_revision() {
  [[ "${1:-}" =~ ^[0-9a-f]{40}$ ]] || { echo 'Invalid candidate source revision' >&2; return 1; }
}

candidate_resolve_optional() {
  local reference="$1" digest errors status
  errors="$(mktemp "${RUNNER_TEMP:?}/candidate-resolve.XXXXXX")" || return 1
  if digest="$(oras resolve "$reference" 2>"$errors")"; then
    rm -- "$errors" || return 1
    [[ "$digest" =~ ^sha256:[0-9a-f]{64}$ ]] || return 1
    printf '%s' "$digest"
  else
    status=$?
    # Only an explicit missing manifest permits creation. Authentication,
    # transport, and other registry failures must never authorize a push.
    if [[ "$(<"$errors")" == "Error response from registry: failed to resolve digest: $reference: not found" ]]; then
      rm -- "$errors" || return 1
      return 0
    fi
    cat "$errors" >&2
    rm -- "$errors" || return 1
    return "$status"
  fi
}

# Only retry an explicit missing manifest after a write. Unknown state never
# authorizes a second upload or tag operation.
candidate_wait_for_chart() {
  local reference="$1" delay found
  for delay in 0 1 2 4; do
    if [[ "$delay" != 0 ]]; then
      echo "Waiting ${delay}s for chart $reference to become visible" >&2
      sleep "$delay" || return 1
    fi
    found="$(candidate_resolve_optional "$reference")" || return 1
    if [[ -n "$found" ]]; then
      printf '%s' "$found"
      return 0
    fi
  done
  echo "Chart $reference is still missing after four reads" >&2
  return 1
}

candidate_compare_chart() {
  local archive="$1" repository="$2" digest="$3" retain="${4:-false}" layer pulled
  local version="${5:-}" manifest checksum
  [[ "$retain" == false || "$retain" == true ]] || return 1
  manifest="$(oras manifest fetch "$repository@$digest")" || return 1
  layer="$(jq -er '[.layers[] | select(.mediaType == "application/vnd.cncf.helm.chart.content.v1.tar+gzip") | .digest] | if length == 1 then .[0] else error("expected one chart layer") end' <<<"$manifest")" || return 1
  [[ "$layer" =~ ^sha256:[0-9a-f]{64}$ ]] || return 1
  # A failed fresh upload must match the exact bytes from this invocation.
  # Ordinary reuse still allows equivalent archives with different timestamps.
  if [[ -n "$version" ]]; then
    jq -e --arg name "${repository##*/}" --arg version "$version" '
      .config.mediaType == "application/vnd.cncf.helm.config.v1+json" and
      .annotations["org.opencontainers.image.title"] == $name and
      .annotations["org.opencontainers.image.version"] == $version and
      (.layers | length) == 1' <<<"$manifest" >/dev/null || return 1
    checksum="$(sha256sum < "$archive")" || return 1
    [[ "$layer" == "sha256:${checksum%% *}" ]] || return 1
  fi
  pulled="$(mktemp "${RUNNER_TEMP:?}/candidate-chart.XXXXXX")" || return 1
  oras blob fetch --output "$pulled" "$repository@$layer" || return 1
  node scripts/helm-chart-archive.mjs compare "$archive" "$pulled" >&2 || return 1
  if [[ "$retain" == true ]]; then
    # The signed bundle must retain these exact OCI bytes, not an equivalent
    # local repack with different timestamps on a later retry.
    cp -- "$pulled" "$archive" || return 1
  fi
  rm -- "$pulled" || return 1
}

candidate_recover_chart_tag() {
  local archive="$1" repository="$2" version="$3" expected="$4" found
  echo "Verifying interrupted Helm upload for $repository:$version at $expected" >&2
  found="$(candidate_wait_for_chart "$repository@$expected")" || return 1
  [[ "$found" == "$expected" ]] || return 1
  candidate_compare_chart "$archive" "$repository" "$expected" false "$version" || {
    echo "Cannot verify the exact uploaded chart for $repository:$version" >&2
    return 1
  }
  # The workflow serializes writers by source revision. Recheck the tag after
  # verification in case Helm's original tag has since become visible.
  found="$(candidate_resolve_optional "$repository:$version")" || return 1
  if [[ -z "$found" ]]; then
    echo "Restoring missing candidate chart tag $repository:$version" >&2
    oras tag "$repository@$expected" "$version" >&2 || return 1
  elif [[ "$found" != "$expected" ]]; then
    echo "Conflicting chart tag $repository:$version points to $found" >&2
    return 1
  fi
}

stage_chart() {
  local archive="$1" chart="$2" version="$3" repository public_repository existing expected digest output
  local missing_tag='^Error: failed to perform "Tag" on destination: (sha256:[0-9a-f]{64}): not found$'
  candidate_source_revision "${SOURCE_REF:-}" || return 1
  case "$chart" in
    enterpriseglue-host|enterpriseglue-plugin-runtime|enterpriseglue-plugin-installer-rbac|enterpriseglue-plugin-manager) ;;
    *) echo 'Unexpected candidate chart name' >&2; return 1 ;;
  esac
  [[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$ ]] || return 1
  repository="ghcr.io/enterpriseglue/release-candidates/charts/$SOURCE_REF/$chart"
  public_repository="ghcr.io/enterpriseglue/charts/$chart"
  echo "Staging Helm chart $chart:$version in $repository" >&2
  existing="$(candidate_resolve_optional "$repository:$version")" || return 1
  if [[ -n "$existing" ]]; then
    candidate_compare_chart "$archive" "$repository" "$existing" true || return 1
    digest="$existing"
  else
    expected="$(candidate_resolve_optional "$public_repository:$version")" || return 1
    if [[ -n "$expected" ]]; then
      # Preserve the public digest of an unchanged semantic version, including
      # its original archive metadata, rather than repacking a different digest.
      candidate_compare_chart "$archive" "$public_repository" "$expected" true || return 1
      oras cp -r "$public_repository@$expected" "$repository:$version" >&2 || return 1
    elif output="$(helm push "$archive" "oci://${repository%/*}" 2>&1)"; then
      printf '%s\n' "$output" >&2
    else
      printf '%s\n' "$output" >&2
      [[ "$output" =~ $missing_tag ]] || return 1
      expected="${BASH_REMATCH[1]}"
      candidate_recover_chart_tag "$archive" "$repository" "$version" "$expected" || return 1
    fi
    digest="$(candidate_wait_for_chart "$repository:$version")" || return 1
    if [[ -n "$expected" && "$digest" != "$expected" ]]; then
      echo "Expected $repository:$version at $expected, found $digest" >&2
      return 1
    fi
    candidate_compare_chart "$archive" "$repository" "$digest" true || return 1
  fi
  printf '%s@%s' "$repository" "$digest"
}

stage_image() {
  local tag="$1" dockerfile="$2" version="$3" digest
  candidate_source_revision "${SOURCE_REF:-}" || return 1
  case "$tag" in
    "ghcr.io/enterpriseglue/plugin-installer:$version-$SOURCE_REF"|"ghcr.io/enterpriseglue/plugin-manager:$version-$SOURCE_REF") ;;
    *) echo 'Unexpected candidate image reference' >&2; return 1 ;;
  esac
  digest="$(candidate_resolve_optional "$tag")" || return 1
  if [[ -z "$digest" ]]; then
    docker buildx build --pull --push --platform linux/amd64,linux/arm64 \
      --provenance=mode=max --sbom=true --file "$dockerfile" \
      --label "org.opencontainers.image.source=$GITHUB_SERVER_URL/$GITHUB_REPOSITORY" \
      --label "org.opencontainers.image.revision=$SOURCE_REF" \
      --label "org.opencontainers.image.version=$version" --tag "$tag" . >&2 || return 1
    digest="$(oras resolve "$tag")" || return 1
  fi
  [[ "$digest" =~ ^sha256:[0-9a-f]{64}$ ]] || return 1
  printf '%s@%s' "${tag%:*}" "$digest"
}

candidate_chart_subject() {
  local receipt="$1" key="$2" chart source_revision subject
  case "$key" in
    hostChart) chart=enterpriseglue-host ;;
    runtimeChart) chart=enterpriseglue-plugin-runtime ;;
    installerRbacChart) chart=enterpriseglue-plugin-installer-rbac ;;
    managerChart) chart=enterpriseglue-plugin-manager ;;
    *) echo 'Unexpected candidate chart key' >&2; return 1 ;;
  esac
  source_revision="$(jq -er '.sourceRevision' "$receipt")" || return 1
  candidate_source_revision "$source_revision" || return 1
  subject="$(jq -er --arg key "$key" '.subjects[$key].subject' "$receipt")" || return 1
  [[ "${subject%@*}" == "ghcr.io/enterpriseglue/release-candidates/charts/$source_revision/$chart" ]] || return 1
  [[ "${subject##*@}" =~ ^sha256:[0-9a-f]{64}$ ]] || return 1
  printf '%s' "$subject"
}
