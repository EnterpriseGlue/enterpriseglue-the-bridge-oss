import { DataSourceOptions, getMetadataArgsStorage } from 'typeorm';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { DatabaseAdapter, DatabaseFeature } from './DatabaseAdapter.js';
import { databaseConfig as config } from '@enterpriseglue/shared/config/database.js';
import {
  User, RefreshToken, PasswordResetToken, Invitation, AuditLog, ApiClient, ServiceAccount, Notification,
  Project, ProjectEngineTarget, Folder, File, Version, Comment, ProjectMember, ProjectMemberRole,
  Batch,
  EnvironmentTag, ExternalEngineRegistration, ExternalEngineSystem, PlatformSettings, PlatformSettingsSectionOwnership, AdminConfigObjectOwnership, EmailTemplate, EmailSendConfig,
  Tenant, TenantDiscoveryChallenge, TenantDiscoveryDomain, TenantDomainMembership, TenantDomain, TenantLifecycleOperation, TenantLoginPolicy, TenantRoutingAlias, CloudEmailSignup, CloudPasskey, CloudPasskeyChallenge,
  EngineMember, EngineProjectAccess, EngineAccessRequest, PermissionGrant,
  RbacPermission, RbacRole, RbacRoleAssignment, ConfigRoleAssignmentOverride, RbacRolePermission, SamlAssertionReplay, SsoNormalizedIdentity, ExternalIdentity, SsoSyncEvent, SsoSyncRun,
  GitProvider, IdentityEntitlementMapping, IdentityProvider, IdentityProvisioningDirectory, IdentityProvisioningCredential, IdentityProvisioningDiagnostic, ScimUserLink, ScimGroupLink, ScimGroupMembership, IdentityReconciliationCheckpoint, DeploymentReceipt, ConfigBundleApplyRun, CamundaNativeGrantImportRun, ConfigBundleIdentityReplayTask, ConfigBundleRuntimeReconciliationTask, AuthzPolicy, AuthzAuditLog, AuthzGroup, AuthzGroupMembership, AuthzMigrationState,
  Branch, Commit, WorkingFile, FileSnapshot, FileCommitVersion, WorkingFolder, RemoteSyncState, PendingChange,
  Engine, EngineBackstopGroupMapping, EngineBackstopSyncRun, EngineBackstopSyncTask, EngineTenantMapping, EngineSet, EngineSetMaterialization, RuntimeResourceSet, RuntimeResource, RuntimeResourceSetMaterialization, SavedFilter, EngineHealth,
  GitRepository, GitCredential, GitLock, GitDeployment, GitTag, GitPushQueue, GitAuditLog,
  EngineDeployment, EngineDeploymentArtifact,
  pluginPlatformEntities,
} from '../entities/index.js';

import { selfHostedEngineGatewayPersistence } from '../selfHostedEngineGateway.js';

const entities = [
  User, RefreshToken, PasswordResetToken, Invitation, AuditLog, ApiClient, ServiceAccount, Notification,
  Project, ProjectEngineTarget, Folder, File, Version, Comment, ProjectMember, ProjectMemberRole,
  Batch,
  EnvironmentTag, ExternalEngineRegistration, ExternalEngineSystem, PlatformSettings, PlatformSettingsSectionOwnership, AdminConfigObjectOwnership, EmailTemplate, EmailSendConfig,
  Tenant, TenantDiscoveryChallenge, TenantDiscoveryDomain, TenantDomainMembership, TenantDomain, TenantLifecycleOperation, TenantLoginPolicy, TenantRoutingAlias, CloudEmailSignup, CloudPasskey, CloudPasskeyChallenge,
  EngineMember, EngineProjectAccess, EngineAccessRequest, PermissionGrant,
  RbacPermission, RbacRole, RbacRoleAssignment, ConfigRoleAssignmentOverride, RbacRolePermission, SamlAssertionReplay, SsoNormalizedIdentity, ExternalIdentity, SsoSyncEvent, SsoSyncRun,
  GitProvider, IdentityEntitlementMapping, IdentityProvider, IdentityProvisioningDirectory, IdentityProvisioningCredential, IdentityProvisioningDiagnostic, ScimUserLink, ScimGroupLink, ScimGroupMembership, IdentityReconciliationCheckpoint, DeploymentReceipt, ConfigBundleApplyRun, CamundaNativeGrantImportRun, ConfigBundleIdentityReplayTask, ConfigBundleRuntimeReconciliationTask, AuthzPolicy, AuthzAuditLog, AuthzGroup, AuthzGroupMembership, AuthzMigrationState,
  Branch, Commit, WorkingFile, FileSnapshot, FileCommitVersion, WorkingFolder, RemoteSyncState, PendingChange,
  Engine, EngineBackstopGroupMapping, EngineBackstopSyncRun, EngineBackstopSyncTask, EngineTenantMapping, EngineSet, EngineSetMaterialization, RuntimeResourceSet, RuntimeResource, RuntimeResourceSetMaterialization, SavedFilter, EngineHealth,
  GitRepository, GitCredential, GitLock, GitDeployment, GitTag, GitPushQueue, GitAuditLog,
  EngineDeployment, EngineDeploymentArtifact,
  ...pluginPlatformEntities,
];

/**
 * MySQL/MariaDB Database Adapter
 * Implements database-specific operations for MySQL and MariaDB
 *
 * Driver: mysql2 (pnpm add mysql2)
 */
export class MySQLAdapter implements DatabaseAdapter {
  private readonly logging: boolean;

  constructor() {
    this.logging = config.nodeEnv === 'development';

    this.checkDriverAvailability();
    this.normalizeColumnsForMySQL();
  }

