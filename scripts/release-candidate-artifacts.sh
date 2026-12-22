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

# Only retry an explicit missing manifest after a write.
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
  # Before tagging, require the exact upload or retained source archive bytes.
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

candidate_verify_and_tag_chart() {
  local archive="$1" repository="$2" version="$3" expected="$4" found
  echo "Verifying chart $repository:$version at $expected" >&2
  found="$(candidate_wait_for_chart "$repository@$expected")" || return 1
  [[ "$found" == "$expected" ]] || return 1
  candidate_compare_chart "$archive" "$repository" "$expected" false "$version" || {
    echo "Cannot verify the exact uploaded chart for $repository:$version" >&2
    return 1
  }
  # Recheck after verification. Never replace a different version binding.
  found="$(candidate_resolve_optional "$repository:$version")" || return 1
  if [[ -z "$found" ]]; then
    echo "Assigning missing chart tag $repository:$version" >&2
    oras tag "$repository@$expected" "$version" >&2 || return 1
  elif [[ "$found" != "$expected" ]]; then
    echo "Conflicting chart tag $repository:$version points to $found" >&2
    return 1
  fi
}

# A recursive copy can fail after uploading the chart but before transferring
# signatures. Keep the root and all attached manifests bound to the source.
chart_manifest_digests() {
  local subject="$1" graph
  graph="$(oras discover --format json "$subject")" || return 1
  jq -ec --arg expected "${subject##*@}" '
    select(.digest == $expected) |
    [recurse(.referrers[])] |
    select(all(.[]; (.referrers | type) == "array" and
      (.digest | test("^sha256:[0-9a-f]{64}$")))) |
    map(.digest) | unique' <<<"$graph" || return 1
}

# Tag-based registries store all direct attachments in one OCI index. An
# incremental read/modify/write per attachment can lose an earlier entry if
# the registry still serves the previous index. Preserve the source snapshot.
chart_index_snapshot() {
  local source="$1" required="$2" tag="$3" file="$4" index checksum
  index="$(candidate_resolve_optional "${source%@*}:$tag")" || return 1
  [[ -n "$index" ]] || return 0
  oras manifest fetch "${source%@*}@$index" > "$file" || return 1
  checksum="$(sha256sum < "$file")" || return 1
  [[ "sha256:${checksum%% *}" == "$index" ]] || return 1
  jq -e --arg root "${source##*@}" --argjson graph "$required" '
    .schemaVersion == 2 and .mediaType == "application/vnd.oci.image.index.v1+json" and
    (.manifests | type == "array" and length > 0) and
    all(.manifests[]; .mediaType == "application/vnd.oci.image.manifest.v1+json" and
      .size > 0 and (.digest | test("^sha256:[a-f0-9]{64}$"))) and
    ([.manifests[].digest] | sort) == ($graph - [$root] | sort)
  ' "$file" >/dev/null || {
    echo "Chart index does not match the discovered attachments for $source" >&2
    return 1
  }
  printf '%s' "$index"
}

install_chart_index() {
  local source="$1" repository="$2" tag="$3" index="$4" file="$5"
  local root="${source##*@}" digest found checksum entries descriptor
  # The manifest bytes must already exist under their immutable destination
  # digests. A listing or the chart alone does not establish that.
  entries="$(jq -er '.manifests[].digest' "$file")" || return 1
  while read -r digest; do
    found="$(candidate_wait_for_chart "$repository@$digest")" || return 1
    [[ "$found" == "$digest" ]] || return 1
    oras manifest fetch "$repository@$digest" > "$file.child" || return 1
    checksum="$(sha256sum < "$file.child")" || return 1
    [[ "sha256:${checksum%% *}" == "$digest" ]] || return 1
    jq -e --arg root "$root" '.subject.digest == $root' "$file.child" >/dev/null || return 1
  done <<<"$entries"
  found="$(candidate_resolve_optional "${source%@*}:$tag")" || return 1
  [[ "$found" == "$index" ]] || { echo "Source chart index changed for $source" >&2; return 1; }
  found="$(candidate_resolve_optional "$repository:$tag")" || return 1
  if [[ -z "$found" ]]; then
    descriptor="$(oras manifest push --descriptor "$repository:$tag" "$file")" || return 1
    jq -e --arg index "$index" '.digest == $index' <<<"$descriptor" >/dev/null || return 1
  elif [[ "$found" != "$index" ]]; then
    echo "Refusing to overwrite a different chart index at $repository:$tag" >&2
    return 1
  fi
  found="$(candidate_wait_for_chart "$repository:$tag")" || return 1
  [[ "$found" == "$index" ]] || return 1
}

