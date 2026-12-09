/**
 * Entity text columns that hold unbounded documents (BPMN/DMN XML, engine
 * responses, JSON documents, free text and error output) and therefore must be
 * stored as CLOB on Oracle instead of the default VARCHAR2(4000 BYTE).
 *
 * Keys are entity class names; values are entity property names. The Oracle
 * adapter maps these columns to CLOB for fresh schemas, and the Oracle-only
 * migration WidenOracleLargeTextColumns1700000000137 widens existing schemas.
 * A listed column must never be part of a primary key, unique constraint or
 * index: Oracle cannot index a CLOB, and the adapter rejects such an entry.
 *
 * Plugin columns governed by `isPluginLargeTextColumn` (event_json,
 * projection_json, response_json, value_json) are already CLOB and stay there.
 */
export const ORACLE_LARGE_TEXT_COLUMNS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  // Modeler documents and versioning
  File: ['xml'],
  Version: ['xml', 'message'],
  WorkingFile: ['content'],
  FileSnapshot: ['content'],
  Comment: ['message'],
  Commit: ['message'],

  // Deployments and Git
  EngineDeployment: ['rawResponse', 'lineageJson', 'gitCommitMessage', 'errorMessage'],
  EngineDeploymentArtifact: ['fileGitCommitMessage'],
  GitRepository: ['lastPushedManifest'],
  GitCredential: ['accessToken', 'refreshToken'],
  GitDeployment: ['metadata', 'commitMessage', 'errorMessage'],
  GitTag: ['message'],
  GitPushQueue: ['lastError'],
  GitAuditLog: ['details', 'errorMessage'],

  // Mission control
  Batch: ['payload', 'metadata', 'lastError'],
  SavedFilter: ['defKeys'],

  // Platform settings and email
  PlatformSettings: ['ssoConnectionJson', 'ssoProxyCatalogueJson'],
  TenantLoginPolicy: ['ssoConnectionJson'],
  EmailTemplate: ['htmlTemplate', 'textTemplate'],
  TenantLifecycleOperation: ['receiptJson'],

  // Identity, SSO and audit
  IdentityProvider: ['configurationJson', 'syncJson'],
  IdentityProvisioningDiagnostic: ['message', 'detailsJson'],
  SsoNormalizedIdentity: ['groupsJson', 'rolesJson', 'claimsJson'],
  ScimUserLink: ['profileJson'],
  SsoSyncEvent: ['message', 'details'],
  SsoSyncRun: ['details', 'errorMessage'],
  AuditLog: ['details'],
  AuthzAuditLog: ['context'],

  // Engines, runtime inventory and config bundles
  Engine: ['labelsJson', 'fieldOwnershipJson', 'capabilitiesJson'],
  ExternalEngineRegistration: ['labelsJson', 'fieldOwnershipJson', 'capabilitiesJson'],
  EngineSet: ['selectorJson', 'materializationError'],
  EngineSetMaterialization: ['matchedByJson', 'lineageJson'],
  RuntimeResource: ['labelsJson', 'lineageJson'],
  RuntimeResourceSetMaterialization: ['matchedByJson', 'lineageJson'],
  ConfigBundleApplyRun: ['resultJson', 'errorMessage'],
  ConfigBundleIdentityReplayTask: ['lastError'],
  ConfigBundleRuntimeReconciliationTask: [
    'engineSetIdsJson',
    'runtimeResourceSetIdsJson',
    'engineIdsJson',
    'resultJson',
    'lastError',
  ],
  EngineBackstopSyncTask: ['resultJson', 'lastError'],

  // Native-grant and backstop evidence (explicitly capped by their services)
  CamundaNativeGrantImportRun: ['classificationsJson', 'encryptedDetailedSnapshot'],
  EngineBackstopSyncRun: ['classificationsJson', 'encryptedDetailedSnapshot'],

  // Plugin platform documents outside the plugin large-text policy
  PluginTenantApplicationOperation: ['receiptJson'],
  PluginInstallationIntent: ['intentJson'],
  PluginInstallationReview: ['reviewJson'],
  PluginInstallationObservation: ['observationJson'],
  PluginManagerCapability: ['capabilityJson'],
});

export function isOracleLargeTextColumn(entityName: string, propertyName: string): boolean {
  return ORACLE_LARGE_TEXT_COLUMNS[entityName]?.includes(propertyName) ?? false;
}
