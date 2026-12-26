{{- define "enterpriseglue-host.name" -}}
{{- default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" }}
{{- end }}

{{- define "enterpriseglue-host.fullname" -}}
{{- printf "%s-%s" .Release.Name (include "enterpriseglue-host.name" .) | trunc 63 | trimSuffix "-" }}
{{- end }}

{{- define "enterpriseglue-host.labels" -}}
helm.sh/chart: {{ printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" }}
app.kubernetes.io/part-of: enterpriseglue
app.kubernetes.io/managed-by: {{ .Release.Service }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
{{- end }}

{{- define "enterpriseglue-host.selectorLabels" -}}
app.kubernetes.io/name: {{ include "enterpriseglue-host.name" .root }}
app.kubernetes.io/instance: {{ .root.Release.Name }}
app.kubernetes.io/component: {{ .component }}
{{- end }}

{{- define "enterpriseglue-host.backendImage" -}}
{{- $repository := required "images.backend.repository is required" .Values.images.backend.repository -}}
{{- $digest := required "images.backend.digest is required" .Values.images.backend.digest -}}
{{- if not (regexMatch "^sha256:[a-f0-9]{64}$" $digest) -}}
{{- fail "images.backend.digest must be a sha256 digest" -}}
{{- end -}}
{{ printf "%s@%s" $repository $digest }}
{{- end }}

{{- define "enterpriseglue-host.frontendImage" -}}
{{- $repository := required "images.frontend.repository is required" .Values.images.frontend.repository -}}
{{- $digest := required "images.frontend.digest is required" .Values.images.frontend.digest -}}
{{- if not (regexMatch "^sha256:[a-f0-9]{64}$" $digest) -}}
{{- fail "images.frontend.digest must be a sha256 digest" -}}
{{- end -}}
{{ printf "%s@%s" $repository $digest }}
{{- end }}

{{- define "enterpriseglue-host.managedShardBootstrapManifest" -}}
{{- $bytes := required "files/managed-shard-bootstrap-manifest.json is required" (.Files.Get "files/managed-shard-bootstrap-manifest.json") -}}
{{- $manifest := mustFromJson $bytes -}}
{{- if or (ne $manifest.schemaVersion "enterpriseglue-managed-shard-bootstrap/v1") (ne $manifest.id "postgres-v0.24.2-exact-0130/v1") $manifest.enabledByDefault -}}
{{- fail "managed-shard bootstrap manifest identity or default-off boundary is invalid" -}}
{{- end -}}
{{- if or (ne $manifest.target.databaseType "postgres") (ne $manifest.target.tenancyMode "pooled") (ne $manifest.target.executionTenancyMode "single") -}}
{{- fail "managed-shard bootstrap manifest target is invalid" -}}
{{- end -}}
{{- if or (ne $manifest.predecessor.releaseTag "v0.24.2") (ne $manifest.predecessor.postgresPolicyProfile "legacy-tenant-context/v1") (ne (int $manifest.predecessor.migrationInventory.through) 1700000000130) (ne (int $manifest.predecessor.migrationInventory.count) 132) -}}
{{- fail "managed-shard bootstrap predecessor is not exact legacy 0130" -}}
{{- end -}}
{{- if or (ne $manifest.execution.mode "one-shot-signed-typeorm-schema-plan/v1") (ne $manifest.execution.synchronize "forbidden") (ne $manifest.execution.transaction "all") -}}
{{- fail "managed-shard bootstrap execution contract is invalid" -}}
{{- end -}}
{{- if or (ne (len $manifest.execution.acceptedStartingStates) 2) (ne (index $manifest.execution.acceptedStartingStates 0) "pristine-schema") (ne (index $manifest.execution.acceptedStartingStates 1) "exact-bootstrap-0130") -}}
{{- fail "managed-shard bootstrap starting-state contract is invalid" -}}
{{- end -}}
{{- toJson $manifest -}}
{{- end }}

{{- define "enterpriseglue-host.managedShardBootstrapImage" -}}
{{- $repository := required "database.managedShardBootstrap.image.repository is required when enabled" .Values.database.managedShardBootstrap.image.repository -}}
{{- $digest := required "database.managedShardBootstrap.image.digest is required when enabled" .Values.database.managedShardBootstrap.image.digest -}}
{{- if ne $repository "ghcr.io/enterpriseglue/enterpriseglue-managed-shard-bootstrap" -}}
{{- fail "database.managedShardBootstrap.image.repository must be the signed EnterpriseGlue bootstrap repository" -}}
{{- end -}}
{{- if not (regexMatch "^sha256:[a-f0-9]{64}$" $digest) -}}
{{- fail "database.managedShardBootstrap.image.digest must be a sha256 digest" -}}
{{- end -}}
{{ printf "%s@%s" $repository $digest }}
{{- end }}

{{- define "enterpriseglue-host.managedShardBootstrapValidate" -}}
{{- if .Values.database.managedShardBootstrap.enabled -}}
{{- if ne (include "enterpriseglue-host.schemaEpochTarget" . | trim) "true" -}}
{{- fail "database.managedShardBootstrap requires the explicit postgres/pooled database profile" -}}
{{- end -}}
{{- $manifest := include "enterpriseglue-host.managedShardBootstrapManifest" . | fromJson -}}
{{- $bridge := include "enterpriseglue-host.schemaEpochManifest" . | fromJson -}}
{{- if or (ne (int $manifest.predecessor.migrationInventory.through) (int $bridge.roles.ownerMigration.from.through)) (ne (int $manifest.predecessor.migrationInventory.count) (int $bridge.roles.ownerMigration.from.count)) (ne $manifest.predecessor.migrationInventory.sha256 $bridge.roles.ownerMigration.from.sha256) (ne $manifest.predecessor.postgresPolicyProfile $bridge.roles.ownerMigration.from.postgresPolicyProfile) -}}
{{- fail "managed-shard bootstrap output must equal the bridge's exact owner predecessor" -}}
{{- end -}}
{{- $image := include "enterpriseglue-host.managedShardBootstrapImage" . -}}
{{- $shardId := required "database.managedShardBootstrap.shardId is required when enabled" .Values.database.managedShardBootstrap.shardId -}}
{{- if not (regexMatch "^[a-z0-9][a-z0-9-]{0,62}$" $shardId) -}}
{{- fail "database.managedShardBootstrap.shardId must be a stable lowercase shard identity" -}}
{{- end -}}
{{- $runtimeRole := required "database.migration.runtimeRole is required for managed-shard bootstrap" .Values.database.migration.runtimeRole -}}
{{- $seedSecret := required "database.managedShardBootstrap.seedSecretName is required when enabled" .Values.database.managedShardBootstrap.seedSecretName -}}
{{- if or (eq $seedSecret .Values.database.applicationSecretName) (eq $seedSecret .Values.database.migrationSecretName) (eq $seedSecret .Values.database.preflightSecretName) -}}
{{- fail "managed-shard bootstrap seed Secret must be distinct from application, migration and preflight database Secrets" -}}
{{- end -}}
{{- $bootstrapServiceAccount := include "enterpriseglue-host.serviceAccountName" (dict "root" . "component" "bootstrap") | trim -}}
{{- $migrationServiceAccount := include "enterpriseglue-host.serviceAccountName" (dict "root" . "component" "migration") | trim -}}
{{- $preflightServiceAccount := include "enterpriseglue-host.serviceAccountName" (dict "root" . "component" "preflight") | trim -}}
{{- if or (eq $bootstrapServiceAccount $migrationServiceAccount) (eq $bootstrapServiceAccount $preflightServiceAccount) -}}
{{- fail "managed-shard bootstrap requires a distinct bootstrap ServiceAccount" -}}
{{- end -}}
{{- end -}}
{{- end }}

{{- define "enterpriseglue-host.releaseEffectCohortValidate" -}}
{{- if .Values.database.releaseEffectCohort.enabled -}}
{{- if or (ne .Values.database.profile.databaseType "postgres") (ne .Values.database.profile.tenancyMode "pooled") -}}
{{- fail "database.releaseEffectCohort requires the explicit postgres/pooled database profile" -}}
{{- end -}}
{{- if eq .Values.database.applicationSecretName .Values.database.migrationSecretName -}}
{{- fail "database.releaseEffectCohort requires distinct application and migration Secrets" -}}
{{- end -}}
{{- $cohortServiceAccount := include "enterpriseglue-host.serviceAccountName" (dict "root" . "component" "cohort") | trim -}}
{{- $migrationServiceAccount := include "enterpriseglue-host.serviceAccountName" (dict "root" . "component" "migration") | trim -}}
{{- if eq $cohortServiceAccount $migrationServiceAccount -}}
{{- fail "database.releaseEffectCohort requires distinct cohort and migration ServiceAccounts" -}}
{{- end -}}
{{- $manifest := include "enterpriseglue-host.schemaEpochManifest" . | fromJson -}}
{{- $releaseId := required "database.releaseEffectCohort.releaseId is required" .Values.database.releaseEffectCohort.releaseId -}}
{{- if not (regexMatch "^sha256:[a-f0-9]{64}$" $releaseId) -}}
{{- fail "database.releaseEffectCohort.releaseId must be the digest of the verified signed candidate receipt" -}}
{{- end -}}
{{- if lt (int64 .Values.database.releaseEffectCohort.cohortEpoch) 1 -}}
{{- fail "database.releaseEffectCohort.cohortEpoch must be positive" -}}
{{- end -}}
{{- if ne .Values.database.releaseEffectCohort.inventoryVersion $manifest.releaseEffectInventory.version -}}
{{- fail "database.releaseEffectCohort.inventoryVersion must equal the signed release receipt" -}}
{{- end -}}
{{- if ne .Values.database.releaseEffectCohort.inventorySha256 $manifest.releaseEffectInventory.sha256 -}}
{{- fail "database.releaseEffectCohort.inventorySha256 must equal the signed release receipt" -}}
{{- end -}}
{{- range $annotation := list "enterpriseglue.io/release-effect-release-id" "enterpriseglue.io/release-effect-cohort-epoch" "enterpriseglue.io/release-effect-inventory-version" "enterpriseglue.io/release-effect-inventory-sha256" -}}
{{- if hasKey $.Values.podAnnotations $annotation -}}
{{- fail "release-effect rollout annotations cannot be overridden through podAnnotations" -}}
{{- end -}}
{{- end -}}
{{- end -}}
{{- end }}

{{- define "enterpriseglue-host.releaseEffectCohortAnnotations" -}}
{{- if .Values.database.releaseEffectCohort.enabled }}
enterpriseglue.io/release-effect-release-id: {{ .Values.database.releaseEffectCohort.releaseId | quote }}
enterpriseglue.io/release-effect-cohort-epoch: {{ .Values.database.releaseEffectCohort.cohortEpoch | quote }}
enterpriseglue.io/release-effect-inventory-version: {{ .Values.database.releaseEffectCohort.inventoryVersion | quote }}
enterpriseglue.io/release-effect-inventory-sha256: {{ .Values.database.releaseEffectCohort.inventorySha256 | quote }}
{{- end }}
{{- end }}

{{- define "enterpriseglue-host.releaseEffectCohortEnvironment" -}}
{{- if .Values.database.releaseEffectCohort.enabled }}
- name: EG_TENANT_PLACEMENT_RELEASE_ID
  value: {{ .Values.database.releaseEffectCohort.releaseId | quote }}
- name: EG_TENANT_RELEASE_EFFECT_COHORT_EPOCH
  value: {{ .Values.database.releaseEffectCohort.cohortEpoch | quote }}
- name: EG_RELEASE_EFFECT_EXPECTED_INVENTORY_VERSION
  value: {{ .Values.database.releaseEffectCohort.inventoryVersion | quote }}
- name: EG_RELEASE_EFFECT_EXPECTED_INVENTORY_SHA256
  value: {{ .Values.database.releaseEffectCohort.inventorySha256 | quote }}
{{- end }}
{{- end }}

{{- define "enterpriseglue-host.schemaEpochManifest" -}}
{{- $manifestBytes := required "files/schema-epoch-manifest.json is required" (.Files.Get "files/schema-epoch-manifest.json") -}}
{{- $manifest := mustFromJson $manifestBytes -}}
{{- if ne $manifest.schemaVersion "enterpriseglue-schema-epoch/v8" -}}
{{- fail "unsupported schema-epoch manifest version" -}}
{{- end -}}
{{- if ne $manifest.id "postgres-release-effect-journal-v8" -}}
{{- fail "unsupported schema-epoch manifest identity" -}}
{{- end -}}
{{- if ne $manifest.roles.applicationStartup.mode "verify-only" -}}
{{- fail "compatibility bridge application startup must be verify-only" -}}
{{- end -}}
{{- if ne $manifest.roles.preflight.mode "verify-runtime-grant" -}}
{{- fail "compatibility bridge preflight must verify the runtime grant" -}}
{{- end -}}
{{- if ne $manifest.roles.ownerMigration.mode "apply-through-executable" -}}
{{- fail "compatibility bridge owner migration must use bounded apply" -}}
{{- end -}}
{{- if or (ne $manifest.roles.ownerMigration.from.postgresPolicyProfile "dual-context-compatibility/v1") (ne (int $manifest.roles.ownerMigration.from.through) 1700000000131) -}}
{{- fail "Cloud passkey owner source must use the exact 0131 dual-context policy" -}}
{{- end -}}
{{- if or (ne $manifest.roles.ownerMigration.intermediate.postgresPolicyProfile "explicit-context/v1") (ne (int $manifest.roles.ownerMigration.intermediate.through) 1700000000132) (ne $manifest.roles.ownerMigration.intermediate.name "EnforceExplicitPostgresContext1700000000132") (ne (int $manifest.roles.ownerMigration.intermediate.timestamp) 1700000000132) -}}
{{- fail "Cloud passkey owner intermediate must use the exact 0132 explicit-context policy and migration" -}}
{{- end -}}
{{- if or (ne $manifest.upgradeContract.minimumDatabaseEpoch.postgresPolicyProfile "dual-context-compatibility/v1") (ne (int $manifest.upgradeContract.minimumDatabaseEpoch.through) 1700000000131) -}}
{{- fail "Cloud passkey minimum epoch must use the exact 0131 dual-context policy" -}}
{{- end -}}
{{- if or (ne (int $manifest.roles.ownerMigration.through) 1700000000139) (ne (int $manifest.executableMigrationInventory.through) 1700000000139) -}}
{{- fail "Owner migration ceiling must equal the 0139 executable inventory" -}}
{{- end -}}
{{- if ne (len $manifest.acceptedDatabaseEpochs) 8 -}}
{{- fail "compatibility bridge must declare exactly eight accepted database epochs" -}}
{{- end -}}
{{- $preEpoch := index $manifest.acceptedDatabaseEpochs 0 -}}
{{- $postEpoch := index $manifest.acceptedDatabaseEpochs 1 -}}
{{- $futureEpoch := index $manifest.acceptedDatabaseEpochs 2 -}}
{{- if or (ne $preEpoch.id "pre-enforcement") (ne $preEpoch.postgresPolicyProfile "dual-context-compatibility/v1") (ne (int $preEpoch.through) 1700000000131) -}}
{{- fail "compatibility bridge pre-enforcement epoch must use the exact dual-context policy" -}}
{{- end -}}
{{- if or (ne $postEpoch.id "post-enforcement") (ne $postEpoch.postgresPolicyProfile "explicit-context/v1") (ne (int $postEpoch.through) 1700000000132) -}}
{{- fail "compatibility bridge post-enforcement epoch must use the exact explicit-context policy" -}}
{{- end -}}
{{- if or (ne $manifest.roles.ownerMigration.from.sha256 $preEpoch.sha256) (ne (int $manifest.roles.ownerMigration.from.count) (int $preEpoch.count)) (ne $manifest.upgradeContract.minimumDatabaseEpoch.sha256 $preEpoch.sha256) -}}
{{- fail "Cloud passkey owner source must equal the signed 0131 ledger" -}}
{{- end -}}
{{- if or (ne $manifest.roles.ownerMigration.intermediate.sha256 $postEpoch.sha256) (ne (int $manifest.roles.ownerMigration.intermediate.count) (int $postEpoch.count)) -}}
{{- fail "Cloud passkey owner intermediate must equal the signed 0132 ledger" -}}
{{- end -}}
{{- if or (ne $futureEpoch.id "cloud-email-passkeys") (ne $futureEpoch.postgresPolicyProfile "explicit-context/v1") (ne (int $futureEpoch.through) 1700000000133) (ne $futureEpoch.sha256 "fda1b411123ad655519308b8842178ce96d4e997bb8a7bd5f52648cf16875e9d") -}}
{{- fail "compatibility bridge future epoch must use the exact explicit-context policy" -}}
{{- end -}}
{{- $ssoEpoch := index $manifest.acceptedDatabaseEpochs 3 -}}
{{- if or (ne $ssoEpoch.id "tenant-sso-connections") (ne (int $ssoEpoch.through) 1700000000134) (ne $ssoEpoch.postgresPolicyProfile "explicit-context/v1") (ne $ssoEpoch.sha256 "3ff5b5798ef9942c4d30998c5496b7c03e5c55fbe3a201228a7681bcce1c18d5") -}}
{{- fail "SSO connection epoch must equal the signed 0134 inventory" -}}
{{- end -}}
{{- $platformGroupsEpoch := index $manifest.acceptedDatabaseEpochs 4 -}}
{{- if or (ne $platformGroupsEpoch.id "platform-group-ownership") (ne (int $platformGroupsEpoch.through) 1700000000135) (ne (int $platformGroupsEpoch.count) 137) (ne $platformGroupsEpoch.postgresPolicyProfile "explicit-context/v1") (ne $platformGroupsEpoch.sha256 "db7b67dfb5c2a27c0cc13ab4b1b55691ded3a7db8ff1d0101d7340b585bca61c") -}}
{{- fail "Platform group ownership epoch must equal the signed 0135 inventory" -}}
{{- end -}}
{{- $membershipEpoch := index $manifest.acceptedDatabaseEpochs 5 -}}
{{- if or (ne $membershipEpoch.id "domain-membership") (ne (int $membershipEpoch.through) 1700000000136) (ne (int $membershipEpoch.count) 138) (ne $membershipEpoch.postgresPolicyProfile "explicit-context/v1") (ne $membershipEpoch.sha256 "96a9a64fe867eea788134b30539fe1171c119a78938e2f7d5cb2d909fdbbfd90") -}}
{{- fail "Domain membership epoch must equal the signed 0136 inventory" -}}
{{- end -}}
{{- $connectionEpoch := index $manifest.acceptedDatabaseEpochs 6 -}}
{{- if or (ne $connectionEpoch.id "engine-connection-policy") (ne (int $connectionEpoch.through) 1700000000138) (ne (int $connectionEpoch.count) 139) (ne $connectionEpoch.postgresPolicyProfile "explicit-context/v1") (ne $connectionEpoch.sha256 "e886ccae4abadc09333c681208044b49ea6473fb9ab3c841e038504d1481cfb5") -}}
{{- fail "Engine connection policy epoch must equal the signed 0138 inventory" -}}
{{- end -}}
{{- $journalEpoch := index $manifest.acceptedDatabaseEpochs 7 -}}
{{- if or (ne $journalEpoch.id "release-effect-journal") (ne (int $journalEpoch.through) 1700000000139) (ne (int $journalEpoch.count) 140) (ne $journalEpoch.postgresPolicyProfile "explicit-context/v1") (ne $journalEpoch.sha256 "4af0dc3ddc72616fb79e49f95161d172e08c83ac49152fc6131e899c3ba79502") -}}
{{- fail "Release journal requires the signed 0139 inventory" -}}
{{- end -}}
{{- if or (ne $manifest.executableMigrationInventory.sha256 $journalEpoch.sha256) (ne (int $manifest.executableMigrationInventory.count) (int $journalEpoch.count)) -}}
{{- fail "Release journal executable inventory must equal the signed 0139 ledger" -}}
{{- end -}}
{{- if or (ne $manifest.plannedMigration.name "AddCloudEmailPasskeys1700000000133") (ne (int $manifest.plannedMigration.timestamp) 1700000000133) -}}
{{- fail "compatibility bridge must bind the exact planned migration identity" -}}
{{- end -}}
{{- if ne $manifest.executableImplementationInventory.purpose "owner-transition-1700000000131-to-1700000000139-release-effect-journal/v1" -}}
{{- fail "compatibility bridge implementation purpose is unsupported" -}}
{{- end -}}
{{- if ne $manifest.roles.ownerMigration.runtimeGrant "configured-role-release-effects-and-identity/v2" -}}
{{- fail "Cloud passkey runtime grant identity is unsupported" -}}
{{- end -}}
{{- if ne $manifest.releaseEffectInventory.version "release-effect-inventory.enterpriseglue.io/v1" -}}
{{- fail "compatibility bridge release-effect inventory version is unsupported" -}}
{{- end -}}
{{- if not (regexMatch "^[a-f0-9]{64}$" $manifest.releaseEffectInventory.sha256) -}}
{{- fail "compatibility bridge release-effect inventory must be an exact SHA-256" -}}
{{- end -}}
{{- toJson $manifest -}}
{{- end }}

{{- define "enterpriseglue-host.schemaEpochTarget" -}}
{{- $databaseType := .Values.database.profile.databaseType | default "" -}}
{{- $tenancyMode := .Values.database.profile.tenancyMode | default "" -}}
{{- if ne (empty $databaseType) (empty $tenancyMode) -}}
{{- fail "database.profile.databaseType and database.profile.tenancyMode must be set together" -}}
{{- end -}}
{{- if and (eq $databaseType "postgres") (eq $tenancyMode "pooled") -}}true{{- else -}}false{{- end -}}
{{- end }}

{{- define "enterpriseglue-host.schemaEpochStartupMode" -}}
{{- if eq (include "enterpriseglue-host.schemaEpochTarget" . | trim) "true" -}}
{{- include "enterpriseglue-host.schemaEpochManifest" . | fromJson | dig "roles" "applicationStartup" "mode" "" | trimSuffix "-only" -}}
{{- else -}}
{{- ternary "verify" "apply" .Values.database.migration.enabled -}}
{{- end -}}
{{- end }}

{{- define "enterpriseglue-host.schemaEpochOwnerMode" -}}
{{- if eq (include "enterpriseglue-host.schemaEpochTarget" . | trim) "true" -}}
{{- $applicationSecret := required "database.applicationSecretName is required for the pooled PostgreSQL schema-epoch bridge" .Values.database.applicationSecretName -}}
{{- $migrationSecret := required "database.migrationSecretName is required for the pooled PostgreSQL schema-epoch bridge" .Values.database.migrationSecretName -}}
{{- $preflightSecret := required "database.preflightSecretName is required for pooled PostgreSQL schema-epoch preflight" .Values.database.preflightSecretName -}}
{{- $runtimeRole := required "database.migration.runtimeRole is required for pooled PostgreSQL schema-epoch preflight" .Values.database.migration.runtimeRole -}}
{{- if or (eq $applicationSecret $migrationSecret) (eq $applicationSecret $preflightSecret) (eq $migrationSecret $preflightSecret) -}}
{{- fail "pooled PostgreSQL schema-epoch bridge requires pairwise-distinct application, migration, and preflight Secrets" -}}
{{- end -}}
{{- $migrationServiceAccount := include "enterpriseglue-host.serviceAccountName" (dict "root" . "component" "migration") | trim -}}
{{- $preflightServiceAccount := include "enterpriseglue-host.serviceAccountName" (dict "root" . "component" "preflight") | trim -}}
{{- if eq $migrationServiceAccount $preflightServiceAccount -}}
{{- fail "pooled PostgreSQL schema-epoch bridge requires distinct migration and preflight ServiceAccounts" -}}
{{- end -}}
{{- if .Values.database.releaseEffectCohort.enabled -}}
{{- $cohortServiceAccount := include "enterpriseglue-host.serviceAccountName" (dict "root" . "component" "cohort") | trim -}}
{{- if or (eq $cohortServiceAccount $migrationServiceAccount) (eq $cohortServiceAccount $preflightServiceAccount) -}}
{{- fail "pooled PostgreSQL schema-epoch bridge requires pairwise-distinct migration, preflight, and cohort ServiceAccounts" -}}
{{- end -}}
{{- end -}}
{{- include "enterpriseglue-host.schemaEpochManifest" . | fromJson | dig "roles" "ownerMigration" "mode" "" -}}
{{- else -}}
{{- ternary "legacy-apply" "disabled" .Values.database.migration.enabled -}}
{{- end -}}
{{- end }}

{{- define "enterpriseglue-host.serviceAccountName" -}}
{{- $root := .root -}}
{{- $component := .component -}}
{{- $settings := index $root.Values.serviceAccounts $component -}}
{{- default (printf "%s-%s" (include "enterpriseglue-host.fullname" $root) $component) $settings.name -}}
{{- end }}

{{- define "enterpriseglue-host.podSecurityContext" -}}
runAsNonRoot: true
seccompProfile:
  type: RuntimeDefault
{{- if eq .Values.platform "kubernetes" }}
runAsUser: 65532
runAsGroup: 65532
fsGroup: 65532
{{- end }}
{{- end }}

{{- define "enterpriseglue-host.containerSecurityContext" -}}
allowPrivilegeEscalation: false
capabilities:
  drop: ["ALL"]
readOnlyRootFilesystem: true
runAsNonRoot: true
{{- end }}

{{- define "enterpriseglue-host.topologySpread" -}}
{{- if .root.Values.topologySpread.enabled }}
topologySpreadConstraints:
  - maxSkew: 1
    topologyKey: {{ .root.Values.topologySpread.topologyKey }}
    whenUnsatisfiable: ScheduleAnyway
    labelSelector:
      matchLabels:
        {{- include "enterpriseglue-host.selectorLabels" (dict "root" .root "component" .component) | nindent 8 }}
{{- end }}
{{- end }}

{{- define "enterpriseglue-host.commonPodSpec" -}}
{{- $settings := index .root.Values.serviceAccounts (ternary "api" .component (eq .component "frontend")) -}}
automountServiceAccountToken: {{ ternary false $settings.automountServiceAccountToken (or (eq .component "frontend") (eq .component "cohort")) }}
securityContext:
  {{- include "enterpriseglue-host.podSecurityContext" .root | nindent 2 }}
{{- with .root.Values.imagePullSecrets }}
imagePullSecrets:
  {{- toYaml . | nindent 2 }}
{{- end }}
{{- with .root.Values.nodeSelector }}
nodeSelector:
  {{- toYaml . | nindent 2 }}
{{- end }}
{{- with .root.Values.affinity }}
affinity:
  {{- toYaml . | nindent 2 }}
{{- end }}
{{- with .root.Values.tolerations }}
tolerations:
  {{- toYaml . | nindent 2 }}
{{- end }}
{{- end }}

{{- define "enterpriseglue-host.connectionProxy" -}}
{{- if .root.Values.database.connectionProxy.enabled }}
{{- $image := required "database.connectionProxy.image is required when enabled" .root.Values.database.connectionProxy.image -}}
{{- if not (regexMatch "@sha256:[a-f0-9]{64}$" $image) -}}
{{- fail "database.connectionProxy.image must be an immutable OCI digest reference" -}}
{{- end }}
- name: database-connection-proxy
  image: {{ $image | quote }}
  imagePullPolicy: IfNotPresent
  {{- if .nativeSidecar }}
  restartPolicy: Always
  {{- end }}
  args:
    {{- toYaml .root.Values.database.connectionProxy.args | nindent 4 }}
  ports:
    - name: db-proxy
      containerPort: {{ .root.Values.database.connectionProxy.port }}
      protocol: TCP
  securityContext:
    {{- include "enterpriseglue-host.containerSecurityContext" .root | nindent 4 }}
  resources:
    {{- toYaml .root.Values.database.connectionProxy.resources | nindent 4 }}
  startupProbe:
    tcpSocket: { port: db-proxy }
    failureThreshold: 30
    periodSeconds: 2
{{- end }}
{{- end }}

{{- define "enterpriseglue-host.oracleNativeEnvironment" -}}
{{- if .Values.database.oracleNativeEncryption.enabled }}
{{- if or (ne .Values.database.profile.databaseType "oracle") (ne .Values.database.profile.tenancyMode "single") }}
{{- fail "Oracle NNE requires database.profile.databaseType=oracle and tenancyMode=single" }}
{{- end }}
{{- if or .Values.database.managedShardBootstrap.enabled .Values.database.releaseEffectCohort.enabled }}
{{- fail "Oracle NNE cannot be combined with managed PostgreSQL bootstrap/cohort hooks" }}
{{- end }}
- name: ORACLE_NETWORK_ENCRYPTION
  value: native-aes256-required
- name: ORACLE_NET_CONFIG_DIR
  value: /etc/enterpriseglue/oracle
{{- end }}
{{- end }}

{{- define "enterpriseglue-host.oracleNativeMount" -}}
{{- if .Values.database.oracleNativeEncryption.enabled }}
- name: oracle-net
  mountPath: /etc/enterpriseglue/oracle
  readOnly: true
{{- end }}
{{- end }}

{{- define "enterpriseglue-host.oracleNativeVolume" -}}
{{- if .Values.database.oracleNativeEncryption.enabled }}
- name: oracle-net
  configMap:
    name: {{ required "database.oracleNativeEncryption.configMapName is required" .Values.database.oracleNativeEncryption.configMapName | quote }}
{{- end }}
{{- end }}