  private normalizeColumnsForMySQL(): void {
    const metadata = getMetadataArgsStorage();
    const indexedColumns = new Set<string>();
    const uniqueConstraintColumns = new Set<string>();

    for (const unique of metadata.uniques) {
      if (!Array.isArray(unique.columns)) continue;
      const targetName = this.getTargetName(unique.target);
      for (const columnName of unique.columns) {
        if (typeof columnName === 'string') {
          uniqueConstraintColumns.add(`${targetName}:${columnName}`);
        }
      }
    }

    for (const index of metadata.indices) {
      if (!Array.isArray(index.columns)) continue;
      const targetName = this.getTargetName(index.target);
      for (const columnName of index.columns) {
        if (typeof columnName === 'string') {
          indexedColumns.add(`${targetName}:${columnName}`);
        }
      }
    }

    for (const column of metadata.columns) {
      if (column.options.type !== 'text') continue;
      const targetName = this.getTargetName(column.target);
      if ((targetName==='PlatformSettings'&&['ssoConnectionJson','ssoProxyCatalogueJson'].includes(column.propertyName))||(targetName==='TenantLoginPolicy'&&column.propertyName==='ssoConnectionJson')){
        column.options.type='longtext';delete column.options.length;continue;
      }

      const isNativeGrantEvidence = (targetName === 'CamundaNativeGrantImportRun'
        || targetName === 'EngineBackstopSyncRun')
        && ['classificationsJson', 'encryptedDetailedSnapshot'].includes(column.propertyName);
      if (isNativeGrantEvidence) {
        // Native-grant evidence is explicitly capped by its service, but can
        // exceed MySQL TEXT's 64 KiB limit. LONGTEXT avoids driver-side
        // narrowing while keeping the column out of all indexes.
        column.options.type = 'longtext';
        continue;
      }

      const key = `${targetName}:${column.propertyName}`;
      const needsVarchar =
        column.options.default != null
        || Boolean(column.options.primary)
        || Boolean(column.options.unique)
        || indexedColumns.has(key)
        || uniqueConstraintColumns.has(key);

      if (!needsVarchar) continue;

      column.options.type = 'varchar';
      if (column.options.length == null) {
        column.options.length = 191;
      }
    }
  }

  private getTargetName(target: string | Function): string {
    return typeof target === 'function' ? target.name : String(target);
  }

  private checkDriverAvailability(): void {
    try {
      require.resolve('mysql2');
    } catch {
      console.warn(
        '⚠️  MySQL driver (mysql2) not installed. ' +
        'Install with: pnpm add mysql2'
      );
    }
  }

  getDataSourceOptions(): DataSourceOptions {
    const gateway = selfHostedEngineGatewayPersistence(this.getMigrationsPath());
    return {
      type: 'mysql',
      host: config.mysqlHost,
      port: config.mysqlPort,
      username: config.mysqlUser,
      password: config.mysqlPassword,
      database: config.mysqlDatabase,
      synchronize: false,
      logging: this.logging,
      entities: [...entities, ...gateway.entities],
      migrations: [
        ...gateway.migrations,
        this.getMigrationsPath() + (path.isAbsolute(this.getMigrationsPath()) ? '/[0-9]*.js' : '/[0-9]*.ts')
      ],
      charset: 'utf8mb4',
    } as DataSourceOptions;
  }

  getSchemaName(): string {
    // MySQL uses database name as schema
    return config.mysqlDatabase || '';
  }

  getDatabaseType(): 'postgres' | 'oracle' | 'mssql' | 'spanner' | 'mysql' {
    return 'mysql';
  }

  formatIdentifier(name: string): string {
    // MySQL uses backticks for identifiers, case-insensitive by default
    return name;
  }

  /**
   * @deprecated Use TypeORM QueryRunner schema APIs (`hasSchema`, `createSchema`) instead.
   * Retained temporarily for OSS->EE sync compatibility.
   */
  getCreateSchemaSQL(schemaName: string): string {
    return `CREATE DATABASE IF NOT EXISTS \`${schemaName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`;
  }

  supportsFeature(feature: DatabaseFeature): boolean {
    const supportedFeatures: DatabaseFeature[] = [
      'jsonb',        // MySQL 5.7+ has JSON type
    ];

    // Features NOT supported or different in MySQL:
    // - 'ilike': MySQL uses LIKE with COLLATE for case-insensitive
    // - 'returning': MySQL 8.0.21+ has limited support, MariaDB 10.5+ has full support
    // - 'onConflict': MySQL uses ON DUPLICATE KEY UPDATE
    // - 'uuid': MySQL doesn't have native UUID, use CHAR(36) or BINARY(16)
    // - 'sequences': MySQL uses AUTO_INCREMENT instead

    return supportedFeatures.includes(feature);
  }

  getSqlFilesPath(): string {
    const runtimePath = fileURLToPath(import.meta.url);
    const adapterDir = path.dirname(runtimePath);
    const runningFromDist = runtimePath.includes(`${path.sep}dist${path.sep}`);

    if (runningFromDist) {
      return path.join(adapterDir, 'sql', 'mysql');
    }
    return 'packages/shared/src/db/adapters/sql/mysql';
  }

  getMigrationsPath(): string {
    const runtimePath = fileURLToPath(import.meta.url);
    const adapterDir = path.dirname(runtimePath);
    const runningFromDist = runtimePath.includes(`${path.sep}dist${path.sep}`);

    if (runningFromDist) {
      // Migrations must use the same entity constructors as this adapter's
      // DataSource. The backend build emits the canonical migration tree here.
      const colocatedMigrations = path.join(adapterDir, '..', '..', '..', 'db', 'migrations');
      if (fs.existsSync(colocatedMigrations)) return colocatedMigrations;
      return path.join(adapterDir, '..', 'migrations');
    }
    return 'packages/shared/src/db/migrations';
  }
}
