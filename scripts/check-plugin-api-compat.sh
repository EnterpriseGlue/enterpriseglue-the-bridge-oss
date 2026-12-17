#!/usr/bin/env bash
set -euo pipefail

MODE="${1:-current}"
ROOT_DIR="$(git rev-parse --show-toplevel 2>/dev/null || pwd)"
cd "$ROOT_DIR"

PKG_JSON="packages/enterprise-plugin-api/package.json"
FRONTEND_DTS="packages/enterprise-plugin-api/src/frontend.d.ts"
BACKEND_DTS="packages/enterprise-plugin-api/src/backend.d.ts"
FIXTURE_TS="packages/enterprise-plugin-api/fixtures/current-plugin-fixture.ts"

fail=0

assert_file_exists() {
  local file="$1"
  if [[ ! -f "$file" ]]; then
    echo "❌ [plugin-api-compat] Missing required file: $file"
    fail=1
  fi
}

assert_contains() {
  local file="$1"
  local pattern="$2"
  local description="$3"
  if ! grep -q "$pattern" "$file"; then
    echo "❌ [plugin-api-compat] Missing ${description} in $file"
    fail=1
  fi
}

assert_file_exists "$PKG_JSON"
assert_file_exists "$FRONTEND_DTS"
assert_file_exists "$BACKEND_DTS"

if [[ "$MODE" != "current" && "$MODE" != "next" ]]; then
  echo "❌ [plugin-api-compat] Unsupported mode: $MODE (use current|next)"
  exit 1
fi

# Baseline contract checks used by both modes.
assert_contains "$FRONTEND_DTS" "componentOverrides" "frontend componentOverrides contract"
assert_contains "$FRONTEND_DTS" "featureOverrides" "frontend featureOverrides contract"
assert_contains "$FRONTEND_DTS" "routes" "frontend routes contract"
assert_contains "$FRONTEND_DTS" "tenantRoutes" "frontend tenantRoutes contract"
assert_contains "$BACKEND_DTS" "registerRoutes" "backend registerRoutes hook"
assert_contains "$BACKEND_DTS" "authzRoutes" "backend authz route manifest"
assert_contains "$BACKEND_DTS" "EnterpriseBackendAuthzContext" "backend authz helper context"
assert_contains "$BACKEND_DTS" "requireAction" "backend authz requireAction helper"
assert_contains "$BACKEND_DTS" "requireDeclaredAction" "backend authz manifest-derived route helper"
assert_contains "$BACKEND_DTS" "buildOpenApiAuthzMetadata" "backend authz OpenAPI metadata helper"
assert_contains "$BACKEND_DTS" "migrateEnterpriseDatabase" "backend migrateEnterpriseDatabase hook"
assert_contains "$BACKEND_DTS" "EnterpriseDatabaseContext" "portable TypeORM database context"
assert_contains "$BACKEND_DTS" "getNotificationTenantResolver" "backend notification tenant resolver hook"

if [[ "$MODE" == "current" ]]; then
  assert_contains "$PKG_JSON" '"private": false' "non-private plugin-api package"
  # The optional account entry contract extends the existing Carbon controls in 0.7.
  assert_contains "$FRONTEND_DTS" "readonly accountEntry?: AccountEntryV1" "optional account entry contract"
  assert_contains "$FRONTEND_DTS" "ProgressIndicator?:" "optional Carbon progress indicator"
  assert_contains "$FRONTEND_DTS" "ProgressStep?:" "optional Carbon progress step"
  # Keep this explicit: a future minor must update its compatibility evidence.
  if ! node ./scripts/check-plugin-api-version.mjs "$PKG_JSON" "0.8.0"; then
    fail=1
  fi

  # pnpm v9 doesn't support --dry-run; pack and clean up tarball instead
  if ! pnpm --dir packages/enterprise-plugin-api pack >/dev/null 2>&1; then
    echo "❌ [plugin-api-compat] plugin-api pnpm pack failed"
    fail=1
  fi
  rm -f packages/enterprise-plugin-api/*.tgz
fi

# Layer 1: Fixture compilation — compile typed fixture against contract types.
# If any contract type change breaks the consumer shape, tsc fails here.
assert_file_exists "$FIXTURE_TS"
assert_contains "$FIXTURE_TS" "frontendPluginFixture" "frontend compatibility fixture"
assert_contains "$FIXTURE_TS" "backendPluginFixture" "backend compatibility fixture"
assert_contains "$FIXTURE_TS" "backendContextFixture" "backend context fixture"

echo "▶ Compiling contract fixture with tsc…"
TSC="$ROOT_DIR/backend/node_modules/.bin/tsc"
if [[ ! -x "$TSC" ]]; then
  TSC="$(command -v tsc 2>/dev/null || echo "")"
fi
if [[ -z "$TSC" ]]; then
  echo "⚠ [plugin-api-compat] tsc not found — skipping fixture compilation (run pnpm install first)"
elif ! "$TSC" -p packages/enterprise-plugin-api/fixtures/tsconfig.json 2>&1; then
  echo "❌ [plugin-api-compat] Fixture compilation failed — contract types are incompatible with consumer fixture"
  fail=1
else
  echo "  ✓ Fixture compiles successfully"
fi

if [[ "$MODE" == "next" ]]; then
  # Additional next-mode checks can go here
  :
fi

if [[ "$fail" -ne 0 ]]; then
  exit 1
fi

echo "✅ [plugin-api-compat] Mode '$MODE' passed."