copy_chart_by_digest() {
  local source="$1" repository="$2" version="$3" archive="$4"
  local expected="${source##*@}" origin="${source%@*}" required observed error missing found delay
  local not_found='^Error response from registry: (sha256:[0-9a-f]{64}): not found$'
  local resumed=" " attempts=0 index index_file index_tag="sha256-${expected#sha256:}"
  local -a copy_args=(cp -r)
  [[ "$expected" =~ ^sha256:[a-f0-9]{64}$ && "${origin##*/}" == "${repository##*/}" ]] || return 1
  [[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$ ]] || return 1
  required="$(chart_manifest_digests "$source")" || return 1

  index_file="$(mktemp "${RUNNER_TEMP:?}/chart-index.XXXXXX")" || return 1
  index="$(chart_index_snapshot "$source" "$required" "$index_tag" "$index_file")" || return 1
  if [[ -n "$index" ]]; then
    # Suppress per-manifest fallback tag writes. Install the complete verified
    # index once after transfer. Native registries still index subject links.
    copy_args+=(--to-distribution-spec v1.1-referrers-api)
  fi

  # Copy without a tag. ORAS reads back each uploaded manifest immediately.
  # Only resume when the exact missing source digest becomes visible at the
  # destination. Each digest allows one resume, with a fixed overall bound.
  # FD 3 routes progress to the log while keeping stderr alone for matching.
  while true; do
    if error="$(oras "${copy_args[@]}" "$source" "$repository" 2>&1 >&3)"; then
      if [[ -n "$error" ]]; then printf '%s\n' "$error" >&2; fi
      break
    fi
    printf '%s\n' "$error" >&2
    [[ "$attempts" -lt 7 && "$error" =~ $not_found ]] || return 1
    missing="${BASH_REMATCH[1]}"
    [[ "$resumed" != *" $missing "* ]] || return 1
    jq -e --arg d "$missing" 'index($d) != null' <<<"$required" >/dev/null || return 1
    resumed+="$missing "
    attempts=$((attempts + 1))
    echo "Checking delayed manifest $repository@$missing before resuming the copy" >&2
    sleep 1 || return 1
    found="$(candidate_wait_for_chart "$repository@$missing")" || return 1
    [[ "$found" == "$missing" ]] || return 1
  done 3>&2

  if [[ -n "$index" ]]; then
    install_chart_index "$source" "$repository" "$index_tag" "$index" "$index_file" || return 1
  fi
  rm -f -- "$index_file" "$index_file.child" || return 1

  # A successful root lookup alone cannot prove recursive copy completion.
  for delay in 0 1 2 4; do
    if [[ "$delay" != 0 ]]; then sleep "$delay" || return 1; fi
    observed="$(chart_manifest_digests "$repository@$expected")" || return 1
    if jq -e --argjson required "$required" '($required - .) == []' <<<"$observed" >/dev/null; then
      candidate_verify_and_tag_chart "$archive" "$repository" "$version" "$expected" || return 1
      found="$(candidate_wait_for_chart "$repository:$version")" || return 1
      [[ "$found" == "$expected" ]] || return 1
      return 0
    fi
  done
  echo "Incomplete chart attachments at $repository@$expected" >&2
  return 1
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
      copy_chart_by_digest "$public_repository@$expected" "$repository" "$version" "$archive" || return 1
    elif output="$(helm push "$archive" "oci://${repository%/*}" 2>&1)"; then
      printf '%s\n' "$output" >&2
    else
      printf '%s\n' "$output" >&2
      [[ "$output" =~ $missing_tag ]] || return 1
      expected="${BASH_REMATCH[1]}"
      candidate_verify_and_tag_chart "$archive" "$repository" "$version" "$expected" || return 1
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
